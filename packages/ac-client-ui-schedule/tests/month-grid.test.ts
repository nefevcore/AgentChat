// ============================================================
// ac-client-ui-schedule/tests/month-grid.test.ts —— 月历网格纯函数：
// 42 格周一起始 / 补位日 / 今天标记 / 每格黄历 / 事件落格（多日事件逐格）/ 月内
// 事件 / 月份平移跨年回绕
// ============================================================
import { describe, it, expect } from 'vitest';
import type { ScheduleViewItem } from 'ac-schedule-core';
import { dayKeyOf, eventsInMonth, eventsOnDay, monthCells, shiftMonth } from '../client/monthGrid.ts';

const item = (id: string, fromMs: number, untilMs: number): ScheduleViewItem =>
  ({ id, kind: 'travel', from: '', until: '', expectOnline: true, expectReachable: true, fromMs, untilMs, ongoing: false, kindLabel: '差旅', summary: '' });
const day = (y: number, m: number, d: number, h = 12): number => new Date(y, m, d, h).getTime();
const startOf = (y: number, m: number, d: number): number => new Date(y, m, d).getTime();
const endOf = (y: number, m: number, d: number): number => new Date(y, m, d + 1).getTime() - 1;

describe('monthCells', () => {
  it('42 格、周一起始、首格 = 本月 1 号所在周的周一；补位日 is-out；今天标记', () => {
    const cells = monthCells(2026, 11, day(2026, 11, 29)); // 2026-12（12-01 是周二）
    expect(cells).toHaveLength(42);
    expect(new Date(cells[0]!.startMs).getDay()).toBe(1);
    expect(cells[0]!.key).toBe('2026-11-30');
    expect(cells[1]!.key).toBe('2026-12-01');
    expect(cells[1]!.inMonth).toBe(true);
    expect(cells[0]!.inMonth).toBe(false);
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
    expect(cells.find((c) => c.today)?.key).toBe('2026-12-29');
    expect(cells[1]!.endMs).toBe(endOf(2026, 11, 1));
    expect(cells[1]!.startMs).toBe(startOf(2026, 11, 1));
  });

  it('每格附黄历（lunar.ts 同口径）：初一 = 月名、节气 / 节日优先', () => {
    const cells = monthCells(2026, 11, day(2026, 11, 29));
    const byKey = Object.fromEntries(cells.map((c) => [c.key, c]));
    expect(cells.every((c) => c.almanac !== null)).toBe(true);
    expect(byKey['2026-12-09']!.almanac).toMatchObject({ label: '十一月', kind: 'month' });
    expect(byKey['2026-12-22']!.almanac).toMatchObject({ label: '冬至', kind: 'term' });
    expect(byKey['2026-12-25']!.almanac).toMatchObject({ label: '圣诞节', kind: 'festival' });
    expect(byKey['2026-12-28']!.almanac).toMatchObject({ label: '二十', lunar: '十一月二十' });
    expect(byKey['2026-12-29']!.almanac).toMatchObject({ label: '廿一', lunar: '十一月廿一' });
  });

  it('shiftMonth：跨年回绕', () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
    expect(shiftMonth(2026, 5, 0)).toEqual({ year: 2026, month: 5 });
  });
});

describe('eventsOnDay / eventsInMonth', () => {
  const cells = monthCells(2026, 11, day(2026, 11, 15));
  const a = item('a', day(2026, 11, 5), endOf(2026, 11, 7)); // 12-05 ~ 12-07 三天
  const b = item('b', day(2026, 11, 5, 18), day(2026, 11, 5, 19)); // 同日一段
  const c = item('c', day(2027, 0, 20), day(2027, 0, 20)); // 次年 1-20——42 格（至 1-10）之外
  const byKey = Object.fromEntries(cells.map((c) => [c.key, c]));

  it('多日事件逐格出现；同格多事件按 fromMs 升序；不相交不出现', () => {
    expect(eventsOnDay([a, b, c], byKey['2026-12-05']!).map((e) => e.id)).toEqual(['a', 'b']);
    expect(eventsOnDay([a, b, c], byKey['2026-12-06']!).map((e) => e.id)).toEqual(['a']);
    expect(eventsOnDay([a, b, c], byKey['2026-12-07']!).map((e) => e.id)).toEqual(['a']);
    expect(eventsOnDay([a, b, c], byKey['2026-12-08']!)).toEqual([]);
  });

  it('eventsInMonth：与 42 格整体相交的事件（含相邻月补位日上的事件）', () => {
    expect(eventsInMonth([a, b, c], cells).map((e) => e.id)).toEqual(['a', 'b']);
    expect(eventsInMonth([item('edge', day(2026, 10, 30), day(2026, 10, 30))], cells).map((e) => e.id)).toEqual(['edge']); // 11-30 补位格
  });

  it('dayKeyOf 本地日键', () => {
    expect(dayKeyOf(day(2026, 0, 5, 0))).toBe('2026-01-05');
  });
});
