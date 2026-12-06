# run 收束词表统一交接（run-finish-vocabulary-handoff）

> 性质：交接——run 收束词表统一（批 1 已收口）的现场快照：词表与落点、存量迁移结果、未竟批次与接力入口。本档是起点索引，不是二次事实源。
> 状态：现行 · cr-1616 / cr-1618 / cr-1619 2026-12-06 · 主档 [run-finish-vocabulary.md](run-finish-vocabulary.md)（词表 + 规则 + 映射点）。cr-1618 2026-12-06 批 2（消费端）与 cr-1619 2026-12-06 批 4（步级改名 + 中断原因入账）落地。**批 1 已实施并提交（c2cfb1ce / 27c566f0 / 74ade317，未 push）；批 2（cr-1618）、批 4（cr-1619）已实施——§三 #1–#5 ☑；#6 见该行。**
> 读者：接手后续批次的会话（开工前通读本文 + 主档；动某一批前再读对应落点）。

## 一、批 1 落成面
决策链：cr-1583「outcome 钉在帧面」→ cr-1598 B0 按三词词表实现（差异只写进注释）→ cr-1613 分桶计划标为独立欠项 → **cr-1616 词表定稿 + 批 1 实施**。

| 面 | 内容 | 落点 |
|---|---|---|
| 词表 | `completed / max-steps / veto / error / interrupted`；`stop` · `ok` 别名废止；合并只在消费端；读侧词外表落 `error`；写侧词外拒写 | 主档 §一 / §二 |
| 类型与词集单源 | `RunFinish`、`RUN_FINISH_WORDS`、`isRunFinish`、`runFinishOf` | `packages/ac-ledger-core/src/events-core.ts` |
| 循环结果 | `LoopFinish`（字面量并存，对拍用例锁同集）；自然收束 `completed` | `packages/ac-agent-loop/src/contract.ts` |
| 壳收束 | 循环结果原样入账（删并词三元）；`recentSettled` 同词 | `packages/ac-shell-conversation/src/service.ts`（`agentLoop.run` 之后） |
| 账本写面 | `settle` / `runEnd` 枚举校验 | `packages/ac-ledger/src/writer.ts` |
| 收束帧 | `finishOf` 原样入帧 | `packages/ac-wire-format/src/ledger-projection.ts` |
| 任务账 | 两套类型合一；`outcomeOf`：ok ⇔ completed；结算点词外不落盘 | `packages/ac-ticket-core/src/index.ts` |
| 通道行 | `runFinishWordOf`；对账回读五词白名单；无正文失败文案判 completed | `packages/ac-inbound-row/src/service.ts` |
| 宿主对账 | poller `run-settled` 原样入帧；缺词的条目不产事件 | `apps/host/boot.ts`、`apps/host/orchestrator.ts` |
| 前端 | `run/settled` 五词分支：completed 才算完成并后台唤回；max-steps / veto 终稿照显示 | `packages/ac-client-ui-conversation/client/feed-core.ts` |
| 对拍用例 | 账本 ≡ 帧（运行时词集）≡ 循环结果（类型互可赋值）；票面 ≡ 账本 | `packages/ac-host-rows/tests/run-finish-vocabulary.test.ts`、`ac-inbound-row/tests/ticket-ledger.test.ts` |

验证（提交前）：`pnpm typecheck` / `pnpm webui:typecheck` / `pnpm check:deps` / 定向 eslint 通过；`pnpm test` 全量 562 文件全绿；通道包与宿主前端成对构建成功。运行时：`restart_host` + `restart_shell` 已兑现（宿主 pid 49748）。

存量迁移（本机，一次性，已完成）：票面 `meta/inbound-tickets.json` 10 条派活 `stop` → `completed`（备份 `sandbox/cr-1616/inbound-tickets.backup-2026-12-05.json`）；账本校验扫 2433 文件 / 11323 行 run-end，词外表 0，零改写。脚本留档 `sandbox/cr-1616/`（不入库）。

## 二、开工须知

1. 先加载仓库开发技能（`agentchat-dev`）与 `cr` 技能：**每批动手前 `node cr/cr.mjs append … --status doing`**，收口 `set <N> done` + 写 `cr/logs/cr-N.md`；功能提交与台账提交分开。
2. 改了宿主侧装载行 → `restart_host`；改了壳侧装载行 → `restart_shell`。账本是双面装载包（写面在壳、读面在宿主），动它两侧都要换。
3. 动了 `ac-client-ui-*` 的 client 面跑 `pnpm --filter ac-ui-app build:channel`；动了 `apps/ui/client/shared-modules.ts` 共享面（含 `feed-core.ts`）须与 `pnpm webui:build` 成对跑。
4. ~~没核到的两处~~（cr-1619 已核）：`apps/` 下无代码消费流 `end` 帧的词（只有 `apps/host/tests/e2e-webui.test.ts` 断言帧透传；桥接只判帧形）；各适配器对步级停因的归一现状见主档 §六。
5. 工作区有两处与本交接无关的既有内容，不要顺手提交：`cr/logs/cr-1317.md` 的在途修改、未跟踪的 `scripts/brief-gap-check.cjs`。

## 三、未竟事项

| # | 项 | 现状与落点 | 前置 |
|---|---|---|---|
| 1 | ☑ **批 2 · 非 completed 的历史投影标注**（cr-1618） | 已落成：`ac-ledger/src/fold.ts` `finishMarksOf` → `ViewRow.finish` / `finishLabel`（终稿行 / 盲区行）；前端链栏段 + 纯文本轮注直出标注 | — |
| 2 | ☑ **批 2 · 结束通知写明失败原因**（cr-1618） | 已落成：`dispatchCauseOf`（收束词标注 / 显式结算 reason）+ 收束态按词写明 + `roundRestLine`（同轮其余派活连同原因）；标注单源 `RUN_FINISH_LABEL` | — |
| 3 | ☑ **批 2 · veto 收束匹配到票**（cr-1618） | 已落成：run-end 行带驱动信封 `envelopeId`（独立键——复用行级 `requestId` 会撞 `deleteConversationRow` 的按键删行）→ 收束帧直通 → `PairingTable.bindUnstarted` 结构补绑 → 两账当场结算。边界：只覆盖派活条目；重启窗口内的 veto 收束帧不重放 | — |
| 4 | ☑ **批 4 · 步级 `finish` 改名 `stopReason`**（cr-1619） | 已落成：`LlmStreamChunk` / `LlmChatResult` / `LoopStepRecord` 与四适配器的 `finish` → `stopReason`（只改名不改值）；流 `end` 帧字段同名、值保持 `ok / interrupted / error`；步级词表与适配器归一现状立主档 §六。harness 族与 `ac-bench` 的 run 级 `finish` 不动 | — |
| 5 | ☑ `interruptReason` 入账本行（cr-1619） | 已落成：`SettleFacts.interruptReason` ← 壳收束 `result.interruptReason` → run-end 行 → `RunEndEvent.interruptReason`；`settle` / `settleRun` 的可选尾参随之收编为 `SettleFacts` 对象。`type` 现仅 `user-abort`（一切 signal 中止同词）——按来源分词、以及「人停是否记 cancelled」仍另议 | — |
| 6 | ☑ 相邻撞名（cr-1620） | 已落成：配对条目状态 `completed` → `settled`。**核义纠偏**：它陈述「终稿已配对、待回发 / 通知在飞」（与 `settledAt` 同源，见 inbound-channel-plan §4.2 状态图），不是「被合并」——故未取 `merged` 而取 `settled`；盘面旧词 `fromJSON` 兼容读（留痕期 24h 自然轮换）。harness 网关的 `stop / timeout / aborted` 另一族，不动 | — |

任务账侧另有两个与词表无关的欠项，出处见 `docs/design/platform/inbound-implementation-map.md` 六之四的「未落地面」：票面保留策略无归属批次（现靠读面上限 200 + omitted 兜底）；配对表侧无对账（停滞扫补上结局的派活，其配对条目仍 pending 到超时告知）。

## 四、接力入口

- 读：主档全文 → 本文 §三挑批次 → 对应落点的源码头注释。
- 批 2 建议顺序：先做 #3（veto 可匹配，行为缺陷）→ #2（文案）→ #1（读侧投影 + 前端，需成对构建）。
- 批 2 验证目标（做完后世界应有的样子）：步数耗尽的派活收束后，判定会话收到的信写明原因；veto 的派活当场结算为 failed（不再等 30 分钟）；历史视图里非 completed 的 run 有可读标注且刷新后仍在。

> 变更登记：cr-1616 2026-12-06 成文。
