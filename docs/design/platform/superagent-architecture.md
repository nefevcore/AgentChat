# Super-agent 架构（superagent-architecture）

> 性质：域深设计——super-agent 的结构、不变量与边界：以判定会话（前台，reception）为中枢、以独立任务域为记忆的事件驱动多 Agent 架构。本文只写决策与理由；实现细节在 [superagent-tasks-plan.md](superagent-tasks-plan.md)，通道机制在 [inbound-channel-plan.md](inbound-channel-plan.md)。
> 状态：现行 · cr-1569 2026-12-03 成文 · cr-1582 2026-12-04 任务账定稿 · cr-1583 2026-12-04 对照现码修订 · cr-1584 2026-12-04 按路线 B 重写（任务域自 inbound 拆出为独立宿主行，取代 cr-1582 的账形态裁决）· cr-1585 2026-12-04 拆分（实现细节下潜 -plan）。
> 读者：动判定会话 / 任务域 / 配对表 / 事件接入的人；评估「系统里哪些路径受结构化分派保护」的人。

## 〇、一句话

**任务态搬家：从「配对表上的寄生字段」搬到独立的 `tasks` 行——它只看帧面、只被登记，不看配对表。**

其余全部是这句话的推论。

| 问 | 答 |
|---|---|
| super-agent 是什么 | 一个**判定中枢** + 一个**独立任务域**：无人在场的触发先经判定，再决定派给谁、以什么授权派 |
| 中枢在哪 | inbound 前台——每通道（或每用户）一条长滚动判定会话，工具面只有路由 / 读面 / 回执 |
| 任务域在哪 | 宿主行 `tasks`（纯库 `ac-task-core`）——唯一输入是帧面与域事件；inbound 行整行摘除后任务态仍在 |
| 两本账怎么分 | 回发账（inbound 域）管消息 ↔ run ↔ 回程；任务账（任务域）管任务生命周期与派活成员 |

## 一、为什么是独立域

### 1.1 要解决的问题

| 问题 | 结构解 |
|---|---|---|
| 委派不稳定 | **恒过判定**：无人在场的触发不直达执行会话，判定者自身不能执行——「是否分派」从提示词纪律变成结构不变量 |
| 人的注意力是上限 | **等人是一等事实**，置顶可见 |
| 上下文随执行体碎裂 | **账外置于会话**：执行会话只是任务的一个绑定 |
| 授权随触发泛滥 | **授权只来自模板**：触发者与判定者都只能在运营者定义的空间内选择 |
| 异常不是崩溃 | **任务级看护**：盯账不盯进程 |
| 任务态寄生在通道行 | **任务域独立**：换通道、摘 inbound、WebUI / timer 发起——都碰不到任务账，除非任务域自己就是独立的 |

### 1.2 为什么不是「inbound 里的第二张表」

cr-1582 把 Ticket 放进 `ac-inbound-core`，与 `PairingTable` 同库同写入口。复审发现：Ticket 的每次状态转移都是消息事件的下游（唯一独立写事件是 cancel）——它实际上是配对表的**投影**，却按独立**账**的重量建：第二文件、第二状态机、四路收束双写、跨账愈合规则。

账形态搬自 dsh-superagent-prototype，但原型需要独立 Ticket 的三个理由在 AgentChat 均不成立：

| 原型的理由 | AgentChat 现状 |
|---|---|
| 触发无消息锚（CI / 日程事件），需要一等身份 | 入站消息天然有 `requestId`，幂等、持久、可审计 |
| Ticket 承载 Mandate（授权载体） | 本档裁决授权不入账——载体已被剥空 |
| Ticket 是 Thread 订阅图的节点 | Thread 未搬，订阅图不存在 |

cr-835 原话：「super agent 是 harness 之上的域插件」。落地时 Ticket 被压进 inbound 纯库——**域边界丢了，账边界还在**。路线 B 恢复域边界：独立的是依赖方向与生命周期，不是存储重量。

### 1.3 原则

| # | 原则 |
|---|---|
| P1 | 判定智能租用、机制状态自有 |
| P4 | 全部介入走信封，不操纵任何 Agent 的内部状态 |
| P5 | 宁漏不误：回发归属按 (conversationId, runId) 精确命中 |
| P6 | fail-closed：白名单空即全拒，模板非法即拒派 |
| **P7** | **域边界即依赖方向**：任务域对 inbound 零依赖；inbound 依赖任务域（dispatch 时登记），任务域不知道 inbound 存在 |

## 二、结构

### 2.1 依赖图

```
触发源 ──▶ 判定会话 ──dispatch──▶ inbound 行 ──登记──▶ tasks 行
                                    │  ◀───放行───────│
                                    │                      │
                                    └──── 帧（run/settled）──▶ 两边各自订阅，各写各的账
```

三条线，就这些。`tasks` 行不知道 `inbound` 存在。

### 2.2 三个契约面（任务域对外全部表面）

| 面 | 方向 | 内容 |
|---|---|---|
| `task/register` | 任何源 → 任务域 | `{ ticketId?, summary, scope, hold? }` → `{ ticketId, hold? }`。不带 ticketId 铸新；带则续投。登记面对所有源开放——WebUI / timer 接入时调同一面 |
| `task/dispatch-release` | 任务域 → 源（事件） | 前序派活收束、held 派活可投 |
| 信封 `meta.ticketId` | 源 → 壳 → 帧 | 随信封 `payload.meta` 跨壳，经 `run-started` 帧 `runMeta` 透传；任务域据此建 `runId → 派活` 索引 |

任务域**唯一事实输入是帧面**：`run/settled` 是 `run-end` 行 durable 落盘的投影（cr-976），订阅它等于直接消费账本事实。

### 2.3 不变量

| # | 不变量 |
|---|---|
| I1 | 无人在场的触发，执行 run 之前必经一次判定；**唯一豁免：挂起交互的答复**（它驱动已判定 run 的续走，再判 = 等人的 run 永远等不到答案） |
| I3 | 任务身份是 ticketId，不是会话、不是执行者、不是某条消息；一个任务可以换会话、换 run、开新轮 |
| I5 | 任务域是判定记忆的唯一事实源：换判定者零迁移，inbound 行摘除不丢任务态 |
| I8 | 人可撤回任一在飞任务：账上 cancelled（确定）+ 事件通知源作废未起派活 + 已起 run 经 stop 面中断（尽力） |
| **I13** | **任务域零 inbound 依赖**：不 import 任何 inbound 符号、不读 inbound 数据文件；所有跨域事实经 §2.2 三契约面 |
| **I14** | **同会话多派活有序**：后续派活在前序收束前不得被判定者视为可续投；交错由任务域裁决，不靠判定者自觉 |

## 三、边界：哪些路径经判定

| 触发源 | 经判定 | 理由 |
|---|---|---|
| IM 新消息 | 是 | 人在远端，不在任何会话现场 |
| IM 挂起交互的答复 | **否（显式豁免）** | I1 的唯一例外 |
| 代码托管 / CI / 环境事件 | 是（待接） | 无人触发、高频、作者可为机器 |
| 定时唤醒 | 应是（现为否） | 现直接投自会话由 Agent 自判，恰是委派不稳定的形态 |
| agent → agent / subagent | 否 | 发起方是运营者配置的智能，再过判定等于不信任它 |
| WebUI 直聊 | 否 | 人在场 |

分界线：**有应答能力的端点发起的投递不经判定；无人在场的触发源必经判定。**

不经判定 ≠ 不进任务域：WebUI / timer 发起的任务若要进账，调 `task/register`。

## 四、四个概念

| 概念 | 一句话 |
|---|---|
| 登记 | dispatch 过三闸后调 `task/register`，拿 ticketId，塞进信封 meta。三闸拒不登记；登记失败不投 |
| 收束 | 任务域从帧上拿 `(conversationId, runId)`，查自己的索引，找到派活，记结局。五态由此单点结算：`working` 有在飞 / `recoverable` 本轮有 failed / `done` 本轮全 ok / `observed` 只登记 / `cancelled` 已撤回 |
| 取消 | 任务域标 cancelled，发 `task/cancelled`；源收到后作废没起跑的派活（`ac-conversation.removeQueued` 现成）、中断已起跑的 run（尽力） |
| 等人 | interaction 记录只有会话键、无 runId——归属 =「该会话上在飞且已绑 run 的派活」；`working ∧ blockers 非空` 即等人，不另设状态 |

### 4.1 Ticket 形状

```
Ticket
  ticketId      任务域铸造
  scope         { channel, openid }   ← 不透明字符串，任务域不解其语义
  status        observed | working | recoverable | done | cancelled
  round         轮次（已收束后再派 +1）
  origin[]      触发 / 续投它的 requestId（只增）
  decision      判定摘要（兼一句话任务描述）
  dispatches[]  { requestId, conversationId, delivery, round, runId?, finish?, outcome? }
  blockers[]    在飞派活上未关闭的 interactionId
```

**边是派活，不是会话**：Ticket → 派活 → 会话两层 N:M，成员关系从 `dispatches[]` 派生。路线 B 下这条是硬约束——收束帧只带 `(conversationId, runId)`，任务域读不到配对表，**只能**靠派活条目上的 `runId` 反查归属。

**授权不入账、强度不是字段**：每次 dispatch 过三闸，重派即重校验；explicit 走 register、inferred 走 observe，是登记时的入参。

### 4.2 两域的代价

等人归属的规则「该会话在飞且已绑 run 的派活」在 inbound 行（按配对表）和任务域（按自建索引）**各写一遍**——两域零依赖的代价。两处输入面不同，无法共享。

### 4.3 看护

看护是任务域的内部策略（它已订阅帧面），不是另一个行。**按检测项分主路径**：循环 / 预算走事件，停滞走定时扫——无事件是停滞的症状，纯事件驱动对停滞失明。

### 4.4 判定记忆的生命周期

| 层 | 生命周期 |
|---|---|
| 任务域 | 任务的 |
| 回发账 | 消息的 |
| 判定会话 | 会话的 |
| 执行会话 | 会话的 |

换判定者 = 零迁移；换通道实现 = 任务域零感知（它只收到新的 scope 字符串）。

## 五、缺口

| # | 缺口 | 落点 |
|---|---|---|
| G0 | 任务域缺席 | `ac-task-core` + `tasks` 行 + inbound 接登记面 |
| G1 | 无强度语义（inferred） | inbound 强度 Gate → `task/observe` |
| G2 | 只有 IM 事件源 | 新适配器包（不依赖 G0） |
| G3 | 无结构化直通 | `InboundMessage` 线程键 + 任务域 `thread` 字段 |
| G4 | 定时唤醒不经判定 | timers 行投递选项（**投递方式须裁决**：现 `steer`，照搬会注入在跑的判定 run） |
| G5 | 无任务级看护 | 任务域内策略模块 |
| G6 | 无注意力面板 | 前端行读 `task/*` RPC |
| G7 | 执行面边界 | 现状即正确，补测试锁住 |

交付项、分批与验证目标见 [superagent-tasks-plan.md](superagent-tasks-plan.md)。

## 六、不做

| 不做 | 理由 |
|---|---|
| 另建 Router / Engine | 判定会话已是中枢；任务域是纯库 + 一个行 |
| 任务域 import 配对表 | 破 I13——一旦允许读，「摘 inbound 任务态仍在」即失效 |
| 配对表持 ticketId | 通道账不被任务语义污染；交接靠信封 meta 单向携带 |
| 给交互答复加判定 | 加判定 = 等人的 run 等不到答案 |
| 把 timer / source 判为端点 | 它们无应答能力；G4 改的是投递落点，不是端点身份 |

## 七、参考

概念与 DeepSeek Harness 团队《Super-agent 设计探索》（2026-10-31）及其开源原型同源（调研底稿 `sandbox/research/superagent-research-report.md`）。**与原型的偏差（有意）**：原型 Ticket 独立成**账**，本档让它独立成**域**——独立的是依赖方向与生命周期，不是存储；不需要原型的 Engine / 事务 / SQLite。前序计划档已归档 `archive/platform/superagent-master-plan.md` / `superagent-increment-plan.md`。

> 变更登记：cr-1569 成文；cr-1582 任务账定稿；cr-1583 对照现码修订；cr-1584 路线 B 重写；cr-1585 拆分——事件表 / 规则表 / 取消边界 / 投影规则 / 回程 / 映射点下潜 superagent-tasks-plan.md。