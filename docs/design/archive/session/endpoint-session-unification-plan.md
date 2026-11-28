# 端点会话统一重构计划（subagent 特化消解）

> 性质：实施计划——把 endpoint-session-model.md 的统一律从重释落成实构：消解 subagent 会话的特化处理、泛化 ask/answer 应答与回投机制，作为 inbound 通道设计的机制前置。
> 状态：**已冻结归档** · cr-1359 2026-11-28 · cr-1360 2026-11-28 修订（B4 键形裁决 uuid 统一 + spawn target 对偶 + B6 user 域写面归位）· **cr-1364~1370 七批实施完成**（B0 词汇铺底 / B1 answer+uuid / U 无人交互 / B2 interactionOpened / B3 注入单源 / B4 任务 session / B5 清单读面 / B6 回信归位）· cr-1371 收官回改 · cr-1374 归档；→cr-1357 统一律；→cr-1356 inbound 消费方
> 读者：改 ac-shell-subagent / ac-durable-interaction / ac-ask-questions / 会话注入链的人；inbound 通道实施者。

## 一、背景与根因

统一律（[endpoint-session-model.md](../../session/endpoint-session-model.md) §3）已验证：subagent 会话的全部行为可逐项重释为端点会话语义。重释暴露出四组**特化处理**——机制正确但通道/词汇为「父子私有」特设，导致同一语义多路实现：

| # | 特化处理 | 现状实现 | 通用语义 | 代价 |
|---|---|---|---|---|
| S1 | 应答通道分叉 | 父代答 = stdin 控制帧 admin op；换管外 = interactionReply 标记信封；WebUI = RPC 直调 | 应答 = 对发起 ask 之壳的一次投递（幂等键 = interactionId） | 三条通道三套测试；inbound 的 IM 应答无路可走（第四条特化） |
| S2 | 提问通知特设 | watchAsksOf 盘 watch + childAsk 信封 + boot 对账三通道，词汇为 subagent 域私有 | 交互开张 = 会话事件（opened），回投发起方 = 通用信封 | inbound 需要同一通知（ask/审批卡转发），只能再抄一套 |
| S3 | 发起会话注入特设 | injectAskNotice（cr-730）与完成回执注入（cr-711 postReply）各自内联 convOf/origin.json 双份缓存 | 往发起会话注入一条 context 行 = 会话注入件 | B 发起 A 的任务 session 需要同一注入与 origin 记录，再抄则第三份 |
| S4 | 任务 session 缺失 | agent→agent 只有 send_agent 续 pair 桶；「开新任务会话给既有 Agent」无机制 | agent 端点开新 session（统一律 §6.2） | inbound 的 dispatch-new 形态无地基，只能绕道 spawn 铸造临时身份 |

根因：**subagent 先于统一律存在**，其机制在「父子」词汇下逐点补丁（cr-711/729/730/731/738/862/863——每条都正确，但都把「会话层通用语义」实现成了「subagent 域私有件」）。统一律成立后，这些件按其真实语义归位，inbound 直接消费归位后的通用件，不再复制特化。

## 二、目标形态（终态规格）

应答（answer）：唯一通道 = interactionReply 标记信封（活体直投 / inbox 信等人，盘面会合既有双层）；落点 = 发起 ask 之壳内 store.reply（幂等键 interactionId）→ replied 事件 → loop 三态续走；WebUI RPC 保留为在场直连加速层，同一 store 幂等键，无双写。

提问通知：interaction-opened 事件信封（子壳 → 发起方，与 interactionReply 成对词汇）；盘 watch 降级为兜底加速（幂等门已有，盘是真相——盘面会合原则）。

会话注入：注入件单源（context 行注入发起会话：完成回执 / 提问通知 / 超时告知共用）；session 的 origin（发起键）= 实例记录字段，随 session 而非 subagent 域。

任务 session：**uuid 实例键统一**（cr-1360 裁决）——spawn 与 B 发起 A 同形态：发起方铸造 uuid 随信封携带，A 壳内 `sessions/<uuid>/` 任务桶（不物化、不进 pairKey）；origin = 发起方；显式递归闸：发起链端点查重 + 深度上限，缺省禁。spawn 泛化对偶能力：target 可选（既有 Agent / 预设 / 缺省新铸子身份）——**预设 id 合法目标**。

> **cr-1371 收口回改（D1 裁决，cr-1362）**：原文「用预设定义塑形」是错读——target 形态**不铸身份、不物化、不派生授权**（target = 注册表既有身份，`deriveChildAuth` / `materializeChild` / `spawnProcess` 全不参与）。「塑形」是铸子路径（`materializeChild`）的事；target 路径只在服务方壳开新 uuid session 并投首信（原语 = conversation `deliver` 的 uuid + `replyConversation` + `meta.origin` 组合）。`system` 对 target 形态 = **per-session 覆写**（落会话元信息，不改身份）；`name`/`tools` 与 target 同传 fail-loud（身份名 / 行集是 agent 级）。

## 三、分批切分

| 批 | 内容 | 机制归位依据 | 测试标准 | 验证目标 | inbound 消费面 |
|---|---|---|---|---|---|
| B1 | answer 通道统一：answerOp 控制帧路径退役，恒走 interactionReply 信封（answerOp 保留为工具面薄包装） | 应答 = 要幂等回执的服务语义 → 信封投递；控制帧是同进程直连特化 | answer 信封 → store.reply → replied → loop 续走 e2e；幂等重投 duplicate；无 pending 投递 fail-loud | 应答通道单源（信封）；**subagent 对 admin op 的使用**退役（`interaction-reply` admin op 本身保留——WebUI 直连应答面仍用，见 plan「WebUI RPC = 加速层」）；ask 系用例行为等价 | IM 应答回投（用户回「1」→ 通道行铸 interactionReply 信封） |
| B2 | 提问通知泛化：childAsk 信封词形升为 interaction-opened（成对词汇）；watchAsksOf 归位兜底加速（注释声明主从）；事件目录归属 ac-durable-interaction | 纯通知多方订阅 → emit；跨进程投递 → 信封 | 陈代信封重放负例（盘校验幂等门回归） | 通知通道词汇成对、主从显式；三通道汇入门不变 | ask/审批卡转发（通道行订阅 opened → outbound） |
| B3 | 会话注入件单源：完成回执注入与 injectAskNotice 共用「注入发起会话」一件（context 行 + deliver/steer 双形态）；origin 随 session 实例（取代 convOf/origin.json 双份缓存） | 塑造记录 → context 行；机制单源 | 定向 npx vitest run packages/ac-shell-subagent；pnpm typecheck | 两处特化内联消解为单源件；cr-711/cr-730 用例行为等价 | 中间汇报注入（reply 工具行内执行体同构） |
| B4 | 任务 session（cr-1360 键形裁决 + **cr-1368 实施终态**）：spawn target 对偶（可选既有 Agent / 预设，缺省新铸子身份）+ B 发起 A 同面；会话桶 = 发起方铸造 uuid，A 壳 `sessions/<uuid>/`（target 路径**不物化、不进 pairKey**，铸子路径保持不变；uuid 随信封携带——盘面会合路径代数不破：寻址输入 = 对端 id + 会话键，纯函数推导成立，名册降格加速索引）；origin = 发起方（D4：经服务帧 `session.register` 落宿主 `meta/sessions/<uuid>.json`，发起方 = 元信息写者）；显式递归闸（链查重 + 深度上限 **缺省 1**——`settings['subagent'].maxDepth` 可调；预设 id 恒非发起链成员——入链即照常触发查重）；`system` 覆写落会话元信息（per-session，PERSONA 静音） | agent 端点开新 session（统一律 §6.2）；递归 fail-closed 策略层重建（§6.1）；singles 判词单源 `isSingleSessionId`（ac-conv-keys）——uuid 词法与 user 端短 session 同源，singles/sup/任务桶三态同键判据 | spawn-to-target e2e（spawn `__standard__` → uuid 桶在 A 壳、双端各写、回投发起会话）；环链负例单测；A 壳多桶并发 e2e；pnpm test 全量 | 任务桶与 pair 桶不串扰、S4 前缀稳定不破；回环策略层死透；`sub_`/`父~子` 键在会话层退化为 origin 记录 | dispatch-new（Router 分派既有 Agent / 预设的新任务会话） |
| B5 | session 清单读面统一：subagent list 泛化为「发起方 session 实例清单」（children + 任务桶 + 委派同面，字段对齐 childBrief / 近况预览）；uuid 键后清单主体 = 本 Agent `sessions/` 下 uuid 桶扫描（会话实例的天然目录）| 读面单源（发起方查自己发起的实例） | 读面投影单测；pnpm typecheck | Router 判定输入（在飞清单 + 近况）单读面获取 | Router 在飞任务查询 |
| B6 | user 域写面归位（cr-1360 考古收口）：singles uuid 会话的 user 域回信面补齐——终稿与机制成因信对 user 端点域写入由 user 桩统一承担（cr-1343/1344 方向的终点），消解「读面双端并读（project.ts 对桶键双端）vs 写面单端（`deliverRow` 恒落发起壳 agents/<agent>/sessions/<uuid>）」的读写不对称；验收含 CR 考古三源（cr-973 viewer 物化退役 + cr-1046 对桶键绕行 + cr-1343/1344 user 域对称化） | 双端各写是发起方上下文维护的功能必需（发起方在 user 域的桶里消费回执）——统一律 S2 视角正确性的写面补全 | 现状回归：goal 唤醒信/终稿通知投 user 域 uuid 桶 e2e（发起会话 refresh 不丢上下文）；无 user 参与的机制信不落 user 域 | user 域 uuid 桶与会话键语义对齐（participants 含 user、agent 行双端各写可判）；读写对称 | inbound 终稿回发的 user 域投影（IM 收件箱视图） |

批次依赖：B1/B2 并行可开；B3 依赖 B1 词汇；B4 依赖 B3（origin 随 session）；B5 依赖 B4（清单含任务桶）；B6 依赖 B4（user 域与 agent 域同一 uuid 会话语义对齐后再归位写面）。

## 四、显式不做的事

| 不做 | 依据 |
|---|---|
| 动 filterSpawnTools 授权投影（cr-616/762/763） | spawn ⊆ 父投影判据正确，B4 任务 session 复用同一闸 |
| 动 budget = 2 防自激 | 会话投递既有预算，B1 信封化不改变预算语义 |
| 合并 pair/singles 键形 | S4 前缀稳定（session-design.md §1）；任务桶新词不污染既有桶 |
| 泛化身份铸造（materializeChild/deriveChildAuth） | 物化即快照语义正确；B4 spawn-to-target 是它的 target 变体而非替代——target 在场时不铸造身份，仅物化即快照语义对预设定义同样成立 |
| 动 WebUI RPC 应答面 | 在场直连加速层（同一 store 幂等键，无双写） |
| 提前建递归闸之外的任何闸 | 为不存在形态建闸 = speculation（统一律 §6.1 已裁） |

## 五、与 inbound 的依赖映射（本计划的存在理由）

| inbound 组件（cr-1356 演进批目标形态：Router 滚动会话） | 消费批 | 替代的 cr-1356 特化概念 |
|---|---|---|
| 判定层 Router（滚动会话 + spawn/send 分派） | B4/B5 | 判定 run / receptionAgentId / 判定历史供给 |
| ask 转发与 IM 应答回投 | B1/B2 | awaiting_answer 态 + interaction/reply 专用轮询 |
| 审批卡转发（恒单次 scope） | B1（同一应答回路） | §7.3 事件源拼装 |
| 终稿回发 | 无前置（run/settled 帧订阅既有） | — |
| reply/notify 工具 | B3（注入件同构） | — |

inbound 实施顺序约束：B1-B3 完成（应答回投/通知/注入通用件就位）后 inbound 通道行才可开 P2；B4/B5 完成后 dispatch 形态收口。反向不依赖——本计划各批独立成立，inbound 只是首个消费方。

## 六、风险与回退

| 风险 | 评估 | 回退 |
|---|---|---|
| B1 信封化引入应答延迟（原控制帧同进程直连） | 毫秒级；应答非高频面；幂等由 store 键承担 | 单批回退（answerOp 内部切换，工具面不变） |
| B4 A 壳多任务桶并发 | conversation 串行化门 per 桶（多 singles 并发同构） | 新能力批可整批摘除，零存量影响 |
| B4 递归闸漏判 | 缺省禁 + fail-closed；链查重漏例靠深度上限兜底 | 闸收紧为一律禁（配置层不开放） |
| B2 通知主从切换丢事件 | 幂等门 + 盘校验既有（cr-863）；watch 兜底保留 | 恢复 watch 为主（注释级切换） |

## 七、验证收口

全部批次完成后：endpoint-session-model.md §3 对照表逐行复核（行为等价批）+ §4 状态列全勾（实构完成）；本计划按收官判据归档（实施完成且验证目标全达）。
