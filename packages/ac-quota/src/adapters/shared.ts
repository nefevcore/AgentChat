// ============================================================
// ac-quota/src/adapters/shared.ts —— 适配器共用件：GET JSON 收敛 / 连接 origin / 文档骨架 / 数值归一
// ============================================================
import type { QuotaAdapter, QuotaDoc, QuotaFetchInput } from '../types.ts';

const TIMEOUT_MS = 20_000;

/** 适配器层错误（message 面向调用方可读；工具行按连接收敛为 status=error） */
export class QuotaFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaFetchError';
  }
}

/** GET 并解析 JSON；网络失败 / 非 2xx / 非 JSON 一律抛 QuotaFetchError */
export async function getJson(url: string, headers: Record<string, string>, input: QuotaFetchInput): Promise<unknown> {
  const doFetch = input.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await doFetch(url, { headers: { Accept: 'application/json', ...headers }, signal });
  } catch (err) {
    throw new QuotaFetchError(`请求失败：${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  if (!res.ok) throw new QuotaFetchError(`HTTP ${res.status} ${text.slice(0, 160)}`.trim());
  try {
    return JSON.parse(text);
  } catch {
    throw new QuotaFetchError(`响应非 JSON：${text.slice(0, 160)}`);
  }
}

/** 连接 base_url → origin（额度端点 = origin + 各家固定路径）；无法解析 → 抛 */
export function originOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    throw new QuotaFetchError(`连接 base_url 无法解析：${baseUrl}`);
  }
}

/** live 文档骨架（kind 取自适配器声明；查询时刻在此定格） */
export function liveDoc(adapter: QuotaAdapter, input: QuotaFetchInput): QuotaDoc {
  return {
    provider: adapter.id, account: input.account, plan: null, kind: adapter.kind,
    status: 'live', error: null, retrievedAt: new Date().toISOString(),
    balances: [], windows: [], details: {},
  };
}

/** 字符串 / 数值 → 有限数（"28%" / "977.58" / 12）；不可解析 → 0 */
export function num(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace('%', ''));
  return Number.isFinite(n) ? n : 0;
}

/** 严格数值解析：null / 空串 / 非数 / 非有限 → null（不把非法输入误当 0） */
export function finiteNum(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/%$/, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 一位小数（百分比口径：72.0 → 72） */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 毫秒时间戳 → ISO 8601 UTC；缺席 / 非法 → null */
export function isoFromMs(raw: unknown): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
