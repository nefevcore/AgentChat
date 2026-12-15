// cr-1761：LLM 流服务端中途截断的识别——适配器层
// 背景（2026-12-15 实锤）：GLM 在 HTTP 200 的 SSE 流中途终止推理（流 EOF 无停因 /
// 流内 error 对象 / 非标准 finish_reason），此前 mapChunk 静默丢弃、聚合器无感知，
// run 以 completed 收束并投递空终稿。
import { describe, it, expect } from 'vitest';
import { OpenAICompletions } from '../src/index';

function textStream(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function sseResponse(events: string[], status = 200): Response {
  const body = textStream(events.map((e) => `data: ${e}\n\n`).join(''));
  return new Response(body, { status });
}

function jsonFetch(respond: () => Response): typeof fetch {
  return (async () => respond()) as unknown as typeof fetch;
}

describe('cr-1761 流完整性（OpenAI 兼容 completions）', () => {
  it('流内顶层 error 对象（无 choices）→ 抛错（此前静默丢弃 → 残缺流被当 completed）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(() => sseResponse([
        JSON.stringify({ choices: [{ delta: { reasoning_content: '想了一段' } }] }),
        JSON.stringify({ error: { code: '1301', message: '系统检测到不安全内容' } }),
      ])),
    });
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const c of client.stream({ model: 'm', messages: [{ role: 'user', content: 'q' }] })) {
          chunks.push(c.reasoning ?? c.delta);
        }
      })(),
    ).rejects.toThrow(/流内错误.*1301/);
    expect(chunks).toEqual(['想了一段']); // 抛错前已产出的片保留
  });

  it('流 EOF 未见 finish_reason（已产出 reasoning）→ 合成 stopReason=error 片（不抛、不丢已流出内容）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(() => sseResponse([
        JSON.stringify({ choices: [{ delta: { reasoning_content: '思考到一半' } }] }),
        // 流直接结束：无 finish_reason、无 usage、无 [DONE]——GLM 截断实锤形态
      ])),
    });
    const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(result.reasoning).toBe('思考到一半');
    expect(result.text).toBe('');
    expect(result.stopReason).toBe('error');
    expect(result.usage).toBeUndefined();
  });

  it('正常流（带 finish_reason）不受影响：不合成 error 片', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(() => sseResponse([
        JSON.stringify({ choices: [{ delta: { content: '答' } }] }),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      ])),
    });
    const r = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(r.text).toBe('答');
    expect(r.stopReason).toBe('stop');
  });

  it('[DONE] 终止路径不合成（既有语义——显式 DONE 即服务端宣告流完整）', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(() => sseResponse([
        JSON.stringify({ choices: [{ delta: { content: '答' } }] }),
        '[DONE]',
      ])),
    });
    const r = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(r.text).toBe('答');
    expect(r.stopReason).toBeUndefined();
  });

  it('非标准 finish_reason（GLM sensitive）原值透传——由 ac-llm 按截断词表收敛', async () => {
    const client = new OpenAICompletions({
      fetchImpl: jsonFetch(() => sseResponse([
        JSON.stringify({ choices: [{ delta: { reasoning_content: '写了些' } }] }),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'sensitive' }] }),
      ])),
    });
    const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'q' }] });
    expect(result.stopReason).toBe('sensitive');
    expect(result.text).toBe('');
  });
});
