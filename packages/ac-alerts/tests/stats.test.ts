// ============================================================
// ac-alerts/tests/stats.test.ts —— 告警统计投影纯函数（cr-2228）
// 开卷折叠 / 闭卷缘由 / 24h·7d 窗口 / 最近 7 天日报桶。
// ============================================================
import { describe, it, expect } from 'vitest';
import { buildAlertStats } from '../src/stats.ts';
import type { AlertRecord } from '../src/contract.ts';

const T = 1_700_000_000_000;
const DAY = 86_400_000;

function rec(over: Partial<AlertRecord> & { alertId: string; event: AlertRecord['event']; ts: number }): AlertRecord {
  return {
    seq: 1, kind: 'run-error', subject: 'p1', count: 1, firstAt: over.ts, lastAt: over.ts,
    level: 0, route: 'silent', ...over,
  };
}

describe('buildAlertStats', () => {
  it('开卷折叠（同 alertId 末行胜出，resolved 闭卷）+ 闭卷缘由 + 24h 分组', () => {
    const rows: AlertRecord[] = [
      rec({ seq: 1, ts: T, event: 'raised', alertId: 'al-1', origin: 'upstream', severity: 'info', sig: 'ETIMEDOUT', provider: 'p1' }),
      rec({ seq: 2, ts: T + 1000, event: 'repeat', alertId: 'al-1', count: 2, origin: 'upstream', severity: 'info', sig: 'ETIMEDOUT', provider: 'p1', convs: ['c1', 'c2'] }),
      rec({ seq: 3, ts: T + 2000, event: 'resolved', alertId: 'al-1', count: 2, origin: 'upstream', severity: 'info', sig: 'ETIMEDOUT', provider: 'p1', reason: 'quiet' }),
      rec({ seq: 4, ts: T + 3000, event: 'raised', alertId: 'al-2', kind: 'timer-health', subject: 'timer', origin: 'platform', severity: 'info', sig: 'TIMER_GAP' }),
    ];
    const s = buildAlertStats(rows, T + 4000);
    expect(s.totals).toMatchObject({ lines: 4, raised: 2, repeat: 1, resolved: 1, resolved_by: { quiet: 1 } });
    expect(s.open.count).toBe(1);
    expect(s.open.by_origin).toEqual({ platform: 1 });
    expect(s.open.items[0]).toMatchObject({ alert_id: 'al-2', kind: 'timer-health', convs: 0 });
    expect(s.last_24h.events).toBe(3);
    expect(s.last_24h.resolved).toBe(1);
    expect(s.last_24h.by_provider).toEqual({ p1: 2, '-': 1 });
    expect(s.last_24h.by_sig).toEqual({ ETIMEDOUT: 2, TIMER_GAP: 1 });
    expect(s.daily).toHaveLength(7);
    expect(s.daily[0]).toMatchObject({ events: 3, resolved: 1 });
  });

  it('窗口边界：2 天前不进 24h 但进 7d / 当日对应桶；10 天前只进 totals 与开卷', () => {
    const rows: AlertRecord[] = [
      rec({ seq: 1, ts: T - 10 * DAY, event: 'raised', alertId: 'al-old' }),
      rec({ seq: 2, ts: T - 2 * DAY, event: 'raised', alertId: 'al-mid', origin: 'platform', provider: 'p2' }),
    ];
    const s = buildAlertStats(rows, T);
    expect(s.totals.raised).toBe(2);
    expect(s.open.count).toBe(2);
    expect(s.last_24h.events).toBe(0);
    expect(s.last_7d.events).toBe(1);
    expect(s.daily[0]!.events).toBe(0);
    expect(s.daily[2]!.events).toBe(1);
    expect(s.daily[2]!.by_provider).toEqual({ p2: 1 });
  });
});
