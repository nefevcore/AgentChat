// ac-durable-interaction/tests/relay.test.ts —— 回投链 relayReply（kind 无关）
//
// 三态：run 活着 → steer（注入即 consumed）/ steer 落空 → late-reply deliver
// （origin:'interaction'，入账即 consumed）/ 无执行身份、通道缺席、deliver 失败
// → dropped（记录保持 answered，boot 重放面接管）。
import { describe, it, expect, afterEach } from 'vitest';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as diRow from '../src/index.ts';
import type { DurableInteraction } from '../src/index.ts';

const booted: Array<{ fibers: Fiber[] }> = [];

interface SteerCall { handle: string; content: string; meta: unknown; display: unknown }
interface DeliverCall { agentId: string; message: string; options: Record<string, unknown> | undefined }

async function boot(extra: { steerReturns?: boolean; conversation?: true } = {}) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const steers: SteerCall[] = [];
  const deliveries: DeliverCall[] = [];
  fibers.push(await ctx.plugin(diRow as any, { backend: 'memory' }));
  if (extra.steerReturns !== undefined) {
    class LoopStub extends Service {
      constructor(c: Context) { super(c, 'agentLoop'); }
      steer(handle: string, message: { content: string }, meta?: unknown, display?: unknown): boolean {
        steers.push({ handle, content: message.content, meta, display });
        return extra.steerReturns!;
      }
    }
    fibers.push(await ctx.plugin(LoopStub as any));
  }
  if (extra.conversation) {
    class ConvStub extends Service {
      constructor(c: Context) { super(c, 'conversation'); }
      deliver(agentId: string, message: string, options?: Record<string, unknown>) {
        if ((extra as { deliverThrows?: boolean }).deliverThrows) return Promise.reject(new Error('boom'));
        deliveries.push({ agentId, message, options });
        return Promise.resolve({});
      }
    }
    fibers.push(await ctx.plugin(ConvStub as any));
  }
  booted.push({ fibers });
  return { ctx, steers, deliveries };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  }
});

const display = { injectSource: 'durable-interaction', label: '已收到用户回答', payload: { interactionId: 'x' } };
const rec = (ctx: Context, over: Partial<{ owner: string }> = {}): DurableInteraction =>
  ctx.durableInteraction.open({ key: 'conv-1', kind: 'ask_questions', payload: {}, ...(over.owner !== undefined ? over : { owner: 'bot' }) });

describe('relayReply', () => {
  it('run 活着（steer 返回 true）→ steered：meta 带执行身份，展示数据面透传，记录 consumed', async () => {
    const { ctx, steers, deliveries } = await boot({ steerReturns: true, conversation: true });
    const r = rec(ctx);
    const out = await diRow.relayReply(ctx, r, { content: '[系统通知] 已回答', display });
    expect(out).toBe('steered');
    expect(steers).toHaveLength(1);
    expect(steers[0]!.handle).toContain('bot');
    expect(steers[0]!.content).toBe('[系统通知] 已回答');
    expect(steers[0]!.meta).toEqual({ sender: 'bot', source: 'event' });
    expect(steers[0]!.display).toEqual(display);
    expect(deliveries).toHaveLength(0);
    expect(ctx.durableInteraction.get(r.id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });

  it('steer 落空 → late-reply deliver：origin interaction + 会话键 + 同一份展示数据面，记录 consumed', async () => {
    const { ctx, steers, deliveries } = await boot({ steerReturns: false, conversation: true });
    const r = rec(ctx);
    ctx.durableInteraction.reply(r.id, { answers: ['A'] });
    const out = await diRow.relayReply(ctx, r, { content: '[系统通知] 已回答', display });
    expect(out).toBe('delivered');
    expect(steers).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ agentId: 'bot', message: '[系统通知] 已回答' });
    expect(deliveries[0]!.options).toMatchObject({ origin: 'interaction', conversationId: 'conv-1', display });
    expect(ctx.durableInteraction.get(r.id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });

  it('无执行身份（旧记录缺 owner）→ dropped：不 steer 不 deliver，记录不动', async () => {
    const { ctx, steers, deliveries } = await boot({ steerReturns: true, conversation: true });
    const r = ctx.durableInteraction.open({ key: 'conv-1', kind: 'x', payload: {} });
    const out = await diRow.relayReply(ctx, r, { content: 'c', display });
    expect(out).toBe('dropped');
    expect(steers).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
    expect(ctx.durableInteraction.get(r.id)?.state).toBe('pending');
  });

  it('注入通道与会话行皆缺席 → dropped：记录保持 answered（boot 重放面接管）', async () => {
    const { ctx } = await boot();
    const r = rec(ctx);
    ctx.durableInteraction.reply(r.id, { answers: ['A'] });
    const out = await diRow.relayReply(ctx, r, { content: 'c', display });
    expect(out).toBe('dropped');
    expect(ctx.durableInteraction.get(r.id)?.state).toBe('answered');
  });

  it('deliver 失败 → dropped + warn：记录保持 answered', async () => {
    const { ctx } = await boot({ steerReturns: false, conversation: true, deliverThrows: true } as never);
    const r = rec(ctx);
    ctx.durableInteraction.reply(r.id, { answers: ['A'] });
    const out = await diRow.relayReply(ctx, r, { content: 'c', display });
    expect(out).toBe('dropped');
    expect(ctx.durableInteraction.get(r.id)?.state).toBe('answered');
  });
});
