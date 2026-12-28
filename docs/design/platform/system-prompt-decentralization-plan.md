# system prompt 去中心化（cr-881，2026-11-03）

> 性质：域深设计（实施裁决存档）——PromptSection 注册制取代集中式 ac-system-prompt 包：机制契约、三层 seam 退役分析、段位分配表（§3 为现行段落归属真源）。
> 状态：已实施待归档（cr-881 实施；后继演进见 cr-944——§1 机制升级为动态注册；§3 段表随 cr-2131 / cr-2133 更新）· cr-881 2026-11-03。
> 读者：查找某段提示词的归属行包、或理解 before-run 三档语义的人。
>
> 用户裁决（2026-11-03 会话）：① override 语义废弃；② 专业客观 → 新包 ac-conduct；
> ③ 产出物引用 → 新包 ac-artifacts；④ 块序无需语义排序（注册序），但随后升级为：
> 学习 dsh 引入显式有序机制；⑤ settings['system-prompt'] 域废弃，存量转写 AGENTS.md；
> ⑥ 章节标题（## 系统环境 等）随拆散退役。
>
> cr-944 增补（2026-11-08，`prompt-section-ecosystem-fix.md` 为新事实源）：
> §1 机制升级——SECTION_ORDER 从注册闸门降级为核心惯例表；name 开放任意非空串、
> order 自报 [0,900)（CONVERSATION/DATETIME 保留名 + 900+ 动态区核心保留）；
> §3 表新增 sap-adt-guide@500（ac-sap-adt，原 before-run append hack 退役）；
> GUIDELINES_TIMER 去 notSingle 门（singles 亦注入，远程段 cr-944 C）；
> 段位重排（判据 v2）：TERMINOLOGY 250→122（词汇聚簇）、PTC_SDK 150→450
> （参考材料让出认知链框架位）、REFERENCE_AGENT/SESSION 111/112→114/118（留缝）。
>
> cr-1658 增补（2026-12-08）：DATETIME 段随 cr-1182（2026-11-21）退役——日期行改 before-run
> 消息流注入（SKILLS 同构），§3 表该行标退役；900+ 动态区仅余 CONVERSATION 保留名。
>
> cr-1865 增补（2026-12-19）：环境域补全——新增 ENV_PLATFORM@205（[平台环境]，ac-agent-loop
> 静态段）；ENV_WORKDIR 复活（[工作目录] 段随 ac-workspace 行 cr-955 退役后无注册方——注册方改
> ac-shell-conversation，正文 = 工作目录 / Agent 私有工作区 / 路径穿透白名单，工作区事实源
> ctx.workspace 垫片 use-time 软取；挂载变化由 ④ 通知升 ③ 重算并补发 #5 句）；GUIDELINES_ARTIFACTS
> 补图片内嵌展示引导（markdown 图片语法 + 前端路径词表）。
>
> cr-2030 增补（2026-12-26）：ac-artifacts 退役删除——GUIDELINES_ARTIFACTS 段随包撤（用户裁决：
> 骨架 / 三模板 / 具名 Agent 菜单从未装它，事实上从未进入真实 run；业界 harness 普遍由宿主从工具
> 调用派生产出物而非提示规则）；WebUI <file path> 标签渲染器（useMarkdown parseFileTags）同步退役。

## 1. 机制：PromptSection 注册制（dsh 适配版）

- 新契约住 `packages/ac-agent-loop/src/sections.ts`（ owning 包 = 组装方 ac-agent-loop）：
  - `SectionContribution { name, order, text }`——name 唯一（同层重复注册抛错）；
    text 为静态串或 per-run provider `(req) => string`，空串不贡献。
  - `SECTION_ORDER` 具名分配表（数值单源在本包，贡献方不写裸数字）；
    `sectionOrder(name)` 解析，未知名抛错。
  - 组装在 `run()` 入口（原三档 seam 位置）：`assembleSystemPrompt(ctx, req)`，
    按 (order, name) 升序 join，`request.system` 初始值作 order -1 前缀段。
  - 注册 API：`ctx.??` —— 见 sections.ts 实际导出（registry 住 agent-loop 服务实例，
    与 agentLoop 同 fiber 归属）。
- KV cache：静态段低 order、会话动态段高 order 收尾，排序确定性 = 字节确定性。
- 不引入的 dsh 部分：complete 排他段（= override，已废弃）、{{variable}} 插值、
  PromptContext 快照化、tool schema 组装（走 ctx.tools，正交）。

## 2. 三层 seam 退役分析（cr-881 裁决）

| 档位 | 住户 | 处置 |
|---|---|---|
| before-run-first | 零住户（对称预留词汇） | 删除事件 |
| before-run-last | 对话信息块 + 日期行 | 迁 section（CONVERSATION/DATETIME 两档）后删除事件 |
| before-run（主档） | 混合 | **保留但改义**：通用 run 边界拦截（veto/预算/messages 改写/懒准备），不再承载提示词装配语义 |

随之拆除的收敛式 hack：尾档 prepend/push 收敛、persona 头部前置、
ac-skill [引用约定] 词形锚点插入（insertSkillsBlock）。

## 3. 段位分配表（SECTION_ORDER 真源，见 sections.ts）

| 具名 | 段 | 贡献方 |
|---|---|---|
| CALLER | request.system 初始值前缀 | 调用方 |
| PERSONA | <persona> 块 | ac-persona |
| MEMORY | 记忆静态指引 | ac-memory |
| SKILLS | ~~<available_skills>~~（cr-1249 退役——before-run 指纹注入，datetime/env-pulse 同构） | ac-skill |
| REFERENCE_FS | [引用约定] @路径 | ac-fs-tools |
| REFERENCE_AGENT | @名称引用 | ac-collab-tools |
| REFERENCE_SESSION | #会话引用（会话标题锚点教学） | 无 owner——read_history/grep_history 工具描述曾自带，两工具随 session-query 行退役 cr-2031；无独立注入段，位保留给未来 owner |
| PTC_SDK | run_code SDK 投影段 | ac-run-code |
| ENV_WORKDIR | [工作目录] + [Agent 私有工作区] + [路径穿透白名单] | ac-shell-conversation（cr-1865 复活——原 ac-workspace 行 cr-955 退役后无注册方；事实源 = ctx.workspace 垫片，use-time 软取；挂载变化 → 段正文变 → ③ 重算） |
| ENV_PLATFORM | [平台环境]（205） | ac-agent-loop（cr-1865 静态串——平台运行时本体，无更小 owner 行） |
| ~~ENV_HOST~~ / ENV_APPROVAL / ENV_MODEL | ~~[宿主环境]~~（cr-2131 并入 GUIDELINES_SHELL，210 位留空不回收）/ [审批档位] / [模型能力] | ac-permission-gate（ENV_APPROVAL@215，cr-2039——本会话生效的审批档位 / 裁决层 / 人可达，按会话现算：档位走门同一裁决链 onAskOf〔子任务 / 入向臂读会话快照〕、可达按会话身份 + 键形；门控 = 面内有受门管辖的工具〔risk / needPermission〕，路径轴事实只在受沙箱约束的文件·命令工具在场时给、引 ENV_WORKDIR 段名；档位变 → 指纹 approval 键变 → ④ 通知行携带新正文——段不计 sectionTexts、不 ③ 重算，cr-2133）/ ac-agent-loop（ENV_MODEL——ac-llm inject 会与 agent-loop inject ['llm'] 成环；visionOf use-time 软取） |
| TERMINOLOGY | 术语约定 | ac-collab-tools |
| GROUP_CONTRACT | 群聊行为契约（群名 + 回复走 send_group；会话动态） | ac-collab-tools |
| GUIDELINES_FS / SHELL / JOBS / WEB / COLLAB / TIMER / ASK / SUBAGENT / GOAL / TODO / SECURITY | 指引条目 | ac-agent-loop（GUIDELINES_SECURITY@331，cr-2131——静态常驻不按工具门控：外部不可信数据 + 密钥保护）/ ac-fs-tools（GUIDELINES_SANDBOX@305 cr-2038 成段、cr-2039 改环境事实段 ENV_APPROVAL@215——段是「当前档位」事实不是机制指引）/ ac-shell-tools（SHELL+JOBS——jobs 指引主体是后台命令生命周期，job 工具是 shell 伴生面）/ ac-web-tools / ac-collab-tools / **TIMER 遗留**（见 §6）/ ac-ask-questions / ac-shell-subagent / ac-goal / ac-todo（GUIDELINES_ISSUE 已随 issue-tools 退役 cr-1793；GUIDELINES_ARTIFACTS 已随 ac-artifacts 退役 cr-2030） |
| CONDUCT | 专业客观 | ac-conduct |
| CONVERSATION | 对话信息块 | ac-conversation |
| DATETIME | ~~日期行（绝对收尾）~~（cr-1182 退役——before-run 消息流注入，SKILLS 同构；位号不回收） | ac-datetime |

## 4. 归属与废弃明细

- settings['system-prompt'] 域整体废弃（enabled/guidelines/systemEnv/conversationPartner/
  override）。存量差异层转写各 Agent AGENTS.md（人设层承载）。
- 术语约定块随协作指引并入 ac-collab-tools（形态门控：非 singles）。
- ac-system-prompt 包退役：row-catalog 摘行；其测试随段迁散或删除。
- 章节标题（## 系统环境 / ## 指引 / ## 术语约定 / ## 对话信息）退役，行级标签自足。

## 6. 遗留项

- **GUIDELINES_TIMER（主动安排）**：宿主 timers 行不能注册（agentLoop 住壳进程——宿主行集
  无 agent-loop 行，inject 即 PENDING；跨进程注册到不了壳 prompt；且出厂壳无 timer 工具注册面，
  cr-883 同因回退）。指引暂时退役（timer 工具描述已载 action=set 语义），待 shell 侧 timer 工具
  行落地时由其 owner 注册。

## 5. 实施与验证

顺序：契约层 → 尾档住户 → 主档 prompt 住户 → 环境块 → 指引条目 → 新包 →
对话信息块 → ac-system-prompt 退役 → preview 适配 → 测试。
验证：pnpm typecheck && pnpm test:unit && pnpm check:deps + 动行集 pnpm test 全量 +
迁移前后 system 全文快照 diff（允许差异：章节标题退役、段间分隔统一）。