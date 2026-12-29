# AgentChat 文档中心

> 性质：仓库级文档索引与归属规则。
> 状态：现行 · cr-1008 2026-11-11 整理批完成（cr-1019 复核修复收口）——文档规范成文 + design/ 八域重组（65 篇落位、archive 按域分目录）、现行 43 篇头部 43/43 合规、md 链接与代码注释路径 0 死链、独立复核 P0×2/P1×10/P2×3 全修。
> 历史节点：2026-10-26 cr-703 单轨布局重组；2026-10-27 cr-726 全量审查批（12 篇归档）。

## 归属规则

| 位置 | 收什么 |
|------|--------|
| 仓库根 README.md | 根级布局与开发事实源：架构、仓库布局、命令、文档地图 |
| 本目录 docs/ | 仓库级文档：规范（doc-conventions.md）、发版手册（release.md）、索引（本文件） |
| docs/design/<域>/ | 设计档案现行档：域深设计、裁决簿、活跃计划/调研/审计（域划分见下表） |
| docs/design/archive/ | 收官过程档案——内容冻结原样，只读（cr-1008 起按域分目录，索引见 archive/README.md） |
| docs/cutover/ | preview 轨归档——只读历史，不再更新 |

## 文档规范

一切新文档落笔前先读 [doc-conventions.md](doc-conventions.md)（cr-1008 起）：kebab-case + 体裁后缀命名；头部三行（性质 / 状态 / 读者）；正文日期真实日历日 YYYY-MM-DD；移动文档全仓同步引用。

## design/ 域目录（整理批目标态）

| 域 | 收什么 | 代表档（批后落位） |
|---|---|---|
| assembly/ | 装配、行集、进程模型、数据根分层 | menu-assembly.md、host-shell-row-manifest.md、host-shell-decisions.md、data-root-layers.md、migration-chain-completeness.md、config-upgrade.md（agent-assembly.md 已归档——被 menu-assembly.md 取代，cr-1467） |
| session/ | 会话状态机、运行生命周期、信封投递、子 Agent、权限模型 | session-design.md、endpoint-session-model.md（统一律；实施计划与推进手册已于 cr-1374 归档至 archive/session/）、run-status-state-machine.md、permission-gate-handoff.md、conv-settings-conventions.md（会话键契约，§11 未读权威源已并入）、run-state-conversation-buckets.md（run 相位模型与 run-state 按会话分桶：等人归会话、看护按相位判定，cr-1609 成文、cr-1610~1615 实施——计划档已归档 archive/session/）、run-finish-vocabulary.md（run 收束词表与步级停因词表：循环结果 / 账本行 / 收束帧 / 任务账 / 前端同拼写；批 1 cr-1616 · 批 2 cr-1618 · 批 4 cr-1619 · 相邻撞名 cr-1620，交接档已归档 archive/session/）、approval-resume.md（审批等待点的中断语义与续跑：审批卡 = 可恢复检查点——等审批处 stop 即收束且卡片留存、批准到达唤起续跑 run 以回放步兑现〔步级：同一步多调用一条 assistant 消息整体回放〕、崩溃跨代、restart_shell 审批停点中断语义；cr-1643 已实施；调研报告已归档 archive/session/）、run-code-normalize.md（run_code 程序体处理链：词法归一 / 模块语法预检 / 擦除护栏 / 错误归因 / lib 运行时 / 返回面——判据、边界与代码映射点，cr-1652 成文）、run-origin-vocabulary-plan.md（run 成因缺省章退役与应答可达谓词：viewer→direct 词表、发信点显式 meta.origin、会话身份 sessionOrigin 独立透传、人可达谓词 humanReachOf 取代 respondersOf——门 / auto-title / 终稿打标改读；cr-1882 定稿〔撤回 cr-1877 的 Speaker 轴稿〕、cr-1889 三批实施完毕）——permission-gate-plan / conv-scope-plan / access-retirement-plan / subagent-recovery-matrix 等已实施篇目已归档（cr-1467） |
| webui/ | WebUI 装载模型、行/席、控件标准、UI 计划 | webui-v3.md、ui-rows-and-slots.md、webui-standard-controls.md |
| plugin/ | 插件体系规范与开发范式 | **plugin-architecture.md（现行规范，cr-1006）**、auth-registry-data-format.md |
| llm/ | 模型协议、连接池、提供商接入 | llm-pool-hardening-cr99.md |
| ops/ | 发版 CI、性能、事故复盘、安全 | release-ci-postmortem.md、perf-followups-2026-11-10.md |
| platform/ | 跨域横切：提示词机制、技能注入、信封锁协议、入向通道、远程接入、平台增量 | rpc-transitional-audit.md、remote-client-relay-plan.md、mobile-shell-bridge.md（移动壳桥版本化契约 + 协议分层/分片/多宿主/原生状态 + 通知直通 + 更新链路，cr-2146～2156）、skill-injection-and-storage-vocab.md、inbound-channel-plan.md（入向通道设计正本）、inbound-enablement.md（启用手册）、inbound-implementation-map.md（实现对照）、schedule-domain.md（用户日程域正本，cr-1478）、settings-layers.md（设置分层解析：会话→Agent→全局→缺省取值链的词汇 / 读取器契约，cr-1561）、alert-channel.md（内部告警通道设计正本：告警枢轴 → 入向通道 system 虚拟通道 → 判定者分派，cr-1984 / 2015）、superagent-architecture.md（super-agent 架构正本：判定中枢 + reception 任务账，cr-1569 / 1592）、superagent-tickets-plan.md（任务账实施计划，cr-1585 / 1592）、superagent-architecture.html（设计图解幻灯片，11 页，cr-1594 / 1625 对齐现码）、dispatch-session-contract.md（dispatch→会话链契约：会话先在 / origin+channel / 配对时序，cr-1596）、reception-web-entry-plan.md（前台会话入口 WebUI 开工计划：活动栏第四面板 / 前台树票行钻会话 / 入站与介入气泡 / 退役 aux 面板，cr-1878 立项；前置 run-origin-vocabulary-plan）、global-config-declaration.md（全局配置声明契约：实例级配置键的 owning 包自述 → 构建期聚合 → 设置「通用」节声明驱动渲染，附全仓普查与分流，cr-1684）、run-level-slots-and-row-placement.md（工具面归位正本：run 级槽位〔契约声明位 + loop 单点解释者——收束 / 挂起 / 注入 / 投影四轴〕与行集实现〔骨架 = 管道零工具面、能力 = 工具 + 指引 + 降级、机制 = 编排 + 载体 + 回退〕；消骨架例外 / 快照 flag / 执行守卫 / 硬编码名单等隐式特殊实现——cr-1925 成文、cr-1932 裁决采纳、cr-1928～1934 实施，吸收 cr-1921～1924 调研）、interactive-panel.md（交互式面板设计正本：durable-interaction 新 kind 的表单面板 P1 / 工具进度面板 P2-a / 多轮交互 P2-b / 自定义组件面板与反向调工具三级 P3，含 2026-12-27 业界对照〔MCP elicitation·Apps / AG-UI / AI SDK 6 / LangGraph / Adaptive Cards〕，cr-2115）、memory-timeline-v3.md（记忆时间线设计正本：条目四型 kind〔身份/规则/记录/状态〕+ 问题链 thread/links/observe/expect/summary〔含外部体系 id〕+ 索引式快照三段布局 + 状态限期 + 整理轮八动作，cr-2172） |
| meta/ | 文档与流程自身的规约、活清单 | epoch-marking-convention.md、cr-tool-v2.md、state-lifecycle-conventions.md、gap-backlog.md |

> 边界拿不准 → platform/；批内执行可微调落位，落位后本表同步。
>
> **当前存量**（2026-12-01 cr-1502 整理批校准，ls 实数）：现行 **69 篇 .md**（assembly 13 / session 16 / webui 11 / plugin 2 / llm 1 / ops 3 / platform 19 / meta 4；12-08 cr-1652 session +run-code-normalize、12-10 cr-1684 platform +global-config-declaration.md——其余域计数沿 12-03 校准值，12-08 ls 实数 session 20 / platform 21 / webui 12 与本表有漂移，待下次整理批校准）+ 归档 `archive/<域>/` 107 篇 .md + 5 图件 + scripts/ 验证脚本。12-03 增量：platform −superagent-master-plan / −superagent-increment-plan（cr-1568 归档）+superagent-architecture.md（cr-1569）；12-01 增量：platform +schedule-domain.md（cr-1478 方向重定位）与 inbound 系列更新；meta +state-lifecycle-conventions.md（cr-1481/1502——状态生命周期规约，判例表含 cr-1500 实战首例）。缓归档 3 篇沿用——`prompt-section-ecosystem-fix`（§8 判据表需先并入他档）、`single-system-prompt-materialization-plan`（§3/§4 需确认承载方）、`system-prompt-decentralization-plan`（§3 段落归属表是唯一索引），随提示词域一次收口。
>
> **文档地图**（逐档见各域目录；`archive/README.md` 是归档索引）：`assembly/` 行集与装配裁决、`session/` 会话与运行、`webui/` 前端装载、`plugin/` 插件体系、`llm/` 模型连接、`ops/` 运维复盘、`platform/` 跨域横切、`meta/` 文档自身规约。

## 批次进度板（cr-1008 · 2026-11-11 立）

| 批 | 范围 | 篇数 | 状态 |
|---|---|---|---|
| 0 | 全局：规范成文 + 本目录划分 + 全仓引用 interim 重指 00-ToRevise | — | ☑ 2026-11-11 |
| 1 | assembly/（装配·行集·进程·数据根） | 14 | ☑ cr-1009 |
| 2 | session/（会话·运行·信封·子 Agent） | 10 | ☑ cr-1010 |
| 3 | webui/（装载·行席·控件·UI 计划）；基座 webui.yml v4 + 生成器注释同步 + 重跑投影 | 11 | ☑ cr-1017 |
| 4 | plugin/ + llm/（插件体系·模型连接） | 9 | ☑ cr-1016 |
| 5 | ops/ + platform/（发版·性能·事故·提示词·调研·远程·平台增量） | 18 | ☑ cr-1018 |
| 6 | meta/（规约·活清单）+ archive/ 按域分目录 + 队列移除 + 全仓引用终指 + 根 README 文档地图刷新 + 归档裁决（21 篇已实施/已取代 → archive 域目录） | 3 | ☑ 2026-11-11 |

整理批已收官；后续维护按「维护规则」与 [doc-conventions.md](doc-conventions.md) 执行。本板保留全部批次记录（批内过程与验收基准），逐批 CR 为 cr-1009/1010/1017/1016/1018。

## 当前可用文档

| 文档 | 说明 |
|------|------|
| [doc-conventions.md](doc-conventions.md) | **文档规范**：命名、格式、归档纪律（整理批验收基准） |
| [../README.md](../README.md) | 根级事实源：架构、packages/+apps/ 布局、命令、文档地图 |
| [release.md](release.md) | npm 发版流程手册（OIDC / tag 驱动 CI） |
| [design/](design/) | 现行设计档案八域（64 篇，cr-1008 起按域组织、cr-1467 整理——逐域见上方「design/ 域目录」表） |
| [design/archive/](design/archive/) | 收官过程档案（冻结，批 6 起按域分目录） |
| [cutover/](cutover/) | preview 轨历史（只读） |
| [../CHANGELOG.md](../CHANGELOG.md) | 版本历史 |

## 维护规则

1. **文档只描述当前代码**。过时副本不留仓库内；old-track 口径一律归档到仓库外归档根或 docs/cutover/。
2. 新文档落笔前先读根 README.md、[doc-conventions.md](doc-conventions.md) 与 .dsh/skills/（agentchat-dev），以当前代码为准。
3. 域深设计/裁决直接落 docs/design/<域>/；正在推进的计划同域维护，不另建轨道目录。
4. 收官判据与归档三去向见规范 §三；域深设计与现行事实源**永不归档**，随代码演进维护。
5. preview 相关历史只进 docs/cutover/（冻结），不再作为现行口径引用。
6. 移动/改名文档 = git mv + 全仓引用同步（node cr/cr-git.mjs check 路径锁会提示未命中）。
