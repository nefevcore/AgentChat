// ============================================================
// ac-quota 测试
// · 适配器归一化——用 admin 笔记的样本（DeepSeek 真实响应；MiniMax / 智谱按字段表构造）
// · status 三态：HTTP / 业务码失败 → 抛（checkQuota 收敛 error）；limits 空 → unavailable；绝不呈现为 0%
// · host → 适配器（只认已接入的官方 host）
// · checkQuota 编排：全量并行 / 单连接 / 单条失败不拖垮其余 / 前置错误 QuotaCheckError
// ============================================================
import { describe, it, expect } from 'vitest';
import { deepseek } from '../src/adapters/deepseek.ts';
import { minimax } from '../src/adapters/minimax.ts';
import { zhipu } from '../src/adapters/zhipu.ts';
import { QuotaFetchError } from '../src/adapters/shared.ts';
import { ADAPTERS, detectAdapter, supportedLabel } from '../src/index';
import { checkQuota, formatSummary, QuotaCheckError } from '../src/index';
import type { QuotaCheckResult } from '../src/index';
import type { QuotaFetchInput, QuotaWindow } from '../src/types.ts';

type Capture = { url?: string; headers?: Record<string, string> };

function fetchReturning(body: unknown, status = 200, cap?: Capture): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    if (cap) { cap.url = String(url); cap.headers = init?.headers as Record<string, string>; }
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

const input = (over: Partial<QuotaFetchInput> = {}): QuotaFetchInput => ({ account: 'acct', baseUrl: 'https://example.invalid/v1', apiKey: 'k', ...over });

const T0 = 1766484000000; // 固定毫秒时刻（2026-12-23T10:00:00Z）
const T1 = 1766914680000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('detectAdapter（host → 适配器）', () => {
  it('官方 host 精确命中（大小写无关）；海外 / 网关 / 无法解析 → null', () => {
    expect(detectAdapter('https://api.deepseek.com/')?.id).toBe('deepseek');
    expect(detectAdapter('https://API.Minimax.cn/v1')?.id).toBe('minimax');
    expect(detectAdapter('https://open.bigmodel.cn/api/coding/paas/v4')?.id).toBe('zhipu');
    expect(detectAdapter('https://api.z.ai/api/coding/paas/v4')?.id).toBe('zhipu');
    expect(detectAdapter('https://api.minimax.io/v1')).toBeNull(); // 海外 host 未接入，不认
    expect(detectAdapter('https://some-gateway.example/v1')).toBeNull();
    expect(detectAdapter('not a url')).toBeNull();
    expect(detectAdapter(undefined)).toBeNull();
  });

  it('ADAPTERS 三家 + 支持范围描述列出全部 host（报错指路）', () => {
    expect(ADAPTERS.map((a) => a.id)).toEqual(['deepseek', 'minimax', 'zhipu']);
    expect(supportedLabel()).toBe('deepseek（api.deepseek.com） / minimax（api.minimax.cn） / zhipu（open.bigmodel.cn, bigmodel.cn, api.z.ai）');
  });
});

describe('DeepSeek 适配器（余额）', () => {
  // admin 笔记 quota-provider-apis.md §1 样本
  const sample = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '977.58', granted_balance: '0.00', topped_up_balance: '977.58' }] };

  it('样本响应 → balance 文档：金额 parseFloat、赠金 / 充值分列、Bearer 头、无窗口', async () => {
    const cap: Capture = {};
    const doc = await deepseek.fetch(input({ baseUrl: 'https://api.deepseek.com/', fetchImpl: fetchReturning(sample, 200, cap) }));
    expect(cap.url).toBe('https://api.deepseek.com/user/balance');
    expect(cap.headers?.Authorization).toBe('Bearer k');
    expect(doc).toMatchObject({ provider: 'deepseek', account: 'acct', plan: null, kind: 'balance', status: 'live', error: null, windows: [] });
    expect(doc.balances).toEqual([{ currency: 'CNY', amount: 977.58, granted: 0, toppedUp: 977.58 }]);
    expect(doc.details).toEqual({ isAvailable: true });
    expect(doc.retrievedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('is_available=false 仍是 live 读数（判据归消费方）；HTTP 401 → 抛 QuotaFetchError（不当零余额）', async () => {
    const doc = await deepseek.fetch(input({ baseUrl: 'https://api.deepseek.com', fetchImpl: fetchReturning({ is_available: false, balance_infos: [] }) }));
    expect(doc.status).toBe('live');
    expect(doc.details.isAvailable).toBe(false);
    expect(doc.balances).toEqual([]);
    const p = deepseek.fetch(input({ baseUrl: 'https://api.deepseek.com', fetchImpl: fetchReturning('{"error":"Authentication Fails"}', 401) }));
    await expect(p).rejects.toBeInstanceOf(QuotaFetchError);
    await expect(p).rejects.toThrow(/HTTP 401/);
  });

  it('非 JSON 响应 → 抛；连接 base_url 无法解析 → 抛', async () => {
    await expect(deepseek.fetch(input({ baseUrl: 'https://api.deepseek.com', fetchImpl: fetchReturning('<html>oops</html>') }))).rejects.toThrow(/非 JSON/);
    await expect(deepseek.fetch(input({ baseUrl: '', fetchImpl: fetchReturning(sample) }))).rejects.toThrow(/base_url/);
  });
});

describe('MiniMax 适配器（5h / 周窗口）', () => {
  // 笔记 §2 字段形态：百分比 "%" 字符串；DeepSeek-Flash 条目 5h status=3（只耗周额度）
  const sample = {
    base_resp: { status_code: 0, status_msg: '' },
    model_remains: [
      { model_name: 'DeepSeek-Flash', current_interval_used_percent: '0%', current_interval_status: 3, current_weekly_used_percent: '50%', current_weekly_status: 1, weekly_end_time: T1 },
      { model_name: 'general', current_interval_used_percent: '28%', current_interval_status: 1, end_time: T0, current_weekly_used_percent: '21%', current_weekly_status: 1, weekly_end_time: T1 },
    ],
  };

  it('只取 general 条目：% 解析、两窗口秒数与重置 ISO、plan=general、Bearer 头', async () => {
    const cap: Capture = {};
    const doc = await minimax.fetch(input({ baseUrl: 'https://api.minimax.cn/v1', fetchImpl: fetchReturning(sample, 200, cap) }));
    expect(cap.url).toBe('https://api.minimax.cn/backend/account/token_plan/remains_percent');
    expect(cap.headers?.Authorization).toBe('Bearer k');
    expect(doc).toMatchObject({ provider: 'minimax', kind: 'quota', status: 'live', plan: 'general', balances: [] });
    expect(doc.windows).toEqual([
      { name: 'five_hour', seconds: 18000, usedPct: 28, remainingPct: 72, resetsAt: iso(T0), exhausted: false },
      { name: 'weekly', seconds: 604800, usedPct: 21, remainingPct: 79, resetsAt: iso(T1), exhausted: false },
    ]);
  });

  it('status 2 = 已用尽；status 3 = 无此限制（窗口不报）；status_code 1016 → 抛', async () => {
    const doc = await minimax.fetch(input({ baseUrl: 'https://api.minimax.cn/v1', fetchImpl: fetchReturning({ base_resp: { status_code: 0 }, model_remains: [
      { model_name: 'general', current_interval_used_percent: '100%', current_interval_status: 2, current_weekly_used_percent: '0%', current_weekly_status: 3 },
    ] }) }));
    expect(doc.windows).toHaveLength(1);
    expect(doc.windows[0]).toMatchObject({ name: 'five_hour', usedPct: 100, remainingPct: 0, exhausted: true, resetsAt: null });
    await expect(minimax.fetch(input({ baseUrl: 'https://api.minimax.cn/v1', fetchImpl: fetchReturning({ base_resp: { status_code: 1016, status_msg: 'invalid api key' }, model_remains: [] }) }))).rejects.toThrow(/1016.*invalid api key/);
  });

  it('未使用的 5h 窗口（used 0%）→ resetsAt=null + resetsHint=首次使用起算（不随查询时刻漂移）', async () => {
    const doc = await minimax.fetch(input({ baseUrl: 'https://api.minimax.cn/v1', fetchImpl: fetchReturning({ base_resp: { status_code: 0 }, model_remains: [
      { model_name: 'general', current_interval_used_percent: '0%', current_interval_status: 1, end_time: T0, current_weekly_used_percent: '30%', current_weekly_status: 1, weekly_end_time: T1 },
    ] }) }));
    expect(doc.windows[0]).toEqual({
      name: 'five_hour', seconds: 18000, usedPct: 0, remainingPct: 100,
      resetsAt: null, resetsHint: '首次使用起算', exhausted: false,
    });
    expect(doc.windows[1]).toMatchObject({ name: 'weekly', resetsAt: iso(T1) });
    expect(doc.windows[1]?.resetsHint).toBeUndefined();
  });
});

describe('智谱适配器（5h / 周 / 月工具）', () => {
  // 笔记 §3：按 type + unit + number 认窗口；percentage = 已用百分比
  const limits = [
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 140000, currentValue: 39200, remaining: 100800, percentage: 28, nextResetTime: T0 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 29400, remaining: 100800, percentage: 21, nextResetTime: T1 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 1000, currentValue: 400, remaining: 600, percentage: 40 },
  ];

  it('三窗口归一（不按下标）、plan=level、⚠ 鉴权头 authorization 裸 key 不加 Bearer', async () => {
    const cap: Capture = {};
    const doc = await zhipu.fetch(input({ baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', fetchImpl: fetchReturning({ code: 200, data: { level: 'max', limits } }, 200, cap) }));
    expect(cap.url).toBe('https://open.bigmodel.cn/api/monitor/usage/quota/limit');
    expect(cap.headers?.authorization).toBe('k');
    expect(cap.headers?.Authorization).toBeUndefined();
    expect(doc).toMatchObject({ provider: 'zhipu', kind: 'quota', status: 'live', plan: 'max' });
    expect(doc.windows.map((w) => [w.name, w.seconds, w.usedPct, w.remainingPct, w.exhausted, w.resetsAt])).toEqual([
      ['five_hour', 18000, 28, 72, false, iso(T0)],
      ['weekly', 604800, 21, 79, false, iso(T1)],
      ['monthly_tools', null, 40, 60, false, null],
    ]);
    expect(doc.details.limits).toEqual(limits);
  });

  it('TOKENS_LIMIT 同样认；乱序不按下标；remaining=0 → exhausted；percentage 缺席按 currentValue/usage 精算', async () => {
    const doc = await zhipu.fetch(input({ baseUrl: 'https://api.z.ai/api/coding/paas/v4', fetchImpl: fetchReturning({ code: 200, data: { level: 'pro', limits: [
      { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 1000, currentValue: 1000, remaining: 0 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, usage: 1000, currentValue: 1000, remaining: 0, percentage: 100 },
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 200, currentValue: 50, remaining: 150 },
    ] } }) }));
    // 保留提供商返回顺序（TIME_LIMIT 在前）——归一不重排
    expect(doc.windows.map((w) => [w.name, w.usedPct, w.remainingPct, w.exhausted])).toEqual([
      ['monthly_tools', 100, 0, true],
      ['weekly', 100, 0, true],
      ['five_hour', 25, 75, false],
    ]);
  });

  it('非法 remaining/percentage 容错：null / 空串 / 非数不炸、不误判 exhausted（不当作 0）', async () => {
    const doc = await zhipu.fetch(input({ baseUrl: 'https://open.bigmodel.cn', fetchImpl: fetchReturning({ code: 200, data: { level: 'pro', limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 100, currentValue: 50, remaining: null, percentage: 'oops' },
      { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 100, currentValue: 60, remaining: '', percentage: '60' },
      { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 0, remaining: '0', percentage: null },
    ] } }) }));
    expect(doc.status).toBe('live');
    expect(doc.windows.map((w) => [w.name, w.usedPct, w.exhausted])).toEqual([
      ['five_hour', 50, false],
      ['weekly', 60, false],
      ['monthly_tools', 0, true],
    ]);
  });

  it('limits 为空 → unavailable（不是失败、不是 0%）；code≠200 → 抛；未知 type 组合不猜', async () => {
    const empty = await zhipu.fetch(input({ baseUrl: 'https://open.bigmodel.cn', fetchImpl: fetchReturning({ code: 200, msg: 'success', data: { level: null, limits: [] } }) }));
    expect(empty.status).toBe('unavailable');
    expect(empty.windows).toEqual([]);
    await expect(zhipu.fetch(input({ baseUrl: 'https://open.bigmodel.cn', fetchImpl: fetchReturning({ code: 401, msg: 'unauthorized' }) }))).rejects.toThrow(/code=401.*unauthorized/);
    const odd = await zhipu.fetch(input({ baseUrl: 'https://open.bigmodel.cn', fetchImpl: fetchReturning({ code: 200, data: { level: 'lite', limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 1 }] } }) }));
    expect(odd.windows).toEqual([]);
    expect(odd.status).toBe('live');
  });
});

describe('checkQuota 编排', () => {
  const POOL = [
    { name: 'deepseek', baseUrl: 'https://api.deepseek.com/' },
    { name: 'zai-coding-cn', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    { name: 'minimax-coding-plan', baseUrl: 'https://api.minimax.cn/v1' },
    { name: 'some-gateway', baseUrl: 'https://gw.example/v1' },
  ];
  const KEYS: Record<string, string> = { 'pool:deepseek': 'sk-ds', 'pool:zai-coding-cn': 'id.secret', 'pool:minimax-coding-plan': 'sk-mm' };
  const creds = { getGlobal: (k: string) => KEYS[k] ?? '' };

  function routeFetch(calls: string[]): typeof fetch {
    return (async (url: string | URL) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('api.deepseek.com')) return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '977.58', granted_balance: '0.00', topped_up_balance: '977.58' }] }));
      if (u.includes('bigmodel.cn')) return new Response(JSON.stringify({ code: 200, data: { level: 'max', limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 140000, currentValue: 39200, remaining: 100800, percentage: 28, nextResetTime: T0 }] } }));
      if (u.includes('minimax.cn')) return new Response('{"error":"nope"}', { status: 500 });
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
  }

  it('缺省全量：可识别连接各一条（HTTP 失败收敛为 status=error），无适配器连接进 skipped；摘要每连接一行', async () => {
    const calls: string[] = [];
    const r = await checkQuota({ pool: POOL, credentials: creds, fetchImpl: routeFetch(calls) });
    expect(r.results.map((d) => [d.account, d.provider, d.status])).toEqual([
      ['deepseek', 'deepseek', 'live'],
      ['zai-coding-cn', 'zhipu', 'live'],
      ['minimax-coding-plan', 'minimax', 'error'],
    ]);
    expect(r.results[2]?.error).toMatch(/HTTP 500/);
    expect(r.skipped).toEqual(['some-gateway']);
    expect(calls).toHaveLength(3);
    expect(formatSummary(r)).toEqual([
      'deepseek：余额 ¥977.58',
      expect.stringMatching(/^zai-coding-cn \[max\]：5h 剩 72%（重置 \d{2}-\d{2} \d{2}:\d{2}）$/), // 本地时区
      'minimax-coding-plan：查询失败 — HTTP 500 {"error":"nope"}',
      '未检查（无适配器）：some-gateway',
    ]);
  });

  it('provider 指定连接：只查该条；凭据空白 → 未配置凭据（不发请求）', async () => {
    const calls: string[] = [];
    const r = await checkQuota({ pool: POOL, credentials: { getGlobal: (k) => (k === 'pool:minimax-coding-plan' ? '   ' : 'x') }, provider: 'minimax-coding-plan', fetchImpl: routeFetch(calls) });
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ status: 'error', error: '未配置凭据（pool:minimax-coding-plan）' });
    expect(calls).toHaveLength(0);
  });

  it('前置错误 QuotaCheckError：连接不存在（列可用）/ host 无适配器（列支持范围）', async () => {
    await expect(checkQuota({ pool: POOL, credentials: creds, provider: 'nope' })).rejects.toThrow(/可用：deepseek, zai-coding-cn, minimax-coding-plan, some-gateway/);
    await expect(checkQuota({ pool: POOL, credentials: creds, provider: 'some-gateway' })).rejects.toThrow(supportedLabel());
    await expect(checkQuota({ pool: [], credentials: creds, provider: 'deepseek' })).rejects.toBeInstanceOf(QuotaCheckError);
  });
});

describe('formatSummary（文本摘要）', () => {
  const exhausted = (over: Partial<QuotaWindow> = {}): QuotaWindow => ({ name: 'weekly', seconds: 604800, usedPct: 100, remainingPct: 0, resetsAt: iso(T1), exhausted: true, ...over });
  const result = (windows: QuotaWindow[]): QuotaCheckResult => ({
    checkedAt: iso(T0), skipped: [],
    results: [{ provider: 'zhipu', account: 'addon', plan: 'pro', kind: 'quota', status: 'live', error: null, retrievedAt: iso(T0), balances: [], windows, details: {} }],
  });

  it('用尽窗口照报重置时刻（exhausted 与 resetsAt 正交）；resetsAt 缺席只报已用尽', () => {
    expect(formatSummary(result([exhausted()]))).toEqual([expect.stringMatching(/^addon \[pro\]：周 已用尽（重置 \d{2}-\d{2} \d{2}:\d{2}）$/)]); // 本地时区
    expect(formatSummary(result([exhausted({ resetsAt: null })]))).toEqual(['addon [pro]：周 已用尽']);
  });

  it('resetsHint 优先于 resetsAt（MiniMax 未用 5h「首次使用起算」）', () => {
    const w: QuotaWindow = { name: 'five_hour', seconds: 18000, usedPct: 0, remainingPct: 100, resetsAt: null, resetsHint: '首次使用起算', exhausted: false };
    expect(formatSummary(result([w]))).toEqual(['addon [pro]：5h 剩 100%（首次使用起算）']);
  });
});
