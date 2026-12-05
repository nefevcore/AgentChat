# 账本时刻词汇统一实施计划（ledger-time-key-unification-plan）

> 性质：实施计划——账本时刻词汇从「三词两型」收口为「一词一型 + 一个送达补丁」，含一次性存量迁移；三批任务分派用。
> 状态：现行 · cr-1591 2026-12-05
> 读者：领到本计划各批任务的执行 Agent；审阅 cr-1588 改动的人。

## 一、背景与根因

cr-1588 引入 `appendedAt` 修复排队信展示错位（问二被抬到答一之前），审查暴露出词汇层面的三类问题，加上 cr-1588 自身两处遗留缺口：

| # | 问题 | 现场 |
|---|---|---|
| 1 | `appendedAt` 命名失实 | 描述的是写入动作；第一版「writer 无差别打戳」已被否，名字仍在说被否掉的概念。真实语义 = **送达时刻**（消息进入 agent 因果流），仓库已有 `sentAt` / `deliveredAt`（cr-1454）/ `receivedAt` 词汇传统 |
| 2 | `atOf` 命名失实 | 返回「排序键」而非时刻（无效值返回哨兵 0）；与 `ac-inbound-row/src/history.ts` 私有 `atOf` 同名异物 |
| 3 | 时刻键两名两型 | `message`/`context` 行 `timestamp`（ISO 字符串），轨迹行 `ts`（epoch ms）——全仓 27 处 `Date.parse` 往返；`sentAt`（ms）→ `toISOString()` → 读面再 `Date.parse()`；`deliveredAt`（ms）与 `timestamp`（ISO）同行并排异型 |
| 4 | cr-1588 遗留：第二写点漏标 | `ac-shell-conversation/src/service.ts` steer 落空转投补落入站行（约 L1055）——发言早于落账、无送达时刻、后续消费点被 `hasInboundRow` 短路永不补标 |
| 5 | cr-1588 遗留：注释残留第一版描述 | `records.ts` / `events-core.ts` / `view.ts` / `types.ts` 四处仍写「writer append 打戳 / 缺省由 writer 落盘打戳」，与实现相反 |

根因一句话：三个时刻词由三个 CR 各自引入、各看各的面，**没有一张「账本时刻词汇表」作单源**。本计划 §二 的终态规格表即该单源，后续新增时刻词须先入表。

行号为本计划登记时（cr-1591）工作区快照，执行时以符号名为准。

## 二、终态规格（改前 → 改后）

| 载体 | 改前 | 改后 |
|---|---|---|
| `message` / `context` 行 | `timestamp: string`(ISO)；`appendedAt?: number`（仅排队信） | `timestamp: number`(epoch ms)；`deliveredAt?: number`（排队信 + steer 落空转投两处写点） |
| `step/*` / `run-end` / `inject` / `compaction*` 行 | `ts: number`(epoch ms) | `timestamp: number`(epoch ms) |
| `session-header` | `createdAt: string`(ISO) | 不动（头部非行；T2 若顺手改则迁移须同趟） |
| 压缩边界 | `endTs: number` | 不动（`CompactionFacts` 边界坐标，非行键——§七） |
| 时长 | `runMs` / `elapsedMs` / `durationMs` / `reasoningMs` / `textMs` | 不动（`Ms` 后缀 = 时长标记，词汇已清晰） |
| 信封 | `sentAt: number` | 不动；入站行 `timestamp = sentAt` 直赋（删 `toISOString()` 往返） |
| 排序键 | `atOf(r) = appendedAt ?? Date.parse(timestamp)` | `orderKeyOf(r) = deliveredAt ?? timestamp` |
| wire（`session/history`） | `PSessionRecord.timestamp: string`；步行 `ts: number` | `timestamp: number` 统一 |

终态不变量：

1. 账本行上「时刻」只有一个键名 `timestamp`、一种类型 `number`（epoch ms）。
2. `deliveredAt` 是唯一的第二时刻键，只在「发言时刻早于进入因果流」的行上出现——写点有且仅有两处。
3. 读面排序键恒 `orderKeyOf`；同机同钟，跨 user/agent 域可比（`seq` 域内可比、跨域不可比）。
4. 时长词恒带 `Ms` 后缀；`endTs` 是压缩边界坐标不是行键。

## 三、分批切分

| 批 | 内容 | CR | 盘面 | 依赖 |
|---|---|---|---|---|
| T1 | cr-1588 收口：`appendedAt→deliveredAt`、`atOf→orderKeyOf`、L1055 补送达时刻、四处注释、日志追加命名裁决 | cr-1588 追加 | 不动 | — |
| T2 | 时刻键统一：`timestamp` ISO→ms + 轨迹行 `ts→timestamp`（含 wire 契约） | cr-1589 | 写面改，存量不动 | T1 |
| T3 | 迁移脚本：编写 → dry-run → 报数 → 备份 → 真跑 → 验证 | cr-1590 | 全量重写 | T2 落地（**编写**可与 T2 并行） |
| T4 | 文档同步：随批 + T3 后终校 | 各批随批 | — | T3 |
| T5 | 运行时生效与真机验证：双构建 + 双重启 + 现场复验 | — | — | T3 |

**串行约束**：T1 → T2 → T3（执行）→ T5 必须串行——T1/T2 改同一组文件（`fold-core` / `fold` / `events-core` / `records` / `writer` / `service` / `feed` / `historyApi` / `types`），同工作树并行必冲突。可并行的只有：T3 脚本**编写**、T4 各批文档段。

**T2 内部不拆**：原拟拆「改名」「格式」两 CR，评估后合并——单做改名会产生 `timestamp: string | number` 同名异型中间态，排序比较与 typecheck 都要加防御，是无谓过渡成本。

**重启纪律**：T1~T3 期间**不重启、不构建**（vitest 不需要）。全落地 + 迁移后 T5 统一构建重启。中途重启会让开发态产出 `deliveredAt` / `ts` / ISO 混合形态的行，徒增迁移组合。

## 四、各批规格（每小节即任务卡，可整段复制为子 Agent 任务）

### T1 · cr-1588 收口

动手前 `node cr/cr.mjs set 1588 doing`；完成后 `set 1588 done`。

| # | 位置 | 改动 |
|---|---|---|
| 1 | `packages/ac-ledger-core/src/records.ts` `LedgerRow` 的 `appendedAt` 字段及其注释块 | 键名 → `deliveredAt`；注释换本节末「注释统一口径」 |
| 2 | 同文件 `LedgerDeliverRow` 注释 | 「appendedAt 缺省由 writer 落盘打戳 / 缺省 = 落盘时刻」→「`deliveredAt` 仅送达点显式携带，缺省缺席」 |
| 3 | `packages/ac-ledger-core/src/events-core.ts` `SpeechEvent` / `ContextEvent` 字段 + `v2RowToEvent` / `domainFactsOf` 四处透传 | 键名替换；注释「writer append 打戳」→ 口径文案 |
| 4 | `packages/ac-ledger-core/src/fold-core.ts` `atOf` → `orderKeyOf`（签名 `deliveredAt?`）；`appendedAtOf` map → `deliveredAtOf`；`atOfRow` / 两处 push 透传 / 末尾 sort | 函数名 + 键名 |
| 5 | `packages/ac-ledger/src/fold.ts` import、`foldSession` 排序、`foldLlmReplay` 两处 `at`、`foldViewRecords` 四处透传、`foldUserIm` 透传 | 同上 |
| 6 | `packages/ac-ledger/src/writer.ts`（deliver / settle 解构与落盘）、`packages/ac-ledger-core/src/external-writer.ts` deliver、`packages/ac-ledger/src/service.ts` 三处签名 | 参数名 |
| 7 | `packages/ac-ledger/src/view.ts` `ViewRow` 字段 + 注释；`packages/ac-ledger-core/src/user-core.ts` `UserReplayRow` 字段 + 注释 | 键名 + 口径文案 |
| 8 | `packages/ac-shell-conversation/src/service.ts` `deliverQueuedRow` | `appendedAt: Date.now()` → `deliveredAt: Date.now()`；注释「全仓唯一」→「两处写点之一（另一处 = steer 落空转投）」 |
| 9 | 同文件 steer 落空转投的 `deliverRow(... inboundRowOf(env, textOf(env)))`（紧邻 `requeue` 之前） | 补 `deliveredAt: Date.now()`——行形态 `{ ...this.inboundRowOf(env, text), deliveredAt: Date.now() }`；注释引 cr-1588 说明为何（sealed 后异步窗口内到达，timestamp 早于在途 run 终稿） |
| 10 | `packages/ac-client-ui-conversation/client/types.ts` `ChatMessage` 字段 + 注释 | 键名 + 口径文案 |
| 11 | `packages/ac-client-ui-conversation/client/feed.ts`（`mergeHistoryPage` / `mergeKey` / `HistoryRow` / `historyRowToChatMessage`）、`historyApi.ts`（`PSessionRecord` / `pushRow` / 末尾排序） | 键名 |
| 12 | 测试：`packages/ac-ledger/tests/view.test.ts` `describe('cr-1588 …')` 五例、`project.test.ts` 排序两例、`packages/ac-client-ui-conversation/tests/turn-keyed-grouping.test.ts` 排队行例 | 键名替换；**新增** `ac-shell-conversation/tests/service.test.ts` 一例：steer 落空转投 → 入站行 `deliveredAt` 为 number 且 ≥ 终稿 `timestamp` |
| 13 | 文档：`CHANGELOG.md` cr-1588 条、`docs/design/platform/envelope-delivery-plan.md` L57-60、`cr/logs/cr-1588.md` | 键名替换；`cr-1588.md` 末尾追加「命名裁决（cr-1591 追加）」节（引 §七 前两行），并修正验证段——现文「e2e 补写造数显式声明 appendedAt」与实际 diff 不符（实际只提取了 `mid` 变量） |

注释统一口径（替换四处失实注释）：

> 送达时刻（epoch ms，cr-1588/cr-1591）：发言时刻早于进入本域因果流的行携带——排队信消费点落账（`deliverQueuedRow`）与 steer 落空转投补落两处写点。其余行恒缺席，排序键回落 `timestamp`。不由 writer 打戳：写入时刻 ≠ 语义位置（迁移 / 物化等事后补写若打 now 会整段排到时间线末尾）。

验收：`git grep -n appendedAt -- packages apps docs CHANGELOG.md` 零命中（`cr/logs/cr-1588.md` 可保留一句「原名 appendedAt」的历史叙述）；`git grep -n '\batOf\b' packages/ac-ledger-core packages/ac-ledger` 零命中；§五 T1 行。

### T2 · 时刻键统一（cr-1589）

动手前 `node cr/cr.mjs set 1589 doing`。两步一次落地，先格式后改名（先格式则中间态只是「两键同型」，先改名则中间态是「一键两型」——后者更坏）。

**步 1 · 格式：`timestamp` ISO → epoch ms**

写面：

| 位置 | 改动 |
|---|---|
| `ac-ledger-core/src/records.ts` | `LedgerRow.timestamp: number`；`LedgerDeliverRow.timestamp?: number` |
| `ac-ledger/src/writer.ts` deliver / settle、`ac-ledger-core/src/external-writer.ts` deliver | 缺省 `new Date().toISOString()` → `Date.now()` |
| `ac-shell-conversation/src/service.ts` `inboundRowOf`（两处 `new Date(env.sentAt).toISOString()`）、终稿回信出站行、事件信封出站行 | `timestamp: env.sentAt` 直赋（有限性校验保留） |
| 同文件 run 收束 `const finalTs = new Date().toISOString()` | `finalMs = Date.now()`；`settleRun` 的 `timestamp` 与 `postReply` 的 `sentAt` 同用此值（cr-1552 单源不破） |
| `ac-shell-rows/src/shims.ts` 群发言出站行、`ac-host-rows/src/groups-row.ts` 群账本行、`apps/host/user-stub.ts` `writeOutboundRow` | 删 `toISOString()` 转换，直赋 ms |
| `ac-inbound-row/src/service.ts` `recordChannelInbound/Outbound` | 不传 timestamp，走 writer 缺省即可——确认无显式字符串 |
| 全部测试造数 `timestamp: '2026-…Z'` | 改 `Date.parse('…')` 或 `T0 + offset` |

读面（删 `Date.parse(...timestamp)` 往返，直接比较）：`ac-ledger-core` 的 `fold-core.ts`（`foldDigestOf` 内比较与 `rowShadowedBy` 入参、`orderKeyOf`）/ `session-chain.ts` / `segment-normalize.ts` / `events-core.ts`（v1 归一）/ `doctor.ts`；`ac-ledger/src/fold.ts` `sortKey`；`ac-session-index/src/core.ts`（`num(row.ts) ?? Date.parse(row.timestamp)` → `row.timestamp`）；`ac-archive-core/src/projection.ts`；`ac-inbound-row/src/history.ts`；`ac-shell-conversation/src/service.ts`（`Date.parse(row.timestamp)` 处）；`ac-host-rows/src/groups-row.ts`；`ac-usage/src/index.ts` 三处。

`orderKeyOf` 退化为 `r.deliveredAt ?? r.timestamp`，无效值哨兵不再需要（类型由写面保证）——保留为具名函数作语义锚。

**步 2 · 改名：轨迹行 `ts` → `timestamp`**

| 位置 | 说明 |
|---|---|
| `ac-ledger-core/src/events-core.ts` | `PhaseEvent` / `InjectEvent` / `RunEndEvent` / `CompactionEvent` 的 `ts` 字段；`v2RowToEvent` 映射 `ts: Number(row.ts)` → `timestamp: Number(row.timestamp)`；`rowShadowedBy(row: { seq?, ts? })` 入参键 |
| `ac-ledger/src/service.ts` / `writer.ts` | `journalStep` / `journalInject` / `run-end` / `compaction` 写点的 `ts:` 键 |
| `ac-ledger/src/fold.ts`、`ac-ledger-core/src/session-chain.ts`、`ac-shell-rows/src/archive.ts` | 读面字段访问 |
| `ac-client-ui-conversation/client/*`（`feed` / `feed-core` / `useTurnDisplayItems` / `historyApi` / `format` / `runStatus` / `tokens`） | 前端消费；`historyApi.ts` 的 `new Date(s.ts).toISOString()` 删除 |
| `ac-wire-format/src/ledger-projection.ts` | **wire 契约变更点**：`PSessionRecord.timestamp: number`，步行 `ts → timestamp` |
| `ac-usage/src/index.ts`、`ac-session-index/src/core.ts`、`ac-archive-core/src/projection.ts`、`ac-harness-tools/src/sessions.ts` | 消费面 |

**清点纪律**：`git grep -n -P '(?<![\w.])ts(?![\w])' -- 'packages/*.ts' 'apps/*.ts'` 的命中含大量**局部变量 `ts`**（如 `const ts = row.timestamp ?? …`）与**非账本载体**（信封 / stream 帧 / 系统事件 / logger）。判定标准：该 `ts` 是否是 `messages.jsonl` 行上的键，或经归一化进入 `SessionEvent` 的字段——是则改，否则不动（局部变量若是账本行值的中转，改名以免误导，执行者裁量）。判定结果清单写进 `cr/logs/cr-1589.md`。

前端：删 `typeof m.timestamp === 'number' ? … : Date.parse(…)` 防御分支（`feed.ts` 两处）；显示统一 `new Date(m.timestamp)`。

验收：§五 T2 行；`cr/logs/cr-1589.md` 含「ts 判定清单」与「不动项及理由」。

### T3 · 迁移脚本（cr-1590）

动手前 `node cr/cr.mjs set 1590 doing`。脚本 `scripts/migrate-ledger-time-keys.mjs`，参数 `--root <数据根>`（缺省 `workspace/home`）、`--dry-run`、`--backup <目录>`、`--yes`、`--verbose`。

扫描范围（执行者先 `git grep -n 'messages.jsonl' packages/ac-ledger packages/ac-ledger-core packages/ac-shell-rows/src/archive.ts` 清点全部账本文件写点）：

- `agents/*/sessions/*/messages.jsonl`（含 `agents/user/` 域）
- 同目录 `archive/history_*.jsonl` 归档段——`readDomainFactsWithArchive` 读它们，同是账本行
- `delegations/*/messages.jsonl` 委派卷（cr-1380）——执行者确认路径与行形态
- `journal/*.jsonl` / `subcalls.jsonl`——仅当 T2 改了其键

变换（逐行 `JSON.parse` → 变换 → `JSON.stringify`，行序与其它键不动）：

| 条件 | 变换 |
|---|---|
| 任意行有 `appendedAt` | rename → `deliveredAt` |
| `type` ∈ `step/*` / `run-end` / `inject` / `compaction` / `compaction/*` 且有 `ts` | rename `ts` → `timestamp`（值不变） |
| `type` ∈ `message` / `context` 且 `typeof timestamp === 'string'` | `timestamp = Date.parse(...)`；NaN → **不改、记错误清单、退出码非 0**（fail-loud，人工处置后重跑） |
| `session-header.createdAt` | 仅当 T2 改了 `ensureHeader` 写面才同趟转 ms |
| compaction 行 `endTs` | **不动** |
| 已是终态的行 | 零变换（幂等） |

安全：dry-run 只统计（按变换类型 / 文件计数）+ 抽样打印前后对照，不写；真跑前整根备份到 `sandbox/ledger-migrate-backup-<YYYY-MM-DD>/`（copy 不 move）；原子写（`<name>.tmp` → `renameSync`），中断后重跑幂等；每文件变换行数记 `sandbox/ledger-migrate-<YYYY-MM-DD>.log`；脚本启动打印解析到的数据根，真跑要求 `--yes`。

范围：只迁 `workspace/home`。测试数据根（`sandbox/test-home-*`）不动。

执行序：编写（可与 T2 并行，规格已定）→ T2 落地 → dry-run → **命中统计报用户，等确认** → 备份 → 真跑 → 验证 → `set 1590 done`。

验证：

- 二次 dry-run 零变换
- 迁移前后对每个会话 `assembleSessionView(root, uuid)` 的 `(role, content, message_id)` 序列**全等**——排序键值不变，只是键名/格式变；任何差异 = bug，从备份还原
- 抽样会话 `foldLlmReplay` 迁移前后输出全等
- `doctor` 全量会话无新告警
- `foldDigestOf` 不受影响（cr-1591 已核：它只比较 `timestamp` 值不 hash，见 `fold-core.ts` `foldDigestOf`）

### T4 · 文档同步

| 文档 | 改动 | 批 |
|---|---|---|
| `CHANGELOG.md` | cr-1588 条改 deliveredAt；新增 cr-1589 / cr-1590 条 | 随批 |
| `docs/design/platform/envelope-delivery-plan.md` L57-60 | `deliveredAt` 键名 | T1 |
| `docs/design/session/session-design.md` 事件表（`journal-inject` 行「ts 快照注入时刻」处）与 v2 词汇段 | 更新为 §二 终态规格 | T2 |
| `docs/design/session/replay-contract.md` | 若引用 timestamp 字符串形态 → 更新 | T2 |
| `docs/design/session/compaction-v2-redesign.md` L83 / L97 | `row.ts` → `row.timestamp`；注明 `endTs` 不动 | T2 |
| `docs/design/assembly/migration-chain-completeness.md` | 若有迁移登记表 → 追加本次一行 | T3 |
| 根 `README.md` | `git grep -n 'timestamp' README.md`，有账本词汇段则同步 | T3 |

### T5 · 运行时生效与真机验证

1. `pnpm build:channel && pnpm webui:build` 成对（前端 shared-modules 面 `feed.ts` / `historyApi.ts` 动了——cr-1336 双构建纪律）
2. `restart_shell`（写面 `LedgerWriter` 在壳）→ 收到已重启通知 → `restart_host`（读面 `assembleSessionView` 被 `ac-host-webui/web-api.ts` 直接 import；channel revision 清单需宿主重扫——cr-1330）
3. 真机三场景：
   - 复现 cr-1588 现场：run 在途发第二问 → 刷新 → chat 视图序 = 问一 / 答一 / 问二 / 答二；`messages.jsonl` 新行 `timestamp` 为 number、排队行带 `deliveredAt`
   - steer 落空转投（L1055）：新行带 `deliveredAt`
   - IM 视图序**不变**（读 user 域按发送序——§七 裁决）
4. `node cr/cr-git.mjs check`

## 五、测试标准 + 验证目标（两层验收）

| 批 | 测试标准（过程门——必要非充分） | 验证目标（目的态断言） |
|---|---|---|
| T1 | 定向 `npx vitest run packages/ac-ledger packages/ac-ledger-core packages/ac-client-ui-conversation packages/ac-shell-conversation`；`pnpm typecheck && pnpm check:deps`；定向 eslint | 全仓零 `appendedAt`、零 `atOf`（ledger 两包）；steer 落空转投行带 `deliveredAt`；四处注释无「writer 打戳」字样 |
| T2 | 定向 ledger 五包 + client-ui-conversation + host-webui + session-index + archive-core + usage + wire-format + shell-rows + shell-conversation；动了契约 → `pnpm test` 全量；`pnpm typecheck && pnpm webui:typecheck && pnpm check:deps` | `LedgerRow.timestamp: number`；全仓零 `Date.parse(…timestamp)`（迁移脚本除外）；账本行时刻键只剩 `timestamp`；wire `PSessionRecord.timestamp: number` |
| T3 | 迁移脚本自测（夹具：三类行各若干 + 非法 timestamp + 已终态行 → 期望变换数与幂等） | 二次 dry-run 零变换；`workspace/home` 盘面零 `appendedAt` / 零行键 `ts` / 零字符串 `timestamp`；投影序列迁移前后全等 |
| T5 | 双构建成功；双重启完成通知到达 | 真机三场景通过；盘面新行形态符合 §二 |

收官判据只认验证目标全达（cr-1026 两层验收）。

## 六、风险与回退

| 风险 | 缓解 |
|---|---|
| 迁移中断留下半迁移文件 | 原子写 + 幂等重跑 |
| 非法 timestamp 字符串（手写夹具 / 损坏行） | fail-loud：不改、列清单、非零退出 |
| `ac-session-index` 落盘了派生时刻值 | T2 执行者确认；若是，迁移后重建索引 |
| 第三方插件经 `ExternalLedgerWriter` 显式传 ISO 字符串 | typecheck 拦；写面加 `typeof === 'string'` → `Date.parse` 兜底**一版**（下一版删） |
| 中途重启产出混合形态行 | T1~T3 不重启纪律；违例时三种变换正交，混合形态自然覆盖 |
| 账本失去人直读性 | 接受（§七）；`doctor` 加 ISO 显示或 `sandbox/` 一次性 cat 脚本 |
| 回退 | T1/T2 代码 `git revert`；T3 用 `sandbox/ledger-migrate-backup-<date>/` 整根还原 |

## 七、裁决记录

| 裁决 | 结论 | 判据 |
|---|---|---|
| 送达时刻命名 | `deliveredAt` | 对齐 cr-1454 已有 `deliveredAt`（IM 判定会话投递时刻）与信封 `sentAt` 构成的 IM 双时间戳语义；`receivedAt` 撞 cr-1454 平台时刻；`appendedAt` 描述被否掉的「写入时刻」概念 |
| 排序键函数命名 | `orderKeyOf` | 返回排序键而非时刻；与 `ac-inbound-row/src/history.ts` 私有 `atOf` 同名异物 |
| 时刻值格式 | epoch ms | 仓库其它全部时刻字段（`sentAt` / `deliveredAt` / `ts` / `queuedAt` / `settledAt` / `notifiedAt` / `expiredAt` / `receivedAt`）皆 ms，ISO 是孤例；跨键比较需同型；省 `sentAt` → ISO → parse 往返。代价 = 账本不可直读，接受 |
| 改名与格式是否分两 CR | 合一（cr-1589） | 单做改名产生一键两型中间态；两步改同一组文件 |
| compaction `endTs` | 不动 | `CompactionFacts` 边界坐标字段，非行键；改动波及压缩三态逻辑无收益 |
| 时长词 | 不动 | `Ms` 后缀显式时长标记，与时刻词汇已清晰二分 |
| `session-header.createdAt` | 可选顺带 | 头部非行；T2 改了写面则迁移须同趟 |
| IM 视图排序 | 保持发送序 | IM 语义 = 实时流（传统 IM 同款：显示发送时刻，送达时刻只做诊断/标注）；chat 视图与 LLM 回放按落账序——不同投影允许不同序 |
| `desktop/` / `mobile/` | 不迁就 | 用户裁决 2026-12-05：发版前不考虑 |
| 测试数据根 | 不迁 | `sandbox/test-home-*` 由测试重建 |

## 八、开放项（执行者回填）

☑ T2：`journal/*.jsonl`、`subcalls.jsonl`、stream 帧、`ac-system-events`、`ac-envelope-core`（issue / usage-report）的 `ts`——均判「自有载体 / 非行键」不动；清单进 `cr/logs/cr-1589.md`「ts 判定清单」（连带裁定：`ProjectedStep.ts` 步投影嵌套键、`LoopStepRecord.ts`、投影帧字段 `ts`、usage 审计流水 ISO `timestamp` 均不动）
☑ T2：`ac-session-index` 落盘派生时刻值——是（`ts_num` + 行字节偏移，增量协议假设 append-only）→ 迁移后必须重建：以 `records` 表 ts 文本列退役触发「旧 schema 打开即弃重建」，无需手工清库
☑ T2：`ac-im-qqbot/src/index.ts` L131 的 `timestamp`——QQ 平台消息时间戳，非账本行，不动
☑ T3：delegations 卷 / inbox 的文件路径——`agents/<id>/delegations/<uuid>/messages.jsonl`（行形态同 deliver；本根 3 份）；inbox 为信封 JSON（`sentAt` 自有载体）不迁
☑ T3：dry-run 命中统计——2026-12-05 活根：账本文件 2328（messages.jsonl 1969 + 归档段 359）、可变换文件 2311、变换行 507,084（① appendedAt 3 / ② ts→timestamp 471,066 / ③ ISO→ms 36,018）、含错误文件 0；真跑结果见 `cr/logs/cr-1590.md`
☑ T4：`migration-chain-completeness.md` 有迁移登记表（§三 现状件表）——已追加 cr-1590 一行并注明「非链边」理由
## 九、执行结果（2026-12-05 回填）

| 批 | 状态 | 落地面 |
|---|---|---|
| T1 | ☑ cr-1588 追加收口（done） | `deliveredAt` / `orderKeyOf` 全仓替换；steer 落空转投补第二写点（`driveRun`，含回归锁 1 例）；四处注释统一；CHANGELOG / envelope-delivery-plan / cr-1588 日志 |
| T2 | ☑ cr-1589（done） | 契约 `timestamp: number` + 轨迹行 `ts→timestamp`；写读两端全链改造；索引 ts 列退役；测试造数 codemod；三处排序语义回归锁；全量 551 文件 4397 例绿。判定清单与不动项：`cr/logs/cr-1589.md` |
| T3 | ☑ cr-1590（done） | `scripts/migrate-ledger-time-keys.mjs` + 自测 5 例；彩排（旧码 vs 新码冻结副本）0 漂移；真跑：备份 2334 文件 / 1099.6 MB，迁移 2314 文件 / 507,252 行（0 错误）；换代后补跑 28 行 → 二次 dry-run 零变换；doctor 同内容 A/B 一致。明细：`cr/logs/cr-1590.md` |
| T4 | ☑ 随批 | `session-design.md`（timestamp 语义 + 时刻键段）、`replay-contract.md`、`compaction-v2-redesign.md`、`migration-chain-completeness.md`（脚本登记 + 非链边理由）、`CHANGELOG.md`（cr-1589 / cr-1590 条）、本计划 §八 回填 |
| T5 | ☑ 运行时生效 | 双构建（`pnpm --filter ac-ui-app build:channel` + `pnpm webui:build`；根 `package.json` 无 `build:channel`）+ `restart_shell` + `restart_host`（新 pid 58136）；宿主 WS `session/history` 返回 number + `deliveredAt` 透传；真机（`tester` 新壳）拿到 number timestamp 与 `deliveredAt`（steer 落空转投写点）；`cr-git check` 通过 |

遗留：预设 Agent `__standard__` 旧壳（预设立端点不接收协作消息，无法令其重启）——其 idle-exit 换代后补跑一次迁移脚本即可（幂等）。回退：`sandbox/ledger-migrate-backup-2026-12-05/` 覆盖回 `workspace/home`。
