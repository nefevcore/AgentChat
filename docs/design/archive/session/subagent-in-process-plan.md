# subagent 同壳化计划（短任务 = 父壳内会话，子进程退役）

> 性质：实施计划——把 cr-1375 方案 A 落成实构并改道：subagent 的身份铸造**与子壳进程一并退役**，短任务降为「父壳内的一个 uuid 会话 + 一次 run」，配置走会话级快照；账本域按委派方/被委派方分叉。
> 状态：**已归档**（cr-1396 E2 旧铸子路径退役，验证目标全达）· cr-1375 立项 · cr-1379 改道乙 · cr-1380~1387 A~E1 五批 · cr-1390~1395 tester 三轮真机验收 · cr-1396 E2 收官
> 读者：改 ac-shell-subagent / ac-shell-conversation / ac-ledger 账本域 / subagent 工具面 / ac-tools 执行面的人。

## 一、背景与根因

### 1.1 身份的两项职责被绑在一起

子壳 boot 硬依赖 AgentConfig（`boot.ts` L291-311：`agent.patch.yml v3` 缺席即 throw）。现行用「物化注册表身份」满足（`materializeChild` → `children/<id>/`），于是名册 `[parent,'sub-xxx']`、账本 `agent_id='sub-xxx'`——**快照即身份**，与 model 文档「subagent = agent 端点短 session」冲突。

三层依赖拆解（cr-1375）：① 邮局名册 ② 账本头——只需端点 id 字符串；③ 子壳 boot——硬墙。B4 的 target 形态已证前两层无需身份。

### 1.2 真正的成本：每个短任务物化一个完整 Agent

M8.3 起子壳是**真子进程**（`node boot.ts --parent-id C --persist`，detached）：完整行集装配（`deriveAndAssertRowset` 同链）、自己的 cordis Context、真模型连接池（`mockProvider: true` 只是额外注册 `mock` 路由，不替换真 provider——账本里 429 限流实证；`service.ts` L14「恒 mock」注释是 preview 时代遗留）。

于是「帮我读三个文件总结」的代价是冷启动一个完整 Agent 壳（`waitForShellReady` 20s 超时面就是证据），91 个 children 域每个都有 `boot-graph.json` / `shell-tools.json` / `security.json`。**身份退役（甲）的所有难点——锁辖域、账本碰撞、boot 配置依赖、endpointId 复用、换代接管——全是「它是独立进程」的副产品。**

### 1.3 乙：短任务 = 父壳内的会话

target 形态已证明「既有 Agent 开新 uuid session 跑任务」不需要任何新实体。铸子路径的唯一特殊性是「目标 = 自己 + 配置要收窄」——两点恰好对应「per-conversation 门 + `session.json` 快照」。**乙 = target 形态退化到目标为自己**，两种形态自此对称。

### 1.4 隔离损失四维分析（cr-1379，用户要求先查实）

| 维度 | 损失 | 是否乙新引入 | 判定 |
|---|---|---|---|
| 执行隔离 | 同步工具（`readFileSync` 大文件 / 死循环）阻塞整个壳的事件循环——父的 run、其他会话、WS 心跳全停；`AbortSignal` 打得断 loop 步进，**打不断不检查 signal 的同步工具** | **否**——父壳自己跑同类工具同样卡；乙只是把子任务的同类风险并进父的威胁模型 | **唯一真缺口 = 工具执行无超时面**（`ac-tools` 零 `setTimeout`/`Promise.race`）。乙落地顺带补 per-tool timeout，同时修父壳自己的问题 |
| 故障隔离 | 进程级崩溃（stack overflow / native crash / OOM）传播整壳，父的在途 run 也丢 | 是，但纯 JS 极难崩进程；run 级异常已有收口（cr-549 busy 不泄漏不变式：`driveRun` finally 清门） | 接受——supervisor 兜底重拉 |
| 生命周期 | **R-5「owner 失活子存活」放弃**——父 `restart_shell` / 崩溃，在跑子任务丢 | 是 | 接受——与 target 形态对称（S 重启，C 发的任务也丢）。R-5 的受益者是「fire-and-forget 后子长期跑」，那更像 job 而非短任务；短任务的 `await` 是同步等的，父重启时父的 run 也丢、没人等子的结果 |
| 配置隔离 | — | **收益**——`runAccess` per-run（cr-947）、`sandboxWorkdir(agentId, conversationId)` per-conversation 已是会话级机制，不需要身份。「权限不可能大于 parent」靠 `runAccess` 只升不降保证 | 正向 |

**隐性收益**：spawn 从「冷启动完整壳」（秒级）变为「开 uuid 门 + 一次 run」（毫秒级）；91 个 children 域之后不再增长。

### 1.5 锁的问题随之消失

甲方案发现 `agentDir` 三重职责（锁 / 账本 / 配置）是硬 blocker，裁决「锁辖域降实例级」。乙无子进程 → 无锁：`acquireActivationLock` 在子壳路径无调用方，A3「锁辖域恒 agent 级」不用改写，`instances/` 目录不需要。活体发现（`readActivationLock(childDir)` 三处）随 `children/` 域一起退役——同壳内子任务的状态就是 `activeRuns` 的一行。

## 二、终态规格

### 2.1 键形与名册

| 键形 | 名册 | 语义 |
|---|---|---|
| **uuid** | `[C, C]` | 短任务 session（C 委派给自己）|
| **pair** `C~C` | `[C]` | 自会话（机制 run 落点，cr-1079 `'self'`）|

解释权归登记层（`session.json` 的 origin），键面不猜（与 cr-1213 键面不可辨公理共存：名册两端同值由键形 + 登记层共同分辨）。

### 2.2 物理布局

**`agents/<X>/sessions/` 恒等于 X 作为被委派方的视角账本，无例外。** 委派方视角在名册两端同值时另落 `delegations/`。

| 场景 | 委派方账本 | 被委派方账本 | 名册 | 写者 |
|---|---|---|---|---|
| user → C | `agents/user/sessions/<uuid>/` | `agents/C/sessions/<uuid>/` | `[user,C]` | 各自壳 |
| C → C（短任务）| `agents/C/delegations/<uuid>/` | `agents/C/sessions/<uuid>/` | `[C,C]` | **同一进程**（两个 LedgerWriter 实例，各写各目录——seq 互不干扰）|
| C → S（target）| `agents/C/sessions/<uuid>/` | `agents/S/sessions/<uuid>/` | `[C,S]` | 各自壳 |
| C 自会话 `C~C` | — | — | 机制 run | — |

**准入条件：名册两端同值。** 目录分叉的充要条件；target 形态两端异值，各落各的 `sessions/`。

**两域显式分派**（☑ cr-1380 / cr-1381 修正）：

- `sessions/<uuid>/` = 被委派方视角（run 的全部行）——`ledger.sessionDirOf` **恒**此，conv 不经任何旁路
- `delegations/<uuid>/` = 委派方视角（我发出了什么任务）——`ledger.openDelegation` 显式写，**先于投递**

**修正记录**：A 批曾以「`delegations/<uuid>/` 在盘即路由」做自动分流——同壳场景自噬（spawn 先建委派目录后，conv 的入站行也被路由进委派账本）。两域分派必须是**显式调用选择**，不能靠盘面是否存在的副作用。writer 注册表 key 相应改为 `face + ':' + uuid`（共用 key 会串写）。

命名弃选：`tasks/`（缩窄成任务，但账本里还有 interactionOpened 注入 / 代答 / 终稿回投——是对话；且与 `RunOrigin.task` / `taskEnvelope` 同词异位）、`subagent/`（已消解）、`self/`（撞 cr-1079 origin）、`outbox/`（撞信封 inbox）。

### 2.3 会话级配置快照（☑ cr-1380）

子任务的 run 以**父身份**装配（`agentId = C`），按 `sessions/<uuid>/session.json` 取快照收窄。`SessionSnapshot` 六字段三源：`origin / replyConversation` 首信封固化（cr-1367/1377）；`system / tools / model / name` spawn 方显式写（R-5 物化即快照）。`effectiveConfigOf` 把 `tools`→`rows`、`model` 合成临时 config——`llmToolFace` / `effectiveModelRef` 零改动即收窄；`system` 走 `effectiveSystemOf`（需 `overridden` 驱动 PERSONA 静音）。**快照恒落被委派方域 `sessions/`**——会话身份不随账本视角走。授权经 `runAccess`（cr-947，只升不降）——`deriveChildAuth` 退役。

`materializeChild` / `deriveChildAuth` / `readChildConfig` / `spawnProcess` / `reviveChild` / `defaultSpawnShell` 退役。`children/` 域退役（存量只读，物理迁移不做——cr-1359 §五 #5）。

### 2.4 账本头 kind（已落，cr-1377）

`self`（名册去重 1 人）/ `private`（双端）/ `multi`（群地址）——单源 `ac-ledger-core ledgerKindOf(participants, key)`。存量头 `user/agent/group/agent-pair/subagent` 为历史开放词汇，读面归一、文件不迁移。

### 2.5 工具面

`subagent_id` → uuid。`spawn` = 开 uuid 门 + 首信 run；`send` = 向该 uuid 会话 deliver（async / sync / steer / next-run 四模式映射到既有 `DeliverOptions`）；`await` = 等本壳 run 收束（`Promise` 直取，不再轮询子域终稿）；`stop` = `interrupt(uuid)`（per-门 `AbortController`，L986 已有）；`delete` = 归档 `delegations/<uuid>` + `sessions/<uuid>`。`listSessions('initiated')` 从 `delegations/` 枚举。

### 2.6 工具执行超时面（☑ cr-1384，§1.4 唯一真缺口）

`ac-tools` 执行面 per-call timeout：`Promise.race([执行, 计时器])`，缺省 120s（`ToolDefinition.timeoutMs` 可覆盖，0=不限）。**内部 signal 承接两路中止**（超时 + 调用方 abort），工具体尊重 `call.signal` 即优雅中止；不尊重也至少不悬挂、错误如实回报。`requiresInteraction` **恒豁免**（挂起等用户 ≠ 卡死）。`pwsh`/`bash`（自带 timeout + 杀进程树）与 `run_harness`（自带 maxMs 缺省 10 分钟）声明 `timeoutMs: 0`。同时修父壳自身的同步工具卡死面。

## 三、分批切分

约束：子 Agent 是活跃功能，每批独立可验证且可回退；风险中心在 B（spawn 改道）。

| 批 | 内容 | 验证目标（目的态断言）| 可回退性 |
|---|---|---|---|
| **A** ☑ cr-1380 | 配置快照 + 账本域：`SessionSnapshot`（`readSessionSnapshot` / `writeSessionSnapshot` / `effectiveConfigOf` 合成 config）；`ledger.sessionDirOf` 分流单源（盘面即事实）+ `sessionRoots` 双根 + `openDelegation` 原语。顺带修 B4 两缺陷（`recordSessionOrigin` 整写吃快照 / target 跨壳 system 断链）| 单元级 9 条：写快照 → `toolDefs` 与真实 run 同口径收窄、对照会话不变；`openDelegation` 后全落 `delegations/`、并发两委派四目录 seq 独立、幂等 | 纯新增读写面，现有路径零改动 |
| **B** ☑ cr-1381 | spawn 改道（flag 灰度）：`settings['subagent'].inProcess` / `AGENTCHAT_SUBAGENT_IN_PROCESS=1` → `spawnInProcess`（`filterSpawnTools` 过滤 → `writeSessionSnapshot` → `openDelegation` → `conv.deliver` 投本壳），**不起子进程、不铸身份、不写 children/**；旧 `spawnProcess` 路径原样保留在 flag 后。读面经 `isInProcessTask` 盘面判据（`session.json.origin==='subagent'`）适配 `sessionDirOf` / `settledRows` / `ownsChild` | 5 条端到端：uuid 会话跑完 + `children/` 零写入 + 快照/委派账本齐备 + 两域 seq 各自独立 / waitMs 同步拿终稿 / 工具面过滤（subagent·run-code·父无权皆拒）/ flag off 走旧路径 / env 开关 | flag 关闭即回旧路径 |
| **C** ☑ cr-1382 | 工具面对齐 uuid：`sendInProcess` 四模式映射 `DeliverOptions`（async 立返 / sync 等终稿 / steer=`next-step` / next-run=`next-turn`）；`stop` → `conv.interrupt(uuid)`（per-门只停本会话）；`delete` → 两域各写 `archived.json` + `ownsChild` 维持；`listSessions('initiated')` 从 `delegations/` 枚举；归档判定统一 `archivedOf`（children ∨ delegations ∨ sessions） | 5 条端到端：四模式投递 / stop 只停本门 / delete 两域归档且 `listOp`·`listSessions` 隐去 / initiated 含委派任务且 served 不含 | 与 B 同 flag |
| **D** ☑ cr-1384 | per-tool timeout：`ToolDefinition.timeoutMs`（缺省 `TOOL_TIMEOUT_DEFAULT_MS=120s`，0=不限）+ execute 面 `runWithTimeout`（race + 内部 signal 承接超时与调用方 abort，finally 清 timer/监听）；`requiresInteraction` **恒豁免**（挂起等人 ≠ 执行超时）；`pwsh`/`bash`/`run_harness` 声明 `timeoutMs:0`（自身时限更长，外层会打架）| 6 条：不查 signal 的挂起工具被打断 / 尊重 signal 优雅中止 / 0=不限 / 交互类豁免 / 调用方 signal 传导 / 缺省常量 | 纯新增，缺省值可配 |
| **E1** ☑ cr-1387 | 切默认：`inProcess` 缺省开；`settings.subagent.inProcess:false` / `AGENTCHAT_SUBAGENT_IN_PROCESS=0` 两道回退；旧路径代码全保留 | subagent 54 例 + e2e-subagent 4 例 + 全量 514/3880 全绿 | 改 flag 缺省即回退 |
| **E2** ☐ | 旧路径退役：删 `spawnProcess` / `reviveChild` / `defaultSpawnShell` / `materializeChild` / `deriveChildAuth` / `taskEnvelope` / `boot.ts --parent-id` / flag 本身 / 两个旧路径测试文件；91 存量 children 经 `legacySessionDirOf` 只读 | 新建短任务 `children/` 零新增；旧函数无调用方；存量仍可 list / 读历史 | **不可回退**——E1 稳定两代后执行 |

依赖：A → B（快照与账本域是 spawn 改道的前提）；B → C（C 是 B 之上的工具面对齐）；D 独立（可任一时点落）；E 最后。

## 四、测试标准与验证目标

**测试标准**（过程门，每批必过）：`pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 lint；动账本域/会话链路 → + `pnpm test` 全量 + `pnpm test:integration`。

**验证目标**（目的态断言，收官判据只认这个）：

1. 身份不铸 + 进程不起：新建短任务后 `agents/<C>/children/` 零新增、`process list` 无新 node；
2. 账本不撞：并发两个短任务，`delegations/<uuid-A>` / `<uuid-B>` / `sessions/<uuid-A>` / `<uuid-B>` 四目录 seq 各自单调、头行各一次；
3. 父壳 busy 判定不误读：子任务 run 期间父的 1v1 会话 `interrupt(uuid-1v1)` 只停 1v1 的 run，子任务照跑；
4. 配置收窄生效：子任务 run 的 `ToolCall.tools` 是快照子集，`runAccess` 不高于父；
5. 四模式语义与 target 形态一致（async 立即返回 / sync 等终稿 / steer 注入 / next-run 排队）；
6. 工具超时：卡死工具在 timeout 后 `finish='interrupted'`，壳存活；
7. 存量不炸：91 个 children 子域仍可 list / 读历史；
8. 旧机制死透：§2.3 列的六个函数与 `--parent-id` 路径无调用方。

## 五、未竟与顺带修

1. `taskEnvelope` payload 不带 `meta.origin` → 子壳 run origin 落兜底 viewer。乙后首信由 `conv.deliver` 显式带 `meta: { origin: 'subagent' }`，自然修。
2. `session.json` 快照里 `tools` 的表达形态（row id 清单 vs 工具名清单）——A 批开工前定；`filterSpawnTools`（inherit.ts）的输出直接复用。
3. 前端转录区分「父的子任务 run」与「父的常规 run」——账本域已分，按域取；`SubBoardEntry.sessionId` 已有（B5），改指 uuid。
4. `subagent-context.json` / `interactions.jsonl` 等子域附属文件（提问 watch、代答桥）——B 批核对它们在新路径的宿主（应在 `delegations/<uuid>/` 或经 `replyConversation` 回父会话）。
5. `service.ts` L14「恒 mock provider」过时注释——E 批顺手删。

## 六、不做

- R-5 owner 失活子存活（§1.4 已裁）；需要长时后台的用 job（`background:true`）。
- 存量 children 物理迁移（91 域只读保留）。
- `ac-import` 的 kind 词表（历史迁移工具，cr-1377 已记）。
- 前端 `dialogId.kind` 的 single 词义（cr-1376，后置）。
- 实例级锁 / `instances/` 目录（甲方案产物，随乙消失）。
