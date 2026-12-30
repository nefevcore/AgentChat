// ============================================================
// ac-alerts/src/backoff.ts —— 去重 / 聚合 / 安静窗 / reopen / 账折叠（纯库，方案 B）
//
// 开卷键：
//   · upstream（上游瞬时）→ upstream|provider|sig（跨会话/跨 agent 聚合为一个卷，
//     occurrences 记最近发生列表、convs 记影响会话）；
//   · 其余（platform / account）→ kind|subject（与 cr-1984 原键一致）。
// 事件机：
//   · raised    首见（新开卷，签发 alertId）
//   · repeat    聚合窗 / 冷却窗内复现：count++、occurrences 追加，不处置
//   · escalated upstream 阈值进位（digest / escalate）或非 upstream 冷却过期：再处置一次
//   · reopened  闭卷后 reopen 窗内同键复现：同 alertId 续卷（不换新 id；默认抑制通知）
//   · resolved  健康信号 / 安静窗到期 / 判定者登记
// 账 = alerts.jsonl append-only；折叠 = 同 alertId 末行胜出，resolved 闭卷；boot 回放重建
// 开卷状态与最近闭卷记忆（reopen 用）。
// ============================================================
import * as fs from 'node:fs';
import { issueRequestId } from 'ac-envelope-core';
import {
  appendConv, appendOccurrence, baseExitOf, exitOfTier, occurrenceOf, quietMsOf, reopenMsOf,
  severityOfTier, upstreamTier,
} from './policy.ts';
import type {
  AlertEvent, AlertExit, AlertRecord, AlertRoute, AlertSignal, AlertsConfig,
} from './contract.ts';

/** 去重键（兼容旧签名：kind|subject） */
export function alertKeyOf(kind: string, subject: string): string {
  return kind + '|' + subject;
}

/** 信号 → 开卷键：upstream 按 provider+错误签名聚合，其余按 kind+subject */
export function signalKeyOf(signal: Pick<AlertSignal, 'kind' | 'subject' | 'origin' | 'provider' | 'sig'>): string {
  if (signal.origin === 'upstream') return 'upstream|' + (signal.provider ?? signal.subject) + '|' + signal.sig;
  return alertKeyOf(signal.kind, signal.subject);
}

/** 账行 → 开卷键（旧账行无 origin 兼容 kind|subject） */
export function recordKeyOf(record: Pick<AlertRecord, 'kind' | 'subject' | 'origin' | 'provider' | 'sig'>): string {
  if (record.origin === 'upstream') return 'upstream|' + (record.provider ?? record.subject) + '|' + (record.sig ?? '');
  return alertKeyOf(record.kind, record.subject);
}

/** 阶梯取值：位 = 已处置次数；末位封顶；空阶梯 = 0（不冷却） */
export function cooldownFor(ladder: readonly number[], level: number): number {
  if (ladder.length === 0) return 0;
  return ladder[Math.min(Math.max(level, 0), ladder.length - 1)]!;
}

/** 读账文件（缺席 / 坏行跳过——append-only 语义下好行仍可折叠） */
export function readAlertsFile(file: string): AlertRecord[] {
  let text: string;
  try { text = fs.readFileSync(file, 'utf-8'); } catch { return []; }
  const out: AlertRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const r = JSON.parse(line) as Partial<AlertRecord>;
      if (typeof r.alertId === 'string' && typeof r.kind === 'string' && typeof r.subject === 'string'
        && typeof r.event === 'string' && typeof r.ts === 'number' && typeof r.count === 'number') {
        out.push(r as AlertRecord);
      }
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

export interface IngestDecision {
  /** 本次信号是否需要处置（raised / escalated / reopened 跨阈值）；repeat 只记账 */
  dispatch: boolean;
  record: AlertRecord;
}

export interface IngestOptions {
  cfg: AlertsConfig;
  /** 出口闸（service 注入：判定不可用 / 降级 / 全局闸截流 → silent） */
  gate?: (exit: AlertExit, record: AlertRecord) => AlertExit;
}

/** 信号里在场的字段（用于覆盖旧卷现场；缺省字段保留原值） */
interface SignalFields {
  kind: AlertRecord['kind'];
  subject: string;
  origin: NonNullable<AlertRecord['origin']>;
  sig: string;
  agentId?: string;
  conv?: string;
  run?: string;
  provider?: string;
  detail?: string;
}
function presentSignalFields(signal: AlertSignal): SignalFields {
  const out: SignalFields = {
    kind: signal.kind, subject: signal.subject, origin: signal.origin, sig: signal.sig,
  };
  if (signal.agentId !== undefined) out.agentId = signal.agentId;
  if (signal.conv !== undefined) out.conv = signal.conv;
  if (signal.run !== undefined) out.run = signal.run;
  if (signal.provider !== undefined) out.provider = signal.provider;
  if (signal.detail !== undefined) out.detail = signal.detail;
  return out;
}

/** 开卷账本（纯域可测：时钟 / id 签发注入） */
export class AlertLedger {
  private readonly open = new Map<string, AlertRecord>();
  /** 已闭卷记忆（同键 reopen 用：闭卷行 + 闭卷时刻） */
  private readonly closed = new Map<string, { row: AlertRecord; closedAt: number }>();
  private seq = 0;
  private ladder: readonly number[];
  private readonly issueId: () => string;

  constructor(ladder: readonly number[], issueId: () => string = () => 'al-' + issueRequestId()) {
    this.ladder = ladder;
    this.issueId = issueId;
  }

  /** 热更阶梯（config/changed——开卷状态保留） */
  setLadder(ladder: readonly number[]): void { this.ladder = ladder; }

  /** 折叠重建：按行序回放，resolved 闭卷（进闭卷记忆）；同键再开卷新 id 清闭卷记忆 */
  load(rows: readonly AlertRecord[]): number {
    for (const r of rows) {
      if (r.seq > this.seq) this.seq = r.seq;
      const key = recordKeyOf(r);
      if (r.event === 'resolved') {
        this.open.delete(key);
        this.closed.set(key, { row: r, closedAt: r.ts });
      } else {
        this.open.set(key, r);
        this.closed.delete(key);
      }
    }
    return this.open.size;
  }

  openAll(): AlertRecord[] {
    return [...this.open.values()].sort((a, b) => a.firstAt - b.firstAt);
  }

  openByAlertId(alertId: string): AlertRecord | undefined {
    return this.openAll().find((r) => r.alertId === alertId);
  }

  /**
   * 信号入账：按开卷 / 闭卷记忆 / 阈值 / 冷却裁断事件与出口。
   * gate 在处置点裁断实际出口（判定不可用、降级、每小时上限 → silent）。
   */
  ingest(signal: AlertSignal, now: number, opts: IngestOptions): IngestDecision {
    const { cfg } = opts;
    const key = signalKeyOf(signal);
    const cur = this.open.get(key);
    const present = presentSignalFields(signal);
    const occ = occurrenceOf(signal, now);

    let prev: AlertRecord | undefined = cur;
    let record: AlertRecord;

    if (cur === undefined) {
      const closedRec = this.closed.get(key);
      if (closedRec !== undefined && now - closedRec.closedAt <= reopenMsOf(cfg)) {
        // 闭卷后 reopen 窗内复现：同 alertId 续卷
        prev = closedRec.row;
        const base: AlertRecord = { ...closedRec.row, ...present };
        delete base.reason;
        record = {
          ...base,
          seq: ++this.seq, ts: now, event: 'reopened', lastAt: now,
          count: closedRec.row.count + 1,
          occurrences: appendOccurrence(closedRec.row.occurrences, occ),
          convs: appendConv(closedRec.row.convs, signal.conv),
        };
      } else {
        if (closedRec !== undefined) this.closed.delete(key);
        prev = undefined;
        record = {
          ...present,
          seq: ++this.seq, ts: now, event: 'raised', alertId: this.issueId(),
          count: 1, firstAt: now, lastAt: now, level: 0, route: 'silent',
          ...(signal.conv !== undefined && signal.conv !== '' ? { convs: [signal.conv] } : { convs: [] }),
          occurrences: [occ],
        };
      }
    } else {
      prev = cur;
      record = {
        ...cur, ...present,
        seq: ++this.seq, ts: now, event: 'repeat',
        count: cur.count + 1, lastAt: now,
        occurrences: appendOccurrence(cur.occurrences, occ),
        convs: appendConv(cur.convs, signal.conv),
      };
    }

    let dispatch = false;
    let exit: AlertExit;

    if (signal.origin === 'upstream') {
      // 上游瞬时：阈值驱动的聚合处置（level = 处置档 0/1/2）
      const provider = signal.provider ?? record.subject;
      const tier = upstreamTier(record.count, cfg, provider);
      const prevLevel = prev?.level ?? 0;
      if (cur !== undefined) {
        if (tier > cur.level) {
          record.event = 'escalated';
          record.level = tier;
          dispatch = true;
        } else {
          record.event = 'repeat';
          record.level = cur.level;
        }
      } else {
        record.level = Math.max(prevLevel, tier);
        if (tier > prevLevel) dispatch = true;
      }
      record.severity = severityOfTier(tier);
      exit = exitOfTier(tier);
      const forced = cfg.routes[record.kind];
      if (forced !== undefined) exit = forced;
    } else {
      // 非 upstream（platform / account）：冷却阶梯驱动再处置
      if (cur === undefined) {
        dispatch = record.event === 'raised'; // reopened 默认抑制通知
      } else if (now - (cur.dispatchedAt ?? cur.ts) < cooldownFor(this.ladder, cur.level)) {
        record.event = 'repeat';
        dispatch = false;
      } else {
        record.event = 'escalated';
        record.level = Math.min(cur.level + 1, Math.max(this.ladder.length - 1, 0));
        dispatch = true;
      }
      const base = baseExitOf(record);
      record.severity = base.severity;
      exit = cfg.routes[record.kind] ?? base.exit;
    }

    if (dispatch) {
      const routed: AlertExit = opts.gate !== undefined ? opts.gate(exit, record) : exit;
      record.route = routed;
      if (routed === 'silent') dispatch = false;
      else record.dispatchedAt = now;
    } else {
      // 未处置：继承当前卷 / 闭卷行的出口视图（无则本次裁断出口）
      record.route = (prev?.route ?? exit) as AlertRoute;
    }

    this.open.set(key, record);
    this.closed.delete(key);
    return { dispatch, record };
  }

  /** 安静窗扫描：lastAt 起超过 quietMsOf 的开卷 → resolved(quiet)（返回全部闭卷行） */
  sweep(now: number, cfg: AlertsConfig): AlertRecord[] {
    const out: AlertRecord[] = [];
    for (const r of [...this.open.values()]) {
      if (now - r.lastAt >= quietMsOf(r, cfg)) {
        const closed = this.resolve(r.alertId, now, 'quiet');
        if (closed !== null) out.push(closed);
      }
    }
    return out;
  }

  /** 判定降级（判定 run 撞 QUOTA/AUTH）：本卷此后只 silent；非开卷 id = null */
  markDegraded(alertId: string, now: number): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'degraded', judgeDegraded: true, route: 'silent' });
  }

  /** 闭卷（健康复位 / 安静窗 / 判定登记处置）；非开卷 id = null */
  resolve(alertId: string, now: number, reason: 'healthy' | 'judge' | 'quiet'): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'resolved', reason });
  }

  /** 按谓词批量闭卷（健康信号——复位全部命中开卷） */
  resolveWhere(pred: (r: AlertRecord) => boolean, now: number, reason: 'healthy' | 'judge' | 'quiet'): AlertRecord[] {
    const out: AlertRecord[] = [];
    for (const r of this.openAll()) {
      if (pred(r)) {
        const closed = this.resolve(r.alertId, now, reason);
        if (closed !== null) out.push(closed);
      }
    }
    return out;
  }

  private mutate(alertId: string, now: number, patch: Partial<AlertRecord> & { event: AlertEvent }): AlertRecord | null {
    const cur = this.openByAlertId(alertId);
    if (cur === undefined) return null;
    const next: AlertRecord = { ...cur, ...patch, seq: ++this.seq, ts: now, lastAt: now };
    const key = recordKeyOf(next);
    if (next.event === 'resolved') {
      this.open.delete(key);
      this.closed.set(key, { row: next, closedAt: now });
    } else {
      this.open.set(key, next);
    }
    return next;
  }
}
