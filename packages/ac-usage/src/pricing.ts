// ============================================================
// pricing.ts —— DeepSeek 按量渠道定价与日消耗派生（纯函数，零 cordis 依赖）
//
// 口径（与运营日更脚本 context-usage-analysis.py 同源）：
//   · 自然日 / 小时按 Asia/Shanghai（UTC+8，无夏令时）
//   · 高峰 = 周一至周五（法定节假日除外的可选集合）09:00–12:00、14:00–18:00；
//     其余空闲；高峰单价为空闲 2 倍
//   · 计费模型按精确小写模型名区分：deepseek-flash / deepseek-v4-pro；
//     DeepSeek-Flash（首字母大写）是 MiniMax 订阅渠道，不计费
//   · 输入 = prompt（累加轨）= cacheHit + cacheMiss；输出 = completion
// ============================================================

export const DEEPSEEK_DAILY_TZ = 'Asia/Shanghai';

export interface DeepSeekPrice {
  /** 缓存命中输入（¥/百万 token） */
  cacheHit: number;
  /** 缓存未命中输入（¥/百万 token） */
  cacheMiss: number;
  /** 输出（¥/百万 token） */
  completion: number;
}

export interface DeepSeekPriceTable {
  offPeak: DeepSeekPrice;
  peak: DeepSeekPrice;
}

/** DeepSeek 按量模型价目表（¥/百万 token；2026-11-26 官方价目表版本） */
export const DEEPSEEK_PRICES: Record<string, DeepSeekPriceTable | undefined> = {
  'deepseek-flash': {
    offPeak: { cacheHit: 0.02, cacheMiss: 1.0, completion: 4.0 },
    peak: { cacheHit: 0.04, cacheMiss: 2.0, completion: 8.0 },
  },
  'deepseek-v4-pro': {
    offPeak: { cacheHit: 0.15, cacheMiss: 4.5, completion: 13.5 },
    peak: { cacheHit: 0.30, cacheMiss: 9.0, completion: 27.0 },
  },
};

/** 是否 DeepSeek 按量计费模型（精确小写；排除 DeepSeek-Flash 等订阅模型） */
export function isDeepSeekBilledModel(model: string): boolean {
  return Object.prototype.hasOwnProperty.call(DEEPSEEK_PRICES, model);
}

const SHANGHAI_OFFSET_MS = 8 * 3600_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 毫秒时刻 → Asia/Shanghai 墙钟日 YYYY-MM-DD */
export function shanghaiDateKey(ts: number): string {
  const d = new Date(ts + SHANGHAI_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 毫秒时刻 → Asia/Shanghai 墙钟小时 0–23 */
export function shanghaiHour(ts: number): number {
  return new Date(ts + SHANGHAI_OFFSET_MS).getUTCHours();
}

/** 日键平移（YYYY-MM-DD → ±N 天） */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (m === null) return dateKey;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + deltaDays * 86_400_000;
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function isPeakWeekdayHour(dateKey: string, hour: number, holidays?: ReadonlySet<string>): boolean {
  if (holidays?.has(dateKey) === true) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (m === null) return false;
  const dow = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

/** 毫秒时刻是否 DeepSeek 高峰价时段（Asia/Shanghai 工作日 09–12 / 14–18，节假日集合可除） */
export function isPeakCnyTime(ts: number, holidays?: ReadonlySet<string>): boolean {
  return isPeakWeekdayHour(shanghaiDateKey(ts), shanghaiHour(ts), holidays);
}

/** 日 × 小时桶是否高峰时段（桶已按 Asia/Shanghai 切分） */
export function isPeakShanghaiSlot(dateKey: string, hour: number, holidays?: ReadonlySet<string>): boolean {
  return isPeakWeekdayHour(dateKey, hour, holidays);
}

export interface DeepSeekRunCostInput {
  model: string;
  cacheHit: number;
  cacheMiss: number;
  completion: number;
  /** 收束时刻（ms 或 ISO） */
  timestamp: number | string;
  holidays?: ReadonlySet<string>;
}

/** 单 run 估算费用（¥）；非计费模型 → null */
export function estimateRunCostCny(input: DeepSeekRunCostInput): { costCny: number; peak: boolean } | null {
  const table = DEEPSEEK_PRICES[input.model];
  if (table === undefined) return null;
  const ts = typeof input.timestamp === 'number' ? input.timestamp : Date.parse(input.timestamp);
  const peak = Number.isFinite(ts) && isPeakCnyTime(ts, input.holidays);
  const p = peak ? table.peak : table.offPeak;
  const raw = (input.cacheHit / 1e6) * p.cacheHit
    + (input.cacheMiss / 1e6) * p.cacheMiss
    + (input.completion / 1e6) * p.completion;
  return { costCny: Math.round(raw * 10_000) / 10_000, peak };
}

/** 日消耗摘要（DeepSeek 计费渠道；`usage/quota-daily` RPC 返回形状） */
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

export interface DeepSeekDailyResult {
  timezone: string;
  generatedAt: string;
  today: DeepSeekDailySummary;
  yesterday: DeepSeekDailySummary;
}

/** 聚合桶最小面（ac-usage byDayModelHour 行） */
export interface ModelHourBucketLike {
  date: string;
  hour: number;
  model: string;
  runs: number;
  steps: number;
  prompt: number;
  completion: number;
  cacheHit: number;
  cacheMiss: number;
}

export function emptyDeepSeekDailySummary(date: string): DeepSeekDailySummary {
  return {
    date, runs: 0, steps: 0, inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0,
    cacheHitRate: 0, costCny: 0, peakRuns: 0, offPeakRuns: 0, costPeakCny: 0, costOffPeakCny: 0,
  };
}

/** 按日 × 模型 × 小时聚合桶汇总 DeepSeek 计费渠道日消耗（纯函数） */
export function summarizeDeepSeekDay(
  rows: readonly ModelHourBucketLike[],
  date: string,
  holidays?: ReadonlySet<string>,
): DeepSeekDailySummary {
  const out = emptyDeepSeekDailySummary(date);
  for (const r of rows) {
    if (r.date !== date || !isDeepSeekBilledModel(r.model)) continue;
    out.runs += r.runs;
    out.steps += r.steps;
    out.inputTokens += r.prompt;
    out.outputTokens += r.completion;
    out.cacheHitTokens += r.cacheHit;
    out.cacheMissTokens += r.cacheMiss;
    const table = DEEPSEEK_PRICES[r.model]!;
    const peak = isPeakShanghaiSlot(date, r.hour, holidays);
    const p = peak ? table.peak : table.offPeak;
    const cost = (r.cacheHit / 1e6) * p.cacheHit
      + (r.cacheMiss / 1e6) * p.cacheMiss
      + (r.completion / 1e6) * p.completion;
    out.costCny += cost;
    if (peak) { out.peakRuns += r.runs; out.costPeakCny += cost; }
    else { out.offPeakRuns += r.runs; out.costOffPeakCny += cost; }
  }
  const denom = out.cacheHitTokens + out.cacheMissTokens;
  out.cacheHitRate = denom > 0 ? Math.round((out.cacheHitTokens / denom) * 10_000) / 10_000 : 0;
  out.costCny = Math.round(out.costCny * 10_000) / 10_000;
  out.costPeakCny = Math.round(out.costPeakCny * 10_000) / 10_000;
  out.costOffPeakCny = Math.round(out.costOffPeakCny * 10_000) / 10_000;
  return out;
}
