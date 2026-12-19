// ============================================================
// ac-anthropic-completions —— Anthropic 原生 /v1/messages 纯库
//
// 【定位（llm-protocol-extensibility 备忘 cr-39 实施）】共享协议
// 实现库，**不是 provider/插件行**：本包不注册任何 ctx.llm provider、
// 零 cordis 依赖、不出现在 cordis.yml——provider 注册唯一入口是
// ac-llm-pool（配置驱动 llmProviders 池，条目 protocol='anthropic'）。
// 与 ac-openai-completions 同款纪律：返回形状与 ac-llm 的 LlmProvider
// 结构化兼容（协议库负责把原生响应映射成中性分片）。
//
// 线格式（Anthropic Messages API）：
//   · 鉴权头 x-api-key + anthropic-version: 2023-06-01（必需）；
//   · 请求体 { model, max_tokens(必填), messages, system?, tools? }；
//   · SSE 事件流 content_block_delta(text_delta / input_json_delta /
//     thinking_delta / signature_delta) / content_block_start(tool_use 出
//     id+name) / message_delta(stop_reason + usage)；
//   · assistant 历史消息的 tool_calls 与 user 的 tool 角色按 Anthropic
//     形态互转（tool_use / tool_result content 块）。
// ============================================================
import { LlmHttpError, parseRetryAfter } from 'ac-error-core';
import { modelEntriesOf, sseDataEvents, stripTransportKeys, type LlmModelEntry } from 'ac-openai-completions';

export interface AnthropicOptions {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  headers?: Record<string, string>;
  /** 无进展超时毫秒（缺省 180000；≤0 禁用）——语义同 ac-openai-completions */
  timeoutMs?: number;
  /** 注入 fetch（测试用）；缺省全局 fetch */
  fetchImpl?: typeof fetch;
}

export interface AnthropicMessage {
  role: string;
  content: string;
  /** 传输层键（协议内转换前剥离，绝不进 body） */
  attachments?: unknown[];
  [key: string]: unknown;
}

export interface AnthropicUsage {
  prompt: number;
  completion: number;
  total?: number;
  cacheHit?: number;
  cacheMiss?: number;
}

export interface AnthropicToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

export interface AnthropicChunk {
  delta: string;
  reasoning?: string;
  toolCalls?: AnthropicToolCallDelta[];
  /** 步级停因（中性词——见 ac-llm LlmStreamChunk.stopReason；cr-1619 改名） */
  stopReason?: string;
  usage?: AnthropicUsage;
  /** 思考块签名（cr-98 回放；cr-440 形态校准）：signature_delta 增量累积、thinking 块收束时发射——重建历史 thinking 块必需 */
  thinkingSignature?: string;
}

export interface AnthropicChatResult {
  model: string;
  text: string;
  reasoning?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  /** 步级停因（见 AnthropicChunk.stopReason） */
  stopReason?: string;
  usage?: AnthropicUsage;
}

export interface AnthropicRequest {
  model?: string;
  messages: AnthropicMessage[];
  signal?: AbortSignal;
  /** 传输层键：序列化请求体前剥离（同 openai 库 api_key/provider 纪律） */
  api_key?: string;
  provider?: string;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_TIMEOUT_MS = 180_000;
const ANTHROPIC_VERSION = '2023-06-01';

/** Anthropic stop_reason → 中性停因 stopReason（tool_use 统一 tool_calls；其余原值透传） */
export function mapFinishReason(stopReason: string | null | undefined): string | undefined {
  if (!stopReason) return undefined;
  if (stopReason === 'tool_use') return 'tool_calls';
  return stopReason; // 'stop' | 'max_tokens' | 'pause_turn' | 'refusal' …
}

/**
 * Anthropic usage → 中性（cr-440 语义校准）：官方 input_tokens 仅计非缓存
 * 输入，cache_read / cache_creation 是独立桶（与 OpenAI/DeepSeek 的
 * 「prompt 含缓存」口径不同）——中性 prompt = 三桶之和；cacheMiss =
 * prompt − cacheHit（含写入桶，openai 库同款推导）；total 官方无此字段，
 * 本映射补齐（prompt + completion）。
 */
export function mapAnthropicUsage(raw: unknown): AnthropicUsage | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const r = raw as {
    input_tokens?: unknown; output_tokens?: unknown;
    cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown;
  };
  const uncached = Number(r.input_tokens ?? 0);
  const hit = Number(r.cache_read_input_tokens ?? 0);
  const creation = Number(r.cache_creation_input_tokens ?? 0);
  const prompt = uncached + hit + creation;
  const completion = Number(r.output_tokens ?? 0);
  const usage: AnthropicUsage = { prompt, completion, total: prompt + completion };
  if (hit > 0 || creation > 0) {
    usage.cacheHit = hit;
    usage.cacheMiss = prompt - hit;
  }
  return usage;
}

/**
 * 中性消息序 → Anthropic 请求形态（导出测试锁定）：
//   · system 抽出进顶层 system 参数（Anthropic 不收 messages 内 system）；
//   · assistant 带 tool_calls → content 块 [{type:'tool_use', id, name, input}]；
//   · role:'tool' → user 消息 content 块 [{type:'tool_result', tool_use_id, content}]；
//   · 其余原样（string content 直传）。
 */
export function toAnthropicMessages(messages: AnthropicMessage[]): { system?: string; messages: Array<Record<string, unknown>> } {
  const system: string[] = [];
  const out: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === 'system') { if (m.content) system.push(m.content); continue; }
    if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: String(m.tool_call_id ?? ''), content: typeof m.content === 'string' ? m.content : '' }],
      });
      continue;
    }
    // thinking 回放（cr-98）：Anthropic 扩展思考 + 工具调用要求回传上一 turn
    // 的 thinking 块（含签名），否则 400。assistant 消息带 reasoning +
    // thinkingSignature 时原样重建。
    const sig = (m as { thinkingSignature?: unknown }).thinkingSignature;
    if (typeof sig === 'string' && sig !== '' && typeof m.content === 'string' && m.role === 'assistant') {
      // 注意：thinking 块文本来自消息级 reasoning 字段（loop 装配时并入）
      const reasoning = (m as { reasoning?: unknown }).reasoning;
      if (typeof reasoning === 'string' && reasoning !== '') {
        out.push({ role: 'assistant', content: assistantBlocks(m, { thinking: reasoning, signature: sig }) });
        continue;
      }
    }

    const rawCalls = (m as { tool_calls?: unknown }).tool_calls;
    if (Array.isArray(rawCalls) && rawCalls.length > 0) {
      out.push({ role: 'assistant', content: assistantBlocks(m) });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return { ...(system.length ? { system: system.join('\n\n') } : {}), messages: out };
}

/** 工具规格（OpenAI function 嵌套）→ Anthropic 扁平形态 */
export function toAnthropicTools(tools: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(tools)) return undefined;
  return tools.map((t) => {
    const spec = t as { type?: string; function?: { name?: unknown; description?: unknown; parameters?: unknown } };
    if (spec.type === 'function' && spec.function) {
      return {
        name: String(spec.function.name ?? ''),
        ...(spec.function.description ? { description: String(spec.function.description) } : {}),
        ...(spec.function.parameters ? { input_schema: spec.function.parameters } : {}),
      };
    }
    return t; // 已是扁平/未知形态原样透传
  });
}

function safeParseJson(raw: unknown): Record<string, unknown> {
  if (raw === null || raw === undefined) return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw)) as Record<string, unknown>; } catch { return {}; }
}

/**
 * assistant 消息 → content 块序列：[thinking 块?] + text + tool_use…
 * （cr-440 并源：thinking 回放与普通 tool_calls 两分支的同构尾部）
 */
function assistantBlocks(m: AnthropicMessage, think?: { thinking: string; signature: string }): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (think) blocks.push({ type: 'thinking', thinking: think.thinking, signature: think.signature });
  if (m.content) blocks.push({ type: 'text', text: m.content });
  const rawCalls = (m as { tool_calls?: unknown }).tool_calls;
  for (const tc of (Array.isArray(rawCalls) ? rawCalls : []) as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>) {
    blocks.push({ type: 'tool_use', id: String(tc.id ?? ''), name: String(tc.function?.name ?? ''), input: safeParseJson(tc.function?.arguments) });
  }
  return blocks;
}

/**
 * Anthropic SSE 事件 → 中性分片（有状态映射器）。input_json_delta 的
 * index 归属：Anthropic 事件带顶层 index（content block 序号）——映射器
 * 维护 block index → tool index 的指派（content_block_start 时登记）。
 * usage 分段合并：输入侧计数只在 message_start 报告，输出侧只在
 * message_delta——部分值缺省归 0，若 spread 覆盖会把输入侧清零（cr-440：
 * 此前无合并状态，消费方各自为政，真机 prompt 统计恒 0）。
 */
export function createAnthropicChunkMapper(): (json: unknown) => AnthropicChunk | null {
  const toolIndexByBlock = new Map<number, number>();
  let tcCount = 0;
  const thinkingBlocks = new Set<number>();
  const sigBufByBlock = new Map<number, string>();
  // 分段 usage 合并态：输入侧只在 message_start、输出侧只在 message_delta
  // 报告（缺省归 0）。字段级 max 合并——同流内输入侧计数恒定，分段口径
  // 不一致（如 message_delta 重复报输入侧但缺 cache 桶）时取更全的一份，
  // 保证 cacheMiss = prompt − cacheHit 不变式不被走散的重复报告破坏
  let usageAcc: AnthropicUsage | undefined;
  const mergeUsage = (raw: unknown): AnthropicUsage | undefined => {
    const u = mapAnthropicUsage(raw);
    if (u === undefined) return undefined;
    const acc: AnthropicUsage = usageAcc === undefined
      ? { prompt: 0, completion: 0 }
      : { ...usageAcc };
    for (const k of ['prompt', 'completion', 'cacheHit', 'cacheMiss'] as const) {
      const v = u[k];
      if (v !== undefined && v > (acc[k] ?? 0)) acc[k] = v;
    }
    acc.total = acc.prompt + acc.completion;
    usageAcc = acc;
    return acc;
  };

  return (json) => {
    const e = (json ?? {}) as {
      type?: string; index?: unknown; delta?: unknown; content_block?: { signature?: unknown;
        type?: string; id?: unknown; name?: unknown;
      }; message?: { stop_reason?: unknown; usage?: unknown }; usage?: unknown;
    };
    const blockIndex = typeof e.index === 'number' ? e.index : -1;
    switch (e.type) {
      case 'content_block_start': {
        const block = e.content_block;
        if (block?.type === 'thinking') thinkingBlocks.add(blockIndex);

        if (block?.type === 'tool_use') {
          const index = tcCount++;
          toolIndexByBlock.set(blockIndex, index);
          return { delta: '', toolCalls: [{ index, id: String(block.id ?? ''), name: String(block.name ?? ''), argumentsDelta: '' }] };
        }
        return null;
      }
      case 'content_block_delta': {
        const d = e.delta as { type?: string; text?: unknown; partial_json?: unknown; thinking?: unknown; signature?: unknown } | undefined;
        if (d?.type === 'text_delta') return { delta: String(d.text ?? '') };
        if (d?.type === 'input_json_delta') {
          const index = toolIndexByBlock.get(blockIndex) ?? 0;
          return { delta: '', toolCalls: [{ index, argumentsDelta: String(d.partial_json ?? '') }] };
        }
        if (d?.type === 'thinking_delta') return { delta: '', reasoning: String(d.thinking ?? '') };
        if (d?.type === 'signature_delta') {
          // 官方流式签名形态（cr-440 校准）：增量传输、按块累积，
          // content_block_stop 只收束不携带载荷
          if (thinkingBlocks.has(blockIndex)) {
            sigBufByBlock.set(blockIndex, (sigBufByBlock.get(blockIndex) ?? '') + String(d.signature ?? ''));
          }
          return null;
        }
        return null;
      }
      case 'message_start': {
        // message_start 的 message.usage 携带输入侧计数——入合并态透传
        // （停因留给 message_delta）
        const usage = mergeUsage(e.message?.usage);
        return usage !== undefined ? { delta: '', usage } : null;
      }
      case 'message_delta': {
        // 真实线格式：stop_reason 在事件顶层 delta 子对象、usage 在事件
        // 顶层（官方 SDK 事件形态）；兼容 message.stop_reason 旧读法
        const d = e.delta as { stop_reason?: unknown } | undefined;
        const stopReason = mapFinishReason((d?.stop_reason ?? e.message?.stop_reason) as string | undefined);
        const usage = mergeUsage(e.usage ?? e.message?.usage);
        if (stopReason === undefined && usage === undefined) return null;
        return { delta: '', ...(stopReason !== undefined ? { stopReason } : {}), ...(usage !== undefined ? { usage } : {}) };
      }
      case 'error': {
        throw new Error('Anthropic SSE error 事件: ' + JSON.stringify(e).slice(0, 300));
      }
      case 'content_block_stop': {
        if (!thinkingBlocks.has(blockIndex)) return null;
        thinkingBlocks.delete(blockIndex);
        const sig = sigBufByBlock.get(blockIndex);
        sigBufByBlock.delete(blockIndex);
        if (sig === undefined || sig === '') return null;
        return { delta: '', thinkingSignature: sig };
      }

      default:
        return null; // ping / message_stop 等无载荷事件
    }
  };
}

/** HTTP 错误响应 → LlmHttpError（读 body 文案 + Retry-After 头；cr-98） */
async function httpError(response: Response): Promise<LlmHttpError> {
  const text = await response.text().catch(() => '');
  return new LlmHttpError(response.status, `LLM HTTP ${response.status}: ${text.slice(0, 500)}`, parseRetryAfter(response.headers.get('retry-after')));
}

export class AnthropicCompletions {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  readonly defaultModel?: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly controllers = new Set<AbortController>();
  private closed = false;

  constructor(options: AnthropicOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.defaultModel;
    this.headers = options.headers ?? {};
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async *stream(params: AnthropicRequest): AsyncGenerator<AnthropicChunk, void, void> {
    if (this.closed) throw new Error('AnthropicCompletions 已 close');
    const model = params.model ?? this.defaultModel;
    if (!model) throw new Error('model 未指定（params.model 或构造参数 defaultModel）');
    const { signal, api_key, provider: _provider, headers: extraHeaders, ...restParams } = params;
    const restStripped = stripTransportKeys(restParams as Record<string, unknown>);
    const authKey = api_key || this.apiKey;
    const { max_tokens, temperature, top_p, stop, tools, messages, ...rest } = restStripped as Record<string, unknown>;
    const mapped = toAnthropicMessages(messages as AnthropicMessage[]);
    const body: Record<string, unknown> = {
      model,
      max_tokens: typeof max_tokens === 'number' ? max_tokens : 4096,
      stream: true,
      ...rest,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(top_p !== undefined ? { top_p } : {}),
      ...(stop !== undefined ? { stop_sequences: Array.isArray(stop) ? stop : [stop] } : {}),
      ...(mapped.system !== undefined ? { system: mapped.system } : {}),
      messages: mapped.messages,
    };
    const anthropicTools = toAnthropicTools(tools);
    if (anthropicTools !== undefined) body.tools = anthropicTools;
    const controller = new AbortController();
    this.controllers.add(controller);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armProgressTimeout = () => {
      if (this.timeoutMs <= 0) return;
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new Error('LLM 响应超时（' + Math.round(this.timeoutMs / 1000) + 's 无进展：建连、响应头或流式数据）')),
        this.timeoutMs,
      );
      timer.unref();
    };
    try {
      armProgressTimeout();
      const response = await this.fetchImpl(this.baseUrl + '/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': authKey ?? '',
          'anthropic-version': ANTHROPIC_VERSION,
          ...this.headers,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) throw await httpError(response);
      if (!response.body) throw new Error('LLM 响应缺少 body');
      armProgressTimeout();
      const mapEvent = createAnthropicChunkMapper();
      for await (const data of sseDataEvents(response.body)) {
        armProgressTimeout();
        let json: unknown;
        try { json = JSON.parse(data); } catch { throw new Error('LLM SSE 数据解析失败: ' + data.slice(0, 200)); }
        const chunk = mapEvent(json);
        if (chunk) yield chunk;
      }
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  /**
   * GET /v1/models 模型发现（Anthropic 原生清单端点；部分账号需在端点
   * 设置中显式启用）。返回条目 { id }（字典序）——端点不暴露上下文窗口
   * （cr-1881），contextWindow 不带。
   */
  async listModels(params: { api_key?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<LlmModelEntry[]> {
    if (this.closed) throw new Error('AnthropicCompletions 已 close');
    const authKey = params.api_key || this.apiKey;
    const response = await this.fetchImpl(this.baseUrl + '/v1/models?limit=1000', {
      headers: {
        'x-api-key': authKey ?? '',
        'anthropic-version': ANTHROPIC_VERSION,
        ...this.headers,
        ...params.headers,
      },
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!response.ok) throw await httpError(response);
    const json = (await response.json()) as { data?: unknown };
    if (!Array.isArray(json.data)) throw new Error('LLM /v1/models 响应缺少 data 数组（非 Anthropic 端点）');
    return modelEntriesOf(json.data as Array<Record<string, unknown>>, (m) => String(m.id ?? ''));
  }

  /** stream 的聚合语法糖（同 openai 库 chat 形态） */
  async chat(params: AnthropicRequest): Promise<AnthropicChatResult> {
    const model = params.model ?? this.defaultModel ?? '';
    let text = '';
    let reasoning = '';
    let stopReason: string | undefined;
    let usage: AnthropicUsage | undefined;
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
      ...(usage !== undefined ? { usage } : {}),
    };
  }

  close(): void {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }
}