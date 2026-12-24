# 信封分形实施计划（话语信封与事件信封类型分离）

> 性质：实施计划——把「谁对谁说话」与「因果机器点火」两类投递在信封**类型层**分开，根除 `sender` 伪造族缺陷。
> 状态：现行 · cr-1520 2026-12-02（方向已由用户拍板：新顶层类型 / receipt 直接删；同日按系统核实修订——事实校正与改造面重组见 §八）**· 批 A～E 已实施 2026-12-02（cr-1521 / cr-1524 / cr-1525 / cr-1526——实施中发现的计划缺口与处置见 §九）** · cr-1889 2026-12-19 注记：`origin` 词面拆话语词 `direct`（`SPEECH_ORIGINS`）与事件词 `EventOrigin`——`DeliverOptions.origin` 收窄为事件词 + 运行时闸，话语信封 `payload.meta.origin` 发信点显式；见 §十；cr-2001 2026-12-24 注记：§九 G5 后继——`validateReceiptPayload` 随 RSI 换装线退役删除
> 读者：新开会话实施本计划的人；改 `ac-envelope-core` / `ac-post-office` / `ac-shell-conversation` / 任何宿主侧机制发信点的人。

## 一、背景与根因

### 1.1 事故谱

| 日期 | CR | 伪造形态 | 贴的胶布 |
|---|---|---|---|
| 2026-11-21 | cr-1177 | plugin/grant receipt `sender:'host'` 撞 R-1 登记面（`[agent, host]` vs `[agent, user]` → conflict → 回执滞留 outbox） | 给 host sender 开登记豁免 |
| 2026-11-22 | cr-1244 | timer 唤醒信 `sender:'user'` 撞键形权威制（`news~news` 名册不含 user → 永久退避） | sender 凑成 target |
| 2026-12-01 | cr-1441 | inbound 行 `sender:'host'` 发 message，终稿回信 `to=host` 永不出箱 | `broadcast:true` 抑制回信 |
| 2026-12-02 | cr-1517 | 同上，分派信封再贴一块 | 同上 |
| 2026-12-02 | cr-1518 | 把 `sender:'host'` 改成 `sender:'event'`——**把拓扑词塞进身份位，仍是伪造**；并给 `isMechanismEndpointId` 加 event 豁免 | 豁免面再扩一格 |

另有长期潜伏的两份复制函数 `goalRoundSender`（`packages/ac-goal/src/index.ts:183`）与 `restartNoteSender`（`apps/shell/boot.ts:1411`）：为让机制信「看起来像对端说的」而凑 sender——同一个凑法复制了两份。

### 1.2 根因：邮件模型装不下事件

`Envelope.sender/to` 是 SMTP 假设——每封信都是某端点对某端点说的。平台实际投递有三类，只有第一类符合假设：

| 类 | 例 | 谁在「说」 | 现状凑法 |
|---|---|---|---|
| A 会话发言 | 用户发言、Agent 委托、终稿回信、**user 作答迟到回投（late-reply）** | 真实端点 | 自然，无问题 |
| B 机制唤醒 | timer / job 完成 / goal 轮 / 归档 / inbound 分派 / 插件续跑信 / 「已重启」注入 / dream 整理轮 / 迟到通知 | **没有人**——因果机器点的火 | `host` / `'user'` / `'event'` / 凑对端 / 凑 target |
| C 控制汇报 | restart 重拉 / plugin·grant 回执 / usage 上报 | 宿主（基础设施） | receipt `sender:'host'`；其余已迁服务帧（cr-1175） |

B 类要回答「这封信是谁说的」，但答案是「没人」——它是**事件**不是**话语**。邮件模型没有事件的槽，于是每次都往 `sender` 塞词。C 类按 D1（`docs/design/platform/host-service-channel.md`）本就该走服务帧，receipt 是迁移漏掉的尾巴。

### 1.3 契约已有、机器面没有

- `packages/ac-envelope-core/src/envelope.ts:14,21`：`EndpointId = string`「开放词汇不做结构断言」、`sender: EndpointId` 必填——**任何字符串都能当 sender**，全靠人眼守。
- `packages/ac-agent-loop/src/contract.ts:105-106`：M19「机制触发 = 目标自身，自会话语义」——方向正确，但只约束 run 请求层，不约束信封层。
- `LoopRunRequest.source: 'user'|'agent'|'event'` + `origin: RunOrigin`——拓扑词与成因词**已分离**，但 `ac-shell-conversation/src/service.ts:366/996/893` 用 `sender === 'user' ? 'user' : 'agent'` 推导，**所有机制信被判成 `'agent'`（委托）**——`MAX_AUTO_WAKES`（`ac-conversation/service.ts:677`）、loop 入口 origin 盖章（`ac-agent-loop/service.ts:379`）等消费方依赖此字段，一直被误分类。
- `validateEnvelope`（`envelope.ts:92`）**在生产代码零调用**（全仓仅 `tests/envelope.test.ts` 引用）——`PostOffice.dispatch` / `listen` 都不调它。结构校验目前只是单测层面的契约，运行时无防护。
- 信封层三个机制标记各管一面：`mechanism`（落 context 行）/ `mechTask`（run 成因 + 壳 boot 的 archive-all 分发键）/ `notice`（不触发回信）——同一件事的几个侧面。

## 二、终态规格

### 2.1 两个类型

```ts
/** 话语：某端点对某端点说的。sender 受硬闸。 */
interface Envelope {
  uuid: string;          // 会话键
  requestId: string;
  sender: EndpointId;    // ∈ { 'user' | '@<group>' | <agentId> } —— 硬闸，见 2.3
  to: EndpointId;        // 会话端点
  kind: 'message' | 'grant' | 'revoke';   // receipt 删除（批 E）
  budget: number;
  payload: unknown;
  replyTo?: EndpointId;  // 同受硬闸
  // …（hop / model / access / sentAt 不变）
}

/** 事件：因果机器在某会话里点火。没有 sender——它不是谁说的。 */
interface EventEnvelope {
  uuid: string;          // 落在哪个会话
  requestId: string;
  to: EndpointId;        // 会话端点（Agent）
  origin: EventOrigin;   // 哪台机器点的火：timer / job / goal / archive / inbound / plugin / mechanism / dream …
                        //（cr-1889：RunOrigin 去话语词 direct——话语成因走 payload.meta.origin，不在事件位）
  text: string;          // 注入正文
  payload?: Record<string, unknown>;  // 透明通道（meta / attachments / lane / placement 等）
  sentAt?: number;
}

// 判别（协议位）：事件信封以 `origin` 在场且 `sender` 缺席为形；isEventEnvelope 单源。
```

设计约束：

- `EventEnvelope` **没有 `budget`**——事件不参与自激预算（它由各自因果机器的节律控制：timer 排程、job 收束、goal 轮次）。消费面对它**显式分流**，不得让 `undefined` 流进数值路径（§2.4 表列明每个消费点）。
- `EventEnvelope` **没有 `replyTo`**——没有发送方，自然没有回信目标。`replyTargetOf` 对它恒 null（类型层成立，运行时也判）。
- `origin` 直接透传到 `LoopRunRequest.origin`，不再经 `source` 推导；`LoopRunRequest.source` 对事件信封恒 `'event'`；`LoopRunRequest.sender` 对事件信封**缺席**（contract 已 optional）。

### 2.2 落账形态

| 信封类型 | 账本行 | 说话人 | deliverRow 名册 |
|---|---|---|---|
| Envelope | `role:'agent', agent_id: sender`（现行为） | sender | `[agentId, sender]` 现行 |
| EventEnvelope | `role:'context', source:'event', agent_id: <to>`（现 `inboundRowOf` 机制分支） | 无——context 行无说话人 | `[agentId, to]`——**保持双元基数**（见下） |

**名册不缩成单方**：`ledgerKindOf`（`ac-ledger-core/records.ts:195`）按名册去重基数推导头 kind（1 → `self`，否则 `private`），且 `writerAt`（`ac-ledger/src/service.ts:351`）的 `participants/kind` **首建生效**。事件信（inbound 判定等 uuid 键形会话）常先于任何话语信到达——单方名册会把头钉成 `self`，之后用户首信也不改。`[agentId, to]` 对自会话（`to === agentId`）基数仍为 1 → `self`，与现行一致；对 uuid 键形基数 2 → `private`，与现行一致。

KV 前缀稳定由**落账形态**保证（context 行不进 user/assistant 轮，`historyMessagesFor` / `replayView` 投影不依赖 sender——`ac-ledger/fold.ts:413,432` 按 `source === 'event'` 分流）。`goalRoundSender` / `restartNoteSender` 凑对端的理由随类型分离消失——两份复制删除。

**`conversation-block.ts` 的 `source === 'event'` 分支是 bug，随批 A 一并修**（用户裁决）：该段本意是「描述会话对象」，与会话对象是谁只能从**会话键**推导（`parseKey(conversationId)` pair 形取 ≠agent 一侧；自会话对角线 a~a 标注「自会话」；uuid / group 形走 `[当前会话]`），不该读 `request.sender` / `request.source`。现行读 sender 的写法让「谁触发」污染了「和谁说话」——正是本案要分离的两维。注：`ac-conversation` 整包不在壳/宿主装配链（`shell.yml` 的 conversation 行指向 `ac-shell-conversation`；`ac-conversation` 仅被 `ac-messaging-tools` type-only 引用），该段是旧主线轨遗留——修正归遗留代码清理，不构成批 B 硬门。

### 2.3 sender 硬闸

`validateEnvelope`（`ac-envelope-core`）增 sender / replyTo 词法校验：

```
合法 sender/replyTo := 'user' | startsWith('@') | isAgentIdentity(id)   // 无 ~，非空
非法 := 'host' | 'event' | 含 '~' | 空 | 其余保留字
```

**闸必须真正接入投递入口**（批 A 内完成，不拆）：

- `PostOffice.dispatch` 入口调 `validateEnvelope`（话语信封）/ 事件形检（事件信封）——issues 非空 throw（fail-loud，与 `routeEnvelope` 的 uuid 冲突同语义）。
- `PostOffice.listen` 入口形检（`post-office.ts:245-249`）扩为「话语形（requestId + sender 均为 string）**或**事件形（requestId + origin 为 string 且 sender 缺席）」；两者皆非 → 仍 `return undefined`，但**补 W 日志**（现行静默丢帧无痕）。
- 不能只在 `makeEnvelope` 构造器——`plugin-registry-row.ts:563` 的续跑信是**裸对象**不经构造器。

过渡期（批 A～D 期间）receipt 仍是 `sender:'host'` + `kind:'receipt'`：闸对 `kind:'receipt'` 放行 host（显式过渡态，带 cr-1520 注释指向批 E）。批 E 删 receipt 后此放行一并删除。

### 2.4 消费面分流（`ac-shell-conversation.receiveEnvelope`）

| 面 | Envelope | EventEnvelope |
|---|---|---|
| 登记 `registry.register` | 现行 | 事件信封**不走 sender 面**：pair 键形按键反演名册；uuid 键形**保持 defer 不建名册**（首见话语信再建——与现行 `isMechanismEndpointId` defer 同语义，改为按信封类型判而非按 sender 词判） |
| `budgetAfterReceive` | 现行 | **不调用**——事件无 budget |
| `machine.plan` | 现行 | `budget` 位传 `1`（占位：事件排队/steer 需要一个 >0 的许可值；真正节律归因果机器）；`source:'event'`，busy 时按 `lane/placement` 现行语义排队或 steer |
| `LoopRunRequest` | `sender` 原样，`source` 按 sender 推导 | **无 sender**，`source:'event'`，`origin` 直通 |
| `replyTargetOf` | 现行 + 机制端点判据 | 恒 null |
| `inboundRowOf` | 现行 | context 行（现行机制分支） |
| `ledger.deliverRow` 名册 | `[agentId, sender]` | `[agentId, to]`（§2.2） |
| `entersInbox` → `inboxStore` | `kind=='message' && budget>0` | **恒 true**（事件排队也须 durable——崩溃恢复面不因无 budget 而丢信） |
| `postReply` | 现行 | 不调用（replyTo null 已短路；加 typecheck 断言 `orig.budget` 只在话语路径读） |

### 2.5 receipt 处置（用户拍板：直接删）

receipt 信封的实际效果是**会话账本里一条来自 `host` 的空发言**（`textOf` 取 `payload.text`，receipt payload 无此字段 → content 为空；落 `role:'agent'` 不走 context 分支，IM 档不剔）。它既不给用户看（空）也不给模型看（模型看的是续跑信）。

- 删 `makeReceiptEnvelope` / `makePluginReceiptEnvelope` / `makeGrantReceiptEnvelope` 与 `kind:'receipt'`。
- `plugin.request` / `grant.apply` 服务帧 handler 的 response 从 `{ applied:true }` 改为 `{ applied:true, receipt }`——结构化回执回到工具卡，**信息量比现在多**（工具卡从「已受理」升级为名称/版本/warnings）。
- 发信点只保留续跑信，改 `EventEnvelope`（`origin:'plugin'`，入 `RunOrigin` 词表）。

## 三、与代码的映射点

| 面 | 文件 | 改动 |
|---|---|---|
| 类型 + 判别 + 闸 | `packages/ac-envelope-core/src/envelope.ts` | `EventEnvelope` / `isEventEnvelope` / `makeEventEnvelope`；`validateEnvelope` 增 sender 词法闸 + 事件形检 |
| 邮局入口 | `packages/ac-post-office/src/post-office.ts` | `dispatch` 接 `validateEnvelope`（issues → throw）；`listen` 形检扩事件形 + 丢帧 W 日志 |
| 邮局路由 | `packages/ac-post-office/src/router.ts` `routeEnvelope` | 事件信封跳 `registry.register` 的 sender 面（pair 键形反演 / uuid 键形 defer） |
| 消费面 | `packages/ac-shell-conversation/src/service.ts` | `receiveEnvelope` 分流；`deliver` 方言叶（L640-744）两条合成路径按 `options.origin` 构造事件信封；`replyTargetOf` 事件恒 null；名册 `[agentId, to]` |
| 决策 | `packages/ac-shell-conversation/src/state.ts` `plan` | `kind` 联合增 `'event'`；事件路径不经 budget 位判 ledger-only |
| 契约 | `packages/ac-agent-loop/src/contract.ts` | `LoopRunRequest.sender` 对事件缺席合法（已 optional）；`RunOrigin` 增 `plugin` / `dream` |
| 遗留段修正 | `packages/ac-conversation/src/conversation-block.ts` | 会话对象从会话键推导（§2.2），去 `request.sender` / `request.source` 读取 |
| 发信点 | 见批 C 表 | 走 deliver 的点改传 `origin`；直接构造的点迁 `makeEventEnvelope` |

## 四、分批切分

顺序 A → B → C（先 deliver 合成面，再逐点）→ D → E。中间态（新旧信封并存）靠批 B 的容忍面撑：**话语信封带 `payload.mechanism:true` 视作事件**（存量信封兼容一版）——**但 `notice:true` 的信封除外**（见 C8：作答回投带 mechanism 标记却是话语语义，容忍面须以 `notice` 优先）。

### 批 A · 契约与闸（类型 + 投递入口接入）

| 项 | 内容 |
|---|---|
| A1 | `envelope.ts`：`EventEnvelope` / `isEventEnvelope` / `makeEventEnvelope`；头注释改写：sender 永远是端点，机制信走事件类型 |
| A2 | `validateEnvelope`：sender / replyTo 词法闸（§2.3），receipt 过渡放行带注释；增 `validateEventEnvelope`（requestId / to / origin 非空，sender 必须缺席） |
| A3 | **闸接入 `PostOffice.dispatch`**：按 `isEventEnvelope` 分派两种校验，issues 非空 throw。这是行为变更（所有投递路径多一道门）——须跑邮局单测 + apps/host、apps/shell 装配链 e2e（契约改动阶梯） |
| A4 | `PostOffice.listen` 形检扩事件形；两者皆非补 W 日志 |
| A5 | `RunOrigin` 增 `'plugin'` / `'dream'`（dream 是 `ac-memory/dream.ts:142` 已在用的类型外泄词） |
| A6 | `conversation-block.ts`：会话对象从会话键推导（§2.2 用户裁决） |
| A7 | `docs/design/session/session-design.md` §4.1：补「话语 vs 事件」段，规约 3 改写为「机制任务走 EventEnvelope」 |
| A8 | `docs/design/platform/host-service-channel.md`：D1 表补一行「receipt 删除归 cr-1520 批 E」 |
| 测试标准 | typecheck / `ac-envelope-core` 单测（闸四形态：合法通过 / host 发 message 拒 / event 发 message 拒 / receipt 过渡放行 / 事件形校验）/ `ac-post-office` 单测（dispatch 拒非法 sender；listen 事件形放行、非形 W 日志）/ eslint；**A3 触发契约阶梯：`pnpm test` 全量** |
| 验证目标 | ① 任何 `sender:'host'` 或 `sender:'event'` 的 message 信封在 **`PostOffice.dispatch` 运行时**被拒（非仅单测）；② 现有全部发信点 typecheck 仍绿（闸未阻断存量——存量 receipt 走过渡放行，存量 `sender:'event'` 的 inbound 五点在批 C1 迁前**仍会被闸拒**——因此 A3 合入须与 C1 同批或 C1 先行，见 §八顺序调整）；③ 壳 run 的 system 不再含 sender 推导的对话对象行 |

### 批 B · 消费面与 deliver 合成面

| 项 | 内容 |
|---|---|
| B1 | `receiveEnvelope` 入口按 `isEventEnvelope ‖ (payload.mechanism===true && payload.notice!==true)`（容忍）分流 |
| B2 | 事件路径：`source:'event'`、`origin` 直通、`replyTargetOf` null、context 行落账、名册 `[agentId, to]`、`entersInbox` 恒 true、不经 `budgetAfterReceive` |
| B3 | `registry.register` 对事件信封不传 sender：pair 键形反演名册；uuid 键形 defer（§2.4） |
| B4 | `PostOffice.dispatch` 对事件信封不触发 ensureHook 例外（事件目标恒是可达 Agent，不可达照常落箱——与话语同语义） |
| B5 | **`deliver` 方言叶**（`service.ts:640-744`）：`DeliverOptions` 增 `origin?: RunOrigin`；`origin` 在场 → 两条合成路径（跨壳 L667 / 壳内 L725）构造 `EventEnvelope`（text = content，payload = meta/attachments/lane/placement），**不打 `mechanism` 标记**（事件类型自带语义）；`source:'event'` 无 `origin` 时保持现行话语 + mechanism 标记（存量发信点过渡）。续修：cr-1634（2026-12-07）`deliverOutcomeOf` 对 `receiveEnvelope` 返 `'queued'` 如实映射 `kind:'queued'`（此前落 run 分支——空 result + 账本末行当终稿，send_agent wait=false 把已排队当已回复）；cr-1633 同日事件信封无 model 位 → run 装配补读会话模型（`runModelRefOf`，见 host-shell-row-manifest conv-settings 行）；cr-1636 同日不唤起的落账（`receiveEnvelope` 返 `ledger-only`：silent 便签 / 控制面 / 完成回执 / 代答）回执改 `kind:'ledgered'`——此前并入 `queued`，消费方报「对方正忙，已入队」而实际没有 run 会处理它；`DeliverOutcome` 至此与主线 `ConversationOutcome` 的差异 = 多 `ledgered` / `sent` 两词（后者 = 跨壳已发，本壳不知对端 run 结果） |
| 测试标准 | `ac-shell-conversation` / `ac-post-office` 单测 + 集成；`apps/host` / `apps/shell` 装配链 e2e（契约改动阶梯） |
| 验证目标 | ① 事件信封驱动的 run：`loop/run-started` 帧 `source='event'`、`origin` 与信封一致；② 事件信封收束后零 `postReply`（账本无 reply 行、outbox 零新增）；③ `historyFor` 对事件 run 的回放形状与现行 timer 唤醒 run **逐字节一致**（KV 前缀不变的等价证明——承重点是 `fold.ts` 的 context 行投影与 `recordSessionOrigin`，两者都不读 sender）；④ 存量带 `mechanism:true` 的旧信封行为不变；⑤ 事件信 busy 排队后杀壳重启，信从 inbox 恢复不丢；⑥ deliver 传 `origin` 产出的信封过 `isEventEnvelope`，无 `sender` 键 |

### 批 C · 发信点迁移

**切分模型**：大多数机制发信点不构造信封——它们调 `conversation.deliver(owner, text, { sender, source:'event', ... })`，信封由批 B5 的 deliver 合成面产出。这类点（C2–C8、C11–C13）的迁移 = **`{ sender, source:'event' }` → `{ origin:'xxx' }`**，各自独立 CR 可逐个合入。直接构造信封的点（C1、C9）迁 `makeEventEnvelope`。

| # | 发信点 | 现状 | 迁后 |
|---|---|---|---|
| C1 | `packages/ac-inbound-row/src/service.ts` ×5（判定投递 :914 / 摘要 :1227 / 超时升级 :1549 / continue :2143 / new :2299） | `makeEnvelope({ sender: MECHANISM_SENDER('event'), meta:{origin:'inbound',...} })` 直投邮局 | `makeEventEnvelope({ origin:'inbound', payload:{ meta, attachments, ... } })`；uuid 键形（receptionConv）登记走 defer |
| C2 | `packages/ac-host-rows/src/timers-row.ts:1336`（定时唤醒） | `makeEnvelope({ sender: target, to: target })` 直投邮局 | `makeEventEnvelope({ origin:'timer' })` |
| C3 | `packages/ac-host-rows/src/timers-row.ts:1340`（archive-all） | `sender: target` + `payload.mechTask` | `origin:'archive', task:'archive-all'`；**同步改 `apps/shell/boot.ts:1068`** 的 `mechTask` 消费点（读 `env.task`） |
| C4 | `packages/ac-shell-rows/src/archive.ts:423`（归档唤醒） | `deliver(..., { sender: this.agentId, source:'event', mechanism:true })` | `deliver(..., { origin:'archive' })`——删 `sender`/`source`/`mechanism` 三项 |
| C5 | `packages/ac-jobs/src/wakeup.ts:114,149`（digest / job 回投） | `deliver(owner, …, { sender: owner, source:'event' })` | `{ origin:'job' }` |
| C6 | `packages/ac-goal/src/index.ts:321`（goal 轮） | `deliver(..., { sender: goalRoundSender(...), source:'event' })` | `{ origin:'goal' }`；删 `goalRoundSender` |
| C7 | `apps/shell/boot.ts:1311`（「已重启」续跑注入） | `makeEnvelope({ sender: restartNoteSender(...), payload:{ mechanism:true } })` 直喂 `receiveEnvelope` | `makeEventEnvelope({ origin:'mechanism' })`；删 `restartNoteSender` |
| C8 | `packages/ac-shell-conversation/src/service.ts:1346`（late-reply 作答回投） | `deliver(..., { sender: this.agentId, source:'event', replyTo:'user' })`——经 L741 被打 `mechanism:true` 落 context 行 | **改走话语**：去 `source:'event'`（它不是机制事件——是 user 的回答迟到投递，A 类语义）；保 `replyTo:'user'`；落 agent 发言行（user 域在 `ac-ask-questions` 的 idle 注入路径已有一份 transcript，此处是壳重放面——落账形态变化须在验证目标里核：重放后 user 账本不双显） |
| C9 | `packages/ac-host-rows/src/plugin-registry-row.ts:563`（插件续跑信，裸对象） | `dispatch({ sender:'host', kind:'message', ... })` | `dispatch(makeEventEnvelope({ origin:'plugin', ... }))` |
| C10 | grant 续跑信 | **不存在**——`auth-registry-row.ts:78-90` 只发 receipt 后返回 `{ applied, subject }`；处置全在批 E | — |
| C11 | `packages/ac-ask-questions/src/index.ts:185,222`（作答迟到回投 ×2） | `deliver(owner, …, { sender: owner, source:'event' })` | `{ origin:'interaction' }` |
| C12 | `packages/ac-messaging-tools/src/index.ts:113`（send_agent 迟到通知） | `deliver(owner, notice, { sender: owner, source:'event' })` | `{ origin:'mechanism' }` |
| C13 | `packages/ac-memory/src/dream.ts:134`（dream 整理轮） | `deliver(agentId, …, { sender: agentId, source:'event', mechanism:true, meta:{origin:'dream'} })` | `{ origin:'dream' }`——删 `sender`/`source`/`mechanism`，`meta.origin` 改由信封 `origin` 承载 |
| 测试标准 | 每点：所在包单测 + 反证（去 `origin` → 测试红）；C1/C2/C3 另跑 inbound / timers 集成件；C3 加壳 boot 分发用例 |
| 验证目标 | 全仓 `grep -rn "sender: 'host'\|sender: MECHANISM_SENDER\|sender:'event'"` 仅剩 receipt 构造器（批 E 前）；`source:'event'` 的 `deliver` 调用仅剩 C8 以外的零处（C8 已去）；`goalRoundSender` / `restartNoteSender` / `MECHANISM_SENDER` 零引用；每点迁后其触发链行为不变（timer 按拍触发 / job 完成通知到 / goal 轮推进 / dream 按间隔唤醒） |

### 批 D · 清理

| 项 | 内容 |
|---|---|
| D1 | 删 `payload.mechanism` / `mechTask` 两个信封层机制标记；**`broadcast` 保留**——它是群广播扇出标记（`groups-row.ts:317` / `shims.ts:589`），`replyTargetOf` 对它返 null 是 A 类群话语语义（防群内回声链），与事件分形无关；`notice` **保留**——壳侧 `deliver` 选项（`service.ts:798` subagent 完成通知 / cr-1332 转投通知），话语侧用途 |
| D2 | 删 `isMechanismEndpointId` 的 `event` 分支（cr-1518）与 `MECHANISM_SENDER`；host 分支随批 E |
| D3 | 删 `replyTargetOf` 的「机制端点」特判（事件已无 sender；host 随批 E） |
| D4 | 删批 B 的 `mechanism:true` 容忍面（C 全部合入后）与 B5 的 `source:'event'` 过渡分支 |
| D5 | `ac-inbound-row` 的 `ac-conv-keys` 依赖若仅剩 `MECHANISM_SENDER` 用途则一并移除 |
| D6 | 核 `service.ts:690/721/741` 三处 `options.source === 'event'` 分支：C 全迁后 `source:'event'` 不再有合法调用方，分支可删 |
| 测试标准 | 全量 `pnpm test`（契约改动阶梯）；`cr-1452` 两处曾锁 `broadcast===true` 的断言已在 cr-1518 反转，核无残留 |
| 验证目标 | 全仓零 `mechTask` 信封标记、零 `payload.mechanism`；`broadcast: true` 仅剩群广播两处（合法）；`isMechanismEndpointId` 仅剩 host（过渡）；typecheck 零引用断裂 |

### 批 E · receipt 删除（D1 收尾）

| 项 | 内容 |
|---|---|
| E1 | `plugin.request` handler response 增 `receipt` 字段（结构化回执回工具卡）；`grant.apply` 已返回 `subject`，补全 `receipt` |
| E2 | 删三个 receipt 构造器、`kind:'receipt'`、`state.ts:97` 与 `service.ts:355` 的 receipt 分支、`validateReceiptPayload` 等 |
| E3 | 删 `isMechanismEndpointId` 整个函数与 `registry.ts` 两处调用（事件无 sender、host 不再发信——豁免面失去存在理由） |
| E4 | 删 cr-1177 的「保留端点回投放行」路由特判（`router.ts`） |
| E5 | 删 §2.3 的 receipt 过渡放行 |
| 测试标准 | `ac-envelope-core` / `ac-host-rows` / `ac-post-office` 单测；plugin / grant 装卸 e2e |
| 验证目标 | ① `install_plugin` 工具卡显示结构化回执（名称 / 版本 / warnings）；② 会话账本零 `agent_id:'host'` 行；③ `validateEnvelope` 对 `sender:'host'` 任何 kind 均拒；④ 账本里历史 receipt 行（存量）读面不炸（`role:'agent'` 空 content 行按现行投影规则处理，无专门迁移） |

## 五、风险与回退

| 风险 | 缓解 |
|---|---|
| 批 A3 把 `validateEnvelope` 接入 dispatch 是行为变更（所有投递多一道门） | 存量 receipt 过渡放行；**A3 须与 C1 同批合入**（inbound 五点是现行唯一 `sender:'event'` 的 message 直投，闸先合会把它们全拒——判定会话停摆）；邮局单测 + 全量 `pnpm test` |
| 批 B 改 `receiveEnvelope` / `deliver` 核心路径，波及所有 run | 验证目标 ③「与现行 timer 唤醒 run 回放逐字节一致」是硬门；不过不合入 |
| 名册单方化翻转账本头 kind | §2.2 已定为 `[agentId, to]` 双元——与现行基数一致，不翻 |
| 事件无 budget → `undefined` 流入数值路径 | §2.4 逐消费点显式分流：`plan` 传 1 / `entersInbox` 恒 true / `postReply` 不调用；验证目标 ⑤（排队事件信杀壳恢复不丢）专门盯 inbox 面 |
| C8 去 `source:'event'` 后落账形态从 context 行变 agent 发言行 | `ac-ask-questions` 的 idle 注入路径本就落 agent 侧 transcript（`index.ts:209` role:user），壳重放面与之对齐；验证目标加「重放后 user 账本不双显」 |
| 存量账本里的 `sender:'host'` receipt 空发言行 | 读面无 sender 消费（IM 投影按 role），不迁移；若 IM 档渲染了空 host 发言，属既有缺陷，批 E 顺手在 `imRow` 剔 `agent_id:'host'` |
| 中间态（A～D）新旧信封并存 | 批 B 容忍面 `payload.mechanism:true && notice!==true` 视作事件；C 全部合入后 D4 删 |
| 跨壳版本混布（旧壳收新事件信封） | 事件信封以 `sender` 缺席为形——旧壳 `receiveEnvelope` 读 `env.sender` 得 undefined，`ledgerKindOf` / `registry` 可能 throw。**实施核**：单机 dev 形态壳随 `restart_shell` 同步换代，无混布窗口；若有多机部署需求需加 shim |
| KV 前缀隐性依赖 | 批 B 验证目标 ③；承重点 = `fold.ts` context 行投影 + `recordSessionOrigin`（均不读 sender）；`conversation-block` 的 sender 读取已在 A6 修掉 |

## 六、收官判据

批 A～E 验证目标全达；`docs/design/session/session-design.md` §4.1 与 `envelope.ts` 头注释为契约单源；本计划归档至 `docs/design/archive/platform/`。

## 七、关联

- `docs/design/platform/host-service-channel.md` D1（本案是其在 receipt 上的收尾）
- `docs/design/session/session-design.md` §4.1 规约 3（本案改写）
- 事故链：cr-1177 / cr-1244 / cr-1441 / cr-1517 / cr-1518
- 同族判据：ISSUES.md「代码已提交 ≠ 运行时已生效」；open.md「第二次贴同款胶布 = 根因未除」

## 八、2026-12-02 核实修订记录

按系统真实代码逐项核实后的校正（原稿偏差 → 修正）：

| # | 原稿断言 | 实况 | 本稿处置 |
|---|---|---|---|
| R1 | 「`validateEnvelope` 已在 `PostOffice.dispatch` 调用」 | 生产代码零调用，仅单测引用 | A3 新增：闸接入 dispatch / listen（用户裁决：并入批 A 不拆） |
| R2 | 邮局 IPC 入口两类型同入口 | `post-office.ts:245` 形检要求 `sender` 为 string，事件信封会被静默丢弃 | A4：形检扩事件形 + 丢帧 W 日志 |
| R3 | 批 C 逐发信点迁 `makeEventEnvelope` | C2–C8 等多数点走 `deliver(...)` 服务调用，信封在 `service.ts:667/725` 合成 | 切分模型重写：B5 改 deliver 合成面，发信点只传 `origin` |
| R4 | 发信点 9 处 | 遗漏 ask-questions ×2 / messaging-tools / dream | 补 C11–C13 |
| R5 | `broadcast` 列入事件侧标记要删 | 唯一用途是群广播扇出（A 类语义） | D1 改为保留 `broadcast`，只删 `mechanism`/`mechTask` |
| R6 | `mechTask` 消费点只在 timers-row | 壳 `boot.ts:1068` 在 receiveEnvelope 之前消费 `mechTask` 分发 archive-all | C3 同步改 |
| R7 | KV 前缀由落账形态保证，不核 `conversation-block` | 该段读 `request.sender`，`source==='event'` 分支是「谁触发」污染「和谁说话」的 bug（用户裁决）；但 `ac-conversation` 整包不在装配链，是旧轨遗留 | A6：会话对象从会话键推导；批 B 硬门改盯 `fold.ts` / `recordSessionOrigin` |
| R8 | C8「保留为话语，不改」 | 现状带 `source:'event'` → 被打 `mechanism:true` 落 context 行；与 B1 容忍面冲突 → 事件分流 → `replyTo` 丢失 → cr-638 自激回环 | C8 改走话语：去 `source:'event'`；B1 容忍面 `notice` 优先 |
| R9 | 名册 `[agentId]` 单方 | `ledgerKindOf` 按基数推 kind + `writerAt` 首建生效 → uuid 键形会话头翻成 `self` | §2.2 定 `[agentId, to]` |
| R10 | 「消费面不得对事件做 budget 衰减」 | `entersInbox(undefined)` → 排队事件不入 durable；`orig.budget - 1` → NaN | §2.4 逐消费点显式分流；验证目标 ⑤ |
| R11 | `RunOrigin` 增 `plugin` | `dream.ts:142` 已在用未入词表的 `'dream'` | A5 一并入词表 |
| R12 | 批顺序 A → B → C | A3 闸先合会把 inbound 五点（现行 `sender:'event'` 直投）全拒 | A3 与 C1 同批（§五首行） |

## 九、2026-12-02 实施记录（缺口与处置）

实施顺序按 §八 R12 调整为：B1–B3（消费面）→ A3/A4 + C1（闸 + inbound 五点同批）→ B5 + C2–C13 → D → E；A1/A2/A5/A6 与 A7/A8 文档随批收口。各批验证：typecheck 0 错、`pnpm test:unit` 526 文件 / 4136 例全过、`check:deps` 白名单余 0、定向 eslint 0 错（既有 lint 债不计）。

实施中核出的计划缺口（原稿未覆盖）与处置：

| # | 缺口 | 实况 | 处置 |
|---|---|---|---|
| G1 | C1 continue/new 在 `digestMode:'off'` 时带 `replyTo: 判定者` + `replyConversation`——「worker 终稿回执唤醒判定者」（文档 / 源码注释 / cr-1518 测试三处锁定） | EventEnvelope 无 replyTo；本质是叠在 run-end 订阅面之外的第二条旁路，与「off = 终稿直发、无通知层」的文档定义相抵 | **用户裁决**：回程一律归 inbound 行 `onFrame` run/settled 订阅面；off 模式去掉回执唤醒（用户仍经配对表直发收结果）。五点全迁纯事件信封；cr-1518 测试改三档同形断言；inbound-enablement.md digestMode 行同步 |
| G2 | 发信点清单漏 `apps/host/boot.ts` restart_host「宿主已重启」通知（凑桶对端 sender + mechanism 标记）与 `ac-memory/src/index.ts` 迁移整理轮（sender + source:'event'） | 同为 B 类机制点火 | 随 C7 / C13 同款迁事件信封（origin:'mechanism'）；host boot 的 parseKey 凑法随之删除 |
| G3 | 判定投递现状**不带** mechanism 标记——落 `role:'agent', agent_id:'event'` 发言行并携带 attachments（cr-1460 图片多模态） | 迁事件信封后落 context 行，附件若无槽即丢失 | context 行增 attachments 旁路：`ContextEvent.attachments`（ac-ledger-core 两处行→事件构造）+ `fold.ts` 回放投 user 位 + 壳 inboundRowOf 事件分支携带；cr-1460 测试改事件形 |
| G4 | C2 timer 唤醒现状按「user 在键内用 user、否则凑 target」分派 sender | user⇄agent 会话上的定时唤醒会 postReply 到 user 域 | 按计划全迁事件；代价：user⇄agent 定时唤醒不再 postReply 到 user 域（结果仍在 agent 域账本，会话视图并读两域；IM 出向本就按 origin 门控不推 timer 轮）。session-design §4.1 timer 注同步 |
| G5 | E2「删 validateReceiptPayload 等」 | `validateReceiptPayload` 被 apps/host e2e-rsi 用于校验 RSI evolve 返回的回执；`ReceiptPayload` / `GrantReceiptPayload` / `PluginReceiptPayload` 是结构化回执的数据形状（非信封） | 只删三个信封构造器与 `kind:'receipt'`；payload 类型与校验器保留（归宿 = 服务帧 response / evolve 返回值）。后继 cr-2001 2026-12-24：e2e-rsi 随 RSI 换装线退役，`validateReceiptPayload` / `ReceiptPayload` / `RollbackTargetRef` 同批删除——grant / plugin 两份回执 schema 不受影响 |
| G6 |
 grant.apply 服务帧无壳侧调用方（仅宿主 handler + 测试） | — | E1 按「response 增 receipt」落地即可；auth-registry 行的 postOffice 选项随 receipt 投递删除一并退役 |
| G7 | `ac-post-office` 对 `ac-agents-core` 的依赖只剩 `isMechanismEndpointId` | E3 删函数后成无用声明 | 三包（ac-post-office / ac-goal / ac-inbound-row）的对应依赖声明一并移除（D5 精神），check:deps 绿 |

## 十、cr-1889 注记（2026-12-19）——origin 词面按信封类型分治

本档把 `origin` 从「sender 伪造族」里救出来时，`RunOrigin` 仍是一个词表兼答「本轮为何存在」与「此刻人可达吗」两问（`viewer` 一词双义：端点直答 ∩ 用户发起）。cr-1889（[run-origin-vocabulary-plan.md](../session/run-origin-vocabulary-plan.md)）把词面按信封类型分治：

- `SPEECH_ORIGINS = ['direct']`（`ac-agent-loop/src/contract.ts` 唯一运行时导出）——话语成因词，走话语信封 `payload.meta.origin`（发信点显式：UserStub.send / group 扇出 / send_group / send_agent 写 `direct`，任务首信 `task` / `subagent`）；
- `EventOrigin = Exclude<RunOrigin, SpeechOrigin>`——`EventEnvelope.origin`（纯库仍 `string`，注释改为「词表闸住壳 deliver() 与 runOriginOf」）与 `DeliverOptions.origin`（类型收窄）；
- `deliver()` 分流前对话语词 throw（运行时主闸——消费方窄接口 `origin?: string` 编译期不覆盖）+ 话语投递 `sender` 必填（缺席 throw，不再猜 user）。

类型层分离（本档 §2.1）解决「事件伪装成话语」；cr-1889 补上对偶面「话语伪装成事件」（`deliver(..., { origin: 'direct' })` 此前类型合法，用户发言会落 context 行、判无人）与缺省章（缺席 → viewer 判有人 → H5 永久挂起）。

跨壳版本混布（§五）实施核：单机 dev 形态壳随 `restart_shell` / `restart_host` 同步换代，无混布窗口，未加 shim。