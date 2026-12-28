# 交互式面板（interactive-panel）

> 性质：域深设计——Agent 向用户呈现可操作面板的统一机制：表单面板（P1）、工具进度面板（P2-a）、多轮交互（P2-b）、自定义组件面板与反向调工具（P3）；全部建在 durable-interaction 核之上，「等人」是会话事实而非 run 状态。
> 状态：现行 · cr-2115 2026-12-27 成文（裁决四项同日：三态答案 / P2-a→P2-b / 反向调工具按三级放开 / 能力面按会话在场回传）；前置重构与 P1 已实施并运行时验证（cr-2116 / cr-2117，2026-12-27——三态回投链兑现，工具卡固化渲染生效）；P2-a 已实施并运行时验证（cr-2118，2026-12-27——`ToolCall.panel.patch` 结构化通道 + bash 执行器 + 终端卡状态条 / 停止钮）；P2-b 已实施并运行时验证（cr-2119，2026-12-27——核写口 `update` / `act` + append-only 事件流、`update_form` 工具、表单动作钮与同卡原位换身、`relayReply` 不消费回投）；P3 已实施并运行时验证（cr-2120，2026-12-27——`panel:view` 公开席位 + `show_panel` + 在场回报门控发现〔cr-2126 2026-12-28 收敛为 execute 期门控：discover 不读在场，前缀稳定〕 + `panel/tool-call` 反向调工具三级 + 示例 `checklist` 面板；isolated iframe 桥与非 run 调用落账为后续子步）。
> 读者：动 `ac-durable-interaction` 核、`ac-ask-questions` 回投链、`ac-panel` 行、会话 dock 卡与工具卡（`ac-client-ui-conversation` / `ac-client-ui-panel`）、`apps/shell/admin-frame.ts` 的人。

## 〇、一句话与边界

**面板 = durable interaction 的一个 kind：write-ahead 开卡 → 前端渲染 → 用户作答 / 操作 → replied 事件经回投链唤醒 Agent → close。** 新面板加 kind 不加机制；只有多轮（P2-b）需要扩核的写口。

| 需求 | 归位 | 现状 |
|---|---|---|
| 纯展示（进度 / 结果 / 表格），不等人 | 工具卡 `tool-card:result-view` + `call.onProgress` | 已有；P2-a 把文本进度升级为结构化面板 |
| 等用户作答（选择 / 输入 / 确认） | durable interaction（kind：`ask_questions` / `approval` / 新增 `form`） | ask 只能选 + 一行文本，没有结构化输入 |
| 双向多轮（Agent 推进度，用户中途暂停 / 取消 / 调参） | durable interaction 事件流（P2-b） | 核只有 open / reply / close，不支持 |
| 插件自画 UI | `panel:view` 席位（P3） | 无 |

## 一、设计目标与非目标

| 目标 | 判据 |
|---|---|
| 复用而非新造 | 恢复（`interaction/list` 盘直读）、幂等（duplicate 先答者赢）、多端竞态、无人桶排除（`requiresInteraction`）对新 kind 零改动生效 |
| 声明式优先 | P1 / P2 的 payload 是数据（字段表 / 状态补丁），前端映射 kit 控件；可降级为文本、可历史回放、模型可读 |
| UI 可摘除 | 面板行卸载 → 席位贡献消失 → 回落通用渲染；IM 通道不渲染时工具不可见，Agent 回落 `ask_questions` |
| 模型上下文不被 UI 污染 | 面板进度推送不进模型；只有用户动作（reply / act / followUp）进模型 |
| 第三方组件可承载 | 隔离档 sandbox iframe + 窄化桥；反向调工具按三级放开（§3.5） |

非目标（显式缩水）：P1 不做 `file` 字段（值不入 answer——jsonl 单行且会进模型上下文）；P2-a 不跨 run（面板生命期 = 工具调用生命期）；P3 一期不做组件反向调模型级工具（走 followUp）、不做跨域写面。

## 二、业界对照（2026-12-27 调研）

| 实现 | 形态 | 机制要点 | 对本文的启示 |
|---|---|---|---|
| MCP Elicitation（2025-06-18 入规范；2025-11-25 加 URL 模式） | 单向表单 | `elicitation/create` + `requestedSchema` 限扁平对象 + 原始类型；三态 `accept / decline / cancel`；敏感信息走 URL 出带；client 在 initialize 声明能力 | 七字段类型与规范口径一致；答案取三态；可见性 = 能力协商 |
| MCP Apps（MCP 官方扩展；规范细则以 modelcontextprotocol.io/extensions/apps/specification 为准，本文方法清单取自 overview 与 OpenAI 文档） | 代码级 UI | 工具 `_meta.ui.resourceUri` → `ui://` HTML；沙盒 iframe + postMessage JSON-RPC（`ui/initialize` / `tool-input` / `tool-result` / `tools/call` / `ui/message` / `ui/update-model-context`） | P3 参考架构：隔离 + 窄化桥 + 能力协商；模型上下文由组件主动推 |
| OpenAI Apps SDK | MCP Apps + `window.openai` 扩展 | 数据 / 渲染分离（数据工具只返 `structuredContent`，渲染工具带模板）；「工具没有 UI 也要能完成工作流」 | IM 降级同源；`show_panel` 只渲染 |
| AG-UI 1.0（CopilotKit） | 宿主内组件 + 事件流 | `STATE_SNAPSHOT` + `STATE_DELTA`（JSON Patch）；前端工具以 `pendingToolCallIds` 结束 run、结果下次 run 送回 | P2 推送形态 = 快照 + 补丁；跨 run 回送 = late-reply 同构 |
| Vercel AI SDK 6 | 工具审批 | `needsApproval`；同一个 ToolView 按 invocation state 切换（approval-requested / output-available） | 「dock 卡 + 提交后工具卡固化」= 一张卡按状态切换 |
| LangGraph `interrupt()` | 挂起 / 续跑 | checkpointer 持久化 + `Command({resume})`；`responseSchema` 告诉前端收什么 | 等价 approval-resume；schema 挂 interaction payload |
| Adaptive Cards Universal Actions | 声明式多轮 | `Action.Execute` 返回新卡就地替换；`refresh` 的 `userIds` ≤ 60 防扇出 | 卡片就地更新是双向面板最小形态；扇出设上限 |
| Claude Code / Claude MCP Apps | 审批 | `--permission-prompt-tool` 外部审批；`requiresUserInteraction` 工具无人即拒；视图调自己服务器 `callServerTool` 不弹卡、Claude 调 app tools 弹卡 | 无人 fail-closed 同源；反向调工具「自有域 vs 模型级」两向分级 |

## 三、终态规格

### 3.1 P1 表单面板（kind `form`）

| 项 | 规格 |
|---|---|
| 工具 | `show_form`（行 `ac-panel`，`requires: [tools, durable-interaction]`）：`{ title, description?, submitLabel?, fields: Field[] }` |
| 字段 | `Field = { key, label, type, options?, placeholder?, default?, required?, min?, max?, help? }`，`type ∈ text · textarea · number · select · multiselect · checkbox · date`（七种，与 MCP elicitation 原始类型同口径；多选为数组） |
| 可见性 | `requiresInteraction: true`（self 桶自动排除）；`discover` 读 `sessionOrigin === 'inbound'` 时不可见（IM 渲染不了、作答回不来，模型回落 `ask_questions`） |
| 开卡 | execute 归一（模型不守 schema 的变体就地归一，照 ask 的 `normalizeQuestionItem`）→ `durableInteraction.open({ kind:'form', payload:{ title, description, submitLabel, fields }, correlationId: toolCallId, owner })` → 即返 `{ status:'awaiting_user', interaction_id, form }` |
| 留痕 | **不落发起 context 行**——工具结果本身是账本行且已含 schema；作答仍落 context 行（回投链既有，两条路径都落账） |
| 答案 | 三态：`{ outcome: 'submitted', values } / { outcome: 'declined' } / { outcome: 'cancelled', values?: 部分草稿 }`；`values` 只收标量 / 标量数组 / null |
| 回投 | replied 监听（kind 过滤）→ 通知正文（`- <label>: <value>` 行；declined = 「用户拒绝填写」，cancelled = 「用户关闭了表单」）→ `relayReply`（§3.2）→ `close('consumed')` |
| 前端 dock | `conversation:dock-widget` 内置 entry `form`（order 12，决策 10 之后）：单卡全字段滚动（不分页）、提交前校验（required / 类型 / min-max，FeedbackNotice error）、草稿按 `interaction_id` 保留、FIFO 排队 |
| 前端固化 | `tool-card:result-view#show_form`（行 `ac-client-ui-panel`）：pending 态「等待用户填写 · N 字段」；作答后按 **作答 context 行的 `payload.interactionId`** 解析出 values / outcome 渲染（live 期订阅 `durable-interaction/replied` 即时翻态；历史加载由 feed 建索引）——不依赖 `interactions.jsonl` 7 天保留期 |
| IM | inbound 会话工具不可见；`inbound-row` 零改动 |

### 3.2 前置重构（P1 之前）

| 重构 | 内容 | 归位 |
|---|---|---|
| 回投链 helper | 「steer 优先 → 落空 late-reply deliver → close('consumed')」抽成 `relayReply(ctx, record, { content, display }) → 'steered' \| 'delivered' \| 'dropped'`；kind owner 只做过滤 + 格式化 | `ac-durable-interaction/src/index.ts` 导出纯函数（核包仍领域无关，helper 不含 kind 语义） |
| pending 按 kind 泛化 | chat-core 的 ask / approval 两列同构路由 + 恢复 + opened 分发并为单列 + kind 路由（`currentOf(kind)` / `applyOpened` / `removeById`）；新 kind 直接读 `record.payload`，不做 ws-bridge 整形 | `ac-client-ui-conversation/client/chat-core.ts`；`restore-pending-flight` / `ask-fifo-bind` 锁行为 |

### 3.3 P2-a 工具进度面板

| 项 | 规格 |
|---|---|
| 通道 | `ToolCall.panel?.patch(patch)`——结构化进度通道，承接 `onProgress`（文本 chunk 保留）；首帧 `{ snapshot }`，后续 `{ delta: JSON Patch }`，带 `rev` 单调递增 |
| 渲染 | 工具卡 running 态按快照渲染（进度条 / 步骤清单 / 日志尾 / 控制钮声明）；`tool/progress` 帧扩结构化载荷 |
| 控制 | 取消 → `call.signal.abort()`（loop 已透传，bash / 子 Agent 已尊重）；调参 → steer 消息（步边界注入，不改工具入参） |
| 固化 | 工具体把最终快照写进结果 → 工具结果即账本行；崩溃恢复语义与账本一致（`UNCOMMITTED_TOOL_ERROR`，面板随之终结） |
| 扇出 | 推送观看端、观看端不回拉、按 `rev` 去重 |

### 3.4 P2-b 多轮交互

| 项 | 规格 |
|---|---|
| 核写口 | append-only 事件流：`open` → `update`（Agent 侧 payload 补丁，JSON Patch，rev+1）→ `act`（用户侧中途操作，**不改 state**；`actionId` 幂等、`expectedRev` 乐观并发）→ `reply`（终态）→ `close`；投影 = 最新 payload + 事件列表 `events[]` + `rev`；写口由 kind 在 open 时声明（`writes`：缺省只许 reply——ask / approval / 单轮 form 不变；多轮 form 声明 `update` / `act`；存量无事件流旧行 reply / close 不补写） |
| 事件 | `durable-interaction/updated`（广播观看端：流帧 `interaction-updated` → ws 帧 `durable-interaction/updated`）、`durable-interaction/acted`（经 `relayReply` 同链回投但 **不消费**——表单仍开着；唯一进模型的用户动作） |
| 面板行 | `show_form` 增 `actions`（≤6 动作钮，声明即允许 act）与 `writes`；`update_form({interaction_id, patch, expected_rev?})` 只改自己仍开着的 form（路径省略 `/form` 前缀也认；forbidden / stale / 结束态门控）；acted → 「用户动作：<钮文案>」回投 + 指引用 update_form |
| 前端 | updated / acted 帧同卡原位换身（规格 / rev 刷新，不点亮忙态）；`interaction/act` RPC（与 reply 同壳寻址）；表单卡底部虚线动作钮；规格变更草稿对账（新键补初值、删键出草稿、已填保留）；「表单已由 Agent 更新」只在 updated 帧闪 |
| IM | `act` 映射为文本指令（「暂停」「取消」）——cr-2119 未做：form 在 inbound 会话不可见，暂无消费面；P3 自定义面板落地时按 kind 补映射 |
| 风险 | 唯一动 store 投影 / 恢复 / 幂等语义的改动，单独实施与验证 |

### 3.5 P3 自定义组件面板与反向调工具

| 项 | 规格 |
|---|---|
| 席位 | 公开席位 `panel:view`（keyed by panel type，与 `inject-card:view` / `tool-card:result-view` 同构） |
| 工具 | `show_panel({ type, props })` → `open({ kind:'panel:<type>', payload: props })`；只渲染、数据来自前序工具（指引段写明「先取数再渲染」） |
| 组件契约 | props `{ interaction, api }`；`api.reply(answer)` / `api.act(action)` / `api.callTool(name, args)` / `api.followUp(text)`——全部窄化到本 interaction id 与本会话键 |
| 信任两档 | 第一方 / 已授权行 = 宿主内 Vue 组件（`isolated:false`）；第三方 = isolated iframe（cr-934 沙盒宿主）+ postMessage 窄化桥 |
| 能力面回传 | 前端注册的 panel types 随该会话的 ws 订阅报给宿主：`conversationKey → { types, viewerCount, lastSeenAt }`（订阅即在场，短 TTL 容忍重连）；`show_panel` 的 `execute` 核该会话键是否报了该 type（cr-2126：`discover` 不读在场——在场是运行期瞬态，进工具面会导致前缀快照随壳重启漂移；不在场 = 返回错误降级指路 show_form）——在场只门控开卡，不门控持久 |
| 反向调工具 | 三级（下表）；账本落 tool 行并打 `call.panelCall: true`（与 `runCodeSubcall` 同构的开放标记）；结果回组件，不进模型上下文 |
| 入口 | 宿主 RPC `panel/tool-call`（活壳枚举 / 盘上定位拉起照 `interaction/reply`）→ 壳 admin op `panel-call` |
| 实现（cr-2120） | 工具 `show_panel({ type, props, title?, actions?, writes? })`（type 归一小写 ≤32；props JSON 往返；actions → writes 含 act）；discover = 非 inbound（cr-2126：不读在场，前缀稳定），execute 核该 type 在场（不在场不开卡、指路 show_form）；`panel:*` 的 replied → relayReply 消费（answer JSON 原样回显）、acted → 不消费；壳 `panel-call` 归属核验（本壳不持该卡 → not-found，宿主换壳——伪造 id 不落首壳）；L3 黑名单硬编码于 admin-frame；在场 TTL 150s（ac-panel / wire-format 同值）；**未做**：第三方 isolated iframe 桥、非 run 面板调用落账本 tool 行（现有 `recordContext` 无 tool 行 API）、L3 黑名单一致性测试 |

反向调工具三级：

| 级 | 工具 | 门控 | 举例 |
|---|---|---|---|
| L1 读面 | `needPermission` 为假且非机制载体；panel type 注册时声明 `uses` | 直调 | `job` list/logs、`subagents`、`system_status`、`read`、`glob`、`grep`、`adt_object_read` |
| L2 写面（自有域） | `risk(args)` 判 ask 或 `needPermission: true`，且工具 owner 与 panel type 注册方同包 | 走权限门**恒弹卡**——不读会话 `approval` 档（决策序 = risk 自评 > 恒 ask） | `adt_quickfix`、`adt_activate`、`web_search`、`browser` |
| L3 模型级动作 | 写文件 / 命令 / 子 Agent 派发 / 机制载体（`submit` / `invoke` / `run_code` / `ask_questions` / `restart_*` / 插件装卸） | **不开直调**；组件发 `followUp` 落 user 消息，Agent 自己调工具走正常门 | `write`、`pwsh`、`spawn_subagent` |

## 四、不变式

| # | 不变式 | 由谁保证 |
|---|---|---|
| I1 | 面板是会话事实：run 收束不关卡，只有 reply / decline / cancel / 超时关卡 | 核状态机；ask 裁决 #1（[run-state-conversation-buckets](../session/run-state-conversation-buckets.md)） |
| I2 | 先答者赢：reply 幂等，duplicate 回原答案 | store |
| I3 | 工具无 UI 也可用：面板行卸载 / IM 通道下，工作流经 `ask_questions` 仍可完成 | `discover` + `requiresInteraction` + 通用渲染回落 |
| I4 | 作答行必落账：steer 与 late-reply 两路都经 `relayReply` 落 context 行——固化渲染的唯一数据源 | `relayReply` 单点 |
| I5 | 模型只看用户动作：update / 进度推送 / 反向调用结果不进模型上下文 | 事件分流（只有 reply / act / followUp 回投） |
| I6 | 组件发起的写面调用恒过人：会话 `allow` / `allow-full` 对组件不生效 | L2 决策序砍掉会话键层 |
| I7 | 多端扇出有界：推送观看端、按 rev 去重、观看端不回拉 | updated 事件 + rev |

## 五、与代码的映射点

| 位置 | 职责 |
|---|---|
| `packages/ac-durable-interaction/src/index.ts` | 导出 `relayReply`（P2-b 后扩 `update` / `act` 与事件） |
| `packages/ac-ask-questions/src/index.ts` | replied 监听改为 kind 过滤 + 格式化 + `relayReply` |
| `packages/ac-panel/src/index.ts` | `show_form` 工具行：归一 / 开卡 / 即返；replied 监听；PromptSection 选型纪律 |
| `packages/ac-client-ui-conversation/client/chat-core.ts` | pending 单列 + kind 路由 |
| `packages/ac-client-ui-conversation/client/FormPanel.vue` | dock 卡（内置 entry `form`） |
| `packages/ac-client-ui-panel/client/` | `tool-card:result-view#show_form` 固化卡；P3 `panel:view#checklist`（示例第一方面板：ChecklistPanel） |
| `packages/ac-panel/src/presence.ts` | P3 在场登记表（`ctx.panelPresence`：会话键 → types/uses，TTL 150s）；`show_panel` 的 execute（cr-2126 起不含 discover）与 `panel-call` 的 uses 约束读它 |
| `packages/ac-client-ui-conversation/client/panelViews.ts` | `panel:view` 席位解析面（declare public/elect；按 type 匹配贡献，`meta.def.{match,uses}`） |
| `packages/ac-client-ui-conversation/client/PanelDock.vue` | 自定义面板 dock 卡（order 13）：有贡献渲染 `{ interaction, api }`；无贡献降级说明卡（可摘除性） |
| `packages/ac-client-ui-conversation/client/panelPresence.ts` | 在场回报（激活即报 + 30s 重报；切会话同帧「旧键撤场 + 新键在场」；RPC 形 `panel/presence`） |
| `packages/ac-wire-format/src/panel-presence.ts` | `panel/presence` 入站帧目录项 + 解析（宿主 ws 只分发 rpc/call——入站登记 = RPC） |
| `packages/ac-host-webui/src/face-shell.ts` | RPC `panel/presence`（广播 admin `panel-presence` 到全部活壳）/ `panel/tool-call`（壳寻址：盘上归属优先 → 活壳枚举，not-found 换壳） |
| `apps/shell/admin-frame.ts` | P3 `panel-presence` / `panel-call` op（归属核验 not-found → L3 机制载体拒 → uses 白名单 → `tools.execute({ panelCall: true })`） |
| `packages/ac-permission-gate/src/index.ts` | P3 L2 决策序（`panelCall` 臂：ask 不读设置链、不吃 run 批准缓存） |

## 六、分期与验证目标

| 期 | CR | 测试标准（过程门） | 验证目标（目的态） |
|---|---|---|---|
| 前置重构 | cr-2116 | typecheck / test:unit / eslint；`ac-ask-questions` 集成测试族、`restore-pending-flight` / `ask-fifo-bind` | ask 与 approval 行为分毫不变；ask 行不再持有回投链代码；chat-core 无第二份 pending 路由 |
| P1 | cr-2117 | 行集成（open / reply 三态 / steer / late-reply / 无人桶 / inbound 不可见）+ jsdom（草稿 / 校验 / 提交绑定 id / FIFO）+ build:channel 与 webui:build 配对 | 模型调 `show_form` 后 run 收束、dock 出卡、提交后工具卡固化、Agent 被唤醒并拿到 values；IM 会话里工具不可见 |
| P2-a | cr-2118 | bash / 子 Agent 两例 + 工具卡 jsdom | 长命令进度结构化上屏、取消即 abort、结束快照留在结果里 |
| P2-b | cr-2119 | store 恢复 / 幂等 / 多端 | update 与 act 跨壳重启可恢复，acted 回投模型、updated 不进模型 |
| P3 | cr-2120 | 第三方插件 e2e（照 `apps/host/tests/e2e-host-face-plugin.test.ts`）+ 权限门 L2 用例 | 无观看者的会话 `show_panel` 不可见；组件调写面工具恒弹卡；跨域写面被拒并指路 followUp |

## 七、裁决记录

| 日期 | 裁决 | 缘由 |
|---|---|---|
| 2026-12-27 | P1 答案三态 submitted / declined / cancelled | 对齐 MCP elicitation；区分「拒绝」与「关掉」对模型有意义 |
| 2026-12-27 | 固化渲染走工具卡，不走注入卡 | 一张卡按状态切换（AI SDK 6 形态）；工具结果是账本行，天然持久 |
| 2026-12-27 | P2 先 a 后 b | P2-a 零核改动即覆盖长任务取消 / 调参；P2-b 动核投影，单独验证 |
| 2026-12-27 | P2-b 写口由 kind 在 open 时声明（`writes`），缺省只许 reply | ask / approval / 单轮 form 语义零变化；存量记录无 `events` 即不补写——零迁移 |
| 2026-12-27 | act 回投走 `relayReply` 但不消费（`consume:false`） | 动作不是作答：记录须保持 pending 供用户继续填；answered 悬置会让 boot 重放面重投同一通知 |
| 2026-12-27 | update 走 JSON Patch 而非整份 payload 替换 | 事件流可重放、补丁不可应用时落盘前拒绝（投影不变）；路径省略 `/form` 前缀也认——模型少踩一层 |
| 2026-12-27 | P3 在场回报走 RPC 形 `panel/presence`（rpc/call，不等回执） | 宿主 ws 入站只分发 rpc/call，裸帧静默丢弃；RPC 面 30s 去重窗 → requestId 每拍新铸；在场是周期重报的软态，丢一拍下一拍补齐 |
| 2026-12-27 | 壳 `panel-call` 先核归属（本壳持该 `panel:<type>` 卡）再执行，否则 not-found | 宿主枚举面协议：没有归属核验，伪造 id 会落到枚举序首壳执行；反向调用的身份根是「本壳持有这张卡」 |
| 2026-12-27 | L3 机制载体在壳 admin op 黑名单拒绝，不靠门 | 门只看 risk / needPermission；run_code / spawn_subagent 等的语义是「模型级动作」，组件越权面应在入口就断——组件发 followUp 走正常门 |
| 2026-12-27 | 壳 admin 未登记 op fail-loud；`panel/tool-call` 盘上无归属不枚举直接 not-found | 运行时实测：伪造 id 退回活壳枚举，上一代壳对未知 op 落到「todo 清单」兜底被当命中——换代窗口里错答比不应答更坏；open 是 write-ahead，可操作的卡必已落盘，无归属即无此卡 |
| 2026-12-27 | 反向调工具三级放开 | 业界放开的是「组件调自己域的数据工具」；模型级动作经 followUp 保留模型判断与正常权限门 |
| 2026-12-27 | 能力面按会话在场回传 | 面板只在有人看时才有意义；无人会话回落 durable 的 ask / form |
