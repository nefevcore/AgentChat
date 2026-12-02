# 信封分形实施计划（话语信封与事件信封类型分离）

> 性质：实施计划——把「谁对谁说话」与「因果机器点火」两类投递在信封**类型层**分开，根除 `sender` 伪造族缺陷。
> 状态：现行 · cr-1520 2026-12-02（方向已由用户拍板：新顶层类型 / receipt 直接删）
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
| A 会话发言 | 用户发言、Agent 委托、终稿回信 | 真实端点 | 自然，无问题 |
| B 机制唤醒 | timer / job 完成 / goal 轮 / 归档 / inbound 分派 / 插件续跑信 / 「已重启」注入 | **没有人**——因果机器点的火 | `host` / `'user'` / `event` / 凑对端 / 凑 target |
| C 控制汇报 | restart 重拉 / plugin·grant 回执 / usage 上报 | 宿主（基础设施） | receipt `sender:'host'`；其余已迁服务帧（cr-1175） |

B 类要回答「这封信是谁说的」，但答案是「没人」——它是**事件**不是**话语**。邮件模型没有事件的槽，于是每次都往 `sender` 塞词。C 类按 D1（`docs/design/platform/host-service-channel.md`）本就该走服务帧，receipt 是迁移漏掉的尾巴。

### 1.3 契约已有、机器面没有

- `packages/ac-envelope-core/src/envelope.ts:21`：「sender = 发送方端点」；`EndpointId = string`「开放词汇不做结构断言」——**任何字符串都能当 sender**，全靠人眼守。
- `packages/ac-agent-loop/src/contract.ts:105-106`：M19「机制触发 = 目标自身，自会话语义」——方向正确，但只约束 run 请求层，不约束信封层。
- `LoopRunRequest.source: 'user'|'agent'|'event'` + `origin: RunOrigin`——拓扑词与成因词**已分离**，但 `ac-shell-conversation/src/service.ts:366/996` 用 `sender === 'user' ? 'user' : 'agent'` 推导，**所有机制信被判成 `'agent'`（委托）**——WS 后台过滤、MAX_AUTO_WAKES 等三个消费方依赖此字段，一直被误分类。
- 信封层四个机制标记各管一面：`mechanism`（不入账）/ `mechTask`（run 成因）/ `notice`（不触发回信）/ `broadcast`（不回投发送方）——同一件事的四个侧面。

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
  origin: RunOrigin;     // 哪台机器点的火：timer / job / goal / archive / inbound / plugin / mechanism…
  task?: string;         // 机制任务词（如 'archive-all'），吸收 payload.mechTask
  text: string;          // 注入正文
  payload?: Record<string, unknown>;  // 透明通道（meta 等）
  sentAt?: number;
}

// 判别（协议位）：事件信封以 `origin` 在场且 `sender` 缺席为形；isEventEnvelope 单源。
```

设计约束：

- `EventEnvelope` **没有 `budget`**——事件不参与自激预算（它由各自因果机器的节律控制：timer 排程、job 收束、goal 轮次）。消费面不得对它做 budget 衰减。
- `EventEnvelope` **没有 `replyTo`**——没有发送方，自然没有回信目标。`replyTargetOf` 对它恒 null（类型层成立，运行时也判）。
- `origin` 直接透传到 `LoopRunRequest.origin`，不再经 `source` 推导；`LoopRunRequest.source` 对事件信封恒 `'event'`。

### 2.2 落账形态

| 信封类型 | 账本行 | 说话人 |
|---|---|---|
| Envelope | `role:'agent', agent_id: sender`（现行为） | sender |
| EventEnvelope | `role:'context', source:'event', agent_id: <to>`（现 `inboundRowOf` 机制分支） | 无——context 行无说话人 |

KV 前缀稳定由**落账形态**保证（context 行不进 user/assistant 轮），不由 sender 保证。`goalRoundSender` / `restartNoteSender` 凑对端的理由随类型分离消失——两份复制删除。**实施时须核**：`historyFor` / `replayView` 对 context 行的投影无隐性 sender 依赖（见批 B 验证目标）。

### 2.3 sender 硬闸

`validateEnvelope`（`ac-envelope-core`）增 sender / replyTo 词法校验：

```
合法 sender/replyTo := 'user' | startsWith('@') | isAgentIdentity(id)   // 无 ~，非空
非法 := 'host' | 'event' | 含 '~' | 空 | 其余保留字
```

闸的落点**必须是 `PostOffice.dispatch` 入口**（`validateEnvelope` 已在此调用），不能只在 `makeEnvelope` 构造器——`plugin-registry-row.ts:563` 的续跑信是**裸对象**不经构造器，构造器闸拦不住它。

过渡期（批 A～D 期间）receipt 仍是 `sender:'host'` + `kind:'receipt'`：闸对 `kind:'receipt'` 放行 host（显式过渡态，带 cr-1520 注释指向批 E）。批 E 删 receipt 后此放行一并删除。

### 2.4 消费面分流（`ac-shell-conversation.receiveEnvelope`）

| 面 | Envelope | EventEnvelope |
|---|---|---|
| 登记 | `registry.register(uuid, sender, to)` 现行 | **不校验 sender**（没有）；`uuid` 按 `to` 所属域落（自会话 `a~a` / 判定会话 uuid） |
| `machine.plan` | 现行 | `source:'event'`，busy 时按 `lane/placement` 现行语义排队或 steer |
| `LoopRunRequest` | `sender` 原样，`source` 按 sender 推导 | **无 sender**，`source:'event'`，`origin` 直通 |
| `replyTargetOf` | 现行 + 机制端点判据 | 恒 null |
| `inboundRowOf` | 现行 | context 行（现行机制分支） |
| `ledger.deliverRow` 名册 | `[agentId, sender]` | `[agentId]`（单方——无对端） |

### 2.5 receipt 处置（用户拍板：直接删）

receipt 信封的实际效果是**会话账本里一条来自 `host` 的空发言**（`textOf` 取 `payload.text`，receipt payload 无此字段 → content 为空；落 `role:'agent'` 不走 context 分支，IM 档不剔）。它既不给用户看（空）也不给模型看（模型看的是续跑信）。

- 删 `makeReceiptEnvelope` / `makePluginReceiptEnvelope` / `makeGrantReceiptEnvelope` 与 `kind:'receipt'`。
- `plugin.request` / `grant.apply` 服务帧 handler 的 response 从 `{ applied:true }` 改为 `{ applied:true, receipt }`——结构化回执回到工具卡，**信息量比现在多**（工具卡从「已受理」升级为名称/版本/warnings）。
- 发信点只保留续跑信，改 `EventEnvelope`（`origin:'plugin'` / `'grant'`，入 `RunOrigin` 词表）。

## 三、与代码的映射点

| 面 | 文件 | 改动 |
|---|---|---|
| 类型 + 判别 + 闸 | `packages/ac-envelope-core/src/envelope.ts` | `EventEnvelope` / `isEventEnvelope` / `makeEventEnvelope`；`validateEnvelope` 增 sender 词法闸 |
| 邮局入口 | `packages/ac-post-office/src/post-office.ts` `dispatch` | 两类型同入口；`routeEnvelope` 对事件信封跳过 `registry.register` 的 sender 面 |
| 消费面 | `packages/ac-shell-conversation/src/service.ts` | `receiveEnvelope` 分流；`replyTargetOf` 事件恒 null；`ledger.deliverRow` 名册 |
| loop 契约 | `packages/ac-agent-loop/src/contract.ts` | `LoopRunRequest.sender` 对事件缺席合法（已 optional）；`RunOrigin` 增 `plugin` / `grant` |
| 发信点 | 见批 C 表 | 逐个迁 `makeEventEnvelope` |

## 四、分批切分

顺序 A → B → C（先 inbound）→ 其余 → D → E。中间态（新旧信封并存）靠批 B 的容忍面撑：**话语信封带 `payload.mechanism:true` 视作事件**（存量信封兼容一版）。

### 批 A · 契约（纯类型 + 文档，零运行时风险）

| 项 | 内容 |
|---|---|
| A1 | `envelope.ts`：`EventEnvelope` / `isEventEnvelope` / `makeEventEnvelope`；头注释改写：sender 永远是端点，机制信走事件类型 |
| A2 | `validateEnvelope`：sender / replyTo 词法闸（§2.3），receipt 过渡放行带注释 |
| A3 | `RunOrigin` 增 `'plugin'`（grant 无续跑信，不需要） |
| A4 | `docs/design/session/session-design.md` §4.1：补「话语 vs 事件」段，规约 3 改写为「机制任务走 EventEnvelope」 |
| A5 | `docs/design/platform/host-service-channel.md`：D1 表补一行「receipt 删除归 cr-1520 批 E」 |
| 测试标准 | typecheck / `ac-envelope-core` 单测（闸四形态：合法通过 / host 发 message 拒 / event 发 message 拒 / receipt 过渡放行） / eslint |
| 验证目标 | 任何 `sender:'host'` 或 `sender:'event'` 的 message 信封在 `validateEnvelope` 层被拒；现有全部发信点 typecheck 仍绿（闸未阻断存量——存量靠 B/C 迁） |

### 批 B · 消费面

| 项 | 内容 |
|---|---|
| B1 | `receiveEnvelope` 入口按 `isEventEnvelope ‖ payload.mechanism===true`（容忍）分流 |
| B2 | 事件路径：`source:'event'`、`origin` 直通、`replyTargetOf` null、context 行落账、名册 `[agentId]` |
| B3 | `registry.register` 对事件信封不传 sender（键形权威制按 `uuid` 自身定名册） |
| B4 | `PostOffice.dispatch` 对事件信封不触发 ensureHook 例外（事件目标恒是可达 Agent，不可达照常落箱——与话语同语义） |
| 测试标准 | `ac-shell-conversation` / `ac-post-office` 单测 + 集成；`apps/host` / `apps/shell` 装配链 e2e（契约改动阶梯） |
| 验证目标 | ① 事件信封驱动的 run：`loop/run-started` 帧 `source='event'`、`origin` 与信封一致；② 事件信封收束后零 `postReply`（账本无 reply 行、outbox 零新增）；③ `historyFor` 对事件 run 的回放形状与现行 timer 唤醒 run **逐字节一致**（KV 前缀不变的等价证明）；④ 存量带 `mechanism:true` 的旧信封行为不变 |

### 批 C · 发信点迁移（每点独立 CR，可逐个合入）

| # | 发信点 | 现状 | 迁后 |
|---|---|---|---|
| C1 | `packages/ac-inbound-row/src/service.ts` ×5（判定投递 / 摘要任务 / 超时升级 / continue 分派 / new 分派） | `sender: MECHANISM_SENDER('event')`（cr-1518） | `makeEventEnvelope`，`origin:'inbound'` |
| C2 | `packages/ac-host-rows/src/timers-row.ts:1336` | `sender: target`（cr-1244 凑） | `origin:'timer'` |
| C3 | `packages/ac-host-rows/src/timers-row.ts:1340`（archive-all） | `sender: target` + `mechTask` | `origin:'archive'`, `task:'archive-all'` |
| C4 | `packages/ac-shell-rows/src/archive.ts:424`（归档唤醒） | `sender: this.agentId` | `origin:'archive'` |
| C5 | `packages/ac-jobs/src/wakeup.ts` ×2（job 回投 / digest） | `deliver(owner, …, { sender: owner, source:'event' })` | `origin:'job'` |
| C6 | `packages/ac-goal/src/index.ts:321`（goal 轮） | `sender: goalRoundSender(...)` | `origin:'goal'`；删 `goalRoundSender` |
| C7 | `apps/shell/boot.ts:1311`（「已重启」续跑注入） | `sender: restartNoteSender(...)` + `mechanism:true` | `origin:'mechanism'`；删 `restartNoteSender` |
| C8 | `packages/ac-shell-conversation/src/service.ts:1347`（late-reply 重放） | `sender: this.agentId` + `replyTo:'user'` + `source:'event'` | **保留为话语**（它确实要回 user——是 A 类语义），不改 |
| C9 | `packages/ac-host-rows/src/plugin-registry-row.ts:563`（插件续跑信，裸对象） | `sender:'host'` + message | `origin:'plugin'` |
| C10 | ~~grant 续跑信~~ **不存在**——`auth-registry-row.ts:78-90` 只发 receipt 后返回 `{ applied, subject }`，无续跑信；grant 的处置全在批 E（纯删） | — | — |
| 测试标准 | 每点：所在包单测 + 反证（去 `origin` → 测试红）；C1/C2 另跑 inbound / timers 集成件 |
| 验证目标 | 全仓 `grep -rn "sender: 'host'\|sender: MECHANISM_SENDER\|sender:'event'"` 仅剩 receipt 构造器（批 E 前）；`goalRoundSender` / `restartNoteSender` 零引用；每点迁后其触发链行为不变（timer 按拍触发 / job 完成通知到 / goal 轮推进） |

### 批 D · 清理

| 项 | 内容 |
|---|---|
| D1 | 删 `payload.mechanism` / `mechTask` / `broadcast` 三个信封层机制标记的**事件侧语义**；`notice` **保留**——它是壳侧 `deliver` 选项（`service.ts:798` subagent 完成通知 / cr-1332 转投通知），话语侧用途，与事件分形无关 |
| D2 | 删 `isMechanismEndpointId` 的 `event` 分支（cr-1518）与 `MECHANISM_SENDER`；host 分支随批 E |
| D3 | 删 `replyTargetOf` 的「机制端点」特判（事件已无 sender；host 随批 E） |
| D4 | 删批 B 的 `mechanism:true` 容忍面（C 全部合入后） |
| D5 | `ac-inbound-row` 的 `ac-conv-keys` 依赖若仅剩 `MECHANISM_SENDER` 用途则一并移除 |
| 测试标准 | 全量 `pnpm test`（契约改动阶梯）；`cr-1452` 两处曾锁 `broadcast===true` 的断言已在 cr-1518 反转，核无残留 |
| 验证目标 | 全仓零 `broadcast: true` / `mechTask` 信封标记；`isMechanismEndpointId` 仅剩 host（过渡）；typecheck 零引用断裂 |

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
| 批 B 改 `receiveEnvelope` 核心路径，波及所有 run | 验证目标 ③「与现行 timer 唤醒 run 回放逐字节一致」是硬门；不过不合入 |
| 存量账本里的 `sender:'host'` receipt 空发言行 | 读面无 sender 消费（IM 投影按 role），不迁移；若 IM 档渲染了空 host 发言，属既有缺陷，批 E 顺手在 `imRow` 剔 `agent_id:'host'` |
| 中间态（A～D）新旧信封并存 | 批 B 容忍面 `payload.mechanism:true` 视作事件；C 全部合入后 D4 删 |
| 跨壳版本混布（旧壳收新事件信封） | 事件信封以 `sender` 缺席为形——旧壳 `receiveEnvelope` 读 `env.sender` 得 undefined，`ledgerKindOf` / `registry` 可能 throw。**实施核**：单机 dev 形态壳随 `restart_shell` 同步换代，无混布窗口；若有多机部署需求需加 shim |
| KV 前缀隐性依赖 | 批 B 验证目标 ③；另核 `system` 渲染段（`conversation-block.ts`）对 context 行无 sender 读取 |

## 六、收官判据

批 A～E 验证目标全达；`docs/design/session/session-design.md` §4.1 与 `envelope.ts` 头注释为契约单源；本计划归档至 `docs/design/archive/platform/`。

## 七、关联

- `docs/design/platform/host-service-channel.md` D1（本案是其在 receipt 上的收尾）
- `docs/design/session/session-design.md` §4.1 规约 3（本案改写）
- 事故链：cr-1177 / cr-1244 / cr-1441 / cr-1517 / cr-1518
- 同族判据：ISSUES.md「代码已提交 ≠ 运行时已生效」；open.md「第二次贴同款胶布 = 根因未除」
