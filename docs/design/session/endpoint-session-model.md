# 端点会话模型（会话形态统一律）

> 性质：域深设计——会话形态概念层统一：single / pair / subagent 会话收敛为「端点会话」一条律；subagent 从父子私有机制重释为 agent 端点短会话。
> 状态：现行 · cr-1357 2026-11-28 · cr-1360 2026-11-28 修订（§6.2 键形裁决收口：短 session 统一 uuid 实例键；spawn target 对偶；§8.1 随之关闭）· **cr-1364~1371 实施完成**（七批落地——实施计划与推进手册已归档：[archive/session/endpoint-session-unification-plan.md](../archive/session/endpoint-session-unification-plan.md) / [-rollout.md](../archive/session/endpoint-session-unification-rollout.md)）· **cr-1467 2026-11-29 同壳化终态注记**：改道乙（cr-1379）后短任务 = 父壳内 uuid 会话 run——子壳进程、`spawnChildConfigOf` / `sessionUuidOf` / children 物化域均退役（cr-1396 不可逆，存量 91 域只读），§3 表中的旧机制名标注为「已退役」，本文按概念层读法不变 · **cr-1963 2026-12-23 并发闸注记**：spawn 增在飞任务数上限（§3 表「并发闸」行）；首信正文 = 任务书 / 提示块 + task + 回传约定（history 层）· **cr-1965 2026-12-23 工具面拆分注记**：单工具 `subagent`（8 action）按生命周期拆为 spawn_subagent / send_subagent / subagents / stop_subagent（§4 表「工具面」行）；spawn `tools` 与 rows 同词法（行 id ∨ 工具名、{exclude} 减法就地求值——快照仍为展开后 string[]） · **cr-1968 2026-12-23 执行者角色库注记**：spawn 增 `executor` 参数（Agent 自生长的角色模板 `files/<agentId>/executors/<name>.md`——§4 表「执行者角色」行） · **cr-1969 2026-12-23 递归闸归位注记**：spawn target 形态退役（向既有 Agent 派任务统一经 send_agent）；cr-762 恒撤，maxDepth 闸移至同壳 spawn 入口（§6.1 落地段） · **cr-2002 2026-12-24 并发闸自排除注记**：在飞只数**子任务会话**（快照 origin `subagent` ∧ per-门活跃）——定时唤醒 / 自投信封会把发起会话自身登记进委派域（origin `direct`），此前按 isRunActive 全数致 max 3 实际只能跑 2 子；busy 回执附 holders 占位者（§3 表「并发闸」行） · **cr-2003 2026-12-24 模型校验注记**：spawn / define_executor 的 model 不在连接池 → ok:false 附 roster，连接最近 AUTH/QUOTA 失败随回执告警；read_agent_info 自查 model 为生效模型；可用模型清单 = 独立工具 `list_models`（cr-2005：工具名自解释，参数描述 / 报错不写引导语）（§3 表「模型校验」行） · **cr-2004 2026-12-24 停滞看门狗注记**：在飞任务账本 ≥ `settings['subagent'].stallNotifyMs` 无新行 → 向 lead 投一次「疑似停滞」通知；subagents 列清单加 active 过滤（§3 表「停滞看门狗」行） · **cr-2008 2026-12-24 并发闸退役注记**：在飞任务数上限（`settings['subagent'].maxConcurrent` → 达限 spawn 报 busy）撤——限错了对象，并发的真实约束是提供商 / 账号的模型并发额度；改由池条目 `maxConcurrent` 声明、LlmService 按连接排队限流（§3 表「并发闸」行；[llm-pool-hardening §⑤](../llm/llm-pool-hardening-cr99.md)） · **cr-2011 2026-12-25 工具模式随父注记**：子的工具调用模式恒随父生效模式——任何 tools 形态（此前点名清单 / executor 角色 tools 走 Agent 档，程序化会话派出的角色子没有 run_code），空授予固化 `tc-none`（§3 表「工具面」行）；子完成回执头改 `[子 Agent <name · uuid> <收束态>]`——身份取快照 name + 会话 uuid、收束态按 RUN_FINISH_LABEL，投递态标注改准确短句 · **cr-2012 2026-12-25 投递载体注记**：include 路径自动补授予 submit（§3 表「工具面」行）——载体随契约不随点名清单
> 读者：动会话键形 / subagent / agent 互操作的人；inbound 通道设计者（inbound 依赖本律收敛其会话概念）。

> **定位**：Session 域的概念层设计。本文不改变任何物理布局与键形——存储 / 链路 / 生命周期事实源仍是 [session-design.md](session-design.md) 与各包 `contract.ts`，冲突以其为准。本文只做三件事：给三种会话形态一个统一解释模型（§2-§3）、声明对偶中合法的不对称（§5）、裁决升级引入的新边界（§6）。

## 1. 设计目标

平台现有三种会话词汇各自为政：独立会话（single，user 端短会话）、Agent 对会话（pair，长关系）、subagent 会话（spawn 物化 + 私有看板 + 终稿回投的一组特设机制）。

问题不在机制本身——机制是对的（授权投影、防自激、回投方向都做对了），在**解释模型**：subagent 被读成「父子私有黑盒」，下游设计便反复为「智能不在会话现场」支付机制税。cr-1356（inbound 判定层）是最近一例：判定 run、receptionAgentId、判定历史供给一整套概念，都在为「判定者不是一场普通会话」补课。

对偶观察拆穿了黑盒：**subagent 会话 = agent 端点的单 session 短会话**，恰如 single = user 端点的单 session 短会话。§3 逐项验证这不是类比而是同构——spawn 的每个行为都逐项翻译成既有会话语义，无一例外。统一后，一份心智模型覆盖三种形态，下游设计不再需要「subagent 特例」概念。

## 2. 统一律（终态规格）

> **会话 = 端点 ↔ Agent 的 session 实例。**
> 端点两类：`user`（人及其代理投递面）与 `agent`。生命周期（短任务 / 长关系）与实例正交——是**策略**，不是机制类型。

词汇收敛：

| 旧词汇 | 统一律读法 | 键形（不变） |
|---|---|---|
| 独立会话（single） | user 端点的 session（典型短，可长） | `sid`（singles 名册） |
| Agent 对会话（pair） | agent 端点的**长关系** session | `pairKey(a,b)` 对桶 |
| subagent 会话 | agent 端点的**短任务** session | uuid 实例键（`sessions/<uuid>/`，同壳化终态 cr-1379~1396——旧 `pairKey` 对桶与 children 物化域已退役只读） |

user 端点的两档操作（开新对话 / 继续对话）对偶 agent 端点的两档（spawn 开新 session / send 续投）。「生命周期与实例正交」的含义：pair 也能承载一次性委托（现有 send_agent 委托即此），subagent 也能被 send 多轮续用到很长的任务——短 / 长是使用策略，不改变机制形态。

## 3. 对偶验证（现状即证据）

spawn 现行为逐项翻译成端点会话语义。全部【已落地】——**统一律不是新形态，是对既有代码的正确读法**：

| 现 spawn 行为 | 端点会话重释 | 出处 |
|---|---|---|
| spawn 携 task 投递首条消息 | 发起方投 session 首条消息 | `packages/ac-shell-subagent/src/service.ts` spawnOp |
| 子会话键 = **发起方铸造 uuid**（cr-1365 B1 起；此前 `pairKey(父, 子)` 对桶已退役） | agent 端点 session 的键就是 uuid——子壳按信封 `uuid` 定会话目录 `sessions/<uuid>/`（与 singles/任务会话同形，态归登记层） | `sessionUuidOf`（`session.json` 固化 + 存量对桶目录回落） |
| 终稿回投发起会话（不唤醒父⇄子对桶再跑一轮） | **应笔回发起方**（会话应答语义） | cr-711 replyConversation |
| system / tools / model / workdir 物化即快照 | 发起方对本次 session 的**塑形面**（实例化即快照，父改配置不传播） | `inherit.ts` spawnChildConfigOf |
| spawn ⊆ 父授权投影（越权词不进子 config） | 发起方不能授予自己没有的面 | filterSpawnTools（cr-616/762/763） |
| 子不能派孙 → **可配深度闸**（cr-1969：cr-762「拒 subagent 行」补丁撤——子面可见 spawn_subagent，递归由 maxDepth 闸治理） | 递归闸（§6.1 重释，cr-1969 落地同壳入口） | spawnInProcess 入口 spawnDepthError |
| 回信不降级同名顶层端点（防幽灵） | 回投方向恒由发起方持有 | ownsChild / deliverToChild（cr-710） |
| send 续聊四模式（async/sync/steer/next-run） | session 连续投递（对偶 user 继续对话） | service.ts send |
| delete 收割归档，账本留审计回放 | session 实例关闭 | — |
| 任务信封 budget = 2 | 会话投递的既有防自激预算 | service.ts 头注 |

**最强证据 = cr-711**：子终稿回信原样带回发起会话键，父壳把完成回执投回发起会话而不是唤醒对桶再跑一轮——「应笔回发起方」早已在行为层成立，只欠一个统一的名字。

两处对称的实例域：`sessions/singles/` 名册是 user 侧短 session 实例域；`agents/<parent>/children/<cid>/` 是 agent 侧短 session 实例域。发起方各自管理自己的 session 实例清单，盘面会合（锁即路由 / 信箱兜底 / 账本即回音，见 [subagent-disk-rendezvous.md](subagent-disk-rendezvous.md)）对两类端点同构适用。

## 4. 与代码的映射点

| 统一律概念 | 现状落点 | 状态 |
|---|---|---|
| agent 端点 session 键 | **uuid**（`sessions/<uuid>/`，住子物化域；cr-1365 B1 起。存量 pairKey `<parent>~<child>` 目录经回落续用） | ☑ |
| 应笔回发起方 | replyConversation 回投链（cr-711） | ☑ |
| 塑形面快照 | spawnChildConfigOf 单源（cr-856 收拢） | ☑ |
| 授权投影律 | filterSpawnTools + 子 config 剥减层 | ☑ |
| 回投方向发起方持有 | ownsChild 直投面 + 防降级（cr-710） | ☑ |
| session 连续投递 | send 四模式 + conversation 串行化门 | ☑ |
| 防自激 | budget = 2（子回信 budget-1 走 postReply 既有语义） | ☑ |
| 递归闸 | **显式闸**（cr-1368 B4 → cr-1969 归位同壳入口）：深度 = 本会话 `session.json` 的 `origin='subagent'` 起按 `replyConversation` 逐级上溯的 subagent 会话数，≥ `settings['subagent'].maxDepth`（**缺省 1**）即拒（工具面 ok:false、服务面 throw）；不做端点查重——同壳形态 Agent 恒等，有限深度即有限链，上溯 guard 16 兜环。GUIDELINES_SUBAGENT 段按同一算法出四态文案（§6.1） | ☑ cr-1969 |
| 并发闸 | **已退役**（cr-2008 2026-12-24）：cr-1963 / cr-2002 的在飞任务数上限（`settings['subagent'].maxConcurrent` 缺省 3 → spawn 报 busy）撤——限错了对象：并发的真实约束是提供商 / 账号的模型并发额度（同一账号的 GLM 只有个位数并发、DeepSeek 可到数百），不是「派了几个子任务」。改由连接池条目 `maxConcurrent` 声明额度、`LlmService` 按连接排队限流（超额等名额不拒，见 [llm-pool-hardening §⑤](../llm/llm-pool-hardening-cr99.md)）；spawn 不设任务数上限，GUIDELINES_SUBAGENT 段改为「并行数按连接额度拿捏」（`list_models` 现查各连接 max / 在途 / 排队）。`activeSpawns` 保留给停滞看门狗与 `subagents({active})` 列在飞 | ☑ cr-2008 |
| 模型校验 | spawn_subagent / define_executor 的 `model`（显式 > 角色模板）经 llm 注册面路由（`splitModelRef` + `resolveProvider`，与运行时同一求值点）：不在连接池 → ok:false 附 roster（校验错先于容量信号，零投递——此前照建任务、子 Agent 空跑到首次 LLM 调用才以 NO_PROVIDER 收场）；连接最近 AUTH/QUOTA 失败、`name@model` 的 model 不在连接声明清单 → 随回执 note 告警（软信号）。可用模型清单 = 独立工具 `list_models`（cr-2005：`name@model` 全形可直接填、隐藏模型不列 + 不健康连接〔最近 AUTH/QUOTA〕——工具名自解释，spawn / define_executor 的参数描述与报错只点名工具不写引导语）；read_agent_info 自查 `model` 为生效模型（会话覆盖 > Agent 档 > 池回落，`conversation.modelRefFor`） | ☑ cr-2003 · cr-2005 |
| 停滞看门狗 | 票停滞判定（cr-1978，会话级事实：在飞 ∧ 无 run-end ∧ !isRunActive）之外补**进度停滞**（cr-2004）：在飞任务账本最近一行距今 ≥ `settings['subagent'].stallNotifyMs`（缺省 15 分钟；0 = 关闭）→ 直投 lead 一次「疑似停滞」通知（origin job + steer；按最近步时刻去重，恢复步进即重新武装）——不 nudge 不重派，决定权在 lead；`subagents({active:true})` 只列在飞 | ☑ cr-2004 |
| 工具面 | **按生命周期拆四**（cr-1965）：`spawn_subagent`（派活：task / brief / executor / tools / system / model / name / wait_time；cr-1969 去 target）/ `send_subagent`（续聊 message + 代答 answers——同属向该子投递一条消息）/ `subagents`（查询面：无 id 列清单〔query / all / sessions〕，有 id 且 timeout_s > 0 短超时取终稿，否则零等待快照）/ `stop_subagent`（停止；delete=true 收割归档）；旧名 `subagent` 不留别名（保留字表留名防抢注）。`tools` 词法与 AgentConfig.rows 同：行 id ∨ 工具名并列、`{include}` / `{exclude}` / 并用——exclude 在 spawn 时就地求值（被触及的行展开为剩余工具名、未触及行保留行 id），快照 `tools` 恒为展开后的 string[]（不承载减法形态，无持久形态迁移）；行 id → 工具名加减法单源 = conversation `faceOfConfig`（include / exclude 两表各自展开后做差，{exclude} 单独出现 = 调用方持全集）。**子的工具调用模式恒随父生效模式**（cr-1920 继承路径 → cr-2011 任何 tools 形态）：快照 `toolMode` 固化父的会话覆盖 ?? Agent 档（核心三词），授予清单只收窄 SDK 投影——模式是父的形态属性，与 tools 怎么给无关（此前点名清单 / 角色 tools 走 Agent 档：程序化会话派出的角色子没有 run_code）；空授予（`tools: []` 纯推理子）固化 `tc-none`——入口不吃行集收窄，不固化则 tc-programmatic 下空面仍合成 run_code 入口。完成回执头 `[子 Agent <name · uuid> <收束态>]`（cr-2011：身份取快照 name + 会话 uuid，收束态按 RUN_FINISH_LABEL——error / 中断不再写成「完成」）。**投递载体 submit 不吃点名清单**（cr-2012）：任务会话 deliverable 按身份派生 via submit、首信【回传约定】无条件要求经 submit 交付——include 路径（角色 tools / 显式 tools）求解后自动补授予：授予非空 ∧ 父装 submit 行 ∧ 未 exclude（`exclude: ['submit']` = 明确不要；`tools: []` 纯推理子不补），继承面本含载体行 id 不重复；不进 filtered 回报、不另发 note（规则写进 tools 参数描述）。载体缺席（carrier-absent）自此只剩三种成因：纯推理子 / 显式 exclude / Agent 未装 submit 行——回执标注按此列成因 | ☑ cr-1965 · cr-2011 · cr-2012 |
| 执行者角色 | **Agent 自生长的角色模板**（cr-1968）：`files/<agentId>/executors/<name>.md`（YAML frontmatter name / description / tools? / model? / skills?〔只存不用〕+ 正文 = system prompt；纯库 ac-executor-core 解析 / 校验 / 扫描）。`define_executor`（同名直接覆盖——清单在场时覆盖是 Agent 自主行为，无确认门）/ `forget_executor`（在飞任务不受影响——快照已就地求值）；`spawn_subagent(executor:)`（executor = 怎么当，同壳任务模板——与 target 的互斥随 target 退役消失），角色为底、显式 system / tools / model / name 完全替代（tools 替代但仍 ⊆ 父面），角色 tools 在 spawn 时经 filterSpawnTools 求值成 string[] 落快照。可见性 = loop/before-run 目录指纹注入 `<available_executors>`（ac-skill cr-1249 同构：注入块指纹变化才落 context 行——正文 / 非首行描述改了不重注，per-agent×会话锚 `executors/.anchors.json`，回放无同字节行即重注）；EXECUTORS 段（384）恒空只占段位——清单不进静态 system。无出厂角色 | ☑ cr-1968 |
| B 发起 A 的任务 session | **spawn target 形态已退役**（cr-1969）：向既有 Agent 派任务统一经 `send_agent`（它以自己的身份服务、可 wait 等回执、可续聊——开的是 pair 会话不是任务会话）；需按自己的人设 / 工具面塑形临时执行者才用 `spawn_subagent`（只派同壳子 Agent）。`'task'` 会话身份**此后无写方**（inbound dispatch 开的会话身份是 `'inbound'`，不是 `'task'`）——词表保留为**存量只读词**：盘上快照仍可能写它，读面照常认、不归一；清单「我服务的」分向随之退役（cr-1369 B5 双向 → 单向） | ☑ cr-1969 |
| 任务会话清单分向 | 壳侧 `listSessions()` 单向（cr-1969：我发起的——「我服务的」随 target 退役；`subagents({sessions:true})` 读它）+ `subagents/list` 聚合（宿主，存量 meta/sessions 只读）+ `SubBoardEntry.kind`（前端） | ☑ cr-1369 → cr-1969 |

**零迁移声明**（cr-1361 原文，cr-1370 修订）：**该声明在实施中被部分超越**——七批落地（cr-1364~1370）产生了实质代码改动：子会话键由 pairKey 换 uuid（B1）、任务 session 与 `session.register` 登记面（B4）、清单双向分向（B5）、回信归位（B6）。仍成立的部分：children 目录物理布局、singles 名册、行集与工具面**未重构**；存量 pairKey 会话目录**不做物理迁移**（B1 用 mtime 回落续用，§五 #5「存量 children 域只读历史」）。

## 5. 合法的不对称残留

结构对偶成立，但三处不对称是权限事实的合法投影，显式声明而非默默存在：

| # | 不对称 | 依据 |
|---|---|---|
| 1 | 塑形面单向：agent 发起方可带 system/tools 塑形服务方，user 端点不可 | 发起方是运营者配置的智能、user 不是——权限不对称，非结构不对称 |
| 2 | 回投方向恒发起方持有：服务方不选择回投对象 | 回投权 = 发起权的对偶；结构上防跨源误发（cr-710 防幽灵语义同一根源） |
| 3 | timer / source 不是端点 | 会话内触发源（唤醒信投递），无应答能力、不开 session。守此界防「端点」稀释成「一切消息来源」 |

## 6. 升级代价与新增裁决

### 6.1 递归闸：从机制不可能到策略 fail-closed

现状：filterSpawnTools 拒 subagent 行 → 子行集无 spawn → 递归在结构上死透（cr-762 防子孙无限增长的副产品）。端点模型天然开放 A→B→C→A 回环——递归从**不可能**降级为**需治理**。裁决：

~- 词级闸现状保留（它是授权投影的组成部分，行为不变）。~
~- 「B 发起 A」（§6.2）开放前必须立显式闸：发起链端点查重（链上出现重复端点即拒）+ 深度上限；缺省禁递归、配置显式开放——fail-closed 在策略层重建。~
- 不提前建闸：为不存在的形态建闸属 speculation（写完即精简原则）。

**cr-1969 落地（2026-12-23）**：词级闸（cr-762 恒拒 subagent 行）撤销——它让 maxDepth 策略闸对同壳形态形同虚设（闸此前只装在 target 路径，cr-1379 改道乙后同壳路径从未过闸；子面无 spawn_subagent，缺省 1 之外的任何配置都是死配置）。闸移至同壳 spawnInProcess 入口：链 = 本会话 session.json `origin='subagent'` + `replyConversation` 逐级上溯到非 subagent 会话，深度 = 链上 subagent 会话数；depth ≥ maxDepth 即拒（工具面 ok:false、服务面 throw）。端点查重不再需要——同壳形态 Agent 恒等，有限深度即有限链，环由上溯 guard 兜底。GUIDELINES_SUBAGENT 段按同一深度算法出文案（到底 → 替换为「不可再派」；未到底 → 层数提示）；程序化模式的 SDK 版提示段是静态串，不感知深度（已知边界——闸仍拒）。并发闸（cr-1963）按发起 Agent 计在飞，子孙共享上限。

### 6.2 B 发起 A：恒新 session，与 pair 不混桶

> **cr-1969 取代**：spawn 泛化对偶（下文「spawn target 可选」一段）已退役——向既有 Agent 开任务会话统一经 send_agent；本节保留为历史裁决记录，§4 表「B 发起 A」行为现行口径。

agent→agent 现仅有 send_agent（pair 桶 = 长关系通道，续聊语义）。统一律下的操作分工：

| 操作 | user 端点对偶 | 归宿 |
|---|---|---|
| send_agent 续聊 | 继续对话 | pair 桶（长关系通道；前缀稳定是长期资产） |
| 发起 A 的新任务 session | 开新对话 | 恒新 session，**uuid 实例键**（cr-1360 裁决：与 singles 同源——发起方铸造 uuid 随信封携带，A 壳 `sessions/<uuid>/`；不进 pairKey——混长短期语义破坏 S4 前缀稳定；singles 判词单源 `isSingleSessionId` 统一三态键） |

spawn 物化子 = 服务方无既有身份时的退化形态（发起方铸造身份 + 开 session）；B 发起 A = 服务方已有身份、只开 session。同一语义的两种实例化路径。**spawn 泛化对偶（cr-1360）**：spawn target 可选（既有 Agent / 预设如 `__standard__` / 缺省新铸）——预设是注册表数据，作 target = 用预设定义塑形 + 开 uuid 短 session，与「user 端点开新会话选预设」严格对偶；身份铸造仅在 target 缺席时发生。

### 6.3 对下游的承诺

inbound 通道行将表述为「user 端点的网络外延」，Router = 普通双身份 Agent（user 端点的服务方 + agent 端点的发起方）——inbound 设计不再承载任何会话机制概念。见 [inbound-channel-plan.md](../platform/inbound-channel-plan.md) 后续演进批。

## 7. 实施阶梯

| 批 | 内容 | 测试标准 | 验证目标 |
|---|---|---|---|
| P0 | 本文档（概念收口，零代码） | — | 统一律成文，三种会话词汇一条心智模型 |
| P1 | （需求驱动）显式递归闸：发起链端点查重 + 深度上限 | 环链负例单测（A→B→A 拒绝；配置开放后放行且可审计） | 回环在策略层死透 |
| P2 | （需求驱动）B 发起 A 任务 session 键形 | 随首个消费方（inbound Router / agent 互操作）e2e | 任务桶与 pair 桶不串扰，前缀稳定不破 |

P0 即本文。P1/P2 均由 §6.2 开放的消费方驱动，不提前动工。

## 8. 开放决策点

| # | 问题 | 倾向 |
|---|---|---|
| 1 | ~~B 发起 A 的任务桶键形~~ | ☑ cr-1360 已裁：uuid 实例键（发起方铸造、随信封携带、A 壳 sessions/ 落桶；不进 pairKey） |
| 2 | 任务 session 的跨方可发现性（WebUI 一等同列 / 仅发起方面板） | 与 inbound 的会话沉淀需求联动裁决 |
| 3 | 塑形面 system 的继承语义（整体覆盖 vs 增量段） | **已裁决（cr-1363 用户拍板 / cr-1368 落地 / cr-1371 收口记档）**：两条路径统一为**整体覆盖**——① target 路径 = per-session 覆写落 `sessions/<uuid>/session.json` 的 `system`，run 装配时**替换 CALLER 前缀段**并经 `request.meta.systemOverride` **静音 PERSONA 段**（完全接管人格）；② 铸子路径 = 写子 `config.system`（传入即完全接管、不继承父 persona——`spawnChildConfigOf` 现状不变）。两路径「覆盖」语义已对齐：**都不是增量段**。cr-1351 的 SUBAGENT_CONTEXT 段不受影响（身份语境与人格分离，两种形态都注入） |
| 4 | **subagent 的本体是身份还是会话**（cr-1375 用户发现：子壳 boot 硬依赖 AgentConfig → 物化注册表身份 → 名册 `[parent,sub-xxx]`，与 §2「subagent = agent 端点短 session」冲突）| **已裁决（cr-1375 立项 / cr-1379 改道乙，用户拍板）**：短任务 = **父壳内的 uuid 会话 + 一次 run**，身份铸造与子壳进程一并退役——乙 = target 形态退化到目标为自己，两种形态自此对称。名册 `[C,C]`（uuid 形）/ `C~C` 自会话（pair 形）由键形承载区分；委派方账本落 `delegations/<uuid>/`，`sessions/` 恒为被委派方视角。R-5「owner 失活子存活」放弃（与 target 对称）。实施计划 [subagent-in-process-plan.md](subagent-in-process-plan.md)；隔离损失四维分析见其 §1.4 |

已裁决项：统一律本身（§2）；对偶重释零迁移（§4）；回投方向恒发起方（§5.2）；递归闸缺省禁、显式开放（§6.1）；任务 session 恒新不进 pair 桶 + uuid 实例键统一 + spawn target 对偶（§6.2，cr-1360）。
