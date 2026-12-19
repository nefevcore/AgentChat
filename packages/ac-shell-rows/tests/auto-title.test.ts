// ============================================================
// auto-title.test.ts —— 壳侧会话命名行（cr-672）：首步后 LLM 概括 →
// 标题请求信封 → 邮局（本测监听真 ipc，帧捕获断言）；幂等 / 回落 / 无邮局
// 三面。cr-1179：会话键闸（uuid 形 singles 键才命名）。数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, FiberStates, type Fiber } from '@agentchat/cordis';
import { makeAutoTitleRow } from '../src/auto-title.ts';
import { listenIpc, type IpcServer } from 'ac-envelope-core';
import { socketPathFor, type Envelope } from 'ac-envelope-core';

const ROOT = path.resolve('sandbox', 'test-auto-title-' + process.pid);

// singles 键恒 uuid 形（cr-1179 闸后非此形直接不挂账——uuid 负例在「非用户会话」用例）

interface ChatCall { model: string; messages: Array<{ role: string; content: string }>; [key: string]: unknown }

class StubLlm extends Service {
  readonly calls: ChatCall[] = [];
  reply = '会话命名标题';
  fail = false;
  constructor(ctx: Context) { super(ctx, 'llm'); }
  async chat(input: ChatCall): Promise<{ text: string }> {
    this.calls.push(input);
    if (this.fail) throw new Error('provider down');
    return { text: this.reply };
  }
}

beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

async function waitFor(fn: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

const runRequest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  model: 'mock',
  messages: [{ role: 'user', content: '继续 AgentChat preview 轨' }],
  conversationId: '11111111-1111-4111-8111-111111111111',
  sender: 'user',
  source: 'user',
  ...over,
});

const step = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  index: 0, text: '', reasoning: '用户在继续 preview 轨的重建工作', toolCalls: [], ...over,
});

const envelopeOf = (conversationId = '11111111-1111-4111-8111-111111111111'): Record<string, unknown> => ({ conversationId, sender: 'user', source: 'user' });

async function boot(postOfficeAddress?: string) {
  const ctx = new Context();
  const llmFiber = ctx.plugin(class extends StubLlm { constructor(c: Context) { super(c); } });
  await llmFiber;
  const rowFiber = ctx.plugin(makeAutoTitleRow({ dataRoot: ROOT, agentId: 'alpha', ...(postOfficeAddress !== undefined ? { postOfficeAddress } : {}) }));
  await rowFiber;
  expect(rowFiber.state).toBe(FiberStates.ACTIVE);
  const emit = (event: string, ...args: unknown[]): void => { (ctx.emit as unknown as (e: string, ...a: unknown[]) => void)(event, ...args); };
  return { ctx, llm: (ctx as unknown as { llm: StubLlm }).llm, emit, fibers: [rowFiber, llmFiber] as Fiber[] };
}

async function dispose(fibers: Fiber[]): Promise<void> {
  for (const f of fibers) if (f.uid !== null) await f.dispose();
}

describe('壳侧会话命名行（cr-672）', () => {
  it('首步后生成：素材 = 首条用户消息 + Agent 首步思考 → 标题请求信封送达', async () => {
    const address = socketPathFor(ROOT, 'post-office');
    const frames: unknown[] = [];
    const server: IpcServer = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      h.emit('loop/run-started', runRequest());
      h.emit('loop/after-step', 'alpha', step(), envelopeOf());
      await waitFor(() => frames.length > 0);
      const frame = frames[0] as { svc: string; reqId: string; payload: { conversationId: string; title: string; agent: string } };
      expect(frame.svc).toBe('title.set');
      expect(frame.payload).toMatchObject({ conversationId: '11111111-1111-4111-8111-111111111111', title: '会话命名标题', agent: 'alpha' });
      // 思考禁用双词汇 + 素材含用户消息与 Agent 首步思考
      expect(h.llm.calls).toHaveLength(1);
      expect(h.llm.calls[0]).toMatchObject({ model: 'mock', thinking: { type: 'disabled' }, reasoning_effort: 'none' });
      expect(h.llm.calls[0]!.messages[0]!.content).toContain('用户在继续 preview 轨的重建工作');
      // 同代第二轮不再重算（已处置集合）
      h.emit('loop/run-started', runRequest());
      h.emit('loop/after-step', 'alpha', step(), envelopeOf());
      await new Promise((r) => setTimeout(r, 100));
      expect(h.llm.calls).toHaveLength(1);
      expect(frames).toHaveLength(1);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  it('盘上已有标题（含用户手改）→ 不生成不投递', async () => {
    const dir = path.join(ROOT, 'meta', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '11111111-1111-4111-8111-111111111111.json'), JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', title: '手改标题' }), 'utf-8');
    const address = socketPathFor(ROOT, 'po-existing');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      h.emit('loop/run-started', runRequest());
      h.emit('loop/after-step', 'alpha', step(), envelopeOf());
      await new Promise((r) => setTimeout(r, 120));
      expect(h.llm.calls).toHaveLength(0);
      expect(frames).toHaveLength(0);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  it('非用户会话 / 机制 run / 日期快照行首消息 → 不定名', async () => {
    const address = socketPathFor(ROOT, 'po-gates');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      h.emit('loop/run-started', runRequest({ conversationId: 'tester~tester', source: 'agent' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('tester~tester'));
      h.emit('loop/run-started', runRequest({ conversationId: 'mech', meta: { 'archive-review': true } }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('mech'));
      // cr-1179：注入自会话/对桶键的 run 是 user source——键非 uuid 形即不挂账（title.set 必被宿主拒收）
      h.emit('loop/run-started', runRequest({ conversationId: 'tester~tester' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('tester~tester'));
      h.emit('loop/run-started', runRequest({ conversationId: 'sub_run-code-1' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('sub_run-code-1'));
      h.emit('loop/run-started', runRequest({ conversationId: 'dated', messages: [{ role: 'user', content: '[当前时间] 2026-10-24 周五' }] }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('dated'));
      await new Promise((r) => setTimeout(r, 120));
      expect(h.llm.calls).toHaveLength(0);
      expect(frames).toHaveLength(0);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  // cr-1889（run-origin-vocabulary-plan §2.6 / H4）：命名判据改读会话身份 + 本轮说话人——
  // task / inbound 会话恒静音（即便运营者在本轮说话）；机制轮（timer …）source=event 静音。
  it('cr-1889：任务 / 判定会话恒静音（含运营者介入轮）；single 里的 timer 轮静音', async () => {
    const address = socketPathFor(ROOT, 'po-cr1889');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      h.emit('loop/run-started', runRequest({ conversationId: '44444444-4444-4444-8444-444444444444', sessionOrigin: 'task', origin: 'direct', source: 'user' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('44444444-4444-4444-8444-444444444444'));
      h.emit('loop/run-started', runRequest({ conversationId: '55555555-5555-4555-8555-555555555555', sessionOrigin: 'inbound', origin: 'direct', source: 'user' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('55555555-5555-4555-8555-555555555555'));
      h.emit('loop/run-started', runRequest({ conversationId: '66666666-6666-4666-8666-666666666666', sessionOrigin: 'direct', origin: 'timer', source: 'event' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('66666666-6666-4666-8666-666666666666'));
      await new Promise((r) => setTimeout(r, 120));
      expect(h.llm.calls).toHaveLength(0);
      expect(frames).toHaveLength(0);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  it('cr-1889：存量 sessionOrigin=viewer 读侧同 direct——用户轮照常命名', async () => {
    const address = socketPathFor(ROOT, 'po-cr1889-legacy');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      h.emit('loop/run-started', runRequest({ conversationId: '77777777-7777-4777-8777-777777777777', sessionOrigin: 'viewer', origin: 'direct' }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('77777777-7777-4777-8777-777777777777'));
      await waitFor(() => frames.length > 0);
      expect(frames).toHaveLength(1);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  it('LLM 失败 → 截断回落标题（24 字上限 + 省略号）仍投递', async () => {
    const address = socketPathFor(ROOT, 'po-fallback');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    h.llm.fail = true;
    try {
      const long = '这是一条非常长的用户消息'.repeat(4);
      h.emit('loop/run-started', runRequest({ conversationId: '22222222-2222-4222-8222-222222222222', messages: [{ role: 'user', content: long }] }));
      h.emit('loop/after-step', 'alpha', step(), envelopeOf('22222222-2222-4222-8222-222222222222'));
      await waitFor(() => frames.length > 0);
      const title = (frames[0] as Envelope & { payload: { title: string } }).payload.title;
      expect(title.endsWith('…')).toBe(true);
      expect(title.length).toBe(25);
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
  });

  it('run 无步完成（after-run 兜底）→ 截断回落仍投递；无邮局形态恒不命名', async () => {
    const address = socketPathFor(ROOT, 'po-after-run');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { reqId: (frame as { reqId?: string }).reqId ?? '', ok: true, result: { applied: true } }; });
    const h = await boot(address);
    try {
      // after-run 兜底同样走 LLM（只是没有 Agent 首步素材——素材面缺省）
      h.emit('loop/run-started', runRequest({ conversationId: '33333333-3333-4333-8333-333333333333' }));
      h.emit('loop/after-run', runRequest({ conversationId: '33333333-3333-4333-8333-333333333333' }));
      await waitFor(() => frames.length > 0);
      expect((frames[0] as Envelope & { payload: { title: string } }).payload.title).toBe('会话命名标题');
      expect(h.llm.calls).toHaveLength(1);
      expect(h.llm.calls[0]!.messages[0]!.content).not.toContain('Agent 的初步思考');
    } finally {
      await dispose(h.fibers);
      await server.close();
    }
    const offline = await boot();
    try {
      offline.emit('loop/run-started', runRequest());
      offline.emit('loop/after-step', 'alpha', step(), envelopeOf());
      await new Promise((r) => setTimeout(r, 100));
      expect(offline.llm.calls).toHaveLength(0);
    } finally {
      await dispose(offline.fibers);
    }
  });
});
