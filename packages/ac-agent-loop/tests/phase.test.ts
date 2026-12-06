// ============================================================
// ac-agent-loop/tests/phase.test.ts —— run 相位同步读（cr-1611）
//
// agentLoop.phaseOf(conversationId)：进入模型调用前 → thinking；工具执行前
// → acting（并发一组同时在场）；run 收束 → 清除。相位是循环的状态而非通知。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import type { LoopRunPhaseFact, LoopRunRequest } from '../src/index.ts';

interface Script {
  calls: LlmChatInput[];
  chunks: (input: LlmChatInput) => LlmStreamChunk[];
}

let counter = 0;

function scriptedProvider(scripts: Script[], onCall?: () => void) {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      const idx = Math.min(scripts.length - 1, counter++);
      scripts[idx].calls.push(input);
      onCall?.();
      yield* scripts[idx].chunks(input);
    },
  });
}

function textChunks(text: string): LlmStreamChunk[] {
  return [{ delta: text.slice(0, 1) }, { delta: text.slice(1) }, { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } }];
}

function toolCallChunks(calls: Array<{ id: string; name: string; args: string }>): LlmStreamChunk[] {
  return [
    { delta: '', toolCalls: calls.map((c, index) => ({ index, id: c.id, name: c.name })) },
    ...calls.map((c, index) => ({ delta: '', toolCalls: [{ index, argumentsDelta: c.args }] })),
    { delta: '', stopReason: 'tool_calls' },
  ];
}

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot(scripts: Script[], onCall?: () => void) {
  counter = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, { name: 'mock-provider', inject: ['llm'], apply(c: Context) { c.llm.register('mock', scriptedProvider(scripts, onCall), { models: ['mock-1'] }); } }, loopRow]) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('agentLoop.phaseOf：run 相位同步读', () => {
  it('thinking → acting（并发工具一组在场）→ thinking；收束即清除', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks([{ id: 'c1', name: 'alpha', args: '{}' }, { id: 'c2', name: 'beta', args: '{}' }]) };
    const s2: Script = { calls: [], chunks: () => textChunks('完成') };
    const seenInModel: Array<LoopRunPhaseFact | undefined> = [];
    const ctx = await boot([s1, s2], () => { seenInModel.push(ctx.agentLoop.phaseOf('conv-p')); });
    const seenInTool: Array<LoopRunPhaseFact | undefined> = [];
    for (const name of ['alpha', 'beta']) {
      ctx.tools.register({
        name,
        description: '相位探针 ' + name,
        parameters: { type: 'object', properties: {} },
        async execute() {
          seenInTool.push(ctx.agentLoop.phaseOf('conv-p'));
          return { ok: true, output: { name } };
        },
      });
    }
    const request: LoopRunRequest = { model: 'mock-1', agent: 'bot', conversationId: 'conv-p', messages: [{ role: 'user', content: 'go' }] };
    expect(ctx.agentLoop.phaseOf('conv-p')).toBeUndefined(); // 未起 run
    const result = await ctx.agentLoop.run(request);
    expect(result.finish).toBe('completed');
    // 模型调用前：thinking（步 0 → 步 1，已完成步数随步进）
    expect(seenInModel.map((p) => p?.phase)).toEqual(['thinking', 'thinking']);
    expect(seenInModel.map((p) => p?.step)).toEqual([0, 1]);
    expect(seenInModel[0]?.tools).toEqual([]);
    // 工具执行前：acting——并发两个工具同组在场，带名与起跑时刻
    expect(seenInTool).toHaveLength(2);
    for (const p of seenInTool) {
      expect(p?.phase).toBe('acting');
      expect(p?.step).toBe(0);
      expect(p?.tools.map((t) => t.name)).toEqual(['alpha', 'beta']);
      expect(typeof p?.tools[0]?.startedAt).toBe('number');
      expect(p?.runId).toBe(request.runId);
    }
    expect(seenInModel[0]?.runId).toBe(request.runId);
    // 收束即清除
    expect(ctx.agentLoop.phaseOf('conv-p')).toBeUndefined();
  });

  it('无工具调用的 run：全程 thinking；按会话寻址——他会话读不到', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('直答') };
    const seen: Array<LoopRunPhaseFact | undefined> = [];
    const ctx = await boot([s1], () => { seen.push(ctx.agentLoop.phaseOf('conv-q')); });
    await ctx.agentLoop.run({ model: 'mock-1', agent: 'bot', conversationId: 'conv-q', messages: [{ role: 'user', content: 'hi' }] });
    expect(seen.map((p) => p?.phase)).toEqual(['thinking']);
    expect(ctx.agentLoop.phaseOf('conv-q')).toBeUndefined();
    expect(ctx.agentLoop.phaseOf('conv-other')).toBeUndefined();
  });

  it('中止收束同样清除相位（在途 acting 被 abort）', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks([{ id: 'c1', name: 'hold', args: '{}' }]) };
    const ctx = await boot([s1]);
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    ctx.tools.register({
      name: 'hold',
      description: '挂起探针',
      parameters: { type: 'object', properties: {} },
      async execute(_args, call) {
        call.signal?.addEventListener('abort', () => release(), { once: true });
        await held;
        return { ok: true, output: {} };
      },
    });
    const ac = new AbortController();
    const running = ctx.agentLoop.run({ model: 'mock-1', agent: 'bot', conversationId: 'conv-a', messages: [{ role: 'user', content: 'go' }], signal: ac.signal });
    for (let i = 0; i < 200 && ctx.agentLoop.phaseOf('conv-a')?.phase !== 'acting'; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(ctx.agentLoop.phaseOf('conv-a')?.phase).toBe('acting');
    ac.abort('stop');
    await running;
    expect(ctx.agentLoop.phaseOf('conv-a')).toBeUndefined();
  });
});
