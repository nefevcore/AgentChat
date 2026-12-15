# run 收束词表（run-finish-vocabulary）

> 性质：规约——run 级收束词 `finish` 的全链唯一词表与读写规则（循环结果 / 账本行 / 收束帧 / 任务账 / 前端同拼写）。
> 状态：现行 · cr-1616 2026-12-06 成文（批 1：废止 `stop` · `ok` 别名与三处折叠点）· cr-1618 2026-12-06 批 2（消费端：收束兜底 / 结束通知写明原因 / 读侧投影标注）· cr-1619 2026-12-06 批 4（步级 `finish` 改名 `stopReason` 并立步级词表；`interruptReason` 入账本行）· cr-1761 2026-12-15（流截断收敛：适配器哨兵 + ac-llm 截断词表 + 循环残缺响应兜底；`stopReason` 落账本）
> 读者：改 run 收束路径（循环、壳收束、账本、帧投影、任务账、前端收束态）的人；给新消费方加 `finish` 分支的人。

## 一、词表

`finish` 只陈述**循环为什么停下**，不评价任务成没成——任务成败是判定者读终稿后的判断，不是 run 的属性。

| 词 | 事实 | 起跑 | 模型被调用 | 终稿是什么 |
|---|---|---|---|---|
| `completed` | 自然收束：模型给出不含工具调用的回答 | 是 | 是 | 终答 |
| `max-steps` | 预算截断：步数达上限时模型仍在调工具 | 是 | 是 | 末步旁白，不是终答 |
| `veto` | 起跑前拦截：before-run 否决 | 否 | 否 | 拦截说明 |
| `error` | 循环异常 | 是 | 可能 | 错误文本 |
| `interrupted` | 外部中止：停止信号（人停或停机） | 是 | 是 | 已完成的步 |

没有 run-end 行 = 在飞或孤儿，不是第六个词。

## 二、规则

| # | 规则 | 落点 |
|---|---|---|
| 1 | **一个事实一个词**：五处同拼写；`stop`、`ok` 两个旧别名废止 | 类型单源 `ac-ledger-core` `RunFinish`；`ac-agent-loop` `LoopFinish` 与 `ac-wire-format` / `ac-ticket-core` 的字面量受依赖方向限制并存，由对拍用例锁同集 |
| 2 | **合并只发生在消费端**：事实链上不并词——账本是持久事实，落账前折叠即永久丢失 | 壳收束 `ac-shell-conversation/src/service.ts` 原样透传；账本写面与帧投影不再改写 |
| 3 | **读侧不猜**：盘面词缺席 / 词外表落 `error`（不可当完成），不再归 `completed` | `runFinishOf`（ledger-core）、`finishOf`（wire-format）、`runFinishWordOf`（inbound-row） |
| 4 | **写侧校验枚举**，词外拒写 fail-loud | `LedgerWriter.settle` / `runEnd`；票面结算（词外不落盘——落了即坏文件） |
| 5 | **`finish` 专指 run 级**：模型单步为何停是另一个事实 `stopReason`（cr-1619 自 `finish` 改名——全仓不再有第二处叫 `finish` 的步级字段；词表见 §六） | `ac-llm` `LlmStreamChunk.stopReason` / `LlmChatResult.stopReason`；`LoopStepRecord.stopReason` |
| 6 | **标注是词的函数**（cr-1618）：人读标注取单源 `RUN_FINISH_LABEL`，消费端不各写一套——读侧投影的视图行标注、通道行结束通知与失败文案都从它出 | `ac-ledger-core` `RUN_FINISH_LABEL`；`ac-ledger/src/fold.ts` `finishMarksOf`；`ac-inbound-row` `dispatchCauseOf` |
| 7 | **起跑前拦截的派活归属**（cr-1618）：veto 不发 run-started，派活条目绑不上 run；run-end 行带驱动信封 `envelopeId`，收束帧按它对 `dispatchEnvelopeId` 结构相等补绑——任意收束词同办（run-started 帧丢失的窗口同理受益），兜底后结算 / 回发 / 通知与常规路径同一条 | 壳 `settleRun` 落 `envelopeId`（独立键，不复用行级 `requestId`）→ 帧 `envelopeId` / `inboundRequestIds` → `ac-inbound-core` `bindUnstarted` ← `ac-inbound-row` `onFrame` |
| 8 | **中断原因随收束词入账**（cr-1619）：循环产出的 `interruptReason` 原样落 run-end 行，只在 `finish=interrupted` 时在场——不并进 `finish`、不另立词表；读侧据此分辨「谁停的」 | `ac-ledger/src/writer.ts` `SettleFacts.interruptReason` ← 壳收束点 `result.interruptReason`；`RunEndEvent.interruptReason` |

对拍用例：`packages/ac-host-rows/tests/run-finish-vocabulary.test.ts`（账本 ≡ 收束帧 ≡ 循环结果）、`packages/ac-inbound-row/tests/ticket-ledger.test.ts`（票面 ≡ 账本）。

## 三、派生判断

派生词不另立词表，是 `finish` 的函数：

| 派生 | 规则 | 落点 |
|---|---|---|
| 自然收束 | `finish === 'completed'`——唯一判据；终稿当回答、前端成功态、后台唤回都取它 | 前端 `feed-core.ts` `run/settled` 分支；`ac-goal` / `ac-bench` |
| 派活结局 `outcome` | `completed` → `ok`；其余四词与未经 run 的结算（投递失败 / 配对超时 / 通道停用）→ `failed`；人撤回 → `cancelled` | `ac-ticket-core` `outcomeOf`（[superagent-architecture.md](../platform/superagent-architecture.md) §4.2 #4） |
| 未闭合步的工具调用 | 非 `completed` 收束下，没有结果的工具调用一律记失败（未开始 / 结果未知） | 账本读侧 `fold-core.ts` / `session-chain.ts` |
| 用户可见失败文案 | 非 `completed` 且无正文时给可读文案（含 `max-steps` / `veto`） | `ac-inbound-row` `failureNoticeOf` |
| 判定者可见的结束通知 | 收束态按词写明（非 `completed` 不再按正文有无推「正常完成」——`max-steps` 的末步旁白非空）；任务账行给失败派活带原因括注（收束词标注 / 显式结算 `reason`），同轮其余已结算派活连同原因另起一行 | `ac-inbound-row` `requestDigest` / `ticketNoticeLines` / `notifyTicketSettled` / `roundRestLine` |
| 中断归因 | `interruptReason.type` 现仅 `user-abort`（一切 signal 中止同词：人停 / 取消协作 / 看护超时，`reason` 带细节）；无 run-end 行 = 在飞或孤儿（停机）。按来源分词不在现行词表内（须由中止发起方给不同的 reason） | run-end 行 `interruptReason`；发起方 `ac-shell-conversation` `interrupt()` |
| 历史视图标注 | 非 `completed` 的 run 在历史里有可读标注，刷新后仍在（标注落读侧投影——帧上标的会被收束重拉覆盖） | `ac-ledger/src/fold.ts` `finishMarksOf` → `ViewRow.finish` / `finishLabel`；前端 `TurnDisplayItem.vue` 链栏段 / 纯文本轮注 |

## 四、与代码的映射点

| 层 | 位置 | 职责 |
|---|---|---|
| 循环结果 | `packages/ac-agent-loop/src/contract.ts` `LoopFinish` | 产生五词 |
| 壳收束 | `packages/ac-shell-conversation/src/service.ts`（`agentLoop.run` 之后） | 原样入账；`recentSettled` 同词 |
| 账本写面 | `packages/ac-ledger/src/writer.ts` `settle` / `runEnd` | 枚举校验后落 run-end 行；`settle(row, runId, finish, facts)` 的随行事实收编为 `SettleFacts` 对象（cr-1619）：计量 / 错误文本 / 成因 / 合并批 / `envelopeId`（cr-1618）/ `interruptReason` |
| 账本读面 | `packages/ac-ledger-core/src/events-core.ts` `RunFinish` / `runFinishOf` | 类型与词集单源；v1 `journal-settled` 的 `ok` 只在 v1→v2 归一处映射 |
| 收束帧 | `packages/ac-wire-format/src/ledger-projection.ts` `finishOf` | run-end 行 → `run/settled` 帧原样（`envelopeId` / `inboundRequestIds` 直通） |
| 读侧投影 | `packages/ac-ledger/src/fold.ts` `finishMarksOf`；`view.ts` `ViewRow.finish` / `finishLabel` | 非 completed 的 run 主投影行（终稿行 / 盲区行）带词与标注；completed 与在飞 run 不带 |
| 任务账 | `packages/ac-ticket-core/src/index.ts` `outcomeOf`；`packages/ac-inbound-row/src/service.ts` `runFinishWordOf` / `dispatchCauseOf` | 帧 / 账本行词 → 结局；失败原因括注 |
| 前端 | `packages/ac-client-ui-conversation/client/feed-core.ts` `run/settled` 分支；`Message/TurnDisplayItem.vue` | 五词分支；终稿对 `completed` / `max-steps` / `veto` 照显示；历史标注直出 `finishLabel`（不自建词表） |
| 宿主对账 | `apps/host/boot.ts` poller `run-settled` | 壳 `recentSettled` 的词原样入帧 |

## 五、存量与迁移

| 面 | 存量形态（2026-12-06 本机盘点） | 处置 |
|---|---|---|
| 账本 run-end 行 | 11319 行全是 `completed` / `error` / `interrupted`（活账本 6187 + 归档段 5132） | 零改写；批 2 出校验扫 |
| v1 `journal-settled` 行 | `ok`，只存在于 `.migrated` 遗留文件 | 不迁；读入层 v1→v2 归一处映射 |
| 票面 `meta/inbound-tickets.json` | 派活 `finish: 'stop'` | 一次性迁移为 `completed`（新码枚举校验下 `stop` 即坏文件） |
| 被并掉的 `max-steps` / `veto` | 落盘即成 `completed`，无从恢复 | 本机无 Agent 配步数预算，实际不存在 |

## 六、步级停因 `stopReason`（相邻词表，不属本词表）

模型**这一步**为何停是步级事实，与 run 为什么停下（`finish`）分开命名——cr-1619 自 `finish` 改名（原名与本词表撞名），只改名不改值。

| 层 | 位置 | 词汇 |
|---|---|---|
| 流内分片 / 单次调用结果 | `packages/ac-llm/src/contract.ts` `LlmStreamChunk.stopReason` / `LlmChatResult.stopReason` | 中性三词 `stop`（自然停）/ `length`（截断）/ `tool_calls`（要调工具）；其余为适配器原值透传 |
| 步记录 | `packages/ac-agent-loop/src/contract.ts` `LoopStepRecord.stopReason` | 同上（取自 `LlmChatResult.stopReason`）；cr-1761 起随步末计量落账本（`journalStep` meter → `StepMeter.stopReason` → `ProjectedStep.stopReason`，原值不归一——诊断字段） |
| 流 `end` 帧 | `packages/ac-envelope-core/src/stream.ts` | 流级三词 `ok` / `interrupted` / `error`——由步级停因映射（`stop`→`ok`、`error`→`error`、其余→`interrupted`）；桥接只判帧形不读词 |

适配器归一现状（2026-12-06 盘点）：

| 适配器 | 映射 | 未归一的差异 |
|---|---|---|
| OpenAI（completions / responses） | `finish_reason` 原值；responses 的 `response.incomplete` → `length`；**cr-1761 流完整性哨兵**：流 EOF 未见任何停因片 → 合成 `error`；流内顶层 `error` 对象 → 抛错（HTTP 200 内的业务错误，GLM 形态） | 非标准 finish_reason（GLM `sensitive` / `network_error`）原值透传，由 ac-llm `chat()` 按截断词表收敛为 aborted + streamError（词表 `STREAM_TRUNCATION_STOP_REASONS`） |
| Anthropic | `mapFinishReason`：`tool_use` → `tool_calls` | `end_turn` / `max_tokens` 原值（与 OpenAI 的 `stop` / `length` 不同名） |
| Gemini | `mapGeminiFinishReason`：`STOP` → `stop`；请求级 `promptFeedback.blockReason` 原值 | `MAX_TOKENS` 与安全拦截词原值 |
| Ollama | 无停因字段：done 行按有无工具调用给 `tool_calls` / `stop` | — |

循环不按停因词分支（工具步看 `toolCalls.length`、自然收束看「无工具调用」），故未归一不影响行为。cr-1761 的两处例外都是**残缺响应**判定而非「模型停了」的分支：ac-llm `chat()` 对截断词表内的停因收敛 aborted；循环对「末步无正文 + 无工具 + 无 usage」兜底 error 收束——此前这类服务端中途截断被当成 completed 并投递空终稿（2026-12-15 实锤：GLM 推理 27s 后流终止，run 标 completed、零反馈）。

## 七、不在本词表内

| 词汇 | 归属 |
|---|---|
| 配对条目状态 `settled`（终稿已配对、待回发——cr-1620 自 `completed` 改名：与收束词 `completed` 在同一表达式里同屏异义；盘面旧词兼容读） | 消息账状态机（`ac-inbound-core` `PairingStatus`），不是 run 事实 |
| harness 网关的 `stop` / `timeout` / `aborted` | 外部 CLI 回合的词，另一族 |
| usage 审计行的 `finish` | run 收束词透传（`usage-run` 信），无读方分支 |

> 变更登记：cr-1616 2026-12-06 成文；cr-1618 2026-12-06 批 2（规则 6 / 7、派生判断两行、映射点增读侧投影）；cr-1619 2026-12-06 批 4（规则 5 落地、规则 8、§六步级词表）；cr-1620 2026-12-06 相邻撞名（配对状态改 settled，§七）；cr-1621 2026-12-06 收官（交接档归档 archive/session/）；cr-1761 2026-12-15 流截断收敛（§六：OpenAI 适配器哨兵、截断词表、stopReason 落账本）。
