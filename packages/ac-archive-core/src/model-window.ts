// ============================================================
// model-window.ts —— 模型上下文窗口（归档预算的物理上限面，cr-1876 2026-12-19）
//
// 归档预算 maxContextTokens 此前是归档侧的单方声明（行缺省 100 万），与模型
// 真实上下文窗口之间没有对齐机制：手配的 contextWindow 元数据只进前端徽章
// 不进预算、400 超限事实不回写预算——模型窗口 < 配置值时，三个触发器
//（token 阈值 / 账本字节 / 硬上限）的折算基准全部高于物理上限，永不命中
//（自定义内网模型 ~200K：活跃 token 远低于阈值即 400，压缩归档从未触发，
// 2026-10-08 用户反馈）。
//
// 本模块 = 窗口的来源与合成（纯库，零 cordis / fs 依赖——文件读写由消费方做）：
//   · poolModelWindow      —— 连接池手配：config.llmProviders.<连接>.models[].contextWindow
//   · contextOverflowOf    —— 400 超限识别 + 报错文案解析（多家网关在报错里带
//                             「maximum context length is N tokens」——标准 API 无
//                             上下文窗口查询口，被动探测 = 把这次 400 当探测结果）
//   · learnedModelWindow   —— 自学习记录（agents/<id>/archive-model-windows.json，
//                             壳侧写、宿主仪表读）：window = 解析出的精确窗口；
//                             below = 解析不到数值时的上界（本次活跃估算）
//   · effectiveModelWindow —— 合成：min(手配, 学习)；皆无 → 假定 256K；模型不可辨
//                             （调用方无模型知识，如单测最小壳）→ undefined = 不钳
// resolveArchiveBudgets(..., modelWindow) 以 min 钳最终上限——会话级 / 机制桶 /
// Agent / 全局各层语义不变，只是不能越过物理窗口（配置压不过物理事实）。
// ============================================================

/** 模型窗口未知时的假定值（2026-10-08 承诺：探测失败默认 256K——宁早归档不 400） */
export const ASSUMED_MODEL_WINDOW_TOKENS = 256_000;

/** 学习记录文件名（住 agents/<id>/——本壳域内写，D4；宿主仪表只读同文件） */
export const MODEL_WINDOWS_FILE = 'archive-model-windows.json';

/** 模型引用（run 生效模型：provider 可缺席——裸模型名由路由面按名路由） */
export interface ModelRef { provider?: string; model: string }

/** 学习条目：window / below 至少一项在场；at = 最近学习时刻；sample = 报错原文头（诊断面） */
export interface LearnedWindow { window?: number; below?: number; at: number; sample?: string }

/** 学习记录文件形状（v = 格式版本，不符即整表视同缺席） */
export interface LearnedWindowsFile { v: number; models: Record<string, LearnedWindow> }

const LEARNED_FILE_VERSION = 1;

/** 400 超限事实（contextOverflowOf 产物）：window = 解析出的窗口；requested = 报错里的请求 token 数 */
export interface ContextOverflow { window?: number; requested?: number }

/**
 * 超限文案特征（逐家网关实测形态；大小写不敏感）。命中任一即视为上下文超限——
 * 宁可多识别（代价 = 一次不必要的归档）不可漏识别（代价 = 永久 400 循环）。
 * 媒体 400（「image is too large」）/ max_tokens 改名指误 / 限流文案不在表内。
 */
const OVERFLOW_PATTERNS: ReadonlyArray<RegExp> = [
  /context[_ ]length/i,                                      // OpenAI context_length_exceeded / DeepSeek / vLLM / Ollama
  /context window/i,                                         // 「exceeds the model's context window」
  /prompt is too long/i,                                     // Anthropic / Moonshot
  /too many tokens/i,                                        // Mistral / Azure
  /input length exceeds/i,                                   // Ollama
  /exceeds? the maximum (?:number of )?tokens/i,             // Gemini
  /input token count/i,                                      // Gemini（input token count exceeds …）
  /prompt tokens have exceeded/i,                            // GLM 1214
  /requested \d[\d,_]* tokens/i,                             // OpenAI / DeepSeek「you requested N tokens」
  /longer than the maximum (?:prompt )?length/i,             // vLLM
  /reduce (?:the number of )?(?:your )?(?:prompt|input)/i,   // OpenAI「Please reduce your prompt or output tokens」
  /上下文长度|输入长度超限|输入内容超长|输入过长|token\s*(?:数)?超/i, // 中文网关（GLM / ERNIE / Qwen）
];

/** 窗口数值解析（按特异性排序，首个命中即止） */
const WINDOW_PATTERNS: ReadonlyArray<RegExp> = [
  /maximum context length is\s*([\d,_]+)/i,                              // OpenAI / DeepSeek / vLLM
  /context length is\s*([\d,_]+)/i,
  /tokens?\s*>\s*([\d,_]+)\s*maximum/i,                                   // Anthropic「213456 tokens > 200000 maximum」
  /exceeds? the maximum number of tokens allowed\s*\(([\d,_]+)\)/i,       // Gemini
  /exceeded the maximum limit\s*([\d,_]+)/i,                              // GLM
  /maximum[^\d]{0,30}([\d][\d,_]{2,})/i,                                  // 泛化（≥3 位，避开状态码 / 步数）
];

/** 请求 token 数（OpenAI / DeepSeek「you requested N tokens」）——窗口上界的另一来源 */
const REQUESTED_PATTERN = /requested\s*([\d,_]+)\s*tokens/i;

/** 数值清洗：千分位 / 下划线分隔；非有限 / 过小（<1000，状态码量级）/ 过大（>10 亿）= 无效 */
function numberOf(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw.replace(/[_ ,]/g, ''));
  return Number.isInteger(n) && n >= 1000 && n <= 1_000_000_000 ? n : undefined;
}

/**
 * run 收束错误文本 → 超限事实；非超限文案 = null。消费面：archive 行在收束点对
 * error 收束的 run 识别（学习 + 触发事实），400 处零改动——归档行自行读账本。
 */
export function contextOverflowOf(errorMessage: string | undefined | null): ContextOverflow | null {
  if (typeof errorMessage !== 'string' || errorMessage === '') return null;
  if (!OVERFLOW_PATTERNS.some((re) => re.test(errorMessage))) return null;
  const out: ContextOverflow = {};
  for (const re of WINDOW_PATTERNS) {
    const m = re.exec(errorMessage);
    const n = numberOf(m?.[1]);
    if (n !== undefined) { out.window = n; break; }
  }
  const requested = numberOf(REQUESTED_PATTERN.exec(errorMessage)?.[1]);
  if (requested !== undefined) out.requested = requested;
  return out;
}

/** 学习记录文件解析（缺席 / 损坏 / 版本不符 = 空表） */
export function parseLearnedWindows(raw: unknown): Record<string, LearnedWindow> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const file = raw as { v?: unknown; models?: unknown };
  if (file.v !== LEARNED_FILE_VERSION || file.models === null || typeof file.models !== 'object' || Array.isArray(file.models)) return {};
  return file.models as Record<string, LearnedWindow>;
}

/** 学习记录文件序列化形状 */
export function learnedWindowsFile(models: Record<string, LearnedWindow>): LearnedWindowsFile {
  return { v: LEARNED_FILE_VERSION, models };
}

/** 学习条目键：provider 在场 = '<provider>/<model>'，缺席 = 裸模型名 */
export function learnedKeyOf(ref: ModelRef): string {
  return (ref.provider !== undefined && ref.provider !== '' ? ref.provider + '/' : '') + ref.model;
}

/** 学习条目的生效窗口：精确窗口与上界同在取 min（上界来自估算、可能低于精确值——保守向） */
function windowValueOf(entry: LearnedWindow | undefined): number | undefined {
  const vals = [entry?.window, entry?.below].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  return vals.length > 0 ? Math.min(...vals) : undefined;
}

/**
 * 学习窗口查询：按模型名归并——精确键、裸模型名键、任意 '<provider>/<model>' 后缀键
 * 全部命中（同一模型可能带 / 不带 provider、跨 provider 名被解析——学习时与查询时的
 * provider 可辨性不同）；多条取 min（保守向：误归并只会更早归档）。
 */
export function learnedModelWindow(learned: Record<string, LearnedWindow> | undefined, ref: ModelRef): number | undefined {
  if (!learned || ref.model === '') return undefined;
  const suffix = '/' + ref.model;
  let best: number | undefined;
  for (const [key, entry] of Object.entries(learned)) {
    if (key !== learnedKeyOf(ref) && key !== ref.model && !key.endsWith(suffix)) continue;
    const v = windowValueOf(entry);
    if (v !== undefined && (best === undefined || v < best)) best = v;
  }
  return best;
}

/**
 * 学习合并（同一模型多次 400）：新精确窗口覆盖旧值并作废旧上界（精确事实取代估算
 * 推断）；新上界取 min（窗口只会被证伪得更小，不会变大）。
 */
export function mergeLearnedWindow(prev: LearnedWindow | undefined, next: LearnedWindow): LearnedWindow {
  const window = next.window ?? prev?.window;
  const belows = [prev?.below, next.below].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const below = next.window !== undefined ? undefined : (belows.length > 0 ? Math.min(...belows) : undefined);
  const sample = next.sample ?? prev?.sample;
  return {
    ...(window !== undefined ? { window } : {}),
    ...(below !== undefined ? { below } : {}),
    at: next.at,
    ...(sample !== undefined ? { sample } : {}),
  };
}

/**
 * 连接池手配窗口（config.llmProviders 原值直读——本库零 cordis 依赖，不经 ac-llm
 * normalizePoolModels；只取本面两字段，宽容规则同款：model 非空串、contextWindow
 * 正整数）。provider 在场只看该连接；缺席扫全部连接（模型名归路由面按名解析）。
 * 多条命中取 min。
 */
export function poolModelWindow(pool: Record<string, unknown> | undefined, ref: ModelRef): number | undefined {
  if (!pool || typeof pool !== 'object' || ref.model === '') return undefined;
  let best: number | undefined;
  for (const [name, raw] of Object.entries(pool)) {
    if (name.startsWith('$') || raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (ref.provider !== undefined && ref.provider !== '' && name !== ref.provider) continue;
    const models = (raw as { models?: unknown }).models;
    if (!Array.isArray(models)) continue;
    for (const m of models) {
      if (m === null || typeof m !== 'object' || Array.isArray(m)) continue;
      const e = m as { model?: unknown; contextWindow?: unknown };
      if (e.model !== ref.model) continue;
      if (typeof e.contextWindow === 'number' && Number.isInteger(e.contextWindow) && e.contextWindow > 0) {
        best = best === undefined ? e.contextWindow : Math.min(best, e.contextWindow);
      }
    }
  }
  return best;
}

/**
 * 生效模型窗口（resolveArchiveBudgets 的 modelWindow 入参）：
 *   min(手配, 学习) > 假定 256K；模型不可辨（ref 缺席 / 无模型名）= undefined（不钳）。
 * 手配与学习同在取 min：手配可能是网关侧的刻意收紧（模型支持 200K、网关限 128K），
 * 学习可能是手配写错的事实纠正（手配 1M、真实 200K）——两个方向都只有 min 安全。
 */
export function effectiveModelWindow(
  ref: ModelRef | undefined,
  pool: Record<string, unknown> | undefined,
  learned: Record<string, LearnedWindow> | undefined,
): number | undefined {
  if (ref === undefined || ref.model === '') return undefined;
  const vals = [poolModelWindow(pool, ref), learnedModelWindow(learned, ref)]
    .filter((v): v is number => v !== undefined);
  return vals.length > 0 ? Math.min(...vals) : ASSUMED_MODEL_WINDOW_TOKENS;
}