// ============================================================
// ticket-ledger.test.ts —— 任务账 B1（cr-1599）：inbound 行装配账；B2（cr-1600）：dispatch 接登记
//
// 覆盖 superagent-tickets-plan §六 B1 验证目标：账在场而派活路径未改 / 开关
// 关闭（无文件、RPC disabled）/ 坏文件不阻断启动 / 宿主重启后账面不变；外加
// §3.1 帧与 interaction 分流、§3.7 启动对账、§9 inbound/tickets 读面与控面。
// B1 用例的票面经盘面（TicketTable.toJSON 形态）或 svc['tickets'] 播种；B2 用例走真派活
// 路径（dispatchNew / dispatchContinue 登记）：§3.0 插入点 / §3.2 取消协作 / §3.4 任务段 /
// §3.6 结束通知 / FIFO / P8 照投 / 开关关闭回发不变。
// fake adapter + fake postOffice + fake 壳控制面（不起真壳真网络）；数据根恒 sandbox/（红线）。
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
  /** 模拟投递失败（cr-1600 投递失败结算用例）：非空即抛 */
  failWith: string | null = null;
  async dispatch(envelope: unknown): Promise<unknown> {
    if (this.failWith !== null) throw new Error(this.failWith);
    this.dispatched.push(envelope as Record<string, unknown>);
    return [];
  }
}

interface Harness {
  ctx: Context;
  svc: InboundService;
  adapter: FakeAdapter;
  po: FakePostOffice;
  /** inbound/tickets RPC 往返（webServer 桩收集的处理器） */
  tickets(p?: unknown): Promise<unknown>;
  setInbound(over: Record<string, unknown>): void;
  /** 壳控制面桩（cr-1600 取消协作）：fn = null = 无活壳 / 无编排面（降级路径）；frames 收全部控制帧 */
  shell: {
    fn: ((agentId: string, frame: Record<string, unknown>) => Promise<unknown>) | null;
    readonly frames: Array<{ agentId: string; frame: Record<string, unknown> }>;
  };
  /** 服务台桩收到的 session.register 载荷（dispatch new 的会话登记面） */
  regs: Array<Record<string, unknown>>;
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
  const shell: Harness['shell'] = { fn: null, frames: [] };
  const regs: Array<Record<string, unknown>> = [];
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) {
      super(c, {
        dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
        // 服务台桩：session.register 落 meta/sessions/<id>.json（取消协作按它反查目标 Agent）
        desk: {
          async handle(frame) {
            const p = frame.payload as Record<string, unknown>;
            regs.push(p);
            if (typeof p.id === 'string' && typeof p.agentId === 'string') {
              fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
              fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', p.id + '.json'), JSON.stringify({ id: p.id, agentId: p.agentId }), 'utf8');
            }
            return { ok: true };
          },
        },
        shellControl: (agentId, frame) => { shell.frames.push({ agentId, frame }); return shell.fn?.(agentId, frame) ?? null; },
      });
    }
  });
  await Promise.all([f1, f2]);
  const setInbound = (o: Record<string, unknown>): void => {
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { channels: [{ ...CHANNEL, ...o }] });
  };
  setInbound(over);
  return {
    ctx, svc: ctx.get('inbound') as InboundService, adapter, po, setInbound, shell, regs,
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
// ---------------- B2（cr-1600）：dispatch 接登记——票走真派活路径 ----------------

/** 谓词轮询（取消协作的壳侧作废是异步尽力面——帧到达时刻不固定） */
async function waitUntil(pred: () => boolean, timeoutMs = 3_000, pollMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时（' + timeoutMs + 'ms）');
    await sleep(pollMs);
  }
}

interface DispatchOut { requestId: string; conversationId: string; ticketId?: string }

/** 入站一条（判定投递已发出）；返回入站键 */
async function inbound(h: Harness, msgId = 'm-1', text = '帮我整理周报'): Promise<string> {
  h.adapter.onMessage!(MSG({ msgId, text }));
  await sleep(40);
  return 'qqb-' + msgId;
}

describe('任务账 B2：dispatch 接登记（§3.0 插入点 / §六 B2）', () => {
  it('一条 IM 消息 → 判定 → dispatch → 有 ticket（铸新 + 首派）；worker 收束 → 记 outcome、票面 done、终稿回发不变', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      expect((h.po.dispatched[0] as { text: string }).text).not.toContain('[任务账]'); // 无票时无任务段
      const res = await h.svc.dispatchNew({
        inboundRequestId: inId, targetAgent: 'worker', text: '调研本周销售数据并整理成周报', summary: '整理销售周报',
      });
      expect(res.ok).toBe(true);
      const out = res.result as DispatchOut;
      expect(out.ticketId).toMatch(/^[0-9a-f-]{36}$/);
      // 账：铸新 + 首派（scope = 来源通道 ∧ 用户；origin = 触发它的入站键）
      const t = ticketOf(out.ticketId!);
      expect(t).toMatchObject({ status: 'working', round: 1, decision: '整理销售周报', scope: SCOPE, origin: [inId] });
      expect(t.dispatches).toEqual([{ requestId: out.requestId, conversationId: out.conversationId, delivery: 'queue', round: 1 }]);
      // 信封 meta 与配对条目带 ticketId（两账唯一关联键）；派活信封 id 落配对条目；新会话经服务台登记
      const env = h.po.dispatched[1] as { requestId: string; to: string; uuid: string; payload: { meta: Record<string, unknown> } };
      expect(env.to).toBe('worker');
      expect(env.uuid).toBe(out.conversationId);
      expect(env.payload.meta).toMatchObject({ inboundRequestId: out.requestId, ticketId: out.ticketId });
      const rec = h.svc.pairingOf(out.requestId)!;
      expect(rec.ticketId).toBe(out.ticketId);
      expect(rec.dispatchEnvelopeId).toBe(env.requestId);
      expect(h.regs[0]).toMatchObject({ id: out.conversationId, agentId: 'worker', origin: 'agent:admin', channel: 'qq@u1' });
      // worker 收束：run-started 绑 run → run/settled 记 outcome（ok ⇔ stop）
      runStarted(h, out.conversationId, 'run-' + env.requestId, { inboundRequestId: out.requestId, ticketId: out.ticketId });
      expect(dispatchOf(ticketOf(out.ticketId!), out.requestId).runId).toBe('run-' + env.requestId);
      expect(h.svc.pairingOf(out.requestId)?.runId).toBe('run-' + env.requestId);
      runSettled(h, out.conversationId, 'run-' + env.requestId, 'stop', '周报已整理');
      await sleep(40);
      expect(dispatchOf(ticketOf(out.ticketId!), out.requestId)).toMatchObject({ outcome: 'ok', finish: 'stop' });
      expect(ticketOf(out.ticketId!).status).toBe('done');
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '周报已整理', msgRef: 'm-1' }]); // 回发分毫不变（off 直发）
      expect(h.shell.frames).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('续投同票（dispatch 带 ticket）：已收束再派开新轮、decision 缺省沿用（给则覆写）；steer 并入派活随主收束', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const first = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '写方案', summary: '写发布方案' })).result as DispatchOut;
      runStarted(h, first.conversationId, 'r1', { inboundRequestId: first.requestId, ticketId: first.ticketId });
      runSettled(h, first.conversationId, 'r1', 'stop', '方案 v1');
      await sleep(30);
      expect(ticketOf(first.ticketId!).status).toBe('done');
      // 已收束再派 = 开新轮；summary 缺省沿用票面；回执带 ticketId
      const second = await h.svc.dispatchContinue({
        inboundRequestId: inId, conversationId: first.conversationId, text: '补一版风险清单', delivery: 'queue', ticketId: first.ticketId,
      });
      expect(second.ok).toBe(true);
      const out2 = second.result as DispatchOut;
      expect(out2.ticketId).toBe(first.ticketId);
      const t = ticketOf(first.ticketId!);
      expect(t).toMatchObject({ status: 'working', round: 2, decision: '写发布方案' });
      expect(t.dispatches.map((d) => [d.requestId, d.round, d.outcome])).toEqual([[first.requestId, 1, 'ok'], [out2.requestId, 2, undefined]]);
      // steer 并入（同票、有在飞 → 同轮扇出）：无独立 run，随主收束帧的配对 cascade 结算
      const steer = await h.svc.dispatchContinue({
        inboundRequestId: inId, conversationId: first.conversationId, text: '补充：附竞品对比', delivery: 'steer', ticketId: first.ticketId, summary: '写发布方案（含风险清单）',
      });
      expect(steer.ok).toBe(true);
      const out3 = steer.result as DispatchOut;
      expect(out3.ticketId).toBe(first.ticketId);
      expect(ticketOf(first.ticketId!).dispatches.find((d) => d.requestId === out3.requestId)).toMatchObject({ delivery: 'steer', round: 2 });
      expect(h.svc.pairingOf(out3.requestId)?.mergedInto).toBe(out2.requestId);
      expect(ticketOf(first.ticketId!).decision).toBe('写发布方案（含风险清单）'); // 续投带 summary 覆写
      runStarted(h, first.conversationId, 'r2', { inboundRequestId: out2.requestId, ticketId: first.ticketId });
      runSettled(h, first.conversationId, 'r2', 'error'); // 主异常收束 → steer 随主 failed → 本轮有失败 → recoverable
      const after = ticketOf(first.ticketId!);
      expect(after.dispatches.map((d) => [d.requestId, d.outcome, d.finish])).toEqual([
        [first.requestId, 'ok', 'stop'], [out2.requestId, 'failed', 'error'], [out3.requestId, 'failed', 'error'],
      ]);
      expect(after.status).toBe('recoverable');
      expect(h.svc.pairingOf(out3.requestId)?.status).toBe('completed'); // 配对表 cascade 照旧
    } finally { await h.dispose(); }
  });

  it('register 抛错时派活照投（P8）：人为让 TicketTable.register 抛一次——无票、告警、信封 / 配对条目不带 ticketId；下一次登记照常', async () => {
    const warns: string[] = [];
    const h = await boot({}, (ctx) => {
      vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    });
    try {
      const inId = await inbound(h);
      vi.spyOn(h.svc['tickets']!, 'register').mockImplementationOnce(() => { throw new Error('disk full'); });
      const res = await h.svc.dispatchContinue({
        inboundRequestId: inId, conversationId: 'admin~user', text: '直接做', delivery: 'queue', summary: '不该落账',
      });
      expect(res.ok).toBe(true);
      const out = res.result as DispatchOut;
      expect(out.ticketId).toBeUndefined();
      expect(h.svc.pairingOf(out.requestId)?.ticketId).toBeUndefined();
      expect(h.svc.pairingOf(out.requestId)?.dispatchEnvelopeId).toBeDefined(); // 信封 id 照落（取消定位键与账无关）
      const env = h.po.dispatched[1] as { payload: { meta: Record<string, unknown> } };
      expect('ticketId' in env.payload.meta).toBe(false);
      expect(await list(h)).toEqual({ disabled: false, tickets: [], omitted: 0 });
      expect(warns.some((w) => w.includes('任务账登记失败') && w.includes('disk full'))).toBe(true);
      // 下一次登记照常（只抛一次）
      const ok = await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: 'x', summary: '第二次' });
      expect((ok.result as DispatchOut).ticketId).toBeDefined();
      expect((await list(h)).tickets).toHaveLength(1);
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });

  it('语义拒绝拒派（零副作用）：续投已撤回的票 / 越 scope 的票 → ok:false，不登记配对、不投递、账面不变', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙' })).result as DispatchOut;
      await act(h, { action: 'stop', ticketId: a.ticketId! });
      const snap = (): string => JSON.stringify([fs.readFileSync(TICKETS_FILE, 'utf8'), h.svc.pairings().length, h.po.dispatched.length]);
      const before = snap();
      const rejected = await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '再试', ticketId: a.ticketId });
      expect(rejected.ok).toBe(false);
      expect(rejected.error).toContain('已撤回');
      expect(snap()).toBe(before);
      // scope 不一致：别人的入站键续投本用户的票
      h.svc['table'].register({ requestId: 'other-u2', source: { channel: 'qq', openid: 'u2' }, conversationId: 'recep-u2', timeoutMs: 600_000 });
      const before2 = snap();
      const cross = await h.svc.dispatchNew({ inboundRequestId: 'other-u2', targetAgent: 'worker', text: '劫持', ticketId: b.ticketId });
      expect(cross.ok).toBe(false);
      expect(cross.error).toContain('scope');
      expect(snap()).toBe(before2);
      // 未知 ticketId：宁可多开，不可错并——按铸新
      const fresh = await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '丙', ticketId: 'tk-unknown' });
      expect(fresh.ok).toBe(true);
      expect((fresh.result as DispatchOut).ticketId).not.toBe('tk-unknown');
    } finally { await h.dispose(); }
  });

  it('开关关闭：同一链路 e2e 仍通、回发分毫不变——ticket / summary 参数被忽略（不加载账即无语义拒绝）、无任务段、无文件', async () => {
    const h = await boot({ ticketLedger: { enabled: false } });
    try {
      const inId = await inbound(h);
      const res = await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '做点事', ticketId: 'tk-ghost', summary: '不该落账' });
      expect(res.ok).toBe(true);
      const out = res.result as DispatchOut;
      expect(out.ticketId).toBeUndefined();
      expect(h.svc.pairingOf(out.requestId)?.ticketId).toBeUndefined();
      const env = h.po.dispatched[1] as { payload: { meta: Record<string, unknown> } };
      expect('ticketId' in env.payload.meta).toBe(false);
      expect((h.po.dispatched[0] as { text: string }).text).not.toContain('[任务账]');
      runStarted(h, out.conversationId, 'r1', { inboundRequestId: out.requestId, ticketId: 'tk-ghost' });
      runSettled(h, out.conversationId, 'r1', 'stop', '结果');
      await sleep(40);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '结果', msgRef: 'm-1' }]);
      expect(await act(h, { action: 'stop', ticketId: 'tk-ghost' })).toEqual({ disabled: true });
      expect(fs.existsSync(TICKETS_FILE)).toBe(false);
    } finally { await h.dispose(); }
  });

  it('投递失败 → 任务账 failed（原因「投递失败」）、票面 recoverable；派活回执 ok:false', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      h.po.failWith = '邮局炸了';
      const res = await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('投递失败');
      const t = (await list(h)).tickets![0];
      expect(dispatchOf(t, t.dispatches[0].requestId)).toMatchObject({ outcome: 'failed', reason: '投递失败' });
      expect(t.status).toBe('recoverable');
    } finally { await h.dispose(); }
  });

  it('派活条目超时 → 任务账 failed（原因「超时」）、票面 recoverable；用户的超时告知照旧', async () => {
    const h = await boot({ pendingTimeoutMs: 1 });
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      await sleep(5);
      h.svc['sweepExpired']();
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'failed', reason: '超时' });
      expect(ticketOf(a.ticketId!).status).toBe('recoverable');
      expect(h.adapter.sent.some((s) => s.text.includes('处理超时'))).toBe(true);
    } finally { await h.dispose(); }
  });
});
describe('任务账 B2：判定输入任务段（§3.4）', () => {
  it('pending 表之后并入：scope 过滤（userIsolation）、decision 不截断、派活压缩、等人置顶 + 不可续投标注、总量上限；账停用无此段', async () => {
    const h = await boot({ userIsolation: true });
    try {
      const inId = await inbound(h, 'm-1', '第一句');
      const long = '一句话任务描述。'.repeat(30);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: long })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      h.ctx.emit('durable-interaction/opened', interaction('ask-1', a.conversationId)); // 等人
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙的任务' })).result as DispatchOut;
      h.svc['tickets']!.register({ scope: { channel: 'qq', openid: 'u2' }, requestId: 'qd-u2', conversationId: 'conv-u2', delivery: 'queue', decision: '别人的任务' });
      await inbound(h, 'm-2', '第二句');
      const text = (h.po.dispatched.at(-1) as { text: string }).text;
      const idx = text.indexOf('[任务账]');
      expect(idx).toBeGreaterThan(text.indexOf('[pending 分派表]'));
      const section = text.slice(idx);
      expect(section).toContain('[任务账] 2 件'); // u2 的票不可见（userIsolation scope 过滤）
      expect(section).not.toContain('别人的任务');
      // 等人置顶：a 排在 b 之前；decision 不截断；派活压缩行；不可续投标注
      expect(section).toContain('- 票 ' + a.ticketId + ' · working · 等人中 · 不可续投：同票有在飞派活，续投将排在其后 · 第 1 轮 · ' + long);
      expect(section).toContain('  派活：会话 …' + a.conversationId.slice(-8) + ' · in-flight · 第 1 轮');
      expect(section.indexOf('票 ' + a.ticketId)).toBeLessThan(section.indexOf('票 ' + b.ticketId));
      expect(section).toContain('- 票 ' + b.ticketId + ' · working · 第 1 轮 · 乙的任务');
      // 总量上限：按任务数截断、省略计数；等人票不因截断被挤掉
      for (let i = 0; i < 22; i++) h.svc['tickets']!.register({ scope: SCOPE, requestId: 'fill-' + i, conversationId: 'conv-' + i, delivery: 'queue', decision: '填充' + i });
      await inbound(h, 'm-3', '第三句');
      const cut = (h.po.dispatched.at(-1) as { text: string }).text;
      const cutSection = cut.slice(cut.indexOf('[任务账]'));
      expect(cutSection).toContain('[任务账] 24 件');
      expect(cutSection.match(/^- 票 /gm)).toHaveLength(20);
      expect(cutSection).toContain('…另有 4 件未列（上限 20，如需全量请查 inbound/tickets）');
      expect(cutSection).toContain('票 ' + a.ticketId);
      expect(cutSection).not.toContain('别人的任务');
      // 账停用 → 无此段
      h.setInbound({ ticketLedger: { enabled: false } });
      await inbound(h, 'm-4', '第四句');
      expect((h.po.dispatched.at(-1) as { text: string }).text).not.toContain('[任务账]');
    } finally { await h.dispose(); }
  });
});

describe('任务账 B2：结束通知（§3.6）', () => {
  it('digestMode always：通知信带任务账行（票 id · 本派活结局 · 票面 + 续投提示）——一次收束恒一封信', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, 'r1', 'stop', '结果');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string; uuid: string; delivery: string; payload: { meta: Record<string, unknown> } };
      expect(notice.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(notice.delivery).toBe('steer');
      expect(notice.text).toContain('【结束通知】');
      expect(notice.text).toContain('任务账：票 ' + a.ticketId + ' · 本派活 ok（stop） → 票面 done（第 1 轮）');
      expect(notice.text).toContain('同票续投');
      expect(notice.payload.meta.inboundRequestId).toBe(a.requestId);
      expect(h.adapter.sent).toHaveLength(0); // 通知在飞，等判定者 reply
      // 失败结局 → recoverable：点明续投路径
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙' })).result as DispatchOut;
      runStarted(h, b.conversationId, 'r2', { inboundRequestId: b.requestId, ticketId: b.ticketId });
      runSettled(h, b.conversationId, 'r2', 'error', '');
      await sleep(40);
      const notice2 = h.po.dispatched.at(-1) as { text: string };
      expect(notice2.text).toContain('本派活 failed（error） → 票面 recoverable');
      expect(notice2.text).toContain('dispatch 带 ticket=' + b.ticketId + ' 续投');
    } finally { await h.dispose(); }
  });

  it('配对表未命中的收束：以任务账为路由依据投【任务收束】信（锚 = 已收束的来源配对条目）；无锚不发 + warn', async () => {
    seedFile((t) => {
      t.register({ scope: SCOPE, requestId: 'qd-2', conversationId: 'conv-z', delivery: 'queue', decision: '乙的任务', origin: 'qqb-m-9' }); // tk-2：无锚
      t.onRunStarted({ conversationId: 'conv-z', runId: 'rz', ticketId: 'tk-2' });
    }, 'conv-w'); // tk-1：派活 qd-1 → conv-w，配对表无此条目
    const warns: string[] = [];
    const h = await boot({}, (ctx) => {
      vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    });
    try {
      // 来源入站条目已 sent（判定者当时直答过）——可作回程锚
      h.svc['table'].register({ requestId: 'qqb-m-1', source: { channel: 'qq', openid: 'u1' }, conversationId: 'recep', timeoutMs: 60_000 });
      h.svc['table'].bindRun({ conversationId: 'recep', requestId: 'qqb-m-1', runId: 'rj' });
      h.svc['table'].settleRun({ conversationId: 'recep', runId: 'rj', text: '已交给 worker' });
      h.svc['table'].markSent('qqb-m-1');
      runStarted(h, 'conv-w', 'r1', { ticketId: 'tk-1' });
      const before = h.po.dispatched.length;
      runSettled(h, 'conv-w', 'r1', 'interrupted', '半成品');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const letter = h.po.dispatched[before] as { text: string; to: string; uuid: string; delivery: string; payload: { meta: Record<string, unknown> } };
      expect(letter.to).toBe('admin');
      expect(letter.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(letter.delivery).toBe('steer');
      expect(letter.text).toContain('【任务收束】你分派的派活已收束，但配对表无在飞条目（经任务账路由）：票 tk-1');
      expect(letter.text).toContain('- 任务：整理周报');
      expect(letter.text).toContain('会话 conv-w · failed（interrupted） → 票面 recoverable（第 1 轮）');
      expect(letter.text).toContain('dispatch 带 ticket=tk-1');
      expect(letter.payload.meta.inboundRequestId).toBe('qqb-m-1');
      expect(h.adapter.sent).toHaveLength(0); // 配对表无此 run：不直发
      expect(ticketOf('tk-1').status).toBe('recoverable');
      // 无锚（派活 / 来源条目都不在配对表）→ 不发信、记 warn；账面照常结算
      const before2 = h.po.dispatched.length;
      runSettled(h, 'conv-z', 'rz', 'stop', 'x');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before2);
      expect(warns.some((w) => w.includes('任务收束信无回程锚'))).toBe(true);
      expect(ticketOf('tk-2').status).toBe('done');
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });
});

describe('任务账 B2：取消协作（§3.2）与挂起交互 FIFO', () => {
  it('未起派活 → 配对表 cancelled + 活壳 queue-remove；已绑 run → 是会话当前 run 才 interrupt；迟到收束零回发', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      const b = (await h.svc.dispatchContinue({
        inboundRequestId: inId, conversationId: a.conversationId, text: '乙', delivery: 'queue', ticketId: a.ticketId,
      })).result as DispatchOut;
      runStarted(h, a.conversationId, 'run-b', { inboundRequestId: b.requestId, ticketId: a.ticketId });
      const envA = h.po.dispatched[1] as { requestId: string };
      const shellReply = async (_agentId: string, frame: Record<string, unknown>): Promise<unknown> =>
        frame.op === 'run-state' ? { runs: [{ conversationId: a.conversationId, runId: 'run-b' }] } : { removed: true, interrupted: true };
      h.shell.fn = vi.fn(shellReply);
      expect(await act(h, { action: 'stop', ticketId: a.ticketId })).toEqual({ ok: true, ticketId: a.ticketId, revoked: [a.requestId, b.requestId] });
      // 配对表：两条派活条目 cancelled（确定）；两账关联键一致
      for (const id of [a.requestId, b.requestId]) expect(h.svc.pairingOf(id)).toMatchObject({ status: 'cancelled', ticketId: a.ticketId });
      expect(ticketOf(a.ticketId!).dispatches.map((d) => d.outcome)).toEqual(['cancelled', 'cancelled']);
      // 壳侧（尽力、异步）：未起的 queue-remove，已绑的 run-state 对拍 → interrupt
      await waitUntil(() => h.shell.frames.length >= 3);
      expect(h.shell.frames[0]).toMatchObject({
        agentId: 'worker', frame: { ctrl: 'admin', op: 'queue-remove', conversationId: a.conversationId, id: 'req:' + envA.requestId },
      });
      expect(h.shell.frames[1]).toMatchObject({ agentId: 'worker', frame: { ctrl: 'admin', op: 'run-state' } });
      expect(h.shell.frames[2]).toMatchObject({ agentId: 'worker', frame: { ctrl: 'interrupt', conversationId: a.conversationId } });
      // 迟到收束帧：两账零动作、零回发；判定输入里派活不再在飞
      const snap = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, a.conversationId, 'run-b', 'stop', '迟到的结果');
      await sleep(30);
      expect(h.adapter.sent).toHaveLength(0);
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(snap);
      expect(h.svc['table'].pendingSummary('qq').some((p) => p.requestId === a.requestId || p.requestId === b.requestId)).toBe(false);
      expect(h.svc.pairingOf(b.requestId)?.status).toBe('cancelled'); // interrupt 后收束不复活
      // 此后续投该票 → 拒
      const again = await h.svc.dispatchContinue({ inboundRequestId: inId, conversationId: a.conversationId, text: 'x', delivery: 'queue', ticketId: a.ticketId });
      expect(again.ok).toBe(false);
      expect(h.shell.frames).toHaveLength(3);
    } finally { await h.dispose(); }
  });

  it('run 已非会话当前 run → 不中断；无活壳（回 null）→ 两账照常 cancelled、壳侧空操作', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      runStarted(h, a.conversationId, 'run-old', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      // 旧壳形（顶层单 run 字段）：当前 run 已是别的 → 对拍不命中 → 无 interrupt
      h.shell.fn = vi.fn(async () => ({ busy: true, conversationId: a.conversationId, runId: 'run-new' }));
      await act(h, { action: 'stop', ticketId: a.ticketId });
      await waitUntil(() => h.shell.frames.length >= 1);
      await sleep(20);
      expect(h.shell.frames.map((f) => f.frame.op)).toEqual(['run-state']);
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('cancelled');
      // 无活壳：fn = null → queue-remove 帧发出但无回执，两账照常
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙' })).result as DispatchOut;
      h.shell.fn = null;
      h.shell.frames.length = 0;
      expect(await act(h, { action: 'stop', ticketId: b.ticketId })).toEqual({ ok: true, ticketId: b.ticketId, revoked: [b.requestId] });
      expect(h.svc.pairingOf(b.requestId)?.status).toBe('cancelled');
      await sleep(20);
      expect(h.shell.frames.map((f) => f.frame.op)).toEqual(['queue-remove']);
    } finally { await h.dispose(); }
  });

  it('pendingInteractions FIFO：多任务并发 ask 先开先答（不覆盖）；答复消息不另起判定 run；closed 出队后下一条消息走正常判定', async () => {
    const replied: Array<[string, unknown]> = [];
    const h = await boot({}, (ctx) => {
      ctx.provide('durableInteraction', {
        reply: (id: string, answer: unknown) => { replied.push([id, answer]); return { status: 'ok' }; },
      });
    });
    try {
      await inbound(h);
      for (const [i, conv] of ['conv-a', 'conv-b'].entries()) {
        h.svc['table'].register({ requestId: 'qd-' + i, source: { channel: 'qq', openid: 'u1' }, conversationId: conv, timeoutMs: 600_000 });
        h.svc['table'].bindRun({ conversationId: conv, requestId: 'qd-' + i, runId: 'run-' + i });
      }
      const ask = (id: string, key: string): ReturnType<typeof interaction> => ({
        ...interaction(id, key), payload: { questions: [{ question: '用哪个方案？', options: ['A', 'B'] }] },
      });
      h.ctx.emit('durable-interaction/opened', ask('ask-1', 'conv-a'));
      h.ctx.emit('durable-interaction/opened', ask('ask-2', 'conv-b'));
      expect(h.adapter.sent.map((s) => s.text)).toEqual([expect.stringContaining('【需要你确认】'), expect.stringContaining('【需要你确认】')]);
      h.adapter.sent.length = 0;
      h.adapter.onMessage!(MSG({ msgId: 'a-1', text: '第一个答案' }));
      await sleep(40);
      expect(replied).toEqual([['ask-1', { answers: ['第一个答案'] }]]); // 先开先答（修前 ask-2 覆盖 ask-1，答案落到 ask-2）
      expect(h.svc.pairingOf('qd-0')?.status).toBe('pending');
      expect(h.svc.pairingOf('qd-1')?.status).toBe('awaiting_answer');
      expect(h.po.dispatched).toHaveLength(1); // 答案消息不另起判定 run
      h.adapter.onMessage!(MSG({ msgId: 'a-2', text: '第二个答案' }));
      await sleep(40);
      expect(replied.map((r) => r[0])).toEqual(['ask-1', 'ask-2']);
      expect(h.po.dispatched).toHaveLength(1);
      // 挂起中的 ask 被 WebUI 代答 / 超时关闭 → 出队：用户下一条消息走正常判定
      h.ctx.emit('durable-interaction/opened', interaction('ask-3', 'conv-a'));
      h.ctx.emit('durable-interaction/closed', interaction('ask-3', 'conv-a'));
      h.adapter.onMessage!(MSG({ msgId: 'a-3', text: '这不是答案' }));
      await sleep(40);
      expect(replied).toHaveLength(2);
      expect(h.po.dispatched).toHaveLength(2);
    } finally { await h.dispose(); }
  });
});
