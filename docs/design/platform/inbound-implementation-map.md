# 入向通道实现对照（design ↔ code）

> 性质：实现对照清单——逐条把 inbound-channel-plan.md 的设计要求对到代码落点与测试。
> 状态：现行 · cr-1424 2026-11-29（P1~P4 落地后成文；随实现演进而维护）；cr-1499 2026-12-01 模板契约 fail-loud 对照；cr-1599 2026-12-05 任务账 B1 对照（六之四）；cr-1600 2026-12-05 任务账 B2 对照（六之五）；cr-1601 / cr-1602 / cr-1603 2026-12-05 任务账 B3 / B6 / B4 对照（六之六）；cr-1618 2026-12-06 收束词表批 2 对照（六之八）；cr-1620 2026-12-06 配对状态词撞名消解（六之九）；cr-1622 2026-12-06 配对表对账补结（六之十）；cr-1623 2026-12-06 判定条目落驱动信封 id（六之十）；cr-1624 2026-12-06 六之六 B4 行对齐现码（相位扫 / 三级只通知 / 对账补结）；cr-1709 2026-12-11 §7.3 事件源纠偏（六之十一）；cr-1902 2026-12-20 模板 `model` 物化对照（二 闸③ / 五 route.templates）；cr-2169 2026-12-29 §5.1 判定 Agent 校验收敛为存在性对照（三）
> 读者：要确认「设计提到的每一处都做了吗」的人；接手维护者查落点用。

## 一、§4.2 配对状态机硬性约束（8/8）

| # | 约束 | 落点 |
|---|---|---|
| 1 | 终稿配对经 (conversationId, runId) | `ac-inbound-core` `PairingTable.settleRun` → `findByRun` 双键精确匹配 |
| 2 | 绑定键 = 投递 meta.inboundRequestId | 行内 `deliverReception` 写 `payload.meta`；`bindRun` 读 run-started 帧 `meta.runMeta` |
| 3 | 多任务并存（requestId 主键） | `records: Map<requestId, PairingRecord>`——非 per-openid 单任务 |
| 4 | 回程乱序 = 预期 | `settleRun` 按 run 命中，无时序依赖 |
| 5 | pending 关闭唯一条件 = 已绑 run 的 run/settled | `settleRun` 是唯一置 completed 的路径 |
| 6 | 未绑定 run 的终稿不回发 | `findByRun` 未命中 → `null`，行侧直接 return |
| 7 | 判定终稿 text 空 = 不回发 | `send: frame.text.trim().length > 0` |
| 8 | 超时驱动 = 行内定时器 | `InboundService` 构造 `setInterval(sweepExpired, 60s)` |

## 二、§6 安全六道闸（6/6）

| 闸 | 落点 | 测试 |
|---|---|---|
| §6.1 白名单 fail-closed | `isAllowedSender`（空=全拒）；`onInbound` 首判 | 「非白名单：丢弃且零投递」 |
| §6.2 闸① 目标白名单 | `dispatchContinue`/`dispatchNew` 的 `allowedTargets` 判定 | 「白名单外目标拒」 |
| §6.2 闸② 档位上限 | 按 `deny<ask<allow-sandbox<allow-full` 序比 `maxApprovalTier`；**非法档位名显式拒绝**（cr-1499 修 `indexOf(-1)` 静默放行） | 「模板超档拒」「approval 非法档位名 → 拒」 |
| §6.2 闸③ 模板物化 | 授权键从 `route.templates[id]` 取，不接受模型传权限；模板契约字段（cr-1499）：approval/workspace/agent/digest/outputLimit，显式参数优先、模板补缺；诊断/越权/不存在一律 fail-closed。cr-1902：`model` 同为只从模板取的键——派发前对模型池校验（`modelProblem`：连接不在池 / 模型不在连接清单拒），随信封 meta 落新会话快照 | 「模板补缺」「显式优先」「模板 workspace 不在清单拒」「模板 agent 不存在拒」「model 连接不在模型池拒」「模型不在连接清单拒」 |
| §6.3 IM 审批恒单次 | `parseApprovalAnswer` 只产 `{approved}`，**不带 `scope:'run'`** | 「同意→{approved:true} 不带 scope」 |
| §6.4 出向脱敏 | `outboundText` = `makeSecretRedactor`（ac-sandbox-core 单源） | 「终稿含密钥形态被脱敏」 |

## 三、§5 前台路由层（5/5）

| 要求 | 落点 |
|---|---|
| 判定 Agent 校验 fail-loud | `receptionAgentProblem`（存在性；cr-2169 起低权由系统固化的工具面承载——`DEFAULT_RECEPTION_TOOLS` 不含执行面，单测守门）；启动 + 热切换两处 |
| `'inbound'` 入 RunOrigin + SESSION_ORIGINS | ac-agent-loop contract.ts / ac-agents service.ts；判定投递 `meta.origin` |
| §5.2 每条消息恒过一次判定 run | `onInbound` 无缓存无捷径，恒 `deliverReception` |
| §5.3 工具面 dispatch_task/conversations/reply/notify | `ac-inbound-row/face.ts` 四条 host-face 贡献 |
| §5.3 刻意不提供（会话创建/权限参数/工作类工具/路由记忆） | 均未提供；dispatch_task 模板只能取运营者预定义 |

## 四、§7 进程归属与终稿捕获（4/4）

| 要求 | 落点 |
|---|---|
| 事件驱动（非轮询） | 订阅 `post-office/frame-projected`（cr-1403 铺底，cr-1404 消费） |
| 宿主可观察 run-started/run-settled | e2e 实证（`e2e-stream.test.ts` 加订阅断言） |
| §7.3 awaiting_answer | 帧观察：`onFrame` 的 `durable-interaction/opened` 帧 → 状态转移 + 问题/审批卡转发；IM 代答走 `interaction/reply` RPC（六之十一，cr-1709） |
| §7.4 outbound 按来源三元组 | `sendOutbound` 按 `source.channel` 找适配器 |

## 五、§8 配置面 / §9 RPC（5/5）

| 要求 | 落点 |
|---|---|
| credentialsRef 不落明文 | `env:<PREFIX>` 形态；内联仅开发用 |
| **全局层 settings.inbound.enabled** | `globalInboundEnabled()`：false 即全部通道不启动（`reload` 热生效） |
| **Agent 层 settings.inbound.*** | `agentAcceptsInbound(agentId)` 经 `agents.settingsOf(id,'inbound')`：判定侧丢弃 + dispatch_task new/continue 目标两处拒 |
| route.templates 继承与收窄 | 模板未指定键继承通道配置；approval 超档/非法档位名按序拒；cr-1499 起模板是完整派活契约（workspace/agent/digest/outputLimit），非法字段 fail-closed；cr-1902 增 `model`（模板级模型选择，池校验 fail-closed）；`list_conversations.templates` 只读面暴露字段与诊断 |
| RPC 三面 | `inbound/list`（分页/过滤）· `inbound/send` · `inbound/reload` |

> 更正（cr-1425）：本节初次成文（cr-1424）时只核了 credentialsRef 与 RPC 两条，
> 漏了 settings 分层两行——核对脚本按小节标题抽查，未逐行覆盖。现已补齐，
> 总计 **31 条**设计条款全部落实。

## 六、§11 开放决策点（4/4 已裁决并落地）

| # | 裁决 | 落实 |
|---|---|---|
| 1 | 单行多通道 | 单行 + 行级配对表/outbound；多通道 e2e 断言不串扰 |
| 2 | 图片下载转存 | `image.ts`：fetch → exports/inbound/...，正文附本地路径 |
| 3 | 多用户映射 | 判定会话全局一条（cr-1899，`inbound.reception` 全局块；`userIsolation` 退役——隔离设计另立 CR） |
| 4 | IM 审批永不入 full | `maxApprovalTier` 缺省 allow-sandbox；审批答复不带 run scope |

## 六之二、§2 时序推论 / §5.2 判定模型 / §7.1 进程归属 / §10（15/15）

| 要求 | 落点 / 判据 |
|---|---|
| §2.1 dispatch_task 非阻塞 | 回执 = `{requestId, conversationId}` 受理凭据，非任务结果 |
| §2.1 判定 run 不等待目标 | 无同步等待链（`settleRun` 只由帧事件驱动） |
| §2.1 并发天然成立 | 无 per-openid 锁 / busy 表 |
| §2.1 通道知识不出宿主 | `ac-inbound-core` 零通道词汇（channel 只是字符串） |
| §2.1 终稿归属确定性 | `bindRun` 走 run 绑定，非时间戳启发式 |
| §2.2 摘通道行 → 无人收发 | 无通道即零运行时；全局开关亦切断 |
| §2.2 换判定 Agent → 配对表不迁移 | `reload` 保留 `rt`（含 receptionConv），只换 cfg |
| §5.2 每条消息恒过判定 run | 无路由缓存 / 无 TTL / 无确定性捷径 |
| §5.2 判定输入含 pending 表 | `pendingSummary(rt.cfg.id)` 注入投递正文 |
| §5.2 四维判定对应 deliver 语义 | `delivery: 'steer'\|'queue'`（cr-1542 取代 lane/placement 两轴；缺省 queue） |
| §7.1 通道行/配对表/outbound 在宿主 | `InboundService extends Service`（宿主行） |
| §7.1 判定 run / 目标 run 在壳 | 行内不调 `agentLoop.run` / `spawnToTarget`（只投信封） |
| §4.1 适配器是数据不是行 | `ac-im-qqbot` 零 cordis 依赖 |
| §10 凭据走 credentialsRef | `env:<PREFIX>` 形态，不落明文 |
| §10 无额外进程 | 随宿主装载（`apply(ctx)` 行形态） |

> 核对方法说明（cr-1426）：以脚本对源码做模式匹配逐条验证。首轮出现 2 处 MISS，
> 复核后**均为脚本误判**——`settled` 含子串 `ttl` 致假阳性；`spawnToTarget` 出现在
> 「宿主不可达」的注释里被误计。修正模式后 15/15。这说明模式匹配核对需要二次甄别，
> 不能直接采信首轮结果。

**累计核对：31 + 15 = 46 条设计条款，全部落实。**

## 六之三、运行时验证（活宿主实测，cr-1427）

此前「运行时验证」只查了 `meta/host-face-contract.json` 缓存——那**可能是上一代遗留**，
不构成「服务在跑」的证据。本轮改为向运行中宿主（:3830）发真实 RPC 往返：

| RPC | 实测返回 | 证明 |
|---|---|---|
| `inbound/list` | `{channels:[],active:[],recent:[],total:0,limit:20,offset:0}` | InboundService 激活 + cr-1423 分页格式已生效 + 无配置=零通道（设计语义） |
| `inbound/send`（未知通道） | `{ok:false,error:"通道未运行：nope"}` | 参数合法但通道缺席 → 正确拒绝 |
| `inbound/send`（缺参） | `{ok:false,error:"inbound/send 需要 channel + openid + text"}` | 入参校验生效 |
| `inbound/reload` | `{ok:true,reloadedAll:true}` | 热重载路径可用 |

**结论**：通道行在真实宿主进程中完整体检通过；配置为空时行为符合「零通道零定时器」的装配安全语义。
真机收发已验证（cr-1445~1466 真机联调批次，配对表 54 条闭环；残余项见下节）。

## 六之四、§4.3 任务账（B1 落地，cr-1599）

| 要求（superagent-tickets-plan） | 落点 | 测试（`tests/ticket-ledger.test.ts`） |
|---|---|---|
| 持有 `TicketTable` / `meta/inbound-tickets.json`（§3.7） | `InboundService.tickets`；`loadTickets`（缺席 = 空表，坏文件 = 空表 + 告警）/ `persistTickets`（tmp + rename，写失败只告警） | 「坏文件不阻断通道行启动」「宿主重启后账面不变」 |
| 开关 `ticketLedger.enabled`（缺省 true） | `config.ts` 解析；`syncTicketLedger`——任一运行通道要账即载入，全部关闭即卸载（不加载、不写文件、RPC `disabled`） | 「开关关闭…」「开关热切换（行摘除语义）」 |
| 同一帧订阅两账各写各的（§3.1 / §7.2） | 既有 `onFrame` 订阅点分流：`ticketRunStarted`（`runMeta.ticketId` 在场才进账）/ `ticketRunSettled`（索引命中才结算）——不新增帧订阅 | 「同一帧两账各写各的」「未命中不结算」「结局口径」 |
| interaction 开 / 关 | `onInteractionOpened` 首行 `ticketInteraction('opened')`；`durable-interaction/replied` ∪ `closed` 两帧（`onFrame`，六之十一）出账 | 「interaction：开 → … replied 出账 … closed 出账」 |
| 启动恢复（cr-1622 改：载入时不单边结算） | `syncTicketLedger` 载入即用；丢帧的收束由 60s 扫首位的对账补结连回程一起办（六之十）——原载入后 `reconcile` 退役 | 「对账补结·任务账单边…」 |
| `inbound/tickets` RPC（§9：读面 + stop / retry；停用返回 disabled） | `ticketsRpc`：`list`（`forScope` 等人置顶 + 完整票面）/ `stop`（`ticketStop`）/ `retry`（`ticketRetry`：投判定会话重试信） | 「list：…」「stop：…」「retry：…」「retry 拒绝面…」「入参面…」 |
| 派活路径零改动（B1 边界） | `dispatchNew` / `dispatchContinue` / `receptionText` / `deliverReception` / `onInbound` 与改前逐字节一致（register / observe 接入是 B2 / B3） | 既有 140 用例全绿（账缺省在场） |

> 未落地面（如实记录）：stop 的配对表侧作废与派活收束的结束通知已随 B2 落地（六之五）；票面保留策略（架构档 §4.2 #5）尚无归属批次——`inbound/tickets` 读面先以缺省 200 上限 + `omitted` 计数兜底。

## 六之五、任务账 B2：dispatch_task 接登记（cr-1600）

| 要求（superagent-tickets-plan） | 落点 | 测试（`tests/ticket-ledger.test.ts` B2 段 + `face.test.ts` + `e2e-fake-platform.test.ts`） |
|---|---|---|
| §3.0 插入点：三闸 → 铸会话 → register → 配对登记 → 投递 | `dispatchContinue` / `dispatchNew` 在 `table.register` 之前调 `registerTicket`（账停用 = 跳过）；语义拒绝 → 拒派零副作用；其余失败告警照投无票（P8） | 「一条 IM 消息 → 判定 → dispatch_task → 有 ticket…」「register 抛错时派活照投…」「语义拒绝拒派…」 |
| 信封 meta 与配对条目带 ticketId | 派活信封 `payload.meta.ticketId`；`PairingRecord.ticketId` / `dispatchEnvelopeId`（ac-inbound-core，随表持久化） | 同上（断言信封 / 配对条目 / 回执三处） |
| steer 并入随主结算 | `onFrame` run/settled：配对表 `steerClosed` → `TicketTable.settleMerged`（结局与收束词随主） | 「续投同票…steer 并入派活随主收束」 |
| 派活结算三路 | 投递失败 / 配对超时（`sweepExpired`）/ 通道停用（`stopChannel`）→ `settle` failed | 「投递失败 → …」「派活条目超时 → …」 |
| §3.4 判定输入任务段 | `receptionText` pending 表后 `ticketSection`：`forScope`（等人置顶 + 新→旧）上限 20；账停用无此段 | 「判定输入任务段…」 |
| §3.6 结束通知 | 配对命中：`requestDigest` 信带 `ticketNoticeLines`；配对未命中：`notifyTicketSettled` 独立信（锚 = `judgeAnchorOf`，无锚不发）。落点统一（cr-1627 → cr-1899 全局判定会话）：结束通知 / 异常分析升级通知 / 任务账三封信一律投**全局**判定会话（delivery 同判定投递规则 `judgeDeliveryOf`；`convOfRecord` / `receptionConvOfSender`——userIsolation 时 per-openid），不再落通道共享键 | 「digestMode always：…」「配对表未命中的收束…」「userIsolation：结束通知落发件人的判定会话」+ e2e |
| §3.2 取消协作 | `ticketStop`：配对表 `cancel`（新终态 `cancelled`）+ `revokeDispatches`（活壳 queue-remove / run-state 对拍 interrupt）；`InboundRowOptions.shellControl` ← `rowOptionsFor` ← boot `shellPort`（只取句柄池活壳） | 「未起派活 → …」「run 已非会话当前 run → …」+ `ac-inbound-core` cancel 两用例 |
| `pendingInteractions` FIFO | `Map<openid, 条目[]>`：开 → 队尾；答 → 队首；answered / closed 按 id 出队 | 「pendingInteractions FIFO…」 |
| `dispatch_status` 增任务维度 | `face.ts`：`ticket_id` 过滤 + `ticketView` 票面 + verdict `cancelled`；`dispatch_task` 工具增 `ticket` / `summary` 参数与指引 | `face.test.ts`「dispatch_status 任务维度」「dispatch_task：ticket / summary 透传」 |
| 开关关闭：链路不变、回发不变 | 账停用时 `registerTicket` 直接返回、信封 / 配对条目无 ticketId、无任务段、`disabled` | 「开关关闭：同一链路 e2e 仍通…」+ 既有 140 用例全绿 |

## 六之六、任务账 B3 强度 / B6 线程键 / B4 看护（cr-1601 / cr-1602 / cr-1603）

| 要求（superagent-tickets-plan） | 落点 | 测试 |
|---|---|---|
| B3：`InboundMessage` 作者类型标注；强度 Gate 插在幂等之后；bot → `observe` | `ac-inbound-core` `InboundAuthor` / `InboundMessage.author?`；`service.ts` `onInbound` 幂等块之后 `msg.author === 'bot'` → `observeInbound`（不登记配对、不进合并缓冲、不起判定 run；幂等按 `TicketTable.seenOrigin`）；账停用 / 登记失败 → 丢弃记日志不回落判定 | `ticket-ledger.test.ts` B3 段 7 用例；`ticket-core.test.ts` seenOrigin |
| B6：`InboundMessage` 线程键；Ticket `thread?`；`inbound/tickets` 按线程查询；同线程键后续事件直通所属票 | `InboundMessage.thread?` / `PairingRecord.thread?`；`Ticket.thread?`（诞生即继承、续投补缺）+ `TicketTable.byThread` + `forScope` 线程过滤；`service.ts` `threadPassthrough`（`continueGates` 三闸 + `dispatchQueued` 事务尾——与判定者 dispatch_task 共用；入站键即派活条目；steer / queue 按目标会话活跃 pending 选）；判定输入 `[线程]` 行 + 任务段「线程 <键>」；RPC `list` 增 `thread` | B6 段 7 用例；`ticket-core.test.ts` 线程键 4 用例 |
| B4：行内策略模块；循环 / 预算订阅帧面；相位定时扫；介入三级（三级只通知） | `custody.ts`（`CustodyConfig` / `normalizeCustody` / `LoopTracker` / `judgePhase`）；`service.ts`：`onFrame` `tool/result` 分流 → `onToolResult`（`boundRun` 归属）→ `custodyIntervene`；收束 `usage` 落派活（`usageOf`）→ `custodyBudget`（cr-1608：缺省不限、只观测不介入，显式阈值只登记不投信）；`sweepExpired` 首位 `sweepReconcile`（对账补结，六之十）→ 挂 `sweepPhases`（cr-1613：`inFlightDispatches` → 读壳状态镜像 `judgePhase`——thinking / 排队超阈值、run 不在飞连续两拍 → 嫌疑；等人豁免；冷却；走到这里的都是回读过的「仍在飞」，直接介入）；`custodyIntervene` 三级（nudge `custodyNudge` / escalate 与三级 `custodyEscalate`——三级只通知不撤回，cr-1612；撤回只走面板 `ticketStop`）；配置 `custody` | 「任务账 B4：看护」段 10 用例；`ticket-core.test.ts`「看护账面」段 4 用例 |

> 未落地面（如实记录）：配对表侧对账已随 cr-1622 落地（六之十——原「停滞扫补上结局的派活，其配对条目仍 pending 到超时告知」闭环）；`qqbot` 适配器未标注 `author`（QQ 事件无可靠 bot 标志，缺省按人）与 `thread`（C2C 无话题键）——两者由 B7 事件源适配器映射（cr-1607 落地，见六之七）。

## 六之七、事件源适配器 B7（cr-1607）

| 要求（superagent-tickets-plan §四 / §六 B7） | 落点 | 测试 |
|---|---|---|
| 新适配器包（纯库）+ 游标持久化 | `packages/ac-event-source`：`types.ts`（`EventSourceProvider.poll(cursor)` / `EventBatch` / `CursorStore`）；`cursor.ts`（文件游标：tmp + rename 原子写、坏文件按空表告警、键 = provider id）；`adapter.ts`（`createEventSourceAdapter`：周期拉取、先投递后推进游标、首启缺省只落水位、退避 / 连败熔断、单条坏事件跳过）；`github-actions.ts`（GitHub Actions runs provider：updated_at 水位 + 同毫秒状态键集合、分页上限、结论 / 完成过滤） | `packages/ac-event-source/tests`（mapping 11 / cursor 5 / adapter 11 / github-actions 15） |
| 事件 → `InboundMessage`；无用户身份只给 channelId | `mapping.ts`：`from.id` = `sourceId`（如 `git`）；`channel` 占位由行按 `cfg.id` 归一；`msgId` = 事件 id；PR / issue → `thread` | 同上 + `ac-inbound-row/tests/event-source.test.ts` |
| 作者类型映射到强度（机器作者 → inferred → observed） | `mapping.ts` `authorOfEvent`：缺省 / `actor.type==='bot'` → `'bot'`（行侧强度 Gate → `observeInbound`）；`'human'` 照常判定 | B7 集成用例（人 → 判定投递；bot → observed、零配对） |
| 行本体零改动（挂适配器即可） | 只经 `InboundRowOptions.adapterFactories` 注入（既有挂载点）；`ac-inbound-row` 源码零改动（仅 devDependency + 集成测试） | 集成用例用真适配器 + 真 `InboundService` |

## 六之八、收束词表批 2：消费端（cr-1618）

词表与规则见 [run-finish-vocabulary.md](../session/run-finish-vocabulary.md)（规则 6 / 7）。

| 要求 | 落点 | 测试 |
|---|---|---|
| veto 收束匹配到票：起跑前拦截不发 run-started，派活条目绑不上 run——收束帧带驱动信封 id 时补绑，两账当场结算（此前等配对超时、票面记「超时」） | 壳 `settleRun` 落 run-end 行 `envelopeId`（`ac-ledger/src/writer.ts`，独立键不复用行级 `requestId`）→ `ac-wire-format` `run/settled` 帧直通 `envelopeId` / `inboundRequestIds` → `ac-inbound-core` `PairingTable.bindUnstarted`（`dispatchEnvelopeId` 结构相等 + 会话一致 + 未绑待飞；守卫同 `bindRun`）← `service.ts` `onFrame` 收束帧首段（补绑后照常 `ticketRunStarted` → `ticketRunSettled` → `settleRun`） | `ticket-ledger.test.ts`「收束词表批 2（cr-1618）」4 用例；`ac-inbound-core` `bindUnstarted` 2 用例；`ac-ledger` `p3-event-appended` / `ac-wire-format` `p3-ledger-projection` / `ac-shell-conversation` `service.test` 的 envelopeId 落账与投影 |
| 结束通知写明失败原因 | `dispatchCauseOf`（显式结算 `reason` 原样 / 收束词取 `RUN_FINISH_LABEL`）；`requestDigest` 收束态按词写明；`ticketNoticeLines` / `notifyTicketSettled` 带原因括注 + `roundRestLine`（同轮其余已结算派活连同原因）；`ticketRetry` 同源；`DispatchSettled.reason` 随结算产物带出 | 同上「结束通知写明原因…」「veto 收束兜底（always 档）」+ 既有通知用例断言对齐；`ticket-core.test.ts` settle 带 reason |
| 非 completed 的历史投影标注 | `ac-ledger/src/fold.ts` `finishMarksOf` → `ViewRow.finish` / `finishLabel`（终稿行 / 盲区行）；前端 `historyApi.ts` → `feed.ts` → `TurnDisplayItem.vue`（链栏段 / 纯文本轮注） | `ac-ledger/tests/view.test.ts`「cr-1618 非正常收束标注」；`ac-client-ui-conversation/tests/turn-keyed-grouping.test.ts`「finishLabel 透传链」 |

> 边界（如实记录）：判定投递的配对条目原不记信封 id——cr-1623 起也落（`deliverReception` 投出前 `markEnvelope` 回填本批条目），其 run 两帧都丢同样由对账补结命中（六之十）。宿主重启窗口内的 veto 收束帧不重放——cr-1622 起由对账补结按驱动信封 id 命中（六之十）。
## 六之九、配对状态词撞名消解（cr-1620）

| 项 | 落点 | 测试 |
|---|---|---|
| `PairingStatus.completed` → `settled`：它陈述「终稿已配对、待回发 / 通知在飞」，与 run 收束词 `completed`（自然收束）异义——`dispatch_status` 判词处两词同屏（`rec.status === 'completed'` ∧ `run.finish !== 'completed'`） | `ac-inbound-core` `PairingStatus` / `STEER_RANK` / `settleRun` / `markSent` / `digestingFor` / `markNotified`；`ac-inbound-row` `face.ts` `dispatchRecordView` | `ac-inbound-core`「settled → markSent → sent」等既有用例随改名对齐 |
| 盘面旧词兼容读：升级时待发 / 通知在飞的条目不因换名整表载入失败（行侧坏文件 = 空表，等于把用户在飞的消息静默丢掉） | `PairingTable.fromJSON`：`LEGACY_PAIRING_STATUS`（`completed` → `settled`，只在反序列化处）；落盘只出新词，留痕期 24h 自然轮换 | `ac-inbound-core`「旧词兼容读（cr-1620）」；`ac-inbound-row/tests/service.test.ts`「已判定终结的条目不再重投」用旧词盘面夹具 |

> 核义纠偏：交接档原记「意为被合并、建议改 `merged`」与源码和 inbound-channel-plan §4.2 状态图不符（`settleRun` 落 `settledAt` + 状态、`markSent` 才转 sent），故取 `settled`。

## 六之十、配对表对账补结（cr-1622）

帧是通知不是账本：宿主重启窗口 / 壳连接中断内收束的 run，收束帧永久丢失（B3 瞬态语义，不重放）。此前配对条目只能等 `pendingTimeoutMs` 超时——worker 结果送不到用户，用户还收到一条假「超时」；任务账单边补结局但不通知。

| 要求（superagent-tickets-plan §3.7 对账补结） | 落点 | 测试（`tests/ticket-ledger.test.ts`「配对表对账补结（cr-1622）」） |
|---|---|---|
| 收束帧丢失的条目按账本收束切片重放，两账结算 / 回程 / 结束通知与帧路径同一条 | `sweepExpired` 首位 `sweepReconcile`：在飞配对条目（steer 并入除外）所在会话经 `history.ts` `runEndsOf` 回读（终稿行按 settle 切片结构定位；带 `envelopeId` / `inboundRequestIds`），按收束帧同形重进 `onFrame` | 「已绑 run 只丢收束帧…」「always 档…」「异常收束无正文…」；`history.test.ts`「cr-1622 收束切片回读」 |
| 未绑 run 的派活结构命中 | run-end 行驱动信封 id ∈ 条目 `dispatchEnvelopeId`（同 cr-1618 收束兜底的键）→ 重放时 `bindUnstarted` 补绑 | 「未绑 run 的派活…」 |
| 无在飞配对条目的任务账派活 | 条目已超时 / 已裁剪 → `ticketRunSettled` + `notifyTicketSettled`；条目 settled / sent（回程帧路径办过）→ 只结算票面 | 「无在飞配对条目的任务账派活…」两例 |
| 不猜 / 幂等 | 读不到 / 词外 / completed 无终稿行（压缩收束、读尾截断）→ 不动；迟到帧查不到在飞条目 → 零重复出向；账停用时配对表对账照常 | 「不猜…」「迟到帧幂等…」「对账不受任务账开关影响…」 |
| 退役 | 任务账单边 `reconcile`（启动 / 相位扫内）、`runEndReader`、`runEndOf`、`TicketTable.reconcile` / `RunEndRow` / `RunEndReader` | 相应纯库用例删除；行内用例改走扫 |
| **判定条目也落信封 id（cr-1623）** | 条目登记在入站时、信封在投递时才铸（合并批共享一个）——`deliverReception` 投出前 `PairingTable.markEnvelope` 把本批每条待飞条目的 `dispatchEnvelopeId` 回填为实际信封 id，再用同一 id 投递。判定 run 起跑 / 收束两帧都丢 → 对账补结按信封 id 结构命中（闭环 cr-1618 记的「判定投递的配对条目不记信封 id」边界） | `inbound-core.test.ts`「驱动信封回填 markEnvelope」；「判定 run 起跑 / 收束两帧都丢…」「合并批两帧都丢…」「通知 / 重试 run 的收束帧丢失不误补…」 |

> 既有语义留痕（cr-1623 探针实证）：合并批的批次收口只把非主条目标 `settled`、不各自发送——N 条消息一个答复，终稿只回发一次（主条目 `sent`）。帧路径与对账重放同形；此前无既有用例断言到这一步。

> 核义记录：真实账本探针（400 个会话文件 / 1556 条 run-end 行）显示「终稿行紧邻 run-end 行」在现行格式下恒成立（12-04 之后带终稿行的 82 条全部命中；未命中的 83 条均为压缩收束，本就无终稿行）；旧格式另有 11 条无终稿行的 error 收束——故取行规则按 settle 切片结构（跳过本 run 的 `context/error` 行后紧邻须是本 run 的 agent 终稿行），不按「最近一条发言」取。

## 六之十一、§7.3 事件源纠偏：交互转发与 IM 代答（cr-1709）

现象（2026-12-11 实证）：派活会话里 Agent 发起 `ask_questions` / 审批卡后，IM 侧收不到「【需要你确认】」，任务账不记「等人」，用户的回复照常进判定 run；WebUI 待答卡一直挂着。根因：`ac-inbound-row` 是宿主行，却在宿主进程订阅 `durable-interaction/opened` 等事件、取 `ctx.durableInteraction` 服务——两者都随 `durable-interaction` 壳行只存在于壳进程，cordis 事件不出进程，宿主侧永不触发（单测直发宿主 ctx 事件、进程内 provide 服务，测的是生产不存在的路径）。

| 要求 | 落点 | 测试（`tests/service.test.ts`「cr-1709 交互转发链」+ 既有用例改按帧驱动） |
|---|---|---|
| 交互开启 / 答复 / 关闭可观察 | 宿主唯一观察面 `post-office/frame-projected`：`onFrame` 增 `durable-interaction/opened` → `onInteractionOpened`、`replied` ∪ `closed` → 出账 + 出队；原三个 `ctx.on('durable-interaction/*')` 订阅删除（单一事件源，防重复转发） | 「awaiting_answer：目标 run 开 ask（opened 帧）…」「单一事件源…」 |
| ask wire 形可读 | `interactionRecordOf`：opened 帧的 ask_questions 载荷是前端 wire 形（`questions` 上提顶层、`payload` 剥除——`ac-post-office` stream-bridge `interactionWireOf`），在观察边界还原 payload 形 | 同上（测试助手 `interactionFrame` 按同一规则整形，与生产帧逐字段同形） |
| IM 代答可达持有方 | `tryAnswerInteraction` 经 `webServer.callRpc('interaction/reply', { id, answer })`——与 WebUI 待答卡同一实现（`ac-host-webui` face-shell：活壳枚举 → 盘上定位持有 Agent 拉起重投 → user 账本落作答行）；`closed` / `not-found` → 出队，本条消息走正常判定 | 「…用户回复经 interaction/reply 回投为答案」「应答面回 closed…」「无 web-server 行…」 |
| 没送到不吞消息 | 转发被平台拒收 → 撤出挂起队列 + 配对态回 `pending`（交互仍 pending，WebUI 待答卡可答；任务账 blocker 不动）；无可转发文本不入队 | 「转发被平台拒收 → …」 |
| 审批卡文案可读 | 第二行取审批卡 `need` 文案（`ac-permission-gate` `approvalNeedText`），缺席回落工具名；args 仍原样（§6.3） | 「审批卡「同意」…」（断言 need + 参数全文） |

> 边界（如实记录）：挂起队列 `pendingInteractions` 是进程内存态，宿主重启即丢——未答的转发提问此后回落判定路由（判定输入的 `[任务账]` 段仍标「等人中」，WebUI 待答卡仍可答）。ask 无超时：转发后用户一直不答，其下一条 IM 消息仍按设计（§7.3）被当作答案。

## 七、未落地面（如实记录）

| 项 | 状态 | 原因 |
|---|---|---|
| QQ 真机收发 | ✅ 已实测（2026-11-29） | 配对表实证 54 条真机闭环（52 sent：直答/分派/终稿回发/图片/表情/连发合并——`meta/inbound-pairings.json`、`cr/logs/cr-1445.md`〔msg_seq 去重〕、cr-1796〔序号改配对表持久化——宿主重启后进程内计数清零撞键，终稿静默丢弃〕、cr-1455〔合并投递〕、cr-1457:75〔宿主重启后 `[inbound/qq-main] 已上线`〕、cr-1460〔真机图片〕、cr-1461〔表情实测〕）；凭据 = appId+clientSecret（用户已确认无独立 token 法），经通道配置 credentialsRef |
| 群会话语义（g- 键） | ⛔ 不支持 | 群消息**明确拒收**（cr-1410，不静默错投）；接通需 QQ 群发送 API 实测依据 |
| 审批卡真机回投 | ⏸ 逻辑已修（cr-1409）；生产拓扑断链已修（cr-1709，六之十一），真机未验 | 同上（凭据） |
| 提问 / 审批卡转发到 IM（生产拓扑） | ⏸ cr-1709 前从未生效（交互事件不出壳进程），已修；真机未验 | 需 QQ 真机发一条会触发 `ask_questions` 的派活任务验证 |

## 八、自审补强项（设计未明写但真实场景必需）

| CR | 内容 |
|---|---|
| cr-1413 | 多通道 pending 隔离 · **跨用户泄漏** · **被动窗口致消息丢失** · 计数回收 |
| cr-1414 | uuid 会话目标推断（dispatch_task new 的会话可 continue） |
| cr-1415 | 通道停用时在飞任务处置（告知 + 终结；进程收束不终结） |
| cr-1416 | 配对表终态时效裁剪（隐私/体积） |
| cr-1417 | send_reply 与终稿去重 |
| cr-1418 | 判定上下文 token 预算（list_conversations 总量 / pending 表上限） |
| cr-1419 | 自激闸 · 可摘除性降级 |
| cr-1420 | 入站图片保留期清理 |
| cr-1421 | 适配器启动失败退避重试 |
| cr-1422 | run 异常收束失败文案（不再静默） |
| cr-1423 | inbound/list 分页与过滤 |
| cr-1412 | 超时告知用户（§4.2 要求） |
| cr-1408 | §5.1 低权校验（cr-2169 收敛为存在性校验） |
| cr-1425 | **§8 settings 分层开关**（全局总开关 + Agent 接受开关） |
| cr-1409 | 审批卡答复形态修复 |
| cr-1618 | **veto 收束兜底补绑派活条目**（run-end 行带驱动信封 id）· 结束通知写明失败原因 · veto 无正文失败文案 |

以上均在 `packages/ac-inbound-row/tests/`（72 用例）与 `ac-inbound-core/tests/`（35 用例）有回归锁。
