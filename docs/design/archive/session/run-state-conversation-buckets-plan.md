# run 生命周期收口与 runState 分桶：实施计划（run-state-conversation-buckets-plan）

> 性质：实施计划——[run-state-conversation-buckets.md](../../session/run-state-conversation-buckets.md) 的分批切分、测试标准与验证目标。结构裁决在设计档，本文不重复论证。
> 状态：已冻结归档 · cr-1609 2026-12-06 成文 · cr-1615 2026-12-06 实施完毕归档（A–F 各批 cr-1610 ~ cr-1614、收尾 cr-1615；各批相对本档的偏差见 cr/logs/cr-1610 ~ cr-1614 与设计档 §5.2 实施注）。
> 读者：实施任一批次的人（含新开工的 Agent 会话）——**先通读设计档，再读本档自己的批次**。

## 一、给新会话的开工须知

1. 先读设计档全文，再读本档。设计档 §十 是裁决记录，与代码现状冲突时以裁决为准，终稿里列出偏差。
2. **行号以现码为准**——本档写的落点是 2026-12-06 的锚点，前序批次会移动它们。
3. **只跑定向测试**，全量留到收尾一次跑完（定向命令见各批「测试标准」）。
4. CR：设计成文已取 cr-1609；各批开工前 `node cr/cr.mjs append "..."` 取各自的号，不许编造、不许复用；细节写 `cr/logs/cr-<N>.md`。
5. 动了宿主侧装载行（`apps/host`、`ac-shell-conversation` 以外的宿主包）→ `restart_host`；动了壳侧装载行（`ac-agent-loop`、`ac-shell-conversation`、`ac-ask-questions`）→ `restart_shell`。同一轮内只调一次、收尾后再调。双面装载的包（`ac-ledger` 一类）两侧都要重启。
6. 设计与现实冲突时按设计意图做，终稿明确列偏差；不静默改设计，也不停下来空等。
7. 本机有未推送的 109 个提交，**不要 push**，不要动 `scripts/brief-gap-check.cjs`（无关的未跟踪文件）。

批次依赖：

```
A（ask 去挂起 + run-idle 退役）─┐
                              ├─▶ D（看护按相位 + 三级只通知）─▶ F（收尾）
B（相位 + 分桶快照）───────────┤
                              └─▶ E（前端迁移）────────────────┘
C（看护三级只通知）—— 可独立先行
```

- A 与 B 互不依赖，可并行（A 动 `ac-ask-questions` / `ac-agent-loop`；B 动 `ac-shell-conversation` / `apps/host` / `ac-host-webui`）。**两者都动 `ac-agent-loop/src/service.ts` 的不同区域**：A 删自然停点段，B 在循环里加相位打点——并行时约定 B 先合、A 后合，或干脆串行。
- C 只改 `ac-inbound-row` 的看护动作，独立于 A / B，可以先做。
- D 依赖 B 的快照形状与 A 的「等人归会话」。
- E 依赖 B 的 RPC 载荷。

## 二、分批切分

| 批 | 内容 | 前置 |
|---|---|---|
| **A** | `ask_questions` 去挂起：删挂起等待监听器与无人会话 10 分钟期限；`loop/run-idle` 接缝退役；子 Agent `asking` 状态退役 | — |
| **B** | 相位与分桶快照：循环暴露 `phaseOf`；`runState()` 按会话分桶带 run / queue / pending；`peek()` 透传；镜像类型单源；`runs/snapshot` 出 `activity[]` 并更新指纹 | — |
| **C** | 看护第三级降为只通知 | — |
| **D** | 看护按相位判定：删账本修改时间判据，读快照相位；任务账等人归属改按会话 | A、B |
| **E** | 前端迁移：运行矩阵与跟踪面板读 `activity[]` | B |
| **F** | 收尾：全量测试、文档回写、归档档状态行 | A–E |

### 批 A · ask 去挂起与 run-idle 退役

改动面：

| 文件 | 内容 |
|---|---|
| `packages/ac-ask-questions/src/index.ts` | 删 `loop/run-idle` 监听器（挂起等待段）与 `suspending` 集合；三态分流改两态（run 活着 → 步边界注入；run 已死 → late-reply 唤醒）；发起体去掉 `noReply` / `noReplyDeadlineMs`；工具描述与返回文案改为「提问后 run 收束，回答到达自动唤起」；`openByRun` 保留 |
| `packages/ac-agent-loop/src/service.ts` | 删自然停点处的 `loop/run-idle` waterfall 及其注入面装配；续走分支随之删除 |
| `packages/ac-agent-loop/src/events.ts` / `contract.ts` | `loop/run-idle` 事件词汇退役；`LoopRunCall.inject` 若只剩 `before-run` 使用则注释收窄 |
| `packages/ac-agent-loop/tests/run-idle.test.ts` | 删（接缝已不存在） |
| `packages/ac-ask-questions/tests/suspension.integration.test.ts` | 改写为「ask 步 → 自然停收束 → reply → late-reply 唤起新 run」；挂起相关用例删 |
| `packages/ac-ask-questions/tests/unattended.test.ts` | C 组（无人桶超时兜底）用例改为「无人桶 payload 不带 deadline」；B 组（peer 路由）保留 |
| `packages/ac-shell-subagent/src/service.ts` | `awaitReplyThenAsk` / `pendingAskOf` 退役；`awaitOp` 只返回终稿或 null；`SubagentAsking` 类型与 status 的 `asking` 取值退役；`brief` 的状态合成去掉 asking 分支 |
| `packages/ac-durable-interaction/src/types.ts` | `NO_REPLY_TIMEOUT_MS` 若审批侧仍引用则保留并改注释，否则删 |
| 归档档 `docs/design/archive/session/ask-questions-suspension-plan.md` | 状态行标「挂起形态已被 run-state-conversation-buckets.md 取代」——归档档只改状态行，正文冻结 |

注意事项：

- `before-run` 的 `call.inject` 注入面**保留**，技能正文等起始材料仍走它。只删 `run-idle` 那一处装配。
- run_code 预算冻结（`packages/ac-run-code/src/tool.ts`）**保留**，注释里把「ask_questions 已即返」改成「豁免源 = 审批卡」。
- 子 Agent 的 `answer` 动作（父代答）保留：子提问后收束，父仍可回答，回答走 late-reply 唤醒子。`hint` 文案里「挂起」「deadline 超时」的说法要改。

### 批 B · 相位与分桶快照

改动面：

| 文件 | 内容 |
|---|---|
| `packages/ac-agent-loop/src/service.ts` | 新增服务方法 `phaseOf(conversationId)`；run 内三处打点：进入模型调用前 → `thinking`；工具执行前 → `acting`（记工具名与时刻）；run 收束 → 清除 |
| `packages/ac-shell-conversation/src/service.ts` | `runState()` 改为 `conversations[]`：每个有活动的会话一桶，`run` 取自 `activeRuns` + 循环相位，`queue` 取自会话机，`pending` 取本壳交互存储里该会话的未答复记录 |
| `apps/host/orchestrator.ts` | `RunStateSnapshot` 改为分桶形状并作为类型单源导出；`peek()` 按新形状抄写，老壳回执（`runs[]`）回填为无相位的桶 |
| `apps/host/shell-state-poller.ts` | 引用单源类型（逻辑不变） |
| `apps/host/boot.ts` | 镜像端口类型改引用单源（删手写的三字段形状） |
| `packages/ac-host-webui/src/face-ops.ts` | `pollerSnapshot` 类型改引用单源；`runningOf` 改名并返回分桶；`runs/snapshot` 载荷 `running[]` → `activity[]`；指纹纳入相位 / 工具名 / since / 排队 id / 等人 id，`step` 不进 |
| `packages/ac-host-webui/src/web-api.ts` | `conversation/stats` 与 `session/history` 的活跃集取 `activity` 里 `run` 在场的条目拍平（两读面的载荷形状不变） |

注意事项：

- 跨包引用类型走各包的导出面，不深路径 import（依赖检查 R3 会拦）。
- `step-started` 事件载荷带完整消息数组——相位打点只读参数不拷贝。
- 并发工具：`tools` 是数组，全部结束后才切回 `thinking`。

### 批 C · 看护第三级只通知

改动面：`packages/ac-inbound-row/src/service.ts` `custodyIntervene`——`record.level === 'stop'` 分支由 `ticketStop` 改为投升级信（复用 `custodyEscalate` 的投递路径，文案注明「已连续 N 次介入未改善，未自动撤回」）。`ticketStop` 保留给面板手动 stop。

### 批 D · 看护按相位判定

改动面：

| 文件 | 内容 |
|---|---|
| `packages/ac-inbound-row/src/custody.ts` | 配置：`stallMs` → `thinkingMs`（模型调用相位超时）与 `queuedMs`（排队超时）；删账本写入时长判据的常量与说明 |
| `packages/ac-inbound-row/src/service.ts` | 注入快照读端口（`rowOptionsFor` 接线，与 `shellControl` 同口）；`sweepStall` 改 `sweepPhases`：`pending` 非空跳过；`acting` 不按时间判；`thinking` / `queued` 超阈值才介入，介入前仍先对账；`lastWriteOfConversation` 调用删除 |
| `packages/ac-host-rows/src/`（inbound 行的装配处） | `rowOptionsFor` 增快照端口注入 |
| `packages/ac-ticket-core/src/index.ts` | 等人归属：`blockers` 的归属判据由「在飞且已绑 run」改为「该会话最近的派活」 |
| `packages/ac-inbound-row/src/service.ts` | 交互开 / 关的 blocker 归属随之调整 |
| `packages/ac-inbound-row/tests/ticket-ledger.test.ts` | 看护用例改写为相位判据；补「等人的会话不判停滞」「acting 跑很久不介入」 |

### 批 E · 前端迁移

改动面：`packages/ac-client-ui-runview/client/index.ts`（载荷类型、`activity` 映射、矩阵运行中格、`runningTotal` 口径）、`RunTrackingPanel.vue`（列表读 `activity`，新增「排队中」「等人中」分组）。测试：`packages/ac-client-ui-runview/tests/`。

### 批 F · 收尾

1. 全量：`pnpm test`（all 档）+ `pnpm webui:typecheck` + `pnpm build:channel` + `pnpm webui:build`（动了通道包，两个构建成对跑）。
2. 文档回写：`docs/design/platform/superagent-tickets-plan.md` §3.5 改为相位判据与只通知；`docs/design/platform/superagent-architecture.md` §4.3 与「等人」定义同步；`docs/design/session/run-status-state-machine.md` 状态行加一句「相位真源见 run-state-conversation-buckets.md，本档推导逻辑降为兜底」；`docs/README.md` session 行加本设计与计划档。
3. 设计档状态行改「已实施」，本档按收官判据归档。

## 三、测试标准（过程门）

| 批 | 必跑 |
|---|---|
| A | `npx vitest run packages/ac-ask-questions packages/ac-agent-loop packages/ac-shell-subagent` + `pnpm typecheck` + `pnpm check:deps`（动了事件目录） |
| B | `npx vitest run packages/ac-shell-conversation packages/ac-agent-loop apps/host packages/ac-host-webui` + `pnpm typecheck` + `pnpm check:deps` |
| C | `npx vitest run packages/ac-inbound-row` + `pnpm typecheck` |
| D | `npx vitest run packages/ac-inbound-row packages/ac-ticket-core` + `pnpm typecheck` |
| E | `npx vitest run packages/ac-client-ui-runview` + `pnpm webui:typecheck` + `pnpm build:channel` |
| F | `pnpm lint` + `pnpm test` 全量 + 两个 webui 构建；`node cr/cr-git.mjs check` |

定向 vitest 一律带独立数据根：`$env:AGENTCHAT_DATA_ROOT = sandbox/test-home-<批次>`（防与主进程并发写同一数据根）。

运行时验证：改了装载行源码，测试全绿不等于生效——按须知第 5 条重启后再验。

## 四、验证目标（目的态断言）

| 批 | 做完后世界应有的样子 |
|---|---|
| A | 模型调用 `ask_questions` 后停步 → run 正常收束（账本有 run-end），不存在「挂起中」的 run；此后回答 → 新 run 被唤起，答案进上下文；run 仍在跑时回答 → 步边界注入（行为不变）；无人会话提问不带期限；全仓 `loop/run-idle` 零引用（源码、测试、类型）；子 Agent 提问后父 `await` 拿到终稿而非 `asking` |
| B | `runState()` 应答为 `conversations[]`；壳里一个在跑工具的 run，`runs/snapshot` 的 `activity` 里能看到 `phase: acting` 与工具名；**相位变化而 run 不变时 digest 步进**；`step` 递增时 digest 不变；老壳回执仍能进快照（无相位桶）；`conversation/stats` 与 `session/history` 载荷与改前逐字段一致 |
| C | 人为让看护命中三次 → 票仍非 cancelled、在飞 run 未被中断、判定会话收到第三封升级信且写明「未自动撤回」；面板手动 stop 仍撤回 |
| D | 工具调用持续 30 分钟无账本写入 → 零介入；会话有未答复提问 → 零停滞介入；模型调用相位超阈值 → 先对账再介入；排队超阈值 → 判定会话在配对表过期前收到升级信；`custody` 配置里不再有 `stallMs` |
| E | 运行矩阵的运行中格与改前一致；跟踪面板能显示排队中、等人中；通道包构建后页面加载零控制台错误 |
| F | 全量测试全绿；设计档状态为已实施；无文档仍把 `stallMs` 或 run 挂起当现行事实 |

## 五、不在本计划内

| 项 | 去向 |
|---|---|
| 审批卡在 run 中断 / 壳重启后无人关闭 | 独立缺陷，随「可恢复续跑」设计另行排期（设计档 §5.4） |
| 会话状态行（`deriveRunStatus`）读快照相位取代猜测 | 后续批，依赖 B |
| 任务账结局口径（max-steps / veto 被归一成 ok） | 独立欠项，见 superagent-tickets-plan |
| 票面保留策略 | 独立欠项，无归属批次 |
| B7 事件源生产接线 | 独立欠项 |

> 变更登记：cr-1609 成文。