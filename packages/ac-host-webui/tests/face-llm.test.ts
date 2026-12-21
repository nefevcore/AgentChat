// ============================================================
// face-llm.test.ts —— 模型发现面（cr-572）：probe/models 协议与错误分支；
// cr-1881：按协议分发到协议库（端点 / 鉴权头 / 容量元数据单源）、回包 modelMeta、
// 发现回写只补缺窗口；
// 视觉能力探测面（cr-1580：llm/probe-vision 补注册）双路径/三态/参数校验；
// 发现缓存回写合并（既有条目元数据保留）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import type { Context } from '@agentchat/cordis';
import { credentialKey, deriveKey, machineMaterial, writeCredential, GLOBAL_AGENT_ID } from 'ac-credentials-core';
import { registerOpsFace } from '../src/face-ops.ts';

type Handler = (params: unknown) => unknown;
/** 发现面回包形状（face-ops DiscoveredModels 同形） */
type Discovered = { models: string[]; modelMeta: Record<string, { contextWindow?: number } | undefined> };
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
  it('probe-models：openai-compat 缺省 → GET <base_url>/models + Bearer 头（协议库单源），data 形态去重排序；回包带 modelMeta（端点容量）', async () => {
    const seen: Array<{ url: string; auth: string }> = [];
    globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> }) => {
      seen.push({ url: String(url), auth: init.headers?.authorization ?? '' });
      return { ok: true, json: async () => ({ data: [{ id: 'b', context_length: 200000 }, { id: 'a' }] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const handlers = collect({ get: () => undefined } as unknown as Context);
    const out = await handlers.get('llm/probe-models')!({ base_url: 'https://demo.example/v1/', api_key: 'sk-1' }) as Discovered;
    expect(out).toEqual({ models: ['a', 'b'], modelMeta: { b: { contextWindow: 200000 } } });
    expect(seen[0]).toEqual({ url: 'https://demo.example/v1/models', auth: 'Bearer sk-1' });
  });

  it('probe-models anthropic + authHeader=authorization（cr-1910）：GET /v1/models 带 Bearer、无 x-api-key；注册路径 llm/models 同口径', async () => {
    writeCredential(DATA_ROOT, deriveKey(machineMaterial()), credentialKey(GLOBAL_AGENT_ID, 'POOL:gw'), 'sk-gw');
    try {
      const seen: Array<{ url: string; auth: string; xkey: string }> = [];
      globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> } = {}) => {
        seen.push({ url: String(url), auth: init.headers?.authorization ?? '', xkey: init.headers?.['x-api-key'] ?? '' });
        return new Response(JSON.stringify({ data: [{ id: 'claude-a' }] }), { status: 200 });
      }) as unknown as typeof fetch;
      const handlers = collect(configCtx({ gw: { base_url: 'https://gw.example', protocol: 'anthropic', authHeader: 'authorization' } }));
      const free = await handlers.get('llm/probe-models')!({ base_url: 'https://gw.example', protocol: 'anthropic', api_key: 'sk-gw', auth_header: 'authorization' }) as Discovered;
      expect(free.models).toEqual(['claude-a']);
      await handlers.get('llm/models')!({ name: 'gw' });
      expect(seen).toHaveLength(2);
      for (const s of seen) {
        expect(s.url).toBe('https://gw.example/v1/models?limit=1000');
        expect(s.auth).toBe('Bearer sk-gw');
        expect(s.xkey).toBe('');
      }
    } finally {
      fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    }
  });

  it('probe-models：按协议分发（cr-1881）——gemini 走 /v1beta/models + x-goog-api-key（inputTokenLimit 进 modelMeta）、ollama 走 /api/tags 免鉴权；data 缺席的 { models: [{ name }] } 形态按 openai-compat 兼容；authHeader / headers（string 值项）透传', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> }) => {
      const u = String(url);
      seen.push({ url: u, headers: init.headers ?? {} });
      const body = u.includes('/v1beta/models')
        ? { models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576 }] }
        : u.endsWith('/api/tags') ? { models: [{ name: 'llama3' }] } : { models: [{ name: 'o-1' }, 'o-2'] };
      return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    const handlers = collect({ get: () => undefined } as unknown as Context);
    const probe = handlers.get('llm/probe-models')!;
    const g = await probe({ base_url: 'https://g.example', api_key: 'gk', protocol: 'gemini' }) as Discovered;
    expect(g).toEqual({ models: ['gemini-x'], modelMeta: { 'gemini-x': { contextWindow: 1048576 } } });
    expect(seen[0]!.url).toBe('https://g.example/v1beta/models?pageSize=1000');
    expect(seen[0]!.headers['x-goog-api-key']).toBe('gk');
    const o = await probe({ base_url: 'http://localhost:11434', protocol: 'ollama' }) as Discovered;
    expect(o).toEqual({ models: ['llama3'], modelMeta: {} });
    expect(seen[1]!.url).toBe('http://localhost:11434/api/tags');
    expect(seen[1]!.headers.authorization).toBeUndefined();
    const c = await probe({ base_url: 'https://c.example/v1', api_key: 'ck', auth_header: 'api-key', headers: { 'x-custom': 'c', bad: 1 } }) as Discovered;
    expect(c).toEqual({ models: ['o-1', 'o-2'], modelMeta: {} });
    expect(seen[2]).toEqual({ url: 'https://c.example/v1/models', headers: { 'api-key': 'ck', 'x-custom': 'c' } });
  });

  it('probe-models：非 2xx 可读失败（不吞成空清单）', async () => {
    globalThis.fetch = (async () => ({ ok: false, status: 401, text: async () => 'unauthorized', headers: new Headers() }) as unknown as Response) as unknown as typeof fetch;
    const handlers = collect({ get: () => undefined } as unknown as Context);
    await expect(handlers.get('llm/probe-models')!({ base_url: 'https://x' })).rejects.toThrow(/LLM HTTP 401/); // 协议库 httpError 文案（含响应体）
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

  it('llm/models：端点容量回写（cr-1881）——新名字带窗口落对象、不带落裸名；既有项未声明只补缺（裸名 → 对象、对象保留既有标志）、已声明不覆盖；连接 protocol / headers 透传发现', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (url: string, init: { headers?: Record<string, string> }) => {
      seen.push({ url: String(url), headers: init.headers ?? {} });
      return { ok: true, json: async () => ({ models: [
        { name: 'models/new-w', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 128000 },
        { name: 'models/new-plain', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/fill-bare', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 32768 },
        { name: 'models/fill-obj', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536 },
        { name: 'models/keep', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 999999 },
        { name: 'models/bare-nofill', supportedGenerationMethods: ['generateContent'] },
      ] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const writes: Array<Record<string, unknown>> = [];
    const existing = ['fill-bare', { model: 'fill-obj', vision: true }, { model: 'keep', contextWindow: 200000 }, 'bare-nofill'];
    const handlers = collect(configCtx({ p: { base_url: 'https://p.example', protocol: 'gemini', headers: { 'x-a': '1' }, models: existing } }, writes));
    const out = await handlers.get('llm/models')!({ name: 'p' }) as Discovered;
    expect(out.models).toEqual(['bare-nofill', 'fill-bare', 'fill-obj', 'keep', 'new-plain', 'new-w']);
    expect(out.modelMeta['new-w']).toEqual({ contextWindow: 128000 });
    expect(seen[0]!.url).toBe('https://p.example/v1beta/models?pageSize=1000'); // gemini 原生协议连接按协议库发现
    expect(seen[0]!.headers['x-a']).toBe('1');
    expect(writes).toHaveLength(1);
    expect((writes[0].p as { models: unknown[] }).models).toEqual([
      { model: 'fill-bare', contextWindow: 32768 },
      { model: 'fill-obj', vision: true, contextWindow: 65536 },
      { model: 'keep', contextWindow: 200000 }, // 手配不被端点值覆盖
      'bare-nofill', // 端点未暴露 → 原样
      'new-plain', // 新名字按端点字典序追加：不带窗口落裸名
      { model: 'new-w', contextWindow: 128000 }, // 带窗口落对象形态
    ]);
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

  it('注册路径 anthropic 协议（cr-1910）：按协议直构 AnthropicCompletions 探测——/v1/messages + 原生 image 块；authHeader=authorization → Bearer（否则 x-api-key）', async () => {
    writeCredential(DATA_ROOT, deriveKey(machineMaterial()), credentialKey(GLOBAL_AGENT_ID, 'POOL:claude'), 'sk-ant');
    writeCredential(DATA_ROOT, deriveKey(machineMaterial()), credentialKey(GLOBAL_AGENT_ID, 'POOL:claude2'), 'sk-ant');
    try {
      const seen = stubProbeFetch({ 'c-text': 400, 'c-auth': 401 });
      const handlers = collect(configCtx({
        claude: { base_url: 'https://gw.example', protocol: 'anthropic', authHeader: 'authorization' },
        claude2: { base_url: 'https://api.anthropic.com', protocol: 'anthropic' },
      }));

      const probe = handlers.get('llm/probe-vision')!;
      const out = await probe({ provider: 'claude', models: ['c-v', 'c-text', 'c-auth'] }) as { results: Record<string, boolean | null> };
      expect(out.results).toEqual({ 'c-v': true, 'c-text': false, 'c-auth': null });
      expect(seen).toHaveLength(3);
      for (const s of seen) {
        expect(s.url).toBe('https://gw.example/v1/messages');
        expect(s.headers.authorization).toBe('Bearer sk-ant');
        expect(s.headers['x-api-key']).toBeUndefined();
        expect(s.headers['anthropic-version']).toBe('2023-06-01');
        expect(s.body.stream).toBe(false);
        expect(s.body.max_tokens).toBe(1);
        expect(s.body.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png' } });
      }
      // authHeader 缺省 → 标准 x-api-key（无 Bearer）
      const out2 = await probe({ provider: 'claude2', models: ['c-v'] }) as { results: Record<string, boolean | null> };
      expect(out2.results).toEqual({ 'c-v': true });
      expect(seen[3].headers['x-api-key']).toBe('sk-ant');
      expect(seen[3].headers.authorization).toBeUndefined();
    } finally {
      fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    }
  });

  it('参数与连接校验 fail-loud：models 缺失 / base_url 非 http(s) / 连接不存在 / 缺 base_url / 无探测实现的协议（gemini）', async () => {
    const handlers = collect(configCtx({
      solo: {},
      gemini: { base_url: 'https://g.example', protocol: 'gemini' },
    }));
    const probe = handlers.get('llm/probe-vision')!;
    await expect(probe({ base_url: 'https://x' })).rejects.toThrow(/参数 models 缺失/);
    await expect(probe({ base_url: 'ftp://x', models: ['a'] })).rejects.toThrow(/http\(s\)/);
    await expect(probe({ provider: 'ghost', models: ['a'] })).rejects.toThrow(/连接不存在/);
    await expect(probe({ provider: 'solo', models: ['a'] })).rejects.toThrow(/缺 base_url/);
    await expect(probe({ provider: 'gemini', models: ['a'] })).rejects.toThrow(/视觉探测/);
  });
});
