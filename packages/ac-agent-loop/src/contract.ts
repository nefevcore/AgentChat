// ============================================================
// ac-agent-loop/src/contract.ts —— Agent 循环域契约（纯类型 + 一张话语成因词表常量
// SPEECH_ORIGINS——类型闸与运行时闸同源，cr-1889；除此之外零运行时）
//
// 契约归属 owning package：谁提供 ctx.agentLoop，谁声明本域类型与
// loop/* 事件（events.ts）。跨域词汇（LlmMessage/LlmToolCall/
// LlmToolSpec/LlmUsage/ToolResult）type-import 自 owning 包——
// 类型层认识，运行时仍按服务 key 解耦（DSH 同款形态）。
//
// 设计要点：
//   · 循环是能力调用（ctx.agentLoop.run），不是事件接收方；
//   · 边界事件（before-run/before-step waterfall + after-run/after-step
//     emit）见 events.ts —— 拦截与通知分离；
//   · 工具执行走 ctx.tools.execute，自动获得 tool/before-execute
//     拦截链 —— 循环不重新实现工具拦截。
// ============================================================
import type { SessionOrigin } from 'ac-agents';
import type { LlmMessage, LlmToolCall, LlmUsage } from 'ac-llm';
import type { ToolResult, ToolSubmission } from 'ac-tools';

/**
 * 物化段（cr-888 快照正文条目）：PromptSection 注册面求值结果的冻结——
 * text 恒静态串，段序由快照内 order 承载（SECTION_ORDER 具名位同源）。
 */
export interface FrozenPromptSection {
  /** SECTION_ORDER 具名段位名 */
  name: string;
  /** 具名 order（快照内承载段序） */
  order: number;
  /** 求值后的静态文本 */
  text: string;
  /** 注册行 id（cr-1802 组成透视的来源标注；CALLER 前缀段无；cr-1802 前物化的存量快照缺席） */
  owner?: string;
}

/**
 * 发送方拓扑类（信封：'user' 直答 / 'agent' 委托 / 'event' 机制触发）。
 * M19 起与身份分离——`sender` 携带端点 id，`source` 只标记来源语义
 * （ws-bridge 后台过滤 / 自动唤醒判定 / session 事件行三个消费方依赖）。
 */
export type LoopSource = 'user' | 'agent' | 'event';

/**
 * 话语成因词单源（cr-1889）：端点直接发言——「本轮为何存在」= 某端点对某端点
 * 说了话（user 直答 / Agent 委托 / 群成员发言同词：谁在说由 source + sender
 * 分辨，origin 不复述）。两道闸同源派生：类型闸（DeliverOptions.origin 收窄为
 * EventOrigin）+ 运行时闸（deliver 分流前对话语词 throw——各消费方自声明的
 * 窄接口 origin?: string 编译期闸不覆盖）。
 */
export const SPEECH_ORIGINS = ['direct'] as const;
export type SpeechOrigin = (typeof SPEECH_ORIGINS)[number];

/**
 * run 成因（cr-1238 B5——与 source 正交的机制维度）：哪台因果机器点的火。
 * source 是拓扑（谁发的），origin 是机制（为何存在）——cr-1179 病根即
 * 机制注入混在 source='user' 里无法分辨。触发面自带声明：话语 = 信封
 * payload.meta.origin（发信点显式写 'direct' / 任务首信 'task' / 'subagent'），
 * 事件 = EventEnvelope.origin（必填，cr-1520）；缺席不猜——loop 入口最后防线
 * 盖 'mechanism' + warn（未知 = 无人 = fail-closed，cr-1889 极性翻转，取代
 * cr-1238 的「按 source 盖 viewer」缺省章）。'inbound'（cr-1403）= 入向通道
 * 判定 run 成因——首信带此词即入 SESSION_ORIGINS 判「无人」会话身份。
 * 会话身份（session.json.origin）是另一个事实，经 sessionOrigin 独立透传，
 * 不再压进本字段。
 */
export type RunOrigin =
  | SpeechOrigin // 端点直接发言（人 / 机由 source 分辨）
  | 'timer'       // 定时唤醒
  | 'archive'     // 归档整理
  | 'subagent'    // 子 Agent 任务（铸子身份路径——子壳内 run 的成因）
  | 'task'        // agent 端点任务 session 首信（target 形态：向既有 Agent
                 // 开新 uuid session 的首信，对偶 'direct' = 端点首信；
                 // cr-1364 B0 铺词，落地批 B4）
  | 'inbound'     // 入向通道判定 run（cr-1403 P1.5：外部 IM 消息触发的判定
                 // 会话——判定 run 判「无人」走无人兜底，非用户直答）
  | 'bench'       // 评测跑批
  | 'goal'        // goal 自动轮
  | 'job'         // 后台任务唤醒
  | 'interaction' // 交互回投（ask_questions 答复等）
  | 'plugin'      // 插件续跑信（cr-1520 批 A5：插件装卸后宿主注入的续跑事件——
                  // EventEnvelope.origin 词，原以 sender:'host' 伪造投递）
  | 'dream'       // dream 整理轮（cr-1520 批 A5：ac-memory/dream.ts 已在用的类型外泄词入表）
  | 'mechanism';  // 其余机制注入（技能加载/上下文注入/记忆等）；loop 入口最后防线缺省词

/** 事件成因词 = RunOrigin 去掉话语词（EventEnvelope.origin / DeliverOptions.origin 的合法值） */
export type EventOrigin = Exclude<RunOrigin, SpeechOrigin>;

export interface LoopRunRequest {
  /**
   * run 身份键（2026-09-24 身份贯通）：run 级事件的稳定身份——run-started/
   * after-run 载荷、step 级 envelope、llm 流式 meta、ToolCall 全系携带同一值。
   * 调用方可自带（幂等续跑对账等场景）；缺省由 loop 在 run() 入口铸造并
   * 塞回 request。前端据此把流式帧键控路由到目标载体，取代位置/名字/
   * 内容前缀猜测（重复卡片/挂靠异常的根治面）。
   */
  runId?: string;
  /** 发起方标识（Agent id 等；事件过滤/诊断用，可空；扩展插件经它查 AgentConfig.settings） */
  agent?: string;
  model: string;
  provider?: string;
  /** 完整会话历史（含最新 user 消息；system 建议放 request.system） */
  messages: LlmMessage[];
  /** 系统提示词（段贡献经 agentLoop.registerPromptSection 注册，run() 入口
   *  按 SECTION_ORDER 组装进本字段；调用方直传值作前缀段保留） */
  system?: string;
  /**
   * 物化段集（cr-888 singles 前缀快照）：在场时 run() 入口跳过 PromptSection
   * 注册面求值，直接按本数组组装 system——快照 = 求值结果的冻结，正文跨
   * run 字节恒定。调用方 = ac-shell-conversation（singles 物化对账）；其余
   * 调用方恒缺席。与 system 并存时 system 作前缀段照常拼接。
   */
  frozenSections?: FrozenPromptSection[];
  /** 暴露给模型的工具名清单；缺省 = 全部已注册工具 */
  tools?: string[];
  /**
   * 最大步数（对齐 src trigger/receive 双模式）：
   *   · > 0 = trigger 模式上限（达到即 finish='max-steps'，防自主推理失控）
   *   · 缺省 / 0 = receive 模式不限步（靠"无工具调用"自然收束）
   */
  maxSteps?: number;
  /**
   * 步序基数（cr-1804）：本次调用首个步的序号（缺省 0）。续跑（cr-667 同 runId
   * 原地续跑）传存量最大步 + 1——步序 / stepId 续接，不与中断段撞键。
   * maxSteps 预算按本次已走步数计，与基数无关。
   */
  stepBase?: number;
  /**
   * LLM 采样参数（M15：per-Agent 调参面——router 从 AgentConfig.llmParams
   * 解析注入；白名单键在每步 llm.chat 透传给 provider。键集见
   * ac-agents LLM_SAMPLING_KEYS——模型路由键（model/provider）不在此）。
   */
  llmParams?: Record<string, unknown>;
  /**
   * 信封拓扑（L3）：发送方身份 + 会话键。
   * M19 全对键桶模型：user 只是端点之一，不再特殊化——
   *   · sender = 发送方端点 id（用户直答 = user 虚拟 Agent id；
   *     委托 = 发起 Agent id；机制触发 = 目标自身，自会话语义）；
   *   · source = 拓扑类（'user' 直答 / 'agent' 委托 / 'event' 机制触发）；
   *   · conversationId 是会话归属键——对桶 `pairKey(a, b)`（排序 `~`
   *     连接，自会话 = a~a）、群 = 组 id、独立会话 = sid。
   */
  sender?: string;
  /** 发送方拓扑类（缺省按 sender 推导：未知 id 视作 'user'） */
  source?: LoopSource;
  /**
   * run 成因（cr-1238 B5）：触发面自带声明（话语 = 信封 meta.origin / 事件 =
   * 信封本体 origin）；缺席 = loop 入口最后防线盖 'mechanism' + warn（cr-1889
   * 极性翻转：未知 = 无人 = fail-closed）。随账本 run 行持久化（读侧消费面从
   * 行读——归档文案/计时锚/回放），不外漏进 provider。
   */
  origin?: RunOrigin;
  /**
   * 会话身份（cr-1889）：这个会话为何存在——session.json.origin 首见固化的
   * SESSION_ORIGINS 词（ac-agents sessionOriginOf 归一后的值；对桶键 / 机制轮
   * 首信 / 存量无快照 = 缺席）。与 origin（本轮为何存在）正交：门的应答可达
   * 判定 / 审批臂选择 / auto-title 读它，会话身份不再压过来由。壳 driveRun
   * 装配（ToolCall.sessionOrigin / run-started 帧透传）；宿主直调缺席。
   */
  sessionOrigin?: SessionOrigin;
  /** 会话归属键（缺省 = pairKey(sender, agent) 即直答对桶；群/独立显式传键） */
  conversationId?: string;
  /**
   * 机制标记透明通道（M20，对齐 src META_ARCHIVE_REVIEW）：调用方（归档
   * 整理等机制 run）经它向下游消费者声明"本 run 不入会话账 / 不记
   * usage / 不进上下文视图"。已知键：ARCHIVE_REVIEW_META（ac-core-utils
   * 导出——cr-318 下沉，
   * 值 = 'archive-review'，约定值 true）。不外漏进 provider——loop 构造
   * llm.chat 的 meta 是显式字段，request.meta 不参与。
   */
  meta?: Record<string, unknown>;
  /**
   * 干跑标记（cr-1233）：previewSystemPrompt 等只读预览面——请求真实过
   * loop/before-run waterfall（装配链需真实生效），但副作用型订阅者
   * （datetime 时间行落盘 / env-pulse 水位初始化与 delta 注入 / memory
   * 水位推进）必须早退：干跑落账会凭空创建会话（哨兵键直接物化成真）
   * 且吃掉水位——真实 run 将丢失本该收到的注入。
   */
  dryRun?: boolean;
  /**
   * run 执行档位（cr-1082 两态化）：'full-access' = 唯一授权值，合法
   * 来源 = 权限门注入（设置链 allow / 弹卡批准 / run 缓存命中——门在
   * tool/before-execute 变异 execution.call，不经 run 装配位）；本字段
   * 为历史装配位保留（写方已退役，遗留读方剥除）。沙箱 = 缺席。
   */
  access?: 'sandbox-access' | 'full-access';
  /**
   * 回放步（cr-1643 乙 §3.5）：run 的第 0 步不是模型步——按批准记录原样执行
   * 此前被中断的工具调用（工具名 + 开卡时落盘的参数），把 assistant{tool_calls}
   * + tool 协议对追加进工作数组后进入正常模型步。调用方 = ac-shell-conversation
   *（续跑事件 meta.approval → 本字段）；门据 meta.approvalOf 兑现。
   * 全部项在**一个**回放步里执行（I6 步级续跑——同一步的并行调用不拆步，
   * LLM API 不支持一步的 tool_use/tool_result 配对被拆散到多步）。
   */
  replay?: Array<{ name: string; args: Record<string, unknown>; approvalOf: string }>;
  /**
   * 外部中止信号：循环在每个 step 边界检查（含首步之前）——已中止即
   * finish='interrupted' + interruptReason{type:'user-abort'}，已完成的步保留。
   * M11 起 signal 同时透传给工具调用（bash 超时/取消、长任务可中止）；
   * 进行中的 llm.chat 仍在 step 边界检查。
   */
  signal?: AbortSignal;
}

/**
 * 中断原因（finish='interrupted' 时必带）。
 * type 是开放词汇，已知值：'user-abort'（request.signal 中止）。
 */
export interface LoopInterruptReason {
  type: string;
  /** 人类可读细节（如 signal.reason 的 message） */
  reason?: string;
}

/**
 * 注入体元数据（cr-1251 注入词汇收口）：生产方随注入体声明「注什么」——
 * label/injectSource 供落账行与直播卡渲染，payload 供问答卡等结构化面，
 * requestId 供信封关联（busy-steer 观测/去重），replay 为回放档词
 * （cr-1104 注册制——缺省 wrapper）。统一走 loop 消费点发射，落账方
 * （ac-ledger 订阅 inject-consumed）随行落盘。
 */
export interface InjectMeta {
  /** 注入来源词（落账行 injectSource / UI 卡片 kind——开放词汇） */
  injectSource: string;
  /** 事件成因词（cr-1579：事件信封 steer 并入时随行——落账行/直播帧 origin，
   *  与 injectSource='event' 配套：事件行判据是 source='event' + origin 词） */
  origin?: string;
  /** 人读文案（直播卡与刷新历史同源） */
  label?: string;
  /** 注入身份键（缺席由 loop 铸造——直播帧与落盘行同锚） */
  injectionId?: string;
  /** 结构化数据面（如问答卡 Q/A） */
  payload?: unknown;
  /** 信封关联键（busy-steer 注入行与 viewer 域同键 user 行关连） */
  requestId?: string;
  /** 回放档词（cr-1104——缺省 wrapper） */
  replay?: 'original' | 'wrapper' | 'none';
}

/**
 * 注入面（cr-1251）：before-run waterfall 上的统一注入口——
 * 生产方只声明「注什么」，消息进数组的位置与时机由 loop 决定，
 * 消费点统一发射 loop/inject-consumed（落账对齐模型消息序）。返真 = 注入
 * 受理（dryRun 拒收——预览不落账不注水）。
 */
export interface InjectFace {
  (message: LlmMessage, meta: InjectMeta): boolean;
}

/** run 的可变载体（loop/before-run waterfall 的事实对象） */
export interface LoopRunCall {
  request: LoopRunRequest;
  /**
   * 注入面（cr-1251）：替代直接改写 request.messages 的注入通道——
   * 在场性由 loop 装配（无 steerQueue 场景〔宿主直调〕缺席 = 只读 call）。
   */
  inject?: InjectFace;
}

/**
 * run 相位（cr-1611，run-state-conversation-buckets §二）：run 只在三件事之间
 * 切换——排队（未起 run，归会话队列）/ thinking（模型调用在途）/ acting
 * （工具执行中）。**没有等人态**：等人是会话的待办事实，不是 run 的状态。
 */
export type LoopRunPhase = 'thinking' | 'acting';

/**
 * 相位事实（agentLoop.phaseOf 同步读——相位是循环的状态而非通知，不另发
 * 事件）。每次转移整体替换（不可变快照，消费方读到的恒为某一相位的定值）；
 * run 收束即清除，不落盘（壳崩了在途相位随 run 消失——孤儿 run 由账本识别）。
 */
export interface LoopRunPhaseFact {
  runId: string;
  phase: LoopRunPhase;
  /** 进入当前相位的时刻 */
  since: number;
  /** 已完成步数 */
  step: number;
  /** phase = acting 时非空：在途工具（同一步可并发一组，全部结束才切回 thinking） */
  tools: Array<{ name: string; startedAt: number }>;
}

export interface LoopStepRecord {
  /** 步序（0 起） */
  index: number;
  /**
   * 步身份键（2026-09-24 身份贯通）：= `${runId}:${index}（loop 在步收束时
   * 盖章）。llm 流式 meta 的 stepId 与之同值——前端 delta 帧按键直达步
   * 载体；journal 落盘透传（SessionStepRecord.stepId），历史合并键控对齐。
   */
  stepId?: string;
  text: string;
  reasoning?: string;
  /** 本步模型产出的工具调用 */
  toolCalls: LlmToolCall[];
  /** 工具执行结果（与 toolCalls 一一对应） */
  toolResults: ToolResult[];
  /**
   * 步内相位序标记（源自 llm 聚合的 LlmChatResult.textBeforeTools）：
   * true = 本步正文先于工具调用分片到达。text 与 toolCalls 并存时落盘
   * 并透传前端——思考过程卡片的步内渲染序（思考恒前；正文/工具卡
   * 相对序由本标记定）。缺省/无值 = 正文后于工具（常见形态）。
   */
  textBeforeTools?: boolean;
  /**
   * 思考相位时长（毫秒；源自 llm 聚合的 LlmChatResult.reasoningMs）：
   * 首个 reasoning 片到达 → 首个非 reasoning 片到达的间隔（中止时以
   * 最后 reasoning 片收口，cr-766）。落盘透传——前端历史回放据此恢复
   * 「已思考 · XmYs」耗时（与直播同源定义）。
   */
  reasoningMs?: number;
  /**
   * 正文相位时长（毫秒，cr-766；源自 LlmChatResult.textMs）：首个正文
   * delta → 流末的间隔。与 reasoningMs 同族——步内相位粒度（思考/
   * 正文/工具参数）的第二段。落盘透传。
   */
  textMs?: number;
  /**
   * 本步 LLM 流不完整（cr-766 中止 / cr-1042 错误）：text/reasoning 是
   * 终态时刻的部分聚合——工具调用可能不完整（参数 JSON 截断），loop
   * 跳过其执行。落盘透传——读侧（续跑/轨迹重建）据此剔除不完整
   * tool_calls。
   */
  aborted?: boolean;
  /**
   * 流失败原因（cr-1042 错误步保真）：aborted 由流中途失败（非 signal
   * 中止）收敛时携带——run 收束归因错误（error + 原因）的判据。
   * signal 中止路径缺省。
   */
  streamError?: string;
  /**
   * 本步 API 调用耗时（毫秒；源自 llm 的 LlmChatResult.elapsedMs——
   * 请求发起→流末的纯流时间，不含工具执行与编排）。落盘透传，
   * run 级经 LoopRunUsage.elapsedMs 累加，速率 = total 累加 token / 累加耗时。
   */
  elapsedMs?: number;
  /**
   * 思考块签名（cr-98 Anthropic 回放）：Anthropic 扩展思考 + 工具调用
   * 要求下一请求回传上一 turn 的 thinking 块（含签名）否则 400。落盘
   * 透传——assistant 历史装配时随 reasoning 回填（assistantOf）。
   */
  thinkingSignature?: string;
  usage?: LlmUsage;
  /**
   * 本步实际路由到的 provider（cr-1775：LlmChatResult.provider——路由器解析名，
   * 拦截器短路无法路由时为 '(intercepted)'）。run 级 provider（LoopRunResult.provider）
   * 的取源；不落盘步级行。
   */
  provider?: string;
  /**
   * 步级停因（cr-1619：模型这一步为何停——原键名 `finish` 与 run 级收束词撞名；取自
   * LlmChatResult.stopReason，词表与归一现状见 ac-llm LlmStreamChunk.stopReason）。
   * 与 run 为什么停下（LoopRunResult.finish）是两个事实。
   */
  stopReason?: string;
  /**
   * 步完成时刻（epoch ms；loop 在步收束时盖章）。落盘步级时序锚：
   * 收束行把整轮 run 折叠为单行 steps[]，中途插行（send_agent 投递/
   * 机制通知）与步的相对位置只有靠步级 ts 才能在前端展开时恢复
   * （2026-09-02 反馈：渲染序与落盘序不一致）。
   */
  ts?: number;
}

/** step 的可变载体（loop/before-step waterfall：可改写本步消息） */
export interface LoopStepCall {
  /**
   * 发起 Agent id（查 AgentConfig.settings 用；宿主直调/子代理 = undefined）
   * ——与 LoopStepTransform.agent 同款步级身份通道（M25 §3.1 补齐：
   * 域内唯一身份缺口；不加 envelope——各按真实需要出生）。
   */
  agent: string | undefined;
  messages: LlmMessage[];
  /**
   * 会话键（2026-09-05 出生）：run 信封正典透传——步级注入类监听器
   * （ac-skill /name 手势）解析会话上下文（singles 工作区技能）用；
   * 宿主直调 = undefined。
   */
  conversationId?: string;
}

/**
 * 步记录变换载体（loop/transform-step waterfall 的事实对象）。
 * 安全审查/脱敏 seam：`step` 即最终入档/通知的步记录；
 * 变换器直接改写它后 `next()`，替换则整体赋值。
 */
export interface LoopStepTransform {
  /** 发起方 Agent id（查 AgentConfig.settings 用；可空） */
  agent: string | undefined;
  /** 变换中的步记录 */
  step: LoopStepRecord;
}

/**
 * 轮结果变换载体（loop/transform-run waterfall 的事实对象）。
 * 安全审查/脱敏 seam：`result` 即最终返回/通知的轮结果
 * （router 回复文本、ac-session 入账均取变换后的值）。
 */
export interface LoopRunTransform {
  /** 原始请求（只读参考） */
  request: LoopRunRequest;
  /** 变换中的轮结果 */
  result: LoopRunResult;
}

/**
 * run 级用量聚合（双轨制，src accumulateUsage 语义原样——资产 #10）：
 *   · 覆盖轨：prompt/total = 最后一步的值（当次上下文大小；归档阈值判断
 *     依据——累加会把各步上下文之和误判为单次大小）
 *   · 累加轨：promptAccumulated/totalAccumulated/completion/cache/steps
 *     （展示总用量；跨 step 计量才有意义）
 */
export interface LoopRunUsage {
  /** 当次上下文输入 token（覆盖 = 最后一步） */
  prompt: number;
  /** 补全输出 token（累加 = 全部步之和） */
  completion: number;
  /** 当次上下文总 token（覆盖 = 最后一步；无 usage 的步不计） */
  total?: number;
  /** 累加轨：全部步 prompt 之和 */
  promptAccumulated: number;
  /** 累加轨：全部步 total 之和 */
  totalAccumulated?: number;
  /** 缓存命中输入 token（累加；provider 归一化字段透传） */
  cacheHit?: number;
  /** 缓存未命中输入 token（累加） */
  cacheMiss?: number;
  /** ReAct 步数（有 usage 供给的步计数） */
  steps: number;
  /**
   * 累加轨：全部步 API 流时间之和（毫秒；步耗时见 LoopStepRecord.elapsedMs）
   * ——token/秒速率的分母。只含 LLM API 流时间：工具执行、loop 编排、
   * 重试退避均不计入（速率评估只关心 API 本身）。
   */
  elapsedMs?: number;
}

/**
 * run 收束词（cr-1616 全链同一词表：账本 run-end 行 / 收束帧 / 任务账同拼写，
 * 契约见 docs/design/session/run-finish-vocabulary.md；类型单源在 ac-ledger-core
 * RunFinish——本包受依赖方向限制不反向引用，字面量并存由 ac-ledger 用例对拍）。
 * 只陈述循环为何停下，不评价任务成没成；与步级 LoopStepRecord.stopReason（模型这一步
 * 为何停）是两个事实。
 */
export type LoopFinish = 'completed' | 'max-steps' | 'veto' | 'error' | 'interrupted';

export interface LoopRunResult {
  steps: LoopStepRecord[];
  /** 最后一步的文本（无步时为空） */
  text: string;
  /**
   * run 墙钟耗时（毫秒，cr-772；execute 起点收束——含步间编排/工具执行）。
   * 历史耗时锚：随终稿行 runMs 持久化，前端历史链栏「用时」段的权威值
   * （直播期由 runCalibMs 校准对承担，两路同口径：run 首 user 行时刻 → 收束）。
   */
  wallMs?: number;
  /**
   * completed 自然收束 · max-steps 步数预算耗尽 · veto before-run 拦截 ·
   * error 循环异常 · interrupted 外部 signal 中止（ADR-2 最小中断方案）
   */
  finish: LoopFinish;
  error?: string;
  /** finish='interrupted' 时的中断原因（ADR-2） */
  interruptReason?: LoopInterruptReason;
  /** 全部步的用量聚合（双轨制，见 LoopRunUsage） */
  usage: LoopRunUsage;
  /**
   * 本 run 实际路由到的 provider（cr-1775：末个模型步的 LoopStepRecord.provider；
   * 无模型步〔起跑前中断〕回落 request.provider）。与 model（request.model）同为
   * 账本 run-end 行 / usage 计量的归属键；两处皆无故缺席。
   */
  provider?: string;
  /**
   * 显式提交载荷（cr-1918）：run 由 submit 工具收束时在场——text 即其 result。
   * finish 仍为 completed（提交是模型主动结束，循环停因不变）；**缺席 ≠ 失败**：
   * 它是消费面的判据「产出未经显式确认」（需显式产出的会话〔任务 / 委派〕
   * 据此把 completed-无提交读作未确认完成）。
   */
  submission?: ToolSubmission;
}

/**
 * 工具结果里的显式提交（cr-1918）：首个 ok 且带 submit 键者；ok:false 的
 * submit 是参数纠错回填（run 照常继续，模型下一步修正）。
 */
export function submissionOf(results: ReadonlyArray<ToolResult>): ToolSubmission | undefined {
  for (const r of results) {
    if (r.ok && r.submit !== undefined) return r.submit;
  }
  return undefined;
}
