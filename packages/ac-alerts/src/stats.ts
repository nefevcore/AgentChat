// ============================================================
// ac-alerts/src/stats.ts —— 告警账统计投影（纯函数；cr-2228）
//
// 事实源仍是 meta/alerts.jsonl（append-only 全量账行）；本投影从账行现算：
//   · totals：各类事件计数 + 闭卷缘由分布；
//   · open：开卷折叠（同 alertId 末行胜出，resolved 闭卷）与按 severity / origin /
//     kind / provider 分组；
//   · last_24h / last_7d：窗口内事件计数（resolved / degraded 除外，闭卷单独计数）
//     按 origin / provider / sig / kind 聚合；
//   · daily：最近 7 个本地日历日（含当日，新→旧）的日报桶。
// 派生文件 meta/alerts-stats.json 可随时重建（宿主单写者：启动 + 每次记账后刷新）。
// ============================================================
import type { AlertRecord } from './contract.ts';

/** 开卷列表上限（面板 / system_status 展示用；全量计数不受限） */
export const MAX_OPEN_ITEMS = 20;

export interface AlertCounts {
  /** 窗口内事件数（raised / repeat / escalated / reopened） */
  events: number;
  /** 窗口内闭卷数（resolved） */
  resolved: number;
  by_origin: Record<string, number>;
  by_provider: Record<string, number>;
  by_sig: Record<string, number>;
  by_kind: Record<string, number>;
}

export interface AlertDailyBucket extends AlertCounts {
  /** 本地日历日 YYYY-MM-DD */
  date: string;
}

export interface AlertOpenItem {
  alert_id: string;
  kind: string;
  subject: string;
  origin?: string;
  severity?: string;
  sig?: string;
  route?: string;
  level?: number;
  count: number;
  convs: number;
  first_at?: string;
  last_at?: string;
  provider?: string;
  agent_id?: string;
  detail?: string;
}

export interface AlertStats {
  generatedAt: string;
  totals: {
    lines: number;
    raised: number;
    repeat: number;
    escalated: number;
    reopened: number;
    degraded: number;
    resolved: number;
    resolved_by: Record<string, number>;
  };
  open: {
    count: number;
    by_severity: Record<string, number>;
    by_origin: Record<string, number>;
    by_kind: Record<string, number>;
    by_provider: Record<string, number>;
    items: AlertOpenItem[];
  };
  last_24h: AlertCounts;
  last_7d: AlertCounts;
  daily: AlertDailyBucket[];
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DAILY_DAYS = 7;

const bump = (m: Record<string, number>, key: string): void => { m[key] = (m[key] ?? 0) + 1; };

function emptyCounts(): AlertCounts {
  return { events: 0, resolved: 0, by_origin: {}, by_provider: {}, by_sig: {}, by_kind: {} };
}

/** 本地日历日键 YYYY-MM-DD */
function localDateKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function providerOf(r: AlertRecord): string {
  return str(r.provider) ?? '-';
}

function addEvent(c: AlertCounts, r: AlertRecord): void {
  c.events += 1;
  bump(c.by_origin, str(r.origin) ?? 'unknown');
  bump(c.by_provider, providerOf(r));
  bump(c.by_sig, str(r.sig) ?? 'unknown');
  bump(c.by_kind, str(r.kind) ?? 'unknown');
}

function openItemOf(r: AlertRecord): AlertOpenItem {
  const item: AlertOpenItem = {
    alert_id: r.alertId,
    kind: r.kind,
    subject: r.subject,
    count: r.count,
    convs: Array.isArray(r.convs) ? r.convs.length : 0,
  };
  const origin = str(r.origin);
  if (origin !== undefined) item.origin = origin;
  const severity = str(r.severity);
  if (severity !== undefined) item.severity = severity;
  const sig = str(r.sig);
  if (sig !== undefined) item.sig = sig;
  const route = str(r.route);
  if (route !== undefined) item.route = route;
  if (typeof r.level === 'number') item.level = r.level;
  if (typeof r.firstAt === 'number') item.first_at = new Date(r.firstAt).toISOString();
  if (typeof r.lastAt === 'number') item.last_at = new Date(r.lastAt).toISOString();
  const provider = str(r.provider);
  if (provider !== undefined) item.provider = provider;
  const agentId = str(r.agentId);
  if (agentId !== undefined) item.agent_id = agentId;
  const detail = str(r.detail);
  if (detail !== undefined) item.detail = detail.length > 200 ? detail.slice(0, 200) + '…' : detail;
  return item;
}

/** 从全量账行构造统计投影（now = 统计时刻） */
export function buildAlertStats(rows: readonly AlertRecord[], now: number): AlertStats {
  const since24 = now - DAY_MS;
  const since7 = now - 7 * DAY_MS;
  const last24 = emptyCounts();
  const last7 = emptyCounts();
  const daily: AlertDailyBucket[] = [];
  const byDate = new Map<string, AlertDailyBucket>();
  for (let i = 0; i < DAILY_DAYS; i++) {
    const bucket: AlertDailyBucket = { date: localDateKey(now - i * DAY_MS), ...emptyCounts() };
    daily.push(bucket);
    byDate.set(bucket.date, bucket);
  }
  const totals: AlertStats['totals'] = {
    lines: rows.length,
    raised: 0, repeat: 0, escalated: 0, reopened: 0, degraded: 0, resolved: 0, resolved_by: {},
  };
  // 开卷折叠：同 alertId 末行胜出
  const latest = new Map<string, AlertRecord>();
  for (const r of rows) {
    latest.set(r.alertId, r);
    if (r.event === 'resolved') {
      totals.resolved += 1;
      bump(totals.resolved_by, str(r.reason) ?? 'unknown');
    } else if (r.event === 'degraded') {
      totals.degraded += 1;
    } else {
      totals[r.event] += 1;
    }
    const ts = r.ts;
    if (r.event === 'resolved') {
      if (ts >= since24) last24.resolved += 1;
      if (ts >= since7) last7.resolved += 1;
      const bucket = byDate.get(localDateKey(ts));
      if (bucket !== undefined) bucket.resolved += 1;
    } else if (r.event !== 'degraded') {
      if (ts >= since24) addEvent(last24, r);
      if (ts >= since7) addEvent(last7, r);
      const bucket = byDate.get(localDateKey(ts));
      if (bucket !== undefined) addEvent(bucket, r);
    }
  }
  const openRows = [...latest.values()].filter((r) => r.event !== 'resolved');
  const bySeverity: Record<string, number> = {};
  const byOrigin: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const byProvider: Record<string, number> = {};
  for (const r of openRows) {
    bump(bySeverity, str(r.severity) ?? 'unknown');
    bump(byOrigin, str(r.origin) ?? 'unknown');
    bump(byKind, str(r.kind) ?? 'unknown');
    bump(byProvider, providerOf(r));
  }
  const items = [...openRows]
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, MAX_OPEN_ITEMS)
    .map(openItemOf);
  return {
    generatedAt: new Date(now).toISOString(),
    totals,
    open: {
      count: openRows.length,
      by_severity: bySeverity,
      by_origin: byOrigin,
      by_kind: byKind,
      by_provider: byProvider,
      items,
    },
    last_24h: last24,
    last_7d: last7,
    daily,
  };
}
