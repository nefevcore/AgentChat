// ============================================================
// face-llm.test.ts —— 模型发现面（cr-572）：probe/models 协议与错误分支；
// 视觉能力探测面（cr-1580：llm/probe-vision 补注册）双路径/三态/参数校验；
// 发现缓存回写合并（既有条目元数据保留）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import type { Context } from '@agentchat/cordis';
import { credentialKey, deriveKey, machineMaterial, writeCredential, GLOBAL_AGENT_ID } from 'ac-credentials-core';
import { registerOpsFace } from '../src/face-ops.ts';

type Handler = (params: unknown) => unknown;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const DATA_ROOT = 'sandbox/test-face-llm-' + process.pid;

function collect(ctx: Context, dataRoot = DATA_ROOT): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerOpsFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, ctx, { dataRoot });
  return handlers;
}

/** ctx 桩：config 服务返回给定池（set 记入 writes——发现缓存回写断言用） */
function configCtx(pool: Record<string, unknown>, writes: Array<Record<string, unknown>> = []): Context {
  return {
    get: (key: string) => (key === 'config'
      ? { get: <T>() => pool as T, set: (_key: string, value: unknown) => { writes.push(value as Record<string, unknown>); } }
      : undefined),
  } as unknown as Context;
}

/** 视觉探测 fetch 桩：按请求体 model 回状态码（缺省 200），记录请求形状 */
function stubProbeFetch(statusOf: Record<string, number> = {}): Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }> {
  const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }> = [];
  globalThis.fetch = (async (url: string, init: { headers?: Record<string, string>; body?: string } = {}) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, any>;
    seen.push({ url: String(url), headers: init.headers ?? {}, body });
    const status = statusOf[String(body.model)] ?? 200;
    return { ok: status < 400, status, text: async () => '' } as unknown as Response;
  }) as unknown as typeof fetch;
  return seen;
}

describe('模型发现面', () => {
  it('probe-models：GET <base_url>/models + Bearer 头，data/models 双形态归一去重排序', async () => {
    const seen: Array<{ url: string; auth: string }> = [];
    globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> }) => {
      seen.push({ url: String(url), auth: init.headers?.authorization ?? '' });
      return { ok: true, json: async () => ({ data: [{ id: 'b' }, { id: 'a' }], models: [{ name: 'b' }, 'c'] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const handlers = collect({ get: () => undefined } as unknown as Context);
    const out = await handlers.get('llm/probe-models')!({ base_url: 'https://demo.example/v1/', api_key: 'sk-1' }) as { models: string[] };
    expect(out.models).toEqual(['a', 'b', 'c']);
    expect(seen[0]).toEqual({ url: 'https://demo.example/v1/models', auth: 'Bearer sk-1' });
  });

  it('probe-models：非 2xx 可读失败（不吞成空清单）', async () => {
    globalThis.fetch = (async () => ({ ok: false, status: 401 }) as unknown as Response) as unknown as typeof fetch;
    const handlers = collect({ get: () => undefined } as unknown as Context);
    await expect(handlers.get('llm/probe-models')!({ base_url: 'https://x' })).rejects.toThrow(/401/);
  });

  it('llm/models：连接不存在 / 缺 base_url 都 fail-loud', async () => {
    const handlers = collect({ get: (key: string) => (key === 'config' ? { get: () => ({ solo: {} }), set: () => {} } : undefined) } as unknown as Context);
    await expect(handlers.get('llm/models')!({ name: 'ghost' })).rejects.toThrow(/连接不存在/);
    await expect(handlers.get('llm/models')!({ name: 'solo' })).rejects.toThrow(/缺 base_url/);
  });

  it('llm/models：回写合并保留既有条目元数据（vision/hidden/manual）与裸名，端点新名字追加不重复；返回值仍为裸名清单（cr-1580）', async () => {
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ data: [{ id: 'new-a' }, { id: 'plain' }] }) }) as unknown as Response) as unknown as typeof fetch;
    const writes: Array<Record<string, unknown>> = [];
    const existing = [{ model: 'old-v', vision: true }, { model: 'old-h', hidden: true }, { model: 'old-m', manual: true }, 'plain'];
    const handlers = collect(configCtx({ p: { base_url: 'https://p.example/v1', models: existing } }, writes));
    const out = await handlers.get('llm/models')!({ name: 'p' }) as { models: string[] };
    expect(out.models).toEqual(['new-a', 'plain']);
    expect(writes).toHaveLength(1);
    expect((writes[0].p as { models: unknown[] }).models).toEqual([...existing, 'new-a']);
  });
});

describe('视觉能力探测面（llm/probe-vision——cr-1580 补注册）', () => {
  it('免注册路径：base_url + api_key 直构 openai-compat 客户端，三态回填（2xx true / 400 false / 其余 null）；非法模型名过滤', async () => {
    const seen = stubProbeFetch({ 't-1': 400, 'm-1': 401 });
    const handlers = collect(configCtx({}));
    const out = await handlers.get('llm/probe-vision')!({
      base_url: 'https://demo.example/v1/', api_key: 'sk-1', models: ['v-1', 't-1', 'm-1', 42, ''],
    }) as { results: Record<string, boolean | null> };
    expect(out.results).toEqual({ 'v-1': true, 't-1': false, 'm-1': null });
    expect(seen).toHaveLength(3);
    for (const s of seen) {
      expect(s.url).toBe('https://demo.example/v1/chat/completions');
      expect(s.headers.authorization).toBe('Bearer sk-1');
      expect(s.body.stream).toBe(false);
      expect(s.body.messages[0].role).toBe('user');
      expect(s.body.messages[0].content[0]).toMatchObject({ type: 'image_url' });
    }
  });

  it('注册路径：连接参数取 config 条目（responses 线格式 + 自定义头 + 鉴权头名），api_key 取凭据侧信道 POOL:<名>', async () => {
    writeCredential(DATA_ROOT, deriveKey(machineMaterial()), credentialKey(GLOBAL_AGENT_ID, 'POOL:reg'), 'sk-reg');
    try {
      const seen = stubProbeFetch();
      const handlers = collect(configCtx({
        reg: { base_url: 'https://reg.example/v1', protocol: 'openai-compat', api: 'responses', headers: { 'x-custom': 'c' }, authHeader: 'api-key' },
      }));
      const out = await handlers.get('llm/probe-vision')!({ provider: 'reg', models: ['a'] }) as { results: Record<string, boolean | null> };
      expect(out.results).toEqual({ a: true });
      expect(seen).toHaveLength(1);
      expect(seen[0].url).toBe('https://reg.example/v1/responses');
      expect(seen[0].headers.authorization).toBeUndefined();
      expect(seen[0].headers['api-key']).toBe('sk-reg');
      expect(seen[0].headers['x-custom']).toBe('c');
    } finally {
      fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    }
  });

  it('参数与连接校验 fail-loud：models 缺失 / base_url 非 http(s) / 连接不存在 / 缺 base_url / 非 openai-compat 协议', async () => {
    const handlers = collect(configCtx({
      solo: {},
      anthropic: { base_url: 'https://a.example', protocol: 'anthropic' },
    }));
    const probe = handlers.get('llm/probe-vision')!;
    await expect(probe({ base_url: 'https://x' })).rejects.toThrow(/参数 models 缺失/);
    await expect(probe({ base_url: 'ftp://x', models: ['a'] })).rejects.toThrow(/http\(s\)/);
    await expect(probe({ provider: 'ghost', models: ['a'] })).rejects.toThrow(/连接不存在/);
    await expect(probe({ provider: 'solo', models: ['a'] })).rejects.toThrow(/缺 base_url/);
    await expect(probe({ provider: 'anthropic', models: ['a'] })).rejects.toThrow(/视觉探测/);
  });
});
