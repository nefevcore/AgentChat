// ============================================================
// ticket-ledger.test.ts —— 任务账 B1（cr-1599）：inbound 行装配账
//
// 覆盖 superagent-tickets-plan §六 B1 验证目标：账在场而派活路径未改 / 开关
// 关闭（无文件、RPC disabled）/ 坏文件不阻断启动 / 宿主重启后账面不变；外加
// §3.1 帧与 interaction 分流、§3.7 启动对账、§9 inbound/tickets 读面与控面。
// 本批派活路径不登记——票面经盘面（TicketTable.toJSON 形态）或 svc['tickets'] 播种。
// fake adapter + fake postOffice（不起真壳真网络）；数据根恒 sandbox/（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import { TicketTable, type Ticket, type TicketDispatch } from 'ac-ticket-core';
import type { ChannelAdapter, InboundMessage } from 'ac-inbound-core';
import { InboundService, type PostOfficeLike } from '../src/service.ts';

const ROOT = path.join('sandbox', 'test-inbound-tickets-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));
const TICKETS_FILE = path.join(ROOT, 'meta', 'inbound-tickets.json');
const RECEPTION_ROWS = { include: ['host-face-client'] };
const SCOPE = { channel: 'qq', openid: 'u1' };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json')); // 行目录投影（writeAgentConfig 的 capability 源）
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** fake 适配器：捕获 onMessage 回调 + 记录出向发送（service.test.ts 同形） */
class FakeAdapter implements ChannelAdapter {
  readonly id = 'fake';
  onMessage: ((m: InboundMessage) => void) | null = null;
  readonly sent: Array<{ to: string; text: string; msgRef?: string }> = [];
  started = false;
  async start(opts: { onMessage: (m: InboundMessage) => void }): Promise<void> { this.onMessage = opts.onMessage; this.started = true; }
  async send(to: { id: string }, text: string, msgRef?: string): Promise<{ ok: boolean }> {
    this.sent.push({ to: to.id, text, ...(msgRef !== undefined ? { msgRef } : {}) });
    return { ok: true };
  }
  stop(): void { this.started = false; }
}

/** fake 邮局：捕获 dispatch 的信封 */
class FakePostOffice implements PostOfficeLike {
  readonly dispatched: Array<Record<string, unknown>> = [];
  async dispatch(envelope: unknown): Promise<unknown> { this.dispatched.push(envelope as Record<string, unknown>); return []; }
}

interface Harness {
  ctx: Context;
  svc: InboundService;
  adapter: FakeAdapter;
  po: FakePostOffice;
  /** inbound/tickets RPC 往返（webServer 桩收集的处理器） */
  tickets(p?: unknown): Promise<unknown>;
  setInbound(over: Record<string, unknown>): void;
  dispose(): Promise<void>;
}

const CHANNEL = {
  id: 'qq', adapter: 'fake', receptionAgentId: 'admin', allowFrom: ['u1'],
  receptionTimeoutMs: 60_000, pendingTimeoutMs: 600_000, maxReplyChars: 100,
  digestMode: 'off', // 终稿直发（既有用例口径）；通知链路不在本账范围
  route: { allowedTargets: '*', templates: {} },
  mergeWindowMs: 0, // 立即投递
};

/** setup：装行前的上下文定制（如 logger 间谍）——构造期日志也要能捕到 */
async function boot(over: Record<string, unknown> = {}, setup?: (ctx: Context) => void): Promise<Harness> {
  writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
  const adapter = new FakeAdapter();
  const po = new FakePostOffice();
  const ctx = new Context();
  const calls = new Map<string, (p: unknown) => unknown>();
  ctx.provide('webServer', { registerRpc: (n: string, h: (p: unknown) => unknown) => { calls.set(n, h); } } as never);
  setup?.(ctx);
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter } }); }
  });
  await Promise.all([f1, f2]);
  const setInbound = (o: Record<string, unknown>): void => {
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { channels: [{ ...CHANNEL, ...o }] });
  };
  setInbound(over);
  return {
    ctx, svc: ctx.get('inbound') as InboundService, adapter, po, setInbound,
    tickets: (p?: unknown) => Promise.resolve(calls.get('inbound/tickets')!(p)),
    async dispose() { await f2.dispose(); await f1.dispose(); },
  };
}

const MSG = (over: Partial<InboundMessage> = {}): InboundMessage => ({
  channel: 'qq', from: { id: 'u1', name: '小明' }, text: '你好', msgId: 'm-1', at: Date.now(), ...over,
});

/* IM 往返：入站 → 判定投递 → run 绑定 → 终稿回发（改前行为的水准基线） */
async function imRoundTrip(h: Harness): Promise<void> {
  h.adapter.onMessage!(MSG());
  await sleep(50);
  const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
  runStarted(h, conv, 'rt-1', { inboundRequestId: 'qqb-m-1' });
  runSettled(h, conv, 'rt-1', 'stop', '这是回复');
  await sleep(50);
}

/**
 * 播种盘面（TicketTable.toJSON 形态）：首票 tk-1 = 一条在飞派活 qd-1（未绑 run）；
 * build 追加改写（绑 run / 结算 / 第二票…）——ticketId 依铸造序 tk-1、tk-2…
 */
function seedFile(build: (t: TicketTable) => void = () => {}, conversationId = 'conv-a'): void {
  let n = 0;
  const t = new TicketTable({ issueId: () => 'tk-' + (++n), now: () => 1_700_000_000_000 });
  t.register({ scope: SCOPE, requestId: 'qd-1', conversationId, delivery: 'queue', decision: '整理周报', origin: 'qqb-m-1' });
  build(t);
  fs.mkdirSync(path.dirname(TICKETS_FILE), { recursive: true });
  fs.writeFileSync(TICKETS_FILE, JSON.stringify(t.toJSON()), 'utf8');
}

const rawTickets = (): Ticket[] => JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8')) as Ticket[];
function ticketOf(ticketId: string): Ticket {
  const hit = rawTickets().find((t) => t.ticketId === ticketId);
  if (hit === undefined) throw new Error('盘面无票：' + ticketId);
  return hit;
}
function dispatchOf(t: Ticket, requestId: string): TicketDispatch {
  const d = t.dispatches.find((x) => x.requestId === requestId);
  if (d === undefined) throw new Error('票面无派活：' + requestId);
  return d;
}

/** 帧面（post-office/frame-projected——宿主侧观察面，args[0] 为载荷） */
function runStarted(h: Harness, conversationId: string, run: string, meta: Record<string, unknown>): void {
  h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId, run, meta }] } } });
}
function runSettled(h: Harness, conversationId: string, run: string, finish: string, text = ''): void {
  h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId, run, finish, text }] } } });
}
const interaction = (id: string, key = 'conv-a', kind = 'ask_questions') => ({
  id, key, kind, payload: {}, state: 'pending' as const, createdAt: 1, updatedAt: 1, // DurableInteraction 全字段（ctx.emit 按事件契约校验）
});

/** 会话账本（对账回读面）：agents/<agent>/sessions/<conv>/messages.jsonl */
function writeLedger(conversationId: string, rows: Array<Record<string, unknown>>): void {
  const dir = path.join(ROOT, 'agents', 'worker', 'sessions', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

interface ListResult { disabled: boolean; tickets?: Ticket[]; omitted?: number }
interface ActResult { disabled?: boolean; ok?: boolean; error?: string; revoked?: string[] }
const list = async (h: Harness, p: Record<string, unknown> = {}): Promise<ListResult> => (await h.tickets(p)) as ListResult;
const act = async (h: Harness, p: Record<string, unknown>): Promise<ActResult> => (await h.tickets(p)) as ActResult;

describe('任务账 B1：在场与开关（§3.7）', () => {
  it('缺省开：账在场（RPC list → disabled:false）；无票不建文件；IM 链路与改前一致', async () => {
    const h = await boot();
    try {
      expect(await list(h)).toEqual({ disabled: false, tickets: [], omitted: 0 });
      expect(fs.existsSync(TICKETS_FILE)).toBe(false); // 变更才落盘（与配对表同）
      await imRoundTrip(h);
      expect(h.po.dispatched).toHaveLength(1);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
      expect(fs.existsSync(TICKETS_FILE)).toBe(false); // 无 ticketId 的帧不进账
    } finally { await h.dispose(); }
  });

  it('开关关闭：不加载、不写文件、RPC 返回 disabled（list / stop / retry 一律）；IM 收发不受影响', async () => {
    const h = await boot({ ticketLedger: { enabled: false } });
    try {
      expect(h.adapter.started).toBe(true);
      expect(h.svc['tickets']).toBeUndefined(); // 不加载
      for (const p of [{}, { action: 'stop', ticketId: 'tk-1' }, { action: 'retry', ticketId: 'tk-1' }]) {
        expect(await h.tickets(p)).toEqual({ disabled: true });
      }
      // 关闭期间帧 / 交互 / 入站消息照常流动：账面零动作、零报错
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      runSettled(h, 'conv-a', 'r1', 'stop', 'x');
      h.ctx.emit('durable-interaction/opened', interaction('ask-1'));
      h.ctx.emit('durable-interaction/replied', interaction('ask-1'));
      h.ctx.emit('durable-interaction/closed', interaction('ask-1'));
      await imRoundTrip(h);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
      expect(fs.existsSync(TICKETS_FILE)).toBe(false); // 全程无 meta/inbound-tickets.json
    } finally { await h.dispose(); }
    expect(fs.existsSync(TICKETS_FILE)).toBe(false); // 收束落盘也不写
  });

  it('开关关闭：盘上已有账也不加载——文件原样不动（重开时才载回）', async () => {
    seedFile();
    const before = fs.readFileSync(TICKETS_FILE, 'utf8');
    const h = await boot({ ticketLedger: { enabled: false } });
    try {
      runSettled(h, 'conv-a', 'r1', 'stop', 'x');
      await act(h, { action: 'stop', ticketId: 'tk-1' });
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
    } finally { await h.dispose(); }
    expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
  });

  it('开关热切换（行摘除语义）：关 → disabled、期间帧不写盘而 IM 往返照常；再开 → 账面从盘原样载回', async () => {
    seedFile();
    const h = await boot();
    try {
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
      h.setInbound({ ticketLedger: { enabled: false } });
      expect(await h.tickets({})).toEqual({ disabled: true });
      expect(h.adapter.started).toBe(true); // 通道不因账开关重启
      const snap = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, 'conv-a', 'r1', 'stop', 'x');
      await imRoundTrip(h);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(snap);
      h.setInbound({});
      const res = await list(h);
      expect(res.disabled).toBe(false);
      expect(dispatchOf(res.tickets![0], 'qd-1')).toMatchObject({ runId: 'r1' });
      expect(dispatchOf(res.tickets![0], 'qd-1').outcome).toBeUndefined(); // 关闭期间丢的收束帧不补（无账本行可对）
    } finally { await h.dispose(); }
  });

  // 两种坏法：非 JSON；JSON 但载荷形状不对（fromJSON fail-loud）
  it.each(['{oops 不是 json', '{"tickets":[]}'])('坏文件不阻断通道行启动：空表 + 告警，收发照常（%s）', async (bad) => {
    fs.mkdirSync(path.dirname(TICKETS_FILE), { recursive: true });
    fs.writeFileSync(TICKETS_FILE, bad, 'utf8');
    const warns: string[] = [];
    const h = await boot({}, (ctx) => {
      vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    });
    try {
      expect(h.adapter.started).toBe(true);
      expect(await list(h)).toEqual({ disabled: false, tickets: [], omitted: 0 });
      expect(warns.some((w) => w.includes('任务账文件损坏'))).toBe(true);
      await imRoundTrip(h);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
    } finally {
      await h.dispose();
      vi.restoreAllMocks();
    }
  });
});

describe('任务账 B1：帧与 interaction 分流（§3.1）', () => {
  it('run-started 带 meta.ticketId → 填派活 runId；run/settled 索引命中 → outcome + finish 落条目、票面 done', async () => {
    seedFile();
    const h = await boot();
    try {
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1', inboundRequestId: 'qd-1' });
      let t = ticketOf('tk-1');
      expect(dispatchOf(t, 'qd-1').runId).toBe('r1');
      expect(t.status).toBe('working');
      runSettled(h, 'conv-a', 'r1', 'stop', '结果');
      t = ticketOf('tk-1');
      expect(dispatchOf(t, 'qd-1')).toMatchObject({ runId: 'r1', outcome: 'ok', finish: 'stop' });
      expect(t.status).toBe('done');
      expect(h.adapter.sent).toHaveLength(0); // 账的结算零出向（配对表无此 run）
    } finally { await h.dispose(); }
  });

  it('结局口径：ok ⇔ stop——interrupted / error 记 failed；max-steps / 缺席按 error 记 failed → recoverable；再派开新轮', async () => {
    seedFile();
    const h = await boot();
    try {
      const cases = [['interrupted', 'interrupted'], ['error', 'error'], ['max-steps', 'error'], ['', 'error']] as const;
      for (const [i, [frame, word]] of cases.entries()) {
        const round = i + 1;
        runStarted(h, 'conv-a', 'r' + round, { ticketId: 'tk-1' });
        runSettled(h, 'conv-a', 'r' + round, frame);
        const t = ticketOf('tk-1');
        expect(t.dispatches.find((d) => d.round === round)).toMatchObject({ runId: 'r' + round, outcome: 'failed', finish: word });
        expect(t.status).toBe('recoverable');
        expect(t.round).toBe(round);
        // 已收束再派 = 开新轮（续投由 B2 派活路径接；此处直接走账面）
        if (i < cases.length - 1) {
          h.svc['tickets']!.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-' + (round + 1), conversationId: 'conv-a', delivery: 'queue' });
        }
      }
    } finally { await h.dispose(); }
  });

  it('未命中不结算：无 ticketId / 未知票 / 会话不符 / 已绑幂等——账面不变', async () => {
    seedFile();
    const h = await boot();
    try {
      const before = fs.readFileSync(TICKETS_FILE, 'utf8');
      runStarted(h, 'conv-a', 'foreign', { inboundRequestId: 'qd-1' }); // 无 ticketId：不是本账的 run
      runStarted(h, 'conv-a', 'r9', { ticketId: 'tk-unknown' });       // 未知票
      runSettled(h, 'conv-a', 'r9', 'stop', 'x');                       // 索引无此 run
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      const bound = fs.readFileSync(TICKETS_FILE, 'utf8');
      runStarted(h, 'conv-a', 'r2', { ticketId: 'tk-1' }); // 已绑：幂等不覆盖
      runSettled(h, 'conv-b', 'r1', 'stop', 'x');          // 会话不符：不命中
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(bound);
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
    } finally { await h.dispose(); }
  });

  it('同一帧两账各写各的：带 ticketId 的帧——配对绑定 / 回发不变，账面同步记 runId 与结局', async () => {
    seedFile(() => {}, 'conv-w');
    const h = await boot();
    try {
      // 配对表侧的派活条目（B2 的 dispatch 路径将落此形态；此处手工登记）
      h.svc['table'].register({ requestId: 'qd-1', source: { channel: 'qq', openid: 'u1', msgRef: 'm-9' }, conversationId: 'conv-w', timeoutMs: 600_000 });
      runStarted(h, 'conv-w', 'r1', { inboundRequestId: 'qd-1', ticketId: 'tk-1' });
      expect(h.svc.pairingOf('qd-1')?.runId).toBe('r1');
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
      runSettled(h, 'conv-w', 'r1', 'stop', '任务结果');
      await sleep(50);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '任务结果', msgRef: 'm-9' }]);
      expect(h.svc.pairingOf('qd-1')?.status).toBe('sent');
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1')).toMatchObject({ outcome: 'ok', finish: 'stop' });
      expect(ticketOf('tk-1').status).toBe('done');
    } finally { await h.dispose(); }
  });

  it('interaction：开 → 记在该会话在飞且已绑 run 的派活；replied 出账（审批卡答复后不 close）；closed 出账', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    try {
      h.ctx.emit('durable-interaction/opened', interaction('ap-1', 'conv-a', 'approval'));
      expect(ticketOf('tk-1').blockers).toEqual([{ interactionId: 'ap-1', requestId: 'qd-1' }]);
      h.ctx.emit('durable-interaction/replied', interaction('ap-1', 'conv-a', 'approval'));
      expect(ticketOf('tk-1').blockers).toEqual([]);
      h.ctx.emit('durable-interaction/opened', interaction('ask-2'));
      expect(ticketOf('tk-1').blockers).toHaveLength(1);
      h.ctx.emit('durable-interaction/closed', interaction('ask-2'));
      expect(ticketOf('tk-1').blockers).toEqual([]);
      // 结算后开启的交互无主（该会话已无在飞已绑派活）→ 不记
      runSettled(h, 'conv-a', 'r1', 'stop');
      h.ctx.emit('durable-interaction/opened', interaction('ap-3'));
      expect(ticketOf('tk-1').blockers).toEqual([]);
      expect(ticketOf('tk-1').status).toBe('done');
    } finally { await h.dispose(); }
  });
});

describe('任务账 B1：持久化与启动恢复（§3.7）', () => {
  it('宿主重启后账面不变：帧 / 交互写入已落盘，重建服务后账面一致、run 索引可用', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    h.ctx.emit('durable-interaction/opened', interaction('ask-1'));
    expect(ticketOf('tk-1').blockers).toHaveLength(1);
    await h.dispose();
    const before = rawTickets();
    const h2 = await boot();
    try {
      expect((await list(h2)).tickets).toEqual(before);
      // fromJSON 重建 run 索引：重启后同 run 的收束帧仍命中
      runSettled(h2, 'conv-a', 'r1', 'stop');
      const t = ticketOf('tk-1');
      expect(t.status).toBe('done');
      expect(t.blockers).toEqual([]);
    } finally { await h2.dispose(); }
  });

  it('启动对账：重启窗口内收束的 run（帧已丢）回读账本 run-end 行补结局；读不到 / 词外 = 仍在飞不猜', async () => {
    seedFile((t) => {
      t.onRunStarted({ conversationId: 'conv-a', runId: 'r-ok', ticketId: 'tk-1' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-2', conversationId: 'conv-b', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-b', runId: 'r-int', ticketId: 'tk-1', requestId: 'qd-2' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-3', conversationId: 'conv-c', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-c', runId: 'r-weird', ticketId: 'tk-1', requestId: 'qd-3' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-4', conversationId: 'conv-d', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-d', runId: 'r-live', ticketId: 'tk-1', requestId: 'qd-4' });
    });
    writeLedger('conv-a', [{ type: 'run-end', run: 'r-ok', finish: 'completed' }]);
    writeLedger('conv-b', [{ type: 'run-end', run: 'r-int', finish: 'interrupted' }]);
    writeLedger('conv-c', [{ type: 'run-end', run: 'r-weird', finish: 'weird' }]);
    writeLedger('conv-d', [{ type: 'message', role: 'agent', content: '还在跑' }]); // 无收束行
    const h = await boot();
    try {
      const t = ticketOf('tk-1');
      expect(dispatchOf(t, 'qd-1')).toMatchObject({ outcome: 'ok', finish: 'stop' });
      expect(dispatchOf(t, 'qd-2')).toMatchObject({ outcome: 'failed', finish: 'interrupted' });
      expect(dispatchOf(t, 'qd-3').outcome).toBeUndefined(); // 词外不猜
      expect(dispatchOf(t, 'qd-4').outcome).toBeUndefined(); // 仍在飞
      expect(t.status).toBe('working'); // 仍有在飞
    } finally { await h.dispose(); }
  });
});

describe('任务账 B1：inbound/tickets RPC（§9）', () => {
  it('list：等人置顶、按 channel / openid 过滤、limit 截断带 omitted；回完整票面', async () => {
    seedFile((t) => {
      t.register({ scope: { channel: 'qq', openid: 'u2' }, requestId: 'qd-2', conversationId: 'conv-b', delivery: 'queue', decision: '乙的任务' });
      t.onRunStarted({ conversationId: 'conv-b', runId: 'r2', ticketId: 'tk-2' });
      t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' });
      t.onInteraction({ phase: 'opened', interactionId: 'ask-1', key: 'conv-a' }); // tk-1 等人
      t.register({ scope: SCOPE, requestId: 'qd-3', conversationId: 'conv-c', delivery: 'queue', decision: '第三件' });
      t.onRunStarted({ conversationId: 'conv-c', runId: 'r3', ticketId: 'tk-3' });
      t.onRunSettled({ conversationId: 'conv-c', runId: 'r3', finish: 'stop' });
    });
    const h = await boot();
    try {
      const all = await list(h);
      expect(all.disabled).toBe(false);
      expect(all.omitted).toBe(0);
      expect(all.tickets!.map((t) => t.ticketId)).toEqual(['tk-1', 'tk-2', 'tk-3']); // 等人置顶，其余保持铸账序
      expect(dispatchOf(all.tickets![0], 'qd-1')).toMatchObject({ requestId: 'qd-1', conversationId: 'conv-a', runId: 'r1' });
      expect(all.tickets![2]).toMatchObject({ status: 'done', decision: '第三件', scope: SCOPE });
      expect(dispatchOf(all.tickets![2], 'qd-3')).toMatchObject({ outcome: 'ok', finish: 'stop' });
      const u2 = await list(h, { channel: 'qq', openid: 'u2' });
      expect(u2.tickets!.map((t) => t.ticketId)).toEqual(['tk-2']);
      const cut = await list(h, { limit: 2 });
      expect(cut.tickets!.map((t) => t.ticketId)).toEqual(['tk-1', 'tk-2']);
      expect(cut.omitted).toBe(1);
    } finally { await h.dispose(); }
  });

  it('stop：在飞票 → cancelled、revoked = 在飞派活 requestId、等人出账；幂等；此后帧不再改账；未知票拒', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    try {
      h.ctx.emit('durable-interaction/opened', interaction('ask-1'));
      expect(ticketOf('tk-1').blockers).toHaveLength(1);
      expect(await act(h, { action: 'stop', ticketId: 'tk-1' })).toEqual({ ok: true, ticketId: 'tk-1', revoked: ['qd-1'] });
      const t = ticketOf('tk-1');
      expect(t.status).toBe('cancelled');
      expect(t.blockers).toEqual([]);
      expect(dispatchOf(t, 'qd-1').outcome).toBe('cancelled');
      const snap = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, 'conv-a', 'r1', 'stop', 'x'); // 索引已撤 → 不结算
      h.ctx.emit('durable-interaction/opened', interaction('ask-2'));
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(snap);
      // 幂等；未知票拒
      expect(await act(h, { action: 'stop', ticketId: 'tk-1' })).toEqual({ ok: true, ticketId: 'tk-1', revoked: [] });
      expect((await act(h, { action: 'stop', ticketId: 'tk-nope' })).ok).toBe(false);
      // 账内语义（B2 派活路径将依赖）：撤回后 register 一律拒
      expect(() => h.svc['tickets']!.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-9', conversationId: 'conv-a', delivery: 'queue' })).toThrow(/已撤回/);
    } finally { await h.dispose(); }
  });

  it('retry：已收束票 → 投判定会话一封重试信（回程锚 = 派活配对条目）；账面零写入；重试 run 的终稿不外发', async () => {
    seedFile();
    const h = await boot();
    try {
      // 配对表侧派活条目已终态（sent——可作回程锚）；账面：派活 interrupted → recoverable
      h.svc['table'].register({ requestId: 'qd-1', source: { channel: 'qq', openid: 'u1' }, conversationId: 'conv-a', timeoutMs: 600_000 });
      h.svc['table'].bindRun({ conversationId: 'conv-a', requestId: 'qd-1', runId: 'r-px' });
      h.svc['table'].settleRun({ conversationId: 'conv-a', runId: 'r-px', text: '上轮终稿' });
      h.svc['table'].markSent('qd-1');
      expect(h.svc.pairingOf('qd-1')?.status).toBe('sent');
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      runSettled(h, 'conv-a', 'r1', 'interrupted');
      expect(ticketOf('tk-1').status).toBe('recoverable');
      expect(h.adapter.sent).toHaveLength(0);

      const before = fs.readFileSync(TICKETS_FILE, 'utf8');
      const poBefore = h.po.dispatched.length;
      expect(await act(h, { action: 'retry', ticketId: 'tk-1' })).toEqual({ ok: true, ticketId: 'tk-1', dispatchedTo: h.svc.status()[0].receptionConversationId });
      expect(h.po.dispatched).toHaveLength(poBefore + 1);
      const env = h.po.dispatched[poBefore] as { to: string; origin: string; uuid: string; delivery: string; text: string; payload: { meta: Record<string, unknown> } };
      expect(env.to).toBe('admin');
      expect(env.origin).toBe('inbound');
      expect(env.delivery).toBe('steer');
      expect(env.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(env.text).toContain('【任务重试】');
      expect(env.text).toContain('tk-1');
      expect(env.text).toContain('整理周报');
      expect(env.text).toContain('conv-a · failed（interrupted）');
      expect(env.payload.meta.inboundRequestId).toBe('qd-1'); // dispatch / reply 按它取入站来源
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before); // 账面零写入

      // 重试 run 起跑 / 收束：配对表零出向（锚条目非在飞、非通知在飞——终稿不当答复发）
      runStarted(h, env.uuid, 'rr-1', { inboundRequestId: 'qd-1' });
      runSettled(h, env.uuid, 'rr-1', 'stop', '重试 run 的终稿');
      await sleep(30);
      expect(h.adapter.sent).toHaveLength(0);
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
    } finally { await h.dispose(); }
  });

  it('retry 拒绝面：在飞 / observed / cancelled / 未知票 / 通道未运行 / 无回程锚——零投递、账面不变', async () => {
    seedFile((t) => {
      t.observe({ scope: SCOPE, decision: '只登记' }); // tk-2：observed（无派活）
      t.register({ scope: SCOPE, requestId: 'qd-3', conversationId: 'conv-c', delivery: 'queue', decision: '第三件' });
      t.onRunStarted({ conversationId: 'conv-c', runId: 'r3', ticketId: 'tk-3' });
      t.onRunSettled({ conversationId: 'conv-c', runId: 'r3', finish: 'stop' }); // tk-3：done，配对表无条目
      t.register({ scope: { channel: 'zz', openid: 'u1' }, requestId: 'zd-1', conversationId: 'conv-z', delivery: 'queue', decision: '别通道' });
      t.onRunStarted({ conversationId: 'conv-z', runId: 'rz', ticketId: 'tk-4' });
      t.onRunSettled({ conversationId: 'conv-z', runId: 'rz', finish: 'error' }); // tk-4：recoverable，通道未配置
    });
    const h = await boot();
    try {
      const bad = async (ticketId: string, needle: string): Promise<void> => {
        const r = await act(h, { action: 'retry', ticketId });
        expect(r.ok).toBe(false);
        expect(r.error).toContain(needle);
      };
      await bad('tk-1', 'working'); // 在飞
      await bad('tk-2', 'observed'); // 尚无派活
      await bad('tk-nope', '票不存在');
      await bad('tk-4', '通道未运行');
      await bad('tk-3', '无回程锚'); // 已收束但配对表条目缺席
      await act(h, { action: 'stop', ticketId: 'tk-1' });
      await bad('tk-1', 'cancelled');
      expect(h.po.dispatched).toHaveLength(0);
      // 在飞条目不作锚：配对表有在飞派活条目也不发
      h.svc['table'].register({ requestId: 'qd-3', source: { channel: 'qq', openid: 'u1' }, conversationId: 'conv-c', timeoutMs: 600_000 });
      await bad('tk-3', '无回程锚');
      expect(h.po.dispatched).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('入参面：未知 action / stop·retry 缺 ticketId → ok:false；账停用时不看入参直接 disabled', async () => {
    const h = await boot();
    try {
      expect((await act(h, { action: 'nope' })).ok).toBe(false);
      expect((await act(h, { action: 'stop' })).ok).toBe(false);
      expect((await act(h, { action: 'retry' })).ok).toBe(false);
      h.setInbound({ ticketLedger: { enabled: false } });
      expect(await h.tickets({ action: 'nope' })).toEqual({ disabled: true });
    } finally { await h.dispose(); }
  });
});
