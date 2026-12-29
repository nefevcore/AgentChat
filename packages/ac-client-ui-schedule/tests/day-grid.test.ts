// ============================================================
// ac-client-ui-schedule/tests/day-grid.test.ts —— 日视图几何纯函数：
// 日 range / 日平移 / 标题；时间块 = 交集裁剪 + 占当日比例落位 + 全天段 + 泳道
// ============================================================
import { describe, it, expect } from 'vitest';
import type { ScheduleViewItem } from 'ac-schedule-core';
import { dayBlocks, dayRangeOf, dayTitleOf, shiftDay } from '../client/dayGrid.ts';
import { dayKeyOf } from '../client/monthGrid.ts';

const ev = (id: string, fromMs: number, untilMs: number): ScheduleViewItem =>
  ({ id, kind: 'travel', from: '', until: '', expectOnline: true, expectReachable: true, fromMs, untilMs, ongoing: false, kindLabel: '差旅', summary: '' });
const at = (y: number, m: number, d: number, h = 0, min = 0): number => new Date(y, m, d, h, min).getTime();
const startOf = (y: number, m: number, d: number): number => new Date(y, m, d).getTime();
const endOf = (y: number, m: number, d: number): number => new Date(y, m, d + 1).getTime() - 1;

describe('dayRangeOf / shiftDay / dayTitleOf', () => {
  it('range = 本地零点 … 23:59:59.999（入参带时刻也归到当日）；跨月 / 跨年平移', () => {
    expect(dayRangeOf(at(2026, 11, 28, 10, 30))).toEqual({ startMs: startOf(2026, 11, 28), endMs: endOf(2026, 11, 28) });
    expect(dayKeyOf(shiftDay(startOf(2026, 11, 31), 1))).toBe('2027-01-01');
    expect(dayKeyOf(shiftDay(startOf(2026, 0, 1), -1))).toBe('2025-12-31');
  });

  it('标题 = M月D日 + 周X', () => {
    expect(dayTitleOf(startOf(2026, 11, 28))).toEqual({ date: '12月28日', weekday: '周一' });
    expect(dayTitleOf(startOf(2026, 11, 27))).toEqual({ date: '12月27日', weekday: '周日' });
  });
});

describe('dayBlocks', () => {
  const r = dayRangeOf(startOf(2026, 11, 28));

  it('当日定时窗 → 按交集裁剪、占当日比例落位；整日键窗 = 全天段；fromMs 升序', () => {
    const a = ev('a', at(2026, 11, 28, 10), at(2026, 11, 28, 20));
    const b = ev('b', startOf(2026, 11, 28), endOf(2026, 11, 28));
    const out = dayBlocks([b, a], r);
    // fromMs 升序：整日键窗（00:00 起）在前
    expect(out.map((x) => [x.event.id, x.allDay, x.lane, x.lanes])).toEqual([['b', true, 0, 1], ['a', false, 0, 1]]);
    expect(out[0]!.top).toBe(0);
    expect(out[1]!.fromMs).toBe(at(2026, 11, 28, 10));
    expect(out[1]!.untilMs).toBe(at(2026, 11, 28, 20));
    expect(out[1]!.top).toBeCloseTo(10 / 24, 6);
    expect(out[1]!.height).toBeCloseTo(10 / 24, 3);
  });

  it('多日窗：中间日 = 全天；首日从窗起到日末；末日从日初到窗止', () => {
    const m = ev('m', at(2026, 11, 27, 18), at(2026, 11, 29, 12)); // 12-27 18:00 → 12-29 12:00
    expect(dayBlocks([m], dayRangeOf(startOf(2026, 11, 28)))[0]).toMatchObject({ allDay: true, fromMs: startOf(2026, 11, 28), untilMs: endOf(2026, 11, 28) });
    const first = dayBlocks([m], dayRangeOf(startOf(2026, 11, 27)))[0]!;
    expect(first).toMatchObject({ allDay: false, fromMs: at(2026, 11, 27, 18), untilMs: endOf(2026, 11, 27) });
    expect(first.top).toBeCloseTo(18 / 24, 6);
    expect(first.height).toBeCloseTo(6 / 24, 3);
    const last = dayBlocks([m], dayRangeOf(startOf(2026, 11, 29)))[0]!;
    expect(last).toMatchObject({ allDay: false, fromMs: startOf(2026, 11, 29), untilMs: at(2026, 11, 29, 12) });
  });

  it('重叠窗贪心分泳道（末尾 ≤ 起点的泳道可复用）；泳道数当日统一', () => {
    const a = ev('a', at(2026, 11, 28, 9), at(2026, 11, 28, 11));
    const b = ev('b', at(2026, 11, 28, 10), at(2026, 11, 28, 12));
    const c = ev('c', at(2026, 11, 28, 11), at(2026, 11, 28, 13));
    const d = ev('d', at(2026, 11, 28, 12), at(2026, 11, 28, 14));
    expect(dayBlocks([d, c, b, a], r).map((x) => [x.event.id, x.lane, x.lanes])).toEqual([['a', 0, 2], ['b', 1, 2], ['c', 0, 2], ['d', 1, 2]]);
  });

  it('不相交的窗不出现', () => {
    expect(dayBlocks([ev('x', at(2026, 11, 29, 9), at(2026, 11, 29, 10))], r)).toEqual([]);
  });
});
