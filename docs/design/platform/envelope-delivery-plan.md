# 信封投递方式实施计划（delivery 单轴取代 lane / placement / budget）

> 性质：实施计划——把「这封信以什么形态进入会话」收成信封本体的单轴三值字段 `delivery`，退役话语信封的两轴 `lane` + `placement` 与防自激预算 `budget`；事件信封补同一字段。
> 状态：现行 · cr-1542 2026-12-03 已实施（三值 `steer` / `queue` / `silent`、缺省 `queue`、字段名 `delivery`、budget 连带退役；落地取舍与验证见 `cr/logs/cr-1542.md`；旧信封 lane/placement/budget 读侧容忍映射留在 `ac-shell-conversation` `deliveryOf`，下个整理批删）· cr-1543 2026-12-03 复议：§1.2 发信点按经济账逐点改显式 steer（四处）+ §2.5 链跑 queue 合并消费 · cr-1560 2026-12-03 群扇出补裁决（§1.2 末行，显式 queue）+ 合并组键补 `archive-review-request` 护栏 · cr-1565 2026-12-03 渲染归位（§1.4：分隔行 ⟺ 事件行且 delivery≠silent，silent 便签挂轮成卡）· cr-1632 2026-12-07 restart_shell 续跑注入前按会话状态先收口达阈归档（§1.2 表注，不与 boot 自愈 archiveAll 竞态）· cr-1894 2026-12-20 群未发言便签改 queue 收束即唤醒纠正轮（§1.2 表末行；silent 便签形态只留给纠正轮自身再失败的那一张）
> 读者：实施本计划的人；改 `ac-envelope-core` / `ac-shell-conversation` 状态机 / 任何投递入口（前端 send、判定者 dispatch、subagent send、宿主侧机制发信点）的人。

## 一、背景与根因

### 1.1 三个决策、两轴历史堆叠

投递里只有三个独立决策：

| 决策 | 问题 | 现状编码 |
|---|---|---|
| ① 唤起 | 这封信要不要让 Agent 跑一轮 | 无一等表达——`budget=0` 是副作用式，`kind=grant/revoke` 是类型式 |
| ② 消费点 | 要唤起的话，何时进模型上下文 | `lane`（next-step / next-turn）**和** `placement`（steer / next-run）两轴 |
| ③ 可撤销 | 进「等下一轮」后还能否拔出插话 | 隐含在 turnQueue 条目形态里 |

`placement` 是 cr-1367 把「steer 落空回落」从调用方收归状态机时加的子选项，只在 `lane=next-step` 分支被读；`placement=next-run` 与 `lane=next-turn` 是**同一结果的两种写法**（决策表塌缩——`state.test.ts:45` 断言即此）。两轴并存是堆叠不是正交。

### 1.2 事件信封没有注入时机字段

cr-1520 分形后 `EventEnvelope` 类型本体无时机字段，消费面 `receiveEvent` 从 `payload` 捞 `lane/placement`。发信点绝大多数不声明 → 缺省 `steer`。

**裁决经济账（cr-1543 复议，2026-12-03）**：一次 run 唤醒 = 一次全上下文 LLM 调用；steer 并入在途 run 的下一步（那一步本来就要发生）= 零额外调用。所以缺省改 `queue` 后（安全的独立轮——漏声明的新发信点不会注入用户对话），**已知发信点按「能否并入在途 run」逐点显式声明**：

| 发信点 | origin | 终态 delivery | 依据 |
|---|---|---|---|
| `apps/host/boot.ts:507` restart_host 通知 | mechanism | **steer** | 通知到达时原 run 多数仍 busy，Agent 会自己查换代结果——并入省一次唤醒（cr-1099 的「被当素材消费」正是所要）；idle 时 steer/queue 无差别 |
| `apps/shell/boot.ts:1355` restart_shell 续跑 | mechanism | **steer** | 与 host 侧对称。cr-1632：投递前先 `archive.maybeArchive(uuid)`（达阈先归档、等到落边界再注入）——此前与 boot 自愈 archiveAll 无序，归档先起跑时本信 steered 进整理轮（边总结边续跑），续跑先起跑时归档请求撞 busy 排队（排队形态回放位见 `compaction-v3-injection.md` §8 #9） |
| `timers-row.ts:1374` 定时唤醒 | timer | **steer** | 「到期做一件事」并入在途 run；当年「隐藏机制 run 回答被丢」是 M20 隐藏 run 的事，cr-1520 后 timer 事件是一等 context 行，约束不存在 |
| `ac-jobs/wakeup.ts:114/150` job 收束回投 | job | **steer** | 发起方在途时顺手读终稿转发，省一轮 |
| `ac-goal/index.ts:304` goal 轮 | goal | queue（缺省） | **硬约束**：`GOAL_ROUND_META` 挂 run 请求 meta 按轮计数（`ac-goal:253`）——并入即漏计一轮，`maxRounds` 失准 |
| `ac-shell-rows/archive.ts:442` / `timers-row archive-all` 归档整理轮 | archive | queue（缺省） | **硬约束**：整理提示词是维护指令（总结 / 调 session_digest），注入用户 run 会在对话中途开始总结 |
| `ac-memory/dream.ts:136` dream / `index.ts:503` 记忆迁移 | dream / mechanism | queue（缺省） | 同上，维护指令 |
| `ask-questions/index.ts:183/219` late-reply | interaction | steer（既有） | run 已死，撞 busy 时 steer 让活跃 run 消费答案 |
| `plugin-registry-row.ts:563` 插件续跑 | plugin | queue（缺省） | **硬约束**：旧 run 跑旧代码，「新代码已生效请重做 X」注入进去它用旧代码再做一遍 |
| `inbound/service.ts:917/1222/1543` 判定投递 / digest / 升级 | inbound | steer（显式） | 判定会话并批 |
| `inbound/service.ts:2126` dispatch continue | inbound | 由判定者定（缺省 queue） | 补充材料 steer / 新任务 queue |
| `inbound/service.ts:2278` 新会话 | inbound | queue（缺省） | 新会话独立 uuid 恒空闲 |
| `send_agent`（messaging-tools） | — | wait=false **steer** / wait=true queue | 保现状：原 busy 缺省注入；wait=true 要独立 run 等终稿 |
| `ac-shell-rows/shims.ts` GroupShim.send / `ac-host-rows/groups-row.ts` group/send 群扇出（cr-1560） | group | **queue（显式）** | 群广播是话语、主内容——不满足 steer 经济账的前提（注入信被在途 run 当次要素材吸收、下一步本来就要发生）；steer 下到达率越高 run 越长（上下文单调增长、有 pending 即不收束——cr-1291 雪崩形态），queue 下每成员流唤醒率 ≤ 1/run 与群消息速率无关，k 条一并进一个 run = 一次回/不回决策（cr-1543）。cr-1542 前缺省 steer（lane 缺省随动）、cr-1542 缺省翻转时未经裁决随动——本行补裁决 |
| `ac-shell-conversation/service.ts` noteGroupUnsent 群未发言便签（cr-1558 → cr-1894） | mechanism | **queue（显式）** | 便签是对刚收束 run 的纠正，价值随时间衰减：silent 要等「任意下一封信」（可能是几小时后的群消息）才被读到，模型届时才补发一句早已过时的话。收束点门仍持有 → queue 入队 → 链跑立即消费成纠正轮（与已排队群帖同组键 `x\|\|\|\|\|`，一并进一个 run = 一次回/不回决策）。不用 steer：run 已收束，注入必落空转排队，同一结果多一跳。一条链至多唤醒一次：批内（驱动 + 合并项）已含便签——纠正轮自身再失败——本张降 silent 只落账，不构成自激环 |

steer 的代价（有界）：上下文耦合——在途 run 的任务框架会吸收这封信，模型可能当次要信息处理；但注入行落账、context 行全量准入，本轮忽略下一轮历史仍在。

### 1.4 渲染归位（cr-1565，2026-12-03）：分隔行 ⟺ 唤起行

事件行在前端的**结构位置**由 delivery 决定——它是「这封信以什么形态进入会话」的直接投影，与 origin（成因）正交（同一 origin 随时机落不同格：timer / job / restart 都是 steer）：

| delivery ＼ 到达时 | idle | busy |
|---|---|---|
| `queue` | 分隔行（行 = 下一轮首条，轮边界） | 分隔行（排队 → 消费点落行 → 轮首） |
| `steer` | 分隔行（退化为开新轮，行仍是轮首） | 注入卡（步边界并入在途 run，挂轮不拆） |
| `silent` | 卡（挂前一轮尾——关于刚收束 run 的便签） | 卡（挂当前轮） |

> 排队行的**展示位置** = 消费点落账位置（cr-1588）：读面排序键 = 行送达时刻
> （`deliveredAt ?? timestamp`——`orderKeyOf`，跨域去重按消息键归集）。排队信的
> timestamp 是发送时刻（cr-1485 时刻单源），按它排会插到在途 run 的终稿之前
> （展示序 ≠ 落账序；合并消费场景的因果标注 cr-1544 仍保留，但链跑场景无标注，
> 只能靠排版正确）。`deliveredAt` **只由两处送达点写点携带**（排队信消费点
> 补落 `deliverQueuedRow`、steer 落空转投补落——cr-1591）——其余行恒缺席，排序
> 回落 timestamp；writer 不无差别打戳（写入时刻 ≠ 语义位置，事后补写会整段漂
> 到末尾）。

> steer 落空转投（`steer` × busy 格的落空形态——run 收束封口后到达，loop 拒绝
> 注入）：转投点补落入站行并带 `deliveredAt`，随后链跑消费——行 = 下一轮首条。

**判据单点**：分隔行 ⟺ 事件行（`source:'event'`）且 `delivery≠silent`；其余走注入卡通道（cr-946 机制行分隔符语义对 queue/steer 行不变）。实现杠杆：事件信封入站 context 行随行落账 `delivery` + `origin`（`inboundRowOf`——消费面 `deliveryOf` 落值；出站回显行同形），steer 忙路径 `driveRun` 传 `injectMeta.injectSource = env.origin`（journal inject 行的卡 kind；此前缺省 `'steer'` 卡标题退化成通知全文），fold view 三族行透传、silent 便签参与 cr-1132 锚派生；前端 `isInjectEvent` 加 silent 分支、`toInjectCard` 事件行 kind 取 origin。silent 落账即发 `session/context-injected`（injectionId = requestId，与刷新行同锚去重；label = 首行，正文由延迟重拉的权威行承载——瘦身纪律）。旧行（无 delivery 键）= queue 语义，分隔行不变；会话设置变更行（cr-889，直落 context+label）显式落 `delivery:'silent'`——它本就不开 run。

用户裁决（2026-12-03）：job 闲时回投**分隔**（steer·idle 格）——回执是用户在等的信，站时间线主位，不进链栏（避免关键终稿回复被淹没在思考过程里）。

### 1.3 budget 名存实亡

| 承重点 | 现状 | 判定 |
|---|---|---|
| `postReply` 回信 `budget: orig.budget - 1`（`service.ts:2176`） | 唯一真正逐跳衰减点 | 但 `budgetAfterReceive` 对 `sender==='user'` 重置满额，而 user 桩不走 `plan()`——衰减链只对 agent⇄agent 生效 |
| `notifyCompletion` 回执 `budget: 1`（`service.ts:896`） | 注释原话：「预算 TTL 对回声链不提供保护（根因 B），终止判据只依赖本引导」 | **承认失效** |
| `pushInteractionOpened` `budget: 1`（`service.ts:2267`） | 一次唤醒 | 在 delivery 语义下就是普通 `queue`（唤醒一次是缺省，无续跑概念） |
| `replyPeerBridge` `budget: 0`（`service.ts:2231`） | 只落账 | **就是 `silent`** |
| `deliver` 缺省 `budget: 3` / `consumedByAutoWake` | 常量 / 零生产调用 | 死码 |

真实防自激靠的是：① `replyTargetOf` 自回环/null 判定（cr-638）；② `completion` 标记让回执不唤醒对桶（cr-711/712）；③ 防自激引导文案（cr-1317）。`budget=0` 的「只落账」用法正是 `silent` 的真实用例。协议规格 F-8「链式传播待钉」是对一个已死设计的待钉。

## 二、终态规格

### 2.1 类型

```ts
/** 投递方式（cr-15xx）：这封信以什么形态进入会话——发信方声明意图，收方状态机决策 */
export type Delivery = 'steer' | 'queue' | 'silent';
```

| 值 | 唤起 | 消费点 | 可撤销 | 隐喻 |
|---|---|---|---|---|
| `steer` | 是 | 活跃 run 的下一个步边界（无活跃 run 则开新轮） | 否（注入即消费） | 插一句 |
| `queue` | 是 | 本轮收束后的新 run | 是（turnQueue 条目，QueueDock 可拔出转 steer / 可删） | 排队 |
| `silent` | 否 | 下次任意 run 复读（`historyFor`） | — | 贴便签 |

**承载位置**：话语信封 `Envelope.payload.delivery?: Delivery`（与 `text` 同级——payload 是话语的开放词汇面）；事件信封 `EventEnvelope.delivery?: Delivery`（本体字段——事件 payload 是透明通道，时机是协议位）。两者缺省皆 `queue`。

**为什么缺省 `queue`**：事件 = 因果机器点火 = 独立轮是常态；steer 是例外，由发信点显式声明。话语侧用户 Enter 本就是 `queue`（cr-575 产品化），缺省对齐现状。

### 2.2 状态机（`state.ts plan()`）

```
admitted=false        → deduped
delivery='silent'     → ledger-only（reason:'silent'）——不进 inbox
kind ∉ {message,event} → ledger-only（reason:'control'）
idle                  → run（占门）
busy + steer          → steer（落空 → 转 turnQueue，既有 cr-627/cr-746 语义不变）
busy + queue          → queue
```

`plan()` 入参删 `lane / placement / budget`，换 `delivery: Delivery`；`DeliverPlan` 的 `ledger-only` reason 联合加 `'silent'`、删 `'budget-exhausted'`。

### 2.3 silent 的三条落地语义

1. **不开 run**：`plan()` 直接 ledger-only；**不进 inbox**（没有可消费的未来——它等的是「任意下一封信」触发的 run，复读靠 `historyFor`）。
2. **落账形态**：话语 `silent` 落**发言行**（`role:agent, agent_id:sender`——user 的便签在 UI 上显示为用户气泡，只是没触发回复）；事件 `silent` 落 **context 行**（`role:context, source:'event'`）。两种都进 `foldLlmReplay`（发言行天然进；context 行经 cr-1106 全量准入——这是 silent 能成立的前提）。
3. **幂等**：requestId 准入照常。

### 2.4 退役清单

| 退役 | 位置 | 替代 |
|---|---|---|
| `Envelope.budget` 字段 | `envelope.ts:43` | 删 |
| `DEFAULT_BUDGET` / `budgetAfterReceive` / `isBudgetSource` / `consumedByAutoWake` / `entersInbox(kind,budget)` | `budget.ts` 整文件 | 删；inbox 判定改 `delivery !== 'silent'`（`inboxWorthy`：事件恒 true 的特判随之消失——统一按 delivery） |
| `payload.lane` / `payload.placement` | 话语信封 | `payload.delivery` |
| `DeliverOptions.lane / placement / budget` | `service.ts:110-127` | `DeliverOptions.delivery` |
| `EventEnvelope.payload.lane/placement` 读侧 | `receiveEvent`（`service.ts:464-465`） | `env.delivery ?? 'queue'` |
| 主线 `ac-conversation` 契约 `ConversationLane / ConversationPlacement / budget` | `contract.ts` / `service.ts` | 删（type-only 消费方只剩 `ConversationQueuedItem`，不受影响） |
| 协议规格 A1 budget 段 / F-8 / A4 inbox 边界的 budget 判据 | `protocol-spec-envelope-lock-guardian.md` | 改写为 delivery 定义 |

**存量兼容**：壳收到带 `payload.lane` 的旧信封（inbox durable 里可能有）——`receiveEnvelope` 读侧加一次性容忍映射：`lane:'next-turn' || placement:'next-run'` → `queue`；`lane:'next-step'` → `steer`；`budget===0` → `silent`。容忍窗只读不写（发信面不再产出），下个整理批删。

### 2.5 行为变更（显式声明）

| 变更 | 现状 | 终态 | 风险 |
|---|---|---|---|
| 事件信封 busy 缺省 | steer（并入在途 run 当素材） | queue（排队独立轮） | 缺省是安全侧（漏声明的新发信点不会注入用户对话）；已知发信点按 §1.2 表显式声明——restart_host / restart_shell / timer / job 四处 steer，goal / 整理轮 / plugin 三类留 queue（各有硬约束） |
| 链跑 queue 消费 | 逐条：N 条排队 = N 次唤醒 | **合并消费**（cr-1543）：收束点批量出队，同组条目一并进一个 run | 合并组键 = user/agent 组 + model 覆盖 + 无 replyConversation + 无 run 级记账键（goal-round / escalation）+ 无维护指令轮标记（`archive-review-request`，cr-1560——整理轮是事件信封、组键与 agent 群广播同为 `x\|\|`，此前「天然隔开」实未隔开：合并项 meta 被丢则 session_digest 守卫失权，作驱动则边总结边回群）；遇到第一条不可合并的停下留作下一轮首条（FIFO 不变）。run meta 把 inboundRequestId 并成 `inboundRequestIds` 复数键（cr-1455 配对表协议：一次 run 绑 N 条）。steer 侧本就是步边界一次排空全部待注入项（`agent-loop:516`），无需改 |
| agent⇄agent 互答链硬上限 | budget 3 跳 | 无硬上限——靴带 = 引导文案 + completion 判定 | 现状注释已承认 budget 对回声链不提供保护；若要硬上限，正确归位是会话机层 `MAX_AUTO_WAKES`（每会话时间窗自动唤醒计数），另开 CR |
| `pushInteractionOpened` / `notifyCompletion` | `budget:1` | 普通 `queue` | 无——唤醒一次本就是缺省 |

## 三、分批切分

一个 CR（中间态 `lane` + `delivery` 并存 = 重复两份迟早走散）。表内顺序即实施顺序。

| # | 面 | 文件 | 内容 |
|---|---|---|---|
| 1 | envelope-core | `packages/ac-envelope-core/src/envelope.ts` | `export type Delivery`；`EventEnvelope.delivery?: Delivery`；`makeEventEnvelope` init 加 `delivery?`；`validateEventEnvelope` 加 delivery 词表检（`EventEnvelopeField` 联合加 `'delivery'`）；删 `Envelope.budget` / `makeEnvelope.budget` / `validateEnvelope` budget 检 / `EnvelopeField` 的 `'budget'` / `DEFAULT_BUDGET`；`payload` 注记段：`lane/placement` 两行换 `delivery` |
| 2 | envelope-core | `src/budget.ts` `src/index.ts` | 删 `budget.ts`；`index.ts` 导出面同步 |
| 3 | 状态机 | `ac-shell-conversation/src/state.ts` | `plan()` 入参 `lane/placement/budget` → `delivery`（必填，调用方传解析后的值）；`DeliverPlan` reason 加 `'silent'` 删 `'budget-exhausted'`；`Lane` / `Placement` 类型删（`QueuedTurn` 不变）；头注释 budget 段改写 |
| 4 | 消费面 | `ac-shell-conversation/src/service.ts` | 新增 `deliveryOf(env): Delivery`（话语读 `payload.delivery`、事件读 `env.delivery`，含 §2.4 容忍映射，缺省 `queue`）；`receiveEnvelope/receiveEvent` 改用；`DeliverOptions` 删 `lane/placement/budget` 加 `delivery?`；`deliver/deliverEvent` 透传（话语进 `payload.delivery`，事件进本体）；`postReply` 删 `budget` 行；`replyPeerBridge` `budget:0` → `delivery:'silent'`；`pushInteractionOpened` / `notifyCompletion` 删 `budget:1`；`inboxWorthy` 改 `deliveryOf(env) !== 'silent'`（事件特判消失）；`import` 去 `budgetAfterReceive/entersInbox` |
| 5 | 测试 | `ac-shell-conversation/tests/state.test.ts` `service.test.ts` | 决策表重写（steer/queue/silent × idle/busy）；`budget` 用例删；`lane/placement` 断言改 `delivery`；新增 silent 三测：话语便签不开 run + 落发言行；事件便签不开 run + 落 context 行；幂等重发不双写。既有「事件 busy + next-turn → 排队」测试改断言 `delivery:'queue'` |
| 6 | 入口 | `ac-host-webui/src/web-api.ts:228-249` `apps/host/user-stub.ts` `ac-client-ui-conversation/client/chat-core.ts:431-460,548` | web-api 白名单 `lane/placement` → `delivery`（三值）；user-stub `UserSendOptions` 同；chat-core `busyMode` → `delivery`（Enter=`queue`、Cmd/Ctrl+Enter=`steer`——行为不变，只换字段名） |
| 7 | 判定者 | `ac-inbound-row/src/face.ts:207-235,585-590` `src/service.ts:2062-2142` | `dispatch` 工具 schema：`lane` + `placement` 两参并 `delivery`（enum steer/queue，缺省 queue）；`GUIDELINES_INBOUND` 同步（「补充材料 → delivery:"steer"；同目标新任务 → delivery:"queue"」）；`executeDispatch` 删推导；`dispatchContinue` 入参换 `delivery`；信封 `payload: { delivery, meta }` |
| 8 | subagent | `ac-shell-subagent/src/service.ts:278,621-642,1153-1167` | `sendInProcess` mode `steer/next-run` → `delivery: 'steer' | 'queue'`；工具 schema `mode` 枚举 `next-run` → 改 `queue`（描述同步）或保留 `next-run` 作别名——建议改，与全仓词一致 |
| 9 | 发信点 | `ac-inbound-row/src/service.ts` ×5、`apps/host/boot.ts:507-520`、`ac-memory/src/index.ts:503-509`、`ac-shell-rows/src/archive.ts:422,442` | 判定投递（:917）/ digest（:1222）/ 升级（:1543）显式 `delivery:'steer'` 保现状；dispatch continue（:2126）/ 新会话（:2278）缺省；restart_host `payload.lane` → `delivery:'queue'`（= 缺省，可直接删）；memory 迁移 `placement:'next-run'` → 删（缺省）；archive 行 deliver options 类型签名删 `mechanism/budget` 加 `delivery` |
| 10 | 主线 | `ac-conversation/src/contract.ts` `service.ts` | 删 `ConversationLane / ConversationPlacement`、`budget` 相关；`service.ts` 的 `effOptions.lane/placement` 分支改读 `delivery`（主线已无运行时消费方——改到 typecheck 过即可，不投入测试） |
| 11 | 文档 | `protocol-spec-envelope-lock-guardian.md`（A1 删 budget / F-8 删 / A4 inbox 边界改 delivery）、`session-design.md §4.1`（话语 vs 事件段补 delivery 三值）、`inbound-implementation-map.md:86`、`inbound-channel-plan.md:292`、`inbound-enablement.md:366`、`host-shell-row-manifest.md:83`（「inbox 双队列 next-step/next-turn」措辞）、`cr-1382.md` 表注「已被 cr-15xx 取代」 | 本档 §二 为事实源 |
| 12 | 清理 | 全仓 grep `budget` 在信封语境的残留注释（`ac-agent-loop/contract.ts:35` MAX_AUTO_WAKES 注、`ac-goal/index.ts:17`、`ac-messaging-tools/index.ts:88` 注释） | 注释改写，不留双轨叙事 |

## 四、测试标准与验证目标

**测试标准**：改动面走验证阶梯——`pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 eslint；动了契约/行集 → `pnpm test` 全量；动了会话链路 → `pnpm test:integration`。

**验证目标**（目的态断言，可判定）：

| # | 断言 |
|---|---|
| V1 | 全仓源码（非测试）grep `lane: 'next-|placement: '(steer|next-run)'|.budget|budgetAfterReceive|entersInbox` 在信封语境零命中（`ac-text-budget` / `ac-archive-core` 等同名异义不算） |
| V2 | `state.test` 决策表：idle + 三值 → run；busy + steer → steer；busy + queue → queue；busy/idle + silent → ledger-only(reason:'silent') |
| V3 | 事件信封 busy 时不带 delivery → `queued`（旧断言 `steered` 翻转——这是 §2.5 的行为变更）；带 `delivery:'steer'` → `steered` |
| V4 | silent 话语：落发言行（`role:agent, agent_id:sender`）、无 run 行、inbox 空；silent 事件：落 context 行、无 run 行；下次任意信到来触发的 run 其 `historyMessagesFor` 含该行 |
| V5 | 前端 Enter（busy）→ RPC 载荷 `delivery:'queue'`；Cmd/Ctrl+Enter → `delivery:'steer'`（`chat-core` 单测） |
| V6 | 判定者 `dispatch{continue, delivery:'steer'}` → 目标会话 busy 时 `steered`；缺省 → `queued` |
| V7 | `cr-git check` 过；文档无「lane / placement / budget」双轨叙事（A4 / session-design / inbound 三份 / manifest 措辞已改） |
| V8（cr-1565） | 事件入站 context 行携带 `delivery`（= deliveryOf 落值）+ `origin`；steer 忙路径 inject 行 `injectSource = origin`；fold view 三族行透传，silent 便签派生锚；前端 `delivery:'silent'` 事件行不拆轮挂卡（kind = origin、首行作标题），steer/queue/无 delivery 行维持分隔轮 |

## 五、裁决记录

| 议题 | 候选 | 裁决 | 理由 |
|---|---|---|---|
| 字段名 | `inject` / `when` / `timing` / `lane` / `placement`（复用）/ **`delivery`** | `delivery` | `inject` 撞 `journalInject/injectDurable`（run 内驻留注入是另一回事）；`when/timing` 宽泛；复用 `lane` 字面「车道」对 silent 不成立；复用 `placement` 字面「位置」同病且是待退役的冗余轴。`delivery` 与 `deliver()/DeliverOptions/DeliverOutcome` 同族，A4「消费时机」的发方视角 |
| 取值词 | `turn` / `followup` / `dormant` / `note` / `attach` / `queue` / `silent` | `steer` / `queue` / `silent` | 同一语义族（打扰程度）：插话 / 排队 / 静默；`steer` 业界通用（Codex / OpenClaw / Gemini / ACP）；`queue` 对齐 OpenClaw `queue` 模式与 Claude `queueOperation:enqueue`，且与 `turnQueue / conversation/queue RPC` 同词同义；`silent` 用户定词 |
| 缺省值 | `steer` / `queue` | `queue` | 事件 = 独立轮是常态；steer 是例外须显式声明（§1.2 表：五处缺省与意图相反） |
| 第三值是否现在加 | 加 / 等调用方 | 加 | `replyPeerBridge budget:0` 即现存调用方；`budget` 退役后「只落账不唤起」需要一等表达，否则留空位 |
| `interrupt` 值 | 加 / 不加 | 不加 | 中断在途 run 是控制面（`conv.interrupt()` 已有），不是投递语义 |
| budget 退役 | 退 / 留 | 退 | §1.3：名存实亡；真实防自激靴带另有三处；`budget=0` 用法被 silent 吸收 |
| 两轴退役分批 | 批 1 加字段 + 批 2 退役 / 一个 CR | 一个 CR | 中间态两套词并存 = 重复两份迟早走散 |
| 互答链硬上限 | 留 budget 兜底 / 另开会话机层计数 | 不留，另开 CR（若需要） | 现状注释已承认不提供保护；正确归位是会话机层时间窗计数，不是信封位 |

## 六、业界对照（调研 2026-12-03）

| Harness | 机制名 | 取值 | 备注 |
|---|---|---|---|
| OpenClaw | `messages.queue.mode`（`/queue <mode>`） | `steer` / `followup` / `collect` / `steer-backlog` / `interrupt` | 无人用「时机」抽象名词做字段名，都从动作/队列模式命名 |
| Claude Agent SDK | `queueOperation`（流式输入） | `enqueue` / `dequeue` / `remove` / `popAll` | 队列操作视角 |
| Codex app-server | `turn/steer` RPC vs 普通 send 走 queue | 二分 | — |
| Gemini CLI | steering instructions vs queued | 二分 | PR #25683 从「忙时排队」改为「忙时注入」 |
| OpenCode | `queued`（消息日志派生谓词） | 单一（下轮边界） | 无显式队列 |
| ACP | 无 mid-turn 输入 | — | 只有 `session/cancel` |

结论：`steer` 是业界通用词；「排队到下一轮」业界称 `followup`（OpenClaw）/ `enqueue`（Claude）；本档选 `queue` 与仓库既有 `turnQueue` 对齐。
