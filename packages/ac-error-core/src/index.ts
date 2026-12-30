// ============================================================
// ac-error-core/src/index.ts —— 错误描述纯库（零 cordis 依赖）
//
// Node 全局 fetch（undici）失败时抛出的 TypeError message 只有 "fetch failed"——
// 真实原因（ECONNRESET/ETIMEDOUT/DNS/TLS…）在 err.cause 链上；只取 err.message
// 的错误记录全部退化为裸 "fetch failed"，无法诊断。导出：
//   · describeError           展开 cause 链为单行诊断文本
//                            （"fetch failed ← ECONNRESET: …"）
//   · isTransientNetworkError 网络层瞬时故障判定（可安全重试的
//                            建连/握手/DNS 抖动；中止不是故障）
//   · classifyLlmErrorText   错误文案 → HTTP 分类（只剩 message 的消费方：
//                            ac-alerts 告警源按 run/settled 投影行文案分类）
//   · transientNetworkCodeOfText 错误文案 → 网络层瞬时故障码（同瞬时词表单源；
//                            ac-alerts 取错误签名 / 判上游瞬时）
//
// 消费方：ac-llm（瞬时错误重试判定 + HTTP 分类重试、重试日志）、
// ac-agent-loop（run 收束错误描述）、ac-mcp-core（连接失败诊断）、
// 四协议库（openai/anthropic/gemini/ollama-completions：
// LlmHttpError/parseRetryAfter 抛结构化 HTTP 错误）。
// ============================================================

/**
 * 展开 err.cause 链为单行诊断文本（节点以 " ← " 连接）。
 * Node fetch 失败时真实原因在 cause；深度上限 3（防环/超长链），
 * 同文本去重，code 拼接为 `${code}: ${message}`。
 * 非 Error 输入不炸（String 兜底）。
 */
export function describeError(err: unknown): string {
  const e = err as { message?: string; cause?: unknown } | null;
  const parts: string[] = [e?.message ?? String(err)];
  // 空产出语义化：无参 reject / 上游丢 reason 的输入，err=undefined 时
  // e?.message 为 undefined、String(err) 产出裸 'undefined' 字面量（非空串）；
  // 空 message 的 Error 产出空串。两者直落 error 收束链会产出裸 undefined 文本
  //（前端红条「生成失败：undefined」）。空串与裸 undefined/null 字面量都换可读占位。
  if (parts[0] === 'undefined' || parts[0] === 'null' || String(parts[0]).trim() === '') parts[0] = '（未知错误——异常无文本）';
  let cause = e?.cause;
  let depth = 0;
  while (cause && depth < 3) {
    const c = cause as { code?: string; message?: string };
    const text = c.code ? `${c.code}: ${c.message ?? ''}` : (c.message ?? String(cause));
    if (text && !parts.includes(text)) parts.push(text);
    cause = (cause as { cause?: unknown }).cause;
    depth += 1;
  }
  return parts.filter(Boolean).join(' ← ').replace(/\s+$/, '');
}

/**
 * 网络层瞬时故障 code 清单：socket 断连/拒绝/超时 + DNS + undici
 * 内部码（UND_ERR_SOCKET/UND_ERR_CONNECT_TIMEOUT）。宁缺毋滥——
 * 语义不明的不进清单（不重试只是慢一点，误重试会放大故障）。
 */
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * 判定错误是否网络层瞬时故障（可安全重试的建连/握手/DNS 抖动）：
 *   · cause 链任一节点是中止（AbortError——调用方主动取消或超时
 *     中止经 abort 透传）→ false：中止不是故障，重试违背调用方意图；
 *   · 链上任一节点 message 为 "fetch failed"（undici 网络层失败的
 *     统一外壳，真实原因在 cause）或 code 命中瞬时清单 → true；
 *   · HTTP 状态错误（如 "LLM HTTP 429: …"）/业务错误 → false。
 * 深度上限 5（cause 环/超长链防御）。
 */
export function isTransientNetworkError(err: unknown): boolean {
  let node: unknown = err;
  let depth = 0;
  let transient = false;
  while (node != null && depth < 5) {
    const e = node as { name?: unknown; message?: unknown; code?: unknown };
    if (e.name === 'AbortError') return false;
    if (e.message === 'fetch failed') transient = true;
    if (typeof e.code === 'string' && TRANSIENT_NETWORK_CODES.has(e.code)) transient = true;
    node = (node as { cause?: unknown }).cause;
    depth += 1;
  }
  return transient;
}

/**
 * 错误文案 → 网络层瞬时故障码（单源：与 isTransientNetworkError 同一份
 * TRANSIENT_NETWORK_CODES 词表；ac-alerts 按 run/settled 投影行文案取错误签名用）。
 *   · 文案里的独立 token 命中瞬时码清单 → 返回该 token（如 ETIMEDOUT / ECONNRESET /
 *     UND_ERR_CONNECT_TIMEOUT）；
 *   · `[net-monitor]` 文案 → NET_OFFLINE（无网络连接）/ DNS（域名无法解析）；
 *   · 裸 `fetch failed`（无码）→ FETCH_FAILED；
 *   · 其余 → undefined。
 */
export function transientNetworkCodeOfText(message: string): string | undefined {
  const tokens = message.match(/[A-Z][A-Z0-9_]{2,}/g) ?? [];
  for (const t of tokens) {
    if (TRANSIENT_NETWORK_CODES.has(t)) return t;
  }
  if (/\[net-monitor\]/.test(message)) {
    if (/无网络连接/.test(message)) return 'NET_OFFLINE';
    if (/域名无法解析/.test(message)) return 'DNS';
  }
  if (/fetch failed/i.test(message)) return 'FETCH_FAILED';
  return undefined;
}

// ============================================================
// LLM HTTP 错误分类（对齐 pi-ai classifyPiAiError 语义）
// ============================================================

/** LLM HTTP 错误的机器可读分类 */
export type LlmHttpErrorKind =
  | 'AUTH'          // 401/403：凭据失效或无权
  | 'QUOTA'         // 配额耗尽（余额/订阅限额；含 429 形态的「使用上限」）
  | 'RATE_LIMIT'    // 429：限流（可重试，尊重 Retry-After；每分钟配额文案也归此）
  | 'INVALID'       // 400/404/413：请求或配置错误（重试无意义）
  | 'SERVER';       // 5xx：服务端故障（可重试）

/**
 * LLM HTTP 错误（结构化；协议库抛出、ac-llm dispatch 消费）：
 * 携带状态码 + 机器可读分类 + 服务端 Retry-After 毫秒（如有）。
 * 显式字段赋值（Node strip-only 加载器不支持参数属性）。
 */
export class LlmHttpError extends Error {
  readonly status: number;
  readonly kind: LlmHttpErrorKind;
  /** 服务端 Retry-After（毫秒；解析失败/未提供 = undefined） */
  readonly retryAfterMs: number | undefined;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
    this.kind = classifyLlmHttpStatus(status, message);
    this.retryAfterMs = retryAfterMs;
  }
}

/** 配额耗尽文案（任意状态码的兜底判据：余额 / 欠费 / 配额 / 使用上限——部分网关把余额类错误走 400 文案） */
const QUOTA_TEXT = /quota|insufficient[_ ]balance|余额不足|arrears|使用上限/i;

/**
 * 429 形态只认「耗尽」强信号：zai 1310「已达到每周/每月使用上限」、OpenAI insufficient_quota「exceeded your current quota」、
 * 余额 / 欠费类——到重置 / 充值前重试无益，判 QUOTA（不重试、告警归额度类）。裸 quota 不算：Gemini 每分钟配额的 429 文案也写
 * "Quota exceeded for metric … per minute"，那是限流不是耗尽，仍走 RATE_LIMIT（可重试）。
 */
const QUOTA_EXHAUSTED_TEXT = /exceeded your current quota|insufficient_quota|使用上限|insufficient[_ ]balance|余额不足|arrears|credit balance/i;

/** 状态码 + 文案 → 机器可读分类（文案兜底：部分网关 429 也走 400 文案） */
function classifyLlmHttpStatus(status: number, message: string): LlmHttpErrorKind {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 429) return QUOTA_EXHAUSTED_TEXT.test(message) ? 'QUOTA' : 'RATE_LIMIT';
  if (status === 402 || QUOTA_TEXT.test(message)) return 'QUOTA';
  if (status === 408) return 'SERVER';
  if (status >= 500) return 'SERVER';
  return 'INVALID'; // 400/404/413/422…
}

/** 文案分类词：LlmHttpErrorKind ∪ UNKNOWN（非 HTTP 文案且无余额类关键词） */
export type LlmErrorTextKind = LlmHttpErrorKind | 'UNKNOWN';

const LLM_HTTP_TEXT = /^LLM HTTP (\d{3}):/;

/**
 * 错误文案 → 机器可读分类：结构化 LlmHttpError 过旁带帧 / run-end 行后
 * 只剩 message（encodeFrame 裸 JSON.stringify 丢 Error 字段），消费方按文案分类时
 * 走这里——解析协议库统一前缀「LLM HTTP <status>:」后复用 classifyLlmHttpStatus
 * （含余额类文案兜底），不写第二份分类正则。无前缀但含余额类文案 = QUOTA；其余 UNKNOWN。
 */
export function classifyLlmErrorText(message: string): LlmErrorTextKind {
  const m = LLM_HTTP_TEXT.exec(message.trim());
  if (m !== null) return classifyLlmHttpStatus(Number(m[1]), message);
  return QUOTA_TEXT.test(message) ? 'QUOTA' : 'UNKNOWN';
}

/**
 * Retry-After 头解析（秒数或 HTTP 日期；上限 5 分钟防服务端滥用）。
 * 解析失败 = undefined（调用方回落固定退避）。
 */
export function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, 300_000);
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) return Math.min(Math.max(0, asDate - Date.now()), 300_000);
  return undefined;
}

/**
 * 判定 LLM HTTP 错误是否值得首块前重试（RATE_LIMIT/SERVER；QUOTA/AUTH/INVALID 不重试）。
 * 与 isTransientNetworkError 并集使用（网络层瞬时故障或可重试 HTTP 状态）。
 */
export function isRetryableLlmHttpError(err: unknown): boolean {
  return err instanceof LlmHttpError && (err.kind === 'RATE_LIMIT' || err.kind === 'SERVER');
}

/** 重试等待毫秒（服务端提示优先，回落固定退避） */
export function llmRetryWaitMs(err: unknown, fallbackMs: number): number {
  return (err instanceof LlmHttpError && err.retryAfterMs !== undefined) ? err.retryAfterMs : fallbackMs;
}
