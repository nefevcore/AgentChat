# 任务域实施计划（superagent-tasks-plan）

> 性质：实施计划——super-agent 任务域（`ac-task-core` + `tasks` 行）与各缺口的交付项、分批切分与验证目标。结构裁决在 [superagent-architecture.md](superagent-architecture.md)，本文不重复论证。
> 状态：现行 · cr-1585 2026-12-04 成文（从 superagent-architecture.md 下潜；内容来源 cr-1582 / 1583 / 1584）。
> 读者：实施 G0–G7 任一批次的人；对照现码找落点的人。

## 一、背景与根因

任务态现寄生在 `ac-inbound-core` `PairingTable`：一条分派 = 一个「任务」，无任务身份、无多会话、无重派、无取消、不记结局。cr-1582 设计的账形态（`TicketTable` 与 `PairingTable` 同库同写入口）在复审中被判定为「投影按独立账的重量建」——详见架构档 §1.2。

根因一句话：**任务态的写事件全是消息事件的下游，但它需要一个不被消息账裁剪、不被通道行生命周期绑定的归属。** 解法是独立域而非独立账。

## 二、现状对照（实施前的基线）

| 事实 | 落点 | 对实施的影响 |
|---|---|---|
| `run/settled` 帧 = `run-end` 行 durable 落盘投影 | `packages/ac-post-office/src/stream-bridge.ts` L104（cr-976 B 案） | 任务域订阅它 = 消费账本事实，不是传输层回调 |
| `run-started` 帧透传 `runMeta` | 同上 L98 | `meta.ticketId` 可跨壳到达任务域——路线 B 的可行性前提 |
| 帧面发出方 | `packages/ac-host-webui/src/host-web.ts` L286 `post-office/frame-projected` | 任务域与 inbound 行订阅同一事件 |
| `DurableInteraction` 无 runId，只有 `key`（= conversationId） | `packages/ac-durable-interaction/src/types.ts` L50 | 等人归属只能按会话推 |
| `ac-conversation.removeQueued(agentId, conv, id)` | `packages/ac-conversation/src/service.ts` L513（持久化 + 广播） | 取消的「未起派活」有确定撤回面 |
| 入站处理序：白名单 → 补发 → **交互答复** → 幂等 → 登记合并 | `packages/ac-inbound-row/src/service.ts` `onInbound` L553 / `tryAnswerInteraction` L1372 | 强度 Gate 插在幂等之后；交互答复豁免判定 |
| `pendingInteractions` 按 openid 单槽 | 同上 L1343 | 多任务并发 ask 后开覆盖前开——须改 FIFO |
| pending 表 `dispatchNote.slice(0, 60)` + `PENDING_TABLE_LIMIT` | 同上 `receptionText` L1042–1057 | 任务表投影不得照搬截断 |
| timer 唤醒 `origin:timer` + `delivery:steer` + 自会话键 | `packages/ac-host-rows/src/timers-row.ts` L1374（cr-1543） | G4 改投递落点时的现状基线 |
| worker run 不带 `inboundRequestId` | dispatch 信封 `meta` 只绑配对条目 | `reply` 对 worker 不可用——I6 现状即正确 |

## 三、任务域规格（G0 实现依据）

### 3.1 事件表（状态唯一写入口）

| 事件 | 谁发 | 效果 |
|---|---|---|
| register（不带 ticketId） | 任何源 | 铸新账 + 首派；`hold` → 派活记 `held` |
| register（带 ticketId） | 同上 | scope 须一致、cancelled 拒；observed 即升 explicit；done / recoverable 开新轮；追加派活 |
| observe | inbound（inferred 触发） | 铸 observed |
| run-started 帧 | 帧面 | `runMeta.ticketId` 在场 → 填派活 runId、建索引 |
| run/settled 帧 | 帧面 | 索引命中 → 记 outcome（ok ⇔ `finish = stop`）、`finish` 落条目；未关闭 interaction 出账；同 ticket 同会话有 held → 发 `task/dispatch-release` |
| interaction 开 / 关 | `durable-interaction/*` | 按 `key` 查「该会话在飞且已绑 run 的派活」归属 blocker；不参与结算 |
| settle（显式） | inbound（投递失败）/ 看护（超时、通道停用） | 记 outcome |
| cancel | 面板 RPC / 看护 | → cancelled；发 `task/cancelled { ticketId, requestIds[] }` |

```
在飞派活 = 无 outcome ∧ 未 cancelled（任务域自持，不查回发账）
cancelled     已撤回
observed      只登记、未升 explicit
working       有在飞派活（含 held）
recoverable   无在飞，本轮有 failed
done          无在飞，本轮全部 ok
```

### 3.2 规则

| 规则 | 内容 |
|---|---|
| 身份 | ticketId 与 requestId 正交；`origin[]` 只记触发来源 |
| 轮次 | 已收束再派 = 开新轮；扇出多派活全 ok 才 done |
| 续投 | 带 ticketId；不带则铸新——宁可多开，不可错并 |
| 幂等 | 入站重投由配对表拦；判定重放的重复铸账不去重 |
| 留痕 | 已收束与 observed 按保留期裁剪（锚 = endedAt / createdAt） |

### 3.3 取消边界（I8）——两域协作

| 面 | 落点 | 保证 |
|---|---|---|
| 账 | 任务域 cancelled；此后 register 一律拒；held 派活直接作废 | 确定 |
| 未起派活 | `task/cancelled` → inbound 对配对表里仍 pending 且未绑 run 的条目调 `removeQueued`；已绑 run 的不动 | 任务域确定 + inbound 尽力 |
| 在飞 run | inbound 按 `requestIds[]` 查配对表取 runId → 是会话当前 run 才 stop | 尽力（竞态） |

取消对象按 `dispatches[]` 中无 outcome 条目的 requestId 给，不用「该会话最新在飞条目」。

### 3.4 派活序（I14）

同 ticket 同会话的后续派活登记时请求 `hold`；任务域在前序收束时发 `task/dispatch-release`。链跑期间判定输入对该任务标 `chainPending: true`。

### 3.5 判定输入投影

| 规则 | 内容 |
|---|---|
| scope 过滤 | 只给本通道 ∧ 本 openid（userIsolation 时） |
| decision 不截断 | 判定者理解「这件事是什么」的唯一线索 |
| dispatches 压缩 | 每派活一行：会话键末 8 位 · 状态 · 轮次 |
| 等人置顶 | `blockers` 非空排最前 |
| chainPending 标注 | 「不可续投」 |
| 总量上限 | 按任务数截断，省略项计数 |

### 3.6 看护（任务域内策略）

| 检测 | 主路径 | 判据 |
|---|---|---|
| 循环 | 事件（`tool/result` 帧） | 同一错误重复 N 次 / 同一步骤反复 |
| 预算 | 事件（`run/settled` 触发对账） | 派活 runId → 会话账本 usage，跨轮累计 |
| 停滞 | **定时扫** | 在飞但超时无账本写入 |

| 介入 | 去向 |
|---|---|
| 一级 nudge | 执行会话（事件信） |
| 二级 escalate | `task/attention` 事件 → inbound 投判定会话 |
| 三级 stop | cancel 转移 |

介入记录 append-only，按 ticketId 键。

### 3.7 回程（inbound 域，与任务域的交点）

| 回程 | 路由依据 |
|---|---|
| 判定终稿 | 判定投递自身登记的 requestId |
| 派活终稿 | 配对表上该条 dispatch 的来源三元组 |
| 结束通知 → 摘要 | 先回判定会话；通知带 ticketId（inbound 从信封 meta 回读）与收束结局 |
| 提问 / 审批卡 | 该 run 所属会话上在飞且已绑 run 的派活的来源（inbound 按配对表推） |

## 四、分批切分

| 批 | 内容 | 前置 |
|---|---|---|
| **B0** | `ac-task-core` 纯库：`Ticket` / `TicketTable`——register / observe / onRunStarted / onRunSettled / onInteraction / settle / cancel / 结算单点 / `forScope` 投影 / `chainPending` 派生 | — |
| **B1** | `tasks` 宿主行（`packages/ac-host-rows/src/tasks-row.ts`）：订阅帧面与 interaction 事件、暴露 `task/register` / `task/settle` / `task/cancel` 服务面与 `task/*` RPC、持久化 `meta/tasks.json`；`host.yml` 增 `tasks` 行 | B0 |
| **B2** | inbound 接登记面：dispatch 执行体接 `ticket` / `summary`；三闸后调 `task/register`；信封 meta 带 ticketId；订阅 `task/dispatch-release` / `task/cancelled` / `task/attention`；判定输入改读 `task/forScope`；`pendingInteractions` 改 FIFO；`dispatch_status` 增任务维度 | B1 |
| **B3** | 配对表瘦身：`dispatchNote` 迁任务域（配对表只留 `kind` 标签）；`mergedInto` 退役（steer 派活不再独立登记，并入事实由 `dispatches[]` 承载）。**送达锚留配对表**（`notifiedAt` / `notifiedRun` / `lastReplyText` 是回发账的去重事实） | B2 稳定后 |
| **B4** | G1 强度：`InboundMessage` 作者类型标注；inbound 强度 Gate（幂等之后）；inferred → `task/observe` | B2 |
| **B5** | G5 看护：任务域行内策略模块——循环 / 预算订阅帧面、停滞定时扫；介入经 `task/attention` | B1 |
| **B6** | G6 面板：前端行读 `task/*` RPC；stop / retry 调 `task/cancel` / `task/register` | B1 |
| **B7** | G3 线程键：`InboundMessage` 增线程键；任务域 Ticket 增 `thread?`；`task/byThread` 查询 | B2 |
| **B8** | G2 事件源：新适配器包（纯库）+ 游标持久化；作者类型映射到强度 | B4（需要强度语义） |
| **B9** | G4 timer 落点：timers 行「投递到判定会话」选项；**投递方式改 `queue`**（现 `steer` 会注入在跑的判定 run） | B2 |
| **独立** | G7 执行面边界：补测试锁住「worker runMeta 不含 inboundRequestId」 | — |

## 五、测试标准

| 批 | 必跑 |
|---|---|
| B0 | `npx vitest run packages/ac-task-core` + `pnpm typecheck` |
| B1 | + `pnpm test` 全量（动了行集 / 装配链）+ `node scripts/gen-row-catalog.mjs`（`host.yml` 增行须升 `ac-base-version`） |
| B2 | + `pnpm test:integration`（动了会话链路） |
| B6 | + `pnpm webui:typecheck` + `pnpm build:channel` |
| B1 / B2 落地后运行时验证 | `restart_host`（宿主侧装载行） |

## 六、验证目标

| 批 | 做完后世界应有的样子 |
|---|---|
| B0 | `TicketTable` 单测覆盖：铸账 / 续投 / 五态结算 / 取消拒后续 register / `forScope` 隔离 / `chainPending` 派生——零 cordis 依赖 |
| B1 | `tasks` 行在场、`inbound` 行摘除：`meta/tasks.json` 仍在、`task/*` RPC 可读、历史 ticket 不丢 |
| B2 | 一条 IM 消息 → 判定 → dispatch → 任务域有 ticket；worker 收束 → 任务域记 outcome（inbound 行日志与任务域账面一致）；宿主重启后 ticket 状态不变 |
| B3 | 配对表无 `dispatchNote`；steer 派活不产生独立配对条目；终稿回发行为分毫不变 |
| B4 | bot 作者的 IM 消息只产生 `observed` ticket，不起判定 run |
| B5 | 人为让 worker 循环 → 看护发 `task/attention` → 判定会话收到注意信 |
| B6 | 面板显示等人 ticket 置顶；stop 后该 ticket 的未起派活不再执行 |
| B7 | 同线程键的后续事件不触发判定 run，直接续投到所属 ticket |
| B8 | CI 事件进判定；作者类型 bot → observed |
| B9 | timer 唤醒投到判定会话；判定 run 在跑时唤醒排队而非注入 |
| G7 | 测试断言 worker `runMeta` 无 `inboundRequestId` |

## 七、与架构档的对应

| 架构档 | 本文 |
|---|---|
| §2.2 三契约面 | §3.1 事件表（register）、§3.3（cancelled）、§3.4（release） |
| §4 四个概念 | §3.1–3.4 |
| §4.3 看护 | §3.6 |
| §五 缺口 | §四分批 |

> 变更登记：cr-1585 2026-12-04 成文（从 superagent-architecture.md 下潜：事件表 / 规则表 / 取消边界 / 派活序 / 投影规则 / 看护 / 回程 / 映射点；增分批切分与验证目标）。