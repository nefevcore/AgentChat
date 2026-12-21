// ============================================================
// ac-llm/src/contract.ts —— LLM 域契约（纯类型，零运行时）
//
// 契约归属 owning package：谁提供 ctx.llm，谁声明本域类型与
// llm/* 事件（events.ts）。跨域消费方 `import type {} from 'ac-llm'`
// 即同时获得服务类型、域类型与事件目录的类型增强。
//
// provider 接口有意与 ac-openai-completions 的返回形状结构化
// 兼容：适配器工厂零胶水直接返回库实例。
// ============================================================

type LlmRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * 多模态附件（视觉输入一期 + M4 词表扩展）——消息旁挂的**引用**，不内联
 * base64：信封/落盘/事件/审计全链只携带几十字节的 ref，base64 物化收敛在
 * provider 适配层（ac-openai-completions / ac-anthropic-completions 构造请求体
 * 时，物化/剥离骨架 materializeAttachments 两者同源），与 api_key/meta
 * 同属"传输层键"约定——落盘与回放天然零膨胀、前缀缓存不受污染。
 * ref 词表：http(s) URL 直传 provider；其余（workspace 相对路径，如
 * `files/<agent>/_tmp/x.png`）由适配层 resolveMedia 读文件物化为
 * data: base64 URL。kind 词表（M4）→ 各协议原生块：
 *   · image —— OpenAI 兼容 image_url 块（DeepSeek/GLM 通用；GLM-4V-Flash 仅
 *     URL）；Anthropic image 块（http → source.url；data: → source.base64）；
 *   · video —— video_url 块（GLM 形状；仅 http(s) 引用——视频过大不做 base64）；
 *     Anthropic 无视频输入面 → 文本占位；
 *   · file  —— file 块（GLM 形状 {file_url|file_data, filename}）；Anthropic
 *     document 块（仅 PDF，cr-1909）。
 */
export interface LlmImageAttachment {
  kind: 'image';
  ref: string;
  mime?: string;
  filename?: string;
  /** 细节级别（DeepSeek 语义：low/high/original/auto；GLM 忽略） */
  detail?: 'low' | 'high' | 'original' | 'auto';
}

/** 视频附件（GLM video_url；仅 http(s) 引用直传，workspace 引用降级占位） */
export interface LlmVideoAttachment {
  kind: 'video';
  ref: string;
  mime?: string;
  filename?: string;
}

/** 文件附件（GLM file 块：http(s) → file_url；workspace → resolveMedia 物化 file_data） */
export interface LlmFileAttachment {
  kind: 'file';
  ref: string;
  mime?: string;
  filename?: string;
}

export type LlmAttachment = LlmImageAttachment | LlmVideoAttachment | LlmFileAttachment;

export interface LlmMessage {
  role: LlmRole;
  content: string;
  /** 协议细节透传（tool 调用关联等） */
  name?: string;
  tool_call_id?: string;
  /**
   * 多模态附件引用：provider 适配层物化为协议原生 content 块（OpenAI/GLM：
   * image_url / video_url / file；Anthropic：image / document）；非视觉模型
   * 一律剥离（纯文本路径，fail-closed）。索引签名本可透传——显式声明使契约
   * 可发现、消费方可类型化。
   */
  attachments?: LlmAttachment[];
  [key: string]: unknown;
}

/**
 * Token 用量（usage 双轨的"单次调用"轨；run 级双轨聚合见
 * ac-agent-loop 的 LoopRunUsage）。
 * 缓存字段由 provider 归一化（ac-openai-completions）：
 * DeepSeek 顶层 prompt_cache_hit/miss_tokens；OpenAI/GLM 嵌套
 * prompt_tokens_details.cached_tokens（hit=cached、miss=prompt−cached 推导）。
 */
export interface LlmUsage {
  prompt: number;
  completion: number;
  total?: number;
  /** 缓存命中的输入 token 数（provider 归一化） */
  cacheHit?: number;
  /** 缓存未命中的输入 token 数（provider 归一化） */
  cacheMiss?: number;
}

/**
 * 流式事件的上下文元数据（M13 载荷增强，地图 §2：WS 桥接过滤后台会话
 * 需要 source 细分）。调用方（agent-loop）把信封子集填进 input.meta，
 * LlmService 发射 llm/delta-* 时透传；**dispatch 时剥离**——provider
 * 请求体永远不包含本字段（透传键约定，非 OpenAI 参数）。
 * sender/source 用 string 而非 loop 域 union：llm 是 L1，不 type-import
 * 上游词汇（M19：sender=端点 id、source=拓扑类）。
 */
export interface LlmStreamMeta {
  agent?: string;
  conversationId?: string;
  sender?: string;
  source?: string;
  /**
   * run/step 身份键（2026-09-24 身份贯通）：loop 装配——runId 与 loop/run-started
   * 载荷同值；stepId = `${runId}:${index}（与本步 after-step 的
   * LoopStepRecord.stepId 同值）。delta-* 帧据此把增量按键路由到目标步
   * 载体（取代位置扫描）。dispatch 时与同族键一并剥离——不进 provider 请求体。
   */
  runId?: string;
  stepId?: string;
}

export interface LlmChatInput {
  /** 显式 provider 名；缺省按 model 路由（精确 > 前缀）。路由键——随入参
   *  到达适配层（可观测归属连接），但协议库序列化请求体前剥离、绝不进
   *  body（OpenAI 严格校验未知字段，DeepSeek/GLM 宽容；2026-09-10 openai
   *  模型全量 400 反馈的根因即本键漏进 completions 请求体） */
  provider?: string;
  model: string;
  messages: LlmMessage[];
  /** 模型可调用的工具清单（OpenAI function calling 形态） */
  tools?: LlmToolSpec[];
  temperature?: number;
  max_tokens?: number;
  /** 取消信号（透传到底层请求） */
  signal?: AbortSignal;
  /** 流式事件上下文（delta-* 载荷增强；不进 provider 请求体） */
  meta?: LlmStreamMeta;
  /**
   * 单次调用的 API key（凭据链上层注入，如 ac-credentials 的
   * llm/before-chat 订阅）：优先于适配器行构造默认。传输层键——
   * provider（ac-openai-completions）序列化请求体前剥离，绝不进 body。
   */
  api_key?: string;
  /**
   * 单次调用自定义请求头（ac-llm-pool 会话亲和注入等上层来源）：
   * 协议适配层并入传输头、同名覆盖构造默认——与 api_key 同为传输层键，
   * 序列化请求体前剥离，绝不进 body。值映射仅 string（normalize 同
   * llmProviders.headers 纪律）。
   */
  headers?: Record<string, string>;
  /** 其余参数（response_format/...）原样透传给 provider */
  [key: string]: unknown;
}

/** 工具规格（OpenAI function calling 形态，由 ToolDefinition 转换） */
export interface LlmToolSpec {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

/** 流式工具调用分片（arguments 跨分片拼接，按 index 聚合） */
export interface LlmToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  /** arguments JSON 的增量片段 */
  argumentsDelta?: string;
  /**
   * 思考签名分片级透传（cr-443 Gemini thoughtSignature；Anthropic 签名走
   * 消息级 thinkingSignature——形态不同源）：Gemini 2.5 系 functionCall
   * part 携带签名，多轮工具调用须原样回传（附在下一轮 functionCall /
   * functionResponse part）否则 400。聚合进 LlmToolCall.signature。
   */
  signature?: string;
}

/** 聚合后的完整工具调用 */
export interface LlmToolCall {
  id: string;
  name: string;
  /** JSON 字符串参数 */
  arguments: string;
  /** 思考签名（cr-443 Gemini thoughtSignature；见 LlmToolCallDelta 同名注释） */
  signature?: string;
}

export interface LlmStreamChunk {
  /** 内容增量 */
  delta: string;
  /** 推理增量（deepseek reasoning_content / glm thinking） */
  reasoning?: string;
  /**
   * 思考块签名（cr-98 Anthropic 回放；cr-440 形态校准）：signature_delta
   * 增量事件传输、thinking 块收束时发射——Anthropic 扩展思考 + 工具
   * 调用要求下一请求回传上一 turn 的 thinking 块（含签名）否则 400。
   * 透传键——消费方（loop）随 assistant 历史回填。
   */
  thinkingSignature?: string;
  /** 工具调用分片（本 chunk 携带的增量） */
  toolCalls?: LlmToolCallDelta[];
  /**
   * 步级停因（cr-1619：模型这一步为何停——原键名 `finish` 与 run 级收束词撞名，改名
   * `stopReason`）。中性词：`stop` 自然停 / `length` 截断 / `tool_calls` 要调工具；其余为
   * 适配器原值透传（Anthropic `end_turn` · `max_tokens`、Gemini `SAFETY` 等——归一
   * 现状见各适配器映射函数）。与 run 为什么停下（LoopRunResult.finish，词表
   * docs/design/session/run-finish-vocabulary.md）是两个事实。
   * cr-1761：服务端流内终止的非中性词（`error` = 适配器流 EOF 无停因哨兵；`sensitive` /
   * `network_error` / `content_filter` 网关原值）在 ac-llm chat() 收敛为 aborted + streamError
   *——它们不是「模型正常停了」，而是残缺响应。
   */
  stopReason?: string;
  usage?: LlmUsage;
}

export interface LlmChatResult {
  /** 名义 provider（拦截器短路时可能与实际执行方不同） */
  provider: string;
  model: string;
  text: string;
  reasoning?: string;
  /**
   * 流不完整标记（cr-766 中止 / cr-1042 错误收敛）：流被 abort 或流中途
   * 失败（已产出内容）——text/reasoning 是终态时刻的部分聚合（非完整
   * turn），消费方（loop）据此构造保真步记录而非丢弃。完整收束缺省。
   */
  aborted?: boolean;
  /**
   * 流失败原因（cr-1042 错误步保真）：aborted 由流中途失败（非 signal
   * 中止）收敛时携带——调用方据此区分中断与错误并透传失败文案。
   * signal 中止路径缺省（原因在 signal.reason）。
   */
  streamError?: string;
  /** 本轮聚合出的工具调用（无则空） */
  toolCalls?: LlmToolCall[];
  /**
   * 步内相位序标记（2026-09-12 卡片顺序反馈）：流式聚合时记 text 与
   * toolCalls 的首见先后——true = 正文先于工具调用分片到达（模型先口述
   * 再调工具的偶见形态）。仅 text 与 toolCalls 同时非空时有值；落盘与
   * 前端渲染据此恢复步内真实顺序（思考恒前、正文/工具卡相对序由它定）。
   */
  textBeforeTools?: boolean;
  /**
   * 思考相位时长（毫秒）：首个 reasoning 片到达 → 首个非 reasoning 片
   * （正文/工具调用分片）到达的间隔；中止时仍未离开思考相位则以最后
   * 片到达时刻收口（cr-766——思考确实持续到了中止）。无 reasoning 的
   * 调用无此键。与前端直播「已思考 · XmYs」同源定义——落盘透传，刷新
   * 后历史回放恢复耗时。
   */
  reasoningMs?: number;
  /**
   * 正文相位时长（毫秒，cr-766）：首个正文 delta 到达 → 流末（正常/
   * 中止）的间隔。与 reasoningMs 同族互补——思考/正文/工具参数三相位
   * 中本键补齐第二段；工具参数段 = elapsedMs − reasoningMs − textMs。
   * 无正文的调用无此键。
   */
  textMs?: number;
  /**
   * 本次 API 调用耗时（毫秒；dispatch 层计时：请求发起 → 流末，不含
   * 拦截链/重试退避等待）。token/秒速率统计的数据源——排除一切非 API
   * 耗时（工具执行、loop 编排），只有流时间进分母。
   */
  elapsedMs?: number;
  /** 步级停因（见 LlmStreamChunk.stopReason——流内末个带停因的 chunk 的值） */
  stopReason?: string;
  usage?: LlmUsage;
  /** 思考块签名（cr-98 Anthropic 回放；见 LlmStreamChunk 同名字段） */
  thinkingSignature?: string;
}

/** provider 实例契约：由适配器薄行经工厂注册，路由器懒实例化 */
export interface LlmProvider {
  stream(input: LlmChatInput): AsyncIterable<LlmStreamChunk>;
  /**
   * GET /models 模型发现（可选能力；四协议库实现——宿主发现面直构协议库调用）。
   * params.api_key 传输层键（凭据链上层注入；优先于构造默认）。返回条目
   * { id, contextWindow? }（cr-1881 对象化；contextWindow = 端点暴露的容量，
   * 未暴露不带）——与 ac-openai-completions 的 LlmModelEntry 结构同形
   * （协议库不依赖本包，分层纪律）。
   */
  listModels?(params: { api_key?: string }): Promise<Array<{ id: string; contextWindow?: number }>>;
  /**
   * 视觉能力探测（可选能力；模型能力元数据）：发 1×1 图最小请求，
   * 三态 true/false/undefined（未知）。不抛错——undefined 是有效载荷。
   */
  probeVision?(model: string, params: { api_key?: string; signal?: AbortSignal }): Promise<boolean | undefined>;
  /** 资源回收（路由器注销该 provider 实例时调用） */
  close?(): void | Promise<void>;
}

export type LlmProviderFactory = () => LlmProvider;

/**
 * LLM 调用的可变载体（waterfall 拦截链的事实对象）。
 * cordis waterfall 的 next() 不携带参数——拦截器改写输入的唯一方式是
 * 变异本载体（`call.input = { ...call.input, model: '...' }`），
 * 路由发生在拦截之后，改写 input 即改写路由。
 */
export interface LlmChatCall {
  input: LlmChatInput;
  /**
   * 本次 API 调用耗时（毫秒；dispatch 层回填——provider 流的纯耗时，
   * 不含重试退避等待）。chat() 聚合时读取入 LlmChatResult.elapsedMs；
   * waterfall 载体顺带回传，避免结果对象二次包装。
   */
  elapsedMs?: number;
}
