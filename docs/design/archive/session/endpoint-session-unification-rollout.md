# 端点会话统一实施推进手册（rollout handoff）

> 性质：交接（已冻结归档）——B0-B6 七批实施的文件级执行序、开工前裁决与开工纪律的完整记录；实施已完成，不再作为接力入口。
> 状态：**已冻结归档** · cr-1374 2026-11-28 归档（七批全 ☑，§五 全部闭环/转 CR）· cr-1361 2026-11-28 · cr-1362 2026-11-28 修订（D1-D4 裁决落稿 + 复审勘误）· cr-1363 2026-11-28 修订（target 的 system 改覆写语义）· cr-1364 2026-11-28 B0 落地（进度板 + §五 #7）· cr-1365 2026-11-28 B1 落地（uuid 键翻新 + 存量回落注记）· cr-1366 2026-11-28 U+B2 合流落地（respondersOf 单源 / approval 兜底 / interactionOpened 统一通道 / 代答桥）· cr-1367 2026-11-28 B3 落地（placement 贯通 + convOf 退役 + session.json）· cr-1368 2026-11-28 B4 落地（D1/D3/D4：target 分流 + system 覆写 + session.register + 递归闸）· cr-1369 2026-11-28 B5 落地（双向清单 + 宿主三面 + kind 分组）· cr-1370 2026-11-28 B6 落地（回信归位 + 前置归因闭环）**七批全部完成** · cr-1371 2026-11-28 收官（plan 回改 + model 状态补齐 + §8 #3 裁决记档 + 守门违规自查修）；→cr-1359 计划本体；→cr-1360 键形裁决；→cr-1357 统一律
> 读者：新开会话的实施者（自包含入口——设计裁决细节住计划本体，本档只管怎么干）。

## 〇、开工前 3 分钟

| 步 | 内容 |
|---|---|
| 1 | 读本档全文（约 8 分钟） |
| 2 | 需要设计依据时读 [endpoint-session-unification-plan.md](endpoint-session-unification-plan.md)（四组特化 S1-S4 / 终态规格 / 各批验收目标 / 显式不做） |
| 3 | 需要概念模型时读 [endpoint-session-model.md](../../session/endpoint-session-model.md)（统一律 / 对偶验证表 / 不对称残留）；键词法三层权威读 [session-design.md](../../session/session-design.md) §12 |

阅读优先级：源码 > 计划文档 > 本档。本档与源码冲突时以源码为准，修完顺手回改本档并登记 CR。

## 一、开工前裁决（cr-1362——用户 2026-11-28 拍板，实施不得偏离）

四条裁决回答审查提出的四个阻塞项；源码证据与推理见 cr-1362 详情（`cr/logs/cr-1362.md`）。

| # | 裁决 | 实施含义 |
|---|---|---|
| D1 | **spawn target 不铸造身份**——target（既有 Agent / 预设如 `__standard__`）= 注册表既有身份，只在服务方壳开新 uuid session | 物化 / `deriveChildAuth` / `spawnProcess` 全不参与 target 形态；**`system` 对 target 形态 = per-session 覆写**（cr-1363 用户裁决：不失效、不改身份——落在会话元信息，run 装配时替换 CALLER 前缀段并静音 PERSONA 段，§二 B4.2）；`name/tools` 对 target 形态无承载面（身份名 / 行集是 agent 级）——与 target 同传即 fail-loud，不静默忽略。原语归位：「向既有端点开新 session 并投首信」= conversation `deliver` 的 uuid + `replyConversation` + `meta.origin` 组合；subagent 工具的 target 分支只是调用方 |
| D2 | **无人场景统一交互**——把 subagent 的 ask/answer 泛化为「无人在场」的统一规则，不按键形各修一处 | 三件套（§二 U 批）：① 应答者判定单源（读 origin / 登记层，键形只做存量降级）；② 无人场景兜底 = 超时自行决断 + 通知发起方（ask 既有 cr-1148 C 支线泛化到 approval）；③ 代答路由统一走 `interactionOpened` 通知 + `interactionReply` 回投（peer-ask 正文标记协议退役并入） |
| D3 | **任务会话与用户新建会话同一流程**——agent 开任务会话 = user 开 singles 会话：同一签发（`issueConversationId`）、同一登记（`meta/sessions/<uuid>.json`）、同一清单，差别只在元信息 | 门闸一律读元信息：meta 条目带 `origin`（`user` / `agent:<id>`）与 `participants`；singles 列表缺省只列 origin=user，任务视图列 origin=agent；`listIds` 扫 uuid 桶后按 meta 分向；直播帧 / 未读 / 标题 / 归档面同读 meta |
| D4 | **发起方侧清单区分方向**——同一 Agent 的 `sessions/` 下既有「我发起的」又有「我服务的」uuid 桶 | 发起方清单事实源 = **发起方的 origin 登记**（§二 B4.3）：B 发起 A 的任务，B 经服务帧向宿主登记 `meta/sessions/<uuid>.json` origin=agent:B（发起方 = 元信息写者，宿主 singles 行受理——同 title.set 服务帧先例）；`listOp` 按 `origin.agent === 本 Agent` 列「我发起的」，服务方视角按 `participants 含本 Agent ∧ origin.agent ≠ 本 Agent` 分列；两向同面不同过滤 |

与计划本体冲突处（plan §二「预设 id 合法目标 = 用预设定义塑形」的「塑形」读法、§三 B4 行；plan B1 验证目标「admin op 面退役」）以本表为准，plan 随 B4 完成后收口回改（§五 #6）。

## 二、进度板与批次执行序

### 进度板（每批完成后更新本表，批内步骤 ☐/◐/☑）

| 批 | 内容 | 状态 | CR |
|---|---|---|---|
| B0 | 词汇铺底（键词库清障 / 信封词汇注记 / origin 词表） | ☑ | cr-1364 |
| B1 | answer 通道统一 + uuid 键翻新（同批） | ☑ | cr-1365 |
| U | 无人场景统一交互（D2——与 B2 有并行窗） | ☑ | cr-1366 |
| B2 | 提问通知泛化（`interactionOpened`） | ☑ | cr-1366 |
| B3 | 会话注入件单源 + origin 随 session | ☑ | cr-1367 |
| B4 | 任务 session（D1 / D3 / D4 落地批） | ☑ | cr-1368 |
| B5 | 清单读面统一（发起方分向 + 宿主 RPC 三面 + 前端消费面） | ☑ | cr-1369 |
| B6 | user 域回信归位（postReply cr-1046 残留） | ☑ | cr-1370 |

批次依赖：B0 → B1 → U → B2 → B3 → B4 → B5 → B6（U 与 B2 可并行；B4 依赖 U 的应答者判定面；B6 依赖 B4 的 D3 登记面）。
inbound 前置门：inbound 通道行 P2 开工 = B1-B3 + U 完成；dispatch 形态收口 = B4/B5 完成。

### B0 词汇铺底（半天）

1. `packages/ac-conv-keys/src/keys.ts` + `tests/keys.test.ts`——**`sub-` / `sub_` 词形分裂清障**：`newChildId`（ac-shell-subagent service.ts）产 `sub-`，键库 `SUB_KEY_PREFIX = sub_`——`isSubKey` 对现行子 id 恒 false，messaging-tools L254 / L263 两分支对 ac-shell-subagent 的子是死代码。裁决二选一并落码：(a) `newChildId` 改产 `sub_`（与键库一致）；(b) 判词弃用，两分支改走 `subagents.get(id)`。推荐 (b)——「是不是子」归注册面判定，键库不承载（cr-1213 键面不可辨公理）。`isSingleSessionId` **零改动**：singles / sub / 任务桶三态同为 uuid 形，形状相同、态归登记层（session-design §12 三层权威）。
   **实施注记（cr-1364）**：取 (b)。两分支在现行词形下不只是死码而是行为错误（发信归一落幽灵对桶 / 直投恒报未注册），且分支内 `subagents.send` 未 await——一并修。连带：`ac-jobs/tests/wakeup.test.ts` 假 subagents 的 `sub_` 前缀判据改显式集合；前端 `routeDialog` 词法闸（cr-1137）对子帧从未生效（铸造词 `sub-` 一直落 plain）——注释更正，子 presence 归 B5（§五 #7）。
2. `packages/ac-envelope-core/src/envelope.ts`——payload 词汇注记块（现文件对 payload 词零注记）：`interactionOpened`（childAsk 升格目标词，与 `interactionReply` 成对）/ `interactionReply` / `completion` / `replyConversation` / `notice` / `mechanism` / `meta.origin`。**不用 `interaction-opened`**——该词已被旁带流帧 kind 占用（envelope-core `stream.ts` L52 → `apps/shell/boot.ts` L1211 → stream-bridge → 前端 `durable-interaction/opened`），三层同名必混。
3. `packages/ac-agent-loop/src/contract.ts`——`RunOrigin` 词表增 `'task'`（agent 端点任务 session 首信；对偶 `'viewer'` = user 端点首信）。
4. 验证：`npx vitest run packages/ac-conv-keys packages/ac-messaging-tools` + `pnpm typecheck`。

### B1 answer 通道统一 + uuid 翻新（入口批，两项同批做——避免两次全量测试成本）

1. `packages/ac-shell-subagent/src/service.ts`——answerOp 控制帧分支退役（`proc.control` 路径删除，恒走 interactionReply 信封 `deliver()`；answerOp 保留为工具面薄包装）。副作用写明：父侧返回的 `status` 退化为常量 `'answered'`（信封投出即返回，duplicate / not-found 在**子侧 store** 判）——工具面 `action=answer` 的 note 文案改「已投递作答」。
2. 同文件——uuid 键翻新：`taskEnvelope` / `answerOp` / `sessionDirOf` / `childPaths` 路径代数换铸造 uuid（原 pairKey `父~子` 键退役；uuid 由发起方铸造随信封 `uuid` 字段携带，`issueConversationId()` 即签发单源——不新增铸词）。
   **实施注记（cr-1365）**：uuid 持久化点 = 子域单元文件 `session.json`（`sessionUuidOf` 单源：缓存 → session.json → 存量回落 → 铸造）。**存量回落**为手册未预见项：B1 前的子账本在 `父~子/` 目录，直接铸造新 uuid 会续会话断链——`legacySessionDirOf` 取 `sessions/` 下 mtime 最新目录续用（子壳对 uuid 零形状校验，目录名即身份），首次触达固化到 session.json。answerOp 投递结构与 sendOp 同构（在管句柄优先，死链降级 deliver）。
3. `packages/ac-shell-subagent/tests/service.test.ts`——控制帧用例改信封正例；幂等重投 duplicate；无 pending 投递 fail-loud；uuid 寻址正例（双端各写断言）。
4. 存量断言随翻新：`apps/host/tests/e2e-subagent.test.ts` L86-87（`sessions/mama~<id>` 路径断言）、`packages/ac-shell-conversation/tests/service.test.ts` cr-863 组 fixture（L84 子域 sessionDir 形态）。
5. `apps/shell/boot.ts`——零改动（recoverPendingInbox 既有语义承接），仅回归确认。
6. `packages/ac-host-webui/src/face-shell.ts` L319-351 `interaction/reply` RPC——**不动**：它走 `interaction-reply` admin op，是 WebUI 直连应答面（plan「WebUI RPC = 加速层」）；plan B1 验证目标「admin op 面退役」修正为「subagent 对 admin op 的使用退役」。

注意：`subagents/updated` 事件载荷的 id 词形（events.ts）**本批不动**——随 B5 前端消费面一起退役。

### U 无人场景统一交互（D2 落地批——新批，与 B2 有并行窗）

现状三道防线各管一段且全靠键形：`humanPresentOf`（ac-agents L141）判 pair 含 user / 单段 = 有人；`formDeniedBy` 判 self 桶裁剪交互工具；permission-gate D7 无人拒。uuid 任务桶使三者全部误判「有人」（`humanPresentOf(uuid)` 恒 true——resolve.test L129 锁定）。本批把判定改为读 origin / 登记层，并把 ask / approval 两类交互在无人场景下收口到同一套兜底。

1. **应答者判定单源**——`packages/ac-agents/src/service.ts`：新增 `respondersOf(key, origin?)`（`humanPresentOf` 改为其薄包装）：键形 uuid ∧ origin 在场 → 按 origin（`viewer` = 有人；其余 = 无人）；键形 pair → 既有词法；存量无 origin → 键形降级。`LoopRunRequest.origin` 已是 run 级一等字段（contract.ts L113）；`ToolCall` 增 `origin?`（ac-tools contract.ts L93）由 loop 构造 call 时透传（service.ts L640）。消费面：ask-questions L503（noReply 超时）、permission-gate L231（D7 格）、conv-settings `effective` L221（无人桶恒 {}）、web-api conv-settings/set 写门 L639。
2. **approval 补超时兜底**——`packages/ac-permission-gate/src/index.ts` `askApproval`：无人场景 open 时带 `deadline`（与 ask `NO_REPLY_TIMEOUT_MS` 同源常量——上提到 ac-durable-interaction），超时 close → 拒（fail-closed 语义不变：无人 = 不执行；变化 = 不再永久挂死 run）。有人场景维持现状（无 deadline，等用户）。
3. **代答路由统一**——`packages/ac-shell-conversation/src/service.ts`：cr-1148 peer 路由（`peerOfAsk` L115 / `pushPeerAsk` L1807 / `forwardPeerAnswerIfAny` L406 / `peerAskSeen` L399）退役并入 B2 的 `interactionOpened` 通道：opened 且无人场景 → 按发起方（任务信封 `replyConversation` 持有者 = 发起方壳）投 `interactionOpened` 信封（替代 childAsk 与 peerAsk 两套）；对端回投一律 `interactionReply`（`[peer-ask:<id>]` 正文标记协议退役——send_agent 不再承担代答通道，工具描述 L226 同步删「已 spawn 子 Agent 的 sub_ id 亦可」指引）。`unattended.test.ts` cr-1148 组迁移为 interactionOpened 正例。
4. `packages/ac-ask-questions/src/index.ts`——工具描述（L442）与 `GUIDELINES_ASK` 段（L151）改写：无人场景 = 「问发起方」（经 interactionOpened 到发起方 Agent），超时自行决断；删「转投用户在场的会话」指引（D3 统一后无特殊通道）。
5. 验证：`npx vitest run packages/ac-agents packages/ac-permission-gate packages/ac-ask-questions packages/ac-shell-conversation` + `pnpm test` 全量（动了契约与会话链路）。

### B2 提问通知泛化（依赖 U.3 的通道合并）

1. `packages/ac-shell-conversation/src/service.ts`——收信面拦截词升格：`childAsk` → `interactionOpened`（约 L307 拦截段）；`interactionReply` 反向词不动。`pushChildAsk` L1787 换词；payload 携带 `record`（对端零盘读——peerAsk 原带 record 的设计保留，childAsk「只带 id、盘读为准」的省略不再需要）。
2. `packages/ac-shell-subagent/src/service.ts`——`watchAsksOf` 归位兜底加速（注释声明主从：事件信封为主、盘 watch 兜底——兜底理由 = 存量老子壳无推送面）；`notifyChildAsk` 换收 `interactionOpened` 词。
3. `apps/host/boot.ts` `pendingAskParentIds`（cr-734 扫 children 域 interactions.jsonl）——随 B4 子域退役评估：target 形态无 children 域，pending ask 持有者 = 服务方壳，由 U.3 的 opened 通知直达发起方；本扫描面只需覆盖「存量子域 + 换代窗口」。
4. 验证：陈代信封重放负例（service.test.ts cr-863 组迁移）+ `pnpm typecheck` + `pnpm test` 全量（信封词汇 = 契约）。

### B3 会话注入件单源 + origin 随 session

1. `packages/ac-shell-subagent/src/service.ts`——消解 convOf / originCache 双份缓存：`injectAskNotice` 与完成回执注入共用单源件 = `conversation.deliver` 增 `placement:'steer'` 选项（忙即 steer、闲即 run 的决策归会话状态机——调用方不再手工 `agentLoop.steer` L844-849）；`noteOrigin` / `readOriginConversation` 的 inbox 回落扫描（cr-732）随 B1 uuid 翻新退役（uuid 键下首信封即带 origin，无历史子回落面）。
2. origin 落盘写者——D4 单写者约束下 `sessions/<uuid>/` 归该桶所属壳（服务方 A），发起方 B 不能写 A 域；**origin 随首信封携带（`payload.meta.origin` + `replyConversation`），接收壳落盘**到 `sessions/<uuid>/session.json`（新单元文件——不入账本头行：v1 头行永不重写，且 splitHeader 白名单外全进 extra，会话语义入 header 属越权）。本批只做读取面：`respondersOf` 经 U.1 读 origin。
3. ~~ac-agent-loop events.ts 注入件接线~~——**删除**：cr-1251 消费点已贯通（steer 路径落账归 `loop/inject-consumed`），无点名缺口。
4. 验证：`npx vitest run packages/ac-shell-subagent packages/ac-shell-conversation` + `pnpm typecheck` + `pnpm test:integration`（注入链）；cr-711 / cr-730 既有用例行为等价。

### B4 任务 session（D1 / D3 / D4 落地批）

1. `packages/ac-conv-keys/src/`——`pairKey` 边界对接：uuid 键不进 pair 翻译（与 B0 合拢；tree.ts / fixture.ts 注释级改动并入本条，不单列）。
2. `packages/ac-shell-subagent/src/service.ts`——spawn target 分流（D1）：`target` 在场（agent id 或 `__standard__` 等预设 id——两者同类，经 `ctx.agents.has(target)` 校验，shims L138 `has` 即注册面）= 不铸造身份、不物化、不派生授权，直接 `conversation.deliver(target, task, { conversationId: issueConversationId(), sender: 本 Agent, source: 'agent', replyConversation: 发起会话, meta: { origin: 'task' } })`；`name/tools` 与 target 同传 → fail-loud。**`system` 覆写链**（与 D3 登记同拍）：`session.register` 载荷带 `system` → `meta/sessions/<uuid>.json` 条目存 `system` 字段（per-session 塑形位——对偶铸子路径写进子身份 config 的 `system`，target 路径没有身份可写，故落会话元信息）；服务方壳 run 装配（conv service L765 / L1381 / L1417 三处 `config.system` 取值）改经单源 `effectiveSystemOf(config, uuid)`：meta 条目有 `system` → 以其替换 `config.system` 作 CALLER 前缀；PERSONA 段（ac-persona L57-66）对「meta 带 system 的会话」返回空串（完全接管人格——与铸子路径「传入即完全接管、不继承父 persona」同语义）；前缀快照（cr-888）把覆写文本物化进 CALLER 段（materializeSections L231 承载 initial），指纹键面不变（CALLER 已排除在 sectionSet/sectionOrders 之外）。续聊（send）与重跑均从 meta 取——覆写跨轮 / 跨重启稳定，与铸子路径「固化」语义一致。`target` 缺席 = 现行 `materializeChild` 不动（铸子身份路径保留——不动 filterSpawnTools / budget / 物化链）。
3. D4 发起方登记——同处 deliver 前：经服务帧 `session.register`（新增 verb——同 `title.set` 服务帧通道，`client.serviceCall`）向宿主登记 `meta/sessions/<uuid>.json`：`{ id, agentId: target, origin: 'agent:<发起方>', participants: [发起方, target], createdAt, system? }`（`system` 可选——在场即 per-session 覆写，B4.2 消费）；宿主受理面 = singles 行（meta 唯一写者，见本批 5）。
4. 递归闸——发起链端点查重 + 深度上限：链 = 发起方 session 的 `session.json` 读取（A 在 B 发起的 session 内再 spawn C → 链 [B, A]，target=C 不在链上 → 放行；A→B→A 链上重复 → 拒）；深度上限缺省 1（B4 e2e 需显式配置开到 2），配置键 `settings['subagent'].maxDepth`（Agent 级）；preset id 是链上端点照常查重。无 session.json（user 发起的 singles）= 链 [user, 本 Agent]。
5. D3 统一登记面——`packages/ac-host-rows/src/singles-row.ts`：`SingleMeta` 增 `origin?: 'user' | 'agent:<id>'`、`participants?: string[]`、`system?: string`（per-session 覆写位——user 路径不写，仅 session.register 落）；`singles/create` 写 `origin:'user'`；新增服务帧 `session.register`（写 origin=agent 条目，幂等；`system` 经 `validateTitleRequestPayload` 同款窄化——非空字符串或缺席）；`listIds` 扫 uuid 桶后**按 meta 分向**（无 meta 的 uuid 桶 = 存量「消息先行」路径，维持现状收编为 user——cr-1120 前存量语义不破）；`singles/list` 缺省过滤 `origin === 'user'`，`all:true` 列全部。
6. `packages/ac-shell-rows/src/auto-title.ts` L131——origin 判定补 `'task'`（只命名 viewer；任务会话标题 = 首条任务文本，`session.register` 时由发起方给 title 或留给任务视图）。
7. `packages/ac-shell-rows/src/archive.ts` `archiveAll` L840——`pairIncludes(uuid, agentId)` 对 uuid 恒 false → uuid 会话（含存量 singles）从不进归档编排，既有缺口；本批不扩（显式不做），但 B4 验收须确认任务会话同样不在归档面。
8. 测试——`packages/ac-shell-subagent/tests/service.test.ts`：环链负例（A→B→A 拒）；spawn-to-target e2e（spawn `__standard__` → uuid 桶落 `__standard__` 壳 `sessions/`、双端各写、终稿回投发起会话、发起方 `meta/sessions` 条目 origin=agent 在场）；**A 壳多桶并发 e2e**（plan B4 测试标准——上版手册漏列）。`packages/ac-host-rows/tests/singles-row.test.ts`：origin=user 缺省过滤 / agent 条目不进 singles 列表 / 无 meta 存量桶照常列出。
9. 验证：`pnpm test` 全量 + `pnpm test:integration`（动了会话链路与持久化）。

### B5 清单读面统一

1. `packages/ac-shell-subagent/src/service.ts`——listOp 泛化「session 实例清单」（D4 分向）：「我发起的」= `meta/sessions` 中 `origin.agent === 本 Agent` 的条目 ∪ children 域存量（读 origin.json）∪ 委派同面（`subagent-done-` 回执链）；「我服务的」= 本 Agent `sessions/` uuid 桶 ∧ `session.json` origin ≠ viewer ∧ 发起方 ≠ 本 Agent；`sub-` id 词形退役（存量 children 条目投影为 origin=agent 的历史任务）。
2. **宿主 RPC 三面**（上版手册漏列——前端主源是宿主 RPC，不是 listOp）：`packages/ac-host-webui/src/face-shell.ts` `subagents/list`（L492 只扫 children 域 + 叠加 `subagents-list` 帧——增 meta/sessions origin=agent 条目聚合，字段对齐 childBrief）、`subagents/history`（L429 `parentOfChild` 只扫 children——任务会话走 `session/history` 同源读面，按 uuid 键直读）、`subagents/stop`（L471 经父壳 admin 帧——任务会话 stop = 服务方壳 `interrupt(uuid)`）。
3. `packages/ac-client-ui-subagent/client/board.ts`——`SubBoardEntry` 增 `kind: 'child' | 'task'` + `sessionId`；面板按 kind 分组（存量子 / 任务会话）；点击任务行 → 只读会话视角复用 `SubagentConversationView`（数据源换 `session/history`）。
4. `packages/ac-client-ui-jobs/client/index.ts` L210 `subagentMeta`——job 卡的任务会话元数据同形透传。
5. ~~inferKind.test.ts 翻新~~——**删除**：inferKind.ts 零前缀逻辑（按 action 键 / 结构猜），`sub_1` 只是样例数据。
6. 验证：读面投影单测 + `pnpm webui:typecheck`；动了 client 面 → `pnpm --filter ac-ui-app build:channel`（根 package.json 无 `build:channel` 脚本，住 apps/ui）+ `pnpm webui:build`（双构建配对——若触及 shared-modules 说明符）。

### B6 user 域回信归位（收尾批——范围修正）

上版手册把 B6 写成「singles-row 扩 user 桩写面 + goal 唤醒信 e2e」——**事实勘误**：user 桩 = `apps/host/user-stub.ts`（cr-1344 已落：私信 / 终稿 run+runMs / 机制信 context+event / 幂等全覆盖，e2e 在 `apps/host/tests/e2e-user.test.ts` L232-279）；goal 唤醒信是壳内 deliver → **agent 域** context 行（conv test L147-171 锁定），不经 user 域。真正残留只有一处：

1. `packages/ac-shell-conversation/src/service.ts` L1721 `postReply`：`replyUuid = to === 'user' ? pairKey(this.agentId, 'user') : uuid`（cr-1046 绕行）——改：目标会话键 = 原键 `uuid`（uuid 会话的终稿回 user 域落**同一 uuid 桶**，不再劈成 `<agent>~user` 桶）。dev 数据根现状 10 桶 = 4 uuid + 6 `<agent>~user`，同一 singles 会话的 user 域账本被劈两桶即此因。cr-1046 的原病灶（done-reply uuid 参与者集外冲突）已由 cr-1213 键形权威制根除——绕行可退。
2. 存量对桶（`agents/user/sessions/<agent>~user/`）——一次性迁移脚本（`scripts/migrate-outbound-user-rows.mjs` 幂等重跑同款形态，或新脚本按 meta 归属把对桶行搬进对应 uuid 桶；无 meta 归属的存量对桶保留只读）。
3. `apps/host/tests/e2e-user.test.ts`——补「uuid 会话终稿回信落同 uuid 桶」正例；`packages/ac-ledger/tests/fold.test.ts` cr-1344 组维持绿。
4. 验证：`pnpm test` 全量 + `pnpm test:integration` + 实数据根抽验（迁移后 `agents/user/sessions/` 无新增 `<agent>~user` 桶；uuid 桶内 peer 行 + run 键行在场）。
5. 重启判据：改了 conversation（壳侧）→ `restart_shell`；改了 user-stub / 迁移面（宿主侧）→ `restart_host`。

**B6 前置观察（待归因）**：dev 数据根 `agents/user/sessions/01a21293…/` 有一行 `requestId=t-cc30…`（timers 行前缀）、`agent_id=__creator__`、`delivered=true`，而 agent 域同会话无对应入站行——按现读到的 timers → 邮局 → 壳自域落账链解释不了它怎么进 user 域。B6 验收前先把现有 10 桶逐行归因，否则「回信归位」没有基线可判对错。

## 三、全局开工纪律（每批自查）

| 纪律 | 内容 |
|---|---|
| CR 登记 | 每批动手前 `node cr/cr.mjs append '<批描述>' #session →cr-1359`；批内细节写 `cr/logs/cr-N.md`（描述 ≤200 字，细节进 logs） |
| 数据根隔离 | 测试/验证进程恒 `AGENTCHAT_DATA_ROOT=<sandbox 独立目录>`；开发态缺省数据根 = `workspace/home` 别污染 |
| 验证阶梯 | 改 `packages/` → `pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 `npx eslint <改动目录>`；动了会话链路 / 契约 / 事件 / 持久化（B1/U/B2/B3/B4/B6）→ `pnpm test` 全量 + `pnpm test:integration`；定向包测试用 `npx vitest run packages/<pkg>`（包内直接跑找不到用例） |
| 重启判据 | B1-B5 改壳侧装载行（ac-shell-subagent / ac-shell-conversation / ac-agent-loop / ac-shell-rows）→ 运行时验证前 `restart_shell`；纯库（ac-conv-keys / ac-envelope-core / ac-agents-core）被两侧 import——触及宿主读面时两侧都重启；B4.5 singles-row / B6 user-stub 改宿主侧 → `restart_host`。测试全绿 ≠ 运行时生效 |
| 冲突处置 | 本档/计划文档与源码冲突：以源码为准 + 回改文档 + CR；发现设计级矛盾（如路径代数推导不成立）→ 停批上报，不擅自改裁决 |
| 显式不做 | 计划本体「显式不做的事」表六条恒有效：不动 filterSpawnTools 投影 / budget=2 / pair/singles 键合并 / 身份铸造泛化（铸子路径保留，target 形态只是不走的分支）/ WebUI RPC 面 / 提前建闸。本档新增三条：不做 per-session 塑形面泛化（per-session 覆写位只开 `system` 一个字段——`name/tools` 对 target 无承载面，fail-loud 即止；model 覆写走既有信封 `env.model` 链）；不扩 archiveAll 到 uuid 会话（既有缺口，另立 CR）；不改账本头行语义（会话元信息住 `session.json` / meta，不入 header） |

## 四、收口判据

全部批次完成后：endpoint-session-model.md §4 状态列全勾 + §3 对照表逐行复核（§2 L28 / §3 L39 / §4 L57 仍写「subagent 键 = pairKey 父子对桶零新键形」与「零迁移声明」——B1 后为假，**改写而非复核**）；session-design.md §12.1 `sub` 行与 §12.2 origin 词表同步；本档进度板全 ☑ → 本档与计划本体一并按收官判据归档（实施完成且验证目标全达）。

## 五、未竟事项（接力入口）

| # | 事项 | 归属 |
|---|---|---|
| 1 | ~~`agents/user/sessions/01a21293…` 的 timer 行入 user 域成因未归因~~ **已归因（cr-1370）**：① timer 自投信封落账带 `delivered:true`（入站行误标出站形态）；② `migrate-outbound-user-rows.mjs` 的 `isUserBucket` 把任何 uuid 桶当 user 桶 → 搬错。物证在 `sandbox/backup-outbound-migrate-20261126-234046/__standard__; 01a21563…/`。与 B6 的 postReply 归位是两件独立事 | ✅ B6 前置 |
| 2 | ~~任务会话跨方可发现性·WebUI 入口未定~~ **已裁决（cr-1369 B5.3）**：不新开独立面板——`subagents/list` 同一清单按 `kind` 分组，`RunTrackingPanel` 的「子Agent 调用」区内分「子 Agent」/「任务会话」两小节（两类并存时显示小标题，单类不额外缩进）；点击任务行复用 `SubagentConversationView`（数据源 `subagents/history` 已按 meta 分派） | ✅ B5.3 |
| 3 | ~~`archiveAll` 不覆盖 uuid 会话~~ **已转 CR-1372（plan）**：`archive.ts` L840 `pairIncludes(uuid, agentId)` 对 uuid 恒 false——uuid 会话（含任务会话）从不进归档编排；扩覆盖面或明确「不覆盖」为终态需裁决 | →cr-1372 |
| 4 | ~~塑形面 system 继承语义~~ **已记档（cr-1371）**：model §8 #3 已写入裁决（两路径统一整体覆盖：target = CALLER 替换 + PERSONA 静音；铸子 = 写子 config.system；均非增量段） | ✅ 收口 |
| 5 | 存量 children 域（dev 数据根 `__creator__` / `__standard__` / `user` 下有 children/）B5 后为只读历史；物理迁移不做 | 显式不做 |
| 9 | **结构矛盾（归档后用户发现）**：子壳 boot 硬依赖 AgentConfig → 现行用「物化注册表身份」满足 → 快照即身份，与「subagent = agent 端点短 session」冲突。用户拍板**方案 A**：身份 → 会话级配置覆写（子壳以父身份 boot，按 `sessions/<uuid>/session.json` 装配；children 域退役）+ 补丁裁决「uuid 形态 `[parent,parent]` = 短任务 session / pair `parent~parent` = 自会话」+ **账本域反转定义**（`sessions/` 恒为被委派方视角；委派方视角落 `delegations/<uuid>/`——身份退役后隔离职责改挂会话键）+ **kind 改基数词** `self/private/multi`（甲案）。另立 rollout 分批；前端 single 词义统一 →cr-1376 | →cr-1375（plan）→cr-1376 |
| 6 | ~~plan 本体三处与本档冲突~~ **已回改（cr-1371）**：§二「预设塑形」读法加 D1 注记（target 不铸身份）；B1 验证目标改「subagent 对 admin op 的使用退役」；B4 行补 D3/D4 终态与递归闸缺省 | ✅ 收口 |
| 8 | ~~`timers-row` 2 例既存 flaky~~ **已转 CR-1373（plan）**：同代码连跑三次 0/1/1，时序余量 `at:+60~80ms` vs `heartbeatMs:40~50ms` 过小；与本计划无关（B1/B3/B4 全量时随机红），修法 = 放宽余量或改假时钟 | →cr-1373 |
| 7 | ~~前端 `routeDialog` 词法闸对子 Agent 裸 id 帧从未生效~~ **已闭环（cr-1369）**：`chatPresence.knownChildren` presence（`subagents/list` 首拉 + `subagents/updated` 帧维护），`routeDialog` 兜底闸命中即丢弃——不依赖词形前缀 | ✅ B5.3 |

交接：接手者先读 §一 四条裁决（不得偏离），再按 §二 顺序推进；每批完成更新进度板；§五 逐项闭环或转 CR 后本档归档。

**收官状态（cr-1371，2026-11-28）**：七批全部 ☑，§五 九项全部闭环（✅ 六项）或转 CR（→cr-1372 / →cr-1373）或标注显式不做（#5）。验证目标全达（`pnpm test` 510 文件 3844 例全绿）。本档满足归档条件，归档动作待用户确认（归档后本档不再作为接力入口；后续工作以 §五 转出的 CR 与设计档案为准）。
