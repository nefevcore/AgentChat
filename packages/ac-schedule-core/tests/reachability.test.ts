// ============================================================
// ac-schedule-core/tests/reachability.test.ts —— 可达谓词 / 不可达窗
// （notify 攒批消费面）+ 读面投影 scheduleViewOf（cr-2144）
// ============================================================
import { describe, it, expect } from 'vitest';
import { isReachableAt, scheduleViewOf, scheduleWindowsOf, unreachableWindowAt, type ScheduleEvent } from '../src/index.ts';

const TZ = 'Asia/Shanghai';
const iso = (s: string): number => new Date(s).getTime();
const ev = (o: Partial<ScheduleEvent>): ScheduleEvent =>
  ({ id: 'x', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: true, expectReachable: true, ...o });

describe('可达谓词（notify 攒批消费）', () => {
  const windows = scheduleWindowsOf([
    ev({ id: 'fly', from: '2026-11-27', until: '2026-11-28', expectReachable: false }),
    ev({ id: 'rest', from: '2026-11-28', until: '2026-11-30', expectReachable: false }),
    ev({ id: 'work', from: '2026-11-29', until: '2026-11-29' }), // 重叠的可达声明不抵消不可达窗
  ], TZ);

  it('expectReachable=false 窗内不可达；窗外可达；重叠多窗取 until 最晚作恢复点', () => {
    expect(isReachableAt(windows, iso('2026-11-26T12:00:00+08:00'))).toBe(true);
    expect(isReachableAt(windows, iso('2026-11-27T12:00:00+08:00'))).toBe(false);
    expect(isReachableAt(windows, iso('2026-11-29T12:00:00+08:00'))).toBe(false);
    expect(isReachableAt(windows, iso('2026-12-01T00:00:00+08:00'))).toBe(true);
    expect(unreachableWindowAt(windows, iso('2026-11-27T12:00:00+08:00'))?.event.id).toBe('fly');
    expect(unreachableWindowAt(windows, iso('2026-11-28T12:00:00+08:00'))?.event.id).toBe('rest'); // 两窗同含 → until 最晚
    expect(unreachableWindowAt(windows, iso('2026-11-26T12:00:00+08:00'))).toBeUndefined();
  });

  it('scheduleViewOf：事件带解析窗 / ongoing / 人读句；gates 三谓词同刻求值', () => {
    const v = scheduleViewOf(windows, iso('2026-11-27T12:00:00+08:00'));
    expect(v.now).toBe(iso('2026-11-27T12:00:00+08:00'));
    expect(v.gates).toEqual({ available: true, busy: false, reachable: false });
    expect(v.events.map((e) => [e.id, e.ongoing])).toEqual([['fly', true], ['rest', false], ['work', false]]);
    expect(v.events[0]).toMatchObject({ fromMs: iso('2026-11-27T00:00:00+08:00'), untilMs: iso('2026-11-29T00:00:00+08:00') - 1, summary: '差旅 2026-11-27~2026-11-28（机器开·人不可达）' });
    expect(scheduleViewOf(windows, iso('2026-12-01T00:00:00+08:00')).gates).toEqual({ available: false, busy: false, reachable: true });
  });
});
