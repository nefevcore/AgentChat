# 任务账实施计划（superagent-tickets-plan）

> 性质：实施计划——reception 任务账（`ac-ticket-core` 纯库 + inbound 行装配）与各缺口的交付项、分批切分与验证目标。结构裁决在 [superagent-architecture.md](superagent-architecture.md)，本文不重复论证。
> 状态：现行 · cr-1585 2026-12-04 成文（从 superagent-architecture.md 下潜）· cr-1592 2026-12-05 按账定位重写（账由 inbound 行装配、登记 fail-soft、增对账与开关）· cr-1593 2026-12-05 精简（规则以架构档 §4.2 为准，批次重排为 B0–B8）· cr-1595 2026-12-05 命名统一 ticket，本档改名 superagent-tickets-plan.md · cr-1596 dispatch_task 事务序契约化（§3.0 插入点）· cr-1599 2026-12-05 B1 落地（§3.7 增装配细则：开关生效 / interaction 出账 / stop·retry 语义）· cr-1600 2026-12-05 B2 落地（§3.0 拒派裁决 / §3.2 配对表 cancelled / §3.6 通知同信 / §3.7 派活结算三路）· cr-1601 2026-12-05 B3 落地（强度 Gate，§二 处理序行 / §3.7 闸门语义）· cr-1602 2026-12-05 B6 落地（线程键，§3.0 线程直通 / §3.1 / §3.4 标注）· cr-1603 2026-12-05 B4 落地（看护，§3.5 落地细则 / §3.7 看护配置）· cr-1604 2026-12-05 B8 落地（§二 timer 行 / §四 B8 落地细则 / §六 B8 验证目标）· cr-1605 2026-12-05 B5 落地（§四 B5 前端行 / §六 B5 验证目标补 RPC 契约）· cr-1606 2026-12-05 G7 执行面边界测试落地（§四 / §六）· cr-1607 2026-12-05 B7 落地（§四 B7 落地细则 / §六 B7 验证目标）· cr-1608 2026-12-05 预算闸退役（§3.5：缺省不限，只观测不介入）· cr-1612 / cr-1613 2026-12-06 看护三级只通知 / 停滞判据改相位（§3.1 cancel 行、§3.5 检测表与落地细则、§3.7 等人归属）· cr-1616 2026-12-06 run 收束词表统一（§二 run finish 取值行）· cr-1622 2026-12-06 配对表对账补结（§3.1 对账补结行、§3.5 残留行闭环、§3.7 启动恢复与对账补结两行；任务账单边 reconcile 退役）· cr-1623 2026-12-06 判定条目落驱动信封 id（§3.7 对账补结行——判定 run 两帧都丢同样补结）· cr-1624 2026-12-06 对齐现码（§二 等人归属行、§3.1 interaction 行、§3.5 相位行、§四 B0 / B4、§五 / §六 B5 命令名、§六 B0 / B4）· cr-1861 2026-12-19 B8 随全局定时条目退役（§二 timer 行 / §四 B8 / §六 B8 标注）· cr-1970 2026-12-23 Agent 自己的任务账第一步（§七：壳内票表 + 工具面增量 + lineage + updates）· cr-1973 2026-12-23 第二步第一批（§七：对账补结 + 等人接账 + lineage 词 external）· cr-1976 2026-12-24 第二批 B（§七：宿主侧读面——`tasks/list` / `tasks/get` 盘直读 RPC + `tasks/updated` 触发帧；`parseTicket` 导出单源）· cr-1978 2026-12-24 第二批 A（§七：等人沿链可见 + 等人对账 + 停滞判定；第二步行改跨进程契约）· cr-1979 2026-12-24 第二批 C（§七：注意力面板读面——前台树「Agent 任务」根 + 事件触发重拉；第二步行去「注意力面板前端」）。
> 读者：实施 G0–G7 任一批次的人；对照现码找落点的人。

## 一、背景与根因

任务态现寄生在 `ac-inbound-core` `PairingTable`：一条分派 = 一个「任务」，无任务身份、无多会话、无重派、无取消、不记结局。

根因一句话：**任务需要不被消息账裁剪、有自己身份与生命周期的归属。** 解法是 reception 内的第二本账。

## 二、现状对照（实施前的基线）

| 事实 | 落点 | 对实施的影响 |
|---|---|---|
| `run/settled` 帧 = `run-end` 行 durable 落盘投影 | `packages/ac-post-office/src/stream-bridge.ts` L104（cr-976 B 案） | 任务账订阅它 = 消费账本事实；帧无重放，故有对账补结（§3.7） |
| `run-started` 帧透传 `runMeta` | 同上 L98 | `meta.ticketId` 可跨壳到达宿主侧——绑 run 的前提 |
| 帧面发出方 | `packages/ac-host-webui/src/host-web.ts` L286 `post-office/frame-projected` | inbound 行已为终稿捕获消费同一事件：在既有订阅点分流两账 |
| 配对表持久化 | `packages/ac-inbound-row/src/service.ts` `pairingsFile()` L1621 → `meta/inbound-pairings.json`；tmp + rename 原子写 L1638；坏文件 = 空表 L1633 | 任务账照此形态：`meta/inbound-tickets.json` |
| RPC 注册点 | 同上 `registerRpc()` L365：`webServer.registerRpc('inbound/*')` | `inbound/tickets` 挂同一注册点 |
| `DurableInteraction` 无 runId，只有 `key`（= conversationId） | `packages/ac-durable-interaction/src/types.ts` L50 | 等人归属只能按会话推。cr-1613 起两账归属分开：配对表转发按该会话的在飞条目，任务账 blocker 按该会话最近的派活（§3.7 interaction 行） |
| `ac-conversation.removeQueued(agentId, conv, id)` | `packages/ac-conversation/src/service.ts` L513（持久化 + 广播） | 取消「未起派活」的撤回面 |
| 同会话 `delivery=queue`：繁忙即入队、当前 run 结束后消费 | 同上 L399；`contract.ts` L93 | 同会话派活有序的既有保证（架构档 I14） |
| run `finish` 取值 | `packages/ac-agent-loop/src/contract.ts` `LoopFinish`：`completed / max-steps / veto / error / interrupted`（cr-1616 全链同拼写，词表见 [run-finish-vocabulary.md](../session/run-finish-vocabulary.md)） | 结局口径的依据（架构档 §4.2 #4：ok ⇔ completed） |
| 入站处理序：白名单 → 补发 → **交互答复** → 幂等 → 登记合并 | `packages/ac-inbound-row/src/service.ts` `onInbound` / `tryAnswerInteraction` | 强度 Gate 已插在幂等之后（cr-1601，`observeInbound`）；线程直通再其后（cr-1602，`threadPassthrough`）；交互答复豁免判定（在两者之前） |
| `pendingInteractions` 按 openid 单槽 | 同上 L1343 | 多任务并发 ask 后开覆盖前开——须改 FIFO |
| pending 表 `dispatchNote.slice(0, 60)` + `PENDING_TABLE_LIMIT` | 同上 `receptionText` L1042–1057 | 任务账投影不照搬截断；`dispatchNote` 是配对表自己的判定摘要，不动 |
| timer 唤醒 `origin:timer` + `delivery:steer` + 自会话键 | `packages/ac-host-rows/src/timers-row.ts` L1374（cr-1543） | G4 改投递落点的现状基线。B8 落地（cr-1604）：全局条目 `action.to:'reception'` + `action.channel` → 经通道行服务面 `inbound.deliverTimerWakeup` 投判定会话（键 = 通道共享键 `rt.receptionConv`；不带 delivery = 事件缺省 queue）；未配 `to` 的条目仍 steer + 自会话键。**cr-1861 随全局定时条目退役**：落点字段与 `inbound.deliverTimerWakeup` 撤，timer 唤醒恒 steer + 自会话键 |
| worker run 不带 `inboundRequestId` | dispatch_task 信封 `meta` 只绑配对条目 | `send_reply` 对 worker 不可用——执行面边界现状即正确 |

## 三、任务账规格（G0 实现依据）

账的管理规则（事实来源 / 写入面 / 幂等 / 结局 / 保留）以架构档 §4.2 为准；dispatch_task→会话链以 [dispatch-session-contract.md](dispatch-session-contract.md)（C1–C5）为准，本节只写实现规格。

### 3.0 dispatch_task 事务序（插入点）

契约档 §三的预留插入点：**铸会话之后、配对登记之前**——票在此登记，诞生即带 conversationId（契约 C1 保证它已确定），不需要独立的关联步骤或第三张表。

```
new：      三闸 → 铸会话 → register（本模块插入）→ 配对登记 → 投递
continue： 三闸 → register（本模块插入，conversationId 判定者给了）→ 配对登记 → 投递
```

register 失败照投无票（架构档 P8）；关联只住 `dispatches[]`，反查（会话 → 票）按在飞派活线性扫描。

落地裁决（cr-1600）：register 的**语义拒绝**（续投已撤回 / 越 scope 的票——`TicketRejectedError`）不是「账坏了」而是「判定者给错了票」→ dispatch_task 拒派且零副作用（不登记配对、不投递），回执提示「不带 ticket 铸新」；其余失败才走 P8 照投无票。铸新票缺 `summary` 时 decision 取投递正文首行（判定者漏给不该让整条链路无票）；续投缺省沿用票面。steer 并入派活无独立 run，随主收束帧的配对表 cascade 一并结算（否则永远在飞、票面卡 working）；投递失败 / 配对条目超时 / 通道停用三路显式 settle 为 failed。

线程直通（cr-1602 B6，架构档 G3）：带线程键的入站消息命中本 scope 已有的票（有派活——有会话可续投）时不起判定 run，以 continue 形态续投到票的**最近派活会话**——过与判定者 dispatch_task 同一三闸（`continueGates`）、同一事务尾（`dispatchQueued`：register → 配对登记 → 投递）；消息自身的配对条目即派活条目（入站键为派活 requestId，run 绑定 / 终稿回程走它，不另登记「来源条目」）。目标会话有活跃 pending → steer 注入（补充材料语义），否则 queue。无归属 / 票已撤回（register 拒）/ observed 票（无会话）/ 三闸拒 → 照常判定；投递失败 → 取消该条目并直接告知用户（直通没有判定者兜底，不留到超时误报）。票的线程键在诞生时从来源消息继承（续投只补缺不覆写）。

### 3.1 事件表（状态唯一写入口）

| 事件 | 谁发 | 效果 |
|---|---|---|
| register（不带 ticketId） | dispatch_task 行内执行体 | 铸新账 + 首派 |
| register（带 ticketId） | 同上 | scope 须一致、cancelled 拒、未知按铸新；observed 即升 explicit；done / recoverable 开新轮；追加派活；线程键铸新即继承、续投补缺 |
| observe | inbound 强度 Gate（inferred 触发） | 铸 observed（带线程键则票面继承） |
| tool/result 帧 | 帧订阅分流（cr-1603） | 归属到在飞已绑派活 → 循环判据计数；命中 → 介入（§3.5） |
| run-started 帧 | 帧订阅分流 | `runMeta.ticketId` 在场 → 填派活 runId、建索引 |
| run/settled 帧 | 帧订阅分流 | 索引命中 → 记 outcome、`finish` 落条目；未关闭 interaction 出账 |
| interaction 开 / 关 | 既有 interaction 管线分流 | 开：按 `key` 归「该会话最近的派活」记 blocker（cr-1613——等人是会话的待办事实，不再要求在飞且已绑 run）；关：`replied` ∪ `closed` 出账（§3.7）；不参与结算 |
| 对账补结 | 60s 扫首位（`sweepReconcile`；启动恢复同路，cr-1622） | 回读会话账本收束切片，按收束帧同形重进 `onFrame`——两账结算、回程、结束通知与帧路径同一条（§3.7） |
| settle | inbound（投递失败 / 配对超时 / 通道停用） | 记 outcome + 原因 |
| cancel | `inbound/tickets` RPC（面板 stop；cr-1612 起看护三级只通知、不再 cancel） | → cancelled；作废配对表未起派活（§3.2） |
| recordIntervention | 看护（循环 / 停滞 / 预算） | append-only 落 `interventions[]`；level 按本轮此前介入次数派生（预算不占阶梯） |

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
| scope 过滤 | 全量（cr-1899 判定会话全局一条：所有入口 / 用户的票一张表，票行带通道标签；userIsolation 过滤退役） |
| decision 不截断 | 判定者理解「这件事是什么」的唯一线索 |
| dispatches 压缩 | 每派活一行：会话键末 8 位 · 状态 · 轮次 |
| 等人置顶 | `blockers` 非空排最前 |
| chainPending 标注 | 「不可续投」 |
| 线程键标注 | 票带 thread → 「线程 <键>」（cr-1602） |
| 介入标注 | 「看护已介入 N 次」（cr-1603） |
| 总量上限 | 按任务数截断，省略项计数 |

### 3.5 看护（任务账旁策略）

| 检测 | 主路径 | 判据 |
|---|---|---|
| 循环 | 事件（`tool/result` 帧） | 同一错误重复 N 次 / 同一步骤反复 |
| 预算（缺省不限，cr-1608） | 事件（`run/settled` 触发观测） | 派活 runId → 会话账本 usage，跨轮累计；缺省 0 = 不判越线 |
| 相位超时（cr-1613） | 定时扫（读宿主壳状态镜像） | thinking 持续超阈值 / 排队超阈值 / 壳报 run 不在飞而账面未收束 ⇒ 丢帧的收束已由本拍首位的对账补结办掉（cr-1622），相位扫只对回读过的在飞派活判；等人（会话桶 pending 非空）不判、acting 时长无关 |

| 介入 | 去向 |
|---|---|
| 一级 nudge | 执行会话（事件信） |
| 二级 escalate | 判定会话 |
| 三级（级别词沿用 stop，cr-1612） | **只通知**——再投判定会话一封升级信，写明「已连续 N 次介入未改善、未自动撤回」；撤回权留给人（面板 stop） |

介入记录 append-only，按 ticketId 键；循环与相位超时共用同一阶梯计数。

落地细则（cr-1603 / cr-1612 / cr-1613，`packages/ac-inbound-row/src/custody.ts` 纯逻辑 + `service.ts` 接线）：

| 项 | 规则 |
|---|---|
| 配置 | 通道级 `custody`：`enabled`（缺省 true）/ `loopRepeats`（缺省 3）/ `budgetTokens`（**缺省 0 = 不限**；跨轮累计）/ `thinkingMs`（模型调用相位超时，缺省 10 分钟）/ `queuedMs`（派活排队未起 run 的超时，缺省 10 分钟；两项须短于 pendingTimeoutMs 才赶在配对表过期前）；数值 0 = 关该检测。账本写入时长判据 `stallMs` 已随 cr-1613 退役（旧键不再识别） |
| 循环 | `tool/result` 帧只对本账在飞已绑 run 计数：同一错误（压空白后的文本签名）在最近 10 条失败结果里重复 ≥ N（被成功调用隔开也算），或同一步骤（名 + 参 + 结果摘要）**连续**重复 ≥ N（读 → 改 → 测的验证循环不会连续同形，只认连续以免误伤）；命中后该 run 计数清零（下一次检测需重新累积——三级靠这个拉开）；run 收束即释放 |
| 预算 | 派活收束（帧 / 对账）把 run-end 行 usage 的累加轨落 `dispatches[].usage`，票累计 = 各派活之和（**记账与闸无关，恒保留**）。cr-1608：缺省 `budgetTokens = 0` = 不限——不判越线、不介入、不投信；显式阈值也只登记一条 `interventions[]` 观测记录 + 日志（每轮一次），**不 steer / 不投判定会话 / 不终止 run**。理由：任务中断成本 > 超量 token 成本（用户 2026-12-05 拍板）；老票已有的 budget 介入记录只读展示，不触发任何动作 |
| 相位 | 挂行内 60s 超时扫读宿主 poller 的壳状态镜像（run-state 按会话分桶，见 [run-state-conversation-buckets.md](../session/run-state-conversation-buckets.md) §六；账本写入时长判据随 cr-1613 退役——一步跑得久与真卡死不再同形）：会话桶 pending 非空 = 等人不判；acting 不按时间判（只看循环内容）；thinking 持续超 `thinkingMs`、已绑 run 却不在壳的在途集（整桶缺席 / 换届）→ 嫌疑（丢帧的收束已由本拍首位的对账补结办掉——相位扫只对回读过的在飞派活判，cr-1622）；未绑 run 且会话桶有排队 → 排队超 `queuedMs`。壳不在镜像 / 无相位 = 未知不判（宁漏不误）。介入冷却 = 距本轮最近一次介入不足该判据阈值不再介入 |
| 阶梯 | 按票**本轮**计：第 1 次 nudge（事件信 steer 投执行会话，不带入站绑定键 / ticketId）/ 第 2 次 escalate（投判定会话，锚同重试信、无锚不发）/ 第 3 次起**只通知**（cr-1612：同样投判定会话，写明未自动撤回——中断丢的是上下文与半截状态，等待只多花时间）；排队超时直升 escalate（nudge 对排队中的派活无目标）；续投开新轮即重置 |
| 残留 | nudge 在目标会话无活跃 run 时由会话服务按常规消费（起一轮）。（原「配对表侧无对账」已随 cr-1622 闭环：丢帧的收束由 60s 扫首位的对账补结连回程一起办，见 §3.7） |

### 3.6 回程

| 回程 | 路由依据 |
|---|---|
| 判定终稿 | 判定投递自身登记的 requestId |
| 派活终稿 | 配对表上该条 dispatch_task 的来源三元组 |
| 结束通知 → 判定会话 | 任务账在场时，派活收束后投判定会话一封信（ticketId + 结局），由判定者决定续投或向来源汇报。落地（cr-1600）：配对表命中的收束走既有结束通知信（cr-1491），任务账行（票 id · 本派活结局 · 票面 + 续投提示）随同一封信——不另发第二封；配对表未命中（条目已超时 / 已裁剪 / 记账后投递失败）而账有结算时，以任务账为路由依据投独立的【任务收束】信，回程锚同重试信（无锚不发）。`digestMode` 仍管通知层开关：off / explicit 未声明 digest 的收束直发用户、无任务账信。补强（cr-1618）：通知写明失败原因——收束态按收束词标注（`max-steps` 的末步旁白非空不再读成「正常完成」），任务账行给失败派活带原因括注（收束词标注 / 显式结算 `reason`），同轮其余已结算派活连同原因另起一行；起跑前拦截（veto）的派活经收束兜底当场结算，不等配对超时（[run-finish-vocabulary.md](../session/run-finish-vocabulary.md) 规则 7） |
| 提问 / 审批卡 | 该 run 所属会话上在飞且已绑 run 的派活的来源 |

### 3.7 账的持久化、容错与开关

| 项 | 规则 |
|---|---|
| 文件 | `meta/inbound-tickets.json`（与 pairings 同目录）；tmp + rename 原子写 |
| 坏文件 | 空表 + 告警（与配对表 `loadTable` 同策略），不阻断通道行启动 |
| 写失败 | 告警、本次不记账、**投递照常**（架构档 P8） |
| 开关 | `ticketLedger.enabled`（缺省 true）；false = 不加载账、不写文件、判定输入无任务段、`inbound/tickets` 返回 disabled |
| 启动恢复 | 账面载入即用；丢帧的收束由 60s 扫首位的对账补结连配对表回程一起办（cr-1622）——载入时不单边结算：先结算会撤 run 索引，重放时补不回任务账行 |
| 对账补结（cr-1622） | 60s 扫首位（先于相位扫与 expire）：回读在飞配对条目（steer 并入除外）所在会话的收束切片，按收束帧同形重进 `onFrame`——已绑 run 按 runId 命中；未绑派活 / 判定条目按 run-end 行的驱动信封 id 结构命中（同 cr-1618 收束兜底的键；判定投递的信封 id 自 cr-1623 起也落条目）；无在飞配对条目的任务账派活只结算票面（条目已超时 / 已裁剪的另投任务收束信，条目 settled / sent 的不投）。不猜：读不到 / 词外 / completed 无终稿行（压缩收束、读尾截断）一律不动，仍走超时 |
| 开关生效 | 通道级键、行级单表：任一运行通道要账即载入并落盘；全部关闭即卸载（内存态丢弃、不写文件；盘面保留，重开原样载回）；随 reload 热生效 |
| interaction 归属 / 出账 | 开：按 key 归「该会话最近的派活」（cr-1613——等人是会话的待办事实，run 收束后等人仍在：提问后 run 即收束，回答唤起新 run；派活结算不清 blockers）。出账：`replied` ∪ `closed`——审批卡消费方（ac-permission-gate）答复后不 close，只认 `closed` 会让等人置顶在用户批准后仍挂着 |
| stop（B1 账面 + B2 协作） | 票 → cancelled，返回待作废的派活 requestId；配对表里这些派活条目 → cancelled（确定）+ 活壳 queue-remove / interrupt（尽力、异步，§3.2 落地细则） |
| 派活结算三路（B2） | 投递失败（`po.dispatch` 抛）/ 配对条目超时（`sweepExpired`）/ 通道停用（`expireChannel`）→ 在飞派活 `settle` 为 failed + 原因；steer 并入派活随主收束帧结算（`settleMerged`） |
| 判定输入任务段（B2） | `receptionText` pending 表之后并入 `forScope` 投影（§3.4）：上限 20 件按任务数截断，等人置顶 + 新→旧（截断保住最近的），账停用无此段 |
| retry | 账面零写入（不在显式写四类）：投判定会话一封重试信（ticketId + 任务 + 上轮结局；回程锚 = 该票的派活 / 来源配对条目），由判定者决定续投或向用户说明。仅 recoverable / done 可重试；无锚（条目已裁剪 / 在飞 / 通知在飞）不发 |
| 强度 Gate 与账开关 | bot 作者恒不起判定 run（闸门语义属强度，不属账）：账停用 / observe 失败 → 丢弃记日志，不回落判定；幂等按任务账 origin（`seenOrigin`——bot 消息无配对条目，配对表去重对它失明）（cr-1601） |
| 看护配置 | 通道级 `custody`（见 §3.5 落地细则）；看护随账停用一并静默（无账即无在飞派活与介入记录面）（cr-1603） |

## 四、分批切分

| 批 | 内容 | 前置 |
|---|---|---|
| **B0** | `ac-ticket-core` 纯库：`Ticket` / `TicketTable`——register / observe / onRunStarted / onRunSettled / onInteraction / settle / cancel / 结算单点 / `forScope` 投影 / `chainPending` 派生 / `toJSON`·`fromJSON` | — |
| **B1** | inbound 行装配账：持有 `TicketTable`、`meta/inbound-tickets.json` 持久化、开关、帧与 interaction 订阅点分流、`inbound/tickets` RPC（读面 + stop / retry）。**此批不改派活路径**——账只观察 | B0 |
| **B2** | dispatch_task 接登记：执行体接 `ticket` / `summary`；铸会话后、配对登记前 register（fail-soft，插入点见 §3.0）；信封 meta 与配对条目带 ticketId；判定输入并入任务段；`pendingInteractions` 改 FIFO；`dispatch_status` 增任务维度；取消协作；结束通知 | B1 |
| B3 | G1 强度：`InboundMessage` 作者类型标注；inbound 强度 Gate（幂等之后）；inferred → `observe`（落地 cr-1601） | B2 |
| B4 | G5 看护：行内策略模块——循环 / 预算订阅帧面、相位定时扫（扫首位的对账补结之后，§3.5）；介入三级（落地 cr-1603；三级只通知 cr-1612、判据改相位 cr-1613） | B1 |
| B5 | G6 面板：前端行读 `inbound/tickets`；stop / retry 调同一 RPC | B1 |
| B6 | G3 线程键：`InboundMessage` 增线程键；Ticket 增 `thread?`；`inbound/tickets` 增按线程查询；同线程键后续事件直通续投（落地 cr-1602） | B2 |
| B7 | G2 事件源：新适配器包（纯库）+ 游标持久化；作者类型映射到强度。落地（cr-1607）：`ac-event-source`——`EventSourceProvider` 拉批契约 + 文件游标存储（tmp + rename 原子写，坏文件按空表）+ `createEventSourceAdapter`（ChannelAdapter；先投递后推进游标、首启缺省只落水位、失败退避 / 连败熔断）+ GitHub Actions runs provider；事件 → `InboundMessage`（`from.id` = 事件源身份，如 `git`；机器作者 → `author:'bot'` 复用 B3 强度 Gate；PR 号 → 线程键）。装配经 inbound 行既有 `adapterFactories` 注入点，**行本体零改动** | B3 |
| B8 | G4 timer 落点：timers 行「投递到判定会话」选项；**投递方式改 `queue`**（现 `steer` 会注入在跑的判定 run）。落地（cr-1604）：`TimerAction.to:'reception'` + `channel`（纯库校验：须同给、与 task / conversationId / target 互斥）；仅全局条目可用（判定会话不属于任何 Agent——Agent 私有条目 save 拒）；落点解析归通道行服务面 `inbound.deliverTimerWakeup`（timers 行 use-time 软取，行缺席 / 通道未运行 = 投递失败退避，不回落自会话）。**cr-1861 随全局定时条目退役**（G4 缺口重开，见架构档 §五） | B2 |
| 独立 | G7 执行面边界：补测试锁住「worker runMeta 不含 inboundRequestId」（cr-1606） | cr-1606 |

B0 落地 cr-1598、B1 落地 cr-1599、B2 落地 cr-1600、B3 落地 cr-1601、B6 落地 cr-1602、B4 落地 cr-1603、B8 落地 cr-1604、B5 落地 cr-1605、B7 落地 cr-1607（均 2026-12-05）。

## 五、测试标准

| 批 | 必跑 |
|---|---|
| B0 | `npx vitest run packages/ac-ticket-core` + `pnpm typecheck` |
| B1 | + `pnpm test` 全量（动了宿主侧装载行源码）；不增行、不动 `host.yml` |
| B2 | + `pnpm test:integration`（动了派活链路） |
| B3 / B6 / B4 | 定向 vitest（`ac-inbound-core` / `ac-ticket-core` / `ac-inbound-row`）+ `pnpm test` 全量（动了契约与宿主侧装载行源码；`pnpm test` = all 档含 integration） |
| B5 | + `pnpm webui:typecheck` + `pnpm --filter ac-ui-app build:channel`（命令住 `apps/ui`，根无 `build:channel` 脚本） |
| B7 | 定向 vitest（`ac-event-source` 单测 + `ac-inbound-row` 全包）+ `pnpm typecheck` + `pnpm check:deps`（纯库 + 行仅测试依赖，不增行、不动 `host.yml`） |
| B1 / B2 落地后运行时验证 | `restart_host`（ac-inbound-row 是宿主侧装载行） |

## 六、验证目标

| 批 | 做完后世界应有的样子 |
|---|---|
| B0 | `TicketTable` 单测覆盖：铸账 / 续投 / 未知票铸新 / 五态结算 / 取消拒后续 register / `forScope` 隔离 / `chainPending` 派生 / 序列化往返——零 cordis 依赖 |
| B1 | 账在场、派活路径未改：IM 链路行为与改前逐项一致；开关关闭：无 `meta/inbound-tickets.json`、`inbound/tickets` 返回 disabled；坏文件不阻断通道行启动；宿主重启后账面不变 |
| B2 | 一条 IM 消息 → 判定 → dispatch_task → 有 ticket；worker 收束 → 记 outcome；register 抛错时派活照投；开关关闭时同一链路 e2e 仍通、回发不变；取消后账面与配对表一致 |
| B3 | bot 作者的 IM 消息只产生 `observed` ticket，不起判定 run |
| B4 | 人为让 worker 循环 → 看护按阶梯介入（nudge 投执行会话 → escalate 投判定会话 → 三级只通知，不撤回）；人为丢一帧收束 → 60s 扫首位的对账补结连回程一起补、票面记结局，相位扫不误判为停滞（cr-1622） |
| B5 | 面板显示等人 ticket 置顶；stop 后该 ticket 的未起派活不再执行；retry 经判定者 register 续投（前端行 `ac-client-ui-tickets`：纯派生与 RPC 契约单测 + `pnpm webui:typecheck` + `pnpm --filter ac-ui-app build:channel`） |
| B6 | 同线程键的后续事件不触发判定 run，直接续投到所属 ticket |
| B7 | CI 事件进判定；作者类型 bot → observed。落地（cr-1607）：人作者 CI 事件 → 判定投递（配对条目按事件 id 幂等）/ 机器作者 → 只登记 observed（无配对、无判定 run）；游标落盘跨重启续拉、已投递事件不重拉；适配器纯库、行本体零改动（只经 `adapterFactories` 挂载） |
| B8 | timer 唤醒投到判定会话；判定 run 在跑时唤醒排队而非注入（信封无 `delivery` 字段 = 事件缺省 queue）；委派账随通道端同卷 `reception/delegations/<uuid>`；未配 `to` 的条目行为逐字不变（仍 steer + 自会话键 + `agents/<t>/delegations` 卷）。cr-1861 退役后本目标不再有对应面 |
| G7 | 测试断言 worker `runMeta` 无 `inboundRequestId`（cr-1606：`ac-shell-conversation` 壳侧成形点 + `ac-host-webui` stream-bridge 真链） |

## 七、Agent 自己的任务账（cr-1970 2026-12-23 第一步 · cr-1973 第二步第一批 · cr-1976 第二批 B · cr-1978 第二批 A · cr-1979 第二批 C）

Agent 派子 Agent 的活也记成票——同一张 `ac-ticket-core` TicketTable（§三 / 架构档 §4.2 的管理规则原样复用，不复制），**不经判定**（架构档 §三「agent → agent / subagent 否」）。inbound 行的票（`meta/inbound-tickets.json`）与它互不读，来处只经 `parent.ticketId` 引用。

| 项 | 落地 |
|---|---|
| 装配 | `packages/ac-shell-subagent/src/tickets.ts` TicketStore：一票一文件 `agents/<leadId>/tickets/<ticketId>.json`（tmp + rename 原子写；register / run-started 绑 / after-run 结算 / cancel / appendUpdate 后落盘），boot 目录扫描装表（坏文件跳过 + 告警，表级坏按空表起步）；scope = `{channel:'agent', openid:<leadId>}`——不透明串，本壳全部票的相等键 |
| 票面扩展 | Ticket 加可选 `parent`（lineage：`{ticketId, kind: 'external' | 'agent'}`——cr-1973 起词；旧词 `'inbound'` 是「不在本账」的缺席默认，谎称了来源，盘面存量 parseTicket 宽进映射）与 `updates[]`（`{at, from, kind, summary, artifacts?}`，append-only 上限 20——到顶丢最旧 note，milestone / blocked 不丢）；缺席即省略，inbound 行零影响、存量盘面零迁移 |
| 工具面（不新增工具） | `spawn_subagent.ticket`：`'new'` 铸票（decision = brief.objective ?? task 首行；parent 自动取 call.meta.ticketId——本账的票 → agent〔子开孙〕，否则 → external〔上游票不在本账：inbound 票 / 他 Agent 票 / 已裁剪票，不校验不谎称〕）/ 已有 id（可只给末段）续票追加派活（同轮扇出 / 开新轮由账判）/ 缺省不入账；不存在（最近名；末段多义列出命中、要全 id）/ 已撤回 / 缺判定摘要 → ok:false，校验先于并发闸。`subagents.ticket` 查票面（票头 / dispatches〔子 id / displayStatus / outcome / usage〕/ updates / blockers）。`stop_subagent.ticket` 整票取消（与 subagent_id / delete 互斥——票取消无「收割」语义）：账 cancelled + 在飞子 interrupt（已绑 run）/ removeQueued（未起——队列条目 id = `'spawn-<uuid>'`，deliver requestId 定形） |
| 票到子 | 快照是配置不存票：随首信 `conversation.deliver` 的 `meta.ticketId`（inboundRequestId 同路）进子的 run meta → 任务书块「所属票」行（首信正文）/ 子的 submit 写票 / 子再派孙的 lineage；续聊投递同带 |
| updates 写入 | 订阅 `tool/after-execute`：submit 成功 ∧ call.meta.ticketId 在场 ∧ 本轮契约非 stop:true（机制轮一报了之的不是登记型）→ appendUpdate（blocked / 带 artifacts → milestone / 否则 note；摘要截 400）→ lead 会话通知：事件信封 origin `'job'` + steer（ac-jobs wakeup / 子完成回执同链），同票 5s 窗口 digest（N 条 → ≤2 次唤醒），blocked 直投；lead = 派活会话的发起会话（子开孙上溯到顶层——子会话不通知）；不投给发起 updates 的会话自己；写票同时按 (conversationId, runId) 记账（该 run 追加过 update） |
| lead 注入 | `loop/before-run`：lead 会话（非子会话）有在飞票（working / recoverable）才注 `<active_tickets>`（每票一行：末 8 位 · status · decision 首行 · 在飞 / 等人）；块指纹水位锚（`tickets/.anchors.json`——内联实现，**待并源** ac-core-utils anchor-map）+ 回放在场判定（ac-skill cr-1249 同构）；子会话不注入 |
| 结算 | `loop/after-run`（带 finish / usage——`conversation/run-settled` 只有三键）→ onRunSettled；该 run 有 update 记账 → 投 lead「收束态」（结局 / 步数 / 用量，不带终稿），conversation 行 notifyCompletion 经读面 `subagents.ticketUpdateNotified` 消费记账、跳过带终稿的完成回执（验收跟进 M1：此前双份、闲时两次拉起；读面 use-time 软取，行缺席即现状）；无人消费的记账在 conversation/run-settled 按会话扫掉 |
| 对账补结（cr-1973） | 帧是通知不是账本（架构档 §4.2 #1，与 inbound 行 §3.7 同规则）：壳重启窗口丢帧（run-started / after-run 都不来）的在飞派活，boot 装表后立即 + 60s 扫子会话账本（`readDomainFacts(dir).runs[].end`——进度派生同读面）的 run-end 事实补——已绑 run 按 runId 命中；未绑派活（run-started 也丢）先按驱动信封 id 结构命中（run-end 行 `envelopeId` = 首信 deliver 定形的 `'spawn-<uuid>'` = 派活 requestId，cr-1618 同键），行缺该键取派活时刻（票 createdAt）起最早一条（一派活一会话，首 run 即派活的 run；续聊 run 不绑账）。补绑 + 补结走 `onRunStarted` → `onRunSettled` 与帧路径同一结算单点；账面修正不是事件，不投 lead 通知；无 run-end / 词外 / 账本读失败不动，下拍再扫 |
| 等人接账（cr-1973） | 壳内订阅 `durable-interaction/opened` / `replied` / `closed`（cordis 事件不出进程——durable-interaction 是壳行，壳内直接订阅；宿主侧 inbound 行经旁带流帧，cr-1709）：开 → 按 key（= 子会话键）归「该会话最近的派活」记 blocker；`replied ∪ closed` 出账（§3.7 同裁决）。`<active_tickets>` 候选集扩为在飞 / 等人票（子提问即收束，run 收束不出账——done 票仍等人要可见），等人置顶；`subagents({ticket})` 已带 blockers。状态不是事件，不投通知（子的卡走既有 `send_subagent({answers})` 代答链路）；lead 自己会话的提问 key 无派活归属，账不动 |
| 等人沿链可见（cr-1978） | blocker 只住在等待边所在的票上（sub-worker 等人落子票，lead 票自身 blockers 恒空）——祖先视图是读侧派生、不复写：`TicketStore.childrenOf` / `descendantsOf`（lineage 边 `parent.kind='agent'`，guard 16 + visited 防环）/ `downstreamBlockersOf`（后代 blockers 并集带所在票 id）；`active()` 候选 = 在飞谓词 ∨（非 cancelled ∧ 下游等人），置顶 = 自身 ∨ 下游等人、新→旧；`<active_tickets>` 子票行尾「↑ 票 <末 8 位>」、有下游等人时「下游等人 N（子票 …）」、recoverable「最近结局 failed（reason ?? finish 前 80 字）」通用尾注（不按 reason 前缀特判）、块头补「沿 ↑ 找到发起提问的子会话代答」；`subagents({ticket})` 加 `lineage{children, waiting_downstream}`（全 id；parent 仍是票面顶层字段）。孙等人不通知顶层 lead（cr-1973 裁决 5 维持——可见即可）；宿主读面 `isTicketActive` 的下游派生另批 |
| 等人对账（cr-1978） | 帧是通知不是账本，`agents/<id>/interactions.jsonl` 才是等人的账本。同拍序 **reconcile → interactions → expire → stall**（boot + 60s，订阅之后）。`TicketStore.reconcileInteractions(openOf)`：候选会话 = 非 cancelled 票的非 cancelled 派活会话（attribute 口径不限在飞）；`openOf(cid)` = `durableInteraction.list({state:'pending', key})`（内存投影；不按 kind 过滤——与订阅口径一致，裁决 3）；加缺（open − have：硬杀落在 store.append 与 emit 之间 / 存量票）→ `onInteraction(opened)` 与帧路径同一入账函数；去陈（have − open：记录非 pending / 缺席——cr-1974 扫只处理 pending，关事件丢失永不自愈）→ `onInteraction(closed)`；行缺席 / 读失败不判；账面修正不投通知；落盘经 persist 单点 → `tasks/updated` interaction |
| 停滞判定（cr-1978） | 会话级事实判据（不猜）：在飞派活 ∧ 本壳任务 ∧ 该派活无 blocker（等人不是 stall）∧ `isRunActive(cid) === false`（true = 慢思考 / 长工具 / 首步前，不看步龄——cr-1613）∧ inbox 无 (cid, requestId) 标记（`ledger.inboxList(cid)`——标记在场 = 恢复面会续跑，串行恢复未轮到）∧ 票龄 > `TICKET_STALL_MIN_AGE_MS`（60s，让过 deliver 异步段；续票的新派活由两拍覆盖）∧ 账本无该 run 的 run-end（有则同拍 reconcile 先结）∧ **连续两拍**（service `stallSeen`，条件消失即出表，fiber 释放清理）→ `settleStalled`：`table.settle(requestId, '停滞：…')` failed → recoverable（仍有在飞则 working）+ `deliverTicketNotice` 直投顶层 lead（origin job + steer，不进 digest 窗口；指路续投 `spawn_subagent({ticket})` / 续聊 `send_subagent` / 收口 `stop_subagent({ticket})`，决定权在 lead）。读面经 `StallPorts` 注入（`isRunActive` / `inboxMarkedOf` 任一 undefined、账本读抛错 → 不判不抛）；判据住 ac-shell-subagent（与 inbound `judgePhase` 并源留待第二消费方）；常量具名不设 settings 配置；不 nudge、不重派、不伪造 finish、不进 interventions |
| 宿主侧读面（cr-1976） | lead 票跨 Agent 可见的读面落 **web-api 行内 RPC**（不立宿主行 / `ctx.tasks`——R0b 三问皆否：无宿主侧跨行消费方；升格触发 = custody 跨账停滞判定 / 注意力聚合 / 保留策略出现时，读函数已在 `ac-host-rows/src/agent-tickets.ts` 纯模块、零搬运）。**pull 权威**：`tasks/list { leadId?, conversation?, status?, waiting?, active?, limit?, digest? }` → `{ tasks, total, activeCount, waitingCount, omitted, digest, generatedAt }`（by leadId / by worker〔`dispatches[].conversationId`〕/ 全局；等人置顶、盘面时刻新→旧〔排序键 = 文件 mtimeMs，票面无 updatedAt〕；digest 短路同 runs/snapshot）；`tasks/get { leadId, ticketId }`（全 id / 末段唯一 / 多义报错列 id）。盘直读（cr-824 判定式）：`agents/<leadId>/tickets/*.json` 经 `ac-ticket-core` 导出的 `parseTicket` 单源解析 + per-file (size, mtime) 指纹缓存；跳过 `.anchors.json` / `.tmp` / 坏文件；壳不在场 100% 可答。TaskView = Ticket 原字段 + `leadId` / `updatedAt`(= mtimeMs) / `waiting`。**push 触发器**：TicketStore.persist 单点 `onChange` → 壳 emit `tasks/updated { leadId, ticketId, kind }` → boot 旁带 event 帧直通前端（帧载荷不含票体；对账补结 / 超时出账等账面修正同样上报；写失败零回调、幂等取消不重写不发帧） |
| 注意力面板读面（cr-1979） | 前端读 lead 票的落点 = 既有 reception 面板（主侧边栏前台树）内新树根「Agent 任务」——不新增活动栏面板（`primary-sidebar:domain` 是 elect 席每 panel 一个贡献，并存只能同包内扩展；零壳 / 基座改动，`ac-client-ui-tickets` 内扩展）。`ac-client-ui-tickets/client/leadTickets.ts` 窄化 `tasks/list`（不带 leadId——跨 lead 一次回；不带 status——「全部」即缺席，词表外 fail-loud；limit 100；带上一轮 digest，宿主 unchanged 即保留快照引用）；`buildReceptionTree(snap, leads)` 两源建树——通道根只认 inbound 源，lead 票按 `leadId` 分组（等人多的组置顶）、组内按 **lead 口径**分桶（`waitingOf(account)`：lead = `¬cancelled ∧ blockers`，done 仍等人进「等人中」；inbound 不变）；根排在通道根之后，空 / 读面不可用不画；票叶只读 + 钻会话（不画 stop / retry——撤回权在 lead Agent 的 `stop_subagent({ticket})`，面板写面另批）；活动栏徽章只计 inbound 等人（lead 票等人是 lead Agent 的事）；`ticketOf` 两账并查（输入 chip / 入口策略对 lead 票派活会话同文案）。刷新 = 事件触发重拉（`tasks/updated` ∪ `subagents/updated` ∪ `durable-interaction/*`，去抖 500ms，帧载荷只当触发器、权威值恒在 RPC）+ `onOpen` / `onEpoch` 退避恢复 + 60s 兜底轮询（15s → 60s）。lineage 并列呈现、不按 parent 嵌套（`parent.kind='external'` 不校验上游存在，嵌套不可靠；跨账 join 另裁）。不新增 `./client/api`（shared-modules 不触及，无需 webui:build 配对）。设计输入 = `workspace/home/files/__creator__/research/attention-panel-lead-root-proposal.md` + 裁决 `attention-panel-root.decisions.md` |
| 第二步（未做） | 跨进程等人上报到 inbound 票 blockers[]（cr-1978 只定契约 A3：壳侧事实面已完整——票文件带 `parent{kind:'external', ticketId}` + blockers + lineage 边；宿主按 `parent.ticketId` 读票文件派生 blockers，与 cr-1976 读面同源、零新帧，另批）；审批续跑新 runId 不绑派活（S2，另立 CR）；面板整票取消写面（`subagents/stop` / admin `subagents-stop` 扩 ticket → `stopTicketOp`）；保留 / 裁剪策略 |

验证目标（§六 同形）：`packages/ac-shell-subagent/tests/cr1970-tickets.test.ts`——铸票落盘 / 续票末段 / 拒派位序 / 帧结算 / updates 推导与上限 / digest 与 blocked 直投 / lineage / 整票取消 / boot 装表 / 注入水位；验收跟进：完成通知归一（收束态 + 读面消费即清 + 扫旧）/ 末段多义文案 / ticket·delete 互斥 / interrupt 落空不计 / 表级坏空表 / 续聊 run 不绑账；`ac-shell-conversation` 同壳回执路径读面命中跳过、落空照投；`ac-ticket-core` parent / updates 序列化往返（无字段时字节不变）。cr-1973：对账补结（已绑按 runId / 未绑按结构键补绑 / boot 即扫 / 坏账本跳过 / 不投通知 / 再扫幂等）、等人接账（opened 记 / replied·closed 出 / lead 会话不动 / `<active_tickets>` 带等人并置顶）、`firstRunEndOf` 纯函数、lineage 词 external + parseTicket 宽进。cr-1976：`ac-host-rows/tests/agent-tickets.test.ts`（枚举 / 过滤 / 置顶排序 / 截断 / 坏文件 / 指纹缓存 / digest / 末段解析 / status 归一）、`ac-host-webui/tests/face-tasks.test.ts`（零控制帧 / digest 短路 / 参数归一 / `tasks/get` 报错形）、cr1970-tickets `cr-1976` describe（每种写方法恰一次 emit / 无落盘零回调 / 写失败零回调 / 账面修正同样上报）、ticket-core `parseTicket` 导出断言。cr-1978：cr1970-tickets `cr-1978` 三组——沿链（lead → 子 → 孙：孙等人只落孙票、三票皆列且置顶、行尾「↑ 票」/「下游等人」、lineage 投影、cancelled 祖先不复活；环 / 自指不死循环；render 纯函数尾注）、等人对账（加缺 / 去陈〔非 pending / 缺席〕/ 仍 pending 不动 / 行缺席 / lead 会话 / 审批卡同记 / cancelled 不扫 / boot 装表即对账；零通知；tasks/updated interaction）、停滞判定（已绑 / 未绑两拍 → recoverable + reason + 直投 lead + `<active_tickets>` 最近结局尾注；六防线：inbox 标记在场 / 42 形态 + 慢思考 / 等人 / 读面缺席〔含直构 TicketStore 的判据矩阵〕/ deliver 异步段 / 连续两拍；无发起地不投；两拍表随 fiber 清理）。cr-1979：`ac-client-ui-tickets` tickets-view（`tasks/list` 窄化：leadId / updatedAt 必填、整票同形 parent / updates / usage、digest 短路 unchanged 保引用、坏载荷按空 / null；两源建树：通道根只认 inbound 源、按 leadId 分组、组内按 lead 口径分桶〔done 等人进等人中〕、空 / 不可用 leads 空；`waitingOf(account)` 分叉）+ tickets-store（两源并联一 refresh / 在途共享 / 事件去抖合并 / 60s 兜底 / digest 短路 / 单源降级 / onOpen·onEpoch 退避恢复 / 卸载停止）。

> 变更登记：cr-1585 成文（从 superagent-architecture.md 下潜）；cr-1592 按账定位重写；cr-1593 精简（§3.2 规则表并入架构档 §4.2、删与架构档的对应表、批次重排 B0–B8）；cr-1595 命名统一 ticket，本档改名 superagent-tickets-plan.md；cr-1596 dispatch_task 事务序契约化（§3.0 插入点，关联只住 dispatches[]）；cr-1599 B1 落地（§3.7 增装配细则四行）；cr-1600 B2 落地（§3.0 拒派裁决与结算三路、§3.2 配对表 cancelled 与壳侧作废细则、§3.6 通知同信、§3.7 stop / 结算 / 任务段三行）；cr-1601 B3 落地（§二 处理序行、§3.7 强度 Gate 与账开关）；cr-1602 B6 落地（§3.0 线程直通、§3.1 / §3.4 线程键）；cr-1603 B4 落地（§3.1 帧分流与介入事件、§3.4 介入标注、§3.5 落地细则、§3.7 看护配置）；cr-1604 B8 落地（§二 timer 行基线补落点形态、§四 B8 落地细则、§六 B8 验证目标补卷宗与兼容）；cr-1605 B5 落地（前端行 ac-client-ui-tickets：aux 选区读 inbound/tickets + stop/retry 控面；webui 基座重生成 v6）；cr-1606 G7 执行面边界测试落地；cr-1607 B7 落地（`ac-event-source` 事件源适配器纯库：provider 拉批 + 游标落盘断点续拉 + 作者类型映射，挂载经 adapterFactories 行本体零改动）；cr-1608 预算闸退役（缺省不限、只观测不介入；用量记账保留；§3.5 检测 / 配置 / 预算三行）；cr-1612 / cr-1613 2026-12-06 看护三级只通知、停滞判据改相位、等人归属改最近派活（§3.1 cancel 行 / §3.5 / §3.7）；cr-1616 2026-12-06 run 收束词表统一——结局口径改词 `completed`，max-steps / veto 自壳收束起原样入账、到得了任务账（§二 run finish 取值行；run-state 分桶计划标出的「独立欠项」就此闭环）；cr-1622 2026-12-06 配对表对账补结——60s 扫首位回读会话账本收束切片、按收束帧同形重进 `onFrame`（两账结算 / 回程 / 结束通知与帧路径同一条，不再等配对超时）；未绑派活按驱动信封 id 结构命中；无在飞配对条目的任务账派活经同一 pass 结算；任务账单边 reconcile（启动 / 相位扫）与 `runEndOf` 回读器退役（§二 帧行、§3.1 事件表、§3.5 相位行与残留行、§3.7 启动恢复与对账补结两行）；cr-1623 2026-12-06 判定投递的驱动信封 id 落本批配对条目（`PairingTable.markEnvelope`）——判定 run 起跑 / 收束两帧都丢由对账补结按信封 id 命中，不再等判定超时（§3.7 对账补结行）；cr-1624 2026-12-06 对齐现码——§二 等人归属行补两账分开（cr-1613）、§3.1 interaction 行改「该会话最近的派活」、§3.5 相位行「先 reconcile」改为本拍首位对账补结、§四 B0 与 §六 B0 去 `reconcile`（已随 cr-1622 退役）、§四 B4 改相位定时扫并补 cr-1612 / cr-1613、§六 B4 改对账补结、§五 / §六 B5 的 `build:channel` 纠正为 `pnpm --filter ac-ui-app build:channel`（根无该脚本）；cr-1970 2026-12-23 Agent 自己的任务账第一步（§七）；同 CR 验收跟进（§七 完成通知归一到票、updates 坏形状 fail-loud、末段多义文案、ticket·delete 互斥）；cr-1973 2026-12-23 第二步第一批（§七 对账补结 + 等人接账两行、parent.kind 词 external、验证目标）；cr-1976 2026-12-24 第二批 B（§七 宿主侧读面行、第二步行、验证目标）；cr-1978 2026-12-24 第二批 A（§七 标题、新增「等人沿链可见」「等人对账」「停滞判定」三行、第二步行改跨进程契约、验证目标）；cr-1979 2026-12-24 第二批 C（§七 标题、新增「注意力面板读面」行、第二步行去注意力面板前端、验证目标）。
