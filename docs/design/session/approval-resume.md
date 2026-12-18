# 审批可恢复续跑（approval-resume）

> 性质：域深设计——权限门审批等待点的中断语义与续跑机制：审批卡是可恢复检查点（resumable checkpoint），run 在等审批处被中断即收束，批准到达后由续跑 run 兑现。
> 状态：现行（裁决已定 2026-12-07：先甲后乙——**甲、乙 A′–D 均已实施**；实施注记见 §七）· cr-1643 2026-12-07
> 读者：动 `ac-permission-gate` 等待面、`ac-shell-conversation` 中断/恢复链、`ac-agent-loop` 入口、审批卡前端的人。

## 〇、一句话与三条前提

**审批发生在工具执行之前，所以「等审批」是 run 里唯一一个中断后零副作用的停点——把它做成检查点：中断即收束、卡片留在会话、批准到达唤起续跑。**

| 前提 | 代码事实（2026-12-07 源码） |
|---|---|
| 审核在工具执行前 | 门挂在 `tool/before-execute` waterfall 上，`askApproval` 返回前不调 `next()`——工具体从未进入 |
| 中断会话在无限等待用户 | `askApproval` 不观察 `call.signal`；loop 停在 `mapLimit` 的 `Promise.all`，走不到步边界的中止检查（§1.1） |
| 审核后的续跑不影响会话状态 | 被中断的调用确定未执行；续跑走标准收信链，是一个普通 run（§五逐项核查） |

## 一、现状与根因

### 1.1 四条中断路径在等审批处的表现

| 中断来源 | 现状链路 | 结果 |
|---|---|---|
| 用户 stop | `interrupt()` 只 `abort.abort()`；门的等待面不监听 signal；`tools.execute` 的超时只罩工具体（`next()` 之后），罩不到 waterfall | run 不收束、串行化门不释放、`conversation/stats` 恒报在跑；后续消息全部排队；再点停止无效——直到有人答卡 |
| 壳崩溃 / 被杀 | 审批记录 `pending` 留盘；boot `recoverPendingInbox` 按 cr-667 原地续跑同 runId | 未执行调用被 `resumeFromFacts` 合成 `UNCOMMITTED_TOOL_ERROR`（「是否已产生副作用未确认」——与事实相反）；模型重发，门再开一张新卡；旧卡永久悬置，批准它无人消费 |
| `restart_shell` | `requestRestart` 不中断 run（cr-658 自然收束语义） | 等审批处不存在自然收束，重启永不兑现 |
| 宿主重启 | 壳自持、等待面仍活；批准经 `interaction/reply` 的活壳枚举（盘上锁清单）仍达 | 不受影响 |

> 甲 + 乙 A′–D 均已实施（§七）：四行全部有了出口——stop = 在审批点暂停（卡片留存）、崩溃 = 检查点跨代、`restart_shell` = 审批停点中断语义、批准到达 = 续跑 run 回放兑现。

### 1.2 根因

**「等人」被做成了工具执行栈的一帧。** 审批等待以 `await askApproval()` 的形式住在 `tool/before-execute` 的调用栈上，生命期等于那次工具调用的生命期——于是 run 的中断、壳的换代都得迁就它：中止信号进不来（根因 A），进程死了等待方蒸发而卡片还在（根因 B）。

cr-1609 裁决 #1 已把 ask_questions 的等人改成会话事实（[run-state-conversation-buckets.md](run-state-conversation-buckets.md)）；审批依裁决 #4 保留在途等待，但没有补「在途等待遇上中断」的出口。本设计不推翻 #4：在途等待照旧，只补出口与续跑。

### 1.3 相邻事实（实施时一并处理）

| 事实 | 位置 | 影响与处置 |
|---|---|---|
| 已收束且非 `completed` 的 run，无结果调用读侧合成 `TOOL_OUTCOME_UNKNOWN` | `packages/ac-ledger-core/src/fold-core.ts` `foldStepsOf` | 对审批停点是错的（确定未执行）——由 §3.1 的显式结果行覆盖 |
| 未收束 run 的无结果调用合成 `UNCOMMITTED_TOOL_ERROR` | `packages/ac-ledger/src/fold.ts` `trajectoryOfFacts`、`packages/ac-ledger/src/service.ts` `resumeFromFacts` | 同上——崩溃路径由 §3.6 补落结果行覆盖 |
| 末步去重只认「末条轨迹是无工具的 assistant」 | `packages/ac-ledger/src/fold.ts` `foldLlmReplay` | 中断 run 的终稿行正文 = 末步正文；末条是 tool 消息时不让位，正文在工具结果之后二次出现——批 A 用例核实，属实则一并修 |

## 二、设计模型

### 2.1 审批卡 = 可恢复检查点

卡片（durable interaction，`kind='approval'`）状态机不变（`pending → answered → closed`），语义扩展为会话级事实：

| 状态 | 旧语义 | 新语义 |
|---|---|---|
| `pending` | 有等待方在跑 | 会话有一件待批准的调用：run 在途，门附着等待（裁决 #4 不变）；run 已收束，是待兑现的检查点 |
| `answered` ∧ 批准 ∧ 未 `closed` | 已消费（实际从不关闭） | **未兑现批准**——下一次匹配执行兑现并关闭 |
| `closed` | 终止 | 终止：`consumed` / `rejected` / `timeout` / `discarded` |

- **调用身份** = （会话键 `key`，工具名，参数深等）。同一身份至多一张未关闭卡。
- **检查点标记**：开卡时 `payload.checkpoint = { run, step, toolCallId }`（step = 模型步序号——步级续跑的归组键，I6）。升级前的遗留 `answered` 记录没有它，永不兑现——否则升级后会把历史批准当授权重放。

### 2.2 五条不变式

| # | 不变式 | 由谁保证 |
|---|---|---|
| I1 | 中止信号恒能结束门的等待；run 在等审批处被中断即收束 `interrupted`，被中断调用落「未执行」结果行 | 门等待面与 signal 竞速（§3.1） |
| I2 | 卡片归属会话而非 run：run 收束不关卡；只有兑现 / 拒绝 / 超时 / 丢弃关卡 | abort 路径不 close；等待方消费即 close（§3.3、§3.4） |
| I3 | 同一调用身份至多一张未关闭卡：重发附着，不开新卡 | 开卡前按身份查盘（§3.2） |
| I4 | 一次批准恰被一次执行兑现；兑现即 `close('consumed')` | 兑现点单源（§3.3）；遗留记录无检查点标记，永不兑现 |
| I5 | 续跑是普通 run：经 `receiveEnvelope` → `machine.plan` → `driveRun` → `settleRun` 标准链，`origin='interaction'` | 不新增通道；忙则排队、闲则起跑（§3.4） |
| I6 | 续跑以步为单位：同一步的多个审批调用至多唤起一个续跑事件，批准的在同一条 assistant 消息里整体回放——不把一步的并行调用拆散成多步 | 步级齐备判定（§3.4）；replay 多项一步回放（§3.5） |

### 2.3 续跑形态：回放步

续跑 run 的第 0 步不是模型步，是**回放步**：按批准记录原样执行被中断的调用（工具名 + 开卡时落盘的参数），把 `assistant{tool_calls}` + `tool` 协议对追加进工作数组，然后进入正常模型步。

| 维度 | 回放步（选定） | 投通知让模型重发（否决） |
|---|---|---|
| 确定性 | 批准，必然执行该调用 | 依赖模型重发；不发、改参都是模型的合法行为 |
| 成本 | 零额外模型往返 | 多一次全上下文往返 |
| 授权兑现 | 按交互 id 兑现，精确 | 须按身份兑现，未兑现批准另立过期规则 |
| 改动面 | loop 增一个入口缝，门增一个兑现分支 | 零 loop 改动，但批准的生命周期散落在门与会话两处 |

与 ask_questions 的区别：cr-1609 把「回答」当材料交回模型（回答到达唤起新 run）；审批的答案是**门禁判定**——对一个具体执行点的准许——所以新 run 的第一步是兑现，不是转述。

## 三、机制（函数级）

### 3.1 门等待面监听中止（I1）

`packages/ac-permission-gate/src/index.ts`：

| 改动 | 内容 |
|---|---|
| `askApproval(call)` | 等待 Promise 增第三路：`call.signal` 的 `abort` → `finish({ approved: false, aborted: true })`；`finish` 同时摘监听。进入前 signal 已中止 → 不开卡直接返回 aborted。**乙：不关卡片**（I2）；**甲（现行）：`close(id, 'aborted')`**——stop 即拒绝并关卡，对齐交互式 CLI 族 |
| 开卡 payload | 乙增 `checkpoint: { run: call.runId, step: call.step, toolCallId: call.toolCallId }`（甲不加——甲按 `correlationId = toolCallId` 对账即可） |
| 主门 abort 分支 | `decision.aborted` → `veto`「审批等待期间 run 被中断，工具未执行」（乙文案加「审批卡仍待处理，批准后自动续跑」），`tool/after-execute` 落显式结果行 |

loop 零改动：`mapLimit` 返回后，下一轮循环顶部的 `signal.aborted` 检查收束 `interrupted`。

### 3.2 按身份附着（I3）

开卡前查 `listOpen({ kind: 'approval', key })`：`payload.tool` 等于本次工具名且参数深等 → 复用该记录（等待方挂到它的 `replied` / `closed` 上），不 `open`。覆盖两种重发：同 run 内模型重复发问、中断后的新 run 重发。

### 3.3 兑现点（I4）

主门决策序最前（`def` 查找之前——工具已卸载也要关卡）增「兑现」分支，其后照常走决策序 0–5：

| 条件 | 动作 |
|---|---|
| `call.meta.approvalOf` 在场（§3.5 回放步） | 校验：记录 `answered` ∧ 批准 ∧ 未关闭 ∧ 带 `checkpoint` ∧ 身份一致（工具名 / 参数 / `owner` / `key`）→ `close(id, 'consumed')`，记 `redeemed`；任一不满足 → veto「批准已失效或已被兑现」 |
| `redeemed` 且决策序走到放行 | 注入 `access: 'full-access'`；答案 `scope='run'` → `runApproved.add(call.runId)`（作用域 = 续跑 run） |
| 无 `approvalOf`，决策序 5（ask）处同身份存在未兑现批准 | 同上兑现——续跑到来前模型自行重发了已批准调用的兜底 |
| 同身份只有 `pending` 卡 | §3.2 附着 |
| 同身份记录已 `closed` | 视为无记录，正常开新卡 |

兑现即关闭，与后续是否放行无关：工具此时自评 `deny` 则拒绝生效、批准作废——一次批准至多一次执行。在途批准（有等待方）同样走本分支：等待方收到 `replied` → 兑现；拒绝 → veto 后 `close('rejected')`。

> **实施注记（cr-1679，用户活体 2026-12-09）**：上段「在途批准同样兑现」首版漏实施——等待方路径只放行不关卡，正常通过的卡停在 `answered`；壳重启后 §3.6 的 `replayAnsweredApprovals` 把它当「停机期间答复、无人兑现」重放续跑事件，**工具二次执行**、模型被莫名唤起（账本：原会话 `run-end completed` → 空窗 → 续跑通知 → `step 0 replay-…`）。每张卡只在它之后的第一次壳重启触发一次，故呈偶发。现由 `askApproval` 出口统一关卡（`approved ∧ 非 aborted → close('consumed')`；中止不关卡、拒绝由分流器关卡）。**教训：设计档里的每句「同样」「也」都要对照实施清单——两次活体缺口（§3.6「不原地续跑」、§3.3「在途批准同样兑现」）都是这一类。**
### 3.4 批准到达的分流

门增 `durable-interaction/replied` 监听（`kind='approval'`）：

| 情形 | 动作 |
|---|---|
| 有附着等待方 | 等待方处理（§3.3），监听器跳过 |
| 无等待方 ∧ 批准 | 记录不动；做步级齐备判定（下）→ 齐备 → **一个**续跑事件：`conversation.deliver(owner, 通知正文, { origin: 'interaction', conversationId: key, delivery: 'queue', requestId: 'approval-<run>-<step>-<随机>', meta: { approval: { run, step, items: [{ id, tool, args, toolCallId, scope }, …] } } })`（`void …catch`，同 ask-questions 的 late-reply 形态）；不齐备 → 不动作 |
| 无等待方 ∧ 拒绝 | `close(id, 'rejected')`；同样做步级齐备判定（拒绝也推进齐备——其余卡都已答复时，由这次拒绝触发唤起） |

**步级齐备判定（I6，用户裁决 2026-12-07）**：同 `checkpoint.{run, step}` 的全部审批卡 `state ≠ pending`，且其中至少一张 `answered` ∧ 批准 ∧ 未关闭 → 齐备；`items` = 该步全部已批准卡（按开卡序）。一张卡的答复只做一次判定；判定在 `replied` / 关闭之后做，读的是盘面终态。

- 为什么以步为单位：模型一步发出的多个工具调用是同一次决策的产物，协议上是一条 `assistant{tool_calls[…]}`。若逐卡各唤起一个续跑，每条回放步只带一个调用就进模型步，等于把一步的并行调用拆散成多步——每次模型往返只看到一个调用的结果，且同一步里 tool_use / tool_result 的配对关系被拆坏，LLM API 不支持。Claude Code 的 deferred tool 对此的限制是「仅单工具调用生效」；AgentChat 取步级整体回放。
- 代价：用户只批不答其余卡 → 不唤起。前端提示「同一步还有 N 张待处理」；用户拒绝其余卡即可让已批准的先走；未答复的 `pending` 卡照旧阻止 idle-exit（既有语义），日后被批准时由 §3.3 的兜底分支（模型重发同身份调用）兑现。
- `delivery: 'queue'`：回放步必须在 run 起点，不能 steer 进别的 run；忙则排队、闲则起跑，由状态机既有语义承担（I5）。
- 幂等靠记录状态而非 requestId：兑现即 `closed`，同一批准不会二次唤起。requestId 带随机尾，因为同 id 重投会撞既有 run 的事实（步序号重叠）。
- 参数取自记录 `payload.args`（开卡时落盘），不是模型重发——用户批准的就是这一份。

通知正文（落 context 行、进模型回放）：`[系统通知] 用户已批准此前被中断的工具调用 <A>、<B>（interaction <id>…），已按批准执行，结果见随后的工具结果；拒绝了 <C>。请继续之前的任务。`（无拒绝项时省略该分句。）

### 3.5 回放步

| 位置 | 改动 |
|---|---|
| `packages/ac-shell-conversation/src/service.ts` `driveRun` | `meta = runMetaOf(env, …)` 之后：`meta.approval` 在场且 `resume === null` → `replay = meta.approval.items` 传入 `agentLoop.run`。续跑（`resume` 非空）不重传——已提交的回放步在前缀里，重传会二次兑现 |
| `packages/ac-agent-loop/src/contract.ts` | `LoopRunRequest.replay?: Array<{ name; args; approvalOf: string }>` |
| `packages/ac-agent-loop/src/service.ts` `execute()` | `for` 循环之前先查 `signal.aborted`（已中止 → 跳过回放，照常收束 `interrupted`）；有 `replay` 时：① `markPhase(acting)`；② **一个**回放步（`index: 0`、`text: ''`、`toolCalls` = replay 全部项各带**新 id**、`toolResults: []`）→ `emit('loop/after-step')`，账本先落调用行，与正常步同序；③ `mapLimit(replay, 5, …)` → `ctx.tools.execute({ …call, toolCallId: 新 id, meta: { …request.meta, approvalOf } })`，结果行由 `tool/after-execute` 落；④ **一条** assistant{tool_calls[N]} + N 条 tool 消息追加进工作数组（与原步同形——多项回放不拆步，I6）；模型步自 `index = 1` 起 |
| `packages/ac-agent-loop/src/service.ts` call 装配 + `packages/ac-tools/src/contract.ts` | ToolCall 增可选 `step?: number`，loop 装配 call 时透传 `step.index`——门的 checkpoint 归组键（I6） |
| 前端 | 回放步无 `step-started`——核实 `tool/started` 帧在无步载体时的处理（批 B 实施项） |

新 toolCallId 的理由：原 run 的 `assistant{tool_calls[X]}` 已在历史里，同 id 复用会让同一次模型请求出现重复 `tool_use` id（Anthropic 拒绝）。原 id 留在批准记录的 `correlationId` 与 `checkpoint.toolCallId` 上，可追溯。回放步不计 `maxSteps`、无 usage。

### 3.6 崩溃路径（boot）

| 位置 | 改动 |
|---|---|
| `recoverPendingInbox` | 续跑分支之前增判：`resumeStateFor` 非空，且该 run 的未提交调用中存在带 `checkpoint` 的审批记录 → **不原地续跑**：为这些调用补落 `step/tool-call-result`（§3.1 同款「未执行」文案——门的 abort 路径没跑过，否则读侧合成「结果未知」），`inboxClear`（消息已被原 run 消费到审批点）。卡片 `pending` → 等人；已批准 → 下方重放唤起 |
| `packages/ac-ledger/src/service.ts` | 增 `journalToolResult(uuid, run, toolCallId, name, result)`（写面薄壳，只此一处调用） |
| `replayAnsweredInteractions` | 扩到 approval：`answered` ∧ 未关闭 ∧ 带 `checkpoint` → 批准 → §3.4 同款**步级齐备判定**后 deliver（停机期间同一步的几张卡可能都已答复——齐备则一个事件、items 全带）；拒绝 → `close('rejected')` |

不原地续跑的理由（裁决 D3）：原 run 的下一步只能是「等审批」，原地续跑等于把 run 重新吊在门上，占着串行化门挡住用户后续消息。卡片留作会话事实、由批准唤起，与 stop 路径同形——全程只有一种续跑形状。原 run 保持孤儿态（无 run-end，读侧合成 `interrupted`；cr-974「未闭合 run 不回写」不变）。

### 3.7 `restart_shell` 在等审批处

`requestRestart(conversationId)`：该会话在途 run 停在审批等待 → 按中断处理（`abort`，卡片留存），收束点照常兑现 `restart-ready`；否则维持自然收束。判定：conversation 订阅 `durable-interaction/opened`（`approval` ∧ `owner` = 本壳）登记 `interactionId → payload.checkpoint.run`，该 run 收束点与 `interrupt()` 清除。

## 四、时序

### 4.1 stop 后批准续跑

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant G as 权限门
    participant L as loop / driveRun
    participant S as 交互存储
    participant C as 会话机
    U->>L: stop（conversation/interrupt）
    L->>G: signal.abort
    G->>S: 卡片保持 pending
    G-->>L: 未执行结果（after-execute 落账）
    L->>L: 步边界判 interrupted，settleRun
    U->>S: 批准（interaction/reply）
    S-->>G: replied（无等待方）
    G->>C: deliver 事件（origin=interaction，delivery=queue）
    C->>L: plan=run，driveRun（meta.approval）
    L->>G: 回放步 execute(approvalOf)
    G->>S: close(consumed)
    G->>G: access=full-access，next()
    L->>L: 模型步继续
```

### 4.2 其余场景

| 场景 | 序列 |
|---|---|
| 在途批准 | 不变：等待方收到 `replied` → 兑现 → `close('consumed')` |
| 同一步多调用各自等审批（stop 后） | 每张卡独立答复；同 `checkpoint.{run, step}` 全部离开 pending 且有批准 → 恰一个续跑事件，批准的调用在一条 assistant 消息里整体回放（I6）；全部拒绝 → 无 run |
| 拒绝（有无等待方皆然） | 无 run 被唤起；卡片 `closed` |
| 壳崩溃，卡片 pending | boot：补「未执行」结果行、清在途标记、不续跑 → 会话「等人中」→ 批准 → §3.4 唤起 |
| 壳崩溃，停机期间已批准 | boot：`replayAnsweredInteractions` → 唤起 → 回放步兑现 |
| 壳被 idle 收割后批准 | 宿主 `interaction/reply` 无活壳 → cr-1176 拉起壳 → 回投 → 新壳 `replied` → 唤起 |
| 续跑事件排队期间被拔出 | `removeQueued` 识别信封 `payload.meta.approval` → `close(id, 'discarded')`（否则下次 boot 重放会再唤起） |
| stop 后用户先发新消息，模型重发该调用 | 门按身份找到 `pending` 卡 → 附着，不开新卡；批准由该 run 兑现；排队中的续跑事件出队时记录已关闭 → 不起 run |

## 五、「续跑不影响会话状态」逐项核查

| 面 | 核查结论 |
|---|---|
| 串行化门 | 续跑事件过 `machine.plan`：忙排队、闲起跑，与用户消息同待遇，不抢门 |
| 队列 | 排队中的续跑事件可被用户拔出——须同步关卡（§4.2），否则 boot 重放再唤起 |
| 回信 | 事件信封 `replyTargetOf` 恒 null——续跑不产生回信；终稿经 `settleRun` 正常落账（`origin='interaction'` → 带 `delivered: 'final'`，IM 转发口径同 ask 唤醒轮） |
| 收束帧 | `run/settled` 由 run-end 行投影——续跑 run 正常收束；原 run 的 `interrupted` 帧在 stop 时已发 |
| 看护 | `pending` 非空不判停滞（既有规则）；续跑 run 有相位 |
| IM 通道 | 审批卡的答复不论来自何处都汇到 `durableInteraction.reply` → `replied`：IM 侧 `tryAnswerInteraction` 回「同意」后走同一条唤起链 |
| run_code 预算冻结 | 冻结按 `correlationId` 前缀对账——续跑 run 新 execId，原 run 的冻结随其收束结清 |
| run-state 快照 | stop 后：`run` 缺席、`pending` 含该卡，即「等人中」；续跑起跑后恢复 run 桶 |
| 前端 | 卡片留在 dock（`replied` / `closed` 才出列）；stop 后 run 收束，`turnInProgress` 随之回落（`feed-core.ts` 收束路径）——重新推理 / 编辑 / 删除恢复可用，与 pending 卡共存：批准是对那一次具体调用的准许，不依赖其后的会话编辑 |
| usage 计量 | 原 run 计量在 stop 时入账；续跑 run 独立计量，不双计 |
| 归档触发 | 续跑 run 收束点经 `conversation/turn-settled`（每轮，cr-1858）→ 触发检测照常 |
| idle-exit | pending 交互是在途交互（`apps/shell/boot.ts` idle 探针四面之一），不收割；壳若仍退出，批准经 cr-1176 拉起壳后回投 |

## 六、裁决记录

裁决的外部参照见 [approval-wait-behavior-survey.md](../archive/session/approval-wait-behavior-survey.md)（已归档）（现代 harness 在审批等待上的行为对照：族 A 交互式 CLI 一律「stop 即取消、待批不持久」，族 B / C 持久暂停点与云端 agent 一律「暂停点存活、回答到达后继续」）。

| # | 裁决 | 依据 | 状态 |
|---|---|---|---|
| D1 | 续跑形态 = 回放步，否决「投通知让模型重发」 | §2.3 | ☑ 用户复核通过 2026-12-07 |
| D2 | 用户 stop 不关卡片：stop = 在审批点暂停，丢弃走拒绝 | cr-1609 #1（等人是会话事实）；「可恢复续跑」的题义。否决项「stop 即关卡」把 stop 当成否决。**甲阶段先按「stop 即关卡」实施**（对齐族 A 先止血），乙 A′ 翻回 | ☑ 用户复核通过 2026-12-07；乙 A′ 已翻回不关卡 |
| D3 | 崩溃路径不原地续跑带审批检查点的 run，改由批准唤起新 run | §3.6 | ☑ 用户复核通过 2026-12-07 |
| D4 | `restart_shell` 在审批等待处改为中断语义 | 自然收束在审批停点不存在；可恢复续跑使中断无损 | ☑ 用户复核通过 2026-12-07 |
| D7 | **步级续跑**：同一步多个审批调用至多一个续跑事件，整体回放 | 用户裁决 2026-12-07：多个续跑事件 = 把一步的并行调用拆散成多步，LLM API 调用不支持；§3.4 | ☑ 已裁决 |
| D8 | **实施顺序：先甲后乙** | 用户裁决 2026-12-07——甲先止血（stop 生效、崩溃无悬置卡），乙在其上做持久暂停点；§七 | ☑ 已裁决 |
| D5 | 续跑事件 `delivery: 'queue'`，不 steer | 回放步必须位于 run 起点 | 本文 |
| D6 | 遗留 `answered` 记录永不兑现 | 防历史批准被当授权重放 | 本文 |

## 七、分批与验证

实施顺序（D8）：**先甲后乙**。甲 = 对齐交互式 CLI 族的止血，独立成立；乙 = 在甲之上做持久暂停点（A′–D）。

| 批 | 改动面 | 验证目标 |
|---|---|---|
| **甲 对齐 CLI**（已实施 2026-12-07） | ① 门等待面与 `call.signal` 竞速：abort → 等待面立即返回 `aborted` + `close(id, 'aborted')`，主门 veto「审批等待期间 run 被中断，工具未执行」（after-execute 落结果行）；loop 零改动。② boot 恢复面：`recoverPendingInbox` 开头关闭全部遗留审批卡（`pending` → `aborted`，`answered` → `discarded`——等待方随进程蒸发，批准未兑现）。③ 崩溃恢复：被关闭卡的调用经 `ledger.journalToolResult`（新增写面薄壳：只对「本 run 有调用行 ∧ 无结果行」的调用写）补落「未执行」结果行；cr-667 原地续跑不变，续跑前缀不再合成「结果未知」。改动面：门行 + 会话服务恢复面一处 + 账本写面薄壳；前端零改动（closed 事件既有出列链） | ① 等审批处 stop：run 立即以 `interrupted` 收束，门释放；② 工具卡「未执行」而非「结果未知」；③ 卡片 `closed(aborted)` 出列；④ 壳死于等待期后 boot：卡关闭、续跑前缀准确、模型重问重新开卡 |
| A′ 等待面（已实施） | §3.1 乙形（abort 不关卡 + checkpoint payload）、§3.2 | 甲① 的 close 去掉：stop 后卡片仍 `pending`；同身份重发附着不开新卡。**实施注记**：等待与附着共用 `waitForDecision(record, call)`；清理挂 `ctx.fiber.effect`（壳 dispose 时无人 abort 的等待方——轮询回调访问失活 ctx 抛未捕获异常、Promise 永久悬挂，实测 82 处 unhandled）；超时兜底的 deadline 改从记录 payload 读（附着形态沿用原卡时刻） |
| B 续跑（已实施） | §3.3、§3.4（步级齐备）、§3.5（含 ToolCall.step 透传）、队列拔出关卡、续跑事件独占 run（mergeGroupOf 增 approval 键——回放步必须是第 0 步，合并即失位） | ① 同一步全齐备 → 恰一个续跑事件，新 run 起步即一条 assistant{tool_calls[N]} 整体回放（参数逐字节等于开卡参数）→ 模型接着干；② 不齐备不唤起；③ 记录 `closed(consumed)`；④ 全部拒绝 → 无 run；⑤ 在途批准行为不变；⑥ 重发同身份调用不产生第二张卡。**实施注记**：回放步的调用行须先于结果行落——`loop/after-step` 信封**必带 runId**（账本订阅取 `envelope.runId`，缺则 `run === ''` 直接 return——首次实测续跑 run 只有结果行）；`awaiting` 集登记有等待方的交互 id，replied 分流器据此跳过；**前端零改动**（核实 feed-core：`tool/result` 是 durable 投影、载体缺席惰性建卡——回放步瞬时完成，无需「运行中」占位） |
| C 跨代（已实施） | §3.6 | ① 壳死于等待期：pending 卡留、原 run 不续跑、工具卡「未执行」；② 停机期间答复 → boot 后步级判定、续跑恰好一次；③ 升级前的 `answered` 记录不被兑现。**实施注记（活体补齐 2026-12-07）**：首版漏了「不原地续跑」这一半——只做了卡留存 + 补行，`recoverPendingInbox` 仍按 cr-667 把死在审批点的 run 原地续跑：模型被唤醒却看不到卡（卡还在等人），重新分析一轮（活体实测 13 步噪音）；用户批准后续跑事件 `delivery: 'queue'` 撞 busy 再排队，等原 run 收束才起。**根治**：`closeOrphanApprovals` 清单携 `checkpoint` / `run`，本信封的 run 有「带 checkpoint 的卡指向它」→ 判死在审批点：补「未执行」行（文案「批准后自动续跑」）、`inboxClear`（消息已被原 run 消费到审批点）、**不传 resume 也不重投**（`recovered += 1` 但模型零唤醒），卡片留作等人；无 checkpoint 卡的 run 照旧 cr-667（回归锁）。**第三次活体（`01a25102`）通过**——账本干净：原 run 末步「未执行」、无分析轮、通知紧贴回放步、无 env-pulse 注入、模型直接做任务。**cr-1644**：run_code 子调用此前漏传 `step`（`checkpoint.step` 恒 -1）——跨步的子调用卡会被归为同一组；已补透传。**第二次活体补齐**：子调用 id `<host>#<n>` 的宿主 `run_code` 调用同样补「未执行」行（worker 挂在 await 上、程序无副作用——窄闸天然生效）；`ac-env-pulse` 对 `origin=interaction` 的 run 不注系统状态、水位照推进（否则模型从「重启」推断「副作用未落盘」多一轮核查）。以下为首版注记：`closeOrphanApprovals` 的**关闭面与补行清单解耦**——带 checkpoint 的卡不关（留作检查点）但**进补行清单**（调用未执行是事实；首次实测 C 用例原 run 前缀仍合成「结果未知」即此缺口）；`replayAnsweredInteractions` 末尾并 `replayAnsweredApprovals`（门行 replied 监听器壳死期间不在场，此面由会话服务承担）；幂等靠 consumed 状态 + 队列在场跳过 |
| D 重启（已实施） | §3.7 | 等审批处 `restart_shell` 兑现换代；卡片跨代留存，答复后新壳续跑。**实施注记**：`approvalWaiting`（会话键集）由 `durable-interaction/opened`（approval ∧ 本壳 owner）登记、`replied`/`closed` 摘除；`requestRestart` 对命中的在途 run `abort`——其余在途 run 维持自然收束 |

乙验证记录（2026-12-07，A′–D；C 批活体补齐后 `service.test.ts` cr-1643 用例 6 条）：**死在审批点 → 模型零唤醒**（`chatMessages` 长 0、无 resume 标注、无 run-end、inbox 清空、幂等）；**无 checkpoint 卡不改变 cr-667**（模型唤醒一次、前缀「未执行」）。十包 88 文件 877 测试全绿（含 apps/shell 集成）。以下为首版记录：`gate.test.ts` +3（身份附着；兑现分支合法→consumed+full-access+二次重放 veto；非法四态〔无 checkpoint / 改参 / 拒绝 / 缺席〕）；`service.test.ts` +4——单调用 stop→批准→回放续跑；**D7 步级续跑**（同一步两调用：只批一张不唤起、两张都批 → 恰一个续跑 run、step 0 两条调用行 + 两条结果行、参数逐字节等于开卡参数、模型步自 step 1）；**C 停机期间答复**（壳死于等待期、他端批两张 → boot 后一个事件、两调用各兑现一次、原 run 前缀「未执行」、幂等）；**D restart**（等审批处 `requestRestart` → run interrupted、卡 pending 留存、restart-ready 兑现）。九包 789 测试全绿、零 unhandled；`pnpm test` 全量 565 文件 / 4683 测试全过（含集成——动契约）；typecheck / check:deps / 定向 eslint 通过。详情见 `cr/logs/cr-1643.md`。

甲验证记录（2026-12-07）：`gate.test.ts` +4（中止竞速四态）、`ledger.test.ts` +4（`journalToolResult` 四态）、`service.test.ts` +2（真门行端到端：等审批处 `interrupt()` → run-end(interrupted) + 门释放 + 卡 closed(aborted) + 账本落未执行行 + 后续消息立即起 run——修复前 8s 不收束；孤儿卡关闭 + 补行 + 续跑前缀「未执行」）。六包 522 测试全绿；typecheck / check:deps / 定向 eslint 通过；全量 `test:unit` 4559/4562（3 处超时抖动单独复跑全绿）。详情见 `cr/logs/cr-1643.md`。

测试标准（过程门，各批均跑）：`pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 `npx eslint`；动了契约（`LoopRunRequest.replay`）→ `pnpm test` 全量；动了会话链路 → `pnpm test:integration`。

| 包 | 用例 |
|---|---|
| 甲（已落） | `gate.test.ts`「cr-1643 甲：等待面中止竞速」（abort 后限时返回 aborted + 卡 `closed(aborted)` + `after-execute` 恰一次且工具体未执行 / 进入前已中止不开卡 / 批准先到则 abort 不关卡 / 无 signal 调用照常等待）；`ac-ledger/tests` `journalToolResult` 四态（无 run / 无调用行 / 已有结果行 → 不写；正常写入）；`service.test.ts`「cr-1643 甲：孤儿审批卡关闭 + 未执行结果行补落」 |
| 乙 A′–D | `gate.test.ts` 中止竞速改为记录仍 pending；身份附着（两次同身份 ask 只一张卡）；兑现分支四态（合法 / 已关闭 / 身份不符 / 无 checkpoint）；replied 分流（有无等待方 × 批准拒绝）+ 步级齐备（不齐备不唤起 / 拒绝推进齐备 / items 全带）；checkpoint payload 落盘 |
| `packages/ac-agent-loop/tests` | 回放步：先落调用行后落结果行；消息序 = assistant{tool_calls} + tool；模型步序号自 1 起；`maxSteps` 不计；signal 已中止时不执行 |
| `packages/ac-shell-conversation/tests/service.test.ts` | stop 处审批 → `run-end(interrupted)` + 卡 pending；批准 → 事件 `plan=run` 且 `replay` 传入；忙时 `plan=queue`；续跑（`resume` 非空）不重传 replay；`recoverPendingInbox` 检查点分支；`replayAnsweredInteractions` approval 臂；`requestRestart` 审批停点中断；队列拔出关卡 |
| `packages/ac-ledger/tests` | `journalToolResult`；§1.3 第三行（中断 run 末步正文回放不双投） |
| `apps/shell` 集成 | mock provider：真壳内 stop 处审批 → `interaction/reply` → 回放步 → 收束；跨代：预置事件流 + pending 记录 → boot → 批准 → 续跑恰好一次 |
| 活体 | `__creator__`（四层缺省 ask）：等审批处 stop / `restart_shell` / 硬杀壳三形态各一次 |

## 八、风险与回滚

| # | 风险 | 缓解 |
|---|---|---|
| R1 | 历史批准被当授权重放 | 兑现分支硬性要求 `payload.checkpoint`；遗留记录恒不兑现（批 C 用例锁定） |
| R2 | 未兑现批准滞留（续跑事件被拔、续跑 run 起跑前被 veto 或被 stop）→ 下次 boot 再唤起 | 拔出即 `discarded`；唤起幂等（兑现即关闭），不会重复执行；veto 属配置问题，由其自身收敛 |
| R3 | 批准与兑现之间状态漂移（工具卸载 / 自评转 deny / 参数语义过期） | 兑现即关闭且后续决策序照跑：卸载 → `unknown tool` 结果，deny → 拒绝；执行的是用户看过的那一份参数 |
| R4 | 回放步对订阅方是非常规形态（无 `step-started`、无 usage） | 订阅面盘点：ledger 按步落账无例外；usage 无 usage 即跳过；auto-title（`ac-shell-rows/src/auto-title.ts`）无素材即空过——实施时核实；前端核实 `tool/started` 无载体处理 |
| R5 | 同一步多个调用各自等审批，逐张答复 | **步级续跑**（I6 / D7）：续跑事件以 `checkpoint.{run, step}` 为单位——全部离开 pending 且有批准 → 恰一个事件、一条 assistant 消息整体回放；不齐备不唤起。否决项「逐卡各唤起一个续跑」把一步的并行调用拆散成多步，LLM API 不支持 |
| R6 | 崩溃路径不续跑改变了 cr-667 的自动续跑预期 | 仅限带审批检查点的 run，其余 in-flight run 行为不变（用例锁定）；原 run 留孤儿态与既有崩溃语义一致 |

回滚：改动面 = 门行 + 会话服务分支 + loop 入口缝 + 一个账本写面薄壳；无写侧行格式变更（`payload.checkpoint` 是 payload 内新增键，旧读方忽略）。单 CR revert 后，遗留 `pending` 卡回到今天的行为（无人消费）；`answered` 且带 checkpoint 的记录永不兑现。

## 九、明确不做

- 不退役在途等待（裁决 #4 维持）。
- 不做授权持久化或跨会话复用：一次批准一次执行。
- 不改 ask_questions 路径（cr-1610 语义不动）。
- 不写回孤儿 run 的 run-end（cr-974「未闭合 run 不回写」不变）。
- 卡片按 run 在途与否动态换文案（「run 已停止，批准后继续」）——留 v2 读 `runs/snapshot` 的 `pending` / `run`。

> 变更登记：cr-1643 2026-12-07 成文；2026-12-07 用户裁决 D7 步级续跑 + D8 先甲后乙；甲实施（§七）；乙 A′–D 实施（§七 实施注记）。
