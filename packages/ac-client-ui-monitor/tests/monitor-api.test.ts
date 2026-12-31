// ============================================================
// monitor-api.test.ts —— 监控数据面格式化纯函数
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  STATUS_LABEL, STATUS_BADGE_CLASS, KIND_LABEL,
  ALERT_SEVERITY_LABEL, ALERT_SEVERITY_BADGE_CLASS, ALERT_ORIGIN_LABEL, ALERT_KIND_LABEL, ALERT_EXIT_LABEL,
  canRestartItem, fetchMonitorAlerts, fetchMonitorSnapshot, fmtAge, fmtCounts, fmtCpu, fmtDetailValue, fmtMemory,
  fmtTime, fmtUptime, restartMonitorTarget, topCounts, totalMemoryMb,
  type MonitorItem,
} from '../client/monitorApi.ts';

describe('monitorApi 格式化', () => {
  it('fmtUptime：秒 / 分 / 时 / 天；缺省与负数 → —', () => {
    expect(fmtUptime(45_000)).toBe('45s');
    expect(fmtUptime(125_000)).toBe('2m 5s');
    expect(fmtUptime(3_720_000)).toBe('1h 2m');
    expect(fmtUptime(90_000_000)).toBe('1d 1h');
    expect(fmtUptime(undefined)).toBe('—');
    expect(fmtUptime(-1)).toBe('—');
  });

  it('fmtMemory：MB / GB；缺省 → —', () => {
    expect(fmtMemory(42.54)).toBe('42.5 MB');
    expect(fmtMemory(2048)).toBe('2.0 GB');
    expect(fmtMemory(undefined)).toBe('—');
  });

  it('fmtCpu / fmtAge / fmtDetailValue', () => {
    expect(fmtCpu(12.34)).toBe('12.3%');
    expect(fmtCpu(undefined)).toBe('—');
    expect(fmtAge(500)).toBe('500ms');
    expect(fmtAge(3_000)).toBe('3s');
    expect(fmtAge(120_000)).toBe('2m');
    expect(fmtAge(undefined)).toBe('—');
    expect(fmtDetailValue('x')).toBe('x');
    expect(fmtDetailValue(3)).toBe('3');
    expect(fmtDetailValue(false)).toBe('false');
    expect(fmtDetailValue(null)).toBe('—');
    expect(fmtDetailValue({ a: 1 })).toBe('{"a":1}');
  });

  it('fmtTime：本地时刻（空 / 非日期 → —）', () => {
    const t = new Date(2026, 11, 28, 9, 5, 7).getTime();
    expect(fmtTime(t)).toBe('09:05:07');
    expect(fmtTime(new Date(t).toISOString())).toBe('09:05:07');
    expect(fmtTime(undefined)).toBe('—');
    expect(fmtTime('not-a-date')).toBe('—');
  });

  it('totalMemoryMb：按 kind 汇总 rssMb；无数据 → undefined', () => {
    const item = (kind: MonitorItem['kind'], rssMb?: number): MonitorItem => ({
      id: kind, kind, label: kind, status: 'up', ...(rssMb !== undefined ? { memory: { rssMb } } : {}),
    });
    expect(totalMemoryMb([item('host', 100), item('shell', 20.5), item('shell', 30), item('service')], ['shell'])).toBe(50.5);
    expect(totalMemoryMb([item('host')], ['host'])).toBeUndefined();
  });

  it('状态 / 种类词表自洽', () => {
    expect(Object.keys(STATUS_LABEL).sort()).toEqual(['degraded', 'down', 'off', 'up']);
    expect(Object.keys(STATUS_BADGE_CLASS).sort()).toEqual(['degraded', 'down', 'off', 'up']);
    expect(STATUS_BADGE_CLASS.up).toBe('ok');
    expect(STATUS_BADGE_CLASS.down).toBe('err');
    expect(Object.keys(KIND_LABEL).sort()).toEqual(['host', 'service', 'shell', 'system']);
  });

  it('fetchMonitorSnapshot：调用 monitor/snapshot', async () => {
    const calls: string[] = [];
    const rpc = { call: async <T>(m: string) => { calls.push(m); return {} as T; } };
    await fetchMonitorSnapshot(rpc);
    expect(calls).toEqual(['monitor/snapshot']);
  });

  it('canRestartItem：host / 常规 shell 可重启；system / service / 拉起中壳不可', () => {
    const item = (kind: MonitorItem['kind'], detail?: Record<string, unknown>) => ({ kind, detail });
    expect(canRestartItem(item('host'))).toBe(true);
    expect(canRestartItem(item('shell'))).toBe(true);
    expect(canRestartItem(item('shell', { probe: 'ok' }))).toBe(true);
    expect(canRestartItem(item('shell', { phase: 'spawning' }))).toBe(false);
    expect(canRestartItem(item('system'))).toBe(false);
    expect(canRestartItem(item('service'))).toBe(false);
  });

  it('restartMonitorTarget：调用 monitor/restart 并透传 target', async () => {
    const calls: Array<[string, unknown]> = [];
    const rpc = { call: async <T>(m: string, p?: Record<string, unknown>) => { calls.push([m, p]); return { accepted: true, target: 'shell:alpha' } as T; } };
    const res = await restartMonitorTarget(rpc, 'shell:alpha');
    expect(calls).toEqual([['monitor/restart', { target: 'shell:alpha' }]]);
    expect(res.accepted).toBe(true);
  });

  it('fetchMonitorAlerts：调用 monitor/alerts（只读统计）', async () => {
    const calls: string[] = [];
    const rpc = { call: async <T>(m: string) => { calls.push(m); return { available: true } as T; } };
    await fetchMonitorAlerts(rpc);
    expect(calls).toEqual(['monitor/alerts']);
  });

  it('topCounts / fmtCounts：降序前 N 项 + 中文词表；空 → [] / —', () => {
    expect(topCounts({ a: 1, b: 3, c: 2 }, 2)).toEqual([{ key: 'b', count: 3 }, { key: 'c', count: 2 }]);
    expect(topCounts(undefined)).toEqual([]);
    expect(topCounts({ zero: 0 })).toEqual([]);
    expect(fmtCounts({ upstream: 3, platform: 1 }, ALERT_ORIGIN_LABEL)).toBe('上游 3 · 平台 1');
    expect(fmtCounts(undefined)).toBe('—');
    expect(fmtCounts({ info: 2 }, ALERT_SEVERITY_LABEL)).toBe('仅记账 2');
    expect(fmtCounts({ 'zai-coding-cn': 2 })).toBe('zai-coding-cn 2');
  });

  it('告警词表：三档严重度 / 三归属 / 六类 / 四出口', () => {
    expect(Object.keys(ALERT_SEVERITY_LABEL).sort()).toEqual(['actionable', 'info', 'warn']);
    expect(Object.keys(ALERT_SEVERITY_BADGE_CLASS).sort()).toEqual(['actionable', 'info', 'warn']);
    expect(Object.keys(ALERT_ORIGIN_LABEL).sort()).toEqual(['account', 'platform', 'unknown', 'upstream']);
    expect(Object.keys(ALERT_KIND_LABEL).sort()).toEqual(['auth', 'quota', 'rate-limit', 'run-error', 'shell-crash', 'timer-health']);
    expect(Object.keys(ALERT_EXIT_LABEL).sort()).toEqual(['escalate', 'judge-digest', 'operator', 'silent']);
  });
});
