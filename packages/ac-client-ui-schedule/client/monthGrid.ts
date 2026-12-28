// ============================================================
// ac-client-ui-schedule/client/monthGrid.ts —— 月历网格纯函数
//
// 日历格 = 周一起始的 6×7（42 格，与 kit DatePicker 同口径）；日键按浏览器本地
// 时区（用户所在机器）——日程窗 fromMs / untilMs 是绝对时刻，跨 tz 事件照样
// 落对格。零 vue 依赖——单测直验。
// ============================================================
import type { ScheduleViewItem } from 'ac-schedule-core';

export interface DayCell {
  /** 本地日键 YYYY-MM-DD */
  key: string;
  day: number;
  inMonth: boolean;
  today: boolean;
  /** 本地日起止（epoch ms，两端含）——事件重叠判定用 */
  startMs: number;
  endMs: number;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** 本地日键 */
export function dayKeyOf(ms: number): string {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/** 月份平移（month 0-11；跨年回绕） */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const m = month + delta;
  return { year: year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 };
}

/** 42 格月历（month 0-11）；todayMs 缺省 = Date.now() */
export function monthCells(year: number, month: number, todayMs = Date.now()): DayCell[] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7; // 周一=0 … 周日=6
  const start = new Date(year, month, 1 - lead);
  const todayKey = dayKeyOf(todayMs);
  const cells: DayCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const startMs = d.getTime();
    cells.push({
      key: dayKeyOf(startMs),
      day: d.getDate(),
      inMonth: d.getMonth() === month,
      today: dayKeyOf(startMs) === todayKey,
      startMs,
      endMs: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1,
    });
  }
  return cells;
}

/** 与 [a, b] 相交的事件（fromMs 升序——格内 chip / 清单行同序） */
function overlapping(events: ScheduleViewItem[], a: number, b: number): ScheduleViewItem[] {
  return events.filter((e) => e.fromMs <= b && e.untilMs >= a).sort((x, y) => x.fromMs - y.fromMs);
}

/** 落在某格的事件（多日事件逐格出现） */
export function eventsOnDay(events: ScheduleViewItem[], cell: DayCell): ScheduleViewItem[] {
  return overlapping(events, cell.startMs, cell.endMs);
}

/** 与所示月任一格相交的事件（月格含相邻月补位日——按整张 42 格取） */
export function eventsInMonth(events: ScheduleViewItem[], cells: DayCell[]): ScheduleViewItem[] {
  return overlapping(events, cells[0]!.startMs, cells[cells.length - 1]!.endMs);
}
