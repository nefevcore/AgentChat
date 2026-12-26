// ============================================================
// ac-llm-pool —— 配置驱动的 LLM provider 连接注册行
//
// llm-provider-model-plan P2（种子机制已移除——用户裁决 2026-09-01：
// 连接池 = 唯一事实源）：
//   · 读 config.llmProviders（池 v2 = 连接定义）：条目名 = provider 名，
//     base_url 为连接必要条件（OpenAI 兼容端点）；defaultModel 为该连接
//     默认模型；models 为 /models 发现缓存（拉通才存在）；timeout_ms /
//     headers 为连接参数透传（D3：无进展超时 + 网关自定义头）；maxConcurrent
//     为连接并发额度（cr-2008：经注册 meta 交给 LlmService 排队限流——不进
//     provider 实例，变更走 replaceMeta 不重挂）；description 为运营者连接说明
//     （cr-2040：进注册 meta → list_models connections 透出；观测字段不重挂）。
//   · api_key 不进工厂——凭据注入（./credentials.ts，2026-09-05 自
//     ac-credentials 迁入：LLM 域感知凭据横切服务，方向修正）按
//     pool:<名> per-request 注入；无凭据即 401（未配置 = 不可用，如实呈现）。
//   · 未配置 = 不注册：模型下拉/警示判定只看连接池，无任何隐式兜底
//     （不再有"内置种子/环境变量开箱即用"语义）。
//   · 热更：订阅 config/changed → diff（内容签名）→ 撤/挂注册。撤注册
//     走 register 返回的 disposer（手动调用 + 行卸载自动执行，双调用
//     no-op——cordis fiber.effect 契约）；已实例化 provider 自动 close()。
//   · 无 base_url 条目（迁移前别名残留）跳过并 warn——迁移脚本
//     （scripts/migrate-llm-pool-v2.ts）负责收敛。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { extname } from 'node:path';
import * as fs from 'node:fs';
import { OpenAICompletions } from 'ac-openai-completions';
import { AnthropicCompletions } from 'ac-anthropic-completions';
import { GeminiCompletions } from 'ac-gemini-completions';
import { OllamaCompletions } from 'ac-ollama-completions';
import { registerCredentialsInjection } from './credentials.ts';
import { resolveSessionHeader, registerSessionAffinityInjection } from './session-affinity.ts';
import type { LlmProvider, LlmRegisterMeta as LlmRegisterMetaShape, LlmPoolEntry } from 'ac-llm'; // ctx.llm 服务类型 + PROTOCOLS 工厂/metaOf 形状 + 池条目形状（cr-319 池词汇归位；type-only）
import { normalizePoolModels } from 'ac-llm'; // models 宽容归一（desiredProviders 读侧；cr-319 归位 owning 包）
import { imageDimensionsOf } from 'ac-image-size'; // 位图头解析（cr-1468 尺寸守卫）
import type {} from 'ac-config'; // ctx.config 服务类型增强（type-only）

export const name = 'ac-llm-pool';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'llm-pool',
  label: 'LLM 连接池',
  description: '配置驱动 provider 注册行：读 config llmProviders 连接池（base_url + defaultModel + 模型发现缓存；连接池 = 唯一事实源）',
  automatic: true,
};
export const inject = ['llm', 'config'];

// 凭据注入（llm/before-chat → pool:<provider> apiKey；2026-09-05 自
// ac-credentials 迁入——纯函数与订阅装配详见 ./credentials.ts）
export { resolveSessionHeader, sessionHeaderValue } from './session-affinity.ts';

/**
 * 池条目 headers 宽容归一（读侧唯一解析点）：只收 string 值项——网关
 * 鉴权头是字符串语义，静默强转数字/对象易藏配置错误；全空按未配置
 * （undefined = 协议层零自定义头）。
 */
export function normalizePoolHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 期望注册集的单条 */
interface Desired {
  protocol: string;
  baseUrl: string;
  defaultModel: string | undefined;
  models: string[];
  /** 能力元数据（探测/手配的 vision + UI hidden + 手配容量 contextWindow）：签名与 stats 消费 */
  modelMeta: Record<string, { vision?: true; hidden?: true; contextWindow?: number }>;
  visionModels: string[];
  /** 无进展超时毫秒（正有限数才透传；缺省回落协议层 180s） */
  timeoutMs?: number;
  /** 连接并发额度（cr-2008：正整数才收；缺省 = 不限）——只进注册 meta，闸在 LlmService */
  maxConcurrent?: number;
  /** 运营者连接说明（cr-2040：非空串才收）——只进注册 meta，缺省回落机械描述 */
  description?: string;
  /** 接口格式（'responses' = Responses API 端点；缺省 chat/completions） */
  api: 'completions' | 'responses';
  /** 自定义请求头（string 值项过滤后透传；空对象按未配置） */
  headers?: Record<string, string>;
  /** 鉴权头名（cr-98）：undefined = Bearer；api-key = Azure 形态（透传 openai 协议库） */
  authHeader?: string;
  /** 会话亲和头名（resolveSessionHeader 解析产物；undefined = 不注入） */
  sessionHeader?: string;
}

/**
 * 协议工厂连接参数（cr-1909：视觉门控清单 + 媒体物化器随连接参数下发——
 * 协议库按自家能力消费；不消费的库忽略即纯文本路径，fail-closed）。
 */
export interface ProtocolConnectOptions {
  baseUrl?: string;
  defaultModel?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** 视觉门控有效清单（与 meta.visionModels 同一份 effectiveVision——visionOf 同源） */
  visionModels?: string[];
  /** workspace 媒体引用物化器（仅随视觉清单一并下发） */
  resolveMedia?: (ref: string, signal?: AbortSignal) => Promise<string | undefined>;
  /** 鉴权头形态（cr-1910）：anthropic 库消费——'authorization' = Bearer（Bearer-only 网关）；其余值归一为缺省 */
  authHeader?: 'x-api-key' | 'authorization';
}

/**
 * 协议注册表（llm-protocol-extensibility §2.2；cr-39 实施）：protocol →
 * { create(连接参数) → LlmProvider 结构化兼容实例 }。内置四协议；动态协议
 * 走动态插件行通道（provides.llmProviders），两机制不叠加。键集即协议值域
 * 单源（D5）——校验/下拉共用。清单发现不在此：宿主 web 面（ac-host-webui
 * face-ops）直构协议库 listModels 探测并回写 config 发现缓存（cr-1881 清退
 * 旧 web-api 时代的免注册探测位——cr-696 后全仓无调用方）。
 */
export const PROTOCOLS: Record<string, {
  label: string;
  create: (opts: ProtocolConnectOptions) => LlmProviderShape;
}> = {
  'openai-compat': {
    label: 'OpenAI 兼容（chat/completions）',
    create: (o) => new OpenAICompletions(o),
  },
  anthropic: {
    label: 'Anthropic（/v1/messages）',
    create: (o) => new AnthropicCompletions(o),
  },
  gemini: {
    label: 'Google Gemini（generateContent）',
    create: (o) => new GeminiCompletions(o),
  },
  ollama: {
    label: 'Ollama（/api/chat）',
    create: (o) => new OllamaCompletions(o),
  },
};

/** 协议工厂返回形状（ac-llm LlmProvider 契约的 type-only 别名） */
type LlmProviderShape = LlmProvider;

/** 期望注册集：有 base_url 的连接条目（其余跳过并上报） */
export function desiredProviders(
  pool: Record<string, unknown> | undefined,
  onSkipped?: (name: string, reason?: string) => void,
): Map<string, Desired> {
  const desired = new Map<string, Desired>();
  if (!pool || typeof pool !== 'object' || Array.isArray(pool)) return desired;
  for (const [name, raw] of Object.entries(pool)) {
    if (name.startsWith('$')) continue; // $ref/$comment 内部键
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as LlmPoolEntry;
    if (!entry.base_url) {
      // 连接必要条件缺失（旧别名残留）：跳过
      onSkipped?.(name);
      continue;
    }
    // 协议归一（缺省 openai-compat 零迁移；未知协议是硬错——D4，区别于
    // 残留跳过：跳过并带原因，boot 侧 fail-loud）
    const protocol: string = typeof entry.protocol === 'string' && entry.protocol ? entry.protocol : 'openai-compat';
    if (!Object.prototype.hasOwnProperty.call(PROTOCOLS, protocol)) {
      onSkipped?.(name, `未知协议 "${entry.protocol}"（可用：${Object.keys(PROTOCOLS).join(' / ')}）`);
      continue;
    }
    const modelEntries = normalizePoolModels(entry.models);
    const modelMeta: Record<string, { vision?: true; hidden?: true; contextWindow?: number }> = {};
    for (const e of modelEntries) {
      if (e.vision === true || e.hidden === true || e.contextWindow !== undefined) {
        modelMeta[e.model] = { ...(e.vision ? { vision: true } : {}), ...(e.hidden ? { hidden: true } : {}), ...(e.contextWindow !== undefined ? { contextWindow: e.contextWindow } : {}) };
      }
    }
    const timeoutRaw = entry.timeout_ms;
    const timeoutMs =
      typeof timeoutRaw === 'number' && Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : undefined;
    const capRaw = entry.maxConcurrent;
    const maxConcurrent = typeof capRaw === 'number' && Number.isInteger(capRaw) && capRaw > 0 ? capRaw : undefined;
    const descRaw = entry.description;
    const description = typeof descRaw === 'string' && descRaw.trim() ? descRaw.trim() : undefined;
    const headers = normalizePoolHeaders(entry.headers);
    const authHeader = typeof entry.authHeader === 'string' && entry.authHeader ? entry.authHeader : undefined;
    const sessionHeader = resolveSessionHeader(entry.base_url, entry.sessionHeader);
    desired.set(name, {
      protocol,
      ...(sessionHeader ? { sessionHeader } : {}),
      baseUrl: entry.base_url,
      defaultModel:
        typeof entry.defaultModel === 'string' && entry.defaultModel
          ? entry.defaultModel
          : typeof entry.model === 'string' && entry.model
            ? entry.model // 旧别名条目的 model 键容错
            : undefined,
      models: modelEntries.map((e) => e.model),
      modelMeta,
      visionModels: Array.isArray(entry.visionModels)
        ? entry.visionModels.filter((m) => typeof m === 'string' && m)
        : [],
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
      ...(description !== undefined ? { description } : {}),
      api: entry.api === 'responses' ? 'responses' : 'completions',
      ...(headers !== undefined ? { headers } : {}),
      ...(authHeader !== undefined ? { authHeader } : {}),
    });
  }
  return desired;
}

/** 全量签名（变更检测；models 序列化稳定性由发现端字典序保证）：意图字段
 *  同 intentSignatureOf，另含观测字段（modelMeta 的 hidden 位）与并发额度
 *  maxConcurrent（cr-2008）——它们变化时全量签名变、意图签名不变 → replaceMeta 原位生效 */
function signatureOf(d: Desired): string {
  return JSON.stringify([d.protocol, d.baseUrl, d.defaultModel ?? '', d.models, d.modelMeta, d.visionModels, d.timeoutMs ?? -1, d.headers ?? null, d.authHeader ?? null, d.api, d.sessionHeader ?? null, d.maxConcurrent ?? -1, d.description ?? null]);
}

/**
 * 意图签名（cr-99 观测/意图分离）：剔除不需要重挂的字段——modelMeta 的
 * hidden 位（前端下拉过滤，UI 呈现语义）、并发额度 maxConcurrent（cr-2008：
 * 闸参数不在 provider 实例上，调额度不该 close 在途流）与运营者说明 description
 * （cr-2040：纯展示文本，只进 meta）。hidden 切换是最高频的
 * 观测性回写，经 replaceMeta 原位更新即可。models 清单与 vision/手工位保留在
 * 意图签名：清单与门控（visionModels 并集在实例上）变化必须重挂才生效——
 * 宁可多挂，不可门控过期（探测刷新语义不回退）。
 */
function intentSignatureOf(d: Desired): string {
  const meta: Record<string, { vision?: true }> = {};
  for (const [model, m] of Object.entries(d.modelMeta)) {
    // hidden 位剔除（纯 UI 呈现语义——replaceMeta 通道）；vision 位保留（门控）
    if (m.vision === true) meta[model] = { vision: true };
  }
  const { maxConcurrent: _cap, description: _desc, ...rest } = d;
  return JSON.stringify({ ...rest, modelMeta: meta });
}

/**
 * 媒体 MIME 猜测（按扩展名；ac-workspace CONTENT_TYPES 的图片 + GLM
 * file 块支持文档子集同口径——本地小表防跨行 import 实现面的反模式）。
 * 图片 → image_url 块；文档（pdf/txt/...）→ file 块 file_data。
 */
const MEDIA_MIME: Partial<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.jsonl': 'application/jsonl',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** 物化缓存条目上限（LRU：命中即续期，超限逐最旧；data URL 常驻内存） */
const MEDIA_CACHE_MAX_ENTRIES = 24;

/**
 * 图片物化像素上限（cr-1468）：宽/高各 ≤8192px——DeepSeek/GLM 视觉面硬限，
 * 超限即 400「The image is too large to process」且失败消息已落账本 → 每
 * 轮回放都带毒图，会话被毒化。超限图拒物化（warn + 降级文本占位，模型
 * 收到可读说明而非整轮请求炸 400）。非图片（pdf/文档）不适用；头解析
 * 失败（截断/损坏）不在阈值内——走既有降级，不新增失败面。
 */
const MAX_IMAGE_DIMENSION_PX = 8192;

/** 只读文件头部（≤limit 字节）：头解析判尺寸不解码像素，不必全读大图 */
async function readFileHead(file: string, limit: number): Promise<Buffer> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(limit);
    const { bytesRead } = await fh.read(buf, 0, limit, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * 媒体引用物化器（多模态一期 + M4 LRU 缓存）：workspace 相对路径 →
 * data: base64 URL。文件读取走 workspace 服务方法（resolveFile，
 * owning 域，无越权读）；服务缺席/文件缺失/读取失败/扩展名不在
 * MIME 表/图片超像素硬限（cr-1468）→ undefined（适配层降级文本占
 * 位）。http(s) 引用不经此（适配层直传）。
 * 缓存键 = ref；新鲜度 = stat(mtimeMs+size)——文件被覆写即失效重物化，
 * 同图跨轮回放命中缓存免重复读盘+编码。每条连接一个 resolver 实例
 * （工厂闭包），缓存随 provider 实例生命周期（注销 close 即回收）。
 */
function workspaceMediaResolver(ctx: Context): (ref: string) => Promise<string | undefined> {
  const cache = new Map<string, { mtimeMs: number; size: number; url: string }>();
  /** 能力缺口告警只报一次（本 resolver = 一条连接，实例级去重） */
  let capabilityWarned = false;
  /** 超尺寸告警只报一次（cr-1468；同款实例级去重） */
  let oversizeWarned = false;
  /** 引用失效告警只报一次（cr-1470：失效附件每轮回放静默降级——留线索） */
  let missingWarned = false;
  return async (ref: string) => {
    const ws = ctx.get('workspace', false) as
      | { resolveFile?(relPath: string): string }
      | undefined;
    if (typeof ws?.resolveFile !== 'function') {
      // cr-1280：此前恒静默 undefined——「服务缺方法」与「文件不可物化」同形，
      // 图片全域降级成 `[图片无法加载: …]` 却无任何日志线索（cr-1279 的
      // 三处静默断点之一即此）。能力缺口是装配缺陷（非数据问题），报一次即可；
      // 逐 ref 报会刷屏（每条带图消息都命中）。
      if (!capabilityWarned) {
        capabilityWarned = true;
        ctx.logger.warn(
          '[llm-pool] ctx.workspace 缺 resolveFile——workspace 媒体引用一律不可物化（图片降级为文本占位）；壳侧加载面需补该读面（cr-1279）',
        );
      }
      return undefined;
    }
    let file: string;
    let stat: { mtimeMs: number; size: number };
    try {
      file = ws.resolveFile(ref);
      stat = fs.statSync(file);
    } catch {
      // cr-1470：失效引用（文件删除/越界——入站图 24h 保留期即常态源）
      // 每轮回放都走到这里，静默无痕。降级占位已是正确容错，但补一条
      // 去重 warn 让「会话为何看不到图」可诊断。
      if (!missingWarned) {
        missingWarned = true;
        ctx.logger.warn(
          '[llm-pool] 媒体引用不可物化（%C）——附件将降级为不可用占位（失效引用每轮回放同款降级；入站图保留期 24h）',
          ref,
        );
      }
      return undefined;
    }
    const mime = MEDIA_MIME[extname(file).toLowerCase()];
    if (mime === undefined) return undefined; // 不在 MIME 表不物化（fail-closed）
    const hit = cache.get(ref);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      cache.delete(ref);
      cache.set(ref, hit); // LRU 续期
      return hit.url;
    }
    // cr-1468 尺寸守卫：超限图拒物化（warn 一次 + 降级文本占位——模型
    // 收到可读说明而非整轮 400）。已落账本的毒图同路径救治：回放每轮
    // 都经此，拒物化后会话即可继续。只读头 ≤64KB 判尺寸，超限连全读都
    // 省掉（大图几十 MB，白读不划算）。
    if (mime.startsWith('image/')) {
      let head: Buffer | undefined;
      try {
        head = await readFileHead(file, 64 * 1024);
      } catch {
        return undefined; // 读头失败（中途删除/权限）——与全读失败同款降级
      }
      const dims = imageDimensionsOf(head);
      if (dims !== undefined && Math.max(dims.width, dims.height) > MAX_IMAGE_DIMENSION_PX) {
        if (!oversizeWarned) {
          oversizeWarned = true;
          ctx.logger.warn(
            '[llm-pool] 图片超 8192px 拒物化（%C × %C，ref %C）——provider 视觉面硬限，物化即 400 毒会话；降级文本占位',
            dims.width, dims.height, ref,
          );
        }
        return undefined;
      }
    }
    try {
      const data = await fs.promises.readFile(file);
      const url = `data:${mime};base64,${data.toString('base64')}`;
      cache.set(ref, { mtimeMs: stat.mtimeMs, size: stat.size, url });
      if (cache.size > MEDIA_CACHE_MAX_ENTRIES) {
        cache.delete(cache.keys().next().value as string); // 逐最旧（插入序首位）
      }
      return url;
    } catch {
      return undefined;
    }
  };
}

export function apply(ctx: Context) {
  const llm = ctx.llm;
  const disposers = new Map<string, () => unknown>();
  const signatures = new Map<string, string>();
  /** 全量签名（含观测字段）——意图不变时检测观测变化的对照（cr-99） */
  const observed = new Map<string, string>();

  // 凭据注入（llm/before-chat → pool:<provider> apiKey）：随本行生命周期
  // 订阅/回收；credentials 行未装载 = 不注入（可选能力）
  registerCredentialsInjection(ctx);

  // 会话亲和头注入（llm/before-chat → preset 网关按会话派生稳定头）：
  // headerOf 查当前期望集（sync 维护 name → sessionHeader，热更跟随）
  const sessionHeaders = new Map<string, string>();
  registerSessionAffinityInjection(ctx, (provider) => sessionHeaders.get(provider));

  /**
   * 注册元数据构建（registerOne 与 replaceMeta 共用；cr-99）：视觉门控
   * 并集在此算——探测标志刷新经 replaceMeta 即时更新 visionOf 查询面。
   */
  const metaOf = (d: Desired): LlmRegisterMetaShape => {
    const effectiveVision = [...d.visionModels, ...Object.entries(d.modelMeta).filter(([, m]) => m.vision).map(([model]) => model)];
    return {
      models: d.models,
      baseUrl: d.baseUrl,
      // 运营者说明优先（cr-2040）；未写回落机械描述（协议 + 地址即来源）
      description: d.description ?? `${PROTOCOLS[d.protocol].label}连接 ${d.baseUrl}`,
      protocol: d.protocol,
      ...(Object.keys(d.modelMeta).length > 0 ? { modelMeta: d.modelMeta } : {}),
      ...(effectiveVision.length > 0 ? { visionModels: effectiveVision } : {}),
      ...(d.maxConcurrent !== undefined ? { maxConcurrent: d.maxConcurrent } : {}),
    };
  };

  const registerOne = (name: string, d: Desired): (() => unknown) => {
    // 视觉门控统一：显式 visionModels（前缀/通配）∪ 探测标志的
    // models[].vision ——适配层零改动，两来源同一语义（metaOf 同款并集，
    // 工厂实例的 visionModels 用同一来源构造）
    const effectiveVision = [...d.visionModels, ...Object.entries(d.modelMeta).filter(([, m]) => m.vision).map(([model]) => model)];
    const protocolDef = PROTOCOLS[d.protocol];
    const disposer = llm.register(
      name,
      () => {
        if (d.protocol === 'openai-compat') {
          return new OpenAICompletions({
            baseUrl: d.baseUrl,
            defaultModel: d.defaultModel,
            // D3 连接参数透传：无进展超时 + 自定义网关头（缺省回落协议层默认）
            ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}),
            ...(d.headers !== undefined ? { headers: d.headers } : {}),
            ...(d.authHeader !== undefined ? { authHeader: d.authHeader } : {}),
            // D4 接口格式：'responses' = POST /responses（请求体/事件流在
            // 协议库内转换，域契约不变）
            api: d.api,
            ...(effectiveVision.length > 0 ? { visionModels: effectiveVision } : {}),
            // 媒体引用物化：workspace 相对路径（files/... 前缀）→ data: base64
            // URL。workspace 为可选能力（行未装 = 附件降级文本占位，不炸请求）；
            // 调用时经 ctx.get 解析（root-traced，M12 铁律 2）。
            ...(effectiveVision.length > 0 ? { resolveMedia: workspaceMediaResolver(ctx) } : {}),
            // 凭据不进工厂：ac-credentials 按 pool:<名> per-request 注入
          });
        }
        // 其余协议：连接参数同款透传；视觉门控清单 + 媒体物化器随连接参数
        // 下发（cr-1909）——anthropic 库消费（原生 image / document 块）；
        // gemini / ollama 库尚未消费：忽略即纯文本路径，附件走 [附件] 文本
        // 占位，fail-closed。清单与 openai 分支 / metaOf 同一份 effectiveVision。
        return protocolDef.create({
          baseUrl: d.baseUrl,
          defaultModel: d.defaultModel,
          ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}),
          ...(d.headers !== undefined ? { headers: d.headers } : {}),
          ...(d.authHeader === 'authorization' ? { authHeader: d.authHeader } : {}),
          ...(effectiveVision.length > 0 ? { visionModels: effectiveVision, resolveMedia: workspaceMediaResolver(ctx) } : {}),
        });

      },
      metaOf(d),
    );
    return () => void disposer();
  };

  /** 期望集 → 撤/挂 diff。boot 期（首sync）重名 fail-loud；热更期容错续命。 */
  const sync = (boot: boolean): void => {
    const unknownProtocols: string[] = [];
    const desired = desiredProviders(
      ctx.config.get<Record<string, unknown>>('llmProviders'),
      (name, reason) => {
        if (reason !== undefined) {
          // 未知协议（D4 硬错）：boot 期 fail-loud（throw 由下方挂载分支
          // 的同一 try 前置完成——此处先记录，sync 收尾统一抛）；热更跳过续命
          unknownProtocols.push(`${name}: ${reason}`);
          return;
        }
        ctx.logger.warn(
          '[llm-pool] 池条目 "%C" 缺 base_url（连接必要条件；旧别名残留？）——未注册；请运行迁移脚本 scripts/migrate-llm-pool-v2.ts',
          name,
        );
      },
    );
    if (boot && unknownProtocols.length > 0) {
      throw new Error(`[llm-pool] 协议配置错误（fail-loud，D4）：${unknownProtocols.join('；')}`);
    }
    for (const line of unknownProtocols) {
      ctx.logger.error('[llm-pool] %C——未注册（热更跳过）', line);
    }
    // 撤：消失或意图变更（观测变更走 replaceMeta 不进此段）。signatures 存
    // 意图签名（intentSignatureOf）——发现缓存刷新/探测标志更新不再触发
    // 撤挂，在途流不因观测性回写被 close 中止（cr-99 观测/意图分离）。
    for (const [name, sig] of signatures) {
      const next = desired.get(name);
      if (next && intentSignatureOf(next) === sig) {
        // 意图不变：观测字段（models/modelMeta）变化 → 原位 replaceMeta
        if (signatureOf(next) !== observed.get(name)) {
          try {
            llm.replaceMeta(name, metaOf(next));
            observed.set(name, signatureOf(next));
          } catch (metaErr) {
            ctx.logger.error('[llm-pool] 更新 provider "%C" 元数据失败: %C', name, metaErr instanceof Error ? metaErr.message : String(metaErr));
          }
        }
        continue;
      }
      disposers.get(name)?.();
      disposers.delete(name);
      signatures.delete(name);
      observed.delete(name);
      sessionHeaders.delete(name);
    }
    // 挂：新增或重挂
    for (const [name, d] of desired) {
      if (signatures.has(name)) continue;
      try {
        disposers.set(name, registerOne(name, d));
        signatures.set(name, intentSignatureOf(d));
        observed.set(name, signatureOf(d));
        if (d.sessionHeader) sessionHeaders.set(name, d.sessionHeader);
      } catch (err) {
        if (boot) throw err; // boot 期 fail-loud（fiber FAILED 可诊断）
        ctx.logger.error(
          '[llm-pool] 注册 provider "%C" 失败（跳过）: %C',
          name,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  };

  sync(true);
  // 热更：池配置变更 → diff 重挂（models 发现缓存回写 / 用户编辑连接）
  ctx.on('config/changed', () => sync(false), { description: '池配置热更：diff 重挂 provider 注册' });
}
