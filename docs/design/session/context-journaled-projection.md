# 上下文材料落盘确证投影（context-journaled-projection）

> 性质：域深设计——注入 / 会话级 context 行从「帧先于落盘 + 定时重拉」改为「落盘即投影推送、前端按锚原位吸收」的终态规格；附注入链架构优化的三方向裁决。
> 状态：现行 · cr-2224 2026-12-30 成文（实施 cr-2225 方向 1 / cr-2226 方向 2）
> 读者：动 `ac-wire-format/src/ledger-projection.ts`、`ac-post-office/src/stream-bridge.ts`、`ac-client-ui-conversation/client/feed-core.ts` 注入卡路径，或 `ac-ledger` 注入消费点、`ac-agent-loop` run 身份的人。

## 一、设计目标

1. 注入卡从上屏到可展开不再依赖 500ms 去抖 + 全量首屏重拉：durable 行落盘即推送到前端。
2. 直播卡与权威行是**同一份事实的两次更新**，不再存在「直播卡是唯一载体」的窗口；首屏重拉回归对账本职（收束 / 重连 / 丢帧兜底）。
3. run 身份不变量：loop 内 `request.runId` 恒非空；注入消费点不再为空串兜底。

## 二、背景与根因

| 环节 | 事实 | 出处 |
|---|---|---|
| 事件先于落盘（刻意） | `recordContext` 与 `loop/inject-consumed` 消费点都先 emit `session/context-injected`、再 `journalInject`；journal IO 挡在帧前会让续跑帧（step-started / delta）超车 | `ac-shell-conversation/src/service.ts` recordContext 注；`ac-ledger/src/service.ts` 消费点注 |
| 帧正文按阈值裁 | 直播帧只带 ≤ `INJECT_INLINE_MAX_BYTES`（4096 B）的正文，超阈值「落账后重拉同锚吸收」 | `apps/shell/boot.ts` `contextInjectedFrameOf`（cr-2188 / 2189） |
| 账本行不投影 | cr-976 裁决「inject 行不投影——由直播帧承载」，前提是「journaled inject 与该帧**同锚同时发射**」 | `ac-wire-format/src/ledger-projection.ts` 文件头；`archive/session/live-pipeline-event-projection-plan.md` 实施补充裁决 |
| 前端感知账本变化的唯一通路 = 重拉 | 500ms 是猜的常数；大会话每次 100–200KB；cr-2223 之前重拉还以「run 在途」为门保留直播行 → 卡闪没（cr-2223 已按锚保留） | `feed-core.ts` `scheduleSettlementReload` 注；cr-2222 / cr-2223 |

**根因陈述**：「同时发射」不成立——帧在 fsync 之前，且帧正文被阈值裁。于是账本行到达前直播卡是唯一载体，而前端的权威感知只有定时重拉这一条路。cr-2223 的按锚保留是前端容忍（兜底层），不是结构修。

**落盘通知链本就完整**：writer `onAppend` → `ledger/event-appended`（含 `type:'inject'` 行）→ 壳 boot `ledger-event` 旁带帧 → 宿主 `ShellStreamBridge` → `projectLedgerAppend` → 前端帧。缺的只是：投影函数不投影 inject / context 行、前端无吸收 case。

## 三、终态规格

### 3.1 帧词汇 `context/journaled`（帧族 `<名词>/journaled`，与 `step/journaled` 同形）

`args[0]` 载荷：

| 键 | 语义 |
|---|---|
| `agent` / `conversationId` | 路由键（旁带帧 meta） |
| `seq` | 落盘行 seq（帧身份 = 事件身份） |
| `anchor` | 注入身份：`message_id ?? injectionId ?? 'jinj-' + run + '-' + seq`——与 `fold.ts` 投影历史行的 `message_id` 同式，前端 `persistedMsgId` 同锚 |
| `run?` | run 键（会话级 context 行可缺席） |
| `source` | `injectSource ?? source ?? 'inject'` |
| `label?` / `origin?` / `payload?` / `delivered?` | 展示数据面逐键随行 |
| `content` | 全文（不受直播帧阈值裁） |
| `attachments?` | 账本附件（steer 插话图片等） |
| `ts` | 行 timestamp |

投影规则：`type:'inject'` 行与 `role:'context'` 行**逐行一帧**；收束切片（含 run-end）仍只产 `run/settled`；compaction / 入站 message 行不投影（读面重拉覆盖，口径不变）。

### 3.2 前端吸收语义

- **只吸收、不建行**：按 `agent + conversationId` 路由到分区，在 `rawMessages` 里找 `role:'event' && persistedMsgId === anchor` 的直播行；命中 → `contextContent`（直播值缺席时）、`files`（帧 attachments 经 `attachmentFilesOf`，与历史行吸收同映射）补入；未命中 → 无操作（IM 档不建卡 / 帧丢失 / 分区未落首屏——历史重拉覆盖）。因此 cr-976 担心的「双渲染」不成立。
- `session/context-injected` 帧继续承载「上屏 + label + bytes + run + 小体积正文」；**其触发的 500ms 重拉退役**。
- `loadInjectBodies`（用户点开载入中的卡 → 立即强制重拉，cr-2164）保留为丢帧兜底。
- cr-2223 的有锚直播行按锚保留（`strayAnchored`）保留为对账兜底（重连 / 丢帧时仍需要）。

### 3.3 run 身份（方向 2 校准）

| 事实 | 出处 |
|---|---|
| 壳 `driveRun` 在 `agentLoop.run` **之前**已铸 `'run-' + env.requestId` 并写进 runRequest | `ac-shell-conversation/src/service.ts`（`runId = 'run-' + env.requestId` → `runRequest` → `agentLoop.run`） |
| 生产源里 `agentLoop.run` 只有两个调用方：壳 driveRun（runId 非空）、ac-bench（不传 → loop 自铸） | `git grep agentLoop.run` |
| 主路径 `loop/inject-consumed` 的 runId **恒非空**；cr-2221 的 `''` 兜底在生产里是死代码（其测试直接 emit `''` 构造） | `ac-ledger/tests/cr2221-inject-dead-window.test.ts` |

裁决：loop 铸号条件 `=== undefined` → `!runId`（空串视同缺席，run 身份恒非空）；ac-ledger 消费点 `''` 分支退役（`!runId` 与 `undefined` 同归早退）。壳 `recordContext` 的「run 不活跃 → 直落会话级 context 行」**保留**——那是合法的无 run 态（迟到作答 / 空闲期上下文），不是时序窗口；其行经 §3.1 投影同样得到推送。

## 四、与代码的映射点

| 文件 | 改动 | CR |
|---|---|---|
| `packages/ac-wire-format/src/ledger-projection.ts` | `CONTEXT_JOURNALED_FRAME`；`projectLedgerAppend` 投影 inject / context 行；文件头词汇映射 | cr-2225 |
| `packages/ac-post-office/src/stream-bridge.ts` | 零代码改动（投影帧通用转发）；注释补帧词 | cr-2225 |
| `packages/ac-client-ui-conversation/client/feed-core.ts` | `case 'context/journaled'` 按锚吸收；`session/context-injected` 撤 500ms 重拉；相关注释 | cr-2225 |
| `packages/ac-agent-loop/src/service.ts` | 铸号条件 `!request.runId` | cr-2226 |
| `packages/ac-ledger/src/service.ts` | 消费点钩子退役 `''` 分支 | cr-2226 |

## 五、三方向裁决（用户 2026-12-30 提案）

| 方向 | 裁决 | 理由 |
|---|---|---|
| 1 落盘确证推送 | 采纳 | 复用既有落账通知链，只补投影与吸收；消灭唯一载体窗口，重拉回归对账本职 |
| 2 runId 前移 | 校准为加固 + 死代码退役 | 主路径已满足「runId 在 loop 前铸好」；剩下的是让不变量显式、撤掉按误诊写的兜底 |
| 3 seq 调用时预铸 + 帧带 seq | 不做 | 唯一受益者是「改成先落盘再发帧」；方向 1 落地后帧在前无害，动 writer seq 不变量（seq 须与文件序一致）零受益 |

## 六、候选后续（不在本批）

- 直播帧正文阈值 `INJECT_INLINE_MAX_BYTES`（cr-2188）在本设计后成为第二正文源——可退役为「直播帧不带正文、`context/journaled` 恒带」（跨壳 / 桥 / 前端三处白名单，另立 CR）。
- `context/journaled` 帧丢失时的载入窗口 = 载入态 + `loadInjectBodies` 兜底（事实在日志，可接受）。

## 七、验证

- 单测：`p3-ledger-projection`（inject / context 行投影、收束切片只产 run/settled、compaction 不产）；feed-core cr-2225 用例（吸收正文 / 不建行 / IM no-op / 注入帧不再调度重拉）；loop 空串铸号；消费点钩子 `''` 早退。
- 阶梯：typecheck / test:unit / check:deps / 定向 eslint；契约改动 → `pnpm test` 全量；`test:integration`；`build:channel` + `webui:build` 配对；壳 + 宿主双侧重启（ac-ledger 双面装载、stream-bridge 在宿主、loop 在壳）；真机复验：新会话 → 「你好」→ 注入卡全程在场且可展开，ws 可见 `context/journaled` 帧。
