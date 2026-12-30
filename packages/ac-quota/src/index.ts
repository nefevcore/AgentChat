// ============================================================
// ac-quota/src/index.ts —— 模型额度 / 余额查询纯库出口
//
// 布局：types.ts 归一化模型（QuotaDoc 三态契约）→ adapters/{deepseek,minimax,zhipu}.ts
// 每 provider 一个适配器（fetch → 归一化）→ registry.ts host → 适配器 → 本文件
// checkQuota / formatSummary 编排。零 cordis 依赖：消费方 = 宿主 ac-host-webui face-ops 的
// quota/check RPC（前端行 ac-client-ui-quota 经 rpc 消费）与壳侧 list_models 工具的 quota 块
//（ac-messaging-tools——cr-2112；不立工具行，cr-1959 裁决不变）。
// ============================================================
import type { QuotaAdapter, QuotaDoc, QuotaWindow } from './types.ts';
import { detectAdapter, supportedLabel } from './registry.ts';

export * from './types.ts';
export { ADAPTERS, detectAdapter, supportedLabel } from './registry.ts';
export { QuotaFetchError } from './adapters/shared.ts';

/** 凭据读面（宿主池凭据侧信道同形：传 'pool:<连接名>' 回该连接 API key；缺席 = ''） */
export interface QuotaCredentialsFace { getGlobal(provider: string): string }

export interface QuotaCheckInput {
  /** 模型池连接（名 + base_url）清单；缺省全量 */
  pool: Array<{ name: string; baseUrl?: string }>;
  credentials: QuotaCredentialsFace;
  /** 指定连接名；缺省 = 池内全部可识别连接 */
  provider?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface QuotaCheckResult {
  checkedAt: string;
  /** 各连接的额度快照（含 status=error / unavailable 条目——失败不吞、不当零） */
  results: QuotaDoc[];
  /** 全量模式下无可识别适配器的池连接名 */
  skipped: string[];
}

/** 查询前置错误（连接不存在 / host 不支持）——调用方 fail-loud */
export class QuotaCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaCheckError';
  }
}

/** 查询：指定 provider 只查该连接；缺省并行查全部可识别连接，单条失败收敛为其 status=error */
export async function checkQuota(input: QuotaCheckInput): Promise<QuotaCheckResult> {
  const checkedAt = new Date().toISOString();
  const { provider } = input;
  if (provider) {
    const entry = input.pool.find((e) => e.name === provider);
    if (!entry) {
      throw new QuotaCheckError(`模型池无此连接「${provider}」（可用：${input.pool.map((e) => e.name).join(', ') || '空'}）`);
    }
    const adapter = detectAdapter(entry.baseUrl);
    if (!adapter) throw new QuotaCheckError(`连接「${entry.name}」（${entry.baseUrl ?? '无 base_url'}）无额度适配器——支持：${supportedLabel()}`);
    return { checkedAt, results: [await fetchOne(entry, adapter, input)], skipped: [] };
  }
  const targets = input.pool.map((entry) => ({ entry, adapter: detectAdapter(entry.baseUrl) }));
  const picked = targets.filter((t) => t.adapter).map((t) => fetchOne(t.entry, t.adapter as QuotaAdapter, input));
  return { checkedAt, results: await Promise.all(picked), skipped: targets.filter((t) => !t.adapter).map((t) => t.entry.name) };
}

/** 单连接：凭据缺席 / 适配器抛错 → status=error 文档（不抛——并行时一条失败不拖垮其余） */
async function fetchOne(entry: { name: string; baseUrl?: string }, adapter: QuotaAdapter, input: QuotaCheckInput): Promise<QuotaDoc> {
  const apiKey = input.credentials.getGlobal('pool:' + entry.name).trim();
  if (!apiKey) return errorDoc(adapter, entry.name, `未配置凭据（pool:${entry.name}）`);
  try {
    return await adapter.fetch({ account: entry.name, baseUrl: entry.baseUrl ?? '', apiKey, fetchImpl: input.fetchImpl, signal: input.signal });
  } catch (err) {
    return errorDoc(adapter, entry.name, err instanceof Error ? err.message : String(err));
  }
}

function errorDoc(adapter: QuotaAdapter, account: string, message: string): QuotaDoc {
  return {
    provider: adapter.id, account, plan: null, kind: adapter.kind, status: 'error', error: message,
    retrievedAt: new Date().toISOString(), balances: [], windows: [], details: {},
  };
}

const WINDOW_LABEL: Record<string, string> = { five_hour: '5h', weekly: '周', monthly_tools: '月工具' };
const CURRENCY_SYMBOL: Record<string, string> = { CNY: '¥', USD: '$' };

function fmtTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 窗口一行：状态词（剩 N% / 已用尽）+ 重置时刻后缀。用尽窗口照报重置——exhausted 与 resetsAt 正交，null 才是未知 */
function fmtWindow(w: QuotaWindow): string {
  const label = WINDOW_LABEL[w.name] ?? w.name;
  const state = w.exhausted ? '已用尽' : `剩 ${w.remainingPct}%`;
  const t = fmtTime(w.resetsAt);
  const reset = w.resetsHint !== undefined ? `（${w.resetsHint}）` : t ? `（重置 ${t}）` : '';
  return `${label} ${state}${reset}`;
}

/** 可读摘要（每连接一行；进程本地时区报重置时刻） */
export function formatSummary(result: QuotaCheckResult): string[] {
  const lines = result.results.map((d) => {
    const head = d.plan ? `${d.account} [${d.plan}]` : d.account;
    if (d.status === 'error') return `${head}：查询失败 — ${d.error}`;
    if (d.status === 'unavailable') return `${head}：${d.error}`;
    if (d.kind === 'balance') {
      const parts = d.balances.map((b) => {
        const sym = CURRENCY_SYMBOL[b.currency] ?? `${b.currency} `;
        return `${sym}${b.amount.toFixed(2)}${b.granted ? `（含赠金 ${b.granted.toFixed(2)}）` : ''}`;
      });
      return `${head}：余额 ${parts.join('，') || '（无币种条目）'}`;
    }
    return `${head}：${d.windows.map(fmtWindow).join(' · ') || '（无窗口）'}`;
  });
  if (result.skipped.length) lines.push(`未检查（无适配器）：${result.skipped.join('，')}`);
  return lines;
}
