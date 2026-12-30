# AgentChat Session 设计（域设计事实源）

> 性质：域深设计——Session 域现行设计事实源（存储词汇 v2 + 事件词汇 v2、三种会话形态、消息链路与收敛协议、Run 生命周期、KV 缓存分析、裁决链）。
> 状态：现行 · cr-974 2026-11-09 事件日志 v2 全面改版 · cr-976 2026-11-10 §7 直播链路 B 案改版 · cr-1008 2026-11-11 整理批检阅归位 · cr-1520 2026-12-02 §4.1 信封分形（话语 / 事件两类型） · cr-1560 2026-12-03 §6.1 群扇出投递方式显式 queue · cr-1562 2026-12-03 §6.2 群成员流 LLM 回放说话人标注 · cr-1563 2026-12-03 §6.2 标注用显示名（user 同读面） · cr-1658 2026-12-08 §4.4/§5.2 日期行全形态出 system 落档（cr-1182）+ 快照退役段读面墓碑。 · cr-1775 2026-12-16 §3.2 run-end 行补 provider（与 model 并列的归属键）。 · cr-1889 2026-12-19 §12 run 成因缺省章退役（viewer→direct、发信点显式、sessionOrigin 透传、humanReachOf 人可达谓词——实施 run-origin-vocabulary-plan）。
> 读者：动会话存储 / 回放投影 / 消息链路 / Run 生命周期的人（本文自身历史与裁决链见下方定位块）。

> **定位**：Session 域的现行设计事实源——设计理念、消息定义（存储词汇 v2 + 事件词汇 v2）、落盘格式（单文件事件日志——cr-974 起；v1 三文件存量读兼容，写面 cr-998 退役），
> 三种会话形态（Agent 对会话 / 独立会话 / 群组会话）、消息链路与收敛协议、Run 生命周期、KV 缓存分析，
> 以及**裁决链**（被取代的旧方案保留结论与裁决过程，勿按历史文本动手）。
>
> **事实源优先级**（cr-726 校正）：根 `README.md`（布局/架构事实源）> 各包 `contract.ts` / `events.ts` > 本文。
> 本文描述设计裁决与机制语义；与源码冲突时以源码为准并回改本文。
>
> **文档级裁决链**（本文自身的历史，逐条注明取代关系）：
> - **cr-973 / cr-974（2026-11-09，cr-972 事件日志统一第一/第二刀）**：Phase 1 = viewer 物化退役 +
>   `ac-session-index` 指针索引（§3.1/§3.6/§7.3 已同步）；Phase 2 = **事件词汇 v2 + fold 单源**：
>   会话存储 = 单文件事件日志（`messages.jsonl` 头行 `version:2`，`message`/`context`/`step·reasoning·
>   content·tool-call·tool-call-result`/`inject`/`run-end`/`compaction·start·summary·end` 判别行族）；
>   journal/partials.jsonl 与 subcalls.jsonl **停写**（存量读兼容——归一化层
>   `events-v2.ts` 把 v1 三文件与 v2 单文件折成同构事实）；一切投影 = `fold.ts` 单源纯函数
>   （文本/user 终稿/webui 视图/LLM 轨迹四投影 + 读方配平）；writer 停物化（无段行/无 prune、
>   `run-end` 落账即 durable、cr-946 textBeforeTools 写面退役——相位序 = 事件行序）；
>   `settleOrphan`/`recoverOrphanRuns` 退役（D-3：未闭合 run 由 fold 投影层合成 interrupted，
>   零回写）。取代 2026-09-20 三文件分工（§3.2）、cr-697/698 settlement 两阶段物化、cr-803
>   subcalls 分流（D-1：subcall 全文内联主日志 + 索引精准定位）；裁决总谱住
>   `docs/design/archive/session/session-event-log-unification-plan.md`。
> - 由 `m21-replay-prefix-cache-plan.md`（回放重构规划：实证档案 + 分阶段步骤 + 决策点 D1-D7）**重写**而成——
>   M21 是本文的落地计划与实证档案（2026-08-27 实测基线在彼），已归档至仓库外归档根，内容冻结。
> - 原稿写作于 `preview/` 轨道时期（2026-08-31 整体部署原地保留历史）；旧 `src/` 轨史料见
>   `docs/design/archive/platform/track-readme-src-era.md`。cr-703（2026-10-26）单轨重组后已无 preview/src 双轨。
> - 2026-08-27 裁决 ①：落盘采用 **src 中性语义**（`role: agent|system|tool|error|event` + `agent_id`）——取代初版「维持 baked 格式」取舍；
>   ② **轨迹回放开关**做成布尔两态（`settings.session.replayTrajectory`），K 截断档否决——取代 M21 D7「不实装」。
> - 2026-09-02~09-18：**存储词汇 v2**（role/source/label 三轴）——`error`/`event` 从一等 role 降为 `context` 行的 `source` 取值；
>   裁决链与迁移规范住 `docs/design/platform/skill-injection-and-storage-vocab.md`（本文 §2 依其收口）。
> - 2026-09-20：**partials 摘除**（三文件裁决）——`messages/partials/subcalls` 分工定型，vacuum 退役（§3.2）。
> - 2026-09-23：**视图增量层退役**——事件驱动增量投影退回「每 run 无条件从文件重派生」（§4.2）。
> - 2026-09-27 cr-4：**记忆归人格单时间线**（记忆内容出 system、走会话流 context 行）；**群聊派生视图改成员私有转录流**，
>   memoryOwner 全链与派生窗全族退役（§4.4 / §6）。
> - 2026-10-01/02 cr-94/95/106/107：**消息链路根修**——D1 收敛协议实施（§7.2）、D2 读投影单源化（§7.3）、
>   前端收敛 checkpoint 身份门/空载门 + B/C（§7.4 / §8）。
> - 2026-10-05 cr-231~251：KV 缓存率观测面上线（会话级走势图，步粒度），见 §9.4。
> - 2026-10-06 文档治理：`message-pipeline-analysis.md`（cr-87 双管线根因分析，其 D1/D2 方向均已实施）
>   有效结论压缩并入 §7，原文件归档 `docs/design/archive/session/message-pipeline-analysis.md`；`docs/design/session/run-lifecycle-checkpoints.md` 保留独立（§8 引用其全景图）。
> - 双参照系：DSH `dsh-kv-cache-analysis.md`（前缀稳定纪律）+ `dsh-session-storage-format.md`（事件溯源落盘格式）。
>
> **状态标注约定**：正文描述**现状**（与源码同拍）；【设计】= 目标形态未落地；【已落地】= 与源码一致；
> 被取代的旧方案不删除，集中住 §10 裁决链表并标注裁决沿革。
>
> **规约**（跨域读写纪律）：规约 1 = **`ac-ledger`（`ctx.ledger`）** 是账本文件的 owning service，跨域读写一律走服务方法
> （`ac-session` 已于 cr-622 退役；壳不拥有账本——壳死账本在，见 `packages/ac-ledger/src/index.ts`）；
> 规约 2 = 一切会话态按 `conversationId` 寻址，文件叶子目录名即键，零前缀/排序魔法；
> 规约 3 = 机制任务直调服务；因果机器点火（timer / job / goal / archive / inbound / plugin …）走 **`EventEnvelope`**
> （`origin` 在场、**无 sender**——cr-1520），以 context+event 行自然进会话流；话语信封的 `sender` 永远是端点
> （`user` / `@<group>` / agent id——`PostOffice.dispatch` 入口闸拒 host / event / 含 ~）。

---

## 1. 设计理念

Session 域回答一个问题：**一段对话的「事实」存在哪里，各参与者看到的「历史」从哪里来，每一步 LLM 请求的前缀如何保持字节稳定。** 五条支柱：

**S1 事件是真理，消息是投影。**
会话文件（append-only jsonl）是唯一事实源；一切「历史」——UI 回放、LLM 上下文、审计、统计——都是从文件的**确定性派生投影**。
LLM 上下文每 run 从文件重派生（2026-09-23 视图增量层退役：事件驱动的增量投影曾两次漂移——终稿 vs 轨迹、error 收束丢轨迹——
手写投影追不平文件投影是结构性双事实源，退役）。没有平行的「持久化消息类型」：写下去的行就是全部对话事实。

**S2 视角正确性：存储记话语事实，角色由回放按读者赋予。**
落盘行是**读者无关的中性事实**（词汇 v2，§2.2）：`role` 记消费通道（一切真实发言 = `agent`），`agent_id` 记说话人端点。
任何读者回放同一桶时由投影赋予角色：`agent_id === viewer → assistant`，其余 → `user`。
role 是 chat 模型最强的身份条件，视角错乱直接污染第一人称连续性——存储层永不烘死视角（写入侧不猜读者是谁）。

**S3 字节等价：进程内上下文 ≡ 文件派生（由构造保证）。**
同一读者、同一桶，进程内每 run 派生的上下文与重启后从文件重派生的视图**逐字节一致**——因为它们走**同一条派生路径**
（`session.history` → `records()` → 文件），不存在第二套投影代码。历史上增量视图时代此等价靠 golden 对拍两套实现维持，
两次漂移事故（2026-09-05 / 2026-09-23）证明不可靠；现等价由构造成立，对拍退化为回归锁定。

**S4 前缀稳定是一等架构约束。**
KV 缓存命中本身不是目标函数——**成本与 TTFT 才是**。每个 LLM 请求的前缀 = `[system][tool schema][history]`；
理想不变量是**每步请求 = 上一步的字节级前缀 + 纯追加后缀**，服务端自动前缀缓存除尾部全命中。
任何回放/注入相关代码必须能回答「我对请求前缀做了什么」（KV Cache effect 声明纪律：None / Append-only / Prefix-stable / invalidate-from-X）。

**S5 显式 replace：唯一的前缀破坏者。**
归档（对桶/独立）、群本体轮转、快照重拍（独立会话 system 前缀）、版本升级迁移是仅有的允许改变前缀的操作：
显式、低频、可审计，且触发视图重派生。除此之外一切对会话流的操作都是追加。

会话形态总览（一切按 `conversationId` 寻址，三种键形态）：

| 形态 | conversationId | 读者 | 事实源 |
|---|---|---|---|
| Agent 对会话 | `pairKey(a, b)`（`[a,b].sort().join('~')`）：直答 `viewer~agent`、委托 `a~b`、自会话 `a~a`（对角线，机制触发） | 桶内每个真实 Agent 各自独立 | `<root>/sessions/<convId>/messages.jsonl` |
| 独立会话 | `sid`（singles 名册消歧） | 引用的单个 Agent（会话级可换） | 同上（上架到 `sessions/singles/<ws|ungrouped>/<sid>/`） |
| 群组会话 | `gid`（禁 `~`） | 本体 = 真实发言流；每个成员另有**成员私有转录流** `gid~member` | 本体 `<root>/sessions/groups/<gid>/messages.jsonl`（仅真实发言）+ 成员流 `<root>/sessions/<gid>~<member>/`（§6.1） |

---

## 2. 消息定义（现状）

四层词汇，各司其职：

```
LlmMessage        传输/回放层（ac-llm owning）：进 provider 请求与 history 的形状
SessionRecord     持久层（ac-session owning）：messages.jsonl 的一行
SessionStepRecord 持久层内嵌：agent（回复）行的 ReAct 步记录
判别行（type 键）  持久层内嵌：非消息行——session-header / journal-step / journal-inject / tool-result / run-settled
```

### 2.1 LlmMessage（ac-llm owning）

`{ role, content, name?, tool_call_id?, attachments? }`，role ∈ `system | user | assistant | tool`。
`name` 是可选的说话人标注——回放产物带 `name`（由存储行 `agent_id` 投影而来，§2.6，**由回放层统一保证，不依赖调用方记得带**）。
`attachments`（image/video/file 引用）随行回放，base64 物化收敛在 provider 适配层。
（cr-1278：V3 重写期该旁路曾整段丢失——deliver / UserStub / 壳侧入站行 / 账本行 / fold 回放五处已补齐，回归锁 `packages/ac-ledger/tests/cr1278-attachments.test.ts` + `ac-shell-conversation/tests/service.test.ts`。）

### 2.2 SessionRecord（持久行）

**存储词汇 v2 三轴**（2026-09-18 收口，取代中性格式 v1 的「role 载语义类别 + source 复读」写法；规范出处 `skill-injection-and-storage-vocab.md` §2）：

- **`role` = 消费通道（封闭词汇，读者无关）**：`agent`（真实发言）/ `context`（上下文材料——LLM 回放 user 语义位，UI 按 source/label 呈现）；
  `system`/`tool` 预留（概要经 `summary.md`、轨迹展开是回放投影非存储）；`event`/`error` 为**存量旧词**（读侧回放等价，迁移后绝迹）；
  `user`/`assistant` 为旧 baked 格式兼容词（无头文件宽容读，§2.7）。
- **`source`（context 行携带）= UI 决策词（开放词汇）**：`event`（分隔符）/ `error`（红色语义）/ `skill`（技能注入 label 条）等。
- **`label`（可选）= UI 文案**，缺省按 `source` 回落（后台事件 / 运行错误）。

| 字段 | 语义 | 备注 |
|---|---|---|
| `role` | 现行 `LedgerRole = 'agent' \| 'context'`（`packages/ac-ledger/src/records.ts`）；`system`/`tool` 属 `LlmMessage` 层；`error`/`event`/`user`/`assistant` 仅存量读兼容 | 消费通道（词汇 v2 三轴，见上） |
| `agent_id?` | 说话人端点 id | **完备归属标记**（`agent` 行必有；viewer/人类/Agent 端点同词汇——端点对等贯穿到存储层）；取代旧 `name` |
| `name?` | 旧 baked 格式说话人标注 | 仅读取兼容，新写不再产生 |
| `content` | 正文 | 工具参数/结果存原始 JSON 串（不二次编码） |
| `message_id` | 幂等固化 id（`msg-<ts>-<rand>`） | 同一消息对象重复入队产出同一 id 行；归档二次去重锚 |
| `timestamp` | 行时刻（epoch ms，cr-1589——存量 ISO 串经 `scripts/migrate-ledger-time-keys.mjs`〔cr-1590〕一次性迁移） | 读面排序事实键（送达时刻 `deliveredAt` 优先）/热力窗/审计数据源；账本时刻词汇表单源 = [ledger-time-key-unification-plan](ledger-time-key-unification-plan.md) §二 |
| `source` / `label` | context 行的呈现决策词与文案 | 见三轴 |
| `reasoning_content?` | 整轮思维链（各步 reasoning 拼接） | `agent`（回复）行；刷新后恢复折叠栏 |
| `steps?` | `SessionStepRecord[]` | `agent`（回复）行；持久层全量落账，跨 run 回放经 `session.replayTrajectory` 开关按投影展开（§2.6） |
| `seq?` | 文件内单调序号 | writer 按文件分配；崩溃/丢行检测 + 归档二次去重序号锚 |
| `partial?` | 步级部分行标记（**仅读侧投影，不落盘**） | 现行 `LedgerRow` 无此字段；partial 语义由 journal 活投影与物化段行的 `steps` 呈现给出（`echoSeq` / `injected` 两键已随 cr-697 退役，全仓零命中） |
| `run?` | run 关联键 | 切段后同 run 可有多条段行（注入行是切分点） |
| `injectionId?` / `injectSource?` | 注入行身份快照（cr-707） | 注入行随 journal 落盘携带，宿主 `session/history` 读面投影为 context 行 |
| `requestId?`（注入行） | 信封关联键（cr-739 不变量） | 再现某入站消息的行必携带该消息的 requestId；`session/history` 消费此键做跨域关联——busy-steer 注入行与 viewer 域同键 user 行同现时只呈现用户卡（注入卡不投），机制注入不受影响 |
| `attachments?` | 多模态附件引用（`LedgerAttachment`，与 `ac-llm` 的 `LlmAttachment` 结构同形） | 只存引用（几十字节），UI 刷新后恢复附件 chips；入站发言行与 busy-steer 注入行均携带（cr-1278），存量行缺席 = 无附件 |

### 2.3 判别行（type 键：非消息行，同 `session-header` 机制）

writer/读侧以 `"type":"…"` 前缀判定，避免全量 JSON.parse；旧版本读到未知 type → 安全忽略（前向兼容）。

| 判别行 | 落点 | 语义 |
|---|---|---|
| `session-header` | `messages.jsonl` 首行 | `{type, version:1, createdAt}`——**version:1 即中性格式**（词汇 v2 是读侧词表扩展，不升版本号）；无头文件 = 旧 baked 格式宽容读 |
| `journal-step` | `journal/partials.jsonl` | 一个已完成的步（工具步 result:null 由补行携带；`agentId` 为活投影归属源）——行序 = 模型消息数组实际序 |
| `journal-inject` | `journal/partials.jsonl` | 注入消息按**消费点真序**落（steer / 事件 / 技能 context）；`ts` 快照注入时刻（v1 journal 载体自有键——非账本行键，cr-1589 不动；归一化进 SessionEvent 时映射 `timestamp`），settlement 提升时还原；cr-707 起另带 `label`/`injectionId`/`injectSource` |
| `journal-tool-result` | `journal/partials.jsonl` | 工具终值补记（含 `subcall`/`name`/`arguments` 平铺——**无独立 `subcalls.jsonl`**）；读侧按 `(run, tool_call_id)` 覆盖到 `result:null` 的部分行/关闭行 |
| `journal-settled` | `journal/partials.jsonl` | 本 run 收束的轻量提交标记（含 `interrupted` 等终态）；settlement 后与该 run 其余 journal 行一并剔除——**不在 messages.jsonl** |
| ~~`steer-stash`~~ | — | 已退役：busy 投递由壳侧 inbox durable（`agents/<id>/inbox`）+ `conversation/queue*` 承担（旧 `ac-conversation` 实现不在行集） |

### 2.4 SessionStepRecord（`agent` 行的 steps[] 成员）

`{ id?, name?, arguments: 原始 JSON 串, result: ToolResult | null, content?, reasoning?/thinking? 等 }`——每步含正文/思考与工具调用对。
`history()` 的 LLM 回放只在 `replayTrajectory=true` 且 `agent_id === viewer` 时消费本字段（§2.6）；records/UI 展示始终消费。

> **步末计量随末相位行携带（cr-1489）**：步级 `usage` / `elapsedMs` / `aborted` / `textMs` 由写侧（`ac-ledger` `service.journalStep` 的 `Object.assign(last, meter)`）挂在**步内末相位行**上——纯工具步、以及「正文先于工具调用」的步，末行都是 `step/tool-call`。故读侧（`ac-ledger-core` `v2RowToEvent` + `placeEvent`）必须对 `reasoning` / `content` / `tool-call` **三词同等**收 `meters`、三词同等在 `phaseRow` 回写：只认前两词 = 步计量整步丢失（步数/token 归零，而工具调用数走事件流仍有值——「三个 0 配一个 32」）。
>
> 消费方口径（cr-1489 一并收口）：步 `usage.prompt` 是**该次调用的上下文长度**（每步递增），不是步增量——跨步求和会得到 8 百万级的假数。需要「本 run token」时取**末步** `usage`（`total ?? prompt+completion`，与 `run-end.usage.total` 同口径）；计量未见则显式报「未知」而非 0。

> **步内相位序必落盘（cr-946）**：`textBeforeTools`（true = 本步正文分片先于工具调用到达）随步落 journal 与物化段行——前端「正文 / 工具卡」相对渲染序的唯一契约。直播期由前端按 delta 先见序自判，历史回放/刷新/收束重拉只能读落盘值：**丢掉该字段 = 所有「先口述再调工具」的步在重放后正文与工具卡对调**（cr-804 修后曾在账本层被整体回退）。

### 2.5 入账规则（谁写什么行）

`source`（信封触发来源）是唯一的类别判据，忙（`conversation/steered`）/闲（`router/message-received`）两条入账路径同形：

| 投递形态 | 落盘行 | 说明 |
|---|---|---|
| 真实发言（入站 / 回复 / steer 注入 / 私信） | `role:'agent'` + `agent_id=说话人端点` | 视角无关；回复附 `reasoning_content` 与 `steps[]`；中断/空回复不入账 |
| 机制触发（`source='event'`） | `role:'context'` + `source:'event'` + `agent_id=目标自身` | UI 渲染事件分隔符；LLM 回放按 user 喂回；**hint 视点过滤**：投递目标非 viewer 的 context 行不进该读者回放 |
| 技能/材料注入 | `role:'context'` + `source:'skill'` 等 + `label` | 正文即语义（不折叠）；落位 = 正文进入消息数组的位置（§6 注） |
| run 错误收束（`finish='error'`） | `role:'context'` + `source:'error'` | v2 前是 `role:'error'` 一等行（D12，见 §10）；LLM 回放按 **user** 喂回（不采纳 src 的 `error→tool` 映射——无 tool_call_id 配对的 tool 行有被拒风险） |
| 机制标记 run（`meta[ARCHIVE_REVIEW_META]` / `GROUP_HINT_META`） | **不入账** | 机制产物非会话事实（三消费方：session 不入账 / usage 不记账 / conversation 不进视图） |
> **error 行读面透传（cr-807）**：error 收束行落 agent 域账本（settle 终稿行后），不派生 viewer 行（空终稿 run 的 viewer 派生缺席语义不变）；session/history 读面在 steps 盲区投影段从 agent 域行面直读透传为 role:'error' 行（渲染序：该 run 轨迹 → 红条）——错误文案从瞬态帧升级为持久可见。

> **壳侧合成催办信 = 机制行（cr-946）**：信封带 `payload.mechanism` 时（现行唯一来源：restart_shell 兑现后新壳注入的「已重启」续跑通知）按上表「机制触发」行落账（`context+event`、`agent_id=目标自身`）——它仍开续跑 run、LLM 回放按 user 喂回，但**不是会话发言**：投成发言行会让 viewer 投影对它恒盲（派生器只派生 agent 域自著行），读面因此丢掉两段 run 之间的轮边界（相邻 run 被并成一轮、前一段终稿降级成链内中间步而整段消失）。读面不再兼容 legacy 形态（cr-946 前按发言行落账、`requestId` 前缀 `restarted-*` 的行）——cr-1309 一次性归一后盘上恒为 context+event 词形（normalize-restarted-rows.mjs；判别分支已退役）。

### 2.6 回放投影（视角变换，纯函数 `projectRecord`）

存储中性（role 记消费通道、agent_id 记归属）⇒ **角色完全由回放投影赋予**——变换不是「纠正」写入视角，而是从头构建读者视角，对任何桶形态统一：

`session.history(conversationId, { viewer })` —— viewer 是**读者端点 id**（回 Agent 的那个 Agent；审计/原始行走 `records()`）：

```
role='agent' && agent_id === viewer  → assistant  （我自己说的话）
role='agent' && 其他                 → user       （别人说的，无论对方是谁）
role='context' | 'event' | 'error'   → user       （机制提示/错误的 LLM 语义位，source 无关）
role='system'                        → system     （直通，不参与变换）
产物行 = { role, content, name: agent_id, attachments? }（wire 形；name 供多方会话说话人区分与 UI 渲染——确定性派生，不影响前缀稳定）
```

投影管线的其余现状（全在 `history()` 内，读侧单源）：

- **viewer 缺省 = 匿名读者**：中性行一律 user（无法判定自他，审计/矩阵只读视角用）；旧 baked 行按原 role 直通。
- **轨迹展开（`replayTrajectory`）**：`true`（**缺省**，2026-09-03 缺省翻转——质量优先；原缺省 false 是成本优先取舍，文档旧稿误记为 2026-09-23，以源码/测试头注为准）时，
  仅 `agent_id === viewer` 的回复行按 `steps[]` 全量物化（每步 assistant(tool_calls?) + 配对 tool 行 → 终 assistant(content)；reasoning 中立键随步回放——M4「不回传」裁决 cr-1975 撤销：保留式思考 + 缓存实测）；
  `false` = 对话级（工具中间态只服务 UI 展示与审计）。翻转 = 该会话回放形状的**显式 replace**（一次性全量失效）。
- **事件行折叠（`settings.session.eventReplay='journal'`）**：仅对角线自会话桶（`conversationId = viewer~viewer`）把旧 context+source:'event' 行折叠为一条计数摘要，
  保留最近 `eventJournalKeep`（缺省 6）条原文——治定时器自唤醒导致的机制行无限堆积（存量 records/UI 不动，只作用于 LLM 回放）。
- **部分行回放闸门**：run 未收束残留的 partial 行，工具结果补记齐全则视同普通 steps 行回放（中断 run 已见前缀**字节保真**，provider KV 命中 + 完成步记忆）；
  不齐（工具执行中进程死亡）→ 跳过（悬空 tool_calls 破坏 provider 消息序）；陈年 partial 由 `migrations.ts` 同源闸门判定（cr-44）。
- **空 content 的 agent 行**（内容全在 steps：中断/max-steps 收束）在无轨迹展开时跳过——回放层面与「不入账」语义一致。
- **回放对账**（2026-09-20 断网事故复盘）：run 首轮采基线，`history()` 相对基线骤缩/为空即告警（历史丢失信号，按会话 10 分钟去重）。

**兼容路径（迁移期）**：无 `agent_id` 的旧 baked 行按 `name===viewer→assistant`、其余→user、event→user 变换——user⇄x 直答桶保持零回归；assistant 行缺 name 时归属回落 conversationId（singles 旧行）。

### 2.7 版本治理与迁移

- **版本锚点**：`data/meta.json` 的 `dataVersion`（首启从 `.initialized` 推断 v0）；文件级锚点 = `session-header version:1`。
- **迁移集 v1**（纯库 `ac-migration-core`：注册表 + 执行器，按序/幂等/断点续跑；位置 = `ac-app/boot.ts` 运行锁后、行装载前；
  失败即拒绝启动；迁移前经 `ac-backup-core` 直调强制打快照——**append-only 历史的唯一重写通道，仅此一条**）：
  - `M-role-v2`：`event → context+source:event`、`error → context+source:error`；
  - `M-subcall`：主文件 `"subcall":true` 的 tool-result 行剥离 → 同目录 `subcalls.jsonl`（行序保持、seq 续起）；
  - `M-partials-split`：主文件 partial 行 + 模型直调补行 → `partials.jsonl`。
- 未知 `version` 留 fail-loud 口子（宁可拒绝也不误读），无头文件按宽容读（个人数据宁可部分可用）。

---

## 3. 落盘格式

### 3.1 目录布局（数据根 = 启动文件夹，`AGENTCHAT_DATA_ROOT`）

```
<root>/
├── agents/<agentId>/sessions/<uuid>/messages.jsonl   会话定稿流（append-only 事实源；段行/注入行物化 + 终稿行）
│                                   journal/partials.jsonl   run 台账（步行/注入行/直调补行——收束即清）
│                                   subcalls.jsonl  子调用永久档案（cr-803）
│                                   summary.md       概要（compact 产物）
│                                   history_N.jsonl  归档分段（N 递增）
├── sessions/<uuid>/inbox/                            壳侧 durable 投递（next-step / next-turn 队列；会话级，cr-1080 conv-scope 批改——旧 agent 级 `agents/<id>/inbox` 已退役）
├── meta/sessions/<sid>.json                          独立会话元数据（singles 行 owning；cr-973 自 viewer 树迁出；cr-1100 词汇锁——裸 <sid>.json 单一形态，会话级产物勿再寄居）
├── meta/prefix-snapshots/<sid>.json                  singles system 前缀快照（cr-888；cr-1100 自 meta/sessions/ 分居——寄居文件被 listIds 通配误收成幻影会话）
├── meta/sessions/.singles-registry.json              singles 清单注册表（cr-869；cr-973 迁出）
├── viewer/sessions/                                  （cr-998 退役——纯投影存量树可整删，读面不再回看）
├── groups/<gid>/group.json                           群成员表（原子写）；**无群本体消息流**——读面 = 成员流合并（cr-576）
├── agents/<member>/sessions/<gid>~<member>/          群成员私有转录流（cr-4，标准 session 桶）
├── index/session-index.db                            会话源文件指针索引（SQLite WAL 纯缓存，cr-973——只指真源零语义，可全量重建）
├── archive/<convId>/…                                全量备份域归档（ac-backup 消费）
└── usage/usage-<date>.jsonl                          用量审计流水（cache hit/miss 在此；KV 走势数据源）
```

> cr-726（2026-10-27）校正：本树已按 `ac-ledger` per-agent 账本语义重绘（cr-697/698；
> cr-803 起 `subcalls.jsonl` 以独立档案形态回归——见 §3.2）。
> **cr-973（2026-11-09，cr-972 第一刀）**：viewer 物化账本停写——user 终稿层 =
> agent 域账本读时投影（`ac-ledger projectUserReplay`）；singles 身份/元数据/注册表/
> 前缀快照迁 `meta/sessions/`；新增 `index/` 指针索引（`ac-session-index` 行，
> 读面指纹短路 + subcall 定位 seek；行摘除 = 读面回落全扫，行为等价）。
> **cr-998（2026-11-10）**：viewer 兼容窗全退役——存量直读窗（projectUserReplay）/
> meta 旧路径窗（session.json、prefix-snapshot viewer 寄居位）/目录枚举窗
> （conversationDirs、session-index、singles listIds）删除；数据根已一次性物理
> 迁移（session.json 5 + prefix-snapshot 29 → meta/）。
> 存储全面事件化（Phase 2）见 `docs/design/archive/session/session-event-log-unification-plan.md`（cr-972）。
> 旧形态（`<root>/sessions/<convId>/` 全局桶、`sessions/singles/` 上架、
> `conversation/steer-stash-*`、`prefix-snapshot.json`）均已退役或未见实现——
> 其中前缀快照见疑点清单（Note 归档根 docs-review-2026-10-27）。

会话键校验：`conversationId` 禁路径分隔/遍历字符与 `~`（群 id）——文件名即键，无 `chat~lo~hi` 排序魔法、无 `group~` 前缀判别（规约 2）。

### 3.2 单文件事件日志（cr-974 / cr-972 第二刀；v1 三文件存量读兼容——写面 cr-998 退役）

**v2 现行形态**：`messages.jsonl` 头行 `{type:'session-header', version:2, participants, kind}`，是会话唯一事件日志。头行字段各管一维（cr-1377）：

| 字段 | 维度 | 词表 / 来源 |
|---|---|---|
| `participants` | 对端身份（名册） | `registry.register` 首见 `[sender, to]` |
| `kind` | 会话基数 | `self`（名册去重 1 人：`a~a` 自会话 / `uuid[C,C]` 短任务）/ `private`（双端）/ `multi`（群地址 `g-<gid>`）——单源 `ac-ledger-core ledgerKindOf(participants, key)`，判据从键面/sender 移到名册；群成员流 `<gid>~<member>` 键面不可辨、名册恒 `[member,user]`，写方 groups-row 直给 `multi` |
| run origin | 本轮为何触发 | `run-end` 行 / `settleRun`——direct/timer/archive/goal…（RunOrigin 全词表；cr-1889：缺席盖 mechanism 不猜 viewer） |
| `session.json.origin` | 会话为何存在 | 壳侧 `sessions/<uuid>/session.json`，**只固化会话来由** `direct/task/subagent/inbound`（`ac-agents sessionOriginOf` 归一——存量 `viewer` 读侧同 direct、写侧只写 direct，cr-1889 改词；cr-1403 起 inbound 入词）——本轮来由描述 run 不描述 session，机制轮首信不写。固化入口按信封类型分（cr-1765）：话语信封读 `payload.meta.origin`；事件信封的本体 origin **只有 `inbound` 算会话来由**（判定会话因外部 IM 而存在），其余事件词恒为本轮来由——白名单挡不住机制词撞面（`'subagent'` 回执曾把发起会话钉成任务身份，cr-1765 修订 cr-1578 词面为 `'job'`） |

存量头的 `user/agent/group/agent-pair/subagent` 为历史开放词汇，读面归一、文件不迁移
（append-only，零重写；`compact` 归档回收 = S5 白名单唯一重写许可）。

> **用户会话判据（cr-1534）**：uuid 键三态同形（用户 singles / 子 Agent 任务 / Agent 间任务），viewer 面问「这是不是用户的会话」一律看名册——`participants` 含 `user`（`ac-ledger sessionHasUser`：只读头行、user 收信镜像域不计）。消费面同源：`singles/list` 分向、未读 uuid 轴门控、运行跟踪 single 跳转。宿主 `meta/sessions` 的 `origin` 是登记面缓存（`singles/create|fork` 显式 `user`、`session.register` 显式 `agent:<id>`），缺席按名册解析（子 Agent 会话无 meta；cr-1368 前的任务会话 meta 无 origin）。此前「meta 缺 origin 即 user 收编」把后两类并进了用户会话列表。

事件判别行族：

| type | 定位 | 备注 |
|---|---|---|
| `message` | 发言行（终稿/入站/通知——role/agent_id/content 保留 v1 字段面） | 兼 v1 role 行混读 |
| `context` | 材料/通知/错误行（source 词表沿用 event/error/inject-源/直落源） | cr-888/807/959 语义不变 |
| `step/reasoning`·`step/content` | 步内相位行（run/step/stepId/text；步末计量随末行） | **D-2**：行序即步内序——cr-946 textBeforeTools 写面退役（读面按事件序推导） |
| `step/tool-call` / `step/tool-call-result` | 调用对（结果补行按 toolCallId 合并；**subcall 全文内联**——D-1 推翻 cr-803 分流） | subcalls.jsonl 存量读兼容 |
| `inject` | 注入行（cr-707 全字段快照） | 落位即消费点真序 |
| `run-end` | run 终态标记（completed/interrupted/error；usage/model/provider/runMs 随行——`model` 是请求模型名、`provider` 是路由器解析到的实际执行方，cr-1775） | **落账即 durable**——回放闸门锚（E-2 根治形态） |
| `compaction/start·summary·end` | 压缩事件（§3.4） | shadowed 前缀语义边界 |

> **时刻键（cr-1589）**：上表全部行族（`message` / `context` 与 v1 role 行在内）的时刻键统一为 `timestamp: number`（epoch ms）——轨迹行原 `ts` 键退役；入站/出站/终稿行继承信封 `sentAt` 直赋（不再 ISO 往返）。非行键例外（不动）：`session-header.createdAt`（ISO）、压缩边界 `endTs`、步投影嵌套 `steps[].ts`（与直播步帧 / wire `PSessionStep` 同形）、时长词 `*Ms`。读面在归一化边界（`v2RowToEvent` / `domainFactsOf` 的 `msOf`）统一为有限数——缺时刻的早期裸行归 0。词汇表单源与裁决：[ledger-time-key-unification-plan](ledger-time-key-unification-plan.md)。

未知 `type` 安全忽略（前向兼容）。**停写**：`journal/partials.jsonl`（run 台账由相位行承载）
与 `subcalls.jsonl`（D-1 内联）；两文件存量由归一化层（`events-v2.ts`）折成同构事实——
journal-step 按相位标注拆行、journal-settled → run-end、段行聚合轨迹按物化文件序（`aggOrder`）。

**settlement（cr-974 起）**：壳收束 → `settle()` = 终稿 `message` 行 +（error 时）`context/error`
行 + `run-end` 行（一个串行队列切片）——**无段行物化、无 journal 剔除**。崩溃闭合 =
**读方配平**（D-3）：未闭合 run（有相位/注入事实、无 run-end）由 fold 投影层合成
interrupted（webui partial 态），不回写日志；`settleOrphan`/`recoverOrphanRuns` 退役。

**历史形态（裁决存档）**：cr-697/698 两阶段物化（段行/注入行物化 → journal 剔除 →
孤儿收口）与 2026-09-20 三文件分工（messages/partials/subcalls）由上表取代——
当年「变体乙写侧切分三缺陷」（终值误清/时点无保证/归位歧义）源自物化而非 journal
本身，单文件 + 判别行 + 索引回避其根源。

| 文件 | 定位 | 生命周期 |
|---|---|---|
| `messages.jsonl` | ~~会话定稿流~~ → **v2 起为唯一事件日志**（§3.2 上表） | append-only，零死重 |
| `journal/partials.jsonl` | ~~run 台账~~ → **cr-974 停写**（相位行入主日志；存量读兼容——归一化拆行） | 收束即清语义随物化退役 |
| `subcalls.jsonl` | ~~子调用永久档案（cr-803）~~ → **cr-974 停写**（D-1 内联主日志 + 索引定位；存量读兼容） | append-only 永久（存量） |

**原「为什么拆三文件」论证（保留为裁决史）**：变体乙（写侧 run 切分）首版实测暴露三缺陷——关闭行终值被误清理、关闭行落盘时点无法保证工具完成、同毫秒 timestamp 归位歧义；解法 = partials 独立成文件 + vacuum 退役。cr-697 后 `echoSeq` 归位锚随「读侧重建」一并退役。

**settlement（历史形态——cr-974 停用）**：壳 conversation 收束 → `settle()` → `materialize()`（段行 + 注入行，各带原 ts，append 到 `messages.jsonl`）→ 终稿行 → `journal-settled`（写 journal）→ `pruneJournal()`（剔除该 run 的 journal 行）。
崩溃窗口由壳 boot 的 `settleOrphan()`（`recoverJournal` 幂等）收口——补 `journal-settled(interrupted)`。cr-974 起 = 终稿 + run-end 两行落账；崩溃闭合改读方配平（§3.2）。

### 3.3 写入语义（writer 队列）

- 按文件串行（单写者假设：`ac-ledger` 是账本文件唯一写口）；messages 与 journal 各有独立队列；
- WeakSet 引用幂等：同一消息对象对同一会话只落盘一次；
- 幂等固化：入队时铸造 `message_id`/`timestamp` 并**固化到消息对象**（重复投递至少产出同 id 行）；
- append + fsync 批量写；quiescence barrier；失败批次保序回队首；
- **fail-closed checkpoint**：`tool/before-execute` 按执行身份 `call.conversationId` 定向 flush（M11），落盘失败则 veto 工具执行——入站消息与 journal 先于工具副作用 durable；
- 卸载收尾 `flushAll()`（优雅关闭）。

### 3.4 概要与重建（replace 的落盘面；cr-1189 压缩 V3 已实施）

> **cr-1189/cr-1190（2026-11-21）压缩 V3 已实施**（取代 V2 的驱动面与提交面，P1/P2/P4 骨架不动）：整理轮 = **会话内注入行 + 普通 deliver run**（reviewRun 机制面整体退役——隐藏查表/settleMechanismFor 消费面随退，压缩轮在会话流可见）；总结提交 = **session_digest 工具参数**（结构化提交零格式门槛；无提交不压缩 = 合法态）；摘要全文住 **archive-summary 注入行**（单一事实源——compaction 事件只做边界 + stats，不带 summary 字段；回放头随 fold 单源置首）；触发检测 = **机制注册式**（registerTrigger——token 阈值缺省，可扩展 run-count 等场景）。设计全文与实施注记见 [compaction-v3-injection.md](compaction-v3-injection.md)。
>
> cr-1160（2026-11-20）V2 遗产仍在场的部分：逻辑压缩 = **compaction 单事件**（边界 + stats——`compaction/*` 旧三连读侧归并，存量零迁移）；边界 = 多轮叠加 + `rowShadowedBy` 三级裁决谓词（时刻放行前置 → seq 位置维 → ts 时刻维 → 文件位置维）；session-index 增 generation/est_tokens/compactions 面（`activeContextTokens` 活跃代合计 = 阈值/仪表直读，三口径收敛）；物理回收与逻辑压缩解耦（shadowed 估算超 keep 水位 × 2 才搬段）。V2 全文见 [compaction-v2-redesign.md](compaction-v2-redesign.md)（已被 V3 部分取代）。

- `compact({summary, keep})`：flush → tmp+rename 原子重写消息流（Windows 主场，不做硬链接发布）→ 旧队列作废；
  **cr-974 压缩事件化 → cr-1160 单事件化**：v2 会话摘要全文进 `compaction` 单事件行（`summary.md` 停写——v1 存量读兼容），fold 三态（current / shadowed〔被任一压缩代边界覆盖，仍在日志〕/ log-only〔机制行〕）——LLM 回放 = 最新可用摘要置首（本代缺概要回落上一代）+ 全部边界外行；物理回收与逻辑压缩解耦（cr-1160：shadowed 估算超回收阈才搬段——S5 白名单唯一重写许可不变）；
- `deleteMessage` / `truncateAfter`（行内编辑语义）同款原子重写；
- 归档分段（ac-archive-core：`message_id` 去重 + 尾部水位截断不拆工具对）写 `history_N.jsonl`，会话流由 compact 重建为尾部 keep；
- 群本体轮转：500k token 阈值 → `groups/<gid>/archive/history_N.jsonl` + 机械摘要 `summary_N.md`，本体重建保留尾部 30k（§6.1）。

### 3.5 崩溃语义（现状：step 级 checkpoint 已落地）

原「mid-run 崩溃整轮丢失、已执行工具副作用零痕迹」的落盘弱点**已由 run journal 消解**（2026-09-21 partials 泛化）：

- **步级增量落盘**：`loop/after-step` → `journal-step`（决策先于工具副作用落盘）；`tool/after-execute` → `journal-tool-result` 补行；
- **崩溃闭合**：~~孤儿 journal 由壳 boot 的 `settleOrphan()`（`recoverJournal` 幂等）收口~~——**cr-974 起读方配平（D-3）**：未闭合 run 由 fold 投影层合成 interrupted（webui partial 态；LLM 回放不含未闭合 run——续跑归 resume 面），日志允许存在未闭合区间（append-only 不补写）；刷新后历史首屏据相位行恢复思维链/工具卡（宿主 `session/history` 的活投影）；
- **悬空调用合成**：中断 run 中 `result` 为 null 的调用在轨迹展开时合成 tool 行（防 provider 消息序被悬空 tool_calls 破坏）；
- **残留缺口**（显式枚举）：工具执行中进程死亡的步无结果 → 该 run 不进 LLM 回放（只服务 UI）；跨进程崩溃的 steer stash 由启动恢复重投（cr-250）。

### 3.6 明确不做（对 DSH 落盘设计的取舍）

~~SQLite/seek 后端~~（**cr-972 §6 推翻，cr-973 落地**：指针索引 `ac-session-index` 非事实源、只指真源零语义，与当年否决的「SQLite 后端」风险面不同）；投影检查点缓存维持不做（索引只管定位，不做物化检查点——fold 单源纪律）；「未知必需事件拒绝加载」全严格读（选宽容跳过 + 头行 fail-loud 口子）；
zstd 帧串接/硬链接原子发布（Windows 主场，tmp+rename 已够）；chunk 打包压缩（压缩是编码层词汇，不污染 SessionRecord 词表）。

---

## 4. Agent 会话（对桶）

### 4.1 桶模型与信封

一切双端会话都是对桶：`conversationId = pairKey(a, b)`，自会话 = `a~a`（对角线，机制触发统一归此——timer 自唤醒/job 完成，与用户直答桶分离）。
话语信封身份/拓扑分离：`sender` = 发送方端点 id、`source` = 'user'|'agent'|'event' 拓扑词、`conversationId` = 会话键；`hooks[具名]` 不进信封。

> **信封回归纯会话语义（cr-1175 D1，2026-11-20）**：`to` 永远是会话端点；机制/控制/汇报通信
>（restart/usage/title/plugin/grant 等宿主寄居流量）永不走信封——归宿是邮局 socket 的服务帧
> 通道（`svc` 协议位 → HostServiceDesk，见 platform/host-service-channel.md）。
> `user` 是虚拟端点但是真会话参与者（终稿回信是会话语义），不在迁移面。
> receipt 信封（host → agent 的空发言）随 cr-1520 批 E 删除——结构化回执归服务帧 response。

> **话语 vs 事件（cr-1520 信封分形，2026-12-02）**：平台投递有两类，类型层分开——
> **话语 `Envelope`**：某端点对某端点说的（用户发言 / Agent 委托 / 终稿回信 / user 作答迟到回投），
> `sender` 受硬闸（`user` / `@<group>` / agent id；`PostOffice.dispatch` 入口 `validateEnvelope` 拒
> host / event / 含 ~ / 空），可回信（`replyTo ?? sender`）。
> **事件 `EventEnvelope`**：因果机器在某会话里点火（timer / job / goal / archive / inbound 分派 /
> plugin 续跑 / 「已重启」注入 / dream 整理轮 / 迟到通知）——**没有 sender**（它不是谁说的）、
> **没有 replyTo**（`replyTargetOf` 恒 null → 零 postReply）；
> **投递方式 `delivery`（cr-1542，2026-12-03）**：两类信封各带一个三值字段——话语住 `payload.delivery`，
> 事件住本体字段 `delivery`；缺省 `queue`。**steer** = 唤起，活跃 run 的下一个步边界注入（无活跃 run
> 则开新轮，落空转队列）；**queue** = 唤起，本轮收束后的新 run（turnQueue 条目，QueueDock 可拔出 / 删）；
> **silent** = 不唤起，只落账（话语落发言行 / 事件落 context 行），下次任意 run 复读。取代话语侧
> `lane` + `placement` 两轴与防自激预算 `budget`（后者名存实亡——真实靴带 = replyTargetOf 自回环
> 判定 + completion 标记 + 引导文案）。事件 busy 缺省由 steer 改 queue（timer / job / goal 等独立轮排队，
> 不再被当轮消化——修正非回归）。实施计划：platform/envelope-delivery-plan.md。
> **渲染归位（cr-1565，2026-12-03）**：事件行在前端的结构位置由 delivery 决定——steer / queue 是唤起，
> 行 = 轮首，投为**事件分隔行**（轮边界如实）；silent 是便签，**挂轮成卡**不拆轮。事件入站 context 行随行落账
> `delivery` + `origin`（出站回显行同形）；steer 忙路径注入的 journal inject 行 `injectSource = origin`（卡 kind）。
> 矩阵与杠杆见 platform/envelope-delivery-plan.md §1.4。
> 判别 = `origin` 在场且 `sender` 缺席（`isEventEnvelope` 单源）。消费面（壳 `receiveEnvelope`）
> 按类型分流：事件落 context+event 行（无说话人）、`source='event'` + `origin` 直通 `LoopRunRequest`、
> inbox 恒 durable、名册 `[agentId, to]`。此前机制信往 `sender` 塞词（host / event / 凑对端 / 凑 target）
> 是伪造族根因（cr-1177 / 1244 / 1441 / 1517 / 1518 事故谱）——类型分离后无槽可塞。
> 发信面：走 `conversation.deliver(..., { origin })` 的点由壳合成事件信封；直投邮局的点用 `makeEventEnvelope`。
> 实施计划与核实记录：platform/envelope-dichotomy-plan.md。
串行化门 handle = `runAddress(agent, conversationId)`：同一会话同一 Agent 至多一个 run；忙时按 delivery 分流——steer 注入 / queue 链跑（silent 不进门）。

> **投递幂等与 durable steer（cr-250，2026-10-05）**：`deliver` 带 `requestId` 时按下沉水位短路（`.deliver-seen.json` FIFO 200 跨重启，deduped outcome——多端重试不重复入账）；
> busy steer stash **即落盘**（`steer-stash-*.jsonl` + fsync），消费/drop/兜底三清理点剔行，启动恢复重投（经标准 deliver，失败回落留痕；机制标记/event 行跳过）。
> **cr-726 校正**：现行壳侧 durable 投递已改走 inbox（`agents/<id>/inbox`）与 `conversation/queue*`，
> `steer-stash` 只活在旧 `ac-conversation` 实现（不在 61 行行集内）；`.deliver-seen.json` 同属旧面。
>
> **timer 会话维度增量（2026-09-26）**：条目带 `conversationId`（timer 工具 set 时从执行身份烘焙）时触发回投该会话桶（sid / 对桶 / 群 id 皆可）；
> 缺省保持自会话对角线语义。目标会话消亡（独立会话归档/移除、群解散）→ 跳过本轮不计数。
> cr-1520 起唤醒信是事件信封（`origin:'timer'`，无 sender——此前按「user 在键内用 user、否则凑 target」分派）：
> user⇄agent 会话上的定时唤醒不再 postReply 到 user 域，结果仍落 agent 域账本（会话视图并读两域）。

### 4.2 上下文视图 = 每 run 从文件重派生

**现行为（2026-09-23 增量层退役）**：`startRun` 每 run 无条件经 `session.history(conv, { viewer })` 从文件重派生（链跑轮间亦然——群 blindspot/D11 语义由构造保持）；
归档/轮转后无需任何失效标记（下轮派生自然反映）。调用方显式种子与群 `historyFor` 优先路径保留。

> **被取代的方案（历史裁决，勿恢复）**：曾设计「router 事件投影驱动 + 进程内增量视图 + `archive/completed` stale 标记」的懒重派生形态。
> 退役理由：手写投影必须永远追平文件投影，两起同构漂移（2026-09-05 终稿 vs 轨迹、2026-09-23 error 收束丢轨迹致断网续聊失忆）证明该结构性双事实源不可维护。

### 4.3 回放与消费方

`history(conv, { viewer })` 是唯一回放边界；调用方全部传 viewer = 目标 Agent：
collab-tools `send_agent`（委托桶）、timer（自会话桶）、web-api（直答桶/独立会话）、**ac-archive 整理 run**（同桶播种，「你与 X 的会话」提示词天然是整理 Agent 视角）。
整理 run 的缓存复用：整理提示词 = agent system + `history(conv, {viewer})` 逐字回放 + 尾部整理指令——结构上前缀全命中。

### 4.4 system 抖动的现状（cr-4 后已大幅收敛）

请求前缀的易变件现状：

- **datetime**（cr-1182）：全形态不进 system——每 run 至多一条时间行走 before-run 注入落消息流（距本会话内 agent 最后回复 ≥1h 注时间行+距上次回复间隔〔cr-2110：基准按会话键记入 `.reply-anchor.json`——per-agent 单值取 max 会让他会话回复串扰本会话，误报 / 漏注双向〕，否则同会话本小时首条注时间行〔cr-1863：带 HH:MM、小时桶幂等——带时刻后日幂等会让模型手里的「当前时间」陈旧整个自然日〕；落账回放，KV 零失效）；DATETIME 段已退役，system 侧零日期；
- **singles system 整体**（cr-888）：首 run 物化 `prefix-snapshot.json`（段数组 + 指纹），跨 run 跨重启字节恒定；变化不回写 system——十类清单变化走 ledger context 通知行（§5.2）；
- **memory**：cr-4 起**彻底出 system**——记忆内容走会话流 context 行（checkpoint 快照 + delta 尾部追加，KV 零失效），system 侧只剩恒定静态指引；
- **技能注入**：不再每 run 尾部重付——手势 pre-run 落 context 行、run_code 子调用收束落账（一次落账、跨 run 永久回放，成为前缀的一部分）；
- **归档 rewrite**：显式 replace（§3.4），低频可审计。

失效面 = 单桶、频率 = 归档（日期自 cr-1182 起走消息流，system 不再日翻），实测无系统性低命中（§9.4）；本期接受、后续另议。

---

## 5. 独立会话（singles）

### 5.1 模型：会话 = 引用 + 覆盖，不是拷贝

`meta/sessions/<sid>.json` = Agent 引用（`agentId`）+ 会话级模型覆盖（`model?`）+ 工作区挂载（`workspaceId?`）+ 标题/状态（ac-host-rows singles 行 owning，cr-566）；
消息流归 `ac-ledger`（`conversationId = sid`，规约 2 零新写路径；agent 侧 `agents/<id>/sessions/<sid>/`——cr-998 起唯一域）。规则：**有消息即锁 Agent**（未选 Agent 的空会话经默认预设 `__standard__` 路由）；
空白会话全局唯一（reuse）；模型覆盖随投递信封透传。自动标题：首 run 后 LLM 一句话标题（失败回落首条消息截断）。

### 5.2 system + tools 前缀快照（cr-888 物化已落地；旧轨修订键方案由其取代）

> cr-726 疑点收口：旧轨 `prefix-snapshot.json` 修订键方案随 per-agent 账本换代消失；cr-888 重新定稿并已实施
>（`docs/design/platform/single-system-prompt-materialization-plan.md`——设计定稿 + 实施清单，实施完成后为裁决存档）。
> 现行实现：`ac-shell-conversation/src/prefix-snapshot.ts` + driveRun 对账接线。

singles 是最自包含的形态（无对端 Agent、模型覆盖恒定 = 路由/缓存域恒定），是前缀绝对稳定的最佳试点位。
落点 `meta/prefix-snapshots/<sid>.json`（ac-shell-conversation owning；cr-973 自 viewer 域迁出，cr-1100 自 meta/sessions/ 分居——寄居文件被宿主 listIds 通配误收成幻影会话），快照 = `{ 求值后段数组, settingsFingerprint }`——存**段数组**而非拼好的文本，组装复用 `assembleSystemPrompt` 纯函数（cr-881 段注册制零改动）。四机制：

- **① 物化**（首 run）：全段求值落盘（段数组 + 指纹）；**② diff**（每 run 入口）：指纹对比（§3 键面：provider+model/生效工具名清单/toolMode/browserTier/workspace/tier/elevation/PTC_SDK hash/技能名清单/扩展键；issueSubmit 已随 issue 功能退役 cr-1794），零缓存代价；
- **③ 重算**（仅 provider/model 变化）：全量重组装落盘 + 指纹更新——**唯一快照重写通道，只在缓存域必死时动快照**（换缓存域 = 白纸，无代价）。「配置变了就重拍」被否——那会在缓存仍有效时打断前缀，与物化目的自相矛盾；
- **④ 注入**（十类清单变化）：ledger 落一条 context 通知行（role='context'、source='event'、label=`会话设置变更`、requestId 幂等键）+ 指纹更新。快照正文（人格层）**永不重写**——连「用户主动想刷新人格」也不提供入口（想换人格 = 开新会话）；指纹字段更新 ≠ 重写正文。
- **崩溃顺序**：先落账（await）后更新指纹——落账后崩 → 重复落同内容行（requestId 幂等键收敛冗余，冗余但如实）；反序则漏通知。
- **明确不注入**（裁决存档）：模型切换（③ 重算自明）/ persona / memory / Agent system 编辑（冻结即隔离——通知泄露「你被改过」破坏连续性）/ GUIDELINES 措辞漂移（散文引导无行为先验）/ maxSteps / llmParams / 归档（S5 显式 replace）/ agentId 变化（409 锁定后恒定）。
- **易变件出 system、追加化**：datetime → 全形态走消息流时间行（cr-1182——DATETIME 段退役；存量快照冻结的旧日期行由读面墓碑剔除，cr-1658）；memory → cr-4 起走会话流 context 行（不再进 system，§4.4）。
- 上下文回放/视图与对桶同一套派生路径（sid 桶只是单读者特例）；归档照常走显式 replace。previewSystemPrompt（壳内干跑面）同步读快照——预览 = 真实 run 装配面镜像不破。

---

## 6. 群组会话

### 6.1 本体 + 成员私有转录流（cr-4 现行形态）

| 通道 | 落点 | 内容 |
|---|---|---|
| ~~群本体~~ | **已退役（cr-576）**：现行无群本体消息流；`groups/<gid>/group.json` 只存成员表 | 群 = multicast 地址表；`group/history` = 全成员流合并去重（同 requestId、时间升序） |
| **成员私有转录流** | `agents/<member>/sessions/<gid>~<member>/`（标准 per-agent session 桶） | 每个成员的对话转录：post 按 viewer 投影扇出行 + 该成员 run 的转录（journal/settlement/步级/崩溃恢复/回放/压缩**全套复用**）。键形 `gid~member`（member 恒最右，右起解析无歧义；gid 禁 `~`） |
| 成员表 | `groups/<gid>/group.json`（原子写，ac-host-rows groups 行 owning） | 成员表 + 名称/简介；九 RPC（list/create/delete/join/leave/rename/set-description/send/history） |

- **投递**：`send(gid, from, content)` = post 入本体 → 逐参与者 `conversation.deliver(member, <msg>包装+时间, {sender: from, conversationId: gid})`；handle = `gid~member`（投递方式 **queue 显式**（cr-1560）：idle = 新 run、busy = 排队到本轮收束后合并消费（cr-1543）——每成员流唤醒率 ≤ 1/run 与群消息速率无关，fire-and-forget；cr-1542 前为 busy = steer）；hint 只唤醒不携消息（投影行已入账）；
- **群节奏档位 + 失控档熔断**（cr-1650 → cr-1728 → cr-1731 → cr-1733 → cr-1742 → cr-1847）：群成员 run 在消息数组尾部**按条件**注入三字段面板 `[群聊面板]`（群内活跃度 / 冷却 / 本轮唤醒——不进 900 区，防其后 KV 前缀每 run 失效；**cr-1847 起条件注入**：storm 档恒注，线内档有显式 @ 或用户发言才注，线内档无 @ 且非用户唤醒不注——判据 `shouldInjectPanel` 与熔断闸同源（同一 pulse + tier），面板在场即与会话机行为一致。**cr-1742 起刻度数字不进行文**：计费消耗 / 折合总量 / 本人占比对模型没有可操作性，闸归会话机——`GroupPulse` 的 mineCost / raw 随之删）。**刻度 = 窗内群 token 的计费等效量**——以缓存未命中输入价为 1，命中输入 × `rhythmWeights.cacheHit`（缺省 0.02）、输出 × `rhythmWeights.completion`（缺省 4；deepseek-flash 官方价比例），即 `未命中 + 命中 × 0.02 + 输出 × 4`（词法单源 `ac-core-utils` `billingEquivalentOf` / `groupRhythmWeightsOf`）。帖数数不出上下文大小、token 总量数不出钱（群内命中 97–99%，计费等效只占总量 12%）——两次换刻度的依据。数据面 = 宿主 usage 行的审计流水（`<root>/usage/usage-<UTC 日>.jsonl`，与用量看板同一笔账；会话键落在本群成员流的行按窗累加命中 / 未命中 / 输出三桶）。档位 = 计费等效量对失控线 `settings.group.rhythmTokenThreshold`（缺省 100 万）的位置：平静 ≤ 1/3、活跃 ≤ 2/3、热烈 ≤ 线、**已失控 > 线**（`groupRhythmTierOf`）。线内三档只陈述；**已失控档是机械闸**——收方会话机把群成员帖（`broadcast` 信封、sender 为成员）降为只落账（复用 `silent` 投递语义：不占门、不进 inbox、不起 run；**行照常入成员流账本——消息轨迹不丢**，下一次被唤醒的 run 从账本回放，冷却期的帖按时间序带说话人标注全在），用户发言不熔断、显式 @ 不豁免，`send_group` 回执带 `cooled` 如实说明（含「下次被唤醒时读到」），面板冷却字段同述；窗内量回线即解除、无补跑。帖数只剩唤醒面（几条成员帖 / 几条 @）还在数。引导措辞五轮返工（cr-1678 / 1691 / 1693 / 1713 / 1714）未能拦住风暴——风暴的燃料是一帖扇出的唤醒，闸只能设在唤醒面；流水是尽力面（收束信丢失由宿主 boot 对账回填，缺额约 2–3%）——缺席 / 截窗即少计，闸偏松不失灵；权重只看比例不随时段变（高峰同比例 ×2），刻度量的是「花掉多少个未命中输入价」而非金额——其他模型比例不同时调 `rhythmWeights`；**cr-1847「档位」→「活跃度」+「引导」→「面板」**：措辞五轮返工之后的取证（2026-12-15 → 12-18，163 run 全平静档、97 条 reasoning）零次把行当权威引述，但 9 次提及里 6 次是「档位 → 我该说多短」——「档位」是设置词（旋钮 / 挡位），模型读成「用户设了这个档，我在这个档里行动」（因果反转：本该行动反映刻度，变成刻度指导行动），标签「引导」又明说是给它用的。改测量词「活跃度」、去时间窗与统计来源；当前时间不进面板（ac-datetime 行每次 run 已在尾部注入 `[当前时间]`，再写即双时间源）。**时间闸被否**：按「距上次注入」判与熔断闸不同源（帖已被静默落账、面板却仍显「冷却：无」——面板说谎比被读成模式严重），且「上次注入时刻」是新会话态；条件注入更彻底——线内档无 @ 的 run 尾部零系统注入；



- **本体轮转**：500k token 阈值 → 机械轮转（archive 分段 + 摘要），重建保留尾部 30k；群共享记忆概念已随 cr-4 消失；
- **KV Cache effect**：成员流 Prefix-stable by construction——只做尾部追加（扇出投影 + run 转录），无就地变异、无重派生。

### 6.2 per-viewer 投影

- `<msg from="…" name="…" group="…">` 包装：**已退役**——现行 group/send 扇出投原文信封（`sender: from`，接收方账本行自带 `agent_id` 归属）。「唯一构造点 `wrapGroupMsg`（`ac-group/src/view.ts`，四次消息重复事故的教训）」随群行换代（成员流 = 信封扇出直写各成员 agent 域账本，`ac-group` 包已不存在）退役；「包装只允许一个构造点」的教训在扇出面延续（`group/send` 单点，`packages/ac-host-rows/src/groups-row.ts`）；
- own 消息原文回显（自己说过的话不包装）；~~peer 消息 `<msg>` 包装~~（随包装退役）；
- **LLM 回放说话人标注**（cr-1562 / cr-1563）：群成员流（`gid~member` 在册——`memberStreamGroupOf` 判定，键面不可辨问名册）的 LLM 回放里，非 viewer 发言行前缀 `[成员 <显示名> (<id>)] `（显示名缺席回落 `[成员 <id>]`；词形对齐 send_group 回执的「显示名 (id)」对照；`groupSpeakerLabelOf` 词法单源；`foldLlmReplay` 的 `speakerOf` 钩子，ledger `historyMessagesFor` 接线）。**user 也是群成员**——其显示名住 `agents/user/agent.json`（如 `风栗`），与成员同一读面（`readAgentConfig` + `displayNameOf`）；解析器由 boot 经 `LedgerRowOptions.displayNameOf` 注入（账本行不认识 Agent 档案；按 id 缓存，改名走壳换代）。此前壳侧回放把他人发言投成裸 `{role:'user'}`——合并消费后 k 条匿名轮易张冠李戴。**只标 speech 行**：inject 行（steer 落账）与 live 注入须同字节，不在回放侧单边改写；1v1 对桶不标（「对面说的」在 user 位无歧义）。账本行落裸正文——标注是回放投影层的知识，IM / 轨迹视图不受影响。`LlmMessage.name` 不能承载说话人：provider 侧是工具名语义（Gemini `functionResponse.name`）。换代后存量群成员流回放一次性全量加标（KV 前缀一次性失效，与 cr-1101 live 对齐同性质）；
- 轮转摘要注入为头部（长期记忆锚点：「本群更早的消息已归档…」）；
- **群聊行为契约**（M26）：`GROUP_CONTRACT_TEXT` 经 `loop/before-run` 注入历史尾部、触发消息之前（「回/不回」决策点）——
  两次真实事故（空转、回声链雪崩）沉淀的文案，**勿回退到系统提示词位置**（最长上下文场景注意力稀释）。

> **裁决链（历史，勿按旧文动手）**：原设计（M21 D6 一期）为「本体 + 每 run 派生视图 + 增量合并」并显式否决 per-Agent 视角文件（理由是写放大 + 第二事实源）。
> 后果是派生窗全族（windowOf/deriveWindow/tailScan）、相邻 peer 纯发言合并、尾部滑窗截断——**cr-4（2026-09-27）推翻 D11 S1/S3 与派生视图路线**：
> 改裁为成员私有转录流（写放大换简单性 + 全套 session 机制复用），派生窗全族与相邻 peer 合并退役，`historyFor` 降级为入群种子（不再是成员 run 的上下文源）。
> KV 论证随之反转：原「写放大 + 第二事实源」担忧被「只追加、无重派生、前缀由构造成立」买单。

---

## 7. 消息链路（四层 + 收敛协议，cr-976 B 案改版）

> 本章吸收 `message-pipeline-analysis.md`（cr-87 根因分析）的有效结论——其 D1/D2 两方向已实施（cr-94/95），
> 原文件 2026-10-06 归档 `docs/design/archive/session/message-pipeline-analysis.md`；主根因已消解，F/D 的裁决沿革见 §7.5。

### 7.1 四层链路

```
L1 写路径   ac-shell-conversation(状态机/串行化门/inbox) → ac-agent-loop(事件) → ac-ledger writer(事件日志)
            产出：v2 单文件事件日志（cr-974）；直播帧 = 落账事件的投影转发（cr-976 B 案）
            ——壳 ledger/event-appended 旁带 → 宿主 ShellStreamBridge 投影（ac-wire-format
            ledger-projection）→ step/journaled · tool/result · run/settled · context/journaled 前端帧
            （context/journaled = 注入 / 会话级 context 行落盘确证，前端按锚原位吸收——
            context-journaled-projection.md，cr-2225）；
            llm/delta 流帧不经落盘（D3-1 两时标承认，30ms 微批仍在传输层）
L2 存储     ac-ledger：messages.jsonl 单文件事件日志（cr-974——v1 三文件存量读兼容，§3.2）
            run-end 标记行落账即 durable（唯一收束信号——与 L1 收束帧同一因果）
L3 读路径   ① LLM history()（每 run 上下文重派生，viewer 投影）
            ② web-api session/history（webui 首屏/分页，fold 活投影 + view 参数化；lite 投影归 ac-ledger）
            ③ remote-link forwardRpc（手机端：钳页 + lite 投影 + 加密帧；帧面未迁——D3-5 滞后）
L4 前端     ac-client-ui-conversation：feed-core(分区 ingest + 历史分页) + feed.ts(纯函数合流层)
            → buildTurns → 渲染；席位/视图归行包（message:final-view 等）
```

- **下行线格式共享纯库 `ac-wire-format`**（cr-85/108/112/976）：`llm/delta` 瘦身投影（`wireLlmInput`：帧面只留 `{model, meta}`）+ 30ms 微批（`LlmDeltaBatcher`）；
  桥接目录（cr-108）+ **事件投影层 `ledger-projection`**（cr-976——落账行 → 帧族纯函数，帧身份 = 事件身份：seq 锚直通）；单批器漏斗 `WireBatcher`（cr-112，全事件 100ms 微批，首帧直发保交互；`durable-interaction/`、`ws/`、`remote/`、`system/` 前缀原生直发）。
- **关键事实**（cr-976 B 案后）：**直播与历史同源**——身份/步/收束帧 = 事件日志 append 的投影转发，帧不是第二事实而是事实的视图；断连丢帧无损（重连 = 重拉 fold 投影，帧只读日志事实不写会话态）。旧帧族（`loop/step-started`·`after-step`·`after-run`、`tool/after-execute`、`session/run-settled`、`ledger/step-journaled`）已一步切换删除（D3-3）；`tool/started`·`progress` 与 `loop/run-started` 为流时序帧保留（D3-1）。

### 7.2 收敛协议（cr-94 D1 → cr-976 B 案改版）：收敛单事实 = durable 落盘

**收敛信号（现行，cr-976）**：run 收束 = `run-end` 标记行 durable 落盘（fsync 后经 `ledger/event-appended` 泛化通知）
→ 宿主投影转发 **`run/settled`** 帧（finish/usage/runMs + 同批终稿 text + seq 锚）→ 前端 **delay=0 即时重拉**首屏。
「落盘通知」与「重拉权威」合为一条因果链——帧与日志行 seq 恒等。宿主 poller 对账（cr-748）同形补投 `run/settled`
（seq 缺席——对账面无行级锚，前端按会话幂等收敛）。

> ✅ **E-2 已收口（cr-976，2026-11-10）**：原 cr-726 疑点（`session/run-settled` 全树无 emit——「delay=0 即时重拉」
> 不可达，只剩 `loop/after-run` +500ms 兜底）由 B 案根治：收敛信号不再是一个独立事件，而是 durable 事实本身的投影；
> 该词汇整体退役。after-run +500ms 兜底随之退役，通知可达性保险 = 重连对账重拉（`rpc.onOpen`）+ cr-107 探针 +
> 发送 watchdog（帧丢失 ⇔ ws 断 ⇔ 重连重拉补偿——同因同补）。

**前端**（`feed-core.ts`）：`run/settled` 到达 → 无条件重拉（始终开着的会话直播行从未经过历史合并，不重拉永远换不成权威
收束行 → 分支/编辑/删除按钮要刷新才出现）；期间新 run 开跑无害（合并自带 live-wins 对齐）。收敛写口 = `convergeDialog(id, force)`
（群分区早退——群内容源是 post 行，无 run 临时态）。

### 7.3 读路径单源化（cr-95 D2，已实施）

同一存储被三种口径读取（LLM history / web-api records / remote lite），曾靠人工同步、无构造保证。
旧形态（cr-95）：lite 截断投影归位 ac-session（`records(conv, { view:'lite' })` → `liteProjectRecords`）。

> ✅ **cr-726 疑点 S2 已收口（cr-973，2026-11-09）**：`session/history` 读面恢复 `view` 参数——
> `chat`（缺省）/ `plain`（DSH 式无气泡——记录面与 chat 同构，无气泡是前端渲染参数）/
> `lite`（steps 超长字段截断摘要），投影单源住 `ac-ledger assembleSessionView`，
> web-api 纯透传（方案 cr-972 §1.1「视图参数化」）。
> viewer 投影单源（cr-973 起）：user 终稿层 = `ac-ledger projectUserReplay` 读时投影
>（agent 域账本纯函数，viewer 不再物化）；轨迹展开 `expandSteps` 同源共用，防两处漂移。

### 7.4 前端合流器现状

- **已有构造保证**：双键去重（`persistedMsgId|id`——同锚多步行共享收束行 message_id 但渲染 id 各异，单键会吞掉同轮第二条起的步行）、指纹短路、cr-85/108 线格式并源、cr-94 收敛信号、cr-106/107 门与探针；
- **合流纯函数层**：`feed.ts`（统一信息流纯函数层）承载 `mergeHistoryPage` / `buildTurnsIncremental` / `lastStreaming` / `closeAllStreaming` 与包装透传；**双源合并语义已有单点落点**；
- **未落地**：`feed-core.ts` 仍是约 135KB 单体，同域承载帧路由、ingest 状态机、历史分页、resume 合并、未读持久化、run 计时、归档标记等关切（**原 D3「按关切切分」未实施**——仅在出包归位（M27.2）时把纯函数与传输参数化拆出）。

### 7.5 原根因分析的结论与裁决沿革（2026-10-06 压缩存档）

| 编号 | 原结论 | 现状 / 裁决 |
|---|---|---|
| F1 | 双管线无收敛协议 = 主根因（替换依赖 300ms 时序赌注） | **已消解**：cr-94 显式收敛事件 + cr-106/107 门与探针（§7.2） |
| F2 | 三读路径口径漂移（无构造保证） | **已消解方向**：cr-95 lite 投影单源（§7.3）；viewer 投影复用 `projectRecord`/`expandSteps` |
| F3 | feed-core 单体承载合流（2315 行，七关切同作用域） | **未消解**：仍约 135KB 单体（合流纯函数已抽出，详见 §7.4） |
| F4 | 存储层设计健康（排除项）——问题在投影与合流层 | **维持有效**（三文件 + settlement + 恢复机制持续证明价值） |
| F5 | 部分补丁已是正确方向（fingerprint 短路、双键去重、线格式并源） | **维持有效**（并在 cr-94/106/107 中被收敛协议收编为门/探针） |
| D1 | 收敛协议显式化（方案 a 后端补齐 / 方案 b 前端去赌）——推荐 a | **a 已采纳实施**（cr-94） |
| D2 | 读投影单源化（收进 ac-session 参数化投影） | **已实施**（cr-95） |
| D3 | feed-core 按关切拆分（配合 D1 做） | **未实施**（见 §7.4；拆分仍成立但非阻塞项） |
| D4 | 不建议：重写存储层 / 继续打时序补丁 | **维持否决**（修复史证明打补丁是移动窗口而非消除窗口） |

衔接记录：D1 落地走 after-* 观察通知 + ac-session 事件目录登记（`session/run-settled` 词汇随 cr-976 整体退役——其承诺的 delay=0 语义由 run/settled durable 投影兑现）；
D2 属服务方法演化，不涉新事件；二者均符合插槽-插头可逆性验收（摘掉改动能零改动恢复）。

相关后续：`2026-09-24` 会话流身份贯通根治方案（`feed-identity-overhaul-plan.md`，已归档）为身份维诊断；cr-106 的身份门是其实证补强之一。

---

## 8. Run 生命周期与收敛 checkpoint

全景图与临时态清单住 **`docs/design/session/run-lifecycle-checkpoints.md`**（现行架构描述，2026-10-06 治理核实：cr-106/107 的 B/C 已实施并有回归测试，A/D 为已裁决不做项）。
要点（细节以该文为准）：

- **checkpoint-1 `loop/after-run`**（帧边界，final 物化/closeAllStreaming）→ **checkpoint-2 `run/settled` 帧**（`run-end` 行 durable 落盘投影——`session/run-settled` 词汇已随 cr-976 退役，§7.2）→ 重拉首屏权威替换；
- **第三个一等收敛点**：切回会话（live 分区禁指纹短路，cr-107 B）；**第四个**：悬挂流探针判死强制收敛（cr-107 C）；
- **临时态清单**（本地乐观用户行 / 流式占位 / preparing 工具卡 / final 悬置 / 步终值校准锚 / 吸收合并 / journal 活投影行 / watchdog 兜底）逐项标注产生与拉直时刻——悬挂 run 期间哪些会「永悬」是 cr-106 吸收事故的教训面；
- 本文 §3.2/§3.5 的 journal 物化与崩溃恢复即该图 S 侧（session）的机制底座。

---

## 9. KV 缓存分析（现状）

### 9.1 缓存模型与目标函数

provider（DeepSeek 等）自动前缀缓存：请求前缀与近期请求字节级一致则命中，命中部分按缓存价计费且 TTFT 大幅下降。
**命中率不是目标函数，成本与 TTFT 才是**——因此分析对象是「结构性前缀破坏点」，不是救火式追命中率。
请求前缀解剖：`[system][tool schema][history]`。理想不变量（S4）：每步请求 = 上一步的字节级前缀 + 纯追加后缀（新工具结果、新助手轮、新用户输入），唯一合法破坏 = 显式 replace（S5）。

### 9.2 机制对照（DSH 纪律 × 本设计落点）

| DSH 机制 | 本设计落点 | 状态 |
|---|---|---|
| M1 append-only 会话 + **派生**历史 | 三文件落盘（§3.2）；每 run 从文件重派生（§4.2） | ✓ 已落地 |
| M2a system 确定性组装 | persona/framework 分块拼接，输入不变则输出确定 | ✓ |
| M2b 工具顺序规范化 | `normalizeToolSpecs` 按工具名**字典序**（与注册顺序/插件装卸解耦；测试锁定） | ✓ 已落地（原 2026-08-27 为 ✗，M21 步骤 3 收口） |
| M3 易变内容追加化 | datetime：全形态走消息流时间行（cr-1182 起 system 零日期）；**memory cr-4 起出 system**，走会话流 context 行（checkpoint+delta 尾部追加，KV 零失效） | ✓ 已落地 |
| M4 条件 reasoning 回传 | **裁决撤销（cr-1975）**：run 内 live 与跨 run 回放均带中立 `reasoning` 键（loop assistantOf / ledger fold pushStep / 续跑前缀），provider 边界按家族翻译（GLM/DeepSeek → `reasoning_content`，其余 strip）——不回传时 GLM 模板把历史 assistant 渲染成空 `<think></think>`，累计越多越跳过思考（glm-5.4 首个 run 2.6% 零推理 → 后续 run 69%），且 z.ai 前缀缓存零命中；跨 run 轨迹**缺省展开**（`replayTrajectory` 缺省 true，§2.6） | ✓（已实施；docs/design/session/replay-contract.md §四） |
| M5 请求可重建不变量 | singles 修订键锚点 + run 终态核验（M5-lite，§5.2）+ golden 等价测试（进程内派生 ≡ 重派生） | ◐ 轻量版已落地 |
| M6 compaction 唯一破坏者 + 自身复用缓存 | 归档/群轮转 = 唯一显式 replace（§3.4）；整理 run 前缀全命中（§4.3）；版本迁移是另一条显式通道（§2.7，频率更低） | ✓ |
| M7 计量闭环 | `usage/usage-<date>.jsonl` 记 cacheHit/cacheMiss（`packages/ac-usage`）；基线脚本已不存在；会话级/步级观测面见 §9.4 | ✓ 已落地 |
| M8 不为不存在的语义留 API | 无显式缓存标记/预热 API | ✓ |

### 9.3 各会话形态的前缀稳定性

| 形态 | system | tool schema | history | 结论 |
|---|---|---|---|---|
| 对桶（直答/委托/自会话） | persona/framework 确定；datetime 尾档日更、归档 rewrite（§4.4 接受） | 字典序确定 | viewer 投影 + 每 run 重派生，逐步纯追加 | 达标（两处结构性破坏已修） |
| 独立会话 | **快照持久化 + 修订键核验，跨重启字节不变**（§5.2） | 进快照修订键 | 同对桶 | 最佳试点位 |
| 群 | 组名/成员表确定（低频变） | 同上 | **成员流只追加 by construction**（cr-4，§6.1）——原「尾部滑窗导致历史前缀每轮整体重建」的结构性缺陷已消除 | 三形态齐平（本体轮转 = 显式 replace） |

**跨 run 轨迹展开的 KV 账（结论：质量优先取舍，成本差异已显式签收）**：

- **run 内**：ReAct 各步的 assistant(tool_calls) + tool 行本就在请求里（循环内消息流逐步追加），步内/步间前缀完全共享，零损失；
- **跨 run（缺省展开）**：以一轮 10k token 工具中间态 + 500 token 终文本为例——对话级下轮重放仅 500 miss；轨迹级（理想字节稳定）是 10.5k 全命中 ≈ 等效 1.05k。命中率数字更好看，绝对成本反而更高（命中率不是目标函数）；
  且持久化 steps 是脱敏 + JSON 往返产物，与当轮实际发送字节必然漂移，历史 run 边界处仍 miss——「开 = 高命中」不成立；
- 因此缺省翻转（2026-09-03，质量优先：跨 run 保留自己的工具轨迹记忆、少重复调用）是**质量取舍**而非成本优化；成本敏感场景显式置 `false`；
- **K 截断档否决理由（维持）**：① 前缀稳定的前提是每轮回放形状不可变，任何「近 K 步」截断预算都会随新内容前滑 ⇒ 前缀整体重建，截掉的 token 没省下、未截部分反而从命中变 miss，**费用不降反升**；② 长对话预算控制已有唯一属主 = 归档阈值（显式 replace、可审计）；③ 两态使 golden 锁定与 UI 都减半。

### 9.4 实测基线与现行观测面

**历史基线（2026-08-27，`<root>/usage/*.jsonl`）**：全局 9,140 run 命中率 **95.3%**；news（2,191 run）91.3%、均 miss/run ≈16k。
news 逐 run 双峰：稳态定时轮 95–99%（miss = 本轮新工具输出，架构不变量）；1% 全量 miss 簇 = 9.5h 空闲 provider 逐出 + 重启后的字节分叉。
**结论：无系统性低命中，修复对象是结构性破坏点（字节分叉、工具顺序、群滑窗、直答重启丢史），不是整体策略**——四类破坏点现状见 §9.2/§9.3。

**现行观测面（cr-231~251，2026-10-05 起）**：

- **`session/tokens`**：上下文占用（四段堆叠条：工具定义/系统提示/会话上下文/余量）+ 缓存区摘要；
- **`session/kv-timeline`**：会话**步级**缓存率序列（ac-usage 行级 timeline 留存；每点 = 一次有计量的 LLM 调用；cr-232 步粒度、cr-236 懒加载全量返回 limit 退役）；
  弹层打开时拉取，配 95% 健康基准虚线（cr-243/245：50% 弱参考线已删）；
- **run 进行中即可见**（cr-251）：ac-usage 加订 `loop/after-step` 写 pending 临时步流，`conversationTimeline` 拼接 pending 尾段，after-run 正式记账接管并清尾——不再等整轮收束；
- 基线查询脚本化（命中率/miss 分布），每步落地后以真实数据对拍本节历史基线。

### 9.5 观测与声明纪律

- usage 流水含 cacheHit/cacheMiss（provider 归一化：DeepSeek 顶层 / OpenAI·GLM 嵌套推导）；
- **KV Cache effect 声明纪律**：回放/注入相关行（session/conversation/group/persona/system-prompt/memory/datetime/skill）头注释声明自己对请求前缀的作用
  （None / Append-only / Prefix-stable / invalidate-from-X）——现行实例见 `packages/ac-ledger/src/index.ts`、`packages/ac-host-rows/src/groups-row.ts`、`packages/ac-datetime/src/index.ts` 包头。

---

## 10. 裁决链（设计点 × 现状态 × 裁决沿革）

> 读法：本表是**历史裁决的存档**，不是待办清单。原稿（2026-08-27）的 ✗ 标记已按源码现状更新；被取代的方案保留结论与取代原因。

| # | 设计点 | 现状态与证据 | 裁决沿革 |
|---|---|---|---|
| D1 | 回放按读者投影（变换基址 = `agent_id`） | ✓ `projectRecord` viewer 变换（`history(conv,{viewer})`） | 原 ✗（a⇄b 桶视角颠倒）→ 2026-08-27 落地 |
| D2 | 视图 = 文件事件派生投影 | ✓ 但形态改变：每 run **无条件重派生**（无进程内增量视图） | 原设计「事件投影 + stale 标记」→ **2026-09-23 退役**（两次漂移事故，§4.2） |
| D3 | 重启重派生 = 字节等价 | ✓ 由构造保证（单一派生路径） | 顺带修复直答/独立会话「重启后首轮上下文为空」（原 F1 差距） |
| D4 | 工具顺序字典序 | ✓ `normalizeToolSpecs`（ac-agent-loop）+ 测试锁定 | 原 ✗（注册顺序 = 插件加载时序产物） |
| D5 | singles system+tools 快照 | ✓ `prefix-snapshot.json` + 修订键锚点 + 终态核验告警 | 原 ✗（每跑重组装）；形态由「运行时覆盖」改裁为「修订键 + 核验」 |
| D6 | 群派生视图 + 增量合并 | **改裁**：成员私有转录流（标准 session 桶，只追加） | 原「派生视图 + 增量合并」→ **cr-4（2026-09-27）推翻**（派生窗全族/相邻 peer 合并退役，§6） |
| D7 | 归档后视图收缩 | ✓ 自动成立（下轮派生自然反映，无 stale 标记需求） | 随 D2 形态变更消解 |
| D8 | 会话头行 + `seq` | ✓ `session-header v1` + writer 单调 seq；stats/窗口计数排除头行与判别行 | 原 ✗（零版本治理、归档尾锚 8KB 窗口对 128KB 大行失效） |
| D9 | KV effect 声明 + 基线脚本 | ✓ 包头声明纪律 + cr-231~251 观测面（基线脚本已不存在，cr-726 校正） | 原 ◐ |
| D10 | 视角/字节/追加语义 | ✓ 落盘 append-only、writer 队列、幂等固化、归档唯一 replace、整理 run 前缀复用、群 `<msg>` 唯一构造点 | — |
| D11 | 群存储统一：本体迁 sessions 树 + steps 内嵌、退役影子桶 | ✓ 本体 = `sessions/groups/<gid>/`（shelf 上架，ac-session owning），`groups/<gid>/` 只剩成员表 + 轮转分段；**保留部分** = 成员私有转录流（cr-4） | 原「本体迁入 + 退役影子桶」已落地；per-member 视角「不落文件」裁决 → 被 cr-4 改裁为成员流（§6） |
| D12 | 错误行一等化 | **改写**：`role:'error'` → v2 的 `role:'context' + source:'error'` | 原「error 是词表一等成员」→ 2026-09-18 词汇 v2 取代（三轴，§2.2）；行为面不变（UI 红色语义 / LLM 按 user 喂回） |
| D13 | 中性格式切换 + viewer 变换 + 迁移 | ✓ 迁移 `M-role-v2` 后写侧不再产生旧词；旧 baked 文件宽容读 | v1 词表定义被 v2 扩展（role 收敛为消费通道，source/label 承载呈现） |
| D14 | 轨迹回放布尔开关 | ✓ `settings.session.replayTrajectory`（settingsOf 合成 + 存量键双读，热生效）；**缺省 true（2026-09-03 缺省翻转）** | 取代 M21 D7「不实装」；K 截断档否决（§9.3）；文档旧稿把翻转日记为 2026-09-23，按源码/测试头注更正 |
| D15 | **事件词汇 v2 + fold 单源**（cr-972/973/974） | ✓ 单文件事件日志（`version:2` 判别行族 §3.2）；一切投影 = `fold.ts` 纯函数（文本/user 终稿/webui/LLM 轨迹 + 读方配平）；writer 停物化（run-end 即 durable）；viewer 物化退役（终稿层读时投影）+ SQLite 指针索引行（摘除 = 全扫回落等价） | 取代 2026-09-20 三文件分工 / cr-697 两阶段物化 / cr-698 viewer 派生 / cr-803 subcalls 分流（D-1 内联 + 索引定位） / settleOrphan 写方修复（D-3 读方配平）；总谱 `docs/design/archive/session/session-event-log-unification-plan.md` |

### 10.1 历史实证存档（原 §8.2/§8.3 的三层回放失败与审核差距——结论保留，均已消解或有现行对应）

- **A 视角颠倒**（桶内角色按投递目标写死）：已消解——存储中性 + `agent_id` 投影（§2.6）。
- **B 双 handle 双视图**（播种一次后永不再同步，长活进程失忆）：已消解——每 run 无条件重派生（§4.2）。
- **C 视图行与文件派生行字节不等价**（跨重启缓存全丢）：已消解——同源派生 + 幂等字段只进落盘行、绝不进请求体。
- **F1 直答/独立会话重启丢史**（web 主路径无种子）：已修（同 B/C 的形态变更）。
- **F2 群播种视角错位**（一份种子发全部成员）：已消解——cr-4 成员私有转录流（每成员各自回放）。
- **F3 viewer 调用方清单漏 ac-archive**：已列（§4.3 四消费方）。
- **F4 头行污染行计数**：已处理——`countWindowMessages` / stats 排除 header、`tool-result`、`run-settled`、partial 行。
- **F5 投影对 system 行的直通语义**：已处理——`projectRecord` 直通 system、context/event/error 恒 user。
- **F6 群双事实源（影子桶 + 本体）**：已消解——D11 落地 + cr-4 成员流（§6.1）。
- **F7 错误折叠为 assistant 文本**：已消解——词汇 v2 `context+source:'error'`（§2.5、D12）。

## 11. 未读计数器（cr-1157；hint 语义）

> **沿革**：cr-1146 服务端权威源（读位 + 账本行集派生）→ cr-1151 SQL 聚合根修 → cr-1152 全消费面下线（性能成本与需求失衡）。cr-1157 裁决：**未读降级为 hint**——独立事件计数器 + 同步清零，不与账本行对账；错计不致命（消息本体永远落账，徽章只是提示）。被取代路线总谱：`docs/design/archive/session/unread-authority-plan.md`。

### 11.1 语义与裁决

| 裁决 | 内容 |
|---|---|
| 计数即事实 | 事件到达 +1，计数器是唯一事实源（无第二源可走散——cr-1145「不落计数」裁决的前提〔计数须与账本可对账〕已不成立） |
| host 缺席漏计接受 | host 挂/重启窗口内壳收束的 run 无提示（内容可见）；多为 single 会话 |
| 多端吞没接受 | 一端 take 全局清零，其他端徽章残留至下次对齐 |
| 幂等键 | `lastKey` 最近事件键去重（runId / requestId）——邮局 at-least-once 重投、tap 重连重放不双计 |
| 同步时机 | 重连对齐 + 10min 慢周期兜底（非严格高频 take） |

### 11.2 数据面与源挂点

| 件 | 说明 |
|---|---|
| `meta/unread.json` | `{ version:2, entries: { [axisKey]: { n, lastTs, lastKey? } } }`——纯库 `ac-core-utils/unread.ts`（bump/take/clear + 原子写 + 损坏留档）；version 1 读位数据作废不迁移 |
| 轴键词法 | 对桶 `a~b` / 群 `gid` / single `uuid`——与 feed 分区键同构 |
| run 收束源 | host-web tap 桥 `run/settled` 帧 → bump（幂等键 = runId；轴键归一：含 `~` 直用 / uuid 直用 / 其余 `agent~user`；**uuid 轴只记用户会话**——cr-1534，名册含 user 判据 `sessionHasUser`，子 Agent / Agent 间任务会话的收束不计；前端 live bump 按 singles 清单 presence 同门控，清单未就绪放行照计、take 归一） |
| 独立私信源 | user 桩 `onStandalone` → bump（幂等键 = requestId；轴 = `pairKey(agent,'user')`） |
| 群消息源 | groups-row `group/send` → bump（幂等键 = 扇出 requestId；轴 = gid；`from !== 'user'` 门控） |
| 扩展 | 新源 = 宿主装配点事件回调 → `bumpUnread(dataRoot, axisKey, key)`——源语义住挂点，计数器不知源 |
| 删除即清 | singles/delete · group/delete 连带 `clearUnread`（cr-1184）：会话实体已删，滞留计数 = 永不可消的僵尸徽章 |

### 11.3 RPC 面（web-api）

| RPC | 语义 |
|---|---|
| `session/unread` | take：返回 `{ entries: { [axisKey]: { n, lastTs } } }` 并清零落盘 |
| `session/mark-read` | `{ conversationId }` → 定向清（点开即清，徽章即时消） |

### 11.4 前端面（unreadStore）

- `ac-client-ui-conversation/client/unreadStore.ts`：独立于 feed-core，自订阅 wire 事件流；
- init/重连 → `session/unread` take 水合（离线累积补计；活跃轴不入基线——cr-1184）；10min 慢周期 take 兜底；
- 三事件帧（run/settled · router/message-received · group/message-posted）到达 → 本地 +1（乐观增量，cr-1139 语义）；
- 进入/离开会话即清：`ConversationService` watch `activeDialogId`（新轴 + 旧轴）→ `markRead`（本地即时 + 无条件 RPC——cr-1184：host 侧观看期照累积，RPC 早退即滞留，restart_host 后 take 回放 = 已消徽章复活）；
- 徽章 UI：AgentList 行角标（`unreadCountOf`——对桶轴折算 Agent 键聚合）+ SessionList 行角标（cr-1184：single 会话行级徽章补位——single 无名册行，cr-1157 只做按钮聚合致用户无从定位会话）+ ActivityBar 双按钮角标（`agentsTotal` 名册行口径〔对桶+群〕/ `sessionsTotal` single 口径——词法归 unreadStore，消费方零词法知识）；`SessionsClientFace.unread` 契约面。

### 11.5 已退役

- `ac-session-index` 谓词四列（claim/fact/anchor）、`unreadCount` SQL 派生、`refreshUnread`、cr-1151 等价性测试——cr-1157 整体删除（indexLine 回纯指针职责）；
- `unreadOf`/`mergeMark`/ReadMark 读位语义（ac-core-utils 换血为计数器）；
- localStorage `agentchat.unread` / cr-1139 `unreadStore` 不复活。

---

## 附录 A · 术语表

| 术语 | 含义 |
|---|---|
| 对桶 / pairKey | 双端会话键 `[a,b].sort().join('~')`；三态：直答 `viewer~agent`、委托 `a~b`、自会话 `a~a` |
| handle / runAddress | 串行化门键 = (agent, conversationId)；同门至多一个 run |
| viewer | 回放读者端点 id；视角变换的基准 |
| 消费通道（role） | 词汇 v2：`agent` = 真实发言，`context` = 上下文材料（source/label 决定呈现） |
| 判别行 | `type` 键非消息行：session-header / journal-step / journal-inject / tool-result / run-settled |
| run journal / partials | run 周期台账（步行/注入行/补行）；settlement 提升入 messages 后剔除 |
| settlement | run 收束物化：提升批 append（durable）+ journal 剔除，两阶段 |
| 收敛协议 | `run/settled` 帧（cr-976：run-end 行 durable 落盘投影；旧 `session/run-settled` 词汇已退役）+ 前端驱动重拉 + 指纹双门/探针（cr-106/107） |
| 本体（群） | 仅真实发言的 append-only 内容流（`sessions/groups/<gid>/`） |
| 成员私有转录流 | `sessions/<gid>~<member>/`，成员自己的对话转录（cr-4，标准 session 桶） |
| 显式 replace | 归档/轮转/快照重拍/版本迁移——仅有的允许前缀破坏的操作 |
| golden 对拍 | 等价性测试：进程内派生 ≡ 全量重派生 / 迁移前后投影输出，逐字节比较 |
| KV Cache effect | 行级声明：本代码对请求前缀的作用（None/Append-only/Prefix-stable/invalidate-from-X） |
| 整理 run | 归档前 Agent 亲自整理的机制 run（meta 标记三处不落盘） |
| 匿名读者 | `history()` 未传 viewer：中性行一律 user（审计/矩阵只读视角） |

## 12. 会话键词法学与 run 成因（cr-1238 2026-11-22——conv-key-lexicon-plan 词汇表移交）

**三层权威**：问「这串字符长什么样」→ 键库 `ac-conv-keys` parseKey（总函数）；问「这个会话是什么」→ 登记层（cr-1213 registry）；第三层自 cr-1889 拆为三问（一个 origin 词曾兼答三问——缺省章把「未知」翻译成「有人」，是 H1~H6 的病根）：问「这个 run 为何存在」→ `origin`；问「这个会话为何存在」→ `session.json.origin`（经 `sessionOrigin` 独立透传，不压进 origin）；问「此刻人可达吗」→ 派生谓词 `humanReachOf`（键形 + 会话身份 + 本轮说话人）。任何用上层答案回答下层问题的代码 = 未来 cr。

### 12.1 键形词汇（ac-conv-keys/src/keys.ts 单源）

| shape | 词法 | 说明 |
|---|---|---|
| uuid | `[0-9a-f]{8}-…-{12}` v4/v7 | singles 独立会话键（签发源 envelope-core issueConversationId / 前端 issueLocalConversationId） |
| pair | 恰两段非空 `a~b`（含 `a~a` 对角线） | **键面不可辨公理**（cr-1213）：`gid~member` 群成员流与群 runAddress `gid~aid` 同形——语义归登记层 |
| group | 单段 `g-` 前缀 | 群会话键（g- 是否强制属群行裁决，键库只判形） |
| plain | 其余任何串（含段空退化串） | 总函数兜底档（cr-1192 防线——无未定义行为）；子 Agent id 不设专档（cr-1364：铸造词 `sub-` 与旧判词 `sub_` 本就分裂——「是不是子」归注册面 `subagents.get`） |

谓词族派生自 parse（isUuidKey/isPairKey/isGroupKey/pairIncludes）；构造词 pairKey/runAddress/participantsOfKey/memberStreamKey 与端点保留字谓词（isReservedEndpointId/isMechanismEndpointId/isAgentIdentity）同住键库。守门：`node scripts/check-conv-lexicon.mjs`（白名单 13 文件——cr-1364 摘除 `ac-jobs/tests/wakeup.test.ts`：其 `sub_` 前缀判据已随词形退役删除）。

### 12.2 run 成因（LoopRunRequest.origin，cr-1242 → cr-1889 缺省章退役）

**三事实一谓词**（cr-1889，规格与裁决见 [run-origin-vocabulary-plan.md](./run-origin-vocabulary-plan.md)）：

| 问 | 唯一事实源 | 透传位 |
|---|---|---|
| 本轮谁在说 | `source` + `sender` | `ToolCall.source`、`StreamMeta.source`（终稿打标 / auto-title 读它） |
| 本轮为何存在 | `origin`（话语词 `direct` ∪ 事件词） | run-end 行、`ToolCall.origin`、`StreamMeta.origin` |
| 会话为何存在 | `session.json.origin`（SESSION_ORIGINS：direct / task / subagent / inbound；存量 viewer 读侧归一） | `LoopRunRequest.sessionOrigin` → `ToolCall.sessionOrigin`、`StreamMeta.sessionOrigin`（门臂 / 可达 / auto-title 读它） |
| 此刻人可达吗 | `ac-agents humanReachOf(conversationId, { sessionOrigin?, source?, group? })` 三档 | 门（不可达 veto / 未确证挂 noReply）、ask、conv-settings、auto-title 共用 |

**词表**：`RunOrigin = SpeechOrigin | 事件词`——`SPEECH_ORIGINS = ['direct']`（端点直接发言，人 / 机由 source 分辨）；`EventOrigin = Exclude<RunOrigin, SpeechOrigin>`（timer/archive/subagent/task/bench/goal/job/interaction/plugin/dream/mechanism/inbound）。`DeliverOptions.origin` 收窄为 EventOrigin（类型闸）+ `deliver()` 分流前对话语词 throw（运行时闸，主闸——消费方窄接口 `origin?: string` 编译期不覆盖）。

**缺省章退役**：话语信封 `payload.meta.origin` 缺席 → 壳 `runOriginOf` 返 undefined → loop 入口最后防线盖 `mechanism` + warn（未知 = 无人 = fail-closed；取代 cr-1238「按 source 盖 viewer」）；`deliver()` 话语投递 `sender` 必填（缺席 throw，此前猜 user）；壳 driveRun 不再 `sessionOrigin ?? runOrigin` 压顶。**发信点显式**：UserStub.send（WebUI conversation/deliver 恒传 `meta.origin:'direct'`）、group/send 与 send_group 扇出、send_agent 两分支均显式 `meta.origin:'direct'`；任务首信 `task` / `subagent` 照旧；事件信封本体 origin 必填（cr-1520）。

**humanReachOf 三档表**（消费方按档分流）：

| 键形 | 会话身份 | source | 可达 | 理由 |
|---|---|---|---|---|
| pair 含 `user` | — | — | 确证 | 用户是对桶一端 |
| pair 不含 `user` | — | — | 不可达 | 机器间 / 自会话 |
| 群成员流 `gid~member`（名册判定） | — | 任何 | 不可达 | 裁决 #4：群是广播面，不设审批应答面 |
| uuid | direct（含存量 viewer） | — | 确证 | 用户开的会话，含其中 timer / interaction 轮 |
| uuid | task / subagent / inbound | user | 确证 | 运营者刚在本轮说话 |
| uuid | task / subagent / inbound | agent / event | 不可达 | 委派只认发起会话授权；来信者在通道另一端 |
| uuid | 缺席（存量 / 毒化词） | user | **未确证**（开卡挂 noReply deadline） | 有人在说、身份未确证（裁决 #6） |
| uuid | 缺席 | agent / event | 不可达 | 极性翻转 |
| uuid | — | 缺席（无 run 上下文读面） | 确证 | 键形降级——humanPresentOf 行为不变 |
| group / plain | — | — | 确证 | M19 用户直答面 |

**形态对齐**：Agent 直答 `user~alpha`（user/direct）确证；single 的 timer 轮 / 审批续跑（event/timer|interaction ∧ direct）确证；任务会话运营者进来（user/direct ∧ task）确证；任务会话 Agent 续投（agent/task ∧ task）不可达；判定会话 IM 来信（event/inbound ∧ inbound）不可达；判定会话运营者介入（user/direct ∧ inbound）确证；群成员流用户 / Agent 发言不可达；send_agent 委托 `a~b`（agent/direct）不可达、终稿不打 `delivered:'final'`。

## 附录 B · 相关文档

| 文档 | 关系 |
|---|---|
| 根 `README.md` | 根级事实源（布局/架构/命令/文档地图）——冲突时以它为准（原 `src/README.md` 已随 cr-703 退役） |
| `docs/design/session/run-lifecycle-checkpoints.md` | Run 生命周期临时态与收敛 checkpoint 全景（§8 引） |
| `docs/design/archive/session/session-render-pipeline-plan.md` | 会话渲染管线结构优化 + v1 存量全量迁移实施计划（cr-1265 2026-11-23 立档 · cr-1322 2026-11-25 收官归档：§六判据全达，执行链 cr-1265~1321）——webui 消费面收敛与账本形态归一的执行计划 |
| `docs/design/platform/skill-injection-and-storage-vocab.md` | 存储词汇 v2 + 技能注入三通道 + 迁移机制（§2 的规范出处） |
| `../archive/session/message-pipeline-analysis.md` | 消息链路根因分析（cr-87，2026-10-06 归档；有效结论已并入 §7） |
| `../archive/session/message-pipeline-d1-convergence-plan.md` | D1 收敛协议实施计划（cr-94 已实施，冻结） |
| `../archive/session/message-pipeline-graph.html` | 消息处理链路全景图谱（cr-87 可视化，四层泳道；已归档） |
| `../archive/platform/memory-timeline-plan.md` | cr-4 记忆时间线/群成员流改裁的计划与实证（§4.4/§6 依据） |
| `../archive/platform/feed-identity-overhaul-plan.md` | 会话流身份贯通根治方案（2026-09-24，已冻结） |
| （KV 基线查询脚本） | 旧 `src/scripts/usage-baseline.ts` 已不存在——现行无等价脚本（§9.4 口径仍在） |
| `../archive/session/conv-key-lexicon-plan.md` | 会话键词法学单源 + run-origin 契约化（cr-1236~1242，2026-11-22 实施完毕）——词汇表见下方 §12 |

