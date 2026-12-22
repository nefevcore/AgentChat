// ============================================================
// ac-agent-loop M9：steer 注入 / started 通知事件 / interrupted 中断
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmMessage, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from '../src/index';
import * as toolsRow from 'ac-tools';
import { wrapSystemReminder } from 'ac-core-utils';

// ---- 脚手架（同 loop.test.ts：脚本化 provider，第 n 次调用出第 n 套片） ----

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

function textChunks(text: string, usage = { prompt: 1, completion: 1 }): LlmStreamChunk[] {
  return [{ delta: text.slice(0, 1) }, { delta: text.slice(1) }, { delta: '', stopReason: 'stop', usage }];
}

function toolCallChunks(id: string, name: string, args: string): LlmStreamChunk[] {
  return [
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

describe('steer 注入（Service 方法，ADR-1）', () => {
  it('run 中注入 → 下一步消息含注入内容；run 结束后队列回收', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'steer_now', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('完成') };
    const { ctx } = await boot([s1, s2]);
    ctx.tools.register({
      name: 'steer_now',
      execute: () => {
        // 工具执行中注入（对齐 src pushSteer 竞态场景）
        const ok = ctx.agentLoop.steer('a1', { role: 'user', content: '中途插入指令' });
        expect(ok).toBe(true);
        return { ok: true };
      },
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('开始'),
      conversationId: 'a1',
    });
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(2);
    const contents = s2.calls[0].messages.map((m) => m.content);
    expect(contents).toContain(wrapSystemReminder('中途插入指令')); // cr-1101：消费点统一包裹
    // run 已收束 → 同地址无活跃 run
    expect(ctx.agentLoop.steer('a1', { role: 'user', content: '迟到的' })).toBe(false);
  });

  it('末轮注入不丢失：自然收束步之后仍有 steer → 追加一步消费', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('先回答一半') };
    const s2: Script = { calls: [], chunks: () => textChunks('补充完成') };
    const { ctx } = await boot([s1, s2]);
    let stepSeen = 0;
    ctx.on('loop/before-step', (call, next) => {
      // 首步的 before-step 阶段注入：本步排水已过 → 留给下一步（末轮场景）
      if (stepSeen++ === 0) {
        ctx.agentLoop.steer('a1', { role: 'user', content: '等等，还有一件事' });
      }
      return next();
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      conversationId: 'a1',
    });
    expect(result.steps).toHaveLength(2); // 末轮 steer 驱动追加一步
    expect(result.text).toBe('补充完成');
    expect(s2.calls[0].messages.map((m) => m.content)).toContain(wrapSystemReminder('等等，还有一件事'));
  });

  it('cr-971/cr-1251 消费点事件：inject-consumed 在注入并入下一步请求的边界发出（不在受理时）', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'probe_tool', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('完成') };
    const { ctx } = await boot([s1, s2]);
    const events: Array<{ at: string; requestId?: string }> = [];
    ctx.on('loop/inject-consumed', (agent, conversationId, runId, consumed) => {
      expect(agent).toBe('a1');
      expect(runId).toBeTruthy();
      void conversationId;
      for (const c of consumed) events.push({ at: 'consumed', requestId: c.meta.requestId });
    });
    ctx.tools.register({
      name: 'probe_tool',
      execute: () => {
        // 工具执行中注入（步1 在飞）——受理此刻不发事件
        const ok = ctx.agentLoop.steer('a1', { role: 'user', content: '插话' }, { requestId: 'req-1' });
        expect(ok).toBe(true);
        expect(events).toHaveLength(0); // 受理 ≠ 消费：事件未发
        return { ok: true };
      },
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('开始'),
      conversationId: 'a1',
    });
    expect(result.finish).toBe('completed');
    // 消费事件恰一次、requestId 随行、时序 = 步2 请求前（注入已在步2 消息里）
    expect(events).toEqual([{ at: 'consumed', requestId: 'req-1' }]);
    expect(s2.calls[0].messages.map((m) => m.content)).toContain(wrapSystemReminder('插话'));
  });

  it('before-run 阶段即可注入（注册先于拦截链）→ 首步消费', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('ok') };
    const { ctx } = await boot([s1]);
    ctx.on('loop/before-run', (call, next) => {
      ctx.agentLoop.steer('a1', { role: 'user', content: '开跑前注入' });
      return next();
    });
    await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', messages: USER('q'), conversationId: 'a1' });
    expect(s1.calls[0].messages.map((m) => m.content)).toContain(wrapSystemReminder('开跑前注入'));
  });

  it('群聊地址按参与者区分：同组两个 agent 各自独立队列', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'steer_b', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('b 的回答') };
    const { ctx } = await boot([s1, s2]);
    ctx.tools.register({
      name: 'steer_b',
      execute: () => {
        // 向"组内另一个参与者"注入 → 地址不同 → false
        expect(ctx.agentLoop.steer('g1~b1', { role: 'user', content: 'x' })).toBe(false);
        expect(ctx.agentLoop.steer('g1~a1', { role: 'user', content: '给 a1 的' })).toBe(true);
        return { ok: true };
      },
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      conversationId: 'g1',
    });
    expect(result.finish).toBe('completed');
    expect(s2.calls[0].messages.map((m) => m.content)).toContain(wrapSystemReminder('给 a1 的'));
  });

  it('agent 缺省（subagent 直连形态）→ 无地址，steer 不适用', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('ok') };
    const { ctx } = await boot([s1]);
    await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(ctx.agentLoop.steer('a1', { role: 'user', content: 'x' })).toBe(false);
  });

  // ---- D3（2026-08-31 审计）：收尾窗口吞消息 ----

  it('D3 回归：收束封口——transform-run 窗口内 steer 返回 false（回落 next-run，不 ack 后丢弃）', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('done') };
    const { ctx } = await boot([s1]);
    const late: boolean[] = [];
    const dropped: number[] = [];
    ctx.on('loop/transform-run', (payload, next) => {
      // 收束判定已过（自然 stop）→ 迟到注入不再受理（此前 true + ack
      // 已注入 → finally 删队列，本轮永不消费）
      late.push(ctx.agentLoop.steer('a1', { role: 'user', content: '迟到' }));
      return next();
    });
    ctx.on('loop/steer-dropped', (_a, _c, _h, d) => dropped.push(d.length));
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      conversationId: 'a1',
    });
    expect(result.finish).toBe('completed');
    expect(late).toEqual([false]); // 封口拒绝——调用方（ac-conversation）回落 next-run
    expect(dropped).toEqual([]); // 拒绝的注入不进残余观测
  });

  it('D3 回归：before-run veto 窗口的已入队注入 → loop/steer-dropped 观测（不重投）', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('不应出现') };
    const { ctx } = await boot([s1]);
    const dropped: Array<{ message: LlmMessage; sender?: string; source?: string }> = [];
    ctx.on('loop/steer-dropped', (agent, _conv, handle, d) => {
      expect(agent).toBe('a1');
      expect(handle).toBe('a1');
      dropped.push(...d);
    });
    ctx.on('loop/before-run', (_call, _next) => {
      // run 受理后、veto 决策点前注入（真实窗口：拦截器异步判定中）
      expect(ctx.agentLoop.steer('a1', { role: 'user', content: '注入后 veto' }, { sender: 'user', source: 'user' })).toBe(true);
      return Promise.resolve({
        steps: [],
        text: '[被拦]',
        finish: 'veto' as const,
        usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
      });
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      conversationId: 'a1',
    });
    expect(result.finish).toBe('veto');
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ message: { role: 'user', content: '注入后 veto' }, sender: 'user', source: 'user' });
    expect(s1.calls).toHaveLength(0);
  });

  // cr-1946：一步即收束的 run（submit 即停 / max-steps / 模型自然停）——steer 受理成功
  // 但没有下一个模型步消费它：此前随 finally 的 dropped 只发观测、零订阅方 = 黑洞
  //（真机 2026-12-22：inbound 结束通知 steer 进归档整理轮从未被消费）。
  // cr-1946：submit 收束（一步即停——真机形态：归档整理轮 tools.session_digest 提交即 break）
  // 不看 pendingSteer：工具执行期间受理的 steer 没有下一个模型步消费。此前随 finally 的 dropped
  // 只发观测、零订阅方 = 黑洞。改：封口时仍在队列的注入 → loop/steer-leftover（订阅方转投）。
  it('cr-1946：submit 收束前受理的 steer 未消费 → loop/steer-leftover 转投（载荷带 requestId）；不再走 steer-dropped', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'do_submit', '{}') };
    const { ctx } = await boot([s1]);
    const leftover: Array<{ message: LlmMessage; requestId?: string }> = [];
    const dropped: number[] = [];
    ctx.on('loop/steer-leftover', (agent, conv, run, items) => {
      expect(agent).toBe('a1');
      expect(conv).toBe('a1');
      expect(run).toEqual(expect.any(String));
      for (const it of items) leftover.push({ message: it.message, requestId: it.meta?.requestId });
    });
    ctx.on('loop/steer-dropped', (_a, _c, _h, d) => dropped.push(d.length));
    ctx.tools.register({
      name: 'do_submit',
      execute: () => {
        // 工具执行中注入（真机：结束通知在整理轮 session_digest 执行的 2 秒窗口内到达）
        expect(ctx.agentLoop.steer('a1', { role: 'user', content: '结束通知' }, { sender: 'event', source: 'event', requestId: 'inbound-digest-1' })).toBe(true);
        return { ok: true, submit: { result: '总结', status: 'completed' } };
      },
    });
    const result = await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', messages: USER('q'), conversationId: 'a1', tools: ['do_submit'], deliverable: { kind: 'summary', via: 'do_submit', stop: true } });
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(1); // 提交即停——没有为 steer 追加一步
    expect(result.submission?.result).toBe('总结');
    expect(leftover).toEqual([{ message: { role: 'user', content: '结束通知' }, requestId: 'inbound-digest-1' }]);
    expect(dropped).toEqual([]); // 已转投——不走 dropped 残余观测
  });

  it('cr-1946 对照：自然收束步之后仍有 steer → 追加一步消费（既有语义不变），无 leftover', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('先回答一半') };
    const s2: Script = { calls: [], chunks: () => textChunks('补充完成') };
    const { ctx } = await boot([s1, s2]);
    const leftover: number[] = [];
    ctx.on('loop/steer-leftover', () => leftover.push(1));
    let stepSeen = 0;
    ctx.on('loop/before-step', (call, next) => {
      // 首步 before-step 注入（本步排水已过 → 留给下一步消费）
      if (stepSeen++ === 0) ctx.agentLoop.steer('a1', { role: 'user', content: '补充' }, { requestId: 'r-normal' });
      return next();
    });
    const result = await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', messages: USER('q'), conversationId: 'a1' });
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(2);
    expect(leftover).toEqual([]);
  });
});

describe('loop/run-started 与 loop/step-started（emit 通知）', () => {
  it('顺序：run-started → step-started×N → after-run；载荷正确', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'echo', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('完成') };
    const { ctx } = await boot([s1, s2]);
    ctx.tools.register({ name: 'echo', execute: () => ({ ok: true }) });
    const order: string[] = [];
    let stepMessages = 0;
    ctx.on('loop/run-started', (request) => order.push(`run:${request.agent}:${request.conversationId}`));
    ctx.on('loop/step-started', (_agent, index, messages) => {
      order.push(`step:${index}`);
      stepMessages = messages.length;
    });
    ctx.on('loop/after-run', (_req, result) => order.push(`after:${result.finish}`));
    await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      conversationId: 'a1',
    });
    expect(order).toEqual(['run:a1:a1', 'step:0', 'step:1', 'after:completed']);
    expect(stepMessages).toBeGreaterThan(0); // 载荷 = 实际送入模型的消息
  });

  it('veto → run-started 不发（before-run 未通过）', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('不应出现') };
    const { ctx } = await boot([s1]);
    let started = 0;
    ctx.on('loop/run-started', () => started++);
    ctx.on('loop/before-run', () =>
      Promise.resolve({ steps: [], text: '[拦截]', finish: 'veto' as const, usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 } }),
    );
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(result.finish).toBe('veto');
    expect(started).toBe(0);
  });
});

describe('finish:interrupted（ADR-2 最小中断方案）', () => {
  it('预中止 signal → 零步收尾，finish interrupted + interruptReason', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('不应出现') };
    const { ctx } = await boot([s1]);
    const controller = new AbortController();
    controller.abort();
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      signal: controller.signal,
    });
    expect(result.finish).toBe('interrupted');
    expect(result.steps).toHaveLength(0);
    // Node 的无参 abort() 自带 DOMException reason（"This operation was aborted"）
    expect(result.interruptReason?.type).toBe('user-abort');
    expect(typeof result.interruptReason?.reason).toBe('string');
    expect(s1.calls).toHaveLength(0); // LLM 未被调用
  });

  it('run 中中止（工具执行期 abort）→ 保留已完成步，interruptReason 带细节', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'abort_now', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('不应出现') };
    const { ctx } = await boot([s1, s2]);
    const controller = new AbortController();
    ctx.tools.register({
      name: 'abort_now',
      execute: () => {
        controller.abort(new Error('用户取消了'));
        return { ok: true };
      },
    });
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'mock-1',
      messages: USER('q'),
      signal: controller.signal,
    });
    expect(result.finish).toBe('interrupted');
    expect(result.steps).toHaveLength(1); // 已完成步保留
    expect(result.interruptReason).toEqual({ type: 'user-abort', reason: '用户取消了' });
    expect(s2.calls).toHaveLength(0); // 下一步未发生
  });

  it('interrupted run 仍走 transform-run + after-run（事件面闭合）', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('ok') };
    const { ctx } = await boot([s1]);
    const controller = new AbortController();
    controller.abort();
    let afterFinish = '';
    ctx.on('loop/after-run', (_req, result) => (afterFinish = result.finish));
    const result = await ctx.agentLoop.run({
      model: 'mock-1',
      messages: USER('q'),
      signal: controller.signal,
    });
    expect(result.finish).toBe('interrupted');
    expect(afterFinish).toBe('interrupted');
  });

  it('LLM 流中段 abort 抛错（fetch AbortError 形态）→ interrupted 而非 error', async () => {
    // subagent 看门狗超时直达传输层：fetch abort 抛 AbortError——signal
    // 已中止即中断，不落 error（此前误标 error:"This operation was
    // aborted"，ac-subagent 据此错报终态）
    const { ctx } = await boot([]);
    ctx.llm.register('aborting', () => ({
      stream: async function* (input: { signal?: AbortSignal }) {
        yield { delta: 'partial' };
        await new Promise((r) => setTimeout(r, 30));
        if (input.signal?.aborted) {
          const e = new Error('This operation was aborted');
          e.name = 'AbortError';
          throw e;
        }
        yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
      },
    }), { models: ['abort-1'] });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('看门狗超时')), 10);
    const result = await ctx.agentLoop.run({
      agent: 'a1',
      model: 'abort-1',
      messages: USER('q'),
      signal: controller.signal,
    });
    expect(result.finish).toBe('interrupted');
    expect(result.error).toBeUndefined();
    expect(result.interruptReason).toEqual({ type: 'user-abort', reason: '看门狗超时' });
  });

});

describe('steer replay 分档（cr-1104 注册制）', () => {
  it('meta.replay=original → 消费点不包裹（裸文进数组）；缺省包裹', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'steer_decl', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('完成') };
    const { ctx } = await boot([s1, s2]);
    ctx.tools.register({
      name: 'steer_decl',
      execute: () => {
        ctx.agentLoop.steer('a1', { role: 'user', content: '裸文注入' }, { replay: 'original' });
        ctx.agentLoop.steer('a1', { role: 'user', content: '缺省注入' });
        return { ok: true };
      },
    });
    await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', messages: USER('开始'), conversationId: 'a1' });
    const contents = s2.calls[0]!.messages.map((m) => m.content);
    expect(contents).toContain('裸文注入'); // cr-1104:声明 original 裸文
    expect(contents).toContain(wrapSystemReminder('缺省注入')); // 缺省 wrapper
  });
});
