# run 成因缺省章退役与应答可达谓词（run-origin-vocabulary-plan）

> 性质：实施计划——`origin` 回归单一语义「本轮为何存在」（缺省章退役、发信点显式化、事件分流闸）；「此刻人可达吗」立为派生谓词 `humanReachable`；会话身份不再混进 `ToolCall.origin`。
> 状态：现行 · cr-1882 2026-12-19 定稿（取代 cr-1877 稿的 `Speaker` 轴方案；裁决源自 cr-1875 讨论；承接 cr-1238 B5 / cr-1377）；§五 六项裁决已拍板，无待决项 · **cr-1889 2026-12-19 三批实施完毕**（落地偏离见文末「实施记录」）
> 读者：实施本档的开发者（新会话）；改 `LoopRunRequest.origin` / `respondersOf` / 权限门 / auto-title 的人。

## 〇、一句话

**origin 只回答「本轮为何存在」，缺席不猜；「此刻人可达吗」由键形 + 会话身份 + 本轮说话人派生，不再由任何单个词代答。**

## 一、背景与根因

### 1.1 现状

`origin` 一个词被当三件事用：

| 问 | 现行答案来源 | 问题 |
|---|---|---|
| 谁触发了这轮（拓扑） | `source`（壳 `sourceOf` L2197：事件→event、`sender==='user'`→user、其余 agent） | 正确；cr-1520 事件信封后已不混机制注入 |
| 这轮为何存在（机制） | `origin`——缺席盖 `viewer`（壳 `runOriginOf` L2219 / loop 入口 L414）；`driveRun` L1359 又以 `sessionOrigin ?? runOrigin` 让会话身份压过来由 | 缺席 = 猜；来由被身份遮蔽 |
| **此刻人可达吗** | `respondersOf(uuid, origin)` uuid 形只认 `viewer`（`ac-agents` L169）；门 L223 `call.origin !== 'viewer'` → `noReply` | **用机制词回答应答问题** |

### 1.2 隐患

| # | 面 | 症状 |
|---|---|---|
| H1 | 任务会话（`session.json.origin = task`）里运营者从 WebUI 说话 | 压顶 → origin=`task` → 门判无人 → 审批卡 `noReply` 超时关、ask 档 fail-closed——**人明明在** |
| H2 | 判定会话（`origin = inbound`）运营者介入 | 同上 → `inbound`；判定者无法分辨运营者指令与用户来信 |
| H3 | `send_agent` 委托轮 / 群成员 Agent 发言 | 发信点不带 `meta.origin` → 缺省 `viewer` → 终稿打 `delivered:'final'`、auto-title 可能命名 |
| H4 | auto-title（`auto-title.ts` L133） | 判据是本轮来由——压顶撤销后任务会话里人说话会被起名 |
| H5 | 缺省 `viewer` 的极性 | 缺省 = 「确证用户直答」→ 不挂 `noReply` deadline。**「发信点忘了写」≡「确认有人」**：agent 发言落进无会话身份的 uuid 会话时，无人上下文开卡即永久挂起（run 不收束、串行化门不释放） |
| H6 | WebUI singles 的 `session.json.origin` 缺席 | 首信不带 `meta.origin` → 不固化 → 同一会话里用户轮判有人、timer / interaction 轮判无人 |

### 1.3 根因

三个问题共用一个词，两处缺省章把「未知」翻译成「有人」；缺省让发信点的遗漏永不暴露。

### 1.4 发信点清点（全仓非测试调用点）

| 发信点 | 类型 | origin 现状 |
|---|---|---|
| `apps/host/user-stub.ts` `UserStub.send` L146（WebUI `conversation/deliver` 入口） | 话语 | **缺省 viewer** |
| `packages/ac-host-rows/src/groups-row.ts` `group/send` 扇出 L320、成员发言补投 user L343 | 话语 | **缺省 viewer** |
| `packages/ac-shell-rows/src/shims.ts` `send_group` 扇出 L777 | 话语 | **缺省 viewer** |
| `packages/ac-messaging-tools/src/index.ts` `send_agent` user 分支 L361、委托分支 L405 | 话语 | **缺省 viewer** |
| `ac-shell-conversation` `deliver()` 不带 `sender`（L888 `sender ?? 'user'`） | 话语 | 猜成 user |
| `ac-shell-subagent` 任务首信（`sender: 父 Agent` + `meta.origin:'task' / 'subagent'`） | 话语 | 显式 |
| timer / goal / job / archive / dream / memory-migrate / plugin / interaction 续跑 / inbound 判定 | 事件 | 显式（`EventEnvelope.origin` 必填，cr-1520） |

**缺省章只活在话语信封路径，命中点恰是 H3 / H5 / H6 的全部现场。**

### 1.5 不立 `Speaker` 轴（cr-1877 稿撤回）

| 判据 | 说明 |
|---|---|
| 与 `source` 同构 | Speaker 判定表（话语 ∧ `sender==='user'` → human / 其余话语 → agent / 事件 → none）与壳 `sourceOf` 逐行同构——零新信息 |
| 仍答不了可达 | interaction 轮（无人说话但人刚答复）、群内用户发言（human 但不开卡）、inbound（none 恰好对）——每个错位都要特例，等于换一个词继续一轴两问 |

## 二、终态规格

### 2.1 三事实一谓词

| 问 | 唯一事实源 | 本档动作 |
|---|---|---|
| 本轮谁在说 | `source` + `sender` | 不动；终稿打标、auto-title 改读它 |
| 本轮为何存在 | `origin` → run-end 行 | 去缺省、去压顶、发信点显式 |
| 会话为何存在 | `session.json.origin`（`SESSION_ORIGINS`，首见固化 L839） | 新增透传位 `sessionOrigin`（§2.4）；门臂 / auto-title 改读它 |
| 此刻人可达吗 | 派生谓词 `humanReachable` | 新立（§2.5），门 / ask / 标题 / conv-settings 共用 |

`RunOrigin` 词面：`viewer → direct`（端点直接发言，与事件词对偶；人 / 机由 `source` 分辨），其余词不变。

### 2.2 缺省章退役

| 位置 | 现行 | 终态 |
|---|---|---|
| 壳 `runOriginOf` L2215 | 话语缺席 → `'viewer'` | 话语缺席 → `undefined`；事件 → 本体 `origin` |
| 壳 `driveRun` L1359 | `origin: sessionOrigin ?? runOrigin` | `origin: runOrigin`——会话身份经 §2.4 独立透传 |
| loop 入口 L413 | `source==='event' ? 'mechanism' : 'viewer'` | 最后防线，**极性翻转**：缺席 → `'mechanism'` + stderr warn（未知 = 无人 = fail-closed）。批 1 后生产路径不可达 |
| 壳 `deliver()` L888 | `sender ?? 'user'` | 话语投递 `sender` 必填（缺席 throw） |
| `respondersOf(uuid, undefined)` L169 | run origin 缺席 → 判有人 | 由 `humanReachable` 取代（§2.5） |

### 2.3 发信点显式化与事件分流闸

| 发信点 | 写入 |
|---|---|
| `UserStub.send` | `payload.meta.origin: 'direct'`（`UserSendOptions.origin` 透传；`conversation/deliver` 恒传） |
| `group/send` / `send_group` 扇出 | `payload.meta.origin: 'direct'`——发言者是谁由 `sender` 承载，origin 不复述 |
| `send_agent` 两分支 | `options.meta.origin: 'direct'`——**不走 `options.origin`** |

**事件分流闸。** `DeliverOptions.origin`（L155）是事件分流位：在场即合成无 sender 的事件信封（L887），用户发言会落成 context 行、`source='event'`、判无人。现行类型对 `'direct'` 合法，误用无阻拦。两道闸：

| 闸 | 规格 | 覆盖面 |
|---|---|---|
| 类型面 | `contract.ts`：`SPEECH_ORIGINS = ['direct'] as const`；`SpeechOrigin = typeof SPEECH_ORIGINS[number]`；`RunOrigin = SpeechOrigin \| <事件词>`；`EventOrigin = Exclude<RunOrigin, SpeechOrigin>`；`DeliverOptions.origin?: EventOrigin` | 直接按壳类型调用的点（编译错误）；`@ts-expect-error` 用例锁 |
| 运行时面 | `deliver()` L887 分流前：`options.origin ∈ SPEECH_ORIGINS` → throw（文案指路「端点发言走 sender + meta.origin」） | **主闸**——各消费方自声明窄接口 `origin?: string`（`ac-jobs` / `ac-goal` / `ac-memory` / `ac-ask-questions` …），编译期闸不覆盖 |

`SPEECH_ORIGINS` 是话语词单源，类型与运行时闸同源派生。反向不设闸：话语路径 `meta.origin` 可带 `task` / `subagent`（任务首信），不是单值。`ac-envelope-core` `EventEnvelope.origin` 维持 `string`（纯库不 import 上游），L121–123 注释「消费面直通时由 typecheck 对齐」失实（壳 L2217 是 `as RunOrigin` 断言）——改为「词表闸住壳 `deliver()` 与 `runOriginOf`」。

### 2.4 会话身份透传

| 契约位 | 增项 | 装配点 |
|---|---|---|
| `LoopRunRequest` | `sessionOrigin?: SessionOrigin` | 壳 `driveRun`：`isSessionOrigin(readSessionSnapshot(uuid)?.origin)` |
| `ToolCall` | `sessionOrigin?: string` | loop 装配 call 处（`ac-agent-loop/src/service.ts` L734 origin 透传旁）；`ac-run-code` 桥接（`tool.ts` L422）同步 |
| `StreamMeta`（`ac-envelope-core/src/stream.ts` L87） | `sessionOrigin?`、**`source?`** | loop run-started 帧（L918 旁）——auto-title 是该帧订阅方，无它读不到会话身份与本轮说话人 |

### 2.5 `humanReachable`（`packages/ac-agents/src/service.ts`，取代 `respondersOf`）

签名 `humanReachable(conversationId, { sessionOrigin?, source? }): boolean`——两参可选；无 run 上下文的读面传空，只走键形与「快照缺席」档。

| 键形 | 会话身份 | source | 可达 | 理由 |
|---|---|---|---|---|
| pair 含 `user` | — | — | **true** | 用户是对桶一端 |
| pair 不含 `user` | — | — | false | 机器间 / 自会话 |
| 群成员流 `gid~member` | — | 任何 | **false** | 裁决 #4：群是广播面，不设审批应答面 |
| uuid | `direct` | — | **true** | 用户开的会话，含其中 timer / interaction 轮（修 H6） |
| uuid | `task` / `subagent` | `user` | **true** | 运营者刚在本轮说话（修 H1） |
| uuid | `task` / `subagent` | agent / event | false | 委派只认发起会话授权（cr-1394） |
| uuid | `inbound` | `user` | **true** | 运营者介入判定会话（修 H2） |
| uuid | `inbound` | event | false | 来信者在通道另一端 |
| uuid | 缺席（存量） | `user` | true（挂 deadline） | 存量降级：有人在说，身份未确证 |
| uuid | 缺席 | 其余 | false | **极性翻转**（原 `origin === undefined → true`） |
| group / plain | — | — | true | M19 用户直答面 |

**三档**（消费方按档分流）：确证可达（开卡无超时）／未确证可达（开卡，挂 `noReply` deadline——仅「uuid ∧ 快照缺席 ∧ source=user」一格）／不可达（不开卡，门 veto fail-closed，ask 档同样拒）。

群成员流判定靠名册（`memberStreamGroupOf`），键面与普通 pair 同形——不可用词法。

### 2.6 消费面改读

| 消费面 | 现行 | 终态 |
|---|---|---|
| 门审批卡 L223 | `call.origin !== 'viewer'` → `noReply` | `!humanReachable` → 既有 veto 分支（L467）；`noReply` 只挂**未确证可达**档 |
| 门臂选择 L132 / L143；解锁文案分叉 L472 | `call.origin === 'subagent' / 'inbound'` | 改键 `call.sessionOrigin`——事件轮落进 subagent 会话不再漏到标准链吃 Agent 层 `allow` |
| 壳终稿打标 L1401 | `runOrigin ∈ {viewer, interaction}` | `source === 'user' \|\| origin === 'interaction'`（终稿 = 对人的回信；修 H3） |
| auto-title L133 | `request.origin !== 'viewer'` | `sessionOrigin ∈ {direct, 缺席} ∧ source === 'user'`（修 H4） |
| `SESSION_ORIGINS` L157 | `{viewer, task, subagent, inbound}` | `{direct, task, subagent, inbound}`；`isSessionOrigin` 读侧兼容 `'viewer'`，写侧只写 `direct` |
| `humanPresentOf` L178 | `respondersOf(convId)` | 薄包装 `humanReachable(convId)`；消费方**不动**：`ac-conv-settings.effective` L213、`conv-settings/set` 写闸 L690、壳 `peerOfAsk` L245（peer 代答路由——判定会话可达性变化不改其 pair 形语义） |
| `ac-persona` L90 / `ac-env-pulse` L112 / `ac-usage` L305 | 读快照 origin / `req.origin` / `meta.origin` | 不动——压顶撤销后 `request.origin` 恢复来由语义，判定才准确 |
| `ac-ledger` fold 的 `viewer` 参数 | 投影视角 | **不动**——与 run 成因正交 |

### 2.7 形态对齐表

| 形态 | 会话键 | 会话身份 | source | origin | humanReachable |
|---|---|---|---|---|---|
| Agent 直聊 | `user~alpha` | — | user | direct | true |
| 独立会话 single | uuid | direct | user | direct | true |
| single 里的 timer 轮 / 审批续跑 | uuid | direct | event | timer / interaction | **true**（修 H6） |
| 任务会话（运营者进来） | uuid | task | user | direct | **true**（修 H1） |
| 任务会话（Agent 续投） | uuid | task | agent | task | false |
| 判定会话（IM 来信） | uuid | inbound | event | inbound | false |
| 判定会话（运营者介入） | uuid | inbound | user | direct | **true**（修 H2） |
| 群成员流（用户 / Agent 发言） | `gid~member` | — | user / agent | direct | false（裁决 #4） |
| `send_agent` 委托 | `a~b` | — | agent | direct | false（终稿不打 final） |

### 2.8 否决的备选

| 备选 | 否决理由 |
|---|---|
| 新增 `Speaker` 轴 | §1.5 |
| 运营者介入用新 origin 词（`operator` / `human`） | 人入场不改变会话为何存在，也不改变本轮是「端点直接发言」；`operator` 与 user 端点身份重复 |
| 只改 `sessionOrigin ?? runOrigin` 优先级 | 修 H1 / H2，修不了 H3 / H5 / H6 |
| 只在文档注明「不走 `options.origin`」 | 窄接口编译期不报；误用即用户发言静默成事件——必须有运行时闸 |
| loop 入口 throw | 生产唯一调用方是壳，批 1 后恒显式；throw 只打红测试与直调面，翻转 + warn 已让遗漏在 e2e 暴露且失败方向 fail-closed |
| 保留 `viewer` 不改名 | 一词双义（ledger 端点视角 / 用户发起）继续存在 |
| 新 sender `'operator'` | sender 是端点词汇，运营者就是 user；键法 / 队列 / 合并键全要动 |

## 三、分批切分

批 1 是加法，批 2 才翻极性——**顺序不可倒**（批 2 先落会把尚未显式化的用户路径盖成 `mechanism`）。建议同一 PR 连续落地。

### 3.1 批次表

| 批 | 改动面 | 验证目标 |
|---|---|---|
| **1 词表 + 发信点显式 + 分流闸** | `ac-agent-loop/contract.ts`（`viewer → direct`；`SPEECH_ORIGINS` / `EventOrigin`）；`ac-agents`（`SESSION_ORIGINS` 改词、读侧兼容、`respondersOf` 认 direct）；`ac-envelope-core`（`EventEnvelope.origin` 注释）；`ac-shell-conversation`（终稿打标词、`deliver` 话语路径 `sender` 必填、事件分流闸 L887）；`ac-permission-gate` / `ac-shell-rows/auto-title`（判据词）；发信点五处；测试改词（cr-1367 B3.2 / cr-1377 用例） | ① 话语信封发信点 `meta.origin` 显式率 100%；② WebUI 新建 singles 的 `session.json.origin === 'direct'`；③ 全仓无 `'viewer'` 作为 run 成因写面（读侧兼容除外；`viewer/sessions` 路径域与 ledger 投影参数不在扫描面）；④ 任务 / 判定 / 机制轮的可达判定与改前逐项一致；⑤ `deliver(agentId, text, { origin: 'direct' })` 抛错、零信封出站、零行落账 + `@ts-expect-error` 类型闸用例锁 |
| **2 缺省退役 + 身份透传 + `humanReachable`** | `contract.ts`（`LoopRunRequest.sessionOrigin`）；`ac-envelope-core/stream.ts`（`StreamMeta.sessionOrigin` / `source`）；loop 入口翻转 + warn、装配 `ToolCall.sessionOrigin`（L734 旁）、run-started 帧（L918 旁）；`ac-run-code` 桥接；壳 `runOriginOf` 返 undefined、`driveRun` 撤压顶 + 透传；`ac-agents` `humanReachable`；门（可达判据 / `noReply` 档 / 两臂改键 / 文案分叉）；auto-title；终稿打标改读 source；测试锁 | ① 任务会话里 `sender:'user'` 发言 → `ToolCall.origin === 'direct'`、可达 true、审批卡无 `noReply`；② agent 委托轮（无 `meta.origin` 的存量信封）→ origin 不为 direct、终稿不打 `delivered:'final'`；③ WebUI single 的 timer 轮与审批续跑轮可达 true，续跑轮 `request.origin === 'interaction'`；④ 判定会话 IM 来信不可达（peer 代答路由不变）、运营者介入可达；⑤ subagent 会话里事件轮的 ask 档仍只认发起会话快照；⑥ loop 入口 warn 探针在 `pnpm test` 全量零次；⑦ auto-title 对 task / inbound 会话恒静音；⑧ 群成员流用户 / Agent 发言均不开卡 |
| **3 文档同步** | `session-design.md §12.2`（词表 + 三层权威第三层拆为「run 为何存在 / 会话为何存在 / 人可达吗」）；`inbound-channel-plan.md §5.1`；`envelope-dichotomy-plan.md` 注记 | 三档无双轨叙事；§12.2 列出 `humanReachable` 表与形态对齐表 |

**测试标准**（两批相同，按改动面走验证阶梯）：`pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 lint；`npx vitest run packages/ac-shell-conversation packages/ac-permission-gate packages/ac-shell-rows packages/ac-agents`；动了契约 → `pnpm test` 全量。收官只认验证目标全达。

### 3.2 存量兼容

| 存量形态 | 读侧 | 写侧 |
|---|---|---|
| `session.json.origin = 'viewer'` | `isSessionOrigin` 两词都认；`humanReachable` 同 direct | 只写 `direct` |
| run-end 行 `origin: 'viewer'` | 无消费面需改（usage 只按 archive 分流） | — |
| 换代窗口在途 run 无 `ToolCall.sessionOrigin` | 门臂：缺席 → 退回 `call.origin ∈ {subagent, inbound}`（压顶时代 origin 即身份，等价旧判定）；可达：缺席 → 走「快照缺席」档 | — |
| 换代窗口在途话语信封无 `meta.origin` | 壳返 undefined → loop 盖 `mechanism` + warn → 判无人（fail-closed；窗口 ≤ 在途信封寿命） | — |

## 四、与 reception 会话入口的关系

本档是 [reception-web-entry-plan.md](../platform/reception-web-entry-plan.md) 的**前置**：运营者介入的前端气泡判据 = 发言行 `agent_id:'user' ∧ source:'user'`（§2.7）；人在场判定修好是入口可用的前提（H1 / H2）。判定提示词认识「运营者介入」不在本档。

## 五、裁决（cr-1882 2026-12-19 拍板）

| # | 问题 | 裁决 |
|---|---|---|
| 1 | `viewer → direct` 改名 | 执行（批 1） |
| 2 | 群成员 Agent 发言的 origin | `direct`——`source='agent'` 分辨人 / 机 |
| 3 | inbound 判定轮 | 不可达（event 轮，回程走 peer 代答）；运营者介入可达 |
| 4 | 群成员流用户发言 | **恒不开卡**——群内开卡审不过来；要人裁的调用在群里一律 fail-closed，靠预授权（approval 快照 / Agent 层）解锁 |
| 5 | loop 入口最后防线 | 极性翻转 + warn，不 throw |
| 6 | 快照缺席 ∧ `source='user'` | 可达，挂 `noReply` deadline（保留 cr-1366 超时保险） |

## 六、代码映射点

| 契约 | 落点 |
|---|---|
| `RunOrigin` / `SPEECH_ORIGINS` / `EventOrigin` / `LoopRunRequest.sessionOrigin` | `packages/ac-agent-loop/src/contract.ts` L49 / L130 |
| loop 入口防线 / `ToolCall` 装配 / run-started 帧 | `packages/ac-agent-loop/src/service.ts` L413 / L734 / L918 |
| `StreamMeta` | `packages/ac-envelope-core/src/stream.ts` L87 |
| `runOriginOf` / `driveRun` / `deliver` 分流闸 + sender 必填 / 终稿打标 | `packages/ac-shell-conversation/src/service.ts` L2215 / L1359 / L887–888 / L1401 |
| `SESSION_ORIGINS` / `humanReachable` / `humanPresentOf` | `packages/ac-agents/src/service.ts` L157–180 |
| 门：可达 / `noReply` / 两臂 / 文案 | `packages/ac-permission-gate/src/index.ts` L467 / L223 / L132 / L143 / L472 |
| auto-title | `packages/ac-shell-rows/src/auto-title.ts` L133 |
| `ToolCall.sessionOrigin` | `packages/ac-tools/src/contract.ts` L139 |
| `run_code` 桥接 | `packages/ac-run-code/src/tool.ts` L422 |
| 发信点 | `apps/host/user-stub.ts` L146；`packages/ac-host-webui/src/web-api.ts` L207；`packages/ac-host-rows/src/groups-row.ts` L320 / L343；`packages/ac-shell-rows/src/shims.ts` L777；`packages/ac-messaging-tools/src/index.ts` L361 / L405 |
| 测试锁 | `packages/ac-shell-conversation/tests/service.test.ts`（cr-1367 B3.2 / cr-1377 用例改词 + 分流闸）；`packages/ac-permission-gate/tests/gate.test.ts`（可达矩阵）；`packages/ac-agents/tests/resolve.test.ts`（`humanReachable` 表，含群成员流两行） |

> 变更登记：cr-1882 2026-12-19 重写（撤回 cr-1877 的 `Speaker` 轴；裁决源自 cr-1875 讨论；承接 cr-1238 B5 / cr-1377）。

## 七、实施记录（cr-1889 2026-12-19）

三批同 PR 落地；与本档规格的偏离（均为实现期核出的规格缺口，按本档精神处置）：

| # | 偏离 | 处置 |
|---|---|---|
| I1 | §2.5 谓词签名是 `humanReachable(...): boolean`，三档由消费方「按档分流」但布尔签名读不到档 | 增 `humanReachOf(...): HumanReach`（'confirmed' / 'unconfirmed' / 'none'）为本体，`humanReachable` 是其布尔归一；门读三档（unconfirmed 挂 noReply），`humanPresentOf` 与 conv-settings 读布尔 |
| I2 | 群成员流判定「靠名册 memberStreamGroupOf」——ac-agents 不能 import 带盘读的 ac-core-utils groups（纯函数零 ctx 状态的包纪律） | `HumanReachOptions.group?: { get(id) → { members } }` 注入名册面：门软取 `ctx.group`；名册缺席退词法（成员流不含 user 段同判不可达） |
| I3 | §2.5「source 缺席（无 run 上下文读面）」与门「换代窗口在途 run（两位皆缺）」是两种缺席 | 谓词层：source 缺席 → uuid 确证（humanPresentOf 行为不变）；门层 `reachOf`：两新位皆缺 → 退回压顶时代「origin 即身份」（viewer/direct 有人、task·subagent·inbound 无人、其余 fail-closed）——直调面无身份无说话人 = 未知 ≠ 确认有人（H5 方向） |
| I4 | §2.6 终稿打标 `source === 'user' \|\| origin === 'interaction'` 漏了「sender 是 Agent 但回信投 user」的转投形态（对等 Agent 回执 notice、作答重放） | 判据加 `replyTargetOf(env) === 'user'`；两转投发信点同时补 `meta.origin`（direct / interaction），不再靠缺省 |
| I5 | §2.4 `ToolCall` 只列 `sessionOrigin`，可达判定的「本轮说话人」无透传位 | `ToolCall.source`（LoopSource）随 loop 装配 + run_code 桥接透传——§2.5 表的 source 列由此到达门 |
| I6 | 存量 `session.json.origin = 'viewer'` 读侧兼容 | `sessionOriginOf` 归一（viewer → direct）：壳两处读点与 auto-title 经它；首见固化不改写盘（事件轮不触快照重写），`writeSessionSnapshot` 写侧归一只写 direct |
