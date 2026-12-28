// ============================================================
// ac-schedule-core —— 用户日程域纯库（零 cordis 依赖）
//
// 本体 = 用户日程（可规划时间结构：事件窗 + 属性），单一全局实例
// meta/schedule.json = { version: 1, events: [...] }。from/until 天粒度
//（'YYYY-MM-DD'，until 含当日全天）或时刻粒度（'YYYY-MM-DDTHH:mm' 按
// 事件 tz 墙钟 / 带偏移 ISO 精确）；窗按事件 tz（缺省调用方默认时区）
// 解析成纪元区间。kind 是通知文案与归因标签的稳定锚，不做调度判断——
// 判断看三属性：expectOnline（机器开）/ expectReachable（人能看）。
// 消费方（timer 门禁 / timer-health 归因 / notify 降噪）各自读快照取谓词，
// 无融合层；schedule 侧不知道 timer 存在（设计正本
// docs/design/platform/schedule-domain.md）。
// 本库承载：事件校验、窗口解析、门谓词、归因重叠、人读句。
// ============================================================
import * as path from 'node:path';
import { DEFAULT_TZ, zonedWallToUtc } from 'ac-core-utils';

export const SCHEDULE_KINDS = ['travel', 'work-away', 'rest', 'offline', 'custom'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

/** kind 人读标签（事件帧 / status 回执共用） */
export const SCHEDULE_KIND_LABELS: Record<ScheduleKind, string> = {
  travel: '差旅', 'work-away': '外出办公', rest: '休息', offline: '离线', custom: '自定义',
};

export interface ScheduleEvent {
  /** 声明 id（declare 时发；同 id 再 declare = 覆盖） */
  id: string;
  /** 窗起：'YYYY-MM-DD'（当日 00:00，事件 tz）/ 'YYYY-MM-DDTHH:mm' / ISO 时刻 */
  from: string;
  /** 窗止：'YYYY-MM-DD'（含当日全天）/ 'YYYY-MM-DDTHH:mm' / ISO 时刻 */
  until: string;
  kind: ScheduleKind;
  /** 机器开（false = 预期待机/关机——busy 门语义；归因可据此解释断档） */
  expectOnline: boolean;
  /** 人能看（false = 通知降噪攒批语义） */
  expectReachable: boolean;
  /** 覆盖时区（缺省调用方默认时区） */
  tz?: string;
  /** 一句话 */
  note?: string;
}

/** 解析后的窗（纪元区间，两端含） */
export interface ScheduleWindow {
  event: ScheduleEvent;
  fromMs: number;
  untilMs: number;
}

/** meta/schedule.json 持久形态 */
export interface ScheduleFile {
  version: 1;
  events: ScheduleEvent[];
}

/** 日程文件路径（meta/ 数据层——宿主单写者） */
export function scheduleFile(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'meta', 'schedule.json');
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_DT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function isRealDay(s: string): boolean {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * 边界解析：日键 → 当日 00:00（end = 次日 00:00 − 1ms，含当日全天）；
 * 无偏移墙钟时刻 → 事件 tz；其余按 Date 解析（带偏移 ISO 精确时刻）。
 * scripts/timer-health.cjs 的独立 CJS 实现镜像本语义（脚本无 TS 模块图）。
 */
export function scheduleBoundMs(s: string, tz: string, end: boolean): number {
  if (DAY.test(s) || WALL_DT.test(s)) {
    const [y, m, d] = s.slice(0, 10).split('-').map(Number) as [number, number, number];
    if (end && DAY.test(s)) return zonedWallToUtc(y, m, d + 1, 0, 0, tz) - 1;
    const h = Number(s.slice(11, 13) || 0), mi = Number(s.slice(14, 16) || 0), sec = Number(s.slice(17, 19) || 0);
    return zonedWallToUtc(y, m, d, h, mi, tz) + sec * 1000;
  }
  return new Date(s).getTime();
}

function errAt(field: string, msg: string): never {
  throw new Error('events.' + field + ' ' + msg);
}

function validTz(tz: unknown): string | undefined {
  if (tz === undefined) return undefined;
  if (typeof tz !== 'string' || !tz.trim()) errAt('tz', '须为非空 IANA 时区串');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    errAt('tz', '非法时区: ' + tz);
  }
  return tz;
}

function validBound(field: 'from' | 'until', v: unknown): string {
  if (typeof v !== 'string' || v === '') errAt(field, "须为 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:mm' / ISO 时刻");
  if (DAY.test(v) || WALL_DT.test(v)) {
    if (!isRealDay(v)) errAt(field, '非真实日历日: ' + v);
    if (WALL_DT.test(v) && (Number(v.slice(11, 13)) > 23 || Number(v.slice(14, 16)) > 59)) errAt(field, '墙钟时刻越界: ' + v);
    return v;
  }
  if (isNaN(new Date(v).getTime())) errAt(field, "须为 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:mm' / ISO 时刻: " + v);
  return v;
}

/** 单事件静态校验（工具 declare / 盘上装载共用单源；非法 throw） */
export function validateScheduleEvent(raw: unknown): ScheduleEvent {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('event 须为对象');
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || e.id === '') errAt('id', '须为非空字符串');
  const kind = e.kind ?? 'custom';
  if (typeof kind !== 'string' || !(SCHEDULE_KINDS as readonly string[]).includes(kind)) {
    errAt('kind', '非法（' + String(kind) + '）——' + SCHEDULE_KINDS.join('/'));
  }
  const bool = (field: 'expectOnline' | 'expectReachable'): boolean => {
    const v = e[field];
    if (v === undefined) return true;
    if (typeof v !== 'boolean') errAt(field, '须为 boolean');
    return v;
  };
  if (e.note !== undefined && typeof e.note !== 'string') errAt('note', '须为字符串');
  const note = typeof e.note === 'string' ? e.note.trim() : '';
  const tz = validTz(e.tz);
  return {
    id: e.id,
    from: validBound('from', e.from),
    until: validBound('until', e.until),
    kind: kind as ScheduleKind,
    expectOnline: bool('expectOnline'),
    expectReachable: bool('expectReachable'),
    ...(tz !== undefined ? { tz } : {}),
    ...(note !== '' ? { note } : {}),
  };
}

/** 整表校验（id 唯一） */
export function validateScheduleEvents(raw: unknown): ScheduleEvent[] {
  if (!Array.isArray(raw)) throw new Error('events 须为数组');
  const out = raw.map(validateScheduleEvent);
  const ids = new Set<string>();
  for (const e of out) {
    if (ids.has(e.id)) throw new Error('events.id 重复: ' + e.id);
    ids.add(e.id);
  }
  return out;
}

/** 窗口解析（事件 tz ?? defaultTz ?? DEFAULT_TZ；from 晚于 until = 非法 throw） */
export function scheduleWindowsOf(events: ScheduleEvent[], defaultTz?: string): ScheduleWindow[] {
  return events.map((event) => {
    const tz = event.tz ?? defaultTz ?? DEFAULT_TZ;
    const fromMs = scheduleBoundMs(event.from, tz, false);
    const untilMs = scheduleBoundMs(event.until, tz, true);
    if (fromMs > untilMs) throw new Error('events[' + event.id + '] 窗序非法：from 晚于 until');
    return { event, fromMs, untilMs };
  });
}

const within = (w: ScheduleWindow, at: number): boolean => at >= w.fromMs && at <= w.untilMs;

/** available 门谓词：at 落在任一 expectOnline=true 的窗（timer gates 消费） */
export function isAvailableAt(windows: ScheduleWindow[], at: number): boolean {
  return windows.some((w) => w.event.expectOnline && within(w, at));
}

/** busy 门谓词：at 落在任一 expectOnline=false 的窗（差旅静默——其余时间照投） */
export function isBusyAt(windows: ScheduleWindow[], at: number): boolean {
  return windows.some((w) => !w.event.expectOnline && within(w, at));
}

/**
 * 不可达窗：at 落在的 expectReachable=false 窗（多窗重叠取 until 最晚——攒批
 * 的恢复点）；可达 = undefined。notify 攒批（ac-inbound-row）消费。
 */
export function unreachableWindowAt(windows: ScheduleWindow[], at: number): ScheduleWindow | undefined {
  let hit: ScheduleWindow | undefined;
  for (const w of windows) {
    if (w.event.expectReachable || !within(w, at)) continue;
    if (hit === undefined || w.untilMs > hit.untilMs) hit = w;
  }
  return hit;
}

/** 可达谓词：at 不落在任一 expectReachable=false 窗（人此刻能否看消息） */
export function isReachableAt(windows: ScheduleWindow[], at: number): boolean {
  return unreachableWindowAt(windows, at) === undefined;
}

/** [a,b] 与「机器预期关」（expectOnline=false）窗的重叠总长——归因面：断档可被日程解释的时长 */
export function awayOverlapMs(windows: ScheduleWindow[], a: number, b: number): number {
  let m = 0;
  for (const w of windows) {
    if (w.event.expectOnline) continue;
    const lo = Math.max(a, w.fromMs), hi = Math.min(b, w.untilMs);
    if (hi > lo) m += hi - lo;
  }
  return m;
}

/** 读面投影项（status 工具 / WebUI schedule/list 共用）：事件 + 解析窗毫秒 + 此刻是否进行中 + 人读句。
 *  kindLabel / summary 由服务端预渲染——WebUI 通道对本库只做 type 导入（库引 node:path，进不了浏览器 bundle）。 */
export interface ScheduleViewItem extends ScheduleEvent {
  fromMs: number;
  untilMs: number;
  ongoing: boolean;
  kindLabel: string;
  summary: string;
}

/** 读面投影：此刻门禁效果三谓词 + 事件清单（timer 门 / 归因 / notify 攒批 / WebUI 同一口径） */
export interface ScheduleView {
  now: number;
  events: ScheduleViewItem[];
  gates: { available: boolean; busy: boolean; reachable: boolean };
}

export function scheduleViewOf(windows: ScheduleWindow[], now: number): ScheduleView {
  return {
    now,
    events: windows.map((w) => ({ ...w.event, fromMs: w.fromMs, untilMs: w.untilMs, ongoing: within(w, now), kindLabel: SCHEDULE_KIND_LABELS[w.event.kind], summary: describeScheduleEvent(w.event) })),
    gates: { available: isAvailableAt(windows, now), busy: isBusyAt(windows, now), reachable: isReachableAt(windows, now) },
  };
}

/** 人读句（status 回执 / 事件帧共用）：「差旅 2026-11-27~2026-11-30 在呼市（机器关·人不可达）」 */
export function describeScheduleEvent(e: ScheduleEvent): string {
  const attrs = (e.expectOnline ? '机器开' : '机器关') + '·' + (e.expectReachable ? '人可达' : '人不可达');
  return SCHEDULE_KIND_LABELS[e.kind] + ' ' + e.from + '~' + e.until
    + (e.note !== undefined ? ' ' + e.note : '')
    + '（' + attrs + (e.tz !== undefined ? '，' + e.tz : '') + '）';
}
