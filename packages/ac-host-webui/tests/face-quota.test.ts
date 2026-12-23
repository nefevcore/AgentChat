// ============================================================
// face-quota.test.ts —— 模型额度 / 余额 RPC（cr-1959）：quota/check 协议——
// 池条目枚举（config.llmProviders）、凭据侧信道 POOL:<名> 解密喂适配器、
// 单条失败收敛 status=error、provider 指定连接、前置错误 fail-loud。
// 凭据经 ac-credentials-core 真实写入临时数据根（与生产同算法，非桩）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import type { Context } from '@agentchat/cordis';
import { credentialKey, deriveKey, machineMaterial, writeCredential, GLOBAL_AGENT_ID } from 'ac-credentials-core';
import type { QuotaCheckResult } from 'ac-quota';
import { registerOpsFace } from '../src/face-ops.ts';

type Handler = (params: unknown) => unknown;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const DATA_ROOT = 'sandbox/test-face-quota-' + process.pid;

function collect(ctx: Context): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerOpsFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, ctx, { dataRoot: DATA_ROOT });
  return handlers;
}

/** ctx 桩：config 服务只回 llmProviders */
function configCtx(pool: Record<string, unknown> | undefined): Context {
  return {
    get: (key: string) => (key === 'config' ? { get: <T>() => pool as T } : undefined),
  } as unknown as Context;
}

const POOL = {
  deepseek: { base_url: 'https://api.deepseek.com/' },
  'zai-coding-cn': { base_url: 'https://open.bigmodel.cn/api/coding/paas/v4' },
  'minimax-coding-plan': { base_url: 'https://api.minimax.cn/v1' },
  gw: { base_url: 'https://gw.example/v1' },
};

/** 按请求 URL 路由的 fetch 桩：记录 { url, auth }，按 host 回样本 */
function stubFetch(): Array<{ url: string; auth: string }> {
  const seen: Array<{ url: string; auth: string }> = [];
  globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> } = {}) => {
    seen.push({ url: String(url), auth: init.headers?.authorization ?? init.headers?.Authorization ?? '' });
    const u = String(url);
    if (u.includes('api.deepseek.com')) return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '977.58', granted_balance: '0.00', topped_up_balance: '977.58' }] }));
    if (u.includes('bigmodel.cn')) return new Response(JSON.stringify({ code: 200, data: { level: 'max', limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 140000, currentValue: 39200, remaining: 100800, percentage: 28, nextResetTime: 1766484000000 }] } }));
    if (u.includes('minimax.cn')) return new Response('{"error":"nope"}', { status: 500 });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return seen;
}

describe('quota/check RPC（cr-1959）', () => {
  it('全量：池条目按 base_url host 识别 → 并行查；凭据缺席 / HTTP 失败收敛 status=error；无适配器连接进 skipped', async () => {
    fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    const key = deriveKey(machineMaterial());
    writeCredential(DATA_ROOT, key, credentialKey(GLOBAL_AGENT_ID, 'POOL:deepseek'), 'sk-ds');
    writeCredential(DATA_ROOT, key, credentialKey(GLOBAL_AGENT_ID, 'POOL:zai-coding-cn'), 'id.secret');
    writeCredential(DATA_ROOT, key, credentialKey(GLOBAL_AGENT_ID, 'POOL:minimax-coding-plan'), 'sk-mm');
    const seen = stubFetch();
    const handlers = collect(configCtx(POOL));
    const out = await handlers.get('quota/check')!({}) as QuotaCheckResult;
    expect(out.results.map((d) => [d.account, d.provider, d.status])).toEqual([
      ['deepseek', 'deepseek', 'live'],
      ['zai-coding-cn', 'zhipu', 'live'],
      ['minimax-coding-plan', 'minimax', 'error'],
    ]);
    expect(out.results[2]?.error).toMatch(/HTTP 500/);
    expect(out.skipped).toEqual(['gw']);
    // 凭据侧信道解密后进鉴权头：DeepSeek Bearer / 智谱裸 key（适配器各自口径）
    expect(seen.find((s) => s.url.includes('deepseek'))?.auth).toBe('Bearer sk-ds');
    expect(seen.find((s) => s.url.includes('bigmodel'))?.auth).toBe('id.secret');
    expect(seen).toHaveLength(3);
  });

  it('provider 指定连接只查该条；凭据未写 → 「未配置凭据」status=error 且不发请求', async () => {
    fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    const seen = stubFetch();
    const handlers = collect(configCtx(POOL));
    const out = await handlers.get('quota/check')!({ provider: 'deepseek' }) as QuotaCheckResult;
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ account: 'deepseek', status: 'error', error: '未配置凭据（pool:deepseek）' });
    expect(seen).toHaveLength(0);
  });

  it('前置错误 fail-loud：config 缺席 / 连接不存在 / host 无适配器', async () => {
    fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    const bare = collect({ get: () => undefined } as unknown as Context);
    await expect(bare.get('quota/check')!({})).rejects.toThrow(/config 服务未装配/);
    const handlers = collect(configCtx(POOL));
    await expect(handlers.get('quota/check')!({ provider: 'nope' })).rejects.toThrow(/可用：deepseek, zai-coding-cn, minimax-coding-plan, gw/);
    await expect(handlers.get('quota/check')!({ provider: 'gw' })).rejects.toThrow(/无额度适配器/);
  });
});
