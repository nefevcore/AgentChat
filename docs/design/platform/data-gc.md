# 数据根垃圾回收底座（data-gc）

> 性质：域深设计——数据根「只写不删」产物的回收判据、GC 底座（ac-gc 宿主行）与内置媒体附件收集器的终态规格。
> 状态：现行 · cr-2122 2026-12-27 成文（前序：cr-2121 read_image 注入即快照、cr-2123 入站图转存改快照并退役 24h 保留期）；cr-2232 2026-12-31 补 §2.5 会话收集器（opt-in，宿主 singles 行注册）
> 读者：给数据根新增会堆积的产物的人、给 ac-gc 加收集器的人、排查「历史图片怎么变成了文本占位」的人。

## 一、设计目标

1. **引用在场的产物永不回收**：只要账本任一行还引用一个文件，它就必须在——回放物化按 ref 现读，文件没了 = 模型历史失明、UI 缩略图降级。回收只针对可证明无人引用的孤儿；判不出 = 保留。
2. **回收判据归产物的主人**：底座不认识任何一类产物，只提供注册面、调度、错误隔离与报告；谁写产物谁登记收集器。
3. **附件引用必须指向不可变内容**：可变路径（源文件被覆写）= 历史字节漂移 = provider 前缀缓存从该图起全断 + 模型所见历史被事后改写（会话 01a2b6ff 实测 8 步各丢 8~41 万 token 命中，hit 恒锁在首张图的 token 位）。
4. **保留期不再是回收依据**：时间到了但账本还在引用的文件不删（ac-inbound-row 原 24h 入站图清理即此类误删）；时间只用作**在途窗口的宽限**（落盘到账本行落地之间）。

## 二、终态规格

### 2.1 媒体附件：产物 → 落位 → 引用方

| 产物 | 落位（数据根相对） | 账本引用 | 写者 |
|---|---|---|---|
| 用户上传 | `files/<bucket>/_tmp/<sha1-12><ext>` | user / agent 域发言行 `attachments[].ref` | ac-host-rows `saveWorkspaceUpload` |
| read_image 快照 | 同上（bucket = 执行 Agent） | inject 行（injectSource:image） | ac-fs-tools `snapshotImage`（cr-2121） |
| computer 截图 | 同上（唯一命名 `computer-<ts>-<seq>.jpg`，png 预算下为 .png——cr-2143） | inject 行 | ac-computer-use |
| 入站图快照 | 同上（bucket = 判定者 Agent，无身份 → shared） | 投递信封 payload.attachments → 账本行 | ac-inbound-row `saveImage`（cr-2123） |
| 旧入站图（存量） | `exports/inbound/<channel>/<openid>/<msgId>/<n>.<ext>` | 同上 | cr-2123 前的 ac-inbound-row |

不变量：`attachments[].ref` 一经落账即指向不可变字节——内容寻址（同内容同名、已存在即跳过）或唯一命名；**写者不得把可变路径写进 ref**（契约正文：ac-llm `LlmAttachment` 注释）。

### 2.2 引用事实源（refs.ts）

「谁还在用」= 数据根内一切可能携带 attachments 的账本文件：

| 文件 | 为什么算 |
|---|---|
| `agents/<agent>/sessions/<uuid>/messages.jsonl` | user / agent 域发言行、inject 行、context / event 行（上传、read_image、computer、入站直挂全在此） |
| 同目录 `inbox/*.json` | durable 信封——落盘到消费点之间的在途附件 |
| 同目录 `archive/history_*.jsonl(.gz)` | 压缩段仍可回读 = 仍需图 |
| 重定向表（`meta/session-redirects.json`）指向的真身 / 通信账目录 | reception 判定会话不在 agents/ 下；越出数据根的目录不扫 |
| 上述文件正文里的 Markdown 图片语法 `![alt](path)` | Agent 终稿按图片内嵌展示规则（cr-2036）引用数据根图片——UI 渲染的就是这个路径；脚本生成后经 Markdown 内嵌的图没有 attachments 行，只在这里被引用 |

扫描口径：行内快筛 `"attachments"` 子串 → JSON.parse → 递归收集 `kind ∈ image|video|file` 且 `ref` 为串的形状（行顶层 / payload 嵌套通吃）；含 `](` 的行另扫 Markdown 图片目标。ref 归一 = 数据根相对 → 绝对，绝对原样，http(s) 等非路径引用原样（永远匹配不到本地文件）。读失败 / 坏行 / 坏 gz 的文件本轮跳过——**少删不错删**。

### 2.3 GC 底座（service.ts）

- 服务键 `ctx.gc`：`register(collector)`（撞名 fail-loud；随调用方 fiber 归属——注册行卸载即撤登记）、`runAll({ dryRun })`（逐收集器串行，单收集器抛错只记该项失败）、`report()`、`listCollectors()`。
- 调度：boot 延迟 2 分钟跑首轮，此后每 24h 一轮（`intervalMs ≤ 0` = 不调度）；`gc/ran` 事件载荷 = 一轮报告。
- 行摘除 = 不回收（fail-soft：磁盘只增不减，无功能依赖本行激活）。

### 2.4 媒体收集器（media.ts）三态

| 文件状态 | 处置 |
|---|---|
| 账本任一行引用在场 | 永不回收 |
| 无引用，mtime 在宽限期内（缺省 24h） | 保留（在途窗口：上传先落盘后发送、入站图先转存后投递） |
| 无引用且过宽限期 | 删除；存储根之下的空目录顺手收掉，存储根本身保留 |

管辖范围只有两类存储根：`files/<bucket>/_tmp/**` 与 `exports/inbound/**`；只碰**图片类扩展名**（png/jpg/jpeg/gif/webp/bmp——与 read_image / 入站图白名单同口径）的常规文件（符号链接既不删也不跟）；`_tmp` 里的非图片草稿（Agent 当草稿区写的 `.py/.cjs/.md`）、`_tmp` 之外、`exports/` 其他子树一律不动——草稿按路径被 timer / 记忆 / 后续 run 复用，账本里却没有附件引用，按本收集器判会误删。

### 2.5 会话（opt-in：cr-2232 2026-12-31）

会话是第一层真值，不是「只写不删的产物」——清不清历史是用户的决定：`settings.sessionGc.enabled` **缺省关闭**，用户在设置「会话」节自行打开；`maxIdleDays`（缺省 90）是保留期。收集器 `sessions` 不在 ac-gc 包内——会话的主人（删除级联单源 `conversation-cascade`、清单注册表、`singles/updated` 广播）全在宿主 singles 行，故由该行经 `ctx.inject(['gc'])` 注册（可选依赖：gc 行缺席 singles 行照常激活，后到自动补挂，摘除即撤登记）。

| 面 | 规格 |
|---|---|
| 判据 | 最近活动（视图 `lastActivity` → `updatedAt` 回落）距今 > `maxIdleDays` 天；闭边界（恰等于）不删；活动时刻判不出 = 保留 |
| 范围 | 清单注册表内的 **用户会话**（origin 缺席 / `user`，含已归档与空会话）；任务会话（`agent:*`）、判定会话（`agent:inbound-*`）、群成员流 / 对桶 / `sub_*` 不在此列 |
| 两道判 | 驻留视图粗筛（零盘读）→ 候选 `buildEntry` 回源重算复核（驻留视图可能 stale：账本刚追加 / 元数据刚改写），复核仍超龄才删 |
| 删除 | 与 `singles/delete` 同一路径：`dropConversationSidecars(ledgerDirs)` 级联单源 + `singles/updated` `removed` 逐会话广播 + 注册表摘条（一轮批写一次）；附件随之成孤儿 → 媒体收集器下轮按引用回收 |
| 旁路 | 指向已删会话的定时任务由 timers 行 `conversationAlive` 按「会话消亡」跳过（不退避不重投）；用量流水（`usage/`）不随删（派生统计，与手动删除同口径） |
| dryRun | 只报告 `removed / bytes / kept / scanned`，不动盘、不广播、不动注册表 |

## 三、与代码的映射点

| 规格 | 代码 |
|---|---|
| 契约（收集器 / 报告 / 行选项） | `packages/ac-gc/src/contract.ts` |
| 引用扫描 | `packages/ac-gc/src/refs.ts`（`ledgerFilesOf` / `collectAttachmentRefs` / `normalizeRef`） |
| 媒体三态 | `packages/ac-gc/src/media.ts`（`sweepMedia` / `mediaCollector` / `DEFAULT_GC_GRACE_MS`） |
| 底座 | `packages/ac-gc/src/service.ts`（`GcService`）+ `events.ts`（gc/ran） |
| 宿主装配 | `apps/catalog/profile/host.yml` id=gc → `ac-host-rows` `HOST_ROW_FACTORIES` / `rowOptionsFor` |
| 会话收集器（opt-in） | `packages/ac-host-rows/src/singles-row.ts`（`ctx.inject(['gc'])` 注册；删除路径同 `singles/delete`）+ `session-gc.ts`（缺省 / 设置读面 / 超龄判定纯函数）；设置声明 `ac-host-rows/src/global-config.ts`（节 `sessions`） |
| 附件不可变契约 | `packages/ac-llm/src/contract.ts` LlmAttachment 注释 |
| 快照写者 | `ac-fs-tools` read_image `snapshotImage`；`ac-inbound-row/src/image.ts` `saveImage` |

## 四、裁决

- **引用判而非保留期**：保留期把「仍在引用」的文件删了（入站图 24h），把「无人引用」的文件留了（弃置上传）。引用是唯一正确的「仍在用」判据；宽限期只保护在途窗口。
- **扫描而非引用计数**：写时计数要在每条写路径（上传 / read_image / computer / 入站 / 信封）与每条删路径（会话删除 / 归档物理回收）挂钩，漏一处即泄漏或误删；按账本扫描是单源、可重算、对崩溃与手改鲁棒。代价是每轮读一遍账本（行内快筛让绝大多数行不解析）。
- **扫描住 ac-gc 而非 ac-ledger-core**：它是 GC 的消费面（哪些文件算被用），不是账本解释权的一部分；只借 ledger-core 的重定向表读面。
- **只回收图片扩展名**：引用事实源只认 attachments.ref 与 Markdown 图片目标；`_tmp` 兼作 Agent 草稿区（实测 `files/admin/_tmp` 数十个 `.py/.cjs` 脚本），非图片产物不按本判据回收——要收它们得另立收集器并带上「按路径被复用」的判据（timer 条目 / 记忆 / 技能正文）。
- **Markdown 内嵌算引用**：终稿里的 `![图](files/x/_tmp/a.png)` 是 UI 真实渲染的图片；不认它 = 历史消息裂图。
- **快照住 `files/<bucket>/_tmp` 而非源目录或 Agent 工作区**：它是 AgentChat 自己的数据（与上传同类、备份排除），不污染用户挂载的工作区；`resolveFile` 数据根快路径天然受理，预设 Agent 亦可。
- **入站图不再按 openid 分目录**：内容寻址下同内容同文件；不同用户同图共享一份是正确行为（字节相同）。原「持久化域读写双禁」选 exports/ 的理由（判定者读不到）随落位消失——判定者可按正文附注路径复看。
- **隐私面**：入站图保留期原兼作隐私留存上限；现改为「会话在则图在」——与用户经 WebUI 上传的图同一口径（上传从不按期清理）。要删就删会话（账本行消失 → 孤儿 → 下轮回收）。
- **会话回收 opt-in、只收用户会话**（cr-2232）：清历史是用户的决定，平台缺省全留；任务 / 通道 / 判定会话各有机制生命周期（判定会话 uuid 持久在 inbound 配置里、通道会话按 openid 绑定、任务会话挂发起会话），按空闲期一刀切会破坏机制——要收它们须另立判据（如「发起会话已删」级联），不在本收集器。
- **会话收集器住 singles 行而非 ac-gc**（cr-2232）：删除级联 / 注册表 / 广播是会话主人的私有面（闭包在行 apply 内），ac-gc 反向依赖 ac-host-rows 成环；底座「判据归主人」的设计正是为此——ac-gc 不认识会话。

## 五、非目标与残余

- `file-snapshots/`（文件版本快照，ac-file-versions）有自己的保留策略，不在本收集器管辖；若需接入，按 §2.3 注册收集器即可。
- 任务会话 / 通道会话 / 判定会话不在会话收集器管辖（§2.5 裁决）——需另立机制生命周期判据。
- 无运维面板 / RPC：`runAll({ dryRun: true })` 目前只有服务方法面；面板与 `gc/run` RPC 另立 CR。
- 非图片孤儿不在本收集器：`_tmp` 草稿脚本 / 笔记、未发送的非图片上传（pdf/docx）——前者需「按路径复用」判据，后者可按上传白名单扩展本收集器扩展名集。
- 实测（2026-12-27，本机数据根）：引用扫描 4747 文件 / 101 万行约 38 s；两类存储根下图片 245 张，引用在场 203 张，孤儿 42 张（15.2 MB）待首轮回收。
- 存量会话里 cr-2121 之前落账的 read_image 附件仍指源路径（可变）：不回填，新注入起生效。
