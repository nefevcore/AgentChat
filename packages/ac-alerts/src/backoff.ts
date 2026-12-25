// ============================================================
// ac-alerts/src/backoff.ts —— 去重 / 冷却阶梯 / 账折叠（纯库，cr-1984）
//
// 开卷状态机：(kind, subject) 为键。首见 raised（处置一次，level 0）；冷却窗内
// 复现 = repeat（count++ / lastAt 前移，不处置）；冷却过期后复现 = escalated
//（level 进位封顶，再处置一次）。冷却窗从**上次处置时刻**起算——若从 lastAt
// 起算，持续失败流会让窗口永远滑动、阶梯永不进位。
//
// 账 = alerts.jsonl append-only；折叠 = 同 alertId 末行胜出，resolved 闭卷
//（ledger fold 同构）。boot 时折叠尾段重建开卷状态；文件是唯一事实，内存是视图。
// ============================================================
import * as fs from 'node:fs';
import { issueRequestId } from 'ac-envelope-core';
import type { AlertRecord, AlertRoute, AlertSignal } from './contract.ts';

/** 去重键 */
export function alertKeyOf(kind: string, subject: string): string {
  return kind + '|' + subject;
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
  /** 本次信号是否需要处置（raised / escalated）；repeat 只记账 */
  dispatch: boolean;
  record: AlertRecord;
}

/** 开卷账本（纯域可测：时钟 / id 签发注入） */
export class AlertLedger {
  private readonly open = new Map<string, AlertRecord>();
  private seq = 0;
  private ladder: readonly number[];
  private readonly issueId: () => string;

  constructor(ladder: readonly number[], issueId: () => string = () => 'al-' + issueRequestId()) {
    this.ladder = ladder;
    this.issueId = issueId;
  }

  /** 热更阶梯（config/changed——开卷状态保留） */
  setLadder(ladder: readonly number[]): void { this.ladder = ladder; }

  /** 折叠重建：按行序回放，resolved 闭卷（同键再开卷新 id）；返回开卷数 */
  load(rows: readonly AlertRecord[]): number {
    for (const r of rows) {
      if (r.seq > this.seq) this.seq = r.seq;
      const key = alertKeyOf(r.kind, r.subject);
      if (r.event === 'resolved') this.open.delete(key);
      else this.open.set(key, r);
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
   * 信号入账：按开卷状态决定 raised / repeat / escalated；routeOf 给出处置路由
   *（调用方按判定者在场 / 降级 / 全局闸裁断）。record 的 route 字段恒反映本条事件
   * 时点的路由（repeat 继承开卷路由——仅作视图，不处置）。
   */
  ingest(signal: AlertSignal, now: number, routeOf: (open: AlertRecord | undefined) => AlertRoute): IngestDecision {
    const key = alertKeyOf(signal.kind, signal.subject);
    const cur = this.open.get(key);
    const common = {
      kind: signal.kind,
      subject: signal.subject,
      ...(signal.agentId !== undefined ? { agentId: signal.agentId } : {}),
      ...(signal.conv !== undefined ? { conv: signal.conv } : {}),
      ...(signal.run !== undefined ? { run: signal.run } : {}),
      ...(signal.provider !== undefined ? { provider: signal.provider } : {}),
      ...(signal.detail !== undefined ? { detail: signal.detail } : {}),
    };
    let record: AlertRecord;
    if (cur === undefined) {
      record = {
        ...common, seq: ++this.seq, ts: now, event: 'raised', alertId: this.issueId(),
        count: 1, firstAt: now, lastAt: now, level: 0, route: routeOf(undefined), dispatchedAt: now,
      };
    } else if (now - (cur.dispatchedAt ?? cur.ts) < cooldownFor(this.ladder, cur.level)) {
      record = {
        ...cur, ...common, seq: ++this.seq, ts: now, event: 'repeat',
        count: cur.count + 1, lastAt: now,
      };
    } else {
      record = {
        ...cur, ...common, seq: ++this.seq, ts: now, event: 'escalated',
        count: cur.count + 1, lastAt: now, level: Math.min(cur.level + 1, Math.max(this.ladder.length - 1, 0)),
        route: routeOf(cur), dispatchedAt: now,
      };
    }
    this.open.set(key, record);
    return { dispatch: record.event === 'raised' || record.event === 'escalated', record };
  }

  /** 判定降级（判定 run 撞 QUOTA/AUTH）：本卷此后只 notify-only；非开卷 id = null */
  markDegraded(alertId: string, now: number): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'degraded', judgeDegraded: true, route: 'notify-only' });
  }

  /** 判定信重投超限 */
  markUndelivered(alertId: string, now: number): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'undelivered', undelivered: true });
  }

  /** 重投成功 → 清 undelivered */
  markDelivered(alertId: string, now: number): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'delivered', undelivered: false });
  }

  /** 闭卷（健康复位 / 判定登记处置）；非开卷 id = null */
  resolve(alertId: string, now: number, reason: 'healthy' | 'judge'): AlertRecord | null {
    return this.mutate(alertId, now, { event: 'resolved', reason });
  }

  /** 按谓词批量闭卷（健康信号——复位全部命中开卷） */
  resolveWhere(pred: (r: AlertRecord) => boolean, now: number, reason: 'healthy' | 'judge'): AlertRecord[] {
    const out: AlertRecord[] = [];
    for (const r of this.openAll()) {
      if (pred(r)) {
        const closed = this.resolve(r.alertId, now, reason);
        if (closed !== null) out.push(closed);
      }
    }
    return out;
  }

  private mutate(alertId: string, now: number, patch: Partial<AlertRecord>): AlertRecord | null {
    const cur = this.openByAlertId(alertId);
    if (cur === undefined) return null;
    const next: AlertRecord = { ...cur, ...patch, seq: ++this.seq, ts: now, lastAt: now };
    this.open.set(alertKeyOf(next.kind, next.subject), next);
    if (next.event === 'resolved') this.open.delete(alertKeyOf(next.kind, next.subject));
    return next;
  }
}
