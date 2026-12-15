// ============================================================
// ac-llm/src/service.ts —— LLM 纯路由服务（cordis Service）
//
// 本包同时是 LLM 域契约的 owning package：域类型见 ./contract.ts，
// llm/* 事件目录见 ./events.ts（谁 emit 谁声明）。
//
// ctx.llm：provider 工厂注册表 + 惰性实例化 + model→provider 路由。
//   · register —— 适配器薄行注册工厂。fiber 归属：this.ctx 经 cordis
//     tracker 指向【调用方插件】的 context，注册随该插件卸载自动回收
//     （已实例化的 provider 会被调用 close()）——插件作者零 dispose 代码。
//   · stream —— AsyncIterable<Chunk>；chat 是 stream 的聚合语法糖。
//   · 首块前重试（2026-09-05 nana 事故 + cr-98 扩展）：dispatch 在【首块
//     chunk 产出前】遇可重试故障——网络层瞬时故障（fetch failed/
//     ECONNRESET…，isTransientNetworkError）∪ HTTP 429 限流/5xx 服务端
//     故障（isRetryableLlmHttpError，LlmHttpError 结构化分类住
//     ac-error-core）——按退避重试（缺省 2 次：500ms/1500ms）；HTTP 侧
//     等待尊重服务端 Retry-After（缺省回落固定退避）。已产出任何 chunk
//     后不重试——重放会向下游重复输出已聚合文本。重试过程走
//     logger.warn；llm/chat-error 仅在最终失败时发射（语义不变）。裁决
//     依据：重试属调用编排域，不属连接定义域
//     （docs/llm-protocol-extensibility §五）。
//   · 事件：llm/before-chat（waterfall 拦截，改写输入或短路）、
//     llm/chat-error（emit，监控/降级订阅）。
//   · 首字延迟遥测（cr-1631）：dispatch 按尝试计时——请求发起 → 首个
//     有效载荷片（非空正文/推理/工具分片）到达，按 provider 入滚动窗口
//     （lastErrors 同族的健康面），stats 透出 lastMs/p50Ms/p95Ms。
//
// 关键语义：路由发生在拦截【之后】——拦截器改写 input.model 即改写路由。
// 升级 llm provider = 换一行：inject 的依赖方 fiber 由 cordis 自动回滚重载。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { describeError, isRetryableLlmHttpError, isTransientNetworkError, llmRetryWaitMs, LlmHttpError } from 'ac-error-core';
import type {
  LlmChatCall,
  LlmChatInput,
  LlmChatResult,
  LlmProvider,
  LlmProviderFactory,
  LlmStreamChunk,
  LlmUsage,
} from './contract.ts';

/**
 * 服务端流内终止的步级停因词（cr-1761）：命中即视同流中途失败（aborted + streamError）。
 * `error` = ac-openai-completions 流 EOF 无停因时合成的哨兵词；其余为 OpenAI 兼容网关
 * 的非标准 finish_reason 原值（GLM：sensitive 输出审核拦截 / network_error 断流；OpenAI
 * 官方 content_filter）。中性词 stop / tool_calls / length 与各适配器未归一原值
 *（end_turn / max_tokens 等）不在表内——那是「模型正常停了」。
 */
const STREAM_TRUNCATION_STOP_REASONS: ReadonlySet<string> = new Set(['error', 'sensitive', 'network_error', 'content_filter']);

/** LLM 域错误（机器可读 code）。显式字段赋值——参数属性不被 Node 原生
 *  TS strip-only 加载器支持（yml 文件路径行在无 tsx hook 的进程也会加载本文件） */
export class LlmError extends Error {
  readonly code: 'NO_PROVIDER' | 'PROVIDER_ERROR';

  constructor(code: 'NO_PROVIDER' | 'PROVIDER_ERROR', message: string) {
    super(message);
    this.code = code;
    this.name = 'LlmError';
  }
}

/** provider 注册元数据（model 路由清单 + 描述） */
export interface LlmRegisterMeta {
  /** 可路由 model 清单：精确匹配优先，其次前缀匹配（m / m-* / m/*） */
  models?: string[];
  description?: string;
  /** 连接锚点（诊断 + /models 发现 RPC 的 baseURL 透出；可选） */
  baseUrl?: string;
  /**
   * 连接协议（cr-39 多态扩展）：注册行声明（ac-llm-pool 按池条目
   * protocol 透传）；stats 透出供前端/诊断区分——不参与路由。
   */
  protocol?: string;
  /**
   * 模型能力元数据（探测/手配）：model → {vision?, hidden?, contextWindow?}。
   * llm/providers stats 透出 → 前端视觉徽章与下拉过滤；contextWindow = 手配
   * 容量声明（cr-99 观测面——溢出预警消费）；不参与路由。
   */
  modelMeta?: Record<string, { vision?: boolean; hidden?: boolean; contextWindow?: number }>;
  /**
   * 视觉门控有效清单（精确 > 前缀 m-/m/ > 通配 *——显式 visionModels ∪
   * models[].vision 探测标志，注册行算好并集传入）。适配层物化/剥离、
   * `visionOf()` 查询口（系统提示词模型能力注入）同一判定单源。
   */
  visionModels?: string[];
}

/** 路由查询（provider 与 model 至少给一项；provider 优先） */
export interface LlmRouteQuery {
  provider?: string;
  model?: string;
}

/**
 * 首字延迟（TTFT，time to first token）遥测快照（cr-1631）：dispatch 层
 * 按尝试计时——请求发起 → 首个有效载荷片（非空正文/推理/工具分片）到达。
 * 不含拦截链（离线闸预检/凭据注入）、重试退避与失败尝试（失败尝试无
 * 首字）；stream/chat 两路径同计。窗口 = 该 provider 最近 TTFT_WINDOW 次
 * 成功出首字的调用——诊断快照口径（近期手感），非全量统计。
 */
export interface LlmTtftStats {
  /** 窗口内样本数（≤ TTFT_WINDOW） */
  samples: number;
  /** 最近一次首字延迟（毫秒） */
  lastMs: number;
  /** 窗口中位数（毫秒，最近秩） */
  p50Ms: number;
  /** 窗口 p95（毫秒，最近秩） */
  p95Ms: number;
  /** 最近一次样本时刻（epoch 毫秒） */
  at: number;
}

/** provider 诊断快照（UI/冒烟用） */
export interface LlmProviderStats {
  name: string;
  models: string[];
  instantiated: boolean;
  description?: string;
  /** 连接锚点（注册行声明时透出） */
  baseUrl?: string;
  /** 模型能力元数据（vision/hidden/contextWindow；前端徽章与下拉过滤消费） */
  modelMeta?: Record<string, { vision?: boolean; hidden?: boolean; contextWindow?: number }>;
  /** 视觉门控有效清单（显式 ∪ 探测；visionOf 查询与适配层同源） */
  visionModels?: string[];
  /** 连接协议（cr-39 多态：注册行按池条目 protocol 透传；诊断区分用） */
  protocol?: string;
  /** 最近错误健康态（cr-99：AUTH/QUOTA/RATE_LIMIT/SERVER/INVALID/UNKNOWN + 时间 + 摘要；前端徽章数据源） */
  lastError?: { kind: string; at: number; message: string };
  /** 首字延迟遥测（cr-1631；该 provider 尚无成功出首字的调用 = 缺席） */
  ttft?: LlmTtftStats;
}

/**
 * 模型名 × 模式清单匹配（视觉门控口径）：精确 > 前缀 `m-`/`m/` > 通配
 * `'*'`。与 ac-openai-completions 的 modelMatchesPatterns 同款语义——
 * 本行不依赖协议纯库（分层纪律），两处由对拍测试锁定防漂移。
 */
function modelMatchesPatterns(model: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  if (patterns.includes(model) || patterns.includes('*')) return true;
  return patterns.some((m) => model.startsWith(`${m}-`) || model.startsWith(`${m}/`));
}

/**
 * 首字延迟样本窗口（cr-1631）：每 provider 保留最近 N 次成功出首字的调用
 * ——滚动覆盖最旧。
 */
export const TTFT_WINDOW = 64;

/**
 * 首字判定（cr-1631）：片携带实际产出——非空正文 / 非空推理 / 工具调用
 * 分片。只带 usage / stopReason / 签名的片不算首字：Anthropic message_start
 * 的 {usage} 片先于任何内容到达，空响应的收尾片亦然——按「首块 chunk」
 * 计时会把它们误记成首字。
 */
function carriesOutput(chunk: LlmStreamChunk): boolean {
  return !!chunk.delta || !!chunk.reasoning || !!chunk.toolCalls?.length;
}

/** 最近秩百分位（nearest rank）：升序样本取第 ceil(p% × n) 位 */
function percentileOf(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** 瞬时网络错误重试策略（首块 chunk 产出前的建连/握手失败） */
export interface TransientRetryPolicy {
  /** 重试次数上限（0 = 禁用；缺省 2） */
  retries?: number;
  /** 每次重试的退避毫秒，按次序取用、越界复用末值（缺省 [500, 1500]） */
  backoffMs?: number[];
}

/** LlmService 构造参数（行装配缺省；测试注入短退避） */
export interface LlmServiceOptions {
  transientRetry?: TransientRetryPolicy;
}

/** 可中止的退避等待：signal 中止即以 reason 拒绝（中止不是故障，不再重试） */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    function onAbort(): void {
      clearTimeout(timer);
      reject(signal!.reason);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class LlmService extends Service {
  private factories = new Map<string, { factory: LlmProviderFactory; meta: LlmRegisterMeta }>();
  private instances = new Map<string, LlmProvider>();
  private readonly transientRetry: Required<TransientRetryPolicy>;

  constructor(ctx: Context, options: LlmServiceOptions = {}) {
    super(ctx, 'llm');
    // 显式字段赋值（Node strip-only 加载器不支持参数属性）
    const retry = options.transientRetry ?? {};
    this.transientRetry = {
      retries: retry.retries ?? 2,
      backoffMs: retry.backoffMs ?? [500, 1500],
    };
  }

  /**
   * 注册 provider 工厂（不实例化——首次 stream/chat 才构造）。
   * fiber 归属：经 tracker，this.ctx = 调用方插件 context；
   * 该插件卸载时工厂与已实例化 provider 自动回收。
   *
   * @returns effect disposer（一般无需手动调用——随注册方 fiber 卸载自动执行）
   */
  register(name: string, factory: LlmProviderFactory, meta: LlmRegisterMeta = {}) {
    if (this.factories.has(name)) {
      throw new Error(`llm provider "${name}" 已注册`);
    }
    return this.ctx.fiber.effect(() => {
      this.factories.set(name, { factory, meta });
      return async () => {
        this.factories.delete(name);
        const instance = this.instances.get(name);
        if (instance) {
          this.instances.delete(name);
          await instance.close?.();
        }
      };
    }, `llm.register(${name})`);
  }

  /**
   * 原位替换一个已注册 provider 的元数据（cr-99 观测/意图分离）：只动
   * meta，不动工厂、不换实例、不触发 close——观测性更新（发现缓存刷新、
   * 探测标志、健康状态）经此通道，在途请求不受影响。意图性变更（连接
   * 定义变了：baseUrl/协议/凭据语义）仍走撤/挂重注册——重挂才会
   * close() 中止在途流。
   */
  replaceMeta(name: string, meta: LlmRegisterMeta): void {
    const entry = this.factories.get(name);
    if (entry === undefined) throw new LlmError('NO_PROVIDER', `未注册的 llm provider "${name}"（${this.roster()}）`);
    this.factories.set(name, { ...entry, meta });
  }

  /** 已注册 provider 名单 */
  providers(): string[] {
    return [...this.factories.keys()];
  }

  /** 诊断快照（是否已实例化等；UI/冒烟用） */
  stats(): LlmProviderStats[] {
    return [...this.factories.entries()].map(([name, { meta }]) => ({
      name,
      models: meta.models ?? [],
      instantiated: this.instances.has(name),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.baseUrl ? { baseUrl: meta.baseUrl } : {}),
      ...(meta.protocol ? { protocol: meta.protocol } : {}),
      ...(meta.modelMeta && Object.keys(meta.modelMeta).length > 0 ? { modelMeta: meta.modelMeta } : {}),
      ...(meta.visionModels && meta.visionModels.length > 0 ? { visionModels: meta.visionModels } : {}),
      ...(this.lastErrors.get(name) ? { lastError: this.lastErrors.get(name) } : {}),
      ...(this.ttft.has(name) ? { ttft: this.ttftOf(name) } : {}),
    }));
  }

  /**
   * 视觉能力查询（静态判定：注册 meta 的有效 visionModels 清单——
   * 精确 > 前缀 > 通配，与适配层物化门控同一匹配单源）。系统提示词
   * 模型能力注入等消费面用。
   * @returns true/false = 注册面可判定；undefined = 无能力元数据
   * （未声明 visionModels 的 provider——如实未知，消费方自行缺省）
   */
  visionOf(model: string, provider?: string): boolean | undefined {
    let name: string;
    try {
      name = this.resolveProvider({ ...(provider ? { provider } : {}), model });
    } catch {
      return undefined; // 无法路由（无 provider 注册）= 未知
    }
    const meta = this.factories.get(name)?.meta;
    if (meta?.visionModels === undefined || meta.visionModels.length === 0) return undefined;
    return modelMatchesPatterns(model, meta.visionModels);
  }

  /**
   * 同名 model 跨 provider 命中清单（确定性消歧依据；cr-99）。
   * 精确命中与前缀命中各自收集全部命中的 provider 名，>1 时取字典序
   * 最小者并向 logger.warn 报一次歧义——裸模型名路由不再依赖注册序
   * （config 键序）：调换连接先后不再悄悄改变路由结果。
   */
  private resolveByModels(model: string, exact: boolean): string | undefined {
    const hits: string[] = [];
    for (const [name, { meta }] of this.factories) {
      const matched = exact
        ? meta.models?.includes(model)
        : meta.models?.some((m) => model.startsWith(`${m}/`) || model.startsWith(`${m}-`));
      if (matched) hits.push(name);
    }
    if (hits.length > 1) {
      hits.sort((a, b) => a.localeCompare(b));
      this.ctx.logger.warn(
        '[llm] 裸模型名 %C 被 %C 个连接同时命中（%C）——按字典序取 %C；显式 name@model 引用可消除歧义',
        model,
        String(hits.length),
        hits.join(' · '),
        hits[0],
      );
    }
    return hits[0];
  }

  /** 解析 provider 名：显式指定 > models 精确匹配 > models 前缀匹配（同名多命中 = 字典序消歧 + warn，cr-99） */
  resolveProvider(query: LlmRouteQuery): string {
    if (query.provider) {
      if (!this.factories.has(query.provider)) {
        throw new LlmError('NO_PROVIDER', `未注册的 llm provider "${query.provider}"（${this.roster()}）`);
      }
      return query.provider;
    }
    const model = query.model;
    if (!model) throw new LlmError('NO_PROVIDER', '路由需要 provider 或 model 至少一项');
    const exact = this.resolveByModels(model, true);
    if (exact !== undefined) return exact;
    const prefixed = this.resolveByModels(model, false);
    if (prefixed !== undefined) return prefixed;
    throw new LlmError('NO_PROVIDER', `model "${model}" 无法路由到任何 provider（${this.roster()}）`);
  }

  async *stream(input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
    // 细分事件在拦截链之后发射：观察者看到的是最终流（含拦截器改写）。
    // 边界事件与 chat() 同款成对发射（谁流谁发——消费者 break 提前退出
    // 经 finally 仍收 delta-end）
    this.ctx.emit('llm/delta-start', input, input.meta);
    try {
      for await (const chunk of this.run({ input })) {
        this.ctx.emit('llm/delta', input, chunk, input.meta);
        yield chunk;
      }
    } finally {
      this.ctx.emit('llm/delta-end', input, input.meta);
    }
  }

  /**
   * chat 是 stream 的聚合语法糖：拼接 delta/reasoning，聚合 toolCalls，收尾
   * stopReason/usage；并记步内相位序（textBeforeTools——正文/工具分片首见先后，
   * 前端思考过程卡片的步内渲染序依据）。
   */
  async chat(input: LlmChatInput): Promise<LlmChatResult> {
    const call: LlmChatCall = { input };
    let text = '';
    let reasoning = '';
    let stopReason: string | undefined;
    let usage: LlmUsage | undefined;
    let thinkingSignature: string | undefined;
    const toolCalls = new Map<number, { id: string; name: string; args: string; signature?: string }>();
    // 相位序标记（步内卡片顺序）：首个非空 delta / 首个工具分片谁先到——
    // 谁先见谁在前。仅两者都出现时才有意义（见返回处条件展开）
    let sawText = false;
    let sawTools = false;
    let textBeforeTools: boolean | undefined;
    // 思考相位计时（与前端直播 reasoningStartAt 同源定义）：首个 reasoning
    // 片到达 → 首个非 reasoning 片（正文/工具调用分片）到达。定格为
    // reasoningMs 随结果透传——落盘后历史回放恢复「已思考 · XmYs」。
    let reasoningStartAt = 0;
    let reasoningMs: number | undefined;
    let reasoningLastAt = 0;
    const closeReasoningPhase = (at: number) => {
      if (reasoningStartAt && reasoningMs === undefined) {
        reasoningMs = Math.max(1, at - reasoningStartAt);
      }
    };
    // 正文相位计时（cr-766）：首个正文 delta 到达 → 流末（正常收束/中止）。
    let textStartAt = 0;
    this.ctx.emit('llm/delta-start', input, input.meta);
    // 中止/错误收敛（cr-766 / cr-1042）：AbortError 与流中途失败均不再
    // 丢弃已聚合内容上抛——部分聚合（aborted: true）返回，调用方（loop）
    // 据此构造保真步记录。已产出任何 chunk 后流中断是用户中断的常态
    // 形态；流中途失败（断连/断流）同样带出中断前模型已流出的思考/
    // 正文——丢弃 = 半截输出整段蒸发。首块前失败无内容可保真，照常上抛。
    let aborted = false;
    let streamError: string | undefined;
    let produced = false;
    try {
      for await (const chunk of this.run(call)) {
        produced = true;
        this.ctx.emit('llm/delta', input, chunk, input.meta);
        if (chunk.delta) {
          closeReasoningPhase(Date.now());
          if (!sawText) { sawText = true; if (textBeforeTools === undefined && sawTools) textBeforeTools = false; if (!textStartAt) textStartAt = Date.now(); }
          text += chunk.delta;
        }
        if (chunk.reasoning) {
          if (!reasoningStartAt) reasoningStartAt = Date.now();
          reasoningLastAt = Date.now();
          reasoning += chunk.reasoning;
        }
        for (const frag of chunk.toolCalls ?? []) {
          closeReasoningPhase(Date.now());
          if (!sawTools) { sawTools = true; if (textBeforeTools === undefined && sawText) textBeforeTools = true; }
          const acc = toolCalls.get(frag.index) ?? { id: '', name: '', args: '' };
          if (frag.id) acc.id = frag.id;
          if (frag.name) acc.name = frag.name;
          if (frag.argumentsDelta) acc.args += frag.argumentsDelta;
          // 签名透传（cr-443）：Gemini 整段到达——last-wins 覆盖即聚合
          if (frag.signature) acc.signature = frag.signature;
          toolCalls.set(frag.index, acc);
        }
        if (chunk.stopReason) stopReason = chunk.stopReason;
        if (chunk.usage) usage = chunk.usage;
        if (chunk.thinkingSignature !== undefined) thinkingSignature = chunk.thinkingSignature;
      }
    } catch (err) {
      const isAbort = input.signal?.aborted && (err instanceof Error ? err.name === 'AbortError' : String(err).includes('abort'));
      if (isAbort) aborted = true;
      // 错误收敛（cr-1042）：流中途失败且已产出内容 → 部分聚合返回
      //（streamError 供调用方归因中断/错误）；首块前失败照常上抛。
      else if (produced) { aborted = true; streamError = describeError(err); }
      else throw err;
    } finally {
      this.ctx.emit('llm/delta-end', input, input.meta);
    }
    // cr-1761 流截断收敛：步级停因为非中性词 = 服务端在 HTTP 200 的流内终止了推理
    //（适配器哨兵合成的 'error'——流 EOF 无停因；或网关原值 'sensitive' / 'network_error' /
    // 'content_filter'——GLM 审核拦截 / 断流形态）。此前只认抛错为失败，这类残缺响应
    // 被当成完整回答 → loop 判 completed + 空终稿。与抛错路径同款收敛：aborted + streamError
    //（已流出的思考/正文照常保留，cr-1042），loop 据此 error 收束——不新增 run 收束词。
    // 中性词（stop / tool_calls / length 及各适配器未归一原值如 end_turn / max_tokens）
    // 不在此判定——它们是「模型正常停了」，归一现状见 run-finish-vocabulary §六。
    if (!aborted && stopReason !== undefined && STREAM_TRUNCATION_STOP_REASONS.has(stopReason)) {
      aborted = true;
      streamError = `模型流被服务端终止（finish_reason=${stopReason}）`;
    }
    // 流末仍在思考相位（纯 reasoning 无正文/工具的收束步）：以流结束时刻
    // 收口——思考确实持续到了最后（中止形态用最后 reasoning 片时刻，
    // 不把 abort 往返延迟计入思考时长）
    if (aborted && reasoningStartAt && reasoningMs === undefined) closeReasoningPhase(reasoningLastAt || Date.now());
    else closeReasoningPhase(Date.now());
    const calls = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      // 聚合兜底：从未收到 id/name 的分片（provider 空冲洗等）不成为调用——
      // 否则 loop 会执行 "unknown tool:"，并在落盘步记录里留下无结果的
      // 幻影工具卡（前端渲染为永久转圈）
      .filter(([, acc]) => acc.id && acc.name)
      .map(([, acc]) => ({ id: acc.id, name: acc.name, arguments: acc.args, ...(acc.signature ? { signature: acc.signature } : {}) }));
    return {
      provider: this.nominalProvider(call.input),
      model: call.input.model,
      text,
      ...(reasoning ? { reasoning } : {}),
      ...(aborted ? { aborted: true } : {}),
      ...(streamError !== undefined ? { streamError } : {}),
      ...(calls.length ? { toolCalls: calls } : {}),
      ...(calls.length && text ? { textBeforeTools: textBeforeTools ?? false } : {}),
      ...(reasoningMs !== undefined ? { reasoningMs } : {}),
      ...(textStartAt ? { textMs: Math.max(1, Date.now() - textStartAt) } : {}),
      ...(call.elapsedMs !== undefined ? { elapsedMs: call.elapsedMs } : {}),
      ...(stopReason ? { stopReason } : {}),
      ...(usage ? { usage } : {}),
      ...(thinkingSignature !== undefined ? { thinkingSignature } : {}),
    };
  }

  /** waterfall 拦截链：llm/before-execute 监听器可变异 call.input 改写请求/路由 */
  private async *run(call: LlmChatCall): AsyncIterable<LlmStreamChunk> {
    yield* this.ctx.waterfall('llm/before-chat', call, () => this.dispatch(call));
  }

  /**
   * provider 最近错误健康态（cr-99 健康面）：name → { kind, at, message }。
   * dispatch 最终失败时记录（成功调用不清除——「上次错误」是有效的历史
   * 诊断信息）；stats 透出供前端徽章（key 失效/限流中）。LlmHttpError
   * 结构化分类，其余错误归 'UNKNOWN'。
   */
  private readonly lastErrors = new Map<string, { kind: string; at: number; message: string }>();

  /**
   * 首字延迟样本窗（cr-1631）：provider → { samples（时间序，最近 N 次）,
   * at（最近样本时刻） }。随 provider 名存活、重挂不清——与 lastErrors
   * 同款：历史诊断信息，窗口滚动自然淘汰。
   */
  private readonly ttft = new Map<string, { samples: number[]; at: number }>();

  /**
   * 分发到 provider 实例，含瞬时网络错误退避重试（2026-09-05 nana 事故）：
   * 仅【首块 chunk 产出前】的失败可重试——重放已部分输出的流会向
   * chat()/stream() 消费方重复产出（文本翻倍）。退避等待可被调用方
   * signal 中止（中止优先于重试）。最终失败才发射 llm/chat-error；
   * 每次重试经 logger.warn 留痕（describeError 展开 cause 链）。
   */
  private async *dispatch(call: LlmChatCall): AsyncIterable<LlmStreamChunk> {
    const input = call.input; // 读取时机在拦截之后：改写生效
    const provider = this.resolveProvider(input);
    // meta 是本域透传键（事件载荷增强用），剥离后才进 provider——请求体
    // 永不携带。provider/headers 保留（路由状态可观测归属连接 / 会话亲和
    // 头透传）；其剥离在协议库序列化边界（ac-openai-completions 与
    // api_key 同纪律：OpenAI 对未知顶层字段严格 400）
    const { meta: _meta, ...providerInput } = input;
    const instance = this.instance(provider);
    const { retries, backoffMs } = this.transientRetry;
    // API 计时（token/秒速率统计源）：每次尝试单独计时（发起 → 该尝试
    // 正常收尾/抛错），elapsedAcc 累加各尝试——重试间的退避等待
    // （abortableSleep）不计入。成功收尾时回填 call.elapsedMs（chat()
    // 聚合读取；失败抛错路径无结果对象可挂，不回填）。
    let elapsedAcc = 0;
    for (let attempt = 0; ; attempt++) {
      // delivered = 已向下游产出过 chunk。置位先于 yield：即便首块
      // 投递时消费方抛错（throw-in），也已过可重试点
      let delivered = false;
      // 首字取时点（cr-1631 遥测）：本次尝试首个有效载荷片到达；0 = 尚未
      // 出首字。按尝试各自起算——失败尝试无首字，退避等待不计入
      let firstTokenAt = 0;
      const attemptStart = Date.now();
      try {
        for await (const chunk of instance.stream(providerInput)) {
          delivered = true;
          if (!firstTokenAt && carriesOutput(chunk)) {
            firstTokenAt = Date.now();
            this.recordTtft(provider, firstTokenAt - attemptStart, firstTokenAt);
          }
          yield chunk;
        }
        call.elapsedMs = elapsedAcc + (Date.now() - attemptStart);
        return;
      } catch (err) {
        // 可重试 = 网络层瞬时故障 ∪ 可重试 HTTP 状态（429 限流/5xx 服务端；
        // cr-98——AUTH/QUOTA/INVALID 重试无意义，直抛）。HTTP 侧等待尊重
        // 服务端 Retry-After 提示（缺省回落固定退避）。
        const retryable = isTransientNetworkError(err) || isRetryableLlmHttpError(err);
        if (delivered || attempt >= retries || !retryable) {
          this.recordError(provider, err);
          this.ctx.emit('llm/chat-error', input, err);
          throw err;
        }
        elapsedAcc += Date.now() - attemptStart; // 失败尝试的 API 耗时保留
        const wait = llmRetryWaitMs(err, backoffMs[Math.min(attempt, backoffMs.length - 1)]);
        this.ctx.logger.warn(
          '[llm] 瞬时网络错误（%C），%Cms 后重试 %C/%C',
          describeError(err),
          String(wait),
          String(attempt + 1),
          String(retries),
        );
        try {
          await abortableSleep(wait, input.signal);
        } catch (abortErr) {
          // 退避等待中被调用方中止：如实上报中止原因，不再重试
          this.ctx.emit('llm/chat-error', input, abortErr);
          throw abortErr;
        }
      }
    }
  }

  /** 健康态记录（最终失败时；LlmHttpError 分类，其余 UNKNOWN） */
  private recordError(provider: string, err: unknown): void {
    const kind = err instanceof LlmHttpError ? err.kind : 'UNKNOWN';
    this.lastErrors.set(provider, { kind, at: Date.now(), message: describeError(err).slice(0, 200) });
  }

  /** 首字样本入窗（dispatch 在首个有效载荷片到达时调用；超窗逐最旧） */
  private recordTtft(provider: string, ms: number, at: number): void {
    const w = this.ttft.get(provider) ?? { samples: [], at: 0 };
    w.samples.push(ms);
    if (w.samples.length > TTFT_WINDOW) w.samples.shift();
    w.at = at;
    this.ttft.set(provider, w);
  }

  /** 首字延迟快照（stats 透出：时间序留 lastMs，分位数走升序副本） */
  private ttftOf(name: string): LlmTtftStats | undefined {
    const w = this.ttft.get(name);
    if (w === undefined) return undefined;
    const sorted = [...w.samples].sort((a, b) => a - b);
    return {
      samples: sorted.length,
      lastMs: w.samples[w.samples.length - 1],
      p50Ms: percentileOf(sorted, 50),
      p95Ms: percentileOf(sorted, 95),
      at: w.at,
    };
  }

  private instance(name: string): LlmProvider {
    let instance = this.instances.get(name);
    if (!instance) {
      const entry = this.factories.get(name);
      if (!entry) throw new LlmError('NO_PROVIDER', `未注册的 llm provider "${name}"（${this.roster()}）`);
      instance = entry.factory(); // 懒实例化：首次调用才构造
      this.instances.set(name, instance);
    }
    return instance;
  }

  /** 结果元数据用的名义 provider（拦截器短路时无法确定实际执行方） */
  private nominalProvider(input: LlmChatInput): string {
    try {
      return this.resolveProvider(input);
    } catch {
      return '(intercepted)';
    }
  }

  private roster(): string {
    const list = this.providers()
      .map((p) => `${p}[${this.factories.get(p)?.meta.models?.join(', ') ?? ''}]`)
      .join(' · ');
    return list || '无已注册 provider';
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** LLM 纯路由服务（ac-llm 提供；provider 由各适配器薄行注册） */
    llm: LlmService;
  }
}
