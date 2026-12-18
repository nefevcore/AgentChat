# docs/design/archive —— 收官过程档案

> 性质：归档目录索引（内容冻结原样，只读——决策轨迹与踩坑实录，含被后续里程碑取代的裁决）。
> 状态：现行 · cr-1008 2026-11-11 按域分子目录重组（原扁平布局）；归档三去向与命名规约见 [../../doc-conventions.md](../../doc-conventions.md) §三。
> 读者：动手前查**现行事实源**（docs/design/<域>/）而非本目录；只有追溯「当初为什么这么定」时才进这里。

## 归档纪律

1. **内容冻结**——归档档不随代码演进更新，不改原文、不按档案行号对拍当前代码。
2. **按域分目录**（cr-1008 起）：`assembly/` `session/` `webui/` `plugin/` `llm/` `ops/` `platform/` `meta/`——与 `docs/design/` 现行域同构。
3. **归档判据**：计划/评审/交接/对账类文档，实施已完成且验收全绿 → 移入本目录；域深设计与裁决簿永不归档。
4. **三去向**：有复用价值 → 本目录；整体过时无价值 → 仓库外归档根（`Note\AgentChat\docs-archived-<日期>\`）；内容已被他档吸收 → 删除并在吸收档记来源。
5. `scripts/` 存归档期验证脚本（与对应里程碑档案同批退役），保留供追溯，不纳入构建。

## 索引

| 域 | 篇数 | 代表档案 |
|---|---|---|
| [assembly/](assembly/) | 10 | `per-agent-instance-architecture.html`（per-Agent 实例架构终稿图）、`host-generation-takeover.md`（宿主换代接管）、`host-shell-read-face-audit.md`（读面审计）、`shell-orphan-process-postmortem.md`（孤儿进程复盘）、`agent-assembly.md`（差量求值装配，已被 menu-assembly.md 取代）、`menu-assembly-handoff.md`（菜单代数交接）、`tool-source-unification-plan.md`（工具源统一）——后三件 cr-1467 归档 |
| [session/](session/) | 30 | `message-pipeline-analysis.md` + `message-pipeline-graph.html`（消息管线全景）、`session-event-log-unification-plan.md`（事件日志统一）、`live-pipeline-event-projection-plan.md`（直播管线 B 案）、`security-access-tier-plan.md`（安全档位）、`endpoint-session-unification-plan.md` + `-rollout.md`（端点会话统一：subagent 特化消解七批实施，cr-1359~1374——统一律现行档在 `../session/endpoint-session-model.md`）、`access-retirement-plan.md` / `conv-scope-plan.md` / `permission-gate-plan.md` / `unread-counter-plan.md` 等已实施篇目——cr-1467 批 7 件、`run-state-conversation-buckets-plan.md`（run 生命周期收口与 runState 分桶实施计划——A–F 六批实施完毕，cr-1615 归档；设计正本见 `../session/run-state-conversation-buckets.md`） |
| [webui/](webui/) | 20 | `m27-webui-slot-refactor-plan.md`（槽位重构）、`webui-v3` 前身系列、`ui-plugin-selfhost.md`（自持产物，已被 v3 取代）、`open-with-app-plan.md`（打开方式）、`webui-v3-row-reload-report.md`（v3 行热重载调研——就地重物化从未成立，cr-1844 裁决整页重 boot 后归档） |
| [plugin/](plugin/) | 5 | **`plugin-architecture-v2.md`（v2.1 实施规范，已被 cr-1006 新稿取代——查现行规范请到 `../plugin/plugin-architecture.md`）**、`plugin-face-unification-plan.md`、`plugin-dev-skill-plan.md`、`preset-identity-convergence-plan.md`、`plugin-dev-paradigm-plan.md` |
| [llm/](llm/) | 3 | `llm-protocol-extensibility.md`（协议扩展性）、`llm-provider-model-plan.md`（提供商模型）、`cloud-provider-api-key-adoption.md`（云部署 key 化） |
| [ops/](ops/) | 5 | `edit-tool-incident-report.md`（编辑工具 P0 事故）、`release-ci-postmortem-0814.md`（首发翻车）、`run-code-hardening-backlog.md` |
| [platform/](platform/) | 36 md + 2 html | `superagent-master-plan.md` + `superagent-increment-plan.md`（super-agent 双计划，Router 层被 inbound 前台覆盖后由 `../platform/superagent-architecture.md` 取代——cr-1568 归档、cr-1569 重写为域深设计）、`m31`–`m35` 移动端系列、`prompt-adjustment-plan.md` + `dsh-system-prompt-analysis.md` + `harness-prompts-survey.md`（提示词四轮调研与实施）、`browser-cdp-plan.md`、`memory-timeline-plan.md`、`relay-security-audit-*`、`track-readme-src-era.md`、`cr-703-followups.md`（重组收尾清单，开放项仅存 1.3/3.11/3.12——cr-1467 归档）、`mobile-handshake-sequence.html` / `mobile-link-diagram.html`（移动端旧图件，findings-E 判定过期——cr-1467 归档） |
| [meta/](meta/) | 0 | （无归档档；现行规约全在 `../meta/`） |
| [scripts/](scripts/) | 20 | m31/m32/m35 验证脚本、relay-e2e、迁移脚本（`migrate-*`） |

> 逐个文件的完整清单见各域目录（本表只列代表档，不维护逐档说明——那是各域 README 的职责，当前按需检索用 `git log --follow <路径>`）。

## 历史沿革

- 2026-09-18（M30 收官）：归档策略建立，里程碑过程文档移入本目录。
- 2026-10-01（cr-79）：根目录完结批次收编。
- 2026-11-11（cr-1008）：全档按域分子目录重组（扁平 65 篇 → 8 域）；索引表精简为代表档指针。
- 2026-11-29（cr-1467）：文档事实整理批——14 件按收官判据归档（session 7 / assembly 3 / webui 1 / platform 1 + 2 图件），全仓引用同步；审计依据存 `sandbox/doc-audit-*.md`。
- 2026-11-30（cr-1478）：presence-aware-scheduling.md 及其草案归档——本体重定位（在场度 → 用户日程），正本见 `../platform/schedule-domain.md`。
- 2026-12-03（cr-1568 / cr-1569）：superagent 双计划归档——Router 层已由 inbound 前台（reception）落地；概念正本见 `../platform/superagent-architecture.md`（域深设计，无后缀）。
- 2026-12-06（cr-1615）：run-state-conversation-buckets-plan.md 归档——A–F 六批实施完毕（cr-1610 ~ cr-1614），设计正本见 `../session/run-state-conversation-buckets.md`。
- 2026-12-16（cr-1767）：inbound-persist-swallow-error-handoff.md 归档——交接已处置（inbound 两账落盘 rename 瞬时占用有界重试落地）；裁决与证据正本见 `cr/logs/cr-1767.md`。
