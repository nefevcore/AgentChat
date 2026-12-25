# Super-agent 架构（superagent-architecture）

> 性质：域深设计——super-agent 的结构、不变量与边界：以判定会话（前台，reception）为中枢、reception 持有任务账的事件驱动多 Agent 架构。本文只写决策与理由；实现细节在 [superagent-tickets-plan.md](superagent-tickets-plan.md)，通道机制在 [inbound-channel-plan.md](inbound-channel-plan.md)。
> 状态：现行 · cr-1569 2026-12-03 成文 · cr-1582 / 1583 / 1584 2026-12-04 任务账定稿 / 对照现码修订 / 路线 B · cr-1585 2026-12-04 拆分（实现细节下潜 -plan）· cr-1592 2026-12-05 任务回归账定位、归 reception · cr-1593 2026-12-05 精简 · cr-1595 2026-12-05 命名统一 ticket · cr-1596 会话契约引用（关联住 dispatches[]）· cr-1601 / cr-1602 / cr-1603 2026-12-05 B3 强度 Gate / B6 线程键 / B4 看护落地（§2.3 I1 注、§三 边界两行、§4.1 形状、§4.3、§五）· cr-1605 2026-12-05 B5 注意力面板落地（§五 G6）· cr-1608 2026-12-05 预算闸退役（§4.3：缺省不限，只观测不介入）· cr-1612 / cr-1613 2026-12-06 看护三级只通知 / 停滞判据改相位、等人归会话（§2.3 I1 注、§三、§4 概念表、§4.1、§4.2、§4.3、§六）· cr-1616 2026-12-06 结局口径改词 `completed`（§4.2 #4——run 收束词表统一）· cr-1622 2026-12-06 对账补结（§4.2 #1、§4.3——丢帧的收束连回程一起补，配对表不再等超时）· cr-1624 2026-12-06 落地标注补齐（§1.2 缺席态措辞、§三 定时唤醒行、§五 G0 / G4 / G7）· cr-1861 2026-12-19 定时唤醒经判定的 reception 落点随全局定时任务退役（§三 定时唤醒行、§五 G4 缺口重开）· cr-1890 2026-12-19 前台会话入口落地（§五 G6：aux 注意力面板退役，改主侧边栏前台树 + 判定会话可从 WebUI 打开介入——reception-web-entry-plan §七）· cr-1898 2026-12-20 channel:webui——WebUI 运营者前台作为虚拟通道（§2.2 直聊注、§三 边界线：运营者任务经入站链 → 判定 → dispatch 登记；IM 判定会话介入保持不进账）· cr-1900 2026-12-20 判定会话全局一条（§〇 中枢在哪：判定者是职位不是 Agent，`inbound.reception` 全局块；通道级判定者与 userIsolation 退役——reception-global-session-plan）· cr-1970 2026-12-23 通用任务账第一步（§4.1 形状 parent / updates；Agent 自己派活的票与 inbound 票同表不同卷）；同 CR 验收跟进（§〇 账位行 / §三 分界线注：壳内 lead 票为第二本账）· cr-1973 2026-12-23 通用任务账第二步第一批（§4.1 parent.kind 词 external；§4.2 #1 对账补结与 §四 等人行：壳内 lead 票同规则——boot + 60s 扫子会话账本、durable-interaction 开 / 关接 blockers）· cr-1974 2026-12-23 等人超时出账（§四 等人行：壳内票扫按 TTL close 超龄 pending；两账等人定义分叉记档）· cr-1976 2026-12-24 通用任务账第二批 B（§〇 账位行：宿主侧只读投影 = web-api 行 RPC 盘直读 + `tasks/updated` 触发帧，不立行与升格触发条件；§五 G6 注：lead 票读面就位、per-Agent 门控待议）· cr-1978 2026-12-24 通用任务账第二批 A（§四 等人行：等人沿链可见〔读侧 lineage 派生，不复写祖先票〕+ 等人对账〔interactions.jsonl 是账本、帧是通知〕；§4.2 #1 / #2：壳内停滞 = 对账之后的残余面 → 显式 settle；§4.3：判据住 ac-shell-subagent、读面 ports 注入）· cr-1979 2026-12-24 通用任务账第二批 C（§五 G6：lead 票进前台树「Agent 任务」根——与 inbound 账并列呈现不合并、等人按账分叉、徽章只计 inbound 等人）。
> 读者：动判定会话 / 任务账 / 配对表 / 事件接入的人；评估「系统里哪些路径受结构化分派保护」的人。

## 〇、一句话

**任务态是 reception 的第二本账：配对表管消息，任务账管任务。摘掉任务账，IM 链路分毫不变。**

| 问 | 答 |
|---|---|
| super-agent 是什么 | 一个**判定中枢** + **一本任务账**：无人在场的触发先经判定，再决定派给谁、以什么授权派；账让「一件事」跨消息、跨会话、跨轮次之后仍被当作一件事 |
| 中枢在哪 | inbound 前台——**全局一条**长滚动判定会话（cr-1899：判定者是职位不是 Agent，`inbound.reception` 全局块指定 agentId / tools / workspace / timezone；所有入口通道的判定都落同一会话，跨源不并批），工具面只有路由 / 读面 / 回执 |
| 任务账在哪 | inbound 行内——`ac-ticket-core` 纯库 + 行装配，与配对表同根不同卷；**业务账，不是系统基础**。Agent 壳内另有第二本账（cr-1970：lead 票——`ac-shell-subagent` 装配同一纯库，一票一文件 `agents/<leadId>/tickets/`），与 inbound 账互不读字段、来处只经 `parent.ticketId` 引用；定位仍是业务账（cr-1592 不改）。**宿主侧只读投影**（cr-1976）：跨 Agent 可见的读面 = web-api 行内 RPC `tasks/list` / `tasks/get` 盘直读（读函数住 `ac-host-rows` 纯模块，解析经 `ac-ticket-core` `parseTicket` 单源）+ 壳 `tasks/updated` 旁带帧只触发重拉——不立宿主行、不立 `ctx.tasks`（R0b 三问皆否）；出现宿主侧跨行消费方（custody 跨账停滞判定 / 注意力聚合 / 保留策略）时再升格，读函数零搬运 |

## 一、为什么是账、为什么归 reception

### 1.1 要解决的问题

| 问题 | 结构解 |
|---|---|
| 委派不稳定 | **恒过判定**：无人在场的触发不直达执行会话，判定者自身不能执行——「是否分派」从提示词纪律变成结构不变量 |
| 人的注意力是上限 | **等人是一等事实**，置顶可见 |
| 上下文随执行体碎裂 | **账外置于会话**：执行会话只是任务的一个绑定 |
| 授权随触发泛滥 | **授权只来自模板**：触发者与判定者都只能在运营者定义的空间内选择 |
| 异常不是崩溃 | **任务级看护**：盯账不盯进程 |
| 一件事散成多条消息 | **任务账**：任务有自己的身份与生命周期，不寄生在配对字段上，不随消息账裁剪 |

### 1.2 任务账是业务账

一个模块是基础还是业务，看**系统摘掉它还剩什么**。任务账缺席时（`ticketLedger.enabled = false` 即此态），IM 收发 / 判定 / 派活 / 回发完整运行；恒过判定、授权只来自模板、宁漏不误、fail-closed 这些系统不变量没有一条需要它——需要它的是长任务、多会话、多轮、注意力置顶，是业务诉求。

所以它的设计问题不是「边界在哪、谁依赖谁」，而是**账怎么管**（§4.2）。它归 reception，因为触发、判定、派活、回程都在这里，账跟着派活走。独立落在账的属性上——自己的身份、生命周期、保留策略、状态机；不落在宿主行与依赖方向上。

### 1.3 原则

| # | 原则 |
|---|---|
| P1 | 判定智能租用、机制状态自有——两本账都是宿主侧机制状态，不随判定者 |
| P4 | 全部介入走信封，不操纵任何 Agent 的内部状态 |
| P5 | 宁漏不误：回发归属按 (conversationId, runId) 精确命中 |
| P6 | fail-closed：白名单空即全拒，模板非法即拒派 |
| P7 | 账自持：配对表与任务账是两本账——不互读字段、各自裁剪；关联只经键（§2.2） |
| P8 | 账是增强不是依赖：任务账停用或写失败，派活照投、判定输入退化为仅配对表 |

## 二、结构

### 2.1 一行两账

```
触发源 ──▶ 判定会话 ──dispatch（三闸）──▶ 目标会话 run
               │  ◀── 回执 {requestId, conversationId, ticketId?}      │ 帧 run-started / run/settled
               ▼                                ▼
        ┌──────────── inbound 行 = reception（宿主）────────────┐
        │  配对表（消息账）             任务账（业务账）             │
        │  requestId → 来源 / 会话 / run / 送达   ticketId → 派活 / 结局 / blockers │
        │  meta/inbound-pairings.json            meta/inbound-tickets.json            │
        └── 同一帧订阅，两账各写各的；任务账缺席，配对表照常 ──────┘
```

生命周期：任务账 = 任务的，配对表 = 消息的，判定 / 执行会话 = 会话的。两账同住 inbound 行——摘行一同冻结；换判定者、换通道实现，两账零感知。

### 2.2 三个关联键

| 键 | 流向 | 用途 |
|---|---|---|
| requestId | dispatch → 两账 | 派活条目的身份（`dispatches[].requestId` 即配对表主键） |
| (conversationId, runId) | 帧 → 两账 | `run-started` 绑 run、`run/settled` 结算；配对表关 pending 回发，任务账记结局 |
| ticketId | dispatch → 信封 `meta` → 配对条目 / `run-started` 帧 | 任务账铸票后写入，并据帧建 runId 索引；配对条目原样留存，供取消时定位未起派活 |

进账恒经 reception：源 → 判定 → dispatch → 登记。WebUI 直聊（人在场）默认不进账——运营者自己的任务走 **WebUI 运营者前台**（channel:webui，cr-1898）：它是一条虚拟通道，发言经入站链 → 判定 → dispatch 登记，票 scope = webui × operator；对 IM 判定会话的介入（查询 / 纠偏）仍不进账。

ticket ↔ conversation 关联不另设表：`dispatches[].conversationId` 即关联（自带轮次 / runId / 结局）；dispatch→会话链的契约（会话先在 / origin+channel / 配对先于投递）见 [dispatch-session-contract.md](dispatch-session-contract.md)。

### 2.3 不变量

| # | 不变量 |
|---|---|
| I1 | 无人在场的触发，执行 run 之前必经一次判定；**唯一豁免：等人交互的答复**（它驱动已判定任务的后续 run——cr-1610 起提问后 run 即收束、回答唤起新 run；再判 = 等人的任务永远等不到答案）。两条不违 I1 的路径：bot 作者不起执行 run（inferred → 只登记，cr-1601）；线程键命中已判定的票是**续投不是新触发**——票在诞生那次已过判定，结构化直通只是省掉对同一件事的重复判定（cr-1602） |
| I3 | 任务身份是 ticketId，不是会话、不是执行者、不是某条消息；一个任务可以换会话、换 run、开新轮 |
| I8 | 人可撤回任一在飞任务：账上 cancelled（确定）+ 作废配对表里未起派活（`ac-conversation.removeQueued`，确定）+ 已起 run 经 stop 面中断（尽力） |
| I14 | 同会话多派活有序由 conversation 的 queue 保证；任务账只派生 `chainPending` 供判定输入标注，不放行、不拦截 |

## 三、边界：哪些路径经判定

| 触发源 | 经判定 | 理由 |
|---|---|---|
| IM 新消息 | 是 | 人在远端，不在任何会话现场 |
| IM 等人交互的答复 | **否（显式豁免）** | I1 的唯一例外 |
| IM 线程后续事件（命中已有票） | 否（结构化直通，cr-1602） | 同一件事的续投：票已过判定；无归属 / 已撤回照常判定 |
| IM bot 作者 | 不起判定 run（cr-1601） | inferred 强度：机器作者不得命令判定，只登记 observed 票供判定者与面板看见 |
| 代码托管 / CI / 环境事件 | 是（cr-1607 接入：`ac-event-source` 拉取式适配器；作者 bot → observed） | 无人触发、高频、作者可为机器 |
| 定时唤醒 | 否（cr-1604 曾落地 reception 落点；cr-1861 随全局定时条目退役——定时唤醒恒直投 Agent 自会话，G4 缺口重开） | 无人触发；直投自会话由 Agent 自判，恰是委派不稳定的形态 |
| agent → agent / subagent | 否 | 发起方是运营者配置的智能，再过判定等于不信任它 |
| WebUI 直聊 | 否 | 人在场 |

分界线：**有应答能力的端点发起的投递不经判定；无人在场的触发源必经判定。** 不经判定的源若要进账，须经 reception 登记——**运营者是第一个这样的源**（cr-1898 channel:webui）：WebUI 运营者前台建成虚拟通道，运营者发言走 IM 同一条入站链（白名单 / 幂等 / 配对登记 / 判定信带入站锚），判定者派活即登记；差别只在出向——webui 适配器不发送，终稿 / reply / 结束通知产出落判定会话通信卷给运营者读，决策卡不转发（WebUI 待答卡作答）。**内部告警是第一个无人在场的机器源**（cr-2015 channel:system）：告警枢轴（ac-alerts）把额度 / 鉴权 / 异常中止 / 壳崩溃建成虚拟通道入站，判定者 dispatch 分派会话处理；出向按通道 egress（缺省只落通信卷，可 redirect 到 IM）；不写 [系统状态] 广播。**不经判定的 Agent 自己派活另有账**（cr-1970）：agent → subagent 不经 reception、也不进 inbound 账——壳内 lead 票（第二本账，与 inbound 账互不读字段）记它自己的派活；定位仍业务账（cr-1592 不改）。

## 四、四个概念

| 概念 | 一句话 |
|---|---|
| 登记 | dispatch 过三闸后行内调 `TicketTable.register`，拿 ticketId，塞进信封 meta 与配对条目。三闸拒不登记；**记账失败照投**（P8） |
| 收束 | 同一 `run/settled` 订阅分发给两账：配对表关 pending 回发；任务账按 (conversationId, runId) 查索引记结局。五态由此单点结算：`working` 有在飞 / `recoverable` 本轮有 failed / `done` 本轮全 ok / `observed` 只登记 / `cancelled` 已撤回 |
| 取消 | 任务账标 cancelled；同一行内作废配对表里 meta.ticketId 命中、pending 且未绑 run 的条目；已绑 run 的是会话当前 run 才 stop |
| 等人 | 等人是**会话的待办事实**，不是 run 的状态（cr-1610 / cr-1613：提问后 run 即收束，回答到达唤起新 run）。任务账按 key 找「该会话最近的派活」记 blocker——run 收束不出账，只随交互关闭出账；`working ∧ blockers 非空` 即等人。配对表侧转发问题仍按该会话的在飞条目。壳内 lead 票同样接 `durable-interaction` 开 / 关（cr-1973：opened 按 key 归派活记 blocker，replied ∪ closed 出账——同 §3.7；`<active_tickets>` 列在飞 / 等人票、等人置顶；状态不是事件，不投通知。等人超时出账 cr-1974：壳内票扫 60s 按票面 blocker 查 durable-interaction，pending 超 TTL 即 close('timeout')——closed 事件走同一订阅出账，不另写；TTL = `settings.subagent.ticketWaitingTimeoutMs`，缺省 30 分钟，null / 0 = 不超时；close 只是出账不自动续跑，此后代答如实回 closed）。**两账「等人」定义分叉**：inbound 置顶只算 `working ∧ blockers`；壳内 `active()` 是「非 cancelled ∧ blockers」——done 也算，cr-1973 扩面 (a) 的直接后果，intentional（子提问即收束，票 done 仍是等人事实）。**等人沿链可见**（cr-1978）：sub-worker 等人的 blocker 落在子票（归属按会话找派活），lead 票自身 blockers 恒空——不在开卡时复写祖先票（事实重复；`TicketBlocker.requestId`「归属的派活」语义在祖先票上不成立），祖先视图是**读侧派生**：`childrenOf` / `descendantsOf`（lineage 边 `parent.kind='agent'`，guard 16 + visited 防环）/ `downstreamBlockersOf`；`active()` 置顶扩为「自身 ∨ 下游 blockers 非空」，`<active_tickets>` 子票行尾「↑ 票 <末 8 位>」、有下游等人时「下游等人 N（子票 …）」，`subagents({ticket})` 带 `lineage{children, waiting_downstream}`；孙等人仍不通知顶层 lead（cr-1973 裁决 5 维持——可见即可）。**等人对账**（cr-1978）：帧是通知不是账本——壳内同拍（reconcile → interactions → expire → stall）按 durable-interaction 行 `list({state:'pending', key})` 对账：盘上 pending 而票无 blocker（硬杀落在 store.append 与 emit 之间 / 存量票）补开、票有 blocker 而记录非 pending 或缺席（关事件丢失——超时扫只处理 pending，永不自愈）去陈，走 `onInteraction` 同一入账函数（不另写归属）；行缺席不判、不投通知。跨进程（lead 票 `parent.kind='external'` → 宿主 inbound 票）只定契约：宿主按 `parent.ticketId` 读票文件派生 blockers（与 cr-1976 读面同源，零新帧，另批） |

### 4.1 Ticket 形状

```
Ticket
  ticketId      任务账铸造
  scope         { channel, openid }   ← 不透明字符串，任务账不解其语义
  status        observed | working | recoverable | done | cancelled
  round         轮次（已收束后再派 +1）
  origin[]      触发 / 续投它的 requestId（只增）
  decision      判定摘要（兼一句话任务描述）
  dispatches[]  { requestId, conversationId, delivery, round, runId?, finish?, outcome?, usage? }
  blockers[]    派活所在会话上未关闭的 interaction（归属 = 该会话最近的派活；run 收束不清，随交互关闭出账）
  thread?       来源消息的线程键（cr-1602——同键后续消息直通本票）
  interventions[]  看护介入记录（append-only：level / kind / round / at / detail，cr-1603）
  parent?       来处（cr-1970：{ticketId, kind: external | agent}——Agent 自己派活铸票时自动取 run meta 的 ticketId：在本账 → agent〔子开孙〕，否则 → external〔上游票不在本账：inbound 票 / 他 Agent 票 / 已裁剪票，不谎称来源——cr-1973 起词，旧词 inbound 盘面宽进映射〕；inbound 行不写）
  updates[]?    时间线（cr-1970：执行会话中途登记型 submit 写入 {at, from, kind: note | milestone | blocked, summary, artifacts?}；append-only 上限 20；inbound 行不写）
```

**边是派活，不是会话**：Ticket → 派活 → 会话两层 N:M，成员关系从 `dispatches[]` 派生；收束帧只带 (conversationId, runId)，归属靠派活条目上的 runId 反查。

**授权不入账**：每次 dispatch 过三闸，重派即重校验；explicit 走 register、inferred 走 observe，是登记时的入参。

**两本账同一张表**（cr-1970 第一步）：Agent 自己派子 Agent 的活也记成票——同一 `ac-ticket-core` TicketTable（§4.2 的管理规则原样复用），由 `ac-shell-subagent` 装配（一票一文件 `agents/<leadId>/tickets/`，scope = `{channel:'agent', openid:<leadId>}`）。它不经判定（§三「agent → subagent 否」——发起方是运营者配置的智能），与 inbound 行的票互不读：来处只经 `parent.ticketId` 引用，blocked 沿链上报到 inbound 票是第二步。落地细则见 [superagent-tickets-plan.md](superagent-tickets-plan.md) §七。

### 4.2 账怎么管

| # | 规则 | 要点 |
|---|---|---|
| 1 | **帧是通知，不是账本** | `run/settled` 无重放，宿主重启窗口 / 壳连接中断内收束的 run 帧会丢。**对账补结**（cr-1622）：60s 扫首位回读会话账本收束切片，按收束帧同形重进同一收束路径——两账结算、回程、结束通知与帧路径同一条，配对条目不再等到超时；相位扫与 expire 看到的恒是对账后的现况（此前任务账单边补结局、配对条目仍告知「超时」）。壳内 lead 票同规则（cr-1973：ac-shell-subagent boot 装表后立即 + 60s 扫子会话账本 run-end——已绑按 runId、未绑按驱动信封 id 补绑，走 onRunSettled 同一结算单点；账面修正不是事件，不投 lead 通知）。**壳内停滞判定**（cr-1978）是同一规则的残余面：对账之后仍在飞、账本无该 run 的 run-end、会话不在飞（`isRunActive` false——true 即慢思考 / 长工具 / 首步前，不看步龄）、该派活无 blocker（等人不是 stall）、inbox 无恢复标记（标记在场 = 恢复面会续跑）、票龄过 60s 且连续两拍成立 → 显式 `settle(requestId, '停滞：…')`（failed → recoverable）+ 直投顶层 lead 指路续投 / 续聊 / stop；读面缺席不判、不 nudge / 不重派 / 不伪造 finish / 不进 interventions |
| 2 | **写入面收窄** | 显式写只有四类：register（dispatch 行内）、observe（inferred，无 run 的事实）、settle（投递失败 / 通道停用 / 壳内停滞 cr-1978）、cancel（面板）；其余由帧与 interaction 自动结算——inbound 看护 cr-1612 起不写账（三级只通知：'gone' 是跨进程推断）；壳内停滞判据是会话级事实（run 对象已不存在、无恢复面、无待人），故走既有 settle 写面收口（cr-1978） |
| 3 | **宁可多开，不可错并** | 入站重投由配对表拦；判定重放的重复铸账不去重；续投遇到未知 ticketId（已裁剪 / 编造）按铸新 |
| 4 | **结局口径** | `ok ⇔ finish = completed`；max-steps / veto / error / interrupted 记 failed；cancelled 是人撤回，与 failed 分列。收束词全链同拼写、事实链上不并词（cr-1616，词表见 [run-finish-vocabulary.md](../session/run-finish-vocabulary.md)） |
| 5 | **终态与保留** | done 可续投开新轮；cancelled 不可续；已收束与 observed 按 endedAt / createdAt 裁剪，裁掉的票不可续投 |

### 4.3 看护

看护是任务账旁的策略模块（inbound 行内，已订阅帧面），不是另一个行。循环 / 预算走事件，相位超时走定时扫（读宿主壳状态镜像）——账本写入时长判据已退役（cr-1613）：账本只在一步结束后才写，一步跑得久（全量测试、构建、等子 Agent）与真卡死同形；壳自己知道每个 run 在干什么（相位模型见 [run-state-conversation-buckets.md](../session/run-state-conversation-buckets.md)）。

落地（cr-1603 / cr-1612 / cr-1613）：纯逻辑住 `ac-inbound-row/src/custody.ts`（判据 + 配置归一），接线在 service（`tool/result` 帧分流、收束预算对账、60s 超时扫上的相位扫——读 poller 镜像判相位；丢帧的收束已由本拍首位的对账补结办掉，cr-1622）；介入记录 append-only 落票面 `interventions[]`，三级阶梯按本轮计。**三级只通知（cr-1612）**：中断丢失的是上下文与半截状态，等待只多花时间——第 3 次起同样投判定会话（写明未自动撤回），撤回权留给人（面板 stop）。判据与阈值见 [superagent-tickets-plan.md](superagent-tickets-plan.md) §3.5 落地细则。**预算缺省不限（cr-1608）**：任务中断成本 > 超量 token 成本——缺省不判越线、不介入；显式阈值也只登记 + 日志，不 steer / 不终止；用量记账恒保留。

壳内 lead 票的停滞判定（cr-1978）住 `ac-shell-subagent/src/tickets.ts`（`stallCandidates(ports)` 候选判据 + `settleStalled` 显式结算；读面 `isRunActive` / inbox 标记 / 账本 run-end 经 `StallPorts` 注入，任一缺席不判）与 service（60s 扫拍接线、两拍确认表 `stallSeen`、直投顶层 lead）——与 inbound `judgePhase` 并源留待出现第二消费方（升格宿主时换背板）；阈值常量具名（票龄下界 60s / 连续两拍），不设 settings 配置。

## 五、缺口

| # | 缺口 | 落点 |
|---|---|---|
| G0 | 任务账缺席 | `ac-ticket-core` 纯库 + inbound 行装配 + `ticketLedger.enabled` 开关（落地 cr-1598 / cr-1599） |
| G1 | 无强度语义（inferred） | inbound 强度 Gate → `TicketTable.observe`（落地 cr-1601） |
| G2 | 只有 IM 事件源 | 新适配器包（不依赖 G0；落地 cr-1607：`ac-event-source` 拉取式 provider + 游标落盘 + 作者类型映射，挂 `adapterFactories` 行本体零改动） |
| G3 | 无结构化直通 | `InboundMessage` 线程键 + Ticket `thread` 字段（落地 cr-1602） |
| G4 | 定时唤醒不经判定 | 曾落地 cr-1604（`TimerAction.to:'reception'` + `channel` 投判定会话、缺省 queue）；**随全局定时条目退役（cr-1861）**——缺口重开：定时唤醒恒直投自会话，由 Agent 自判 |
| G5 | 无任务级看护 | 任务账旁策略模块（落地 cr-1603） |
| G6 | 无注意力面板 | 前端行读 `inbound/tickets` RPC（落地 cr-1605：`ac-client-ui-tickets` aux 选区 → cr-1890 改主侧边栏前台树：活动栏第四面板 `reception`——cr-1900 起判定会话全局一条置顶于树之上 + 通道根 → 票叶、票行钻会话，aux 选区退役；回执带 `reception[]`（恒 ≤ 1 条）/ `channels[]` 通道索引）；lead 票（第二本账）读面 cr-1976 就位——`tasks/list` / `tasks/get` RPC + `tasks/updated` 帧，前端面板 cr-1979 落地（前台树「Agent 任务」根：lead 票按发起 Agent 分组、只读钻会话、等人按账分叉〔done 仍等人〕、与通道根并列不合并——两本账边界在 `buildReceptionTree(snap, leads)` 签名上可见；刷新 = `tasks/updated` ∪ `subagents/updated` ∪ `durable-interaction/*` 触发重拉 + 60s 兜底；活动栏徽章只计 inbound 等人——lead 票等人是 lead Agent 的事，不是人的注意力）；per-Agent 门控（全部 Agent 的票对运营者全局可见，含 decision / updates 摘要）是产品决策，待议 |
| G7 | 执行面边界 | 现状即正确，补测试锁住（落地 cr-1606：worker `runMeta` 不含 `inboundRequestId`） |

交付项、分批与验证目标见 [superagent-tickets-plan.md](superagent-tickets-plan.md)；G0–G7 均已落地（批次 → CR 对应该档 §四）。

## 六、不做

| 不做 | 理由 |
|---|---|
| 任务账读配对表字段 | 两账一旦互读，消息账的裁剪与字段演进就绑死任务账（P7） |
| 另建 Router / Engine | 判定会话已是中枢；账是纯库 + 行内一张表 |
| 给交互答复加判定 | 加判定 = 等人的任务等不到答案 |
| 把 timer / source 判为端点 | 它们无应答能力；G4 改的是投递落点，不是端点身份 |

## 七、参考

概念与 DeepSeek Harness 团队《Super-agent 设计探索》（2026-10-31）及其开源原型同源（调研底稿 `sandbox/research/superagent-research-report.md`）；原型 Ticket 自带 Engine / 事务 / SQLite 并独立成域，本档只取一张账。前序计划档已归档 `archive/platform/superagent-master-plan.md` / `superagent-increment-plan.md`；各版裁决的来龙去脉见 `cr/logs/cr-1582` / `cr-1584` / `cr-1592`。

> 变更登记：cr-1569 成文；cr-1582 任务账定稿；cr-1583 对照现码修订；cr-1584 路线 B；cr-1585 拆分；cr-1592 任务回归账定位、归 reception；cr-1593 精简；cr-1595 命名统一 ticket（`ac-ticket-core` / `inbound-tickets.json` / `inbound/tickets` / `ticketLedger`，计划档改名 superagent-tickets-plan.md）；cr-1596 关联住 dispatches[]、dispatch→会话链契约引用；cr-1601 / 1602 / 1603 B3 / B6 / B4 落地（I1 两条不违路径、边界表两行、Ticket 形状 thread / interventions、§4.3 看护落地、§五 缺口标注）；cr-1605 B5 落地（G6 标注）；cr-1607 B7 落地（§三 事件源行 / §五 G2）；cr-1608 预算闸退役（§4.3：缺省不限、只观测不介入）；cr-1612 / cr-1613 2026-12-06 看护三级只通知 / 停滞判据改相位、等人归会话（I1 注、§三、§4、§4.1、§4.2、§4.3、§六）；cr-1616 结局口径改词 completed（§4.2 #4——run 收束词表统一）；cr-1622 对账补结（§4.2 #1、§4.3——配对表侧对账落地，任务账单边 reconcile 退役）；cr-1624 落地标注补齐（§1.2 缺席态措辞、§三 定时唤醒行、§五 G0 / G4 / G7）；cr-1890 前台会话入口（G6 改写）；cr-1895 运营者介入进账（判定会话内 dispatch 来源解析——已被 cr-1898 取代，实现撤回）；cr-1898 channel:webui 运营者前台虚拟通道（§2.2 直聊注、§三 边界线）；cr-1970 通用任务账第一步（§4.1 parent / updates、两本账同一张表注）；cr-1970 验收跟进（§〇「任务账在哪」/ §三 分界线：壳内 lead 票为第二本账，与 inbound 账互不读，定位仍业务账）；cr-1973 通用任务账第二步第一批（§4.1 parent.kind 词 external；§4.2 #1 / §四 等人：壳内 lead 票对账补结与等人接账）；cr-1974 等人超时出账（§四 等人行：票扫按 TTL close 超龄 pending；两账等人定义分叉记档）；cr-1976 通用任务账第二批 B（§〇 账位行：宿主侧只读投影 = web-api 行 RPC 盘直读 + 触发帧，不立行与升格触发条件；§五 G6 注：lead 票读面就位、per-Agent 门控待议）；cr-1978 2026-12-24 通用任务账第二批 A（§四 等人行：等人沿链可见 + 等人对账 + 跨进程契约；§4.2 #1 壳内停滞判定 / #2 settle 写面补看护停滞；§4.3 壳内停滞判据落点）；cr-1979 2026-12-24 通用任务账第二批 C（§五 G6：lead 票进前台树「Agent 任务」根，与 inbound 账并列不合并）。
