// ============================================================
// concurrency-gate.test.ts —— 连接并发闸（cr-2008）
//   · 额度 = 注册 meta.maxConcurrent（正整数；缺省 / 非法 = 不限）：超额请求排队（FIFO），
//     流结束释放名额并移交队首；整个重试流占一个名额——provider 抛错同样释放（finally）
//   · 排队中被调用方中止：出队、以中止原因拒绝、llm/chat-error 如实上报、不记健康态错误
//   · replaceMeta 调额度原位生效（不 close 实例）：调大 → 排队者按新额度放行；解除 → 全放
//   · stats().concurrency：max / inflight / queued；未声明额度的 provider 该键缺席
// 脚手架：门控 mock provider（每个流登记进入后挂起直到 open(id)）——entered 序即拿到名额的序。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmProvider, LlmStreamChunk } from 'ac-llm';
import * as llmRow from '../src/index';

interface Gate {
  entered: number[];
  open: (id: number) => void;
  closed: number;
}

/** 门控 provider 工厂：每个流登记进入 → 挂起直到 open(id)；fail = 放行后抛错（不可重试） */
function gatedFactory(g: Gate, fail = false): () => LlmProvider {
  let seq = 0;
  const waits = new Map<number, () => void>();
  g.open = (id) => { waits.get(id)?.(); };
  return () => ({
    stream: async function* (): AsyncIterable<LlmStreamChunk> {
      const id = ++seq;
      g.entered.push(id);
      await new Promise<void>((resolve) => waits.set(id, resolve));
      if (fail) throw new Error('provider boom');
      yield { delta: 'r' + id, stopReason: 'stop' };
    },
    close: () => { g.closed += 1; },
  });
}

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot(meta: { models: string[]; maxConcurrent?: number }, g: Gate, fail = false): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const router = ctx.plugin(llmRow);
  await router;
  fibers.push(router);
  const row = ctx.plugin({
    name: 'mock-gated',
    inject: ['llm'],
    apply(c: Context) { c.llm.register('p', gatedFactory(g, fail), meta); },
  } as never, undefined as never);
  await row;
  fibers.push(row);
  booted.push({ ctx, fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of fibers) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

const INPUT = (signal?: AbortSignal): LlmChatInput => ({ provider: 'p', model: 'm', messages: [{ role: 'user', content: 'hi' }], ...(signal ? { signal } : {}) });
const stat = (ctx: Context) => ctx.llm.stats().find((s) => s.name === 'p')!;
/** 让在途的 microtask 链（chat → generator → acquire → provider）跑到位 */
const tick = () => new Promise<void>((r) => setTimeout(r, 10));

describe('连接并发闸（cr-2008）', () => {
  it('额度 2：第三个请求排队；首个流结束即放行队首；全部结束后在途 / 排队归零', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 2 }, g);
    const p1 = ctx.llm.chat(INPUT());
    const p2 = ctx.llm.chat(INPUT());
    await tick();
    expect(g.entered).toHaveLength(2);
    const p3 = ctx.llm.chat(INPUT());
    await tick();
    expect(g.entered).toHaveLength(2); // 排队：未进 provider
    expect(stat(ctx).concurrency).toEqual({ max: 2, inflight: 2, queued: 1 });
    const first = g.entered[0]!;
    g.open(first);
    await Promise.race([p1, p2]);
    await tick();
    expect(g.entered).toHaveLength(3); // 名额移交队首
    expect(stat(ctx).concurrency).toEqual({ max: 2, inflight: 2, queued: 0 });
    for (const id of g.entered) g.open(id);
    await Promise.all([p1, p2, p3]);
    expect(stat(ctx).concurrency).toEqual({ max: 2, inflight: 0, queued: 0 });
  });

  it('provider 抛错（不可重试）→ 名额随 finally 释放，排队者放行', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 1 }, g, true);
    const p1 = ctx.llm.chat(INPUT()).catch((e: Error) => e.message);
    await tick();
    expect(g.entered).toEqual([1]);
    const p2 = ctx.llm.chat(INPUT()).catch((e: Error) => e.message);
    await tick();
    expect(g.entered).toEqual([1]);
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 1, queued: 1 });
    g.open(1);
    expect(await p1).toBe('provider boom');
    await tick();
    expect(g.entered).toEqual([1, 2]);
    g.open(2);
    expect(await p2).toBe('provider boom');
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 0, queued: 0 });
  });

  it('排队中被调用方中止：出队、以中止原因拒绝、chat-error 如实上报、不记健康态错误', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 1 }, g);
    const errors: unknown[] = [];
    ctx.on('llm/chat-error', (_input: unknown, err: unknown) => errors.push(err));
    const p1 = ctx.llm.chat(INPUT());
    await tick();
    const ac = new AbortController();
    const p2 = ctx.llm.chat(INPUT(ac.signal));
    await tick();
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 1, queued: 1 });
    ac.abort(new Error('user stop'));
    await expect(p2).rejects.toThrow('user stop');
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 1, queued: 0 });
    expect(stat(ctx).lastError).toBeUndefined();
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('user stop');
    g.open(g.entered[0]!);
    await p1;
  });

  it('replaceMeta 调额度原位生效（不 close 实例）：调大 → 排队者按新额度放行；解除 → 全放', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 1 }, g);
    const ps = [ctx.llm.chat(INPUT())];
    await tick();
    for (let i = 0; i < 3; i++) ps.push(ctx.llm.chat(INPUT()));
    await tick();
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 1, queued: 3 });
    ctx.llm.replaceMeta('p', { models: ['m'], maxConcurrent: 3 });
    expect(stat(ctx).concurrency).toEqual({ max: 3, inflight: 3, queued: 1 }); // 同步放行两个
    await tick();
    expect(g.entered).toHaveLength(3);
    ctx.llm.replaceMeta('p', { models: ['m'] });
    expect(stat(ctx).concurrency).toBeUndefined();
    await tick();
    expect(g.entered).toHaveLength(4);
    expect(g.closed).toBe(0); // 额度变更不重挂
    for (const id of g.entered) g.open(id);
    await Promise.all(ps);
  });

  it('未声明额度 / 非法额度（0、小数、字符串）= 不限：全部直达；stats 无 concurrency 键', async () => {
    for (const bad of [undefined, 0, 1.5, '3']) {
      const g: Gate = { entered: [], open: () => {}, closed: 0 };
      const ctx = await boot({ models: ['m'], ...(bad !== undefined ? { maxConcurrent: bad as number } : {}) }, g);
      const ps = Array.from({ length: 4 }, () => ctx.llm.chat(INPUT()));
      await tick();
      expect(g.entered).toHaveLength(4);
      expect(stat(ctx).concurrency).toBeUndefined();
      for (const id of g.entered) g.open(id);
      await Promise.all(ps);
    }
  });
});
describe('跨壳仲裁器组合（cr-2009）：本地闸先取，再向宿主取', () => {
  it('宿主准许：释放先还宿主再还本地；stats 在途随流结束归零', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 1 }, g);
    const calls: string[] = [];
    let hostReleased = 0;
    ctx.llm.setSlotArbiter({
      acquire: async (p, max) => { calls.push('acquire:' + p + ':' + max); return () => { hostReleased++; }; },
      limitChanged: (p, max) => calls.push('limit:' + p + ':' + max),
    });
    const p = ctx.llm.chat(INPUT());
    await tick();
    expect(calls).toEqual(['acquire:p:1']);
    expect(g.entered).toHaveLength(1);
    g.open(g.entered[0]!);
    await p;
    expect(hostReleased).toBe(1);
    expect(stat(ctx).concurrency).toEqual({ max: 1, inflight: 0, queued: 0 });
  });

  it('宿主不可达（acquire → undefined）：只持本地名额照常放行；未声明额度不问宿主', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 2 }, g);
    const asked: string[] = [];
    ctx.llm.setSlotArbiter({ acquire: async (p) => { asked.push(p); return undefined; } });
    const ps = Array.from({ length: 3 }, () => ctx.llm.chat(INPUT()));
    await tick();
    expect(asked).toEqual(['p', 'p']); // 第三个在本地闸排队，没到宿主
    expect(g.entered).toHaveLength(2);
    for (const id of [...g.entered]) g.open(id);
    await Promise.all([ps[0]!, ps[1]!]);
    await tick(); // 本地放行第三个 → 它才问宿主
    expect(asked).toEqual(['p', 'p', 'p']);
    expect(g.entered).toHaveLength(3);
    g.open(g.entered[2]!);
    await ps[2]!;
    ctx.llm.replaceMeta('p', { models: ['m'] }); // 解除额度
    asked.length = 0;
    const p4 = ctx.llm.chat(INPUT());
    await tick();
    expect(asked).toEqual([]); // 无额度不仲裁
    g.open(g.entered[3]!);
    await p4;
  });

  it('宿主侧排队中被中止：本地名额退还、以中止原因拒绝、不进 provider', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 2 }, g);
    ctx.llm.setSlotArbiter({
      acquire: (_p, _max, signal) => new Promise<() => void>((_res, rej) => {
        signal?.addEventListener('abort', () => rej(signal.reason), { once: true });
      }),
    });
    const ac = new AbortController();
    const p = ctx.llm.chat(INPUT(ac.signal));
    await tick();
    expect(stat(ctx).concurrency).toEqual({ max: 2, inflight: 1, queued: 0 }); // 本地已占、等宿主
    expect(g.entered).toHaveLength(0);
    ac.abort(new Error('user stop'));
    await expect(p).rejects.toThrow('user stop');
    expect(stat(ctx).concurrency).toEqual({ max: 2, inflight: 0, queued: 0 }); // 本地名额退还
  });

  it('replaceMeta 调额度 → limitChanged 通知宿主（调大 / 解除）；仲裁器随注册方 fiber 卸载撤销', async () => {
    const g: Gate = { entered: [], open: () => {}, closed: 0 };
    const ctx = await boot({ models: ['m'], maxConcurrent: 1 }, g);
    const seen: Array<[string, number | undefined]> = [];
    const row = ctx.plugin({
      name: 'mock-arbiter-row',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.setSlotArbiter({ acquire: async () => undefined, limitChanged: (p, m) => seen.push([p, m]) });
      },
    } as never, undefined as never);
    await row;
    ctx.llm.replaceMeta('p', { models: ['m'], maxConcurrent: 3 });
    ctx.llm.replaceMeta('p', { models: ['m'] });
    expect(seen).toEqual([['p', 3], ['p', undefined]]);
    await row.dispose();
    ctx.llm.replaceMeta('p', { models: ['m'], maxConcurrent: 2 });
    expect(seen).toHaveLength(2); // 卸载后不再通知
  });
});
