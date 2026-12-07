# 审批等待的行为调研（approval-wait-behavior-survey）

> 性质：调研报告——现代 agent harness 在「工具审批等待」上的行为对照：人工审批有无超时、中断（stop）时如何处理待批调用、进程死亡后续会话如何处理、批准作用域几档；为 [approval-resume.md](../../session/approval-resume.md) §六的裁决提供参照。
> 状态：已归档（裁决已采纳 2026-12-07——D7 步级续跑 / D8 先甲后乙 / D1–D4 复核见 approval-resume.md §六；甲已实施）· cr-1643 2026-12-07
> 读者：复核 approval-resume 裁决的人。证据抓取于 2026-12-07——这些产品迭代很快，结论有时效；闭源工具只有官方文档可依，开源工具的源码结论经 DeepWiki 取证、未逐行核对。

## 一、结论速查

1. **交互式 CLI 没有一家给人工审批设超时。** 无限等人是常态。唯一的例外是 Cline 的部分审批路径（5 / 10 分钟，超时按拒绝）。Claude Code 的做法是提示挂了约 6 秒后发一条通知 hook，而不是超时。
2. **但每一家都保证中断能结束等待。** Esc / Ctrl+C 的语义是取消这次调用（等于拒绝），run 随之中止。没有一家在用户 stop 之后还保留待批卡、等用户回头批准。
3. **待批请求都是进程内存态。** 进程死了审批就没了，续会话不会把待批提示恢复出来。对被打断的无结果调用有两派处理：合成一条「已中止 / 被取消，可能已部分执行，请核查」的工具结果交给模型（Gemini CLI、Codex）；把被中断的调用直接丢弃、让模型接着干（Claude Code，且默认不开）。
4. **「批准跨进程存活」出现在另一个族**——无头 / SDK 形态与 durable 框架。代表是 Claude Code 的 deferred tool：轮以 `stop_reason: "tool_deferred"` 结束，待批调用留在 transcript，无超时无重试上限，`--resume` 时同一个调用重新过审、批准即执行。LangGraph `interrupt`、OpenAI Agents SDK `RunState`、AI SDK 的审批态都是这个形态：暂停是显式、持久的会话状态，批准后执行的就是原来那个待批调用。云端 agent（Jules / Copilot SDK / Devin）同理把等人做成服务端的会话状态，回答到达后继续。
5. **无人值守场景的通行解法是「问不出的就不问」**：Claude Code 的 `denyInsteadOfPrompting`、`claude -p` 无审批宿主即拒绝、Gemini CLI 非交互下 `ask_user` 视为 deny。与 AgentChat 的 D7 fail-closed 同构。
6. **批准作用域通行三档**：一次 / 本会话 / 永久（存规则）。

## 二、对照表

证据标记：〔官方〕官方文档 ·〔源码〕源码经 DeepWiki 取证 ·〔三方〕第三方来源（论坛、社区文档）。

### 2.1 交互式 CLI（进程内等待）

| 工具 | 人工审批超时 | 中断时（Esc / Ctrl+C / stop） | 进程死亡 + 续会话 | 批准作用域 | 证据 |
|---|---|---|---|---|---|
| Claude Code | 无；提示等待约 6 秒后发 `permission_prompt` 通知 hook | 提示页脚「Esc to cancel」——取消提示，调用不执行；SIGTERM 时提示保持未答 | 默认：被中断的轮原样留着，下一条用户消息驱动对话。`CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` 才续跑该轮：被中断的工具调用**丢弃**（`RESUME_SHOWS_CUT_OFF_CALLS=1` 则标为 cut off，但「等人的工具」恒丢弃），并发一条「Continue from where you left off.」让模型接续 | 一次 / 本会话 / 「不再询问」存规则（`.claude/settings.local.json`）；会话权限模式随终端 `--resume` 恢复 | 〔官方〕 |
| Codex CLI | 无（`ReviewDecision::TimedOut` 只由 Guardian 自动审查超时产生，不是人工提示超时）| Esc / Ctrl+C → 审批浮层 cancel → `ReviewDecision::Abort` → `TurnAborted`；等待中被中断的调用以「cancelled before approval」跳过 | 待批请求在轮级内存 waiter 里。无结果的调用在组 prompt 时补 `aborted` 输出（注释写明场景：用户在工具调用被响应前打断、随后发了后续消息）；专门的续会话路径未经源码确认 | 一次 / 本会话（`ApprovedForSession`）/ 策略修正 | 〔源码〕 |
| Gemini CLI | 无 | Esc 即「No, suggest changes (esc)」→ Cancel；Ctrl+C → `cancelOngoingRequest`，未提交的工具标 Cancelled；中止路径合成已取消的 functionResponse，使会话日志不至于停在无应答的函数调用上 | 待批在内存 `activeCalls`；`--resume` 时对无结果的调用合成被取消的 functionResponse，内容提示「工具可能已部分或全部执行，请先核查系统状态再手动重试」；不重新执行 | 一次 / 本会话 / 永久（写策略文件） | 〔源码〕〔官方〕 |
| OpenCode | 无 | 用户 stop → `stopTools` 中断权限等待；服务关闭时对全部 pending 统一 reject | pending 在内存 Map；崩溃后未结算的调用由下一个 server 在会话恢复时结算，不恢复提示 | 一次 / 永久（存项目规则）/ 拒绝（连带拒绝同会话其余 pending）| 〔源码〕 |
| Goose | 无 | Ctrl+C → Cancel → `DenyOnce`，记「Tool call cancelled by user」 | 单次接收器；发送端关闭即取消；无持久化 | 允许 / 总是允许 / 拒绝 / 取消 | 〔源码〕 |
| Cline | **有**：桌面审批缺省 5 分钟、Hub webview 审批 10 分钟，超时按拒绝 | `run.abort` → pending 审批以拒绝结算 | 内存 `pendingApprovals`；Hub 存活时客户端重连可重放 pending，Hub 重启后无恢复 | 按单次调用；自动批准是另一套策略 | 〔源码〕 |
| Copilot CLI | 未见超时说明 | — | — | 一次 / 本会话；「不再询问」存 `permissions-config.json`（按仓库 / 目录）| 〔官方〕 |

### 2.2 持久暂停点（无头 / SDK / 框架）

| 工具 | 等待形态 | 超时 | 恢复 | 证据 |
|---|---|---|---|---|
| Claude Code deferred tool（`claude -p`）| PreToolUse hook 返回 `"defer"` → 工具不执行，轮以 `stop_reason: "tool_deferred"` 结束，待批调用留在 transcript；结果里带 `deferred_tool_use`（id / name / input） | 无超时、无重试上限；会话留存到 30 天清理 | `claude -p --resume <session-id>`：同一个调用再次触发 PreToolUse，hook 返回 allow 则工具执行、Claude 继续；答案没好可再次 defer；工具不可用 → `tool_deferred_unavailable`，可显式丢弃。限制：仅对「本轮只有一个工具调用」生效 | 〔官方〕 |
| LangGraph `interrupt()` | 节点内 `interrupt()` 抛 `GraphInterrupt`，checkpoint 存下 pending writes | 无固定超时，取决于 checkpointer 的留存 | 重启后同 thread 配置 `Command(resume=value)`：节点从头重入，`interrupt()` 处返回答案；不带 resume 重入则再次挂起 | 〔源码〕 |
| OpenAI Agents SDK | 工具 `needs_approval` → run 暂停，暴露 `interruptions`（`ToolApprovalItem`）| — | `RunState` 可序列化（`to_json` / `from_json`）；`state.approve()` / `reject()` 后 `Runner.run(agent, state)` 续跑 | 〔源码〕 |
| AI SDK | 审批态挂在 UI message 的 tool part 上：`approval-requested` → `approval-responded`；模型调用不阻塞 | — | 第二次调用执行或拒绝工具；持久化归应用自己 | 〔源码〕 |
| Temporal | 等待 = signal / update + 服务端 durable timer，可等数天 | 可配 | 状态由事件历史重建 | 〔源码〕 |

### 2.3 云端 agent（会话级等人）

| 工具 | 行为 | 证据 |
|---|---|---|
| Devin | 「Waiting for your response」期间不计用量；会话空闲 5 分钟自动休眠，发消息即可唤醒——等人是会话的休眠态，不是在飞的 run | 〔官方〕 |
| Jules | `AWAITING_PLAN_APPROVAL` / `AWAITING_USER_FEEDBACK` / `PAUSED` 是持久的会话状态；经 API 批准计划后进入执行 | 〔三方〕 |
| Copilot SDK | 处理过一条消息的会话都可按 ID 恢复，「几分钟、几小时甚至几天之后」；`ask_user` 让 agent 暂停直到用户回答或等待超时 | 〔官方〕〔三方〕 |
| Cursor 后台 agent | 停在审批卡上等待（「Waiting for Approval」）。已知缺陷：审批卡渲染丢失后子 agent 卡死、无法批准 | 〔三方〕 |

## 三、三个族

| 族 | 等待住在哪里 | 中断 | 进程死亡 | 代表 |
|---|---|---|---|---|
| A 进程内交互式等待 | 工具执行栈的一帧（await）| 取消 = 拒绝该调用 | 待批丢失；孤儿调用被合成中止结果或丢弃 | Claude Code / Codex / Gemini CLI / OpenCode / Goose |
| B 持久暂停点 | 持久化的会话状态（checkpoint / transcript / RunState）| 不适用（run 已结束）| 暂停点存活，批准后执行原调用 | Claude Code deferred tool / LangGraph / Agents SDK / AI SDK / Temporal |
| C 云端会话级等人 | 服务端会话状态（休眠）| — | 存活 | Devin / Jules / Copilot SDK |

族 A 的前提是「用户就在终端前」：提示一直挂着没关系，用户看得见。族 B / C 的前提是用户会离开——暂停必须活得比进程久。

## 四、对 approval-resume 裁决的含义

| 裁决 | 调研结论 | 含义 |
|---|---|---|
| D1 回放步 | 族 B 全部是「批准后执行原来那个待批调用」：Claude Code 续跑时同一调用重新过审并执行；LangGraph 节点重入；Agents SDK 恢复 `RunState` 后执行 pending call。族 A 才是「合成中止结果，让模型重发」 | 回放步是持久暂停点的通行语义。Claude Code 自己也是两条路并存：主动暂停走回放，崩溃续跑让模型重发 |
| D2 stop 不关卡 | 族 A 一致：stop = 取消 = 拒绝，没有例外。族 B / C 没有「stop」这个动作——取消等于终止会话 | D2 偏离通行做法。AgentChat 现状是 stop 无效（等待面不监听中止），比族 A 还差一层——这一层无论走哪条路都要补 |
| D3 崩溃不原地续跑 | 族 A 一律不恢复待批提示：要么合成中止结果让模型重问，要么丢弃。族 B / C 恢复暂停点 | AgentChat 现状（cr-667 原地续跑 + 旧卡悬置）两边不靠：既没有族 A 的「干净取消」，也没有族 B 的「批准存活」 |
| D4 `restart_shell` | 族 A 无对应物；族 B / C 等价于「部署 / 重启后等人状态仍在」| 维持设计档结论：走中断语义，卡片跨代留存 |
| 超时 | 有人场景不设超时是通行做法；Cline 的 5 / 10 分钟是例外。无人场景一律「问不出的就不问」| cr-1366 的无人桶 10 分钟兜底与 Cline 同类，可保留 |

AgentChat 与族 A 的 harness 有一处结构差异：用户经常不在场——IM 通道、移动端、宿主 / 壳双进程、15 分钟 idle 收割。这些场景更接近族 B / C 的前提。

## 五、两条可选路线

两条不互斥，乙以甲为基底。

| 路线 | 内容 | 改动面 | 得到什么 |
|---|---|---|---|
| 甲 对齐族 A | ① 门等待面监听中止：stop / 中止即拒绝该调用并关卡，run 收束 `interrupted`；② boot 把孤儿 pending 审批卡关闭；③ 恢复沿用 cr-667 原地续跑，未执行调用的合成文案从「结果未知」改为「审批等待中被中断，未执行」 | 门行 + 恢复面一处 + 读侧文案 | stop 立即生效；崩溃后无悬置卡；模型看到准确事实后重问、重新开卡 |
| 乙 持久暂停点（现设计档）| 甲的 ① + 卡片跨 run 存活 + 批准唤起续跑 + 回放步兑现（批 A–D）| 门行 + 会话服务 + loop 入口缝 + 账本写面薄壳 + 前端提示 | 无人值守长任务里 stop / 崩溃 / 重启都不丢用户的批准机会；用户 stop 之后仍可批准继续 |

## 六、来源

| 工具 | 来源 |
|---|---|
| Claude Code | [permissions](https://code.claude.com/docs/en/permissions)、[permission-modes](https://code.claude.com/docs/en/permission-modes)、[headless](https://code.claude.com/docs/en/headless)、[hooks（deferred tool）](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later)、[sessions](https://code.claude.com/docs/en/sessions)、[settings-reference](https://code.claude.com/docs/en/settings-reference)、[env-vars](https://code.claude.com/docs/en/env-vars)、[remote-control](https://code.claude.com/docs/en/remote-control) |
| Codex | DeepWiki 对 [openai/codex](https://github.com/openai/codex) 的两轮取证；`codex-rs/core/src/codex.rs`（缺失调用补 `aborted`）|
| Gemini CLI | DeepWiki 取证；[policy-engine](https://geminicli.com/docs/reference/policy-engine/)、[session-management](https://geminicli.com/docs/cli/session-management/) |
| OpenCode / Goose / Cline / LangGraph / OpenAI Agents SDK / AI SDK / Temporal | DeepWiki 对各自仓库的取证（[opencode](https://github.com/anomalyco/opencode)、[goose](https://github.com/block/goose)、[cline](https://github.com/cline/cline)、[langgraph](https://github.com/langchain-ai/langgraph)、[openai-agents-python](https://github.com/openai/openai-agents-python)、[ai](https://github.com/vercel/ai)、[temporal](https://github.com/temporalio/temporal)）|
| Copilot CLI | [allowing-tools](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/allowing-tools) |
| Copilot SDK | [session-persistence](https://github.com/github/copilot-sdk/blob/main/docs/features/session-persistence.md)；`ask_user` 超时行为见 Pimcore 对 Copilot SDK 的使用文档 |
| Devin | [usage](https://docs.devin.ai/admin/billing/usage) |
| Jules | [jules-dispatch](https://github.com/Yuuqq/jules-dispatch)（社区 MCP，转述 Jules API 会话状态）|
| Cursor | [Cursor 论坛：审批提示消失导致子 agent 卡死](https://forum.cursor.com/t/background-subagent-can-get-stuck-when-permission-prompt-disappears-and-the-agent-list-does-not-show-that-attention-is-required/161539) |

> 变更登记：cr-1643 2026-12-07 成文；同日裁决采纳（先甲后乙 + 步级续跑），归档至 archive/session/。
