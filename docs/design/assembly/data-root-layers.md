# 数据根分层契约（data-root-layers）

> 性质：规约——数据根顶层布局的裁决面（分层原则、顶层分类表、操作规则、兼容窗纪律）。
> 状态：现行 · 2026-11-07 立（上游事故与决策过程见
> [data-root-layering-handoff.md](../archive/assembly/data-root-layering-handoff.md)）；
> cr-1008 2026-11-11 批1 检阅：viewer 语义按 cr-973/cr-998 更新（物化账本退役、投影树物理删除）。
> cr-1206 2026-11-22 检阅：§三规则 2 必须备份清单补 `config.json`（第二层文件形，此前遗漏）。
> cr-1516 2026-12-01 补录：`index/` `reception/` `screenshots/` `browser-profile/` `mcp.json` 五项写者在册、分类表与 doctor 清单此前双漏（boot 每次 5 条未知项刷屏）。
> cr-1707 2026-12-11 更新：`browser-profile/` 改为家目录——每代浏览器一个专属子目录 `p-<pid>-<序号>/`（ISSUE-47 根修）。
> cr-1798 2026-12-17 更新：`browser-profile/login-<agentId>/` 为持久登录 profile（第一层附件——登录态，必须备份）；按代回收只管 `p-*`（[browser-connection-modes](../platform/browser-connection-modes.md)）。
> cr-2211 2026-12-30 补录：`ipc/`（POSIX unix socket 目录，listen 侧惰性自建、第三层运行态）。
> cr-2232 2026-12-31 补录：用户会话可选按最近活动自动清理（`settings.sessionGc`，缺省关闭）——`agents/` 账本与 `meta/sessions/` 登记随同一删除级联走，见 [platform/data-gc.md](../platform/data-gc.md) §2.5。
> 读者：新增数据域的写者（要么进本契约、要么住 meta/）、做数据根备份/清理操作的人。
> 机器面：boot doctor（ac-host-rows data-root-audit `auditDataRootLayers`）——顶层未知项 warn。

## 一、分层原则

按「丢了能不能重建」分三层，操作规则只由耐久性轴决定：

| 层 | 判据 | 处置 |
|---|---|---|
| 第一层 真值 | 消息、运行记录——丢了不可重建 | 必须备份 |
| 第二层 属性 | 用户域源数据——小而珍贵、不可重建 | 必须备份 |
| 第三层 投影 | 纯派生 | 整树可删、boot 自愈 |

事故本质：第二层（session.json）寄生在第三层目录里，「清投影」连源数据
一起清了。对照组：conv-settings/ 住在投影树外，1123 项毫发无损。

## 二、顶层分类表

| 顶层项 | 层 | 说明 |
|---|---|---|
| `agents/` | 第一层 | 真值账本（消息/运行记录/entries）——必须备份（cr-2232：用户会话可按最近活动自动清理，`settings.sessionGc` 缺省关闭；与手动删除同一级联） |
| `meta/` | 第二层 | 用户域源数据（见下节）——必须备份 |
| `exports/` | 第二层 | source 物化面（cr-1165：`exports/<source>/<view>/{rows.jsonl,meta.json}`——timer 源触发输入；sandbox 双禁，读授权走 inline asset 白名单）——可按源重建 |
| `credentials/` | 第二层（特殊成员） | 加密凭据——独立隔离，备份策略不同 |
| `viewer/` | 第三层（历史） | ~~纯投影树~~——cr-973 物化账本退役（终稿层改 ac-ledger 读时投影 projectUserReplay）、cr-998 存量迁移归零后**整树物理删除**；此行仅存档认知（root README 数据根段同口径：viewer/sessions 为历史投影存量树、读面退役可整删） |
| `usage/` | 派生流水 | 半可重建（从账本重放近似恢复） |
| `files/` `file-snapshots/` `sap-adt/` | 第一层附件 | 工作产物——必须备份（`file-snapshots/` 自 cr-1655 起按时间 GC：会话最新快照超 `settings.fileSnapshots.maxAgeDays`〔缺省 30〕天整目录删，宿主启动 + 每小时） |
| `file-versions/` | 第一层附件 | 文件版本链（cr-1653：`file-versions/<pathKey>/{versions.jsonl,<contentHash>}`——全文 blob 按内容寻址 + 原子版本日志；GC 双限 50 条/30 天；sandbox 双禁）——必须备份 |
| `profile/` | 装配文档 | 生成物 + 用户编辑件（webui-custom.patch.yml 等——迁 meta/profile 后只剩生成物） |
| `outbox/` | durable 队列 | **勿清！**在途 run（名字像运行态，实为持久队列） |
| `.runtime/` | 运行态 | 随时可丢 |
| `plugins/` `skills/` | 能力目录 | UI 插件 / 技能直读面 |
| `config.json` | 全局配置 | 留根级 |
| `host-rows.json` | 行集偏好 | 宿主行集派生输入 |
| `row-catalog.json` | 装配投影 | 行集目录生成物（cr-1033 B2 部署链随行物化——能力行归包 ac.rows 的携带面，宿主/壳 boot 重物化覆写） |
| `index/` | 第三层投影 | `session-index.db`——ac-session-index 派生索引（cr-1516 补录：整目录可删重建） |
| `reception/` | 第一层真值 | inbound 判定会话账本——ac-inbound-row 写 `reception/sessions/<uuid>/` 与 `reception/delegations/`（cr-1516 补录：必须备份；孤儿会话检测见 inbound-row boot） |
| `screenshots/` | 第一层附件 | browser 截图——ac-web-tools `browser screenshot` 工作产物（cr-1516 补录：必须备份） |
| `browser-profile/` | 第三层运行态 | browser 临时 Chrome profile 家目录——每代浏览器一个专属子目录 `p-<拥有者 pid>-<序号>/`（ac-web-tools 惰性自建、回收时只删自己那一代；硬退壳遗留的目录由下次启动回收）。cr-1516 补录随时可丢，cr-1707 由「单一目录每次启动清空」改为按代专属；cr-1798 起 `login-<agentId>/` 子目录是持久登录 profile（第一层附件——登录态，必须备份，不按代回收） |
| `mcp.json` | 第二层文件形 | MCP 服务器清单——ac-mcp 全局层：文件存在即整体替换基线（cr-1516 补录：必须备份，与 `config.json` 同策略） |
| `ipc/` | 第三层运行态 | POSIX unix socket 目录（`<agentId>.sock`；listen 侧惰性自建，进程停后失效，随时可丢）——cr-2211 补录（此前仅 POSIX 实际落盘，Windows named pipe 不落目录故 doctor 未暴露） |

### meta/ 内部（第二层主存储）

| 路径 | 内容 | 迁入自 |
|---|---|---|
| `meta/sessions/<sid>.json` | 独立会话元数据（agentId/title/workspaceId/status）；随会话删除级联同删（手动 delete / 会话 GC） | viewer/sessions/<sid>/session.json |
| `meta/conv-settings/<id>.json` | 会话级覆盖（model/toolMode/…，D12 单源） | conv-settings/ |
| `meta/groups/<gid>/group.json` | 群成员表 | groups/ |
| `meta/timer/state.json` | 定时排程状态（停机补偿依据） | timer/state.json |
| `meta/remote/` | 配对身份/设备绑定（删了静默丢功能——配对失联） | remote/ |
| `meta/workspaces.json` | 工作区登记表（条目 `settings` = 工作区设置层——设置链会话 → 工作区 → Agent → 全局的 W 层载体，cr-1803） | workspaces.json |
| `meta/host-face-contract.json` | 宿主能力面契约缓存（cr-1121——宿主写〔注册面聚合契约〕壳读〔boot 静态面数据源〕；宿主单写、可整删重建） | —（新增） |
| `meta/system-events.jsonl` | 系统事件日志（cr-1182——宿主单写者 append-only：host-boot/shell-start/rowset-changed；壳侧 env-pulse 按水位读 delta 注入。删了 = 环境感知注入退化，系统功能无损） | —（新增） |

**主存储形态 = 每会话/每域单文件**（conv-settings 模式）：单文件原子写、
坏一个丢一个、可 grep。单文件 JSON 清单被否——单点爆炸半径是本次事故
复刻。conv-settings 不合并文件、只统一父目录（保持单写者 D12 纪律，
生命周期不同步反而是优点）。

## 三、三条操作规则（boot doctor 校验依据）

1. **可整树删**：`viewer/`、`.runtime/`、`index/`（派生索引）、`browser-profile/p-*/`（一次性 profile；`login-*/` 是登录态，不在其列）；
2. **必须备份**：`agents/`、`meta/`、`credentials/`、`files/`、
   `file-snapshots/`、`sap-adt/`、`reception/`、`screenshots/`、`browser-profile/login-*/`、`outbox/`、
   `config.json` 与 `mcp.json`（第二层文件形——
   provider 定义 / settings / source.fs 源定义 / MCP 清单等用户域源数据）；
3. **删了静默丢功能**：`outbox/`（在途 run）、`credentials/`、
   `meta/remote/`（配对失联）、`meta/timer/state.json`（停机补偿错乱）。

## 四、兼容窗（迁居期纪律）

迁居项一律**读旧写新**：读侧回落旧位置、写侧恒新位置、旧文件不物理
迁移（等版本后清理）。**cr-1081（2026-11-14）兼容窗全部收口**：六项
旧位置数据已物理迁移至 meta/ 并删除旧目录，开发数据根顶层不再存在
回落源。读侧回落逻辑保留（防御旧部署数据根——新数据根已无数据可
回落），代码注释中的兼容窗说明随下批清理。

## 五、boot 自愈与哨兵

- **投影对账自愈（历史形态，cr-973 演进）**：原设计 = 宿主 boot 跑一次
  `projectUserLedgers`（幂等只补缺席）——cr-973 起 viewer 物化账本整体退役，
  user 终稿层改为 ac-ledger **读时投影**（projectUserReplay），投影树不再是
  持久实体，自愈面随之消失（cr-998 存量迁移归零后 viewer/ 已物理删除）。
- **分层 doctor**：boot 扫顶层，未知目录/文件 warn（
  `auditDataRootLayers`，ac-host-rows）。新数据域要么进本契约，要么
  住进 `meta/`。

## 六、未来升级路径（未排期）

- 账本 header 下沉创建时不可变事实（初始 agentId / 创建时间 / 创建时
  workspaceId）——格式演进，需兼容旧 header；
- localStorage 草稿正文迁服务端第二层（agentchat.pendingSingle /
  drafts / lastContext / theme 是隐藏的同风险层——清浏览器数据即丢）。
