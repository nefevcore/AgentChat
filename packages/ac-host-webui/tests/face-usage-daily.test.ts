// ============================================================
// face-usage-daily.test.ts —— usage/quota-daily RPC 协议：
// 委托 usage.deepSeekDaily；date 可选（YYYY-MM-DD）；usage 缺席 / 版本过旧 fail-loud
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import { registerOpsFace } from '../src/face-ops.ts';

type Handler = (params: unknown) => unknown;
const DATA_ROOT = 'sandbox/test-face-usage-daily-' + process.pid;

function collect(usage: unknown): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const ctx = { get: (k: string) => (k === 'usage' ? usage : undefined) } as unknown as Context;
  registerOpsFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, ctx, { dataRoot: DATA_ROOT });
  return handlers;
}

const RESULT = {
  timezone: 'Asia/Shanghai', generatedAt: '2026-12-30T12:00:00.000Z',
  today: { date: '2026-12-30', runs: 141, steps: 1914, inputTokens: 493861949, outputTokens: 1718307, cacheHitTokens: 485585664, cacheMissTokens: 8276285, cacheHitRate: 0.9832, costCny: 41.0635, peakRuns: 73, offPeakRuns: 68, costPeakCny: 32.4045, costOffPeakCny: 8.659 },
  yesterday: { date: '2026-12-29', runs: 266, steps: 2268, inputTokens: 311709528, outputTokens: 2218740, cacheHitTokens: 300480384, cacheMissTokens: 11229144, cacheHitRate: 0.964, costCny: 32.5763, peakRuns: 65, offPeakRuns: 201, costPeakCny: 12.9252, costOffPeakCny: 19.6511 },
};

describe('usage/quota-daily RPC', () => {
  it('委托 usage.deepSeekDaily；date 可选透传', () => {
    const calls: Array<string | undefined> = [];
    const handlers = collect({ deepSeekDaily: (date?: string) => { calls.push(date); return RESULT; } });
    expect(handlers.get('usage/quota-daily')!(undefined)).toEqual(RESULT);
    expect(handlers.get('usage/quota-daily')!({ date: '2026-12-30' })).toEqual(RESULT);
    expect(calls).toEqual([undefined, '2026-12-30']);
  });

  it('fail-loud：usage 未装配 / 版本过旧 / date 非法', () => {
    expect(() => collect(undefined).get('usage/quota-daily')!({})).toThrow(/usage 服务未装配/);
    expect(() => collect({}).get('usage/quota-daily')!({})).toThrow(/不支持日消耗汇总/);
    const handlers = collect({ deepSeekDaily: () => RESULT });
    expect(() => handlers.get('usage/quota-daily')!({ date: '2026/12/30' })).toThrow(/YYYY-MM-DD/);
    expect(() => handlers.get('usage/quota-daily')!({ date: 42 })).toThrow(/YYYY-MM-DD/);
  });
});
