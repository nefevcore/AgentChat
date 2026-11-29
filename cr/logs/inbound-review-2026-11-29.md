# 入向通道大任务 CR 审查包（2026-11-29 · cr-1437~1456）

> 本文档为新会话审查交接材料：一天内「真机联调 → 能力面 → 稳健性」三个阶段共 20 个 CR。按主题分组给出每条的定位、关键提交与审查关注点。

## 任务总览

入向通道（外部 IM → 宿主 → 判定 Agent → worker → 回发）从「勉强能通」到「结构完整」。数据：配对表 43 条闭环、判定卷 58 message 行、5 个大任务经 QQ 投递至 creator 会话并全部回发。

## 第一阶段：真机联调缺陷修复（cr-1437~1449，上午~午后）

| CR | 一句话 | 关键提交 | 审查关注点 |
|---|---|---|---|---
| cr-1437 | 前台会话契约：reception 真身恒在 reception/sessions/<uuid>（重定向表只增不改）+ receptionTools 能力面固化 + 快照 toolMode 修复 | adf52e2a / 590a4843 / 5c5bfe2c | 重定向表单源 vs 布局根兜底的一致性；snapshot tools 首见固化语义（后来 cr-1453 加了 toolsOverride 修正） |
| cr-1438 | 双端账本显式注册（三态记账模型：对等/委托/通道）+ run_code 子调用 meta 透传 | 46a2a5d7 / 2bba3164 / 58130675 | ExternalLedgerWriter 参数属性语法坑（--experimental-strip-types 不支持）；meta 透传链是否完整 |
| cr-1439 | dispatch 显式回程 replyTo=判定者 + replyConversation=判定会话 | 053ce202 | 与 cr-1440 的关系（commit 引用误号——cr-1436 是占位条目说明此事） |
| cr-1440 | 同上（实际落点） | 053ce202 | 广播抑制的对照设计（用户裁决：显式回程 > broadcast） |
| cr-1441 | 判定投递信封 broadcast:true 抑制 postReply 回 host | cd17b51f | 僵尸信封根因链（cr-1446 完整收口） |
| cr-1442 | steer 并入传 mergedInto（孤儿 pending 修） | ab759e9e | 与 cr-1439/1440 的 commit 引用交叉（台账批次 d05aab1f） |
| cr-1443 | 通道端账记账全文（此前只记首行） | 84bc31f7 | 与 cr-1449（逐片记账）连续演进 |
| cr-1444 | 判定输入：pending 过滤判定会话自身 + 终稿输出须知 | a39f7d34 | 「不暴露内部细节」的执行面 |
| cr-1445 | QQ msg_seq 按 msg_id 递增（平台 (msg_id,msg_seq) 去重） | d1ffa1ad | 平台限频契约；QQ 5 条被动上限的边界 |
| cr-1446 | DSML 三重防线 + 清 6 封 to=host 僵尸信封 | ad22a20f | isToolMarkupText 的判定边界（只认前缀）；保留字端点不拉起 |
| cr-1447 | 通道端账结构化（delivered/payload，弃 [入]/[出→] 前缀） | 396faafe | LedgerRow 既有字段词表的复用（用户纠偏的教训） |
| cr-1448 | 分派工作区挂靠（dispatch workspace 参数 + session.register workspaceId + workspacesOf 单源） | 5f7c2d21 / 8302ecfc | 与壳侧 conversationWorkspaceRoot 的闭环；workspaceMenu 白名单语义 |
| cr-1449 | 出向账逐片记账（payload{part,parts,fullLength}） | 55d0882f | 平台 5 条上限按片计的审计需求 |

## 第二阶段：长输出与判定者能力（cr-1450~1453，午后）

| CR | 一句话 | 关键提交 | 审查关注点 |
| cr-1450 | digest 摘要出口（dispatch{digest:true} → 终稿回判定会话产 ≤300 字摘要） | 69edcccb / df306182 | 设计裁决：事前约束（手册）为主、digest 降级为兜底（用户方案） |
| cr-1451 | 判定会话挂靠工作区 + 手册 skill 跟工作区走 + load_skill 链三修 | 4ef47332 / 041f65c1 / 26966b2a / 960fd9d9 | ①存量挂靠的装配时序坑（runtimes 未 set）②load_skill 直调注入链（runCodeSubcall 门）③**壳换代语义**：restart_host 不重拉活壳（接管复用）——运维关键事实 |
| cr-1452 | digest 链查漏：超时兜底直发原文（防丢结果）+ 信封 broadcast/tools 固化 + 孤儿函数清理 | d6777de2 | 兜底文案与原文直发的取舍 |
| cr-1453 | 判定者能力面补全：读面四工具（read_conversation/search_history/dispatch_status/workspace_stat）+ memory_write/grep + 名册忙闲 + 入站内容指纹幂等 + toolsOverride | 77b0fc2f / 243bc7d2 | **执行面明确不给**（外部触发路径权限放大）；D10 域收敛与跨域读的张力；conversations 两段式扫描 860MB→157ms |

## 第三阶段：稳健性（cr-1454~1456，傍晚）

| CR | 一句话 | 关键提交 | 审查关注点 |
| cr-1454 | 时序标注：三时刻（平台接收/首次受理/本次投递）+ 时区单源 + pending 绝对时刻 | 4eedfe25 | 时区不用进程本地 TZ；真机实测 2 秒差已可见 |
| cr-1455 | 合并投递：1.2s 窗（用户裁决保持全局）+ 上限 5 + 逐条 requestId/时间戳 + 批次收口 batchClosed | 841b5af9 | **真机零样本**（至今无连发触发）；「首条立即投」方案被用户否决（裁决记录在 cr-1456） |
| cr-1456 | 缓冲持久性：正文先落盘（inbound-buffer.json）→ 投递成功才出盘 → recoverBuffers 重投（去重判据=已绑 run 跳过） | f213183e / 63e6c894 | SIGKILL 实验实证不丢不重（experiments/cr1456 可复现）；「先出盘再投」是我自己造的第二洞（先修出洞再修顺序——审查时值得看演进过程） |

## 横切关注点（审查建议入口）

1. **权限边界**：判定者 11 工具（读面 9 / 记忆写 1 / 回执 2），执行面 0。WORK_ROWS 低权判据未被削弱。入口：`packages/ac-inbound-row/src/service.ts` DEFAULT_RECEPTION_TOOLS + §7.3 文档。
2. **持久化面**：inbound-pairings.json / inbound-buffer.json / session-redirects.json / reception 卷，均为宿主 owning。崩溃语义矩阵在文档 §9.6。
3. **平台契约**：QQ msg_seq / 5 条被动上限 / 4.2 分钟窗口（超窗转主动）。入口：ac-im-qqbot/src/index.ts。
4. **文档**：docs/design/platform/inbound-enablement.md §7（能力面）§8（时序）§9（合并+持久性）；手册 workspace/home/reception-workspace/skills/reception-handbook/SKILL.md。
5. **已知未验证**：cr-1455 合并正文真机形态 / batchClosed 收口（需用户连发）。
6. **环境性红灯**（非本任务代码问题）：ac-llm-pool hidden 切换用例在本机 DNS 故障时超时（15s）；timers-row 与 e2e-user 偶发并发时序，单跑均绿。

## 台账与提交

- CR 索引：cr/cr-log.md（1437~1456 条目齐全，check 通过 1456 条悬空 0）
- 详情文件：cr/logs/cr-1456.md（另有 cr-1317 等历史条目与本任务无关）
- 提交链：0e8086e1（P1~P4 落地）→ adf52e2a（1437）→ … → f213183e（1456），共 37 个提交
- 实验脚本：packages/ac-inbound-row/experiments/cr1456/（SIGKILL 可复现）
