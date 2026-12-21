// submit.test.ts —— cr-1918 显式提交：工具结果带 submit 键 → run 就此收束
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmMessage, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from '../src/index';
import * as toolsRow from 'ac-tools';

interface Script {
  calls: LlmChatInput[];
  chunks: (input: LlmChatInput) => LlmStreamChunk[];
}

let counter = 0;

function scriptedProvider(scripts: Script[]) {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      const idx = Math.min(scripts.length - 1, counter++);
      scripts[idx].calls.push(input);
      yield* scripts[idx].chunks(input);
    },
  });
}

function textChunks(text: string): LlmStreamChunk[] {
  return [{ delta: text.slice(0, 1) }, { delta: text.slice(1) }, { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } }];
}

/** 一步：旁白 text + 一个工具调用 */
function callWithTextChunks(id: string, name: string, args: string, text = ''): LlmStreamChunk[] {
  return [
    ...(text !== '' ? [{ delta: text }] : []),
    { delta: '', toolCalls: [{ index: 0, id, name }] },
    { delta: '', toolCalls: [{ index: 0, argumentsDelta: args }] },
    { delta: '', stopReason: 'tool_calls' },
  ];
}

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot(scripts: Script[]) {
  counter = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows = [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(scripts), { models: ['mock-1'] });
      },
    },
    loopRow,
  ];
  for (const row of rows) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

const USER = (text: string): LlmMessage[] => [{ role: 'user', content: text }];

/** 模拟 submit 工具行：result 为空 → ok:false 纠错回填；否则带 submit 键 */
function registerSubmit(ctx: Context) {
  ctx.tools.register({
    name: 'submit',
    execute: (args) => {
      const result = String(args.result ?? '').trim();
      if (result === '') return { ok: false, error: '缺少 result' };
      return { ok: true, submit: { result, status: args.status === 'blocked' ? 'blocked' : 'completed' } };
    },
  });
}

describe('cr-1918 显式提交', () => {
  it('submit ok → 不进下一模型步；finish completed；text = 提交正文（末步旁白不混入）；submission 携带', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":"答案 42","status":"completed"}', '我来提交') };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('做任务') });
    expect(s2.calls).toHaveLength(0);
    expect(result.steps).toHaveLength(1);
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('答案 42');
    expect(result.submission).toEqual({ result: '答案 42', status: 'completed' });
  });

  it('submit ok:false（参数纠错回填）→ run 继续，模型下一步修正后再提交才收束', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":""}') };
    const s2: Script = { calls: [], chunks: () => callWithTextChunks('c2', 'submit', '{"result":"补上了","status":"blocked"}') };
    const s3: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2, s3]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('做任务') });
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].toolResults[0]).toMatchObject({ ok: false });
    // 第二步收到了纠错回填（模型看到错误后才修正）
    expect(s2.calls[0].messages.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'c1' });
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('补上了');
    expect(result.submission).toEqual({ result: '补上了', status: 'blocked' });
    expect(s3.calls).toHaveLength(0);
  });

  it('自然收束（无 submit）→ submission 缺席（消费面据此判「未经显式确认」）', async () => {
    const { ctx } = await boot([{ calls: [], chunks: () => textChunks('直接答') }]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(result.finish).toBe('completed');
    expect(result.submission).toBeUndefined();
    expect(result.text).toBe('直接答');
  });

  it('同一步多工具：submit 与普通工具并发 → 全部执行完才收束，submit 结果入步记录', async () => {
    const s1: Script = {
      calls: [],
      chunks: () => [
        { delta: '', toolCalls: [{ index: 0, id: 'a', name: 'echo' }, { index: 1, id: 'b', name: 'submit' }] },
        { delta: '', toolCalls: [{ index: 0, argumentsDelta: '{}' }, { index: 1, argumentsDelta: '{"result":"并发提交"}' }] },
        { delta: '', stopReason: 'tool_calls' },
      ],
    };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    registerSubmit(ctx);
    let echoed = 0;
    ctx.tools.register({ name: 'echo', execute: () => { echoed++; return { ok: true }; } });
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(echoed).toBe(1);
    expect(result.steps[0].toolResults).toHaveLength(2);
    expect(result.text).toBe('并发提交');
    expect(s2.calls).toHaveLength(0);
  });

  it('回放步（审批续跑）里带提交 → 模型步循环不起，直接收束', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({
      model: 'mock-1',
      messages: USER('q'),
      replay: [{ name: 'submit', args: { result: '回放提交' }, approvalOf: 'ap-1' }],
    });
    expect(s1.calls).toHaveLength(0);
    expect(result.steps).toHaveLength(1);
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('回放提交');
    expect(result.submission?.result).toBe('回放提交');
  });
});
