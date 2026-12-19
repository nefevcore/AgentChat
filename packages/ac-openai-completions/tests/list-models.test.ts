import { describe, it, expect } from 'vitest';
import { OpenAICompletions } from '../src/index';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('OpenAICompletions.listModels', () => {
  it('GET {baseUrl}/models + Bearer 鉴权，返回字典序 id 清单', async () => {
    const captured: { url?: unknown; init?: any } = {};
    const client = new OpenAICompletions({
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/v1/',
      fetchImpl: (async (url: any, init: any) => {
        captured.url = url;
        captured.init = init;
        return jsonResponse({ object: 'list', data: [{ id: 'm-b' }, { id: 'm-a' }, { object: 'model' }] });
      }) as unknown as typeof fetch,
    });
    const models = await client.listModels();
    expect(captured.url).toBe('https://api.example.com/v1/models');
    expect(captured.init.headers.authorization).toBe('Bearer sk-test');
    expect(models).toEqual([{ id: 'm-a' }, { id: 'm-b' }]); // 字典序；无 id 条目剔除；条目形态（cr-1881）
  });

  it('容量元数据进 contextWindow：逐家网关键名（context_length / context_window / max_model_len / max_context_length / meta.n_ctx_train），数字与纯数字串收；未暴露 / 非法值不带；同 id 首个胜（cr-1881）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => jsonResponse({ data: [
        { id: 'router', context_length: 200000 },
        { id: 'groq', context_window: 131072 },
        { id: 'vllm', max_model_len: 65536 },
        { id: 'lmstudio', max_context_length: 4096 },
        { id: 'llamacpp', meta: { n_ctx_train: 8192 } },
        { id: 'string-num', context_length: '128000' },
        { id: 'bad', context_length: 1.5, max_model_len: -1, max_context_length: 0, context_window: '12k' },
        { id: 'plain' },
        { id: 'router', context_length: 1 },
      ] })) as unknown as typeof fetch,
    });
    expect(await client.listModels()).toEqual([
      { id: 'bad' },
      { id: 'groq', contextWindow: 131072 },
      { id: 'llamacpp', contextWindow: 8192 },
      { id: 'lmstudio', contextWindow: 4096 },
      { id: 'plain' },
      { id: 'router', contextWindow: 200000 }, // 同 id 首个胜，后者不覆盖
      { id: 'string-num', contextWindow: 128000 },
      { id: 'vllm', contextWindow: 65536 },
    ]);
  });

  it('data 缺席时兼容 { models: [{ name } | string] } 形态（宿主发现面 cr-572 起并容，cr-1881 归一进本库）；非字符串非对象项剔除', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => jsonResponse({ models: [{ name: 'b' }, 'c', { name: 'a', context_length: 1000 }, null, 42] })) as unknown as typeof fetch,
    });
    expect(await client.listModels()).toEqual([{ id: 'a', contextWindow: 1000 }, { id: 'b' }, { id: 'c' }]);
  });

  it('params.api_key 单次覆盖构造 key', async () => {
    const captured: { init?: any } = {};
    const client = new OpenAICompletions({
      apiKey: 'sk-ctor',
      fetchImpl: (async (_url: any, init: any) => {
        captured.init = init;
        return jsonResponse({ data: [] });
      }) as unknown as typeof fetch,
    });
    await client.listModels({ api_key: 'sk-percall' });
    expect(captured.init.headers.authorization).toBe('Bearer sk-percall');
  });

  it('HTTP 非 2xx → 抛错含状态码与响应体（与 stream 同款文案）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => new Response('{"error":"bad key"}', { status: 401 })) as unknown as typeof fetch,
    });
    await expect(client.listModels()).rejects.toThrow(/LLM HTTP 401/);
  });

  it('响应缺 data 数组 → 抛错（非 OpenAI 兼容端点可诊断）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => jsonResponse({ object: 'list' })) as unknown as typeof fetch,
    });
    await expect(client.listModels()).rejects.toThrow(/\/models 响应缺少 data 数组/);
  });

  it('close 后拒绝调用', async () => {
    const client = new OpenAICompletions({
      fetchImpl: (async () => jsonResponse({ data: [] })) as unknown as typeof fetch,
    });
    client.close();
    await expect(client.listModels()).rejects.toThrow(/已 close/);
  });
});
