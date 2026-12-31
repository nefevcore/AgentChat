// ============================================================
// ac-openai-completions —— OpenAI 兼容 chat completions 纯库
//
// 共享协议实现库，不是 provider / 插件行：不注册任何 ctx.llm provider、
// 无 cordis 依赖、不出现在 cordis.yml——provider 注册唯一入口是
// ac-llm-pool（配置驱动的 llmProviders 池）。新增 OpenAI 兼容连接 =
// 在 config 加池条目，不是写新行。
//
// 构造零 I/O（懒连接由路由器触发首次调用时发生）。openai / deepseek /
// glm 三个适配器薄行与 ac-llm-pool 共用本库；返回形状与 ac-llm（LLM 域
// 契约 owning package）的 LlmProvider 结构化兼容——工厂零胶水直接返回实例。
// attachments 物化/剥离骨架 materializeAttachments 为协议无关单源：
// 本库与 ac-anthropic-completions 值导入共用，门控/上限/预算/占位同源，
// 块形状由各库 toBlock 回调按自家线格式落。
// ============================================================

export interface CompletionsOptions {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  headers?: Record<string, string>;
  /**
   * 鉴权头名（云部署型，如 Azure）：缺省 undefined = 标准 Authorization Bearer；
   * 'api-key' = Azure resource key 形态（裸 key 值，无 Bearer 前缀）。key 值
   * 仍经凭据注入（api_key 参数）——本字段只指定头名。
   */
  authHeader?: string;
  /**
   * 无进展超时毫秒（缺省 180000；≤0 禁用）。建连、响应头、每条 SSE
   * data 事件都会刷新计时器——活跃长生成不限总时长（总时长封顶会错杀
   * 慢模型长输出）；但代理滴流 keep-alive 字节 / SSE 注释行不算进展
   *（半开连接在窗口内必被中止，run 永不因死流挂死）。
   * 与调用方 signal 并集（任一先中止即中止）。
   */
  timeoutMs?: number;
  /** 注入 fetch（测试用）；缺省全局 fetch */
  fetchImpl?: typeof fetch;
  /**
   * 视觉模型清单（精确匹配 > 前缀 `m-`/`m/` > 通配 `*`）：命中才把
   * user 消息的 attachments 物化为多模态 content 块（image_url /
   * video_url / file）；未命中/未配置一律剥离 attachments（纯文本路径
   * ——非视觉模型收到媒体块会 400，fail-closed 剥离保证不炸请求）。
   * 共享一条连接混跑文本/视觉模型时按清单分流；整条连接都是视觉模型
   * 可用 `['*']`。
   */
  visionModels?: string[];
  /**
   * 媒体引用物化器（workspace 相对路径 → data: base64 URL 等）。
   * http(s) 引用不经此直传；未注入/返回 undefined/抛错 → 该附件降级为
   * 文本占位块（不炸整轮请求）。
   */
  resolveMedia?: (ref: string, signal?: AbortSignal) => Promise<string | undefined>;
  /**
   * 接口格式（对齐 DSH/pi-ai 的 openai-responses 面）：
   *   · 'completions'（缺省）—— POST {base}/chat/completions；
   *   · 'responses' —— POST {base}/responses（OpenAI 新模型 / xAI 等
   *     支持的格式）。请求体与事件流在本库内转换，调用方继续用
   *     messages 进 / CompletionsChunk 出的同一契约（含工具调用回放、
   *     usage/缓存字段归一）。端点不支持该格式时如实报 HTTP 错。
   */
  api?: 'completions' | 'responses';
}

/**
 * 多模态附件引用（结构化兼容 ac-llm 的 LlmAttachment——纯库零依赖，
 * 形状本地声明；ac-anthropic-completions 值导入同一声明）：ref = http(s) URL
 * 直传；其余（workspace 相对路径）经 resolveMedia 物化为 data: base64 URL。
 * kind 词表经骨架 materializeAttachments 分发到各库 toBlock——本库：
 * image → image_url 块；video → video_url 块（GLM；仅 URL）；file → file 块
 *（GLM {file_url|file_data, filename}）。
 */

export interface CompletionsAttachment {
  kind: 'image' | 'video' | 'file';
  ref: string;
  mime?: string;
  filename?: string;
  detail?: string;
}

/** OpenAI 兼容多模态 content 块（attachments 物化后的请求体形态） */
export interface CompletionsContentPart {
  type: string;
  text?: string;
  image_url?: { url: string; detail?: string };
  video_url?: { url: string };
  file?: { file_url?: string; file_data?: string; filename?: string };
  [key: string]: unknown;
}

export interface CompletionsMessage {
  role: string;
  content: string | CompletionsContentPart[];
  /** 传输层键：构造请求体前物化/剥离，绝不进 body */
  attachments?: CompletionsAttachment[];
  [key: string]: unknown;
}

export interface CompletionsUsage {
  prompt: number;
  completion: number;
  total?: number;
  /** 缓存命中的输入 token 数（provider 归一化；与 ac-llm LlmUsage 结构兼容） */
  cacheHit?: number;
  /** 缓存未命中的输入 token 数 */
  cacheMiss?: number;
}

export interface CompletionsToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

export interface CompletionsToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface CompletionsChunk {
  delta: string;
  /** 推理增量（deepseek reasoning_content / glm thinking） */
  reasoning?: string;
  /** 工具调用分片（arguments 跨分片拼接，按 index 聚合） */
  toolCalls?: CompletionsToolCallDelta[];
  /** 步级停因（中性词——见 ac-llm LlmStreamChunk.stopReason）：OpenAI finish_reason 原值 */
  stopReason?: string;
  usage?: CompletionsUsage;
}

export interface CompletionsChatResult {
  model: string;
  text: string;
  reasoning?: string;
  toolCalls?: CompletionsToolCall[];
  /** 步级停因（见 CompletionsChunk.stopReason） */
  stopReason?: string;
  usage?: CompletionsUsage;
}

export interface CompletionsRequest {
  model?: string;
  messages: CompletionsMessage[];
  signal?: AbortSignal;
  /**
   * 单次调用覆盖 API key（凭据链上层注入；优先于构造参数）。
   * 传输层键——序列化请求体前剥离，绝不发给服务端 body。
   */
  api_key?: string;
  /**
   * 路由键（ac-llm 的显式 provider 指定，`name@model` 引用拆分而来）。
   * 传输层键——同 api_key 纪律，序列化请求体前剥离：OpenAI 对未知顶层
   * 字段严格 400（DeepSeek/GLM 宽容）——本键漏进 completions 请求体会致
   * openai 模型全量 400。
   */
  provider?: string;
  /**
   * 单次调用自定义请求头（上层按会话/网关注入，如 x-opencode-session）：
   * 并入本条请求，同名覆盖构造默认（this.headers）与内置
   * content-type/authorization。传输层键——序列化请求体前剥离，绝不进 body。
   */
  headers?: Record<string, string>;
  /** 其余参数（temperature/max_tokens/tools/...）原样透传 */
  [key: string]: unknown;
}

import { LlmHttpError, parseRetryAfter } from 'ac-error-core';
import { sanitizeJsonLine } from 'ac-text-budget'; // lone surrogate 请求体清洗（防线3）

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_TIMEOUT_MS = 180_000;
/** 单条消息附件上限（与 web-api deliver 入口校验对齐；超出部分降级为溢出行） */
const MAX_ATTACHMENTS_PER_MESSAGE = 50;
/**
 * 单次请求物化媒体字节上限（对齐 pi-ai maxRequestImageBytes 默认）：
 * 历史图片每轮重编码进请求体，不封顶将撞网关请求体上限（413）后
 * 会话永久无法完成任何请求。超限附件降级为溢出行提示（不炸请求）。
 */
const MAX_MATERIALIZED_MEDIA_BYTES = 20 * 1024 * 1024;
/**
 * 视觉能力探测图（1×1 PNG data URL）：与真图同一物化路径（base64
 * image_url 块）——探测结论即"本管线能否给它发图"。注：GLM-4V-Flash
 * 这类"仅 URL"模型会 400 → 判非视觉（对本管线的 workspace 物化确实如此）。
 */
export const PROBE_IMAGE_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * 模型名 × 模式清单匹配（视觉门控单源）：精确 > 前缀 `m-`/`m/`（与
 * llm 路由同款）> 通配 `'*'`。空清单/未定义 = 恒 false。
 * 导出供 ac-llm 服务查询口复用（系统提示词模型能力注入等消费面与
 * 适配层门控同一判定，防两处漂移）。
 */
export function modelMatchesPatterns(model: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  if (patterns.includes(model) || patterns.includes('*')) return true;
  return patterns.some((m) => model.startsWith(`${m}-`) || model.startsWith(`${m}/`));
}

/** 骨架产出的文本块（正文 / 占位 / 溢出行共用形状） */
export interface MaterializeTextBlock { type: 'text'; text: string }

/** 骨架入参消息（协议库消息类型的公共面：role + content + 传输层 attachments 键） */
export interface MaterializeMessage {
  role: string;
  content: unknown;
  attachments?: unknown;
  [key: string]: unknown;
}

/**
 * attachments 物化/剥离骨架（协议无关单源）：传输边界的唯一变换，块形状由
 * toBlock 按协议落。缺此骨架时 anthropic 原生线格式无对应物化——图片静默
 * 丢弃且 attachments 键漏进请求体。
 *   · 无任何 attachments → 原样返回（既有请求体字节不变）；
 *   · 视觉模型（vision）+ user 消息 → content 物化为块数组：正文 text 块在前，
 *     其后逐附件 toBlock(a, data)。data 语义：http(s) 引用 = ref 直传（不经
 *     resolveMedia）；workspace 引用 = resolveMedia 产物（data: URL），未注入 /
 *     抛错 / 返回 undefined → data 为 undefined，由 toBlock 落降级占位；单条消息
 *     超出 50 个附件的部分降级为溢出行（与 deliver 入口上限对齐）；
 *   · 非视觉模型 / 非 user 角色 → 剥离 attachments 保留原 content（非视觉模型
 *     收到媒体块即 400；图片仅 user 位合法）。
 * attachments 键本身永不进 body（GLM 消息对象 additionalProperties:false；
 * Anthropic 拒未知字段）。
 */
export async function materializeAttachments<B>(
  messages: MaterializeMessage[],
  opts: {
    vision: boolean;
    /** 已知触发 provider 400 的媒体引用（跳过 + 「已跳过」占位） */
    badRefs: ReadonlySet<string>;
    resolveMedia?: CompletionsOptions['resolveMedia'];
    toBlock: (a: CompletionsAttachment, data: string | undefined) => B | Promise<B>;
    signal?: AbortSignal;
    /** 出参：本次真正进体的媒体 ref（400 失败归因用） */
    mediaRefsOut?: string[];
  },
): Promise<MaterializeMessage[]> {
  if (!messages.some((m) => Array.isArray(m.attachments) && m.attachments.length > 0)) {
    return messages;
  }
  const out: MaterializeMessage[] = [];
  for (const m of messages) {
    const { attachments: _attachments, ...rest } = m;
    const atts = (Array.isArray(_attachments) ? _attachments : []).filter(isAttachment);
    if (atts.length === 0 || !opts.vision || m.role !== 'user') {
      out.push(rest); // 剥离路径：content 原样（[附件] 路径文本行兜底）
      continue;
    }
    // 已知坏引用直接跳过（已坐实触发 provider 400）
    const bad = atts.filter((a) => opts.badRefs.has(a.ref));
    const usable = atts.filter((a) => !opts.badRefs.has(a.ref));
    let overflow = usable.length > MAX_ATTACHMENTS_PER_MESSAGE ? usable.length - MAX_ATTACHMENTS_PER_MESSAGE : 0;
    const blocks: Array<B | MaterializeTextBlock> = [];
    if (typeof rest.content === 'string' && rest.content !== '') {
      blocks.push({ type: 'text', text: rest.content });
    }
    // 物化字节封顶（见 MAX_MATERIALIZED_MEDIA_BYTES）——超限附件降级溢出行
    let mediaBytes = 0;
    const kept: Array<{ a: CompletionsAttachment; data: string | undefined }> = [];
    for (const a of usable.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
      const data = await mediaDataOf(a, opts.resolveMedia, opts.signal);
      const size = data !== undefined ? data.length : 0; // data: URL ≈ base64 后字节
      if (mediaBytes + size > MAX_MATERIALIZED_MEDIA_BYTES) {
        overflow += 1;
        continue;
      }
      mediaBytes += size;
      kept.push({ a, data });
    }
    for (const { a, data } of kept) {
      blocks.push(await opts.toBlock(a, data));
      if (opts.mediaRefsOut !== undefined) opts.mediaRefsOut.push(a.ref);
    }
    if (bad.length > 0) {
      blocks.push({
        type: 'text',
        text: `[${bad.length} 个附件已跳过（此前发送被 provider 拒绝，改用文本占位）: ${bad.map((a) => a.filename ?? a.ref).join('、')}]`,
      });
    }
    if (overflow > 0) {
      blocks.push({ type: 'text', text: `[其余 ${overflow} 个附件未发送（超出单条 ${MAX_ATTACHMENTS_PER_MESSAGE} 上限）]` });
    }
    out.push(blocks.length > 0 ? { ...rest, content: blocks } : rest);
  }
  return out;
}

/** 词表内附件判别（kind ∈ image/video/file 且 ref 非空串）——词表外项过滤，不进块也不炸 */
function isAttachment(a: unknown): a is CompletionsAttachment {
  if (a === null || typeof a !== 'object') return false;
  const { kind, ref } = a as { kind?: unknown; ref?: unknown };
  return (kind === 'image' || kind === 'video' || kind === 'file') && typeof ref === 'string' && ref !== '';
}

/**
 * 附件媒体数据（骨架统一取数，toBlock 只消费）：http(s) 引用直传 ref；workspace
 * 引用经 resolveMedia 物化（未注入 / 抛错 → undefined = 降级占位）；video 是
 * 「仅 URL 引用」kind（视频过大不做 base64）——workspace 视频不取数。
 */
async function mediaDataOf(
  a: CompletionsAttachment,
  resolveMedia: CompletionsOptions['resolveMedia'],
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (/^https?:\/\//i.test(a.ref)) return a.ref;
  if (a.kind === 'video' || resolveMedia === undefined) return undefined;
  try {
    return await resolveMedia(a.ref, signal);
  } catch {
    return undefined;
  }
}

/**
 * 物化失败降级文案：「无法加载」读作瞬时故障——模型会反复重试读取；
 * 事实是文件缺失/越界/超限（workspace 物化 resolver 只在拿得到文件时
 * 才返回值），重试无意义。降级块写成不可重试事实 + 处置指引，失效附件
 * 不会毒化回放上下文（每轮重放都降级为同一句陈述，模型读到即「翻页
 * 继续」而非「修它」）。
 * 占位自带回放语境：附件每轮按文件现状重新物化——注入时正常、之后
 * 文件被删/清理的图，后续轮恒为本占位，且与同消息里持久的「已注入」回执
 *（read_image 注入文）并置。只写「文件缺失」时模型把两行读成系统异常
 * 上报（模型自删临时图后的收尾轮）。协议库共用（anthropic 侧同文案）。
 */
export function unavailableText(kindLabel: string, a: CompletionsAttachment): string {
  const name = a.filename ?? a.ref;
  return `[${kindLabel}不可用（文件缺失或超限，重试无意义；附件每轮按文件现状重新加载，注入后文件被删除或清理的，此后各轮恒显示本占位——此前对它的观察仍有效）: ${name}]`;
}

/**
 * 单附件 → OpenAI 兼容 content 块（骨架 toBlock 回调；data 语义见
 * materializeAttachments）。按 kind 分发：image → image_url（http 直传 /
 * data:，带 detail）；video → video_url（仅 URL——GLM 形状，workspace 引用降级
 * 占位）；file → file 块（http → file_url；data: → file_data）。取不到数据 →
 * 不可用占位（单附件缺失不炸整轮请求）。
 */
function toOpenAIContentPart(a: CompletionsAttachment, data: string | undefined): CompletionsContentPart {
  if (a.kind === 'image') {
    return data !== undefined
      ? { type: 'image_url', image_url: { url: data, ...(a.detail ? { detail: a.detail } : {}) } }
      : { type: 'text', text: unavailableText('图片', a) };
  }
  if (a.kind === 'video') {
    // GLM video_url 仅收 URL（≤200M 的 mp4/mkv/mov）；workspace 引用
    // 不做 base64（体积不可行）——降级占位
    return data !== undefined
      ? { type: 'video_url', video_url: { url: data } }
      : { type: 'text', text: `[视频仅支持 URL 引用: ${a.filename ?? a.ref}]` };
  }
  // file：http → file_url；data: → file_data（GLM 形状）
  if (data === undefined) return { type: 'text', text: unavailableText('文件', a) };
  const file = a.filename ? { filename: a.filename } : {};
  return /^https?:\/\//i.test(a.ref)
    ? { type: 'file', file: { file_url: data, ...file } }
    : { type: 'file', file: { file_data: data, ...file } };
}


export class OpenAICompletions {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  readonly defaultModel?: string;
  private readonly headers: Record<string, string>;
  private readonly authHeader: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly visionModels: string[] | undefined;
  private readonly resolveMediaImpl: CompletionsOptions['resolveMedia'];
  private readonly api: 'completions' | 'responses';
  private readonly controllers = new Set<AbortController>();
  /**
   * 已知会触发 provider 拒绝（400）的媒体引用：带媒体的请求被
   * 400 后降级重试成功，即坐实这些 ref 是成因——记下来，后续轮次直接跳过
   *（省掉每轮注定失败的重试）。实例生命周期 = 连接生命周期
   *（与 resolver LRU 同款）。
   */
  private readonly badMediaRefs = new Set<string>();
  private closed = false;

  constructor(options: CompletionsOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.defaultModel;
    this.headers = options.headers ?? {};
    this.authHeader = typeof options.authHeader === 'string' && options.authHeader ? options.authHeader : undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.visionModels = options.visionModels;
    this.resolveMediaImpl = options.resolveMedia;
    this.api = options.api === 'responses' ? 'responses' : 'completions';
  }

  async *stream(params: CompletionsRequest): AsyncGenerator<CompletionsChunk, void, void> {
    if (this.closed) throw new Error('OpenAICompletions 已 close');
    const model = params.model ?? this.defaultModel;
    if (!model) throw new Error('model 未指定（params.model 或构造参数 defaultModel）');

    // api_key / provider / headers 是传输层键（单次覆盖构造默认 / ac-llm
    // 路由键 / 单次自定义头）：剥离后才进 body——provider 漏进请求体会被
    // OpenAI 严格校验 400 拒收
    const { signal, api_key, provider: _provider, headers: extraHeaders, ...bodyParams } = params;
    const authKey = api_key || this.apiKey;
    // attachments 是传输层键（同 api_key 纪律）：构造请求体前物化/剥离；
    // 思考字段同边界翻译：中立 reasoning → 端点家族 wire 形态（见
    // thinkingWireForm：DeepSeek reasoning_content / GLM reasoning_content 可选 / 其余剥掉）
    const mediaRefs: string[] = [];
    const rawMessages = await this.materializeMessages(model, params.messages, signal, mediaRefs);
    const messages = rawMessages.map((m) => normalizeAssistantMessage(m, thinkingWireForm(this.baseUrl, model)));
    const controller = new AbortController();
    this.controllers.add(controller);
    // 调用方中止透传（reason 原样——用户中止文案可诊断）。addEventListener
    // 不补发已触发事件：调用前已中止的 signal 立即生效
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
    }
    // 无进展超时：建连 → 响应头 → 每条 SSE data 事件各刷新一次计时器。
    // 只认 data 事件（sseDataEvents 只 yield data 行）——滴流 keep-alive 字节/
    // 注释行不续命，半开连接在窗口内必被中止；活跃流不限总时长。timer
    // unref 不保活事件循环（对齐 AbortSignal.timeout 内建 unref 语义）。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armProgressTimeout = () => {
      if (this.timeoutMs <= 0) return;
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          controller.abort(
            new Error(`LLM 响应超时（${Math.round(this.timeoutMs / 1000)}s 无进展：建连、响应头或流式数据）`),
          ),
        this.timeoutMs,
      );
      timer.unref();
    };
    const useResponses = this.api === 'responses';
    const completionsUrl = `${this.baseUrl}/${useResponses ? 'responses' : 'chat/completions'}`;
    // 转义文本级清洗（lone surrogate 防线3）：上游截断面失守时兜底——
    // JSON.stringify 对 lone surrogate 输出 \udXXX 转义文本，网关解析报
    // 400 "lone leading surrogate"（DeepSeek）
    const doFetch = (body: Record<string, unknown>): Promise<Response> =>
      this.fetchImpl(completionsUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...authHeaders(authKey, this.authHeader),
          ...this.headers,
          ...extraHeaders,
        },
        body: sanitizeJsonLine(JSON.stringify(body)),
        signal: controller.signal,
      });
    try {
      armProgressTimeout();
      // 智谱方言 tool_stream（cr-2229 2026-12-31）：让 tool_calls 参数随流逐步返回
      //（缺省整段缓冲——见 toolStreamDialect）；调用方显式给了 tool_stream 时不覆盖
      //（spread 序让 bodyParams 后置胜出）
      const addToolStream =
        !useResponses &&
        bodyParams.tool_stream === undefined &&
        Array.isArray(bodyParams.tools) &&
        bodyParams.tools.length > 0 &&
        toolStreamDialect(this.baseUrl);
      const buildBody = (msgs: CompletionsMessage[], dropToolStream = false): Record<string, unknown> =>
        useResponses
          ? buildResponsesBody(stripTransportKeys(bodyParams), msgs, model)
          : {
              stream: true,
              stream_options: { include_usage: true },
              ...(addToolStream && !dropToolStream ? { tool_stream: true } : {}),
              ...stripTransportKeys(bodyParams),
              messages: msgs,
              model,
            };
      const body = buildBody(messages);
      let response = await doFetch(body);
      // 400 一次性处置（按序）：① max_tokens 改名（推理系模型指误）；
      // ② tool_stream 方言回退；③ 媒体降级重试。各路径都需要响应体文案 → 只读一次。
      let errText: string | undefined;
      if (response.status === 400) errText = await response.text().catch(() => '');
      // ① OpenAI 推理系模型（o1/o3/gpt-5 等）拒收 max_tokens，400 指误改用
      // max_completion_tokens——DSH/pi-ai 按 profile 声明 maxTokensFields 的
      // 响应式等价物：仅当端点明确回这条指误且请求确带 max_tokens 才改名
      // 重试一次（宽容端点 DeepSeek/GLM 零影响）；重试仍失败如实抛终错。
      // responses 分支不经此（构建时已主动映射 max_output_tokens）
      if (
        !useResponses &&
        response.status === 400 &&
        errText !== undefined &&
        bodyParams.max_tokens !== undefined &&
        bodyParams.max_completion_tokens === undefined &&
        isMaxTokensRenameHint(errText)
      ) {
        const { max_tokens, ...rest } = body;
        response = await doFetch({ ...rest, max_completion_tokens: max_tokens });
        // 改名后仍 400 → 可能是方言/媒体问题：刷新文案供下方 ②/③ 判定
        errText = response.status === 400 ? await response.text().catch(() => '') : undefined;
      }
      // ② tool_stream 方言回退（cr-2229）：端点对本键回 400（老模型不支持的
      // 形态）→ 摘键重试一次；仍 400 刷新文案供 ③ 判定
      let droppedToolStream = false;
      if (!useResponses && response.status === 400 && errText !== undefined && addToolStream && /tool_stream/i.test(errText)) {
        droppedToolStream = true;
        response = await doFetch(buildBody(messages, true));
        errText = response.status === 400 ? await response.text().catch(() => '') : undefined;
      }
      if (!response.ok && response.status === 400 && mediaRefs.length > 0 && errText !== undefined) {
        // ③ 媒体降级自愈：带媒体的请求被 400 = 「这张图这轮发不
        // 出去」的强信号。若就此抛出，坏引用留在账本里 → 每轮回放重发 →
        // 会话永久无法完成任何请求（毒化）。降级剔除媒体重试一次：成功即
        // 坐实 ref 为成因 → 记入 badMediaRefs，后续轮次直接跳过；仍失败则
        // 撤回标记（媒体不是成因）并如实抛**初始**错误（保住现场诊断）。
        for (const ref of mediaRefs) this.badMediaRefs.add(ref);
        const retryMessages = (await this.materializeMessages(model, params.messages, signal))
          .map((m) => normalizeAssistantMessage(m, thinkingWireForm(this.baseUrl, model)));
        const retry = await doFetch(buildBody(retryMessages, droppedToolStream));
        if (retry.ok) {
          response = retry;
        } else {
          for (const ref of mediaRefs) this.badMediaRefs.delete(ref);
          throw new LlmHttpError(response.status, `LLM HTTP ${response.status}: ${errText.slice(0, 500)}`, parseRetryAfter(response.headers.get('retry-after')));
        }
      }
      // 已消费响应体文案的路径（400 处置）不能二次 read——用已读文案
      // 重建同构 LlmHttpError（status/kind/Retry-After 结构保留，ac-llm 判类不变）
      if (!response.ok) {
        if (response.status === 400 && errText !== undefined) {
          throw new LlmHttpError(400, `LLM HTTP 400: ${errText.slice(0, 500)}`, parseRetryAfter(response.headers.get('retry-after')));
        }
        throw await httpError(response);
      }
      if (!response.body) throw new Error('LLM 响应缺少 body');
      armProgressTimeout(); // 响应头到达 = 进展（刷新至流静默窗口）
      const mapEvent = useResponses ? createResponsesChunkMapper() : null;
      // 流完整性哨兵——正常终止恒带停因片（finish_reason / response.completed）；
      // 服务端推理中途截断（GLM：网络错误 / 输出审核拦截）常见形态 = 流直接 EOF、无停因、
      // 无 usage。已产出内容却未见停因 = 流不完整，合成 stopReason='error' 片让聚合器
      // （ac-llm chat）按流中途失败收敛——否则残缺响应被当成 completed + 空终稿。
      // 不抛错：抛出即丢弃已流出的思考/正文（保真原则——部分聚合返回）。
      let sawStop = false;
      for await (const data of sseDataEvents(response.body)) {
        armProgressTimeout(); // data 事件 = 进展（注释行不 yield、不刷新）
        if (data === '[DONE]') return;
        let json: unknown;
        try {
          json = JSON.parse(data);
        } catch {
          throw new Error(`LLM SSE 数据解析失败: ${data.slice(0, 200)}`);
        }
        const chunk = mapEvent !== null ? mapEvent(json) : mapChunk(json);
        if (chunk) {
          if (chunk.stopReason !== undefined) sawStop = true;
          yield chunk;
        }
      }
      if (!sawStop) yield { delta: '', stopReason: 'error' };
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  /**
   * attachments 物化/剥离（委托协议无关骨架 materializeAttachments——门控、
   * 剥离、坏引用跳过、50 上限、字节封顶同源；块形状 = OpenAI 兼容
   * image_url / video_url / file，见 toOpenAIContentPart）
   */
  private materializeMessages(
    model: string | undefined,
    messages: CompletionsMessage[],
    signal?: AbortSignal,
    /** 出参：本次真正进体的媒体 ref（400 失败归因用） */
    mediaRefsOut?: string[],
  ): Promise<CompletionsMessage[]> {
    return materializeAttachments(messages, {
      vision: model !== undefined && modelMatchesPatterns(model, this.visionModels),
      badRefs: this.badMediaRefs,
      resolveMedia: this.resolveMediaImpl,
      signal,
      mediaRefsOut,
      toBlock: toOpenAIContentPart,
    }) as Promise<CompletionsMessage[]>;
  }
  /**
   * GET /models 模型发现（OpenAI 兼容清单端点）。
   * api_key 为传输层键（单次覆盖构造默认，同 stream 语义）；返回条目
   * { id, contextWindow? }（id 字典序去重——确定性缓存写入）。响应形状
   * { data: [{ id, ...容量元数据 }] }；data 缺席时兼容 { models: [{ name } | string] }
   * 形态（宿主发现面同容此形态）；两者皆缺 → 抛错（非 OpenAI 兼容面可诊断）。
   * contextWindow 取逐家网关的容量键（见 CONTEXT_WINDOW_KEYS），端点未暴露即不带。
   */  async listModels(params: { api_key?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<LlmModelEntry[]> {
    if (this.closed) throw new Error('OpenAICompletions 已 close');
    const authKey = params.api_key || this.apiKey;
    const response = await this.fetchImpl(`${this.baseUrl}/models`, {
      headers: {
        ...authHeaders(authKey, this.authHeader),
        ...this.headers,
        ...params.headers,
      },
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!response.ok) throw await httpError(response);
    const json = (await response.json()) as { data?: unknown; models?: unknown };
    let items: Array<Record<string, unknown>>;
    let idOf: (m: Record<string, unknown>) => string;
    if (Array.isArray(json.data)) {
      items = json.data as Array<Record<string, unknown>>;
      idOf = (m) => String(m.id ?? '');
    } else if (Array.isArray(json.models)) {
      items = json.models.flatMap((m) => (typeof m === 'string' ? [{ name: m }] : m !== null && typeof m === 'object' ? [m as Record<string, unknown>] : []));
      idOf = (m) => String(m.name ?? '');
    } else {
      throw new Error('LLM /models 响应缺少 data 数组（非 OpenAI 兼容端点）');
    }
    return modelEntriesOf(items, idOf, openaiContextWindowOf);
  }

  /**
   * 视觉能力探测（模型能力元数据）：向模型发一条非流式最小请求
   * （1×1 PNG image_url 块 + "1"，max_tokens=1），按 HTTP 状态三态判定：
   *   · 2xx → true（收图，多模态）
   *   · 400 → false（拒绝图片块——文本模型；"仅 URL"的视觉模型同判，
   *     对本管线的 base64 物化路径而言结论成立）
   *   · 401/403/429/5xx/网络异常 → undefined（未知——凭据错/限流/服务端
   *     故障不可归因于"不支持图片"，fail-closed 不猜）
   * 成本：≤1 输出 token + 单图 token（DeepSeek 上限 384）。不抛错——
   * 结论含 undefined 本身是有效载荷。
   */
  async probeVision(
    model: string,
    params: { api_key?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
  ): Promise<boolean | undefined> {
    if (this.closed) throw new Error('OpenAICompletions 已 close');
    const authKey = params.api_key || this.apiKey;
    const useResponses = this.api === 'responses';
    const probeBody: Record<string, unknown> = useResponses
      ? {
          model,
          stream: false,
          max_output_tokens: 1,
          input: [
            {
              role: 'user',
              content: [
                { type: 'input_image', image_url: { url: PROBE_IMAGE_URL } },
                { type: 'input_text', text: '1' },
              ],
            },
          ],
        }
      : {
          model,
          stream: false,
          max_tokens: 1,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: PROBE_IMAGE_URL } },
                { type: 'text', text: '1' },
              ],
            },
          ],
        };
    // 转义文本级清洗同 stream doFetch（lone surrogate 防线3）
    const doFetch = (body: Record<string, unknown>): Promise<Response> =>
      this.fetchImpl(`${this.baseUrl}/${useResponses ? 'responses' : 'chat/completions'}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...authHeaders(authKey, this.authHeader), // 探测与 stream/listModels 同一鉴权头拼装（authHeader 型连接发裸 key 头；硬编 Bearer 必 401 → 恒未知）
          ...this.headers,
          ...params.headers,
        },
        body: sanitizeJsonLine(JSON.stringify(body)),
        ...(params.signal ? { signal: params.signal } : {}),
      });
    try {
      let response = await doFetch(probeBody);
      if (response.status === 400) {
        // OpenAI 推理系模型对 max_tokens 的指误 400 ≠ 拒图 400：改名重试
        // 一次再判（否则 gpt-5/o3 会被误判非视觉 → 附件被静默剥离）
        const errText = await response.text().catch(() => '');
        if (isMaxTokensRenameHint(errText)) {
          const { max_tokens, ...rest } = probeBody;
          response = await doFetch({ ...rest, max_completion_tokens: max_tokens });
        }
      }
      if (response.ok) return true;
      if (response.status === 400) return false;
      return undefined; // 其他状态 = 未知（不猜）
    } catch {
      return undefined; // 网络/中止异常 = 未知
    }
  }

  /** stream 的聚合语法糖：拼接 delta/reasoning，聚合 toolCalls，收尾 stopReason/usage */
  async chat(params: CompletionsRequest): Promise<CompletionsChatResult> {
    const model = params.model ?? this.defaultModel ?? '';
    let text = '';
    let reasoning = '';
    let stopReason: string | undefined;
    let usage: CompletionsUsage | undefined;
    const toolCalls = new Map<number, { id: string; name: string; args: string }>();
    for await (const chunk of this.stream(params)) {
      text += chunk.delta;
      if (chunk.reasoning) reasoning += chunk.reasoning;
      for (const frag of chunk.toolCalls ?? []) {
        const acc = toolCalls.get(frag.index) ?? { id: '', name: '', args: '' };
        if (frag.id) acc.id = frag.id;
        if (frag.name) acc.name = frag.name;
        if (frag.argumentsDelta) acc.args += frag.argumentsDelta;
        toolCalls.set(frag.index, acc);
      }
      if (chunk.stopReason) stopReason = chunk.stopReason;
      if (chunk.usage) usage = chunk.usage;
    }
    const calls = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, acc]) => ({ id: acc.id, name: acc.name, arguments: acc.args }));
    return {
      model,
      text,
      ...(reasoning ? { reasoning } : {}),
      ...(calls.length ? { toolCalls: calls } : {}),
      ...(stopReason ? { stopReason } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  /** 中止在途请求并标记关闭（路由器回收 provider 实例时调用） */
  close(): void {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }
}

/**
 * 解析 SSE 字节流为 data 载荷序列（规范：\n\n 分隔事件，兼容 \r\n）。
 * 跨协议共享件：anthropic/gemini 两库值导入复用——SSE 行解析协议无关，
 * 住本库单源。
 */
export async function* sseDataEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let separator: number;
      while ((separator = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = extractData(event);
        if (data !== undefined) yield data;
      }
    }
    const tail = extractData(buffer);
    if (tail !== undefined) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function extractData(event: string): string | undefined {
  const data: string[] = [];
  for (const line of event.split('\n')) {
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return data.length ? data.join('\n') : undefined;
}

/**
 * 传输层键清单（单源）：随请求参数流经全链但绝不进 body。
 * 四协议库共此单源（anthropic/gemini/ollama 值导入本库）——
 * 集中收口防新增传输键漏剥导致的静默 400。
 */
export const TRANSPORT_KEYS: ReadonlySet<string> = new Set(['api_key', 'provider', 'headers', 'meta', 'signal']);

/**
 * 模型发现条目（四协议库 listModels 共此返回形状）：id + 端点暴露的
 * 上下文窗口容量（正整数；端点未暴露不带——未知交归档侧手配 / 400
 * 自学习 / 假定）。
 */
export interface LlmModelEntry {
  id: string;
  contextWindow?: number;
}

/**
 * 发现条目归一（四协议库共此单源）：空 id 剔除、同 id 首个胜、按 id 默认
 * 字符串序（确定性缓存写入）。windowOf 取各端点自己的容量字段。
 */
export function modelEntriesOf(
  items: Array<Record<string, unknown>>,
  idOf: (m: Record<string, unknown>) => string,
  windowOf?: (m: Record<string, unknown>) => unknown,
): LlmModelEntry[] {
  const entries = new Map<string, LlmModelEntry>();
  for (const m of items) {
    const id = idOf(m);
    if (!id || entries.has(id)) continue;
    const contextWindow = positiveIntOf(windowOf?.(m));
    entries.set(id, contextWindow === undefined ? { id } : { id, contextWindow });
  }
  return [...entries.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 正整数解析（数字或纯数字串；小数 / 负数 / 0 / 其余 → undefined） */
function positiveIntOf(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * OpenAI 兼容 /models 条目的上下文窗口键（逐家网关的容量键名，首个正整数胜）：
 * context_length（OpenRouter / Cerebras）、context_window（Groq）、max_model_len
 * （vLLM / SGLang）、max_context_length（LM Studio）、meta.n_ctx_train（llama.cpp）。
 * 标准 OpenAI / DeepSeek / 智谱 / Moonshot 等不暴露容量 → undefined。
 */
const CONTEXT_WINDOW_KEYS = ['context_length', 'context_window', 'max_model_len', 'max_context_length'] as const;

function openaiContextWindowOf(m: Record<string, unknown>): unknown {
  const meta = m.meta as Record<string, unknown> | undefined;
  return [...CONTEXT_WINDOW_KEYS.map((k) => m[k]), meta?.n_ctx_train].find((v) => positiveIntOf(v) !== undefined);
}

/**
 * 思考字段 wire 形态：live 与回放两侧统一产中立 reasoning 键（loop
 * assistantOf / ledger fold pushStep），序列化边界在此按端点家族翻译——
 * 两侧字节同形，run 边界前缀缓存不断裂。
 * 两家族字段名同为 reasoning_content，差异在「无思考步是否补空串」：
 *   · DeepSeek（reasoning_content）：thinking 模式 + tools 时强制回传
 *     上一 assistant 消息的思考（缺发即 400）——空串兜底
 *   · GLM/zai（reasoning_content_optional）：官方文档（思考模式 / 保留式
 *     思考）要求回传 reasoning_content 且与原序列完全一致（GLM 模板对无
 *     reasoning 的历史 assistant 渲染空 <think></think>，累计即跳过思考；
 *     z.ai 前缀缓存以含 reasoning 的序列为键，不带零命中）；无强制校验，
 *     无思考步不补键。字段名只能是 reasoning_content：`thinking` 是顶层
 *     思考开关，写在 assistant 消息上服务端宽容忽略——保留式思考自
 *     glm-5.4 起全端点默认开启，字段名错位等于放弃推理连续性
 *   · 其余端点（strip）：无思考回传语义，中立键剥掉（死字段不出 body）
 * 家族判定按 baseUrl（连接级事实——pool 的 Desired 有 baseUrl；模型级
 * 差异不存在：DeepSeek/GLM 全系同形）。
 */
export type ThinkingWireForm = 'reasoning_content' | 'reasoning_content_optional' | 'strip';

export function thinkingWireForm(baseUrl: string | undefined, model: string | undefined): ThinkingWireForm {
  const url = urlHostname((baseUrl ?? '').toLowerCase());
  if (/(^|\.)deepseek\.com$/.test(url)) return 'reasoning_content';
  if (/(^|\.)bigmodel\.cn$/.test(url) || /(^|\.)zhipuai\.cn$/.test(url)) return 'reasoning_content_optional';
  if (model !== undefined && /^(glm-|chatglm)/i.test(model)) return 'reasoning_content_optional';
  if (model !== undefined && /^deepseek/i.test(model)) return 'reasoning_content';
  return 'strip';
}

/**
 * 流式工具调用参数的 wire 形态（cr-2229 2026-12-31）：智谱网关缺省把
 * tool_calls 参数整段缓冲（含 JSON 校验）后一次性下发——reasoning 流完到
 * 参数完整之间零 data 事件（连 id/name 启动帧也不提前发），大参数（~15k
 * token 起）生成期必撞协议层 180s 无进展超时。官方 `tool_stream: true`
 * 切换为随流逐步返回（docs.bigmodel.cn「工具流式输出」）。家族判定与
 * thinkingWireForm 同源（连接级 baseUrl；只认官方域——代理/本地栈是否
 * 认此键未知，400 回退兜底）。
 */
export function toolStreamDialect(baseUrl: string | undefined): boolean {
  const url = urlHostname((baseUrl ?? '').toLowerCase());
  return /(^|\.)bigmodel\.cn$/.test(url) || /(^|\.)zhipuai\.cn$/.test(url);
}

function urlHostname(url: string): string {
  try {
    return new URL(url.includes('://') ? url : 'http://' + url).hostname;
  } catch {
    return '';
  }
}

/**
 * 中立 assistant 消息（reasoning 键）→ wire 形态：按 form 写字段或剥掉。
 * live 与回放同过此函数（单源——两构造源的分歧是 KV 边界断裂根因）。
 * 空串兜底只属 DeepSeek 严格态（thinking 模式 + tools 强制回传，pi-ai
 * assistantMsg.reasoning_content = '' 同款语义）；GLM 可选态无思考不补键
 *（保留式思考要求回传块与原序列一致，空串块是多余成员）。
 */
export function normalizeAssistantMessage(
  msg: CompletionsMessage,
  form: ThinkingWireForm,
): CompletionsMessage {
  if (msg.role !== 'assistant') return msg;
  const { reasoning, thinking, reasoning_content, thinkingSignature, ...restMsg } = msg as {
    reasoning?: unknown; thinking?: unknown; reasoning_content?: unknown;
    thinkingSignature?: unknown; role: string; content: CompletionsMessage['content'];
    [key: string]: unknown;
  };
  // 调用级签名位：Gemini thoughtSignature 专有——completions 面剥掉
  //（与 thinkingSignature 同因同法），tool_calls[].signature 剥离
  const rest = restMsg.tool_calls !== undefined && Array.isArray(restMsg.tool_calls)
    ? { ...restMsg, tool_calls: restMsg.tool_calls.map((tc) => {
        if (tc && typeof tc === 'object' && 'signature' in tc) {
          const { signature: _sig, ...tcRest } = tc as Record<string, unknown>;
          return tcRest as typeof tc;
        }
        return tc;
      }) }
    : restMsg;
  if (form === 'reasoning_content') {
    // 空串兜底：无思考步也写 reasoning_content=''——DeepSeek thinking 模式
    // + tools 的强制回传校验按「键存在」判定（缺失即 400）
    return { ...rest, reasoning_content: reasoning !== undefined ? String(reasoning) : '' };
  }
  if (form === 'reasoning_content_optional') {
    return { ...rest, ...(reasoning !== undefined ? { reasoning_content: String(reasoning) } : {}) };
  }
  return rest;
}

/**
 * 传输层键兜底剥离（序列化边界保险层；显式解构之外的二道防线）。
 * 三协议库值导入共用（清单见 TRANSPORT_KEYS）。
 */
export function stripTransportKeys<T extends Record<string, unknown>>(params: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (!TRANSPORT_KEYS.has(k)) out[k] = v;
  }
  return out;
}

/** HTTP 错误响应 → LlmHttpError（读 body 文案 + Retry-After 头） */
async function httpError(response: Response): Promise<LlmHttpError> {
  const text = await response.text().catch(() => '');
  return new LlmHttpError(response.status, `LLM HTTP ${response.status}: ${text.slice(0, 500)}`, parseRetryAfter(response.headers.get('retry-after')));
}

/**
 * 鉴权头拼装：缺省 Bearer；authHeader 指定时改发裸 key 头
 * （Azure api-key 形态）。key 缺失 = 无鉴权头（匿名端点/由 headers 提供）。
 */
function authHeaders(key: string | undefined, header: string | undefined): Record<string, string> {
  if (!key) return {};
  return header !== undefined ? { [header]: key } : { authorization: `Bearer ${key}` };
}

/**
 * OpenAI 推理系模型（o1/o3/gpt-5 等）对 max_tokens 的 400 指误判定：
 * 错误文案同时提及 max_tokens 与 max_completion_tokens（"Use
 * 'max_completion_tokens' instead"）——双词保守匹配，误触发面≈0；
 * DeepSeek/GLM 等宽容端点不会回这条错，天然零影响。
 */
function isMaxTokensRenameHint(errorText: string): boolean {
  return /max_tokens/i.test(errorText) && /max_completion_tokens/i.test(errorText);
}

// ── Responses API 线格式（api:'responses' 分支的纯映射，导出测试锁定）──

/** content 块（chat/completions 物化产物）→ Responses 输入块 */
function toResponsesContent(content: string | CompletionsContentPart[]): string | Array<Record<string, unknown>> {
  if (typeof content === 'string') return content;
  return content.map((b) => {
    if (b.type === 'text' && typeof b.text === 'string') return { type: 'input_text', text: b.text };
    if (b.type === 'image_url' && b.image_url) {
      return {
        type: 'input_image',
        image_url: { url: b.image_url.url, ...(b.image_url.detail ? { detail: b.image_url.detail } : {}) },
      };
    }
    // video_url / file 为 GLM 方言（Responses 无对应块）→ 降级占位文本
    return { type: 'input_text', text: `[${b.type} 附件在 Responses 格式下不支持]` };
  });
}

/**
 * chat/completions 消息序 → Responses input 序：
 *   · {role, content:string} 原样（API 收 role+content 简写形态）；
 *   · assistant 带 tool_calls → 消息项（content 空则不发）+ 每调用一个
 *     {type:'function_call', call_id, name, arguments}；
 *   · {role:'tool', tool_call_id, content} → {type:'function_call_output',
 *     call_id, output}；
 *   · content 块数组 → input_text / input_image 块。
 */
export function toResponsesInput(messages: CompletionsMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({
        type: 'function_call_output',
        call_id: String(m.tool_call_id ?? ''),
        output: typeof m.content === 'string' ? m.content : '',
      });
      continue;
    }
    const rawCalls = (m as { tool_calls?: unknown }).tool_calls;
    const calls = Array.isArray(rawCalls) ? rawCalls : [];
    const content = toResponsesContent(m.content);
    if (typeof content === 'string' ? content !== '' : content.length > 0) out.push({ role: m.role, content });
    for (const tc of calls as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>) {
      out.push({
        type: 'function_call',
        call_id: String(tc.id ?? ''),
        name: String(tc.function?.name ?? ''),
        arguments: String(tc.function?.arguments ?? ''),
      });
    }
  }
  return out;
}

/** chat/completions 工具规格（嵌套 function）→ Responses 扁平形态 */
export function toResponsesTools(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  return tools.map((t) => {
    const spec = t as {
      type?: string;
      function?: { name?: string; description?: string; parameters?: Record<string, unknown> };
    };
    if (spec.type === 'function' && spec.function && typeof spec.function.name === 'string') {
      return {
        type: 'function',
        name: spec.function.name,
        ...(spec.function.description ? { description: spec.function.description } : {}),
        ...(spec.function.parameters ? { parameters: spec.function.parameters } : {}),
      };
    }
    return t; // 已是扁平/未知形态原样透传
  });
}

/**
 * Responses API 请求体（stream() 的 responses 分支单一构建点）：
 *   · max_tokens → max_output_tokens（Responses 不认 max_tokens）；
 *   · reasoning_effort → reasoning:{effort}（Responses 的思考力度键形态）；
 *   · stream_options / stop 为 completions 方言（Responses 无此参数，
 *     透传必 400）——丢弃；
 *   · messages/tools 走 toResponsesInput / toResponsesTools 转换。
 */
export function buildResponsesBody(
  params: Record<string, unknown>,
  messages: CompletionsMessage[],
  model: string,
): Record<string, unknown> {
  // messages 也剥：rest 展开会把它透传进 body——input 与 messages 并存，
  // OpenAI 严格校验未知字段即 400（stripTransportKeys 只管传输层键，
  // 不覆盖本键——此处显式解构剥离）
  const { max_tokens, stream_options: _so, stop: _stop, reasoning_effort, messages: _m, ...rest } = params;
  const body: Record<string, unknown> = { stream: true, ...rest, input: toResponsesInput(messages), model };
  const cap = max_tokens ?? rest.max_output_tokens;
  if (cap !== undefined) body.max_output_tokens = cap;
  if (reasoning_effort !== undefined) body.reasoning = { effort: reasoning_effort };
  const tools = toResponsesTools(rest.tools);
  if (tools !== undefined) body.tools = tools;
  return body;
}

/** Responses usage → CompletionsUsage（input/output_tokens；缓存嵌套 cached_tokens） */
function mapResponsesUsage(raw: unknown): CompletionsUsage | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const r = raw as {
    input_tokens?: unknown; output_tokens?: unknown; total_tokens?: unknown;
    input_tokens_details?: { cached_tokens?: unknown };
  };
  const prompt = Number(r.input_tokens ?? 0);
  const usage: CompletionsUsage = { prompt, completion: Number(r.output_tokens ?? 0) };
  if (r.total_tokens != null) usage.total = Number(r.total_tokens);
  const cached = r.input_tokens_details?.cached_tokens;
  if (typeof cached === 'number') {
    usage.cacheHit = cached;
    usage.cacheMiss = Math.max(0, prompt - cached);
  }
  return usage;
}

/**
 * Responses 事件流 → CompletionsChunk（有状态映射器）：
 *   · response.output_text.delta → delta；reasoning(_summary)_text.delta →
 *     reasoning；
 *   · function_call 条目按 item_id 记 index（output_item.added 即出
 *     id+name 分片，arguments 经 function_call_arguments.delta 增量）；
 *     output_item.done 兜底——只发 done 不发 arguments 增量的网关按整段
 *     arguments 补发一次（index 未见过增量才补，防重复）；
 *   · response.completed / incomplete 收尾 stopReason+usage（工具调用在场 →
 *     'tool_calls'；incomplete → 'length'）；failed / error 事件抛错。
 */
export function createResponsesChunkMapper(): (json: unknown) => CompletionsChunk | null {
  const indexById = new Map<string, number>();
  const argsSeen = new Set<number>();
  let fcCount = 0;
  let sawToolCalls = false;
  let finished = false;
  return (json) => {
    const e = (json ?? {}) as {
      type?: string; delta?: unknown; item_id?: unknown; item?: {
        type?: string; id?: unknown; call_id?: unknown; name?: unknown; arguments?: unknown;
      }; response?: { usage?: unknown; error?: unknown };
      error?: unknown;
    };
    switch (e.type) {
      case 'response.output_text.delta':
        return { delta: String(e.delta ?? '') };
      case 'response.reasoning_text.delta':
      case 'response.reasoning_summary_text.delta':
        return { delta: '', reasoning: String(e.delta ?? '') };
      case 'response.output_item.added':
        if (e.item?.type !== 'function_call') return null;
      {
        const index = fcCount++;
        indexById.set(String(e.item_id ?? e.item.id ?? ''), index);
        sawToolCalls = true;
        return {
          delta: '',
          toolCalls: [{ index, id: String(e.item.call_id ?? ''), name: String(e.item.name ?? ''), argumentsDelta: '' }],
        };
      }
      case 'response.function_call_arguments.delta': {
        const index = indexById.get(String(e.item_id ?? '')) ?? 0;
        argsSeen.add(index);
        return { delta: '', toolCalls: [{ index, argumentsDelta: String(e.delta ?? '') }] };
      }
      case 'response.output_item.done':
        if (e.item?.type !== 'function_call') return null;
      {
        const index = indexById.get(String(e.item_id ?? e.item.id ?? ''));
        if (index !== undefined && !argsSeen.has(index) && e.item.arguments) {
          return { delta: '', toolCalls: [{ index, argumentsDelta: String(e.item.arguments) }] };
        }
        return null;
      }
      case 'response.completed':
      case 'response.incomplete': {
        if (finished) return null;
        finished = true;
        const usage = mapResponsesUsage(e.response?.usage);
        const stopReason = e.type === 'response.incomplete' ? 'length' : sawToolCalls ? 'tool_calls' : 'stop';
        return { delta: '', stopReason, ...(usage !== undefined ? { usage } : {}) };
      }
      case 'response.failed':
        throw new Error(`LLM Responses 失败: ${JSON.stringify(e.response?.error ?? e).slice(0, 300)}`);
      case 'error':
        throw new Error(`LLM Responses 流错误: ${JSON.stringify(e.error ?? e).slice(0, 300)}`);
      default:
        return null;
    }
  };
}

/**
 * 原生 usage 对象 → CompletionsUsage（缓存字段归一化，src llm-openai 语义原样）：
 *   · DeepSeek：顶层 prompt_cache_hit_tokens / prompt_cache_miss_tokens
 *   · OpenAI/GLM：嵌套 prompt_tokens_details.cached_tokens
 *     （hit=cached_tokens、miss=prompt_tokens−cached_tokens 推导）
 */
export function mapUsage(raw: any): CompletionsUsage {
  const prompt = Number(raw.prompt_tokens ?? 0);
  const usage: CompletionsUsage = {
    prompt,
    completion: Number(raw.completion_tokens ?? 0),
    ...(raw.total_tokens != null ? { total: Number(raw.total_tokens) } : {}),
  };
  let cacheHit: number | undefined =
    typeof raw.prompt_cache_hit_tokens === 'number' ? raw.prompt_cache_hit_tokens : undefined;
  if (cacheHit === undefined) {
    const nested = raw.prompt_tokens_details?.cached_tokens;
    if (typeof nested === 'number') {
      cacheHit = nested;
      usage.cacheMiss = Math.max(0, prompt - nested);
    }
  } else if (typeof raw.prompt_cache_miss_tokens === 'number') {
    usage.cacheMiss = raw.prompt_cache_miss_tokens;
  }
  if (cacheHit !== undefined) usage.cacheHit = cacheHit;
  return usage;
}

/**
 * OpenAI 兼容分片 → CompletionsChunk（空片返回 null 被跳过）。
 * 流内 error 对象（顶层 `error` 键、无 choices——GLM 等网关在 HTTP 200 的
 * SSE 流中途报告业务错误的形态）抛错而非静默丢弃：返回 null 时聚合器无感知，
 * 残缺流被当作正常结束，loop 判 completed + 空终稿。
 */
export function mapChunk(json: any): CompletionsChunk | null {
  if (json !== null && typeof json === 'object' && !Array.isArray(json) && 'error' in json && json.error != null) {
    throw new Error(`LLM SSE 流内错误: ${JSON.stringify(json.error).slice(0, 300)}`);
  }
  const choice = json?.choices?.[0];
  const delta = choice?.delta ?? {};
  const reasoning = delta.reasoning_content ?? delta.reasoning;
  const usage = json?.usage ? mapUsage(json.usage) : undefined;
  const chunk: CompletionsChunk = {
    delta: typeof delta.content === 'string' ? delta.content : '',
  };
  if (reasoning != null) chunk.reasoning = String(reasoning);
  if (Array.isArray(delta.tool_calls)) {
    const frags: CompletionsToolCallDelta[] = [];
    for (const tc of delta.tool_calls) {
      const frag: CompletionsToolCallDelta = { index: Number(tc?.index ?? 0) };
      if (tc?.id) frag.id = String(tc.id);
      if (tc?.function?.name) frag.name = String(tc.function.name);
      if (tc?.function?.arguments) frag.argumentsDelta = String(tc.function.arguments);
      // 空冲洗片（id/name/arguments 全空）丢弃：聚合器见 index 即建条目，
      // 放行会产出 id/name 双空的幻影调用 → loop 执行 "unknown tool:" 并
      // 落一条无结果的工具卡
      if (frag.id === undefined && frag.name === undefined && frag.argumentsDelta === undefined) continue;
      frags.push(frag);
    }
    if (frags.length) chunk.toolCalls = frags;
  }
  if (choice?.finish_reason) chunk.stopReason = String(choice.finish_reason);
  if (usage) chunk.usage = usage;
  if (!chunk.delta && chunk.reasoning === undefined && !chunk.toolCalls && !chunk.stopReason && !chunk.usage) {
    return null;
  }
  return chunk;
}
