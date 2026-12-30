// ============================================================
// ac-client-ui-quota/client/quotaApi.ts —— 额度数据面 + 视图模型
//
// QuotaDoc 类型单源 = ac-quota 纯库（import type——构建产物里零运行时痕迹，通道
// bundle 不因纯库体量膨胀）。视图模型归本模块：状态档（ok / warn / err / dim）、
// 文案、重置时刻倒计时——宿主只给归一化读数，判读在前端。
// ============================================================
import { defaultRpc as wireRpc } from 'ac-client-ui-settings/client/api';
import type { QuotaCheckResult, QuotaDoc, QuotaWindow } from 'ac-quota';

export type { QuotaCheckResult, QuotaDoc, QuotaWindow };

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

/** 额度 / 余额快照（quota/check；provider 可选指定连接） */
export async function fetchQuota(rpc: Rpc = wireRpc, provider?: string): Promise<QuotaCheckResult> {
  return rpc.call<QuotaCheckResult>('quota/check', provider ? { provider } : undefined);
}

/** DeepSeek 计费模型日消耗摘要（镜像 ac-usage DeepSeekDailySummary） */
export interface DeepSeekDailySummary {
  date: string;
  runs: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  cacheHitRate: number;
  costCny: number;
  peakRuns: number;
  offPeakRuns: number;
  costPeakCny: number;
  costOffPeakCny: number;
}

/** usage/quota-daily RPC 返回（今日 + 昨日全天，Asia/Shanghai 自然日） */
export interface QuotaDailyResult {
  timezone: string;
  generatedAt: string;
  today: DeepSeekDailySummary;
  yesterday: DeepSeekDailySummary;
}

/** DeepSeek 日消耗汇总（usage/quota-daily；date 缺省 = 服务端今日） */
export async function fetchQuotaDaily(rpc: Rpc = wireRpc, date?: string): Promise<QuotaDailyResult> {
  return rpc.call<QuotaDailyResult>('usage/quota-daily', date ? { date } : undefined);
}

/** 金额（¥ 两位小数） */
export function fmtCny(amount: number): string {
  return `¥${amount.toFixed(2)}`;
}

/** token 缩写（B / M / K；小于 1000 原样） */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

/** 今日 vs 昨日变化（昨日 ≤0 或缺数 → 「—」） */
export function fmtPctChange(today: number, yesterday: number): string {
  if (!Number.isFinite(today) || !Number.isFinite(yesterday) || yesterday <= 0) return '—';
  const pct = ((today - yesterday) / yesterday) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%`;
}

/** 状态档（语义色双档：status 档给色点 / 条，墨色档给文字——组件按需取） */
export type QuotaLevel = 'ok' | 'warn' | 'err' | 'dim';

/** 剩余百分比 → 状态档（判据口径沿 admin 巡检脚本：周 ≤20 warn / ≤10 crit；5h 同口径；余额类按日耗外推归后续） */
export function levelOfRemaining(remainingPct: number, exhausted: boolean): QuotaLevel {
  if (exhausted || remainingPct <= 10) return 'err';
  if (remainingPct <= 20) return 'warn';
  return 'ok';
}

/** 文档级状态档：error → err；unavailable → dim；live → 取最差窗口档（余额类恒 ok） */
export function levelOfDoc(doc: QuotaDoc): QuotaLevel {
  if (doc.status === 'error') return 'err';
  if (doc.status === 'unavailable') return 'dim';
  if (doc.kind === 'quota') {
    let level: QuotaLevel = 'ok';
    for (const w of doc.windows) {
      const l = levelOfRemaining(w.remainingPct, w.exhausted);
      if (l === 'err') return 'err';
      if (l === 'warn') level = 'warn';
    }
    return level;
  }
  return 'ok';
}

/** 窗口归一词 → 中文标签 */
const WINDOW_LABEL: Record<string, string> = { five_hour: '5 小时', weekly: '每周', monthly_tools: '月工具' };

export function windowLabel(name: string): string {
  return WINDOW_LABEL[name] ?? name;
}

/** 本地时区 MM-DD HH:mm（重置时刻；null → ''） */
export function fmtReset(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  const d = new Date(t);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return sameDay ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}

/** 倒计时 / 滞后文案：「3 小时后」「2 天后」；已过 → 「即将重置」 */
export function fmtCountdown(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const diff = Date.parse(iso) - now;
  if (Number.isNaN(diff)) return '';
  if (diff <= 0) return '即将重置';
  const min = Math.round(diff / 60_000);
  if (min < 60) return `${min} 分钟后`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} 小时后`;
  return `${Math.round(hours / 24)} 天后`;
}

/** 余额文案（币种符号表；未列币种回退 ISO 码） */
const CURRENCY_SYMBOL: Record<string, string> = { CNY: '¥', USD: '$' };

export function fmtBalance(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOL[currency] ?? `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}
