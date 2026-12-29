# 工具面的 run 级槽位与行集实现——机制归机制、工具归工具

> 性质：域深设计——工具可见性 / 协议载体 / 自省工具三类「特殊工具」的统一归位模型：run 级槽位（契约声明位 + 单点解释者）与行集实现（骨架 / 能力行的职责边界）。取代 cr-1921～1924 调研轨迹（tool-visibility-dimensions-survey / introspection-tool-ownership-survey，cr-1925 删——事实层发现全部吸收进本文）。
> 状态：现行 · cr-1925 2026-12-22 成文（合并 cr-1923 可见性维度调研 + cr-1924 自省工具归属调研）；**cr-1932 2026-12-22 项目所有者裁决采纳，cr-1928～1934 同日实施完毕、cr-1937 / cr-1939 审查修正**（§八 裁决落定、§8.1 实施修正）；**cr-1951 2026-12-22 补渐进暴露轴**（§5.1：run 事实进面的工具经 invoke 路由，tools 数组与基线逐字节一致）——cr-1918 判例已翻转为被取代；**cr-1980 2026-12-24 §五补入口并源**（注册 help 与 SDK tools.help 入口逻辑单源 ac-tool-disclosure）；**cr-1982 2026-12-24 §四载体 discover 改恒可见**（session_digest 开放非整理轮自主压缩——两形态同一入口；§5.1 延迟面用例只剩契约指名的 submit）；**cr-1992 2026-12-24 §5.2 schema 内容归位**（行为纪律只住段、schema 只留选型 + 调用语义——SDK 纪律拆 `GUIDELINES_PTC`、`GUIDELINES_RESTART` 立段、预览面补「工具面」视图；cr-1993 `GUIDELINES_SUBAGENT` 正向触发优先）；**cr-2175 2026-12-29 §5.2 续**（`GUIDELINES_DIGEST` 立段——session_digest 的时机 / 压前落盘 / 单 run 只压一次归段，载体 description 只留调用语义 + 指路）
> 读者：裁决工具可见性模型与披露层设计的维护者；给新增工具 / 机制选落位的人。

## 〇、结论速查

**判断：现行三类「特殊工具」（会话结构性工具 submit / 协议载体 session_digest / 自省工具 help）没有一类是真的特殊——每一个「特殊」都是同一件事缺位的症状：副作用没有 run 级声明位，于是各自落成隐式实现。** 补齐声明位后，所有工具回到同一条路：**注册在能力行、可见性经 discover 读面上下文、协议语义经结果键由 loop 单点解释、机制（谁要、何时要、如何回退）住机制行。骨架只管管道，不管可见性，不注册任何工具面。**

| 问 | 答 |
|---|---|
| 槽位是什么 | **契约声明位（run 级）+ 单点解释者（loop / 投影）**——声明在工具上是「发生了什么」，解释在单点是「这对 run 意味着什么」。现役三个：收束轴（`ToolResult.submit` ← `run.deliverable` 解释）、挂起轴（`requiresInteraction` ← durable-interaction）、注入轴（`'注入型'`回执 ← `InjectFace`）。本设计补第四个：**投影轴**（help 在场 ⇔ 其他工具可压缩） |
| 行集实现是什么 | 骨架 = 管道（注册中心 / 会话机 / 账本 / 权限门），**零工具面**；能力 = 经管道的工具 + 它的指引段 + 它的回退策略。机制行 = 编排 + 载体工具 + 指引段 + 回退策略（ac-submit 已是此形） |
| 可见性由谁决定 | **两个决策者取交**：菜单（`rows` 选择器）答「这个 Agent 有没有这个能力」；`discover` 答「这个会话 / 本轮要不要露出它」。`llmToolFace = selector ∩ discovered → narrowToolsByMode`。骨架不参与 |
| discover 为什么现在不够用 | 信息面缺三样（键形 / 会话身份 / run meta——真 run 装配处与 `llmToolFace` 同作用域，只是没线程化进 `ToolFaceContext`）；且「声明了 discover」被 `narrowToolsByMode` 当成「模式入口」代理——条件门控工具不敢挂 discover，help.ts 因此改硬编码剔除名单。**两处都要解**，否则 session 门控 = N 个脚枪 |
| 协议载体怎么归位 | 副作用上提到 run 级：`run.deliverable = {kind, via, stop}` 由发起方派生，载体工具只返 `ToolResult.submit`、不知道谁在要；loop 按 `deliverable.stop` 单点解释；账本 run-end 行落五态。submit 与 session_digest 返同一形状 |
| 自省工具（help / list_tools）怎么归位 | help 是**投影轴的槽**（它决定别的工具能否被压缩）：回能力行，discover `tc-base` only，压缩决策读「该面有全文取回通道」而非工具名。list_tools 是面的回显：**退役吸收进 help 目录态**；若保留则读 `call.face`（契约位已在） |
| 要改的立法 | menu-assembly §2.1 恢复全文「骨架行不得注册工具面」（无例外；门禁 = 骨架行 owner 注册工具即报错）；新增「会话 / run 条件可见性经 discover 谓词表达，面上下文携带键形 / 会话身份 / run meta；discover 为纯可见性谓词，模式入口以显式标记声明」；新增「真 run / 估算 / SDK 投影 / 自省工具读面同一经 discoverTools」 |
| 隐式特殊实现清单（要消的） | ① 骨架行注册工具面（ac-tools 自注册 help、ac-submit 行、archive 行注册 session_digest、host-face-client 注册 timer / update_agent_profile）② 快照 `submit:true` 并入 rows（`effectiveConfigOf` L801-804）③ `session_digest` 执行守卫当可见性用 ④ `PROJECTION_EXCLUDE` 硬编码名单 ⑤ 指引段门控读工具名（`GUIDELINES_SUBMIT` / `TERMINOLOGY` 等 8 处）⑥ 工具名当机制标记的 archive 三件手搓（`digestCommits` / `digestFromRun` / `staleDigestOf`）⑦ help.ts L13-15 不敢挂 discover ⑧ `COLLAB_TOOLS` 把 list_tools 当协作能力 |

## 一、问题：三个样本，一个病根

| 样本 | 落位时的理由 | 实际发生了什么 |
|---|---|---|
| submit（cr-1918） | 「可见性由会话快照决定、不经菜单授予 = 会话结构性工具」→ 骨架行 + 快照 flag 并入 rows | 立法修订只看了一个样本；骨架恒装只保证**注册**不保证**进面**——受限面（reception / 子 Agent）靠手补（cr-1914），子 Agent 现行缺 |
| session_digest（archive 行） | 整理轮是既有会话上的一轮，没有快照位 → 骨架行 + 执行守卫 | 面不恒在（受限面丢）；普通会话背着 schema + 指引；完成检测三套手搓，12-19 现场 44 个 completed 整理轮 36 个未提交 |
| help（ac-tools 行） | 「恒在菜单 ⇒ 恒在面内」 | 受限面丢；压缩无条件（`normalizeToolSpecs` 不看 help 是否在面）；不挂 discover 只能靠硬编码名单隐藏；ac-tools 兼任注册中心与工具提供方 |

三个理由各不相同，病根相同：**`ToolDefinition` 只认「模型调它会发生什么」，不认「它的结果 / 在场对 run 和面意味着什么」**；可见性该走的 discover 又缺信息面。于是每个新样本各开一次例外。

cr-1922 曾把这类工具立为「会话结构性工具」正式类别，cr-1923 撤回——类别是把信息缺口固化成分类。本文承 cr-1923 的换轴，并把自省工具（cr-1924）并入同一模型。

## 二、模型：四个归位点

任何工具的「特殊」都能拆成四个问题，各有唯一归位点：

| 问 | 归位 | 现役机制 |
|---|---|---|
| 这个 Agent 有没有这个能力？ | **菜单**（`rows` 选择器） | `faceOfConfig`（行 id 展开 / 工具名透传；未声明 = 全部注册面） |
| 这个会话 / 本轮要不要露出它？ | **discover 谓词读面上下文** | `discoverTools(ToolFaceContext)` → `narrowToolsByMode` |
| 它的结果对 run 意味着什么？ | **结果键 + run 级契约 + loop 单点** | `ToolResult.submit` ← `run.deliverable`（收束轴）；`requiresInteraction`（挂起轴）；`InjectFace`（注入轴） |
| 谁要它、何时要、如何回退？ | **机制行** | 编排 + 载体工具 + 指引段 + 回退策略（ac-submit 形） |

**判据**：一个工具的任何方面，若不能归到这四问之一，它就不该存在为「特殊」——要么是领域输出（留在 execute），要么是一致性约束（进测试）。骨架行只在「管道」意义下存在：它提供前两问的机制本身，不提供任何工具面。

### 2.1 槽位的形状（三个现役 + 一个补齐）

```
工具声明（静态，ToolDefinition）            run 级单点解释者
────────────────────────────────            ──────────────────────────────
requiresInteraction: true            ───→   formDeniedBy / 超时豁免 / durable 挂起
ToolResult.submit 键（结果）          ───→   submissionOf → 停步  ← run.deliverable {kind, via, stop}
'注入型' 回执（load_skill）           ───→   injectDurable → 步边界注入
discover: ctx => …（可见性谓词）      ───→   discoverTools → 面投影     ← ToolFaceContext {toolMode, agentId, conversationId, +sessionOrigin, +meta}
```

共同性质：**声明在工具上、语义在单点、工具本体零感知**。每轴一个槽，不合并——挂起协议与收束协议合并 = 把「run 中途让出、恢复点在哪」与「run 结束、产物是什么」搅在一起。

### 2.2 行集的形状

| 行 | 职责 | 例 |
|---|---|---|
| 骨架行 | 管道：注册中心（ac-tools）、会话机（conversation）、账本（ledger）、权限门、loop、两步投影（ac-agents）。**零工具面** | shell.yml 除 submit 外全部 |
| 能力行 | 工具 + 它的指引段 + 它的降级语义 | fs-tools / restart / messaging-tools / **help（独立薄行包）** / **submit** / **session_digest** |
| 机制行 | 编排 + 载体工具（能力行）+ 指引段 + 回退策略 | ac-submit（已是）/ archive（编排行 + 载体能力行）/ inbound（判定 + reception 快照） |

摘掉任一能力行的降级：help → 压缩关（§九-3 前置条件，fail-safe 到全文）；submit → 任务会话退回隐式终稿 + 回执标「无提交面」（不是「未提交」）；session_digest → archive precheck 跳过整理轮直接 archiveAndRebuild（不白发一轮 token）。都是良定义降级。

## 三、可见性轴：discover 信息面与入口解耦

### 3.1 现行六个维度是三个决策者

| cr-1921 原维度 | 实际决策者 | 并入 |
|---|---|---|
| A Agent 装备（rows） | 菜单 | 保留 |
| B 工具调用模式（discover + narrowToolsByMode） | discover | 保留 |
| C 会话形态（requiresInteraction + formDeniedBy） | 执行模式（挂起轴） | 保留 |
| D 会话快照（快照 tools 覆写 rows；submit flag 并入） | 菜单的会话改写（`effectiveConfigOf`：`rows: snap.tools`）| 并入 A；**submit flag hack 删除** |
| E run 成因（session_digest 执行守卫） | 本轮事实 | 并入 B（discover 读 `run.deliverable.via`）；守卫留作授权闸 |
| F 注册面恒在（help） | — | 并入 B（discover `tc-base` only）+ 投影轴槽 |

### 3.2 修法

| # | 修法 | 依据 |
|---|---|---|
| ① | `ToolFaceContext` 扩 `sessionOrigin?` + `meta?`（纯数据，从真 run 装配处 L1384-1430 线程化；与 L1408 `llmToolFace` 同作用域）。估算 / 预览面无 run → meta 缺席 → run 门控工具不进估算面（现 session_digest 进每个估算面——语义修正） | contract.ts L109-116 |
| ② | **入口解耦**：`ToolDefinition` 加显式入口标记（如 `modeEntry?: string`——声明它是哪个模式的入口）；`narrowToolsByMode` / `isModeToolFace` / `widenToolsForGating` / `resolveEffectiveTools` / `prompt.ts` 五处「discover 在场 = 入口」同源改读它；discover 回归纯可见性谓词。contract.ts L76-78 那段「写全条件 / 漏写则被当入口保留」的警告随之删——它是契约在为单点缺席打补丁 | help.ts L13-15 第二次绕行的根 |
| ③ | SDK 投影同口径：`resolveEffectiveTools` = 注册面 → `toolFaceOf` → **过 discoverTools** → 剔除名单退役（名单存在的理由正是投影跳过了 discover） | ac-run-code tool.ts L167-187 |
| ④ | 自省工具读面唯一口径：`call.face`（契约位已在，contract.ts L210-215）。`helpFace` 提升共享纯函数；list_tools 读它 | cr-1924 §3.1 七处复制点 |

### 3.3 立法（menu-assembly §2.1）

恢复全文「骨架行不得注册工具面」（无例外；门禁 = 骨架行 owner 注册工具即报错——`ac-plugin-core/tests` 恢复 boot 全树对照注册面的一致性测试，顺带补保留字表五名：help / submit / session_digest / restart_shell / restart_host）。新增两句：

- 会话 / run 条件可见性经 discover 谓词表达；面上下文携带键形、会话身份、run meta；discover 为纯可见性谓词，模式入口以显式标记声明。
- 真 run / 估算 / SDK 投影 / 自省工具读面同一经 discoverTools。

## 四、收束轴：投递要求槽

**证据——两套手搓**（同一协议形状：机制注入请求 → 模型经特定工具交结构化产物 → 机制消费 → 超时回退）：

| 协议件 | 任务会话 submit | 归档整理 session_digest |
|---|---|---|
| 契约声明 | 快照 `submit:true`（subagent）/ `meta.submit`（inbound）——两种拼法 | 自有 meta 键 `archive-review-request` |
| 载体守卫 | 面内有即授权 | execute 内读 `call.meta` 拒 |
| 完成检测 | `ToolResult.submit` → loop 停 → `LoopRunResult.submission` → run-end 行 | `digestCommits` 内存 Map ∪ `digestFromRun` 扫 run 事实找工具名 + `staleDigestOf` 跨壳代回捞 |
| 收束 | loop 确定性停 | 靠模型自觉停 |
| 回退 | 未提交 = 草稿标注 | `settleReview` 三次补丁（cr-1632 / 1884 / 1887）；12-19 现场 44 个 completed 整理轮 36 个未提交 |

病根：**completed 一词答两问**（交了 / 放弃了）。协议已存在（`submissionOf`：loop 只认键不认工具名），archive 没用上。

**设计——一槽，不是每动词一契约**。「提交」拆开是三个正交决定：交付形状（少数几种）/ 收束语义（停 / 继续）/ 载体（每个机制各一个——唯一会增长的维度）。契约的身份是**机制对 run 的要求**，载体只是参数。

```
run.deliverable = {                    // driveRun 派生：谁发起这轮、谁声明要什么
  kind: 'summary' | 'result' | …,      // 开放词，仅作标签：消费方校验 + 审计，loop 不解释
  via?: 'session_digest',              // 载体；缺省 = 任意带 submit 键的调用
  stop: true,                          // 收束语义，loop 单点解释
}
```

| 件 | 归属 | 说明 |
|---|---|---|
| deliverable 派生点 | driveRun（conversation） | 与 sessionOrigin / run meta 同处：`sessionOrigin ∈ {task, subagent}` → `{kind:'result', via:'submit', stop:true}`；archive deliver 带 `{kind:'summary', via:'session_digest', stop:true}`；会话级快照契约（reception worker 首信固化）恒 `stop:true`——持久契约不支持登记型（cr-1939，见 §8.1 ⑥） |
| 载体 | 工具，能力行 | 只返 `ToolResult.submit = { result, status }`——不知道谁在要；submit 与 session_digest 返同一形状；execute 守卫保留（可见性是提示，守卫是授权闸） |
| stop 解释 | loop 单点 | 本步有 submit 键 → 按 `deliverable.stop` 决定续步 → `LoopRunResult.submission` 带 `via: call.name`；via 指名则本步优先认命中 via 的提交（同步多载体并发不按调用序碰运气），stop:false 登记型末次为准、指名载体不被非指名顶掉（cr-1939，见 §8.1 ①） |
| 消费 | 机制读 run-end `submission` | archive 三件手搓退役，改读 `runSubmissionOf`；按 `kind` + `via` 校验，不匹配当未提交走自己的回退 |
| 五态 | 账本 run-end 行 | 无契约 / 载体缺席 / 未提交 / 受阻 / 已提交——机制无关，跨重启在账本；「载体缺席」态解掉 dispatch_task 假阳性（cr-1918 否决能力行的理由）。判读单点 `runDeliveryStateOf`——账本读面 / 壳侧任务回执同读；机制要载荷另读 `runSubmissionOf` 按 kind + via 校验（「交没交」与「是不是给我的」两问分开，cr-1939） |
| 载体 discover | 工具 | **恒可见进基线面**（cr-1982：discover 只留 toolMode 判据、不读 via——run 事实不进 tools 数组，整理轮里它在基线 → `splitDeferredFace` 不拆、零额外前缀失效）；execute 守卫读 via 分流两形态：命中 = 整理轮只返 `submit`；未命中 = 自主压缩（`archive.compactNow` 走同一边界写入路径，返普通回执不收束）——可见性与授权不再同源，授权闸仍是 run meta |
| 指引段 | 机制包 | 门控从「submit 在请求面」（工具名当机制标记）改为「`run.deliverable` 在场 ∧ via 命中」；archive 的 `reviewPrompt` 同形 |

更多动词不加契约：新机制 deliver 带 `{kind:'decision', via:'vote'}`，新载体返 `submit:{result:{option}, status}`——loop / 账本零改动。**不进槽的**：挂起等回音（ask_questions——挂起轴）、纯副作用登记（timer / goal / subagent spawn——run 结束时机制不需要任何东西，归插槽-插头）。判据：**机制在 run 结束时是否需要拿到结构化产物？**

## 五、投影轴：压缩的前置条件

**证据**：`normalizeToolSpecs(list, request.tools)` 在 loop 里**无条件**压缩（`disclosure` 缺省 `{}`，`LoopRunRequest` 无此字段；注释里的「回滚开关」是函数参数，真 run 路径无人传）。判定会话缺省面 12 项**无 help** → 模型只见摘要、无全文通道。help 对其他工具定义的影响是真的，而这个依赖没有任何地方声明。

**设计**：压缩是面投影的决策，带声明前置条件——**压缩 ⇔ 该面有取回通道**。

| 面模式 | 压缩？ | 全文通道 |
|---|---|---|
| tc-programmatic | 压 | SDK 内置 `tools.help`（SDK 契约的一部分，不依赖注册工具） |
| tc-base ∧ help ∈ 面 | 压 | 注册的 help |
| tc-base ∧ help ∉ 面 | **全文** | 无——fail-safe 到正确 |

决策点唯一（`normalizeToolSpecs` 的调用方）；依赖显式；help 回归普通能力行，discover `ctx => ctx.toolMode === 'tc-base'`（依赖 §3.2 ② 入口解耦）。「要不要给判定会话加 help」变成运营者的 token 取舍，不再是正确性前提。

**入口并源（cr-1980 2026-12-24）**：两个全文通道（注册 help / SDK 内置 `tools.help`）此前各带一份入口逻辑（目录 / 查找 / 上限 / 最近名 / 文本拼接），只共享词法。现行入口逻辑单源于 `ac-tool-disclosure`（`buildHelpIndex` / `helpDirectory` / `helpLookup` / `formatHelp`），两入口只差面解析（注册面 = `call.face` ∪ `deferred`；SDK 面 = projectionFace 快照）与全文渲染器（tc-base「`## name` + 参数表」；SDK「JSDoc 块 + 签名行」——两面全文词法本就不同，并源的是入口不是全文）。不变量两条：双 help 同集（既有）+ 同面同参 docs 段字节一致（`ac-help/tests`）。SDK 成员签名随之扩为 `help(name?: string | string[])`（数组 = 多名、同上限 8）；注册 help 输出对象形状不动。

### 5.1 渐进暴露轴：run 事实进面的工具经 invoke 路由（cr-1951 2026-12-22）

**证据**：cr-1942 稳住了整理轮的 system（冻结前缀），但 tc-base 面还有另一半——`request.tools` 在 system 之后、history 之前序列化，也是 KV cache 前缀的一部分。载体 `session_digest` 按 run meta（`deliverable.via`）进 discover 面（§四「载体 discover」行）→ 整理轮的 tools 数组比基线多一项 → 其后整段 history 缓存失效（cr-1982 起 session_digest 改恒可见进基线、不再经延迟面——延迟面现存用例只剩非任务会话上契约指名的 submit）；整理轮恰在上下文最满时发生，是最贵的一次 miss。[tool-schema-progressive-disclosure-plan](tool-schema-progressive-disclosure-plan.md) §2.5 早有判据：面变更的前缀失效 `(M−1)×P̄×hitRatio` 随上下文线性增长，「搜索即改 request.tools」没有盈利区间——机制轮的载体进面是同一病理的被动形态。§8.1 记档的「冻结前缀结构性缺口（指纹无 run 事实维度）」在 tc-base 侧由此根修：**run 事实根本不进 tools 数组**。

**设计——面拆两层；声明在工具上（discover 读 meta），语义在投影单点**：

| 层 | 内容 | 产出 | 消费 |
|---|---|---|---|
| `request.tools`（投影面） | 与无 run 事实的基线逐字节一致：会话条件可见的工具（含 invoke / help 自身） | `llmToolFace` = 原两步投影 → `splitDeferredFace(face, baselineDiscovered)`（ac-agents） | provider `tools[]`；loop 越面闸；`disclosureFor` |
| `request.deferred`（延迟面） | 面中**只因 run meta 才被发现**的工具（`face − baselineDiscovered`）：非任务会话上契约指名的 `submit`（cr-1982 前还有整理轮 `session_digest`——现已进基线） | 同一次求值（基线 = 同上下文去掉 meta 再跑发现步；会话身份照算——任务会话的 submit 是会话条件可见，不拆） | loop 透传 `ToolCall.deferred` → invoke 可达集 / help 可见面 / `carrierReachable` |

拆分前提 = `invoke ∈ 投影面`（fail-safe：行未装 / 受限面没收窄到 → 不拆、载体照旧进 tools——前缀失效一次，不丢功能）。模式无关：tc-programmatic 的请求面是入口集（无 invoke）→ 不拆，载体仍经 SDK 桥 `tools.<via>` 可达（cr-1936 / 1942 口径不变）；tc-none 空面。声明式延迟面（cr-2182，下段）在程序化面另走 SDK 索引剔除——`tools.<name>` 直调可达。

**invoke（能力行 `ac-invoke`，discover tc-base only）**——延迟面的执行通道，与 help（全文通道）同为 tc-base 面的元工具：

| 件 | 归属 | 说明 |
|---|---|---|
| 可达集 | `call.deferred` | 唯一权威，不自算发现步；常驻面工具不经它（拒绝并指路直接调）；未知名给最近名 |
| 调用 | `invoke({ name, args })` → `ctx.tools.execute` | 身份 / 因果链（origin / sessionOrigin / source）/ 契约 meta / 面上下文原样继承——载体守卫与权限门与宿主同判；内层按宿主桥接子调用落账（`runCodeSubcall` 标记 + `<宿主id>#1`——账本子调用档案 / UI 挂宿主卡，run_code 子调用同形） |
| submit 冒泡 | invoke | 先盖子调用名 `via`（§四规则），loop 见 via 已在不覆盖——消费方按 `deliverable.via` 校验对得上 |
| 报错即文档 | ac-tools 执行入口 | 内层 `validateToolArgs` 失败内联载体用法全文（零额外轮次） |
| 可见性 | 机制行 | 请求行正文写明载体名与调用方式（cr-1942）按模型实际看见的面分三形态指路：invoke 在列表 / 载体直接在列表（降级）/ 程序化 SDK 桥；help 目录态与全文面含延迟面（`helpFace` = face ∪ deferred） |
| loop 可达集 | 越面闸 | 可达 = 请求面 ∪ 延迟面：模型照指令按名直调载体（宽松 provider）照常执行、不按越面拦截——授权与投影面工具同源（discover ∧ 菜单），只差有没有进 tools 数组；真越面纠错文案点名延迟面 |
| 载体可达 | `carrierReachable` | 延迟面含 via → 可达（否则整理轮无提交会被误判 carrier-absent） |

**为什么不按 via 分桶冻结前缀**（§8.1 记档的根修方向）：分桶只救 system、救不了 tools；且每多一个 via 多一个桶、每桶各付一次冷前缀。invoke 把「run 事实进面」改成「run 事实进可达集」，面字节与 via 数量无关——机制加载体零前缀代价。

**摘除降级**：摘 invoke 行 → 延迟面不拆、载体照旧进 tools（cr-1951 前行为）；摘 help → 压缩关（§五）；摘 session-digest → archive precheck 跳过整理轮（§2.2）、自主压缩不可用（载体回执如实拒绝 archive 行未装）。各自良定义。

**声明式延迟面（cr-2182 2026-12-29）**：原轴只覆盖「run 事实进面」的工具；另一类是 **schema 体量大、调用呈多轮簇**的工具（`browser`：33 个顶层参数 ≈6.7K 字符，占 `__creator__` tc-base 工具面 22%；`computer` + `ui_*` 再占 13%）——没有 run meta 触发源，但「首次 help 的成本被后续多轮调用摊平」的判据同样成立。给 `ToolDefinition` 加 `deferred: true`（契约 ac-tools）：发现了也恒拆出请求面——与 discover 正交（discover 判可否被发现，deferred 判发现了要不要常驻列表）。落点：

| 件 | 归属 | 说明 |
|---|---|---|
| 基线 | `conversation.llmToolFace` | 基线 = 同上下文去掉 meta 的发现步 − 声明式延迟（`declaredDeferredNames`）；无 run meta 的估算 / 快照 / 指纹同样拆——`agents/tool-defs` 与真 run 的 tools 逐字节一致（Token 仪表固定开销随之下降）；invoke ∈ 面才拆的 fail-safe 不变 |
| 程序化面 | `buildSdkProjection` | 剔除 deferred 条目，索引块尾加面包屑列名（「延迟面：browser, computer, …——先 tools.help(name) 取参数，再 tools.<name>(args) 调用」）；校验面（`validateInvoke` 的 defs）与 help 全文面不变——`tools.<name>` 直调照常可达，不经 invoke（SDK 桥本就是按名调用，注册 invoke 进索引只会双轨——cr-1951 裁决不变） |
| 门控 | `widenToolsForGating` | 常规面并入 `request.deferred`（调用点传第五参）——延迟面不丢「能力在场」语义（cr-2182 上线时 browser / computer 指引段仍按在场照出；cr-2183 起两段退役、纪律随 help 走，见下「延迟面工具的纪律归 help」） |
| invoke | ac-invoke | 描述改两类（延迟面工具 / 机制载体）；可达集仍 = `call.deferred`；help 目录态与全文面含延迟面（原口径） |

标注面：`browser`、`computer`、`ui_read` / `ui_invoke` / `ui_set_value` / `ui_expand`（非 win32 的 `ui_read` 占位不标——它就是给幻觉调用的可读指引）。panel 三件暂不标：`show_form` 是 ask_questions 之外唯一的结构化输入面，调用呈单发而非多轮簇，摊不平 help 成本；要标只是加一行。KV：延迟面集合随行集静态稳定 → tools / SDK 字节稳定；本 CR 上线付一次 ③ 重算。

**延迟面工具的纪律归 help（cr-2183 2026-12-29，项目所有者裁决）**：cr-2182 上线时 `GUIDELINES_BROWSER` / `GUIDELINES_COMPUTER` 两段仍按能力在场常驻——为**不在常驻列表里**的工具常驻成段是错配：模型在工具列表里看不见 browser，却每轮付它的登录流程与工作环。改法：两段退役，正文下沉各自工具的契约 `help()`（§5.2 归位表的显式例外——延迟面工具的「作为 Agent 该怎么行事」也归 help，因为段是给常驻能力的）：`browser.help` = 登录流转 + 页面内容防注入；`computer.help` = 工作环 + 屏幕防注入 + 不可逆操作确认（win32 另带 ui_* 与 screenshot 的选型，`ui_read.help` 同一份）；非 win32 的 `ui_read` 占位不带 help。领取时机 = 首次 help（程序化面包屑指路 / tc-base help 目录）或报错即文档——这正是延迟面「首次 help 摊平」的既有路径，不多付一轮。fail-safe 补全（ac-tool-disclosure `fullDescription`）：tc-base 面 **help ∉ 面**时 full 档 = description + help 增量——此前 full 档只回描述原文，住 help 的纪律会在无取回通道的面静默丢失。残留：tc-base 模型若不取 help、凭记忆一次猜对 invoke 参数，首轮用不到纪律（报错即文档只在形状错时触发）；[安全边界] 段常驻仍覆盖来源清单，这是冗余度的取舍，不是正确性问题。连带：ac-browser 行不再 inject agentLoop（段是其唯一消费）；面板段名表去两条标签。

**实测边界（cr-2038 2026-12-26 排查记档）**：本轴保证的是**字节一致**（system 冻结段 + tools 基线面），不是命中率。实拍整理轮 `run-archive-run-1798257497409` cacheHit=0——它是壳重启后的首个 run（inbox 恢复补投），与前一 run 末步 hit 262656 相比 system / tools 并未因整理轮身份而变；0% 来自机制之外的两处：① 壳重启载入新码 → 任一段正文 / PTC_SDK 指纹漂移 → ③ 重算，system 字节合法地变了，谁先跑谁付（整理轮常因 inbox 恢复而恰是重启后首轮）；② 供应商侧副本亲和——同一 run 内 step 2 可 0%（紧接 step 1、同进程同字节），部分命中值恰等于某个更早请求的 prompt 长度（落到只服务过早期前缀的副本），新壳 = 新连接 → 可能落冷副本。判读口径：整理轮 0% 先查该轮是否重启后首轮 / 快照 createdAt 是否等于该轮起点（③），两者皆否再看供应商；不要据此怀疑拆分逻辑——拆分正确性由 `service.test.ts` cr-1951 用例（带 meta 轮与无 meta 轮 `request.tools` 逐字节相等）锁定。 **cr-2041 补记——③ 在机制内还有第二个来源**：singles 物化（driveRun `syncPrefixSnapshot`）此前跑在 host-face 对账（`registerSectionPrepare`，run() 入口）之前，壳重启后首 run 冻结的是契约缓存旧面，对账在 run() 内换面，下一 run（常是 inbox 补投的压缩轮）③ 自愈——同一代代码也会发生（2026-12-26 实拍：压缩轮 runId 时间戳 16:05:17.29 与快照 createdAt 16:05:17.875 同刻；deepseek 测试会话同构，命中恰断在 PTC_SDK 之前 5504 tokens）。已改序：driveRun / 预览先 `prepareSections()` 再物化，冻结的面恒为对账后的面；① / ③ 落一行壳日志（`driftedKeysOf` 逐键短哈希）。判读口径再添一步：先查「前缀快照 ③ 重算」行的 trigger / drifted 键，再决定归因。

**help 的物理落位**：独立薄行包（依赖 ac-tool-disclosure + ac-tools，`ac.rows` 能力行 requires tools）。不并入纯库——零依赖是 R3 与 worker 镜像零膨胀的前提（cr-1819「独立成包」裁决的理由）；不留骨架——§三立法。红利：ac-tools 回归纯注册中心，`index.ts` L25-34 的自注册 / `ctx.get` 自取 / fiber 名桥三件机制随之删。

**双实现是合法的模式投影，不是双源**：注册 help（`call.face` / markdown 全文）与 worker 内置 `tools.help`（宽面 / JSDoc + TS 签名）共享词法（ac-tool-disclosure），渲染形态随消费者、面的来源随模式——与「SDK 索引是面的模式投影」同性质。该锁的不是实现合一，是不变量：**两种 help 描述的集合 = 该模式下模型可调集**（现无交叉测试——cr-1819-help.test 测 helpFace、projection.test 测 buildToolDocs，各测各的）。

### 5.2 schema 内容归位：纪律住段、schema 留语义（cr-1992 2026-12-24）

**证据**：90 工具注册面 description + 参数描述 69K 字符、help 全文面 95K，同一纪律写两三处——`edit 锚点 / 大文件改写`（SDK 纪律 ↔ `GUIDELINES_FS` ↔ `edit` 描述）、`pwsh 退出码 / 超时 handoff`（SDK 纪律 ↔ `GUIDELINES_SHELL` / `JOBS` ↔ `pwsh.timeout` 描述）、`并行子任务`（SDK 纪律 ↔ `GUIDELINES_SUBAGENT`，为去重加「程序化互斥形态不出段」特判）、`restart_*` 判据（两工具描述各 450-630 字符 ↔ plugin-dev 人格三写）、`todo / goal / define_executor` 的行为句描述与段各一份。病根两条：三面分离（cr-1284）只管「注册面 → 模型面怎么压」，没管「什么内容允许进注册面」；预览面结构又决定可见性——schema 走 `request.tools` → provider `tools[]` 不进 system，`SystemPromptPanel` 只渲染 `agents/system-prompt` 回执，`agents/tool-defs` 只被 TokenGauge 用来算 token 数：纪律塞进 schema 即预览盲区，SDK 纪律又与十余 KB 代码块同段不可分、不能单独算占比。

**设计——按内容类型归位**：

| 内容类型 | 归位 | 模型面 / 检阅面 |
|---|---|---|
| 选型（是什么、何时选它而非别的工具） | schema `description` | 摘要（`summary` ?? 首句派生） |
| 调用语义（参数怎么填、动作↔参数映射、返回 / 错误形状） | schema 参数描述 + `def.help()` | 首分句 + help 全文 |
| 行为纪律（并行串行、何时停 / 问、生命周期流程、协作顺序、事故教训） | owner 行 PromptSection（`GUIDELINES_*`），按能力在场门控（`widenToolsForGating`——程序化形态同样注入）。**例外**：延迟面工具（`deferred: true`）的专属纪律归 `def.help()`——段是给常驻能力的，为不常驻的工具成段是错配（cr-2183，§5.1） | 段清单可审、标 owner、算占比；延迟面的随 help 全文 |
| SDK API 签名语义（help / console / lib 的签名与返回） | SDK 块 JSDoc | 原样 |

判据：一句话是「调这个工具时该怎么填」还是「作为 Agent 该怎么行事」——前者进 schema，后者进段。描述里出现「不要 / 优先 / 必须 / 流程」且主语不是参数，就是纪律。

**实施（cr-1992 / cr-1993）**：① ac-run-code：`DEFAULT_GUIDANCE` 拆——跨工具半删除（既有 `GUIDELINES_FS / SHELL / JOBS / SUBAGENT` 承担），run_code 自有半独立成 `GUIDELINES_PTC`（395，与 `PTC_SDK` 参考块分离）；`buildSdkProjection` 去 guidance 选项（代码块只含 API 声明）；`GUIDELINES_SUBAGENT` 两形态同一正文（调用形态词按模式拼，`{工具名}` 占位），程序化去重特判与 ac-run-code-core 的 SDK 版复写退役，正文改正向触发优先（cr-1993：先说何时该派与收益〔上下文隔离 / 并行 / 独立视角〕）；`GUIDELINES_RESTART`（312）承接 restart 双件判据。② 工具 schema 瘦身：spawn_subagent / subagents / run_code / pwsh·bash / browser / restart×2 / todo / goal 的纪律句迁段。③ 前端 `SystemPromptPanel` 第三视图「工具面」（`agents/tool-defs` 模型面按工具折叠 + 参数表——schema 面本来就不进 system，它需要自己的检阅面）。④ 立法：本节 + plugin-dev 技能反模式。**续（cr-2175 2026-12-29）**：`GUIDELINES_DIGEST`（393，ac-shell-rows session-digest 行，按载体在场门控）承接 session_digest 的时机 / 压前落盘 / 单 run 只压一次——cr-1982 开放自主压缩时这几句仍写在载体 description（「时机由你判断——阶段收口后、开大任务前」「压前先把要留的内容写进 todo / 文件 / 记忆」），按本节判据归段；description 只留两形态 / 压缩后回放形态 / 闸与前置 + 指路（cr-2177：最小上下文闸退役、空账本前置；段补「收束前确认驱动：goal / timer / 完成通知」与「上下文还小不必压」软引导）。段新增一条机制事实：自主压缩只对下一轮回放起效、在飞 run 上下文不变，所以「阶段收口 → 压缩 → 收束本轮」才真吃到压缩，同一 run 内重复压缩不减压且只有最后一份总结进下一轮（机制分析见 cr/logs/cr-2175.md）。

**token 账**：模型面基本持平——纪律从「help 全文 / SDK 块后正文」挪到段，段按能力在场门控；描述瘦身减的是 help 全文与维护双源，不是常驻面。

## 六、自省工具与面的回显

**自省类工具的定义性特征不在行为、在输入**：寻常工具的 execute 吃领域数据，自省类工具吃「工具面」这个派生物。面只有一处权威（`llmToolFace` → `request.tools` → `ToolCall.face`），自省工具从权威通道读面就是普通消费者，自己重算就是第 N 个复制点。**归属跟着知识单源走**，不跟着「行为像不像工具」走。

| 面 / 自省者 | 口径 | 角色 |
|---|---|---|
| `llmToolFace`（conversation L2771） | `faceOfConfig ?? discovered` ∩ discovered → `narrowToolsByMode` | **权威**——产 `request.tools`，loop 装配进 `ToolCall.face` |
| `staticToolDefs`（host-webui L126） | ① 的静态 catalog 版 | 生产者（估算面；run 前读不到 face，重算是本职） |
| `resolveEffectiveTools`（run-code L177） | 注册面 − 入口 − formDeniedBy → `toolFaceOf` 快照 | 生产者（SDK 投影源；§3.2 ③ 改过 discoverTools） |
| `widenToolsForGating`（agents L411） | 注册面 / 模式合成时 − 入口 − formDeniedBy | 生产者（指引段门控宽面） |
| `helpFace`（tools L45） | **`call.face` ∩ 注册面**；缺席 = 注册面 − 入口 | 消费者——读权威 ✓ |
| `list_tools`（messaging-tools L721） | 注册面 − 入口 − formDeniedBy → `resolveToolNames(self.rows)` | 消费者——重算 ✗ |
| `system_status(section:'assembly')`（system-status 行，cr-2031 自 session-query 拆出） | 注册面全量 | 管理面（有意；标注「注册面，非本 run 面」防模型误读） |

list_tools 重算漏两件事：**会话快照覆写**（读 Agent patch 的 `self.rows` 而非 `effectiveConfigOf` 合成的 rows——父无 rows 时返回全注册面，tc-base 子 Agent 会话里多报骨架行工具；静态推论）与**摘要口径**（`split('\n')[0].slice(0,80)` ≠ `resolveSummary`）。另：零行为测试；`note` 文案引用 cr-953 退役键名；源码注释（L708-709）自承「自省工具属会话基础设施，不挂 collab」却注册进 collab 行、列入 `COLLAB_TOOLS` 门控。

**list_tools 去留**：退役吸收进 help 目录态（help 无参 = name + `resolveSummary`，已是更好的 list_tools；设计档开放裁决 3 落定）。代价：`BUILTIN_TOOL_NAMES` / `PROJECTION_EXCLUDE` / `COLLAB_TOOLS` 各删一项、`validateInvoke` 名单闸少一名。若裁决保留 → 三件修法：读 `call.face`、摘要改 `resolveSummary`、迁出 messaging-tools 行。

真机旁证：editor 会话 2026-12-19 推理「No list_tools in SDK listing (perhaps SDK omits?)」——注册面 / 面两口径并排暴露时，模型把差异读成 SDK 漏了。

## 七、消隐式：改动清单

| # | 隐式实现 | 现状位置 | 改成 | 批 |
|---|---|---|---|---|
| 1 | `ToolFaceContext` 缺 sessionOrigin / meta | contract.ts L109-116；真 run 装配处 L1384-1430 | 扩字段 + 线程化 | ① |
| 2 | discover 在场性 = 模式入口 | contract.ts L76-78；agents L367-369 / L385-395 / L425；run-code tool.ts L177 / prompt.ts L60 | 显式入口标记，五处同源改读 | ② |
| 3 | `run.deliverable` 槽 | driveRun 派生；loop 单点解释 stop；账本五态 | 新增（loop / ledger 已有大半） | ③ |
| 4 | archive 三件手搓 + 自有 meta 键 | archive.ts L319-352 / L818-875 / L884-892 | 迁投递槽：载体只返 submit 键，消费改读 `runSubmissionOf` | ③ |
| 5 | 快照 `submit:true` 并入 rows | `effectiveConfigOf` L801-804 | 删——discover 读 sessionOrigin 等价且通用 | ④ |
| 6 | submit 骨架行 | shell.yml v14 `submit` 行；ac-submit 包 | 回能力行（`ac.rows`）+ discover `sessionOrigin ∈ {task, subagent}`；shell.yml v15；模板物化 + 存量 patch 迁移 | ④ |
| 7 | session_digest 守卫当可见性 | archive.ts L319-352 | 守卫留作授权闸；可见性经 discover 读 `deliverable.via` | ④ |
| 8 | timer / update_agent_profile 骨架注册 | host-face-client（壳侧代理） | 能力行（host-face-client 保留为 RPC 管道——骨架 = 管道，能力 = 经管道的工具） | ⑥ |
| 9 | help 骨架自注册 | ac-tools index.ts L25-34；help.ts | 独立薄行包；ac-tools 删自注册三件机制 | ⑥ |
| 10 | 压缩无条件 | agent-loop L1042；`normalizeToolSpecs` 调用方 | 前置条件：help ∈ 面 ∨ tc-programmatic | ⑤ |
| 11 | `PROJECTION_EXCLUDE` 硬编码 | run-code-core L73 | 随 ③（SDK 过 discover）+ list_tools 退役 → 名单退役 | ②⑥ |
| 12 | 指引段门控读工具名 | ac-submit L69 / archive reviewPrompt / messaging-tools L208 / ask-questions L141 等 | 收束类改读 `deliverable`；挂起类改读 `requiresInteraction` 在场；协作段去掉 list_tools | ③⑥ |
| 13 | `COLLAB_TOOLS` 含 list_tools | messaging-tools L59-67 | 删 | ⑥ |
| 14 | 保留字表缺五名 + 一致性测试不存在 | ac-plugin-core reserved.ts L20-73 | 补表 + 恢复 boot 全树对照测试 | 独立 CR，零风险 |
| 15 | `system_status` assembly 段 | system-status 行（cr-2031 自 session-query 拆出） | 标注「注册面，非本 run 面」 | ⑥ |
| 16 | 双 help 同集不变量 | 无测试 | 注册 help 描述集 = `call.face`；SDK help 描述集 = 索引条目集 | ⑥ |
| 17 | list_tools | messaging-tools L707-740 | 退役（§六） | ⑥ |

**顺序与实施**（cr-1928～1934 全部落地）：保留字表独立先行（cr-1928：实测缺 14 名，非设计的 5 名）→ ① cr-1929 → ② cr-1930 → ③ cr-1931 → ④ cr-1932 → ⑤ cr-1933 → ⑥ cr-1934。立法三句与 §2.1 全文禁令见 menu-assembly；裁决簿 cr-1918 翻转为被取代。

## 八、裁决项（cr-1932 2026-12-22 项目所有者采纳，全部按缺省取向落定）

| # | 事项 | 裁决 / 实施落点 |
|---|---|---|
| 1 | 契约键统一：archive 改写通用 `meta.deliverable` vs driveRun 认 archive 自有键 | 前者——整理轮信封带 `meta.deliverable{kind:'summary',via:'session_digest',stop:true}`（`archive-review-request` 机制标记保留给 goal 记账 / 收束点维护桶识别，不再是授权键）；driveRun 三源派生：信封显式 > 会话级快照契约（reception worker 首信固化）> 会话身份（task / subagent） |
| 2 | `ToolSubmission` 加 `via`；载体无关是否可接受 | 可接受：loop 盖「产出 submit 键的调用名」，run_code 宿主冒泡子调用的 submit 时先盖**子调用名**（不被外层 run_code 覆盖——消费方按 via 校验才对得上）；submit 的 execute 守卫只认「本轮带契约」，不认 via |
| 3 | help 行物理落位 | 独立薄行包 `ac-help`（cr-1934）：discover `tc-base` only，ac-tools 删自注册三件机制、零工具面 |
| 4 | reception 面是否加 help | **暂不加**：`DEFAULT_RECEPTION_TOOLS` 不动——压缩前置条件（§五）落地后 reception 面无 help = 全文投影（fail-safe 到正确），加 help 是运营者的 token 取舍，另批裁决 |
| 5 | list_tools 去留 | 退役吸收进 help 目录态（cr-1934）：注册删、`COLLAB_TOOLS` 删、保留字留名防抢注；toolIcon 留图渲染存量账本行 |
| 6 | 估算面数字变化 | 接受：`disclosureFor` 同口径进估算面（help ∉ 面按全文估算），仪表读数与真 run 一致 |
| 7 | submit 撤出 shell.yml（v14 → v15）→ ac.rows → 模板物化 + 存量 patch 迁移 | 已做：shell.yml v15；三模板补 submit / session-digest / help / host-face-tools 四行；存量 17 agent 经 `sandbox/rollout-rows-cr1932.mts` 补装（幂等、.bak 留一代） |

### 8.1 实施中的修正（设计未预见，记档；cr-1937 / cr-1938 审查补三条）

- **骨架零工具面门禁**：help 自注册迁出后 `apps/shell/tests/reserved-consistency.test.ts` 的骨架行注册面对照豁免表清空——门禁成全文（boot 全树 rowTools 对照 zone=skeleton 行）。
- **host-face-client 的归位形态**：它不是「注册了两个工具的骨架行」而是「按宿主契约动态注册 N 个代理工具的 RPC 管道」——拆成管道行（骨架：契约缓存 / 对账 / Shim / 段，暴露 `ctx.hostFace` 服务）+ 能力行 `host-face-tools`（同包，`ac.rows`，经管道注册，归属能力行 fiber）。对账重建经 `hostFace.onRebuild` 通知能力行重拉契约；**工具与段的 `gate.agents` 两半都保留**（cr-1937 事实修正——此处曾写「工具侧 gate.agents 退役」，与源码不符：入向通道判定者工具仍靠它按 Agent 收窄，判定者热切换改 gate 即重拉契约；菜单答「装没装能力行」，gate 答宿主侧「只给哪些 Agent」，两轴并存——cr-1438 真正要消的「骨架恒装 ⇒ 全员可见」已随拆行消失）。
- **cr-1937 审查修正两处**：① 拆行后管道对账只比工具名集——description / parameters / gate 漂移（名集不变）漏检，能力行拿不到新 spec、`tools/source-changed` 的 changed 载荷失真；改比管道快照全 spec（含 gate），基准面 = `ctx.hostFace.currentTools()`。② loop 的载体可达判定（cr-1936）手搓了一份发现步，且漏会话快照收窄——`resolveEffectiveTools`（SDK 投影源）并源迁入 ac-agents，可达 = 「在 SDK 投影里」；loop 可达判定 / run-code 投影注入 / 校验面三处同一函数。
- **cr-1938 冻结前缀 × run 门控载体**：singles 的 cr-888 前缀快照是**无 run 事实的基线**（`snapshotRequest` 不带 meta，指纹亦无 meta 维度），而载体按 run meta 进 SDK 投影——带投递契约的机制轮（archive 整理轮）吃冻结段时，system 里的 SDK 索引缺 `session_digest`，模型只能靠 `tools.help` 目录态（cr-1935）自己找（真机 01a29c69 实证：多花一步、不 diligente 的模型会按「无此工具」答普通文本——正是 cr-1936 的失败形）。修法：`deliverable.via` 在场的 run 不吃冻结段、按本轮 meta 现场求值；快照基线不动，用户续聊的 KV 前缀不受影响。通则：**run 级事实进面上下文的 run，前缀不能冻结**——冻结的只是「无 run 事实」那一层。
- **冻结前缀的结构性缺口（cr-1939 审查点明；cr-1942 / cr-1951 分两半收口）**：上条是兜底不是根修——根因是快照指纹没有 run 事实维度，run 级门控工具每多一个 `via`，机制轮就多牺牲一次整段 KV 前缀。system 半边：cr-1942 契约轮改回吃冻结段、载体声明写进请求行正文（history 内本轮指令）。tools 半边：cr-1951 渐进暴露轴（§5.1）——tc-base 面的 run 事实载体拆延迟面经 invoke 可达，request.tools 与基线逐字节一致；不按 via 分桶（分桶只救 system、救不了 tools，且每桶各付一次冷前缀）。
- **cr-1939 审查修正二（投递槽落地后的第二轮审查，§四 落地细节）**：
  ① **提交取值规则**：`takeSubmission` 此前取「任意首个 ok 的 submit」且首个为准——同一步 submit 与 session_digest 并发时按调用序碰运气（任务会话里跑整理轮：submit 排前就把 via 盖成 submit，archive 按 via 校验把总结丢弃）；stop:false 登记型「首个为准 ∧ 允许再提交」自相矛盾（后续提交被静默丢弃）。改：via 指名 → 本步优先认命中 via 的提交（`submissionIndexOf` 扩参），无命中回落首个 ok（载体无关的收束语义不变——消费方按 via 校验走回退）；每次登记与前次比 rank（命中 via 高）——高者胜、同级末次为准：stop:true 本步即收束等价「本步为准」，stop:false 末次为准。run_code 宿主桥冒泡子调用 submit 是同一协议低一层（loop 只看到外层结果里那一份）——同规则，此前亦为首个为准。
  ② **投递态判读收口**：设计称 `runDeliveryStateOf` 单点，壳侧任务回执（submitNote）却自判四态文案、账本五态——改回执走 `runDeliveryStateOf`（ac-shell-conversation 新增 ac-ledger-core 依赖），`deliveryNoteOf` 只是态 → 文案的呈现；archive `digestOf` 不是状态判读而是「是不是给我的」的载荷校验（kind + via），不走状态函数——边界写进 `runDeliveryStateOf` JSDoc。五态正名（文档 / JSDoc 误称四态）。`carrierAbsent` 只覆盖「面里根本没有载体」（行未装 / 行集没收窄到 / 门控谓词不发现），**不覆盖**权限门拒绝 / `gate.agents` 未放行——后者归 unsubmitted，消费方别误读成「装配漏了」。
  ③ **deliverable 词形归一**：快照读侧（conversation）/ submit 守卫 / session-digest 守卫三处手搓对象检查并源为 ac-agent-loop contract `deliverableOf`（脏值当缺席：kind / via 须非空串）；账本 `runDeliverableOf` 同规则外加 carrierAbsent——账本不依赖工具包，形状并存（同 ToolSubmission 先例）。
  ④ **载体可达按开跑快照判**：loop 此前在收尾重算投影——run 期间装卸会让「模型本轮从未见过的载体」把缺席判成可达；改 run() 开头判一次（与请求面硬闸基线 / 工具 spec 同一快照时刻）。`LoopRunRequest extends RunFaceFacts`——显式契约，不再靠同名键的结构巧合。
  ⑤ **submit discover 与守卫同一谓词** `submitRequested`（任务 / 子 Agent 会话按身份 ∨ 契约 via 指名 submit）：此前 discover 按身份可见、守卫只认 meta.deliverable——宿主直调 / 存量缺派生时「看得见、一调就被拒」；契约指名别的载体改为拒并指路（受理一份机制会按 via 丢弃的提交，只会让模型误以为已交付）。
  ⑥ **会话级快照契约恒 stop:true**：持久契约不支持登记型——「末次为准」以 run 为界，固化到会话没有对应语义（SessionSnapshot.deliverable 不持久 stop，driveRun 派生时补 stop:true）。
  ⑦ 卫生：session_digest 载体名唯一落点 `SESSION_DIGEST_NAME`（archive 预检 / 契约声明 / digestOf 校验同取）；carrierReachable JSDoc 损坏修复；死导出 `submissionOf` 删。
- **cr-1944 / cr-1945 dispatch_task 链收口（投递槽落地后的第三轮——按判定会话真机 01a224ab → worker 01a29cdc 对账）**：
  ① **GUIDELINES_SUBMIT 对 singles 任务会话恒缺席**（cr-1931 引入的回归）：前缀快照由 `snapshotRequest` 物化（无 meta / deliverable），loop 见 `frozenSections` 即跳过注册面求值；cr-1931 把段门控改为「`request.deliverable` 在场」后快照请求永远不满足，段被冻结前缀吞掉（快照 20 段无此段；worker 首轮 19 步未提交）。修在机制行：dispatch_task 派活正文追加【交付契约】指令——与 cr-1942 同一通则「run 事实层的指令落 history」；快照指纹缺 run 事实维度的结构缺口仍是上条记档的另批项。
  ② **五态此前没通到 dispatch_task 消费侧**：`run/settled` 帧只带 submission、结束通知与 `read_conversation` 只读 submission——`none` / `carrier-absent` 一律读成「未调 submit」，§四「carrier-absent 解掉 dispatch_task 假阳性」未兑现（cr-1939 ② 只收口了 `notifyCompletion`）。改：帧直通 deliverable；结束通知 / `RunSummary.delivery` / `SubagentReply.delivery` 同走 `runDeliveryStateOf`，`deliveryNoteOf` 按消费者各一份文案（态的判读单点不变）。
  ③ 对账补结重放（`sweepReconcile` / `RunEndSlice`）带 submission + deliverable——帧丢失 ≠ 提交丢失。
  ④ continue / 线程直通的 **queue 形态**信封带 `deliverable` + 正文契约（排队新轮与 new 同为派活；inbound 事件首信对无快照键的会话固化契约键，存量 worker 会话由此补齐）；steer 不带（本轮契约已定）。
- **cr-1946 结束通知进一步即收束的 run 从未消费**（cr-1944 真机验收「没返回结果」）：投递槽让整理轮 submit 即停——这正是设计要的确定性收束，但暴露了 steer 协议的两个既有缺口：① loop 对「受理成功后、下一步消费前收束」的注入只发观测事件（`loop/steer-dropped` 零订阅方），cr-627 的落空转投只在 `steer()` 返回 false 时触发；② inbound `judgeDeliveryOf` 用「判定会话上有同源 pending 条目」代理「判定 run 在飞」——判定 run 收束后 pending 条目等 send_reply，此时会话上任何别的 run 都会被注入。修：封口时仍在队列的注入 emit `loop/steer-leftover`，壳侧按 requestId 取回 inbox durable 重走 receiveEnvelope（门仍持有 → queue 落 turnQueue，本次链跑消费）；inbound 以 `judgeRuns`（run-started 入 / settled 出）判「判定 run 真在飞」，否则 queue。**通则**：一步即收束的 run（投递槽载体 / max-steps）是 steer 的黑洞形态——任何「受理后异步消费」的注入面都要有收束点的转投，不能只靠下一步。
- **cr-1949 提交即停 → 登记 + 引导收束**（真机实验 2026-12-22 会话 01a29de2：派活正文要求「submit 后再补一句注意事项」，worker 思考里明确看见矛盾、决定「submit 返回后用最终消息补充」——run 在 submit 后立即收束，那句话蒸发；模型把 submit 当普通工具「返回后还能说」，与契约冲突时相信 ReAct 惯性）。开源 harness 对照：Codex / Claude SDK / LangGraph 无终止工具（停调工具即完成）；SWE-agent / OpenHands 的 submit / finish 是**纯信号**、内容在环境里（patch 文件），不存在「提交后还有话」；finesub 的 submit 是校验门、可打回重交，且 accepted 后**压住回复 10 秒**防 CLI 再发一次收尾——「终止工具调用后模型还想再发一轮」是普遍现象。AgentChat 的 submit 是「纯信号的终止语义 + 校验门的内容承载」，唯一表达通道（result）同时是终止信号，是 B/C 都没有的张力。改：① 契约 stop 缺省翻为 false（有契约 ∧ 未显式 stop → 登记型；**无契约的 run 保持 cr-1918「工具请求收束即收束」**——没有消费者，登记与引导无意义；机制轮 archive 显式 stop:true 一报了之）；② 登记型下 loop 在该调用的**工具结果**上附收束引导（`attachSubmitHint`：陈述「已登记、不需要再调工具」+ 点明「有补充可说 / 再提交，没有就收束」——住 tool result 不进 system，只在真提交后出现，模型在「工具返回」处最愿顺从；与 subagent hint 同风格）；③ 同 via 多次提交**合并汇总**（`mergeSubmissions`：result 按序拼接、artifacts 去重并集、status 任一 blocked 即 blocked——改 cr-1939「末次为准」，Agent 想到什么再补是正当行为，覆盖 = 静默丢产出）；④ 合并上限 `SUBMIT_MERGE_MAX=3` 到顶强制收束（防呆：模型若把「可再提交」当成每步必做，run 会一路跑到 max-steps——单测 mock 实锤死循环；上限前一次引导预告「下次即收束」）；⑤ 终稿 text 有提交即取 `submission.result`（登记型不再「末步旁白即终稿」——缺省翻转后那是主流形态，收束语 / 补充住 step/content 行，不冒充交付物）。via rank 规则不变（指名载体不被非指名顶掉）。**通则**：契约文案与派活正文冲突时，模型相信派活方——机制不能靠陈述句「无补充机会」约束，要给补充一个去处或让冲突不可能表达。



## 九、材料坐标

> 下列行号与文件是 2026-12-22 成文时的**实施前**坐标（证据锚，不改写）——cr-1928～1937 落地后以源码为准：`ac-tools/src/help.ts` 已删（help 归 ac-help）、list_tools 已退役、archive 的 digest 三件手搓已删、`resolveEffectiveTools` 迁住 ac-agents。

- 立法与判例：`docs/design/assembly/menu-assembly.md` §2.1；`docs/design/assembly/host-shell-decisions.md`〈会话结构性工具归骨架：submit〉（裁决采纳后翻转为被取代）
- submit 落地：cr-1918 / cr-1920；真机探针会话 01a29922 / 01a29938 / 01a2993c；子 Agent 面丢骨架工具探针 01a2994a（快照 14 条能力行、`submit: true`、`toolMode: tc-programmatic`；自报面 session_digest / timer / update_agent_profile 皆 no）
- session_digest 守卫：`packages/ac-shell-rows/src/archive.ts` L319-352（注册 + 守卫）、L818-875（settleReview 回退）、L884-892（takeDigestOf 双源）
- help：`packages/ac-tools/src/help.ts`（L4-17 落位理由；L13-15 不挂 discover；L45-50 helpFace）；`packages/ac-tools/src/index.ts` L25-34
- 契约：`packages/ac-tools/src/contract.ts` L69-81（discover）、L109-116（ToolFaceContext）、L210-215（ToolCall.face）、L287（ToolSubmission）；`packages/ac-agent-loop/src/contract.ts` L484（submissionOf）、L244-256（InjectFace）
- 会话身份 / 键形：`packages/ac-agents/src/service.ts` L107-150（ConversationForm / SessionOrigin）、L190-207（humanReachOf）、L233-240（formDeniedBy）
- 两步投影：ac-agents `discoverTools` L328 / `narrowToolsByMode` L358 / `isModeToolFace` L385 / `widenToolsForGating` L411
- 真 run 装配处：`packages/ac-shell-conversation/src/service.ts` L1384-1430（runOrigin / sessionOrigin / meta 与 llmToolFace 同作用域）；`effectiveConfigOf` L787-811；`llmToolFace` L2771-2795；`toolFaceOf` L2828-2834；`faceOfConfig` L2844-2855
- loop：`packages/ac-agent-loop/src/service.ts` L574-627 / L802-849（submit 键收束）、L760-762（face 透传）、L1042（toolSpecs）、L509（injectDurable）
- SDK 投影：`packages/ac-run-code/src/tool.ts` L167-191（resolveEffectiveTools）、L343-345；`packages/ac-run-code-core/src/index.ts` L73（PROJECTION_EXCLUDE）、L384-398（HELP_DECL / visibleDefs）、L456-467（buildToolDocs / renderHelp）
- 投影压缩：`packages/ac-tool-disclosure/src/index.ts` L139-152（projectToolSpec）、L323-332（normalizeToolSpecs）
- list_tools：`packages/ac-messaging-tools/src/index.ts` L59-67（COLLAB_TOOLS）、L204-213（TERMINOLOGY 门控）、L707-740（定义）
- 保留字：`packages/ac-plugin-core/src/reserved.ts` L4-13 / L20-73；`packages/ac-plugin-core/tests/plugin-core.integration.test.ts` L327-329
- reception 面：`packages/ac-inbound-row/src/service.ts` L274-286；子 Agent 快照只取能力行：`packages/ac-shell-subagent/src/service.ts` L549-551
- 装配：`apps/catalog/profile/shell.yml` L31-33（tools 行）/ L83-88（submit 行）；`workspace/home/agents/__creator__/boot-graph.json` L74-138（rowTools）
- 设计档：`docs/design/platform/tool-schema-progressive-disclosure-plan.md` §3.4 / 开放裁决 3；`cr/logs/cr-1819.md` L51
- 真机旁证：`workspace/home/agents/editor/sessions/editor~user/messages.jsonl` L227

## 十、与既有裁决的关系

| 既有裁决 | 关系 |
|---|---|
| cr-1918〈会话结构性工具归骨架：submit〉| 裁决采纳后**被取代**：类别撤回、例外撤回；dispatch_task 假阳性的解法移到消费侧（回执二态） |
| cr-1922「会话结构性工具」类别 + 面谓词旁路 | 已撤回（cr-1923）——旁路 = 重新发明 discover 并加第二通道 |
| cr-1819 help 骨架自注册 / 不挂 discover | **部分被取代**：落位改能力行；「不挂 discover」的理由随入口解耦消失；双实现「同名同义」裁决不变 |
| cr-1284 开放裁决 3（list_tools 去留）| 落定：退役吸收 |
| cr-1380 / 1437 会话快照（`snap.tools` 覆写 rows）| 不变——D 并入 A 的意思是快照仍是「按会话改写选择器」的合法机制，只是不再承担工具可见性以外的 flag |
| cr-1377 / 1889 会话身份 ≠ 本轮成因 | 守住：`ToolFaceContext` 两个都带 |
