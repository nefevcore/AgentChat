// ============================================================
// client/dayGrid.ts —— 日视图（下钻单日）几何纯函数：零 vue 依赖——单测直验
//
// 日视图 = 全天段（覆盖整日的窗：多日事项的中间日 / 整日键声明的窗）+ 24 小时
// 时间轴（窗按与当日的交集裁剪，以「占当日比例」落位——行高变不用重算；重叠窗
// 贪心分泳道横排，泳道数当日统一）。只做几何，不解释事件（颜色 / 文案归面板）。
// ============================================================
import type { ScheduleViewItem } from 'ac-schedule-core';
import { WEEKDAY_NAMES } from './monthGrid.ts';

export interface DayRange {
  startMs: number;
  endMs: number;
}

/** 本地日 range（startMs = 零点；endMs = 23:59:59.999）——用日算术而非 +86400000（DST 日 ≠ 24h） */
export function dayRangeOf(ms: number): DayRange {
  const d = new Date(ms);
  const startMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { startMs, endMs: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1 };
}

/** 日平移（跨月 / 跨年由 Date 日算术回绕） */
export function shiftDay(ms: number, delta: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta).getTime();
}

/** 日标题：12月28日 / 周一 */
export function dayTitleOf(ms: number): { date: string; weekday: string } {
  const d = new Date(ms);
  return { date: d.getMonth() + 1 + '月' + d.getDate() + '日', weekday: '周' + WEEKDAY_NAMES[d.getDay()] };
}

export interface DayBlock {
  event: ScheduleViewItem;
  /** 与当日交集裁剪后的起止（epoch ms） */
  fromMs: number;
  untilMs: number;
  /** 覆盖整日 → 进全天段，不进时间轴 */
  allDay: boolean;
  /** 时间轴泳道（全天块恒 0） */
  lane: number;
  /** 当日泳道总数（横向占比分母；全天块按 1） */
  lanes: number;
  /** 占当日起点的比例（0–1）/ 高度比例 */
  top: number;
  height: number;
}

/** 当日时间块（fromMs 升序；重叠窗贪心分泳道：放进首个「末尾 ≤ 本块起点」的泳道） */
export function dayBlocks(events: ScheduleViewItem[], range: DayRange): DayBlock[] {
  const span = range.endMs + 1 - range.startMs;
  const hits = events
    .filter((e) => e.fromMs <= range.endMs && e.untilMs >= range.startMs)
    .sort((x, y) => x.fromMs - y.fromMs || y.untilMs - x.untilMs);
  const laneEnds: number[] = [];
  const out: DayBlock[] = [];
  for (const e of hits) {
    const fromMs = Math.max(e.fromMs, range.startMs);
    const untilMs = Math.min(e.untilMs, range.endMs);
    const allDay = fromMs === range.startMs && untilMs === range.endMs;
    let lane = 0;
    if (!allDay) {
      lane = laneEnds.findIndex((end) => end <= fromMs);
      if (lane < 0) {
        lane = laneEnds.length;
        laneEnds.push(0);
      }
      laneEnds[lane] = untilMs;
    }
    out.push({ event: e, fromMs, untilMs, allDay, lane, lanes: 0, top: (fromMs - range.startMs) / span, height: (untilMs - fromMs + 1) / span });
  }
  const lanes = Math.max(1, laneEnds.length);
  for (const b of out) b.lanes = lanes;
  return out;
}
