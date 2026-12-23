# 文件版本保护（file-versioning）

> 性质：域深设计——多执行流并发改同一文件时的陈旧写检测与变更归因（read-set 票据 + 内容寻址 blob 版本链）。
> 状态：现行 · cr-1653 2026-12-08；cr-1960 2026-12-23 补「票据所指文件已不在磁盘」规则
> 读者：改 fs-tools / str-replace-editor / shell-tools 写路径、或动 `file-versions/` 数据面的人。

## 一、设计目标

### 1.1 问题

模型的 read 视图与 edit/write 落盘之间没有绑定。流 A 第 5 步 read、第 40 步 edit，中间流 B 改过——A 的 old_string 若恰好仍匹配就静默成功；write 整文件覆盖没有任何前置校验，是 lost update 主口。并发来源不止「多 Agent」：同 Agent 多会话、子 Agent（同进程独立身份）、同一步并行工具调用（mapLimit 5）、不同 Agent（不同壳进程）。

现有防线都不管「读写之间的时间窗」：

| 机制 | 管什么 | 不管什么 |
|---|---|---|
| `withFileMutationQueue` | 进程内同文件写串行（不撕裂） | 读写时间窗；跨进程；pwsh |
| `edit` 的 old_string 匹配 | 隐式块级乐观锁 | 别处改了但 old_string 仍匹配 → 静默成功 |
| 首见快照 `ac-file-snapshots` | 会话私有首见全文（前端 diff 底） | 不是版本链；不记「谁改的」 |

本质是乐观并发控制（OCC）缺位，不是文件锁问题——交付目录是共享可变状态，用户 IDE/git/pwsh 都是写者，阻断式锁不成立，只能检测式。

### 1.2 原则

- **检测不阻断**：写前比对，不符即拒并给「谁改了什么」；不锁文件、不监听 fs。
- **票据服务端持有**：read-set 按流记，模型不传参（必填破坏可用性，可选形同虚设）。
- **状态而非计数**：版本标识 = 内容哈希；计数器要求所有写者配合自增，pwsh/IDE/git 不配合 → 假阴性。

## 二、终态规格

### 2.1 票据与校验

| 项 | 规格 |
|---|---|
| 票据 | 本流上次 read 或 write 成功后文件的内容哈希（sha-256，磁盘字节口径） |
| 流键 | `agentId~conversationId`（`ToolCall` 身份；两者皆无 = 宿主直调，不参与） |
| 路径键 | realpath 归一后 sha256 前 32 位（Windows 大小写/8.3/junction 同键） |
| 校验位置 | 突变队列内、写盘前；edit 须先于 old_string 匹配 |
| 有票据一致 | 放行 |
| 有票据不一致 | strict：拒；foreign：链上票据版本的写入者是本流（自己的 shell 直改）→ 放行，否则拒 |
| 有票据但磁盘已无此文件 | 票据作废、等同无票据（cr-1960）：write 按新建放行、链上 prev 落 null——磁盘上没有可丢的在途内容；若按「不一致」拒，拒绝指引「重新 read」对不存在的文件必 ENOENT、票据永不刷新，write 永久被拒 |
| 无票据 | edit 类放行（old_string 兜底）；write 对已存在文件拒（无兜底）；新建文件放行 |
| 写成功后 | 票据 = 新哈希（同一步并行多个 edit 不被自己拒） |
| 档位 | Agent 级 `settings['fs-tools'].versioning` > 全局层 `settings.fs-tools.versioning`（cr-1764 同键住两层，面板「文件」节可改；旧键 `settings.fileVersions.versioning` 启动期一次性迁移）= off/foreign/strict；缺省 strict；行配置 `versioning` 为 cordis options 基线 |

拒绝消息四要素：改者归因（Agent / 本流 shell / 外部）、since-read 变更摘要、expected→actual 的 diff、下一步指引。

### 2.2 版本链存储

```
<dataRoot>/file-versions/<pathKey>/
  versions.jsonl   版本链，一行一条，原子整写（tmp + renameWithRetry）
  <contentHash>    版本全文 blob（内容寻址；文本且 ≤ 2 MiB，超限只记哈希）
```

| 语义 | 说明 |
|---|---|
| 条目 | `{ts, agent, conv, tool, prev, next, added, removed, blob}` |
| 写入顺序 | 先 blob 后日志——日志行指向的 blob 恒存在；写崩只留孤儿 blob（GC 回收） |
| 去重 | blob 文件名 = 内容哈希，同内容不重写 |
| 多写者 | blob 天然不冲突；versions.jsonl 跨进程并发整写有极小概率丢一行索引（弱一致可接受——日志是索引不是真值） |
| diff | 不落盘；拒绝时用 expected/current 两个 blob 现算 |
| 观察锚点 | read 到的内容在链上无 blob 时落一条 `tool='read'` 条目（不是变更，`changesSince` 跳过）——保证票据版本有全文可 diff |
| 外部变更 | shell 命令结束（前台 finish / 后台与 handoff 的 job done）对本流 read-set 复哈希，变化的落归因本流 shell 的条目，票据**不更新**（删除不落条目——无 next 哈希，票据留待下一次写按「磁盘已无此文件」作废）；IDE/git 直改只在下一次写被拒时才被记下 |
| 回滚 | 本批不做 restore 工具；blob 全文在场，格式不堵死 |

### 2.3 GC（双限）

| 维度 | 值 | 依据（本机数据根实测 2026-12-08） |
|---|---|---|
| 每文件保留 | 50 条 | 同文件首见链长 p50=1 / p99=12 / max=128；50 覆盖 99.9% 文件全史，热点文件截尾 |
| 全局时间 | 30 天 | 51.4% 首见在 30 天内；价值窗口是「本轮协作」不是审计 |
| 单 blob 准入 | 2 MiB | 首见快照 max 467 KB，零截断 |
| 触发 | 启动一次 + 每小时（壳内）；写路径不做 GC |
| 在途保护 | 截尾后旧链引用的 blob 本轮不删，下一轮再清 |

### 2.4 与首见快照的关系

首见快照（`file-snapshots/<conv>/<absPath>`）原样保留——它服务前端「本会话改了什么」的初版→终版 diff，会话私有、随会话删除级联；另按时间 GC（cr-1655：会话目录最新 `capturedAt` 超 `settings.fileSnapshots.maxAgeDays`〔缺省 30，0 = 关闭〕天整目录删；住宿主 singles-row 启动钩子 + 每小时——与删除级联同进程）。版本链跨会话、按时间 GC。两者正交，同住 `ac-file-snapshots` 包。

## 三、与代码的映射点

| 关注点 | 位置 |
|---|---|
| 纯库：blob / 日志 / GC / 票据检测 | `packages/ac-file-snapshots/src/versions.ts`（`VersionStore` / `StaleWriteDetector`） |
| 服务：档位解析、钩子编排、拒绝消息渲染 | `packages/ac-file-snapshots/src/index.ts`（`FileVersionsService` = `ctx.fileVersions`：`beforeWrite` / `afterWrite` / `noteRead` / `noteShellFinished` / `gc`） |
| 编辑引擎钩子 | `packages/ac-edit-core/src/executor.ts`（`EditBatch.beforeWrite` / `afterWrite`——校验在队列内、先于匹配） |
| read 入票据 + 变更警告 | `packages/ac-fs-tools/src/index.ts`（read 工具） |
| write / edit 接入 | 同上（write 走队列回调返回值；edit 经 `VersionRejectedError` 分流） |
| sre 三命令接入 | `packages/ac-str-replace-editor/src/index.ts`（str_replace/insert 写前门；create 只落链） |
| shell 复哈希 | `packages/ac-shell-tools/src/executor.ts`（`noteShellFinished`：前台 finish / 两处 job done） |
| 装配 | `apps/catalog/profile/shell.yml` 骨架行 `file-snapshots`（v11）；`COMPANION_ROWS` 已退役（menu-assembly §六-8） |
| 数据面登记 | `ac-sandbox-core/paths.ts` PERSISTENCE_TREES · `ac-glob-core/walk.ts` SKIP_DIRS · `ac-host-rows/data-root-audit.ts` · `docs/design/assembly/data-root-layers.md` |

## 四、共享授予（cr-1654）——版本保护的多 Agent 前提

版本保护能检测「同一文件被多流改过」，前提是各 Agent 改的是同一物理文件。read 不设防，被拦的是 write/edit 的 `sandbox.resolve`——「共享」的实际语义是**写授予**。

| 项 | 规格 |
|---|---|
| 语义 | rw、Agent 级、自授（共享个人工作区的文件 ≈ 在个人工作区写文件，只是让其他 Agent 可访问） |
| 登记 | `<dataRoot>/agents/<owner>/shares.json`（owner 视角单源，活壳单例 = 单写者）；`**/shares.json` 在 `AUTHZ_FILE_PATTERNS`，唯一写口 = `share` / `unshare` 工具 |
| 生效 | `WorkspaceShim.sandboxAllowedPaths` 并入 `grantedSharesFor`（每 call 现算，撤销即时生效）；risk 自评对落在共享根内的目标 → allow（否则成员绝对路径写入 → ask → 无人协作直接拒） |
| 四边界 | ① 只能分享自己能碰的（申请者 allowedRoots）② 不可转授（来源为共享的路径不能再共享）③ deny 恒优先 ④ 登记恒禁 fs 直写 |
| 子 Agent | 铸子路径已退役——子 = 父身份 + 独立会话，允许根相同 → 共享天然继承；票据按会话分桶 → 父子并发互相可检测 |
| 纯库 | `packages/ac-agents-core/src/shares.ts`（配置轴读取，零 sandbox 依赖；deny 判定注入） |

## 五、已知边界


- 票据是进程内存态，壳重启即失——丢失后下一次写按「无票据」处置。
- `withRootLock` 是进程内串行队列（`ac-plugin-core/src/fsx.ts`），不解决跨进程 versions.jsonl 互斥；本设计接受弱一致未用它。
- 子 Agent 执行身份是否继承父的授予——留共享授予 CR 补查。

