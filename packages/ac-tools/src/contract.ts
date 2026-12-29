// ============================================================
// ac-tools/src/contract.ts —— 工具域契约（纯类型，零运行时）
//
// 契约归属 owning package：谁提供 ctx.tools，谁声明本域类型与
// tool/* 事件（events.ts）。消费方 `import type {} from 'ac-tools'`
// 即同时获得服务类型、域类型与事件目录的类型增强。
//
// 关键不变量：
//   · 执行身份——ToolCall 附 agentId/conversationId/toolCallId：
//     per-Agent 沙箱、ask_questions 对账（correlationId=toolCallId）、
//     job owner 隔离、settings 查询全部依赖它。身份由调用方（loop /
//     直接调用者）装配；工具行与安全行只读取。
//   · AbortSignal + 流式输出——bash 超时/取消、长任务进度上报。
// ============================================================

export interface ToolDefinition {
  name: string;
  description?: string;
  /**
   * 模型常驻面摘要（渐进披露）：一句话说清「是什么 / 何时用 / 一条硬
   * 约束」（≤ac-core-utils AUTHORED_SUMMARY_MAX，注册期超限 warn）。缺省由
   * description 首句派生（ac-core-utils deriveSummary——括号 / 引号内不切）。
   * description 仍是唯一文档真相（help 全文面读它）；summary 只是模型面的覆盖
   * 值，不是第二份文档——派生为缺省、覆盖为例外。
   */
  summary?: string;
  /**
   * 用法面：完整使用说明的**增量**——示例 / 踩坑 / action↔参数映射等
   * 「真要调用前才需要」的内容，只在按需披露时返回（tc-base 的 help 工具 /
   * run_code 内置 tools.help(name) 读它）。缺省 = description 全文 + 参数表
   * （ac-core-utils renderToolHelp 现算）。须为纯函数（无副作用、不读 run 态）。
   */
  help?: () => string;
  /** JSON Schema（参数表单/模型 schema 注入用） */
  parameters?: Record<string, unknown>;
  /**
   * 兼容保留字段：运行时零消费（恒放行）——授权 = 行装载单闸
   * （AgentConfig.rows 行集引用，装了即可见）。仅为兼容存量声明与测试桩
   * 保留；新工具不挂本字段。
   */
  requiredTags?: string[];
  /**
   * 权限轴声明：无人审核时执行本工具所需的档位；有人审核时可经询问
   * 提权放行（人审批 = 单次按 full 执行）。
   *   · true —— write/edit/str_replace_editor/pwsh(bash)/browser/
   *     web_search/run_harness（文件写 + 命令执行 + 非
   *     LLM 出口通道：浏览器交互/搜索查询词/harness 委托）；
   *   · false / 缺省 —— 读与协作面不设权限门。
   * 执行面在 ac-security 行（tool/before-execute 的档位矩阵）。
   */
  needPermission?: boolean;
  /**
   * 风险自评建议（权限门）：纯函数——对本次调用参数给出
   * 'allow' | 'ask' | 'deny' 建议。**建议非决定**——allow 不直通（环境
   * 按信任面裁决）、deny 直效不可被设置放宽（工具自愿收紧）、ask 上抛
   * 设置链（会话键 > Agent settings > 行 config 缺省）定归宿。有声明缺
   * 函数（undefined）= 恒 'ask'；throw 按 'ask'（fail-closed 方向——门
   * 消费侧约定，本契约只声明语义）。无 risk 声明 + needPermission: true
   * ≡ risk: () => 'ask'（存量等价映射）；两者皆无 = 门视野外（零开销
   * 放行）。执行面 = ac-permission-gate 行（tool/before-execute 决策序）。
   * 第二参（可选）：执行身份最小面（agentId）——per-Agent 设置化
   * 白名单等自评输入；单参声明继续有效。
   */
  risk?: (args: Record<string, unknown>, call?: { agentId?: string }) => 'allow' | 'ask' | 'deny';
  /**
   * 发现谓词（两步投影·发现步）：本工具当前可否被发现进工具面。缺省 true。
   * 须为纯函数——入参是投影上下文纯数据（生效 toolMode / 键形 / 会话身份 /
   * run meta），禁副作用；throw 按 false 处理（fail-closed）。会话 / run 条件
   * 可见性在此表达（任务会话的载体读 sessionOrigin、整理轮的载体读
   * meta.deliverable），普通工具不写——对条件零感知。「是不是模式入口」由
   * modeEntry 声明，条件门控工具可放心挂 discover。
   */
  discover?: (ctx: ToolFaceContext) => boolean;
  /**
   * 模式入口标记：声明本工具是哪个工具调用模式的入口
   *（如 run_code 的 'tc-programmatic'）。扩展档投影第②步（narrowToolsByMode）
   * 把 discovered 中 modeEntry === 生效模式者收成入口集；门控宽面
   *（widenToolsForGating）与 SDK 投影（resolveEffectiveTools）据它排除入口。
   * 与 discover 正交：入口自身要不要露出仍由 discover 判（run_code 同时声明
   * 两者——只在 tc-programmatic 可见 + 它是该档的入口）。
   */
  modeEntry?: string;
  /**
   * 延迟面声明（渐进暴露轴·声明式半边，cr-2182）：true = 本工具发现了也不进
   * 请求面（tc-base request.tools / tc-programmatic SDK 索引），经 invoke
   * （tc-base）/ tools.<name>（SDK 桥）按名可达；help 目录态与全文面照常可见。
   * 与 discover 正交：discover 判「可否被发现」，deferred 判「发现了要不要常驻
   * 列表」。适用：schema 体量大、调用呈多轮簇（一次 help 的成本被后续轮次摊平）
   * 的工具（browser / computer / ui_*）。门控（指引段按工具在场）仍算在场。
   * 拆分前提 = invoke ∈ 投影面（fail-safe：行未装 → 照旧进 tools，不丢功能）。
   */
  deferred?: boolean;
  /**
   * 交互性声明（interaction 轴）：true = 本工具执行中会挂起等待用户
   * 应答（ask_questions / 审批类）。self 会话（对角线桶 a~a——机制 run
   * 落点，无人值守）自动排除：等用户回音的操作在那里永无应答。
   * 判定收进 formDeniedBy 单源（ac-agents），无需逐工具配置。
   * 纯可见面裁剪：LLM 不见 schema；执行面不额外拦（幻觉调用仍走
   * requiredTags 等既有门禁）。与 discover 正交。
   */
  requiresInteraction?: boolean;
  /**
   * 执行超时：毫秒。缺省 = TOOL_TIMEOUT_DEFAULT_MS（120s）；0 / 负数 = 不限
   * （由调用方 signal 管）。超时 = 执行面 race 返回 { ok:false, error } 并
   * abort 传入的 signal——**不依赖工具体自查**：同步/不检查 signal 的工具体
   * 同样被打断（防单步卡死整个壳）。长时工具体（bash 长命令 / harness 委托）
   * 按需放大或声明 0。
   * **自带墙钟的工具声明 0**（先例 run_code）：工具体自己有预算看门狗时，
   * 外层再套一个更小的缺省值只会把内部预算架空。
   */
  timeoutMs?: number;
  execute(args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> | ToolResult;
}

/**
 * 投影上下文（发现步入参——纯数据，无 run 依赖）：discover 谓词
 * 与两步投影核心的判定输入。toolMode = effectiveToolMode 单源合成值
 * （conv-settings 覆盖 ?? toolModeOf(agent)）。
 */
export interface ToolFaceContext {
  /** 生效工具调用模式（tc-* 开放词——扩展档由 ctx.agents.registerToolMode 注册） */
  toolMode: string;
  /** 发起 Agent id（可空——宿主直调/干跑面） */
  agentId?: string;
  /** 会话键（可空） */
  conversationId?: string;
  /**
   * 会话身份：这个会话为何存在——session.json.origin 首见固化的
   * 词（direct / task / subagent / inbound；对桶键 / 无快照 = 缺席）。会话事实而非
   * run 事实：估算 / 预览 / 真 run 三面同样可读。会话条件可见性（如任务会话的
   * submit 载体）在此读，不走快照 flag 并入 rows。
   */
  sessionOrigin?: string;
  /**
   * 本轮 run meta：LoopRunRequest.meta 同源透明通道——与 ToolCall.meta
   * 同一份。**只有真 run 装配处在场**；估算 / 预览 / SDK 投影面无 run → 缺席 →
   * run 门控工具（读 meta 的 discover 谓词）不进估算面。
   */
  meta?: Record<string, unknown>;
}

export interface ToolCall {
  name: string;
  args?: Record<string, unknown>;
  /**
   * 执行身份：发起 Agent id。
   * per-Agent 沙箱（ac-security 查 AgentConfig.settings）、job owner 分桶、
   * 工具命名空间配置（settings['<工具行名>']）依赖它。可空（宿主直调）。
   */
  agentId?: string;
  /**
   * 执行身份：会话键。
   * ac-session 定向 checkpoint（按会话 flush 而非 flushAll）、
   * 会话级隔离依赖它。缺省 = 无会话上下文。
   */
  conversationId?: string;
  /**
   * run 成因（与 sessionOrigin / source 两维分离）：本 run 由哪台因果机器点火
   * （RunOrigin 开放词——direct / timer / goal / task / subagent / mechanism …）。
   * 只回答「本轮为何存在」——**不兼答**「有无应答者」（应答可达读
   * sessionOrigin + source 经 ac-agents humanReachOf 派生）。
   * 由 loop 装配 call 时透传（request.origin 已定值）。
   */
  origin?: string;
  /**
   * 会话身份：这个会话为何存在——session.json.origin 首见固化的
   * SESSION_ORIGINS 词（LoopRunRequest.sessionOrigin；对桶键 / 机制轮首信 / 存量
   * 无快照 = 缺席）。消费面：权限门臂选择（subagent / inbound 快照臂）与可达判定。
   * 在途 run 缺席时，门臂退回 call.origin ∈ {subagent, inbound}。
   * 由 loop 装配 call 时透传。
   */
  sessionOrigin?: string;
  /**
   * 本轮说话人拓扑（LoopSource 'user' | 'agent' | 'event'）——「本轮谁在说」，
   * 与 origin 正交。消费面：权限门可达判定（任务 / 判定会话 ∧ source=user = 运营者
   * 介入可达）。由 loop 装配 call 时透传（request.source；宿主直调缺席）。
   */
  source?: string;
  /**
   * run 机制标记透明通道：LoopRunRequest.meta 原样透传
   * （loop 装配 call 时带）。消费面 = 入向通道工具（dispatch/reply 读
   * `meta.inboundRequestId` 锚定配对条目）、archive-review 等机制判定类工具。
   * 与 origin 正交：origin 是「为何存在」的封闭词，meta 是结构化载荷通道。
   */
  meta?: Record<string, unknown>;
  /**
   * 执行身份：模型侧工具调用 id（OpenAI tool_calls[].id）。
   * ask_questions 等对账型工具以 correlationId=toolCallId 回对。
   */
  toolCallId?: string;
  /**
   * 执行身份：所属 run 的身份键——与 loop/run-started 载荷的 runId 同值
   * （loop 装配；run_code 桥接子调用继承宿主 runId）。
   * tool/started·after-execute·progress 帧据此按键定位所属 run/步载体——
   * run_code 子调用的宿主归属以本字段为判据（不得依赖 tool_call_id 前缀）。
   * 身份由调用方装配，工具行与安全行只读取。
   */
  runId?: string;
  /**
   * 模型步序：本调用所属模型步的 index——与账本 step/* 行的
   * step 同值。loop 装配 call 时透传；权限门的开卡 checkpoint 归组键
   *（同一步的多个审批调用 = 同一 checkpoint 组，步级续跑的单位）。
   */
  step?: number;
  /**
   * 中止信号：长任务工具体应尊重（bash 杀进程 / 浏览器停止加载）。
   * loop 把 request.signal 透传到这里；直接调用方可自带。
   */
  signal?: AbortSignal;
  /**
   * 流式输出：进度回调挂在 call 上（事件化之外的轻量路径）。
   * 工具体在长任务中周期上报增量文本；
   * 谁提供回调谁消费（工具体只管调，缺省为 no-op）。
   */
  onProgress?: (chunk: string) => void;
  /**
   * 结构化面板通道（cr-2118）：工具体推送面板快照 / JSON Patch 增量（进度、
   * 步骤、控制钮声明）——中央接线（ToolsService.execute）盖 rev 并 emit
   * tool/panel，前端按 rev 合并到工具卡。生命期 = 本次调用：崩溃即随工具行
   * 终结；结束态由工具体写进结果（output.panel）固化。文本进度仍走 onProgress。
   */
  panel?: ToolPanelChannel;
  /**
   * 执行边界档位（两态）：
   * 'full-access' = 唯一授权态，合法来源唯一 = 权限门**弹卡批准**注入
   * （知情通过即 full——弹卡 payload 含完整命令，批准即知情授权）；
   * 设置链 allow / run 缓存命中注入的是 'sandbox-access'：免弹卡但保留
   * 沙箱检查——预授权放行的是类别执行，不是解除一切检查；缺席与一切
   * 其他值 = 沙箱缺省态（所有人的执行底座，常量语义——无 per-Agent
   * 配置）。身份由调用方（loop / 门行）装配；工具行与安全行只读取。
   */
  access?: 'sandbox-access' | 'full-access';
  /**
   * 宿主桥接子调用标记：本调用由 run_code 程序内桥接、
   * 或 invoke 按名路由（渐进暴露轴）发起（非模型直接 tool_call）。开放词汇面（结构化标记
   * 供 ac-session 入账/UI 区分——tool_call_id 的 `<runId>#<seq>` 形
   * 是提示不是判据）；工具行与安全行只读取，执行面语义不变。
   */
  runCodeSubcall?: boolean;
  /**
   * 面板反向调用标记（cr-2120 P3）：本调用由自定义面板组件经 api.callTool 发起
   *（宿主 RPC panel/tool-call → 壳 admin op panel-call → tools.execute），非模型直接
   * tool_call。开放词汇面（与 runCodeSubcall 同构的结构化标记）：权限门据此走
   * panelCall 臂（ask 恒弹卡——会话 / Agent / 全局层的 allow 对组件不生效）；
   * ac-session 入账 / UI 可据此区分来源。工具行与安全行只读取，执行面语义不变。
   */
  panelCall?: boolean;
  /** 面板反向调用的来源面板 type（durable interaction kind 'panel:<type>' 的 type 段；审批卡 / 账本归因） */
  panelType?: string;
  /** 面板反向调用的来源 interaction id（show_panel 开卡返回的 interaction_id） */
  panelInteraction?: string;
  /**
   * 请求面：本 run 的 LLM 工具面名清单——loop 装配 request.tools；
   * 直接调用 / 宿主直调 / run_code 子调用桥缺席。自省类工具（help）据此限定
   * 可见集：与真 run 同源，不泄露被收窄 / 模式入口工具。工具行与安全行只读取。
   */
  face?: string[];
  /**
   * 延迟面（渐进暴露）：本轮经 invoke 按名可达的工具名——discover 按 run 事实发现、
   * 但不进 request.tools 的工具（tools 数组与无 run 事实基线逐字节一致，KV cache 前缀稳定）。
   * loop 装配 request.deferred；缺席 = 无延迟面（直接调用 / 宿主直调 / tc-programmatic）。
   * 消费面：invoke（可达集 = 本清单）、help（目录态 / 全文面含延迟面）。工具行与安全行只读取。
   */
  deferred?: string[];
  [key: string]: unknown;
}

/**
 * 工具源承诺面条目：boot 同步期可枚举的名 + schema。
 * 「boot 期承诺名与形，run 期兑现连与果」——承诺面是静态投影（零 I/O），
 * 与实际发现集对账后收敛（差异经 tools/source-changed 通知）。
 */
export interface ToolSourceFace {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * 工具源契约：schema 不能在 boot 同步期可靠枚举的工具提供方
 * 的共同形态——host-face（ipc 远程工具）与 MCP（子进程/HTTP 服务器）同构。
 *
 * 三方职责：
 *   · bootFace() —— boot 同步期可承诺的名与形（零 I/O、零连接）。注册面
 *     据此建立静态代理，模型首 run 即可见（不必等发现完成）。
 *   · discover() —— 活发现（建连 + 列举），结果与注册面对账：增 / 删 /
 *     schema 变 → 重建对应代理，并 emit `tools/source-changed`。
 * 　 · execute —— 惰性连接后转发；源不可达 = 调用时报可读错误，不阻塞 boot。
 *
 * 归属词约定：`listWithOwner()` 的 owner = 注册方 fiber 名（包名
 * 或动态插件 manifest.name），**不等于** AgentConfig.rows 的行 id。行 id →
 * 工具名的展开靠 boot 的 fiberNames 桥（行 id ↔ fiber 名）现算——本契约不
 * 引入第二套归属词汇。
 */
export interface ToolSource {
  /** 源标识（诊断与事件载荷——如 'host-face' / 'mcp:<server>'） */
  readonly source: string;
  /** boot 期承诺面（同步、零 I/O） */
  bootFace(): ToolSourceFace[];
  /** 活发现（建连列举；失败应 reject，调用方降级） */
  discover(): Promise<ToolSourceFace[]>;
}

/** 工具源对账差异（tools/source-changed 载荷） */
export interface ToolSourceDiff {
  source: string;
  /** 新发现并注册的工具名 */
  added: string[];
  /** 发现集已无、被注销的工具名 */
  removed: string[];
  /** schema/描述变更后重建的工具名 */
  changed: string[];
}

/**
 * 面板帧：snapshot 全量替换 / delta JSON Patch（add · replace · remove，JSON Pointer
 * 路径，/arr/- 追加）——同帧皆给时 snapshot 优先。内容是工具体自定的结构化数据
 *（phase / 步骤清单 / 进度 / 日志尾 / controls），前端按工具卡自渲染。
 */
export interface ToolPanelFrame {
  snapshot?: Record<string, unknown>;
  delta?: Array<{ op: 'add' | 'replace' | 'remove'; path: string; value?: unknown }>;
}

/** 工具体侧通道（中央接线注入——挂在与 onProgress 同一包装对象上） */
export interface ToolPanelChannel {
  patch(frame: ToolPanelFrame): void;
}

/** 事件载荷形状：中央接线盖 rev（单调递增）——前端据此去重 / 丢弃迟到旧帧 */
export type ToolPanelEvent = ToolPanelFrame & { rev: number };

export interface ToolResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  /**
   * 显式提交：工具请求 run 就此收束、产出即载荷——loop 在工具结果
   * 回填后见本键即不再进下一模型步，LoopRunResult.text 取 result（提交正文
   * 即文本，不取末步旁白）、LoopRunResult.submission 原样携带、账本 run-end 行落盘。
   * 只有 ok 结果生效（ok:false 的 submit 是参数纠错回填，run 照常继续）。
   * 现唯一产出方 = submit 工具行（ac-submit）；loop 只认键不认工具名——
   * 「工具请求收束」是通用机制，submit 是首个用户。
   */
  submit?: ToolSubmission;
  [key: string]: unknown;
}

/**
 * 提交载荷：status 区分做完 / 受阻（与 goal 的 completed / blocked 同义，
 * 消费方据此决定收口还是续投）；artifacts = 产出物坐标（文件路径 / 链接），
 * 给机器消费者按需拉取——正文只放结论与指引。
 */
export interface ToolSubmission {
  result: string;
  status: 'completed' | 'blocked';
  artifacts?: string[];
  /**
   * 载体工具名：由 loop 盖章（产出 submit 键的调用名），载体
   * 自身不设——「谁在要」是机制的事，载体只返结果。消费方按 deliverable.via 校验。
   */
  via?: string;
}

/**
 * 工具执行的可变载体（waterfall 拦截链的事实对象）。
 * 拦截器改写调用的唯一方式是变异本载体
 * （`execution.call = { ...call, args: {...} }`），再 `return next()`。
 * 执行身份字段（agentId/conversationId/toolCallId）随载体可见——
 * 安全行据此查 per-Agent 配置；改写时须保留身份。
 */
export interface ToolExecution {
  call: ToolCall;
}

/**
 * 工具结果变换载体（tool/transform-result waterfall 的事实对象）。
 * `result` 即最终回填给模型/通知的值；变换器直接改写它后 `next()`。
 */
export interface ToolTransform {
  /** 实际执行的调用（before-execute 改写后的最终形态） */
  call: ToolCall;
  /** 变换中的结果（工具体产出或上游变换器的中间值） */
  result: ToolResult;
  /** 工具体执行耗时（毫秒） */
  durationMs: number;
  /** 工具体抛出的原始错误（收敛为 result.error 前；成功时缺省） */
  error?: unknown;
}
