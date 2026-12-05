# 任务账实施计划（superagent-tickets-plan）

> 性质：实施计划——reception 任务账（`ac-ticket-core` 纯库 + inbound 行装配）与各缺口的交付项、分批切分与验证目标。结构裁决在 [superagent-architecture.md](superagent-architecture.md)，本文不重复论证。
> 状态：现行 · cr-1585 2026-12-04 成文（从 superagent-architecture.md 下潜）· cr-1592 2026-12-05 按账定位重写（账由 inbound 行装配、登记 fail-soft、增对账与开关）· cr-1593 2026-12-05 精简（规则以架构档 §4.2 为准，批次重排为 B0–B8）· cr-1595 2026-12-05 命名统一 ticket，本档改名 superagent-tickets-plan.md · cr-1596 dispatch 事务序契约化（§3.0 插入点）· cr-1599 2026-12-05 B1 落地（§3.7 增装配细则：开关生效 / interaction 出账 / stop·retry 语义）· cr-1600 2026-12-05 B2 落地（§3.0 拒派裁决 / §3.2 配对表 cancelled / §3.6 通知同信 / §3.7 派活结算三路）· cr-1605 2026-12-05 B5 落地（§四 B5 前端行 / §六 B5 验证目标补 RPC 契约）· cr-1606 2026-12-05 G7 执行面边界测试落地（§四 / §六）。
> 读者：实施 G0–G7 任一批次的人；对照现码找落点的人。

## 一、背景与根因

任务态现寄生在 `ac-inbound-core` `PairingTable`：一条分派 = 一个「任务」，无任务身份、无多会话、无重派、无取消、不记结局。

根因一句话：**任务需要不被消息账裁剪、有自己身份与生命周期的归属。** 解法是 reception 内的第二本账。

## 二、现状对照（实施前的基线）

| 事实 | 落点 | 对实施的影响 |
|---|---|---|
| `run/settled` 帧 = `run-end` 行 durable 落盘投影 | `packages/ac-post-office/src/stream-bridge.ts` L104（cr-976 B 案） | 任务账订阅它 = 消费账本事实；帧无重放，故有对账（§3.5） |
| `run-started` 帧透传 `runMeta` | 同上 L98 | `meta.ticketId` 可跨壳到达宿主侧——绑 run 的前提 |
| 帧面发出方 | `packages/ac-host-webui/src/host-web.ts` L286 `post-office/frame-projected` | inbound 行已为终稿捕获消费同一事件：在既有订阅点分流两账 |
| 配对表持久化 | `packages/ac-inbound-row/src/service.ts` `pairingsFile()` L1621 → `meta/inbound-pairings.json`；tmp + rename 原子写 L1638；坏文件 = 空表 L1633 | 任务账照此形态：`meta/inbound-tickets.json` |
| RPC 注册点 | 同上 `registerRpc()` L365：`webServer.registerRpc('inbound/*')` | `inbound/tickets` 挂同一注册点 |
| `DurableInteraction` 无 runId，只有 `key`（= conversationId） | `packages/ac-durable-interaction/src/types.ts` L50 | 等人归属只能按会话推——配对表转发与任务账记 blocker 共用同一归属函数 |
| `ac-conversation.removeQueued(agentId, conv, id)` | `packages/ac-conversation/src/service.ts` L513（持久化 + 广播） | 取消「未起派活」的撤回面 |
| 同会话 `delivery=queue`：繁忙即入队、当前 run 结束后消费 | 同上 L399；`contract.ts` L93 | 同会话派活有序的既有保证（架构档 I14） |
| run `finish` 取值 | `packages/ac-agent-loop/src/contract.ts` L371：`stop / max-steps / veto / error / interrupted` | 结局口径的依据（架构档 §4.2） |
| 入站处理序：白名单 → 补发 → **交互答复** → 幂等 → 登记合并 | `packages/ac-inbound-row/src/service.ts` `onInbound` L553 / `tryAnswerInteraction` L1372 | 强度 Gate 插在幂等之后；交互答复豁免判定 |
| `pendingInteractions` 按 openid 单槽 | 同上 L1343 | 多任务并发 ask 后开覆盖前开——须改 FIFO |
| pending 表 `dispatchNote.slice(0, 60)` + `PENDING_TABLE_LIMIT` | 同上 `receptionText` L1042–1057 | 任务账投影不照搬截断；`dispatchNote` 是配对表自己的判定摘要，不动 |
| timer 唤醒 `origin:timer` + `delivery:steer` + 自会话键 | `packages/ac-host-rows/src/timers-row.ts` L1374（cr-1543） | G4 改投递落点的现状基线 |
| worker run 不带 `inboundRequestId` | dispatch 信封 `meta` 只绑配对条目 | `reply` 对 worker 不可用——执行面边界现状即正确 |

## 三、任务账规格（G0 实现依据）

账的管理规则（事实来源 / 写入面 / 幂等 / 结局 / 保留）以架构档 §4.2 为准；dispatch→会话链以 [dispatch-session-contract.md](dispatch-session-contract.md)（C1–C5）为准，本节只写实现规格。

### 3.0 dispatch 事务序（插入点）

契约档 §三的预留插入点：**铸会话之后、配对登记之前**——票在此登记，诞生即带 conversationId（契约 C1 保证它已确定），不需要独立的关联步骤或第三张表。

```
new：      三闸 → 铸会话 → register（本模块插入）→ 配对登记 → 投递
continue： 三闸 → register（本模块插入，conversationId 判定者给了）→ 配对登记 → 投递
```

register 失败照投无票（架构档 P8）；关联只住 `dispatches[]`，反查（会话 → 票）按在飞派活线性扫描。

落地裁决（cr-1600）：register 的**语义拒绝**（续投已撤回 / 越 scope 的票——`TicketRejectedError`）不是「账坏了」而是「判定者给错了票」→ dispatch 拒派且零副作用（不登记配对、不投递），回执提示「不带 ticket 铸新」；其余失败才走 P8 照投无票。铸新票缺 `summary` 时 decision 取投递正文首行（判定者漏给不该让整条链路无票）；续投缺省沿用票面。steer 并入派活无独立 run，随主收束帧的配对表 cascade 一并结算（否则永远在飞、票面卡 working）；投递失败 / 配对条目超时 / 通道停用三路显式 settle 为 failed。

### 3.1 事件表（状态唯一写入口）

| 事件 | 谁发 | 效果 |
|---|---|---|
| register（不带 ticketId） | dispatch 行内执行体 | 铸新账 + 首派 |
| register（带 ticketId） | 同上 | scope 须一致、cancelled 拒、未知按铸新；observed 即升 explicit；done / recoverable 开新轮；追加派活 |
| observe | inbound 强度 Gate（inferred 触发） | 铸 observed |
| run-started 帧 | 帧订阅分流 | `runMeta.ticketId` 在场 → 填派活 runId、建索引 |
| run/settled 帧 | 帧订阅分流 | 索引命中 → 记 outcome、`finish` 落条目；未关闭 interaction 出账 |
| interaction 开 / 关 | 既有 interaction 管线分流 | 按 `key` 查「该会话在飞且已绑 run 的派活」归属 blocker；不参与结算 |
| reconcile | 启动恢复 / 看护停滞嫌疑 | 在飞派活回读会话账本 run-end 行：已收束 → 补 outcome |
| settle | inbound（投递失败）/ 看护（超时、通道停用） | 记 outcome |
| cancel | `inbound/tickets` RPC / 看护 | → cancelled；作废配对表未起派活（§3.2） |

```
在飞派活 = 无 outcome ∧ 未 cancelled（任务账自持，不查配对表）
cancelled     已撤回
observed      只登记、未升 explicit
working       有在飞派活
recoverable   无在飞，本轮有 failed
done          无在飞，本轮全部 ok

身份：ticketId 与 requestId 正交；origin[] 只记触发来源
轮次：已收束再派 = 开新轮；扇出多派活全 ok 才 done
```

### 3.2 取消边界（I8）——一行内两账协作

| 面 | 落点 | 保证 |
|---|---|---|
| 账 | cancelled；此后 register 一律拒 | 确定 |
| 未起派活 | 配对表里 meta.ticketId 命中、pending 且未绑 run 的条目 → `removeQueued`；已绑 run 的不动 | 确定 |
| 在飞 run | 配对表取 runId → 是会话当前 run 才 stop | 尽力（竞态） |

取消对象按 `dispatches[]` 中无 outcome 条目的 requestId 给，再以 requestId 查配对表；配对表无此条目（记账后投递失败）则跳过。

落地细则（cr-1600）：配对表增终态 `cancelled`——撤回的派活条目（含 steer 并入子条目）同步落 cancelled（收束帧不再回发、不超时告知；`dispatch_status` verdict `cancelled`），这是「账面与配对表一致」的可判定形态。壳侧作废经宿主编排面**只取句柄池活壳**（不拉起）：队列条目 id = `'req:' + 派活信封 requestId`（配对条目 `dispatchEnvelopeId` 留存）；已绑 run 的先 `run-state` 对拍再 `interrupt`。无活壳 / 无编排面 = 降级（两账 cancelled 照落，队列条目留壳内自然消费——其 run 起跑后收束帧也回发不出去）。

### 3.3 派活序（I14）

同 ticket 同会话存在无 outcome 且已绑 run 的派活 ⇒ 该 ticket 投影标 `chainPending: true`（判定输入注「不可续投」）。

### 3.4 判定输入投影

并入 `receptionText` 现有 pending 表之后（账停用即无此段）：

| 规则 | 内容 |
|---|---|
| scope 过滤 | 只给本通道 ∧ 本 openid（userIsolation 时） |
| decision 不截断 | 判定者理解「这件事是什么」的唯一线索 |
| dispatches 压缩 | 每派活一行：会话键末 8 位 · 状态 · 轮次 |
| 等人置顶 | `blockers` 非空排最前 |
| chainPending 标注 | 「不可续投」 |
| 总量上限 | 按任务数截断，省略项计数 |

### 3.5 看护（任务账旁策略）

| 检测 | 主路径 | 判据 |
|---|---|---|
| 循环 | 事件（`tool/result` 帧） | 同一错误重复 N 次 / 同一步骤反复 |
| 预算 | 事件（`run/settled` 触发对账） | 派活 runId → 会话账本 usage，跨轮累计 |
| 停滞 | 定时扫 | 在飞但超时无账本写入 ⇒ 先 reconcile，确认仍在飞才介入 |

| 介入 | 去向 |
|---|---|
| 一级 nudge | 执行会话（事件信） |
| 二级 escalate | 判定会话 |
| 三级 stop | cancel 转移 |

介入记录 append-only，按 ticketId 键。

### 3.6 回程

| 回程 | 路由依据 |
|---|---|
| 判定终稿 | 判定投递自身登记的 requestId |
| 派活终稿 | 配对表上该条 dispatch 的来源三元组 |
| 结束通知 → 判定会话 | 任务账在场时，派活收束后投判定会话一封信（ticketId + 结局），由判定者决定续投或向来源汇报。落地（cr-1600）：配对表命中的收束走既有结束通知信（cr-1491），任务账行（票 id · 本派活结局 · 票面 + 续投提示）随同一封信——不另发第二封；配对表未命中（条目已超时 / 已裁剪 / 记账后投递失败）而账有结算时，以任务账为路由依据投独立的【任务收束】信，回程锚同重试信（无锚不发）。`digestMode` 仍管通知层开关：off / explicit 未声明 digest 的收束直发用户、无任务账信 |
| 提问 / 审批卡 | 该 run 所属会话上在飞且已绑 run 的派活的来源 |

### 3.7 账的持久化、容错与开关

| 项 | 规则 |
|---|---|
| 文件 | `meta/inbound-tickets.json`（与 pairings 同目录）；tmp + rename 原子写 |
| 坏文件 | 空表 + 告警（与配对表 `loadTable` 同策略），不阻断通道行启动 |
| 写失败 | 告警、本次不记账、**投递照常**（架构档 P8） |
| 开关 | `ticketLedger.enabled`（缺省 true）；false = 不加载账、不写文件、判定输入无任务段、`inbound/tickets` 返回 disabled |
| 启动恢复 | 载入后对在飞派活跑一次 reconcile |
| 开关生效 | 通道级键、行级单表：任一运行通道要账即载入并落盘；全部关闭即卸载（内存态丢弃、不写文件；盘面保留，重开原样载回）；随 reload 热生效 |
| interaction 出账 | `replied` ∪ `closed`——审批卡消费方（ac-permission-gate）答复后不 close，只认 `closed` 会让等人置顶在用户批准后仍挂着 |
| stop（B1 账面 + B2 协作） | 票 → cancelled，返回待作废的派活 requestId；配对表里这些派活条目 → cancelled（确定）+ 活壳 queue-remove / interrupt（尽力、异步，§3.2 落地细则） |
| 派活结算三路（B2） | 投递失败（`po.dispatch` 抛）/ 配对条目超时（`sweepExpired`）/ 通道停用（`expireChannel`）→ 在飞派活 `settle` 为 failed + 原因；steer 并入派活随主收束帧结算（`settleMerged`） |
| 判定输入任务段（B2） | `receptionText` pending 表之后并入 `forScope` 投影（§3.4）：上限 20 件按任务数截断，等人置顶 + 新→旧（截断保住最近的），账停用无此段 |
| retry | 账面零写入（不在显式写四类）：投判定会话一封重试信（ticketId + 任务 + 上轮结局；回程锚 = 该票的派活 / 来源配对条目），由判定者决定续投或向用户说明。仅 recoverable / done 可重试；无锚（条目已裁剪 / 在飞 / 通知在飞）不发 |

## 四、分批切分

| 批 | 内容 | 前置 |
|---|---|---|
| **B0** | `ac-ticket-core` 纯库：`Ticket` / `TicketTable`——register / observe / onRunStarted / onRunSettled / onInteraction / reconcile / settle / cancel / 结算单点 / `forScope` 投影 / `chainPending` 派生 / `toJSON`·`fromJSON` | — |
| **B1** | inbound 行装配账：持有 `TicketTable`、`meta/inbound-tickets.json` 持久化、开关、帧与 interaction 订阅点分流、`inbound/tickets` RPC（读面 + stop / retry）。**此批不改派活路径**——账只观察 | B0 |
| **B2** | dispatch 接登记：执行体接 `ticket` / `summary`；铸会话后、配对登记前 register（fail-soft，插入点见 §3.0）；信封 meta 与配对条目带 ticketId；判定输入并入任务段；`pendingInteractions` 改 FIFO；`dispatch_status` 增任务维度；取消协作；结束通知 | B1 |
| B3 | G1 强度：`InboundMessage` 作者类型标注；inbound 强度 Gate（幂等之后）；inferred → `observe` | B2 |
| B4 | G5 看护：行内策略模块——循环 / 预算订阅帧面、停滞定时扫 + reconcile；介入投判定会话 | B1 |
| B5 | G6 面板：前端行读 `inbound/tickets`；stop / retry 调同一 RPC | B1 |
| B6 | G3 线程键：`InboundMessage` 增线程键；Ticket 增 `thread?`；`inbound/tickets` 增按线程查询 | B2 |
| B7 | G2 事件源：新适配器包（纯库）+ 游标持久化；作者类型映射到强度 | B3 |
| B8 | G4 timer 落点：timers 行「投递到判定会话」选项；**投递方式改 `queue`**（现 `steer` 会注入在跑的判定 run） | B2 |
| 独立 | G7 执行面边界：补测试锁住「worker runMeta 不含 inboundRequestId」（cr-1606） | cr-1606 |

B0 落地 cr-1598、B1 落地 cr-1599、B2 落地 cr-1600（2026-12-05）。

## 五、测试标准

| 批 | 必跑 |
|---|---|
| B0 | `npx vitest run packages/ac-ticket-core` + `pnpm typecheck` |
| B1 | + `pnpm test` 全量（动了宿主侧装载行源码）；不增行、不动 `host.yml` |
| B2 | + `pnpm test:integration`（动了派活链路） |
| B5 | + `pnpm webui:typecheck` + `pnpm build:channel` |
| B1 / B2 落地后运行时验证 | `restart_host`（ac-inbound-row 是宿主侧装载行） |

## 六、验证目标

| 批 | 做完后世界应有的样子 |
|---|---|
| B0 | `TicketTable` 单测覆盖：铸账 / 续投 / 未知票铸新 / 五态结算 / 取消拒后续 register / reconcile 补结局 / `forScope` 隔离 / `chainPending` 派生 / 序列化往返——零 cordis 依赖 |
| B1 | 账在场、派活路径未改：IM 链路行为与改前逐项一致；开关关闭：无 `meta/inbound-tickets.json`、`inbound/tickets` 返回 disabled；坏文件不阻断通道行启动；宿主重启后账面不变 |
| B2 | 一条 IM 消息 → 判定 → dispatch → 有 ticket；worker 收束 → 记 outcome；register 抛错时派活照投；开关关闭时同一链路 e2e 仍通、回发不变；取消后账面与配对表一致 |
| B3 | bot 作者的 IM 消息只产生 `observed` ticket，不起判定 run |
| B4 | 人为让 worker 循环 → 判定会话收到注意信；人为丢一帧 settle → 定时扫 reconcile 补结局而非误 cancel |
| B5 | 面板显示等人 ticket 置顶；stop 后该 ticket 的未起派活不再执行；retry 经判定者 register 续投（前端行 `ac-client-ui-tickets`：纯派生与 RPC 契约单测 + `pnpm webui:typecheck` + `pnpm build:channel`） |
| B6 | 同线程键的后续事件不触发判定 run，直接续投到所属 ticket |
| B7 | CI 事件进判定；作者类型 bot → observed |
| B8 | timer 唤醒投到判定会话；判定 run 在跑时唤醒排队而非注入 |
| G7 | 测试断言 worker `runMeta` 无 `inboundRequestId`（cr-1606：`ac-shell-conversation` 壳侧成形点 + `ac-host-webui` stream-bridge 真链） |

> 变更登记：cr-1585 成文（从 superagent-architecture.md 下潜）；cr-1592 按账定位重写；cr-1593 精简（§3.2 规则表并入架构档 §4.2、删与架构档的对应表、批次重排 B0–B8）；cr-1595 命名统一 ticket，本档改名 superagent-tickets-plan.md；cr-1596 dispatch 事务序契约化（§3.0 插入点，关联只住 dispatches[]）；cr-1599 B1 落地（§3.7 增装配细则四行）；cr-1600 B2 落地（§3.0 拒派裁决与结算三路、§3.2 配对表 cancelled 与壳侧作废细则、§3.6 通知同信、§3.7 stop / 结算 / 任务段三行）；cr-1605 B5 落地（前端行 ac-client-ui-tickets：aux 选区读 inbound/tickets + stop/retry 控面；webui 基座重生成 v6）。
