// ============================================================
// ac-schedule-core 单测：事件校验 / 窗口解析（日键·墙钟·ISO·tz）/ 门谓词 / 归因重叠
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  awayOverlapMs, describeScheduleEvent, isAvailableAt, isBusyAt, scheduleFile, scheduleWindowsOf,
  validateScheduleEvent, validateScheduleEvents,
} from '../src/index.ts';

const TZ = 'Asia/Shanghai';
const iso = (s: string): number => new Date(s).getTime();

describe('validateScheduleEvent', () => {
  it('全字段往返；可选字段缺省：kind=custom、三属性 true、空白 note 不落', () => {
    expect(validateScheduleEvent({ id: 's1', from: '2026-11-27', until: '2026-11-30' })).toEqual({
      id: 's1', from: '2026-11-27', until: '2026-11-30', kind: 'custom', expectOnline: true, expectReachable: true,
    });
    expect(validateScheduleEvent({ id: 's2', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, note: '  ' }))
      .toEqual({ id: 's2', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, expectReachable: true });
  });
  it('非法：空 id / 非真实日 / 非法 kind / 非布尔属性 / 非法时区 / 不可解析边界 / 墙钟越界', () => {
    const base = { from: '2026-11-27', until: '2026-11-30' };
    expect(() => validateScheduleEvent({ id: '', ...base })).toThrow(/events\.id/);
    expect(() => validateScheduleEvent({ id: 'a', from: '2026-02-30', until: '2026-03-01' })).toThrow(/非真实日历日/);
    expect(() => validateScheduleEvent({ id: 'a', ...base, kind: 'trip' })).toThrow(/travel\/work-away/);
    expect(() => validateScheduleEvent({ id: 'a', ...base, expectOnline: 'no' })).toThrow(/expectOnline/);
    expect(() => validateScheduleEvent({ id: 'a', ...base, tz: 'Mars/Olympus' })).toThrow(/时区/);
    expect(() => validateScheduleEvent({ id: 'a', from: 'next monday', until: '2026-11-30' })).toThrow(/events\.from/);
    expect(() => validateScheduleEvent({ id: 'a', from: '2026-11-27T25:00', until: '2026-11-30' })).toThrow(/越界/);
  });
  it('整表校验：id 重复拒；非数组拒', () => {
    const a = { id: 'x', from: '2026-11-27', until: '2026-11-28' };
    expect(() => validateScheduleEvents([a, { ...a, from: '2026-11-29' }])).toThrow(/重复/);
    expect(() => validateScheduleEvents({})).toThrow(/数组/);
  });
});

describe('scheduleWindowsOf（窗口解析）', () => {
  it('日键：from 当日 00:00、until 含当日全天（tz 墙钟）；同日事件合法', () => {
    const [w] = scheduleWindowsOf([validateScheduleEvent({ id: 'a', from: '2026-11-27', until: '2026-11-30' })], TZ);
    expect(w!.fromMs).toBe(iso('2026-11-27T00:00:00+08:00'));
    expect(w!.untilMs).toBe(iso('2026-11-30T23:59:59.999+08:00'));
    const [same] = scheduleWindowsOf([validateScheduleEvent({ id: 'b', from: '2026-11-27', until: '2026-11-27' })], TZ);
    expect(same!.untilMs).toBeGreaterThan(same!.fromMs);
  });
  it('无偏移墙钟时刻按事件 tz（缺省调用方默认）；带偏移 ISO 精确；事件 tz 覆盖默认', () => {
    const [w1] = scheduleWindowsOf([validateScheduleEvent({ id: 'a', from: '2026-11-27T09:00', until: '2026-11-27T10:30:15' })], TZ);
    expect(w1!.fromMs).toBe(iso('2026-11-27T09:00:00+08:00'));
    expect(w1!.untilMs).toBe(iso('2026-11-27T10:30:15+08:00'));
    const [w2] = scheduleWindowsOf([validateScheduleEvent({ id: 'a', from: '2026-11-27T00:00', until: '2026-11-28', tz: 'UTC' })], TZ);
    expect(w2!.fromMs).toBe(iso('2026-11-27T00:00:00Z'));
    expect(w2!.untilMs).toBe(iso('2026-11-28T23:59:59.999Z'));
    const [w3] = scheduleWindowsOf([validateScheduleEvent({ id: 'a', from: '2026-11-27T01:00:00Z', until: '2026-11-27T02:00:00Z' })], TZ);
    expect(w3!.fromMs).toBe(iso('2026-11-27T01:00:00Z'));
  });
  it('窗序：from 晚于 until 拒（时刻粒度）；无事件 = 空窗', () => {
    expect(() => scheduleWindowsOf([validateScheduleEvent({ id: 'a', from: '2026-11-27T10:00', until: '2026-11-27T09:00' })], TZ)).toThrow(/窗序/);
    expect(scheduleWindowsOf([], TZ)).toEqual([]);
  });
});

describe('门谓词 / 归因重叠', () => {
  const win = scheduleWindowsOf(validateScheduleEvents([
    { id: 't', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, expectReachable: false },
    { id: 'w', from: '2026-11-28', until: '2026-11-29', kind: 'work-away', expectOnline: true, expectReachable: false },
  ]), TZ);
  it('isAvailableAt = 任一 expectOnline=true 窗；isBusyAt = 任一 expectOnline=false 窗（重叠窗各自独立取值）', () => {
    expect(isAvailableAt(win, iso('2026-11-27T12:00:00+08:00'))).toBe(false);
    expect(isAvailableAt(win, iso('2026-11-28T12:00:00+08:00'))).toBe(true); // work-away 窗内（与 travel 重叠）
    expect(isBusyAt(win, iso('2026-11-28T12:00:00+08:00'))).toBe(true); // 同时在 travel 窗内
    expect(isBusyAt(win, iso('2026-12-01T00:00:00+08:00'))).toBe(false);
    expect(isAvailableAt(win, iso('2026-12-01T00:00:00+08:00'))).toBe(false);
    expect(isBusyAt(win, iso('2026-11-30T23:59:59.999+08:00'))).toBe(true); // until 含端
  });
  it('awayOverlapMs 只计 expectOnline=false 窗与 [a,b] 的重叠', () => {
    const a = iso('2026-11-26T12:00:00+08:00'), b = iso('2026-11-28T12:00:00+08:00');
    expect(awayOverlapMs(win, a, b)).toBe(36 * 3600e3);
    expect(awayOverlapMs(win, iso('2026-12-02T00:00:00+08:00'), iso('2026-12-03T00:00:00+08:00'))).toBe(0);
  });
});

describe('describeScheduleEvent / scheduleFile', () => {
  it('人读句带 kind 标签、窗、note、三属性；路径落 meta/schedule.json', () => {
    const e = validateScheduleEvent({ id: 'a', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, expectReachable: false, note: '在呼市' });
    expect(describeScheduleEvent(e)).toBe('差旅 2026-11-27~2026-11-30 在呼市（机器关·人不可达）');
    expect(describeScheduleEvent({ ...e, tz: 'UTC', note: undefined })).toBe('差旅 2026-11-27~2026-11-30（机器关·人不可达，UTC）');
    expect(scheduleFile('/x/root')).toMatch(/meta[\\/]schedule\.json$/);
  });
});
