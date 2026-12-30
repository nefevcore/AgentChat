// ============================================================
// ac-client-ui-quota/tests/quota-api.test.ts —— 数据面 + 视图模型判读
// · fetchQuota：RPC 方法名 / provider 参数透传
// · 状态档：三态文档 → ok / warn / err / dim（阈值与 admin 巡检同口径）
// · 文案：重置时刻（当日只报时分）/ 倒计时 / 余额币种
// ============================================================
import { describe, it, expect } from 'vitest';
import { fetchQuota, fetchQuotaDaily, fmtBalance, fmtCny, fmtCountdown, fmtPctChange, fmtReset, fmtTokens, levelOfDoc, levelOfRemaining, windowLabel } from '../client/quotaApi.ts';
import type { QuotaDoc, QuotaWindow } from 'ac-quota';

const win = (over: Partial<QuotaWindow>): QuotaWindow => ({ name: 'weekly', seconds: 604800, usedPct: 0, remainingPct: 100, resetsAt: null, exhausted: false, ...over });
const doc = (over: Partial<QuotaDoc>): QuotaDoc => ({ provider: 'zhipu', account: 'a', plan: null, kind: 'quota', status: 'live', error: null, retrievedAt: '2026-12-23T02:00:00.000Z', balances: [], windows: [], details: {}, ...over });

describe('fetchQuota', () => {
  it('调 quota/check；provider 有值才带参', async () => {
    const calls: Array<[string, unknown]> = [];
    const rpc = { call: async <T>(m: string, p?: Record<string, unknown>) => { calls.push([m, p]); return { checkedAt: '', results: [], skipped: [] } as T; } };
    await fetchQuota(rpc);
    await fetchQuota(rpc, 'deepseek');
    expect(calls).toEqual([['quota/check', undefined], ['quota/check', { provider: 'deepseek' }]]);
  });

  it('fetchQuotaDaily 调 usage/quota-daily；date 有值才带参', async () => {
    const calls: Array<[string, unknown]> = [];
    const rpc = { call: async <T>(m: string, p?: Record<string, unknown>) => { calls.push([m, p]); return {} as T; } };
    await fetchQuotaDaily(rpc);
    await fetchQuotaDaily(rpc, '2026-12-30');
    expect(calls).toEqual([['usage/quota-daily', undefined], ['usage/quota-daily', { date: '2026-12-30' }]]);
  });
});

describe('日消耗格式化', () => {
  it('金额 / token 缩写 / 环比变化', () => {
    expect(fmtCny(41.0635)).toBe('¥41.06');
    expect(fmtTokens(495_580_256)).toBe('495.6M');
    expect(fmtTokens(1_200_000_000)).toBe('1.20B');
    expect(fmtTokens(2500)).toBe('2.5K');
    expect(fmtTokens(999)).toBe('999');
    expect(fmtPctChange(41.0635, 32.5763)).toBe('+26%');
    expect(fmtPctChange(10, 20)).toBe('-50%');
    expect(fmtPctChange(10, 0)).toBe('—');
  });
});

describe('状态档判读', () => {
  it('窗口档：用尽 / ≤10 err；≤20 warn；其余 ok', () => {
    expect(levelOfRemaining(0, true)).toBe('err');
    expect(levelOfRemaining(10, false)).toBe('err');
    expect(levelOfRemaining(10.1, false)).toBe('warn');
    expect(levelOfRemaining(20, false)).toBe('warn');
    expect(levelOfRemaining(20.1, false)).toBe('ok');
  });

  it('文档档：error → err；unavailable → dim；live 取最差窗口；余额类 live 恒 ok', () => {
    expect(levelOfDoc(doc({ status: 'error', error: 'HTTP 500' }))).toBe('err');
    expect(levelOfDoc(doc({ status: 'unavailable', error: 'limits 为空' }))).toBe('dim');
    expect(levelOfDoc(doc({ windows: [win({ remainingPct: 72 }), win({ remainingPct: 15 })] }))).toBe('warn');
    expect(levelOfDoc(doc({ windows: [win({ remainingPct: 72 }), win({ remainingPct: 0, exhausted: true })] }))).toBe('err');
    expect(levelOfDoc(doc({ kind: 'balance', balances: [{ currency: 'CNY', amount: 966 }] }))).toBe('ok');
  });
});

describe('文案', () => {
  // 2026-12-23 10:00 本地（UTC+8）= 02:00Z；用例用本地时间构造避免时区耦合
  const now = new Date(2026, 11, 23, 10, 0, 0).getTime();
  const iso = (d: Date) => d.toISOString();

  it('重置时刻：当日只报 HH:mm，跨日报 MM-DD HH:mm；空 → 空', () => {
    expect(fmtReset(iso(new Date(2026, 11, 23, 18, 58)), now)).toBe('18:58');
    expect(fmtReset(iso(new Date(2026, 11, 28, 18, 58)), now)).toBe('12-28 18:58');
    expect(fmtReset(null, now)).toBe('');
  });

  it('倒计时：分钟 / 小时 / 天；已过 → 即将重置', () => {
    expect(fmtCountdown(iso(new Date(2026, 11, 23, 10, 30)), now)).toBe('30 分钟后');
    expect(fmtCountdown(iso(new Date(2026, 11, 23, 15, 0)), now)).toBe('5 小时后');
    expect(fmtCountdown(iso(new Date(2026, 11, 28, 10, 0)), now)).toBe('5 天后');
    expect(fmtCountdown(iso(new Date(2026, 11, 23, 9, 0)), now)).toBe('即将重置');
  });

  it('余额：CNY / USD 符号，未列币种回退 ISO 码；窗口标签', () => {
    expect(fmtBalance(966.72, 'CNY')).toBe('¥966.72');
    expect(fmtBalance(12.5, 'USD')).toBe('$12.50');
    expect(fmtBalance(3, 'EUR')).toBe('EUR 3.00');
    expect(windowLabel('five_hour')).toBe('5 小时');
    expect(windowLabel('monthly_tools')).toBe('月工具');
    expect(windowLabel('custom')).toBe('custom');
  });
});
