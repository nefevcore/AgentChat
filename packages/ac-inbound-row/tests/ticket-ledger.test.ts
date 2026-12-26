// ============================================================
// ticket-ledger.test.ts —— 任务账 B1（cr-1599）：inbound 行装配账；B2（cr-1600）：dispatch_task 接登记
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
import { RUN_FINISH_WORDS, TicketTable, type Ticket, type TicketDispatch } from 'ac-ticket-core';
import { RUN_FINISH_WORDS as LEDGER_RUN_FINISH_WORDS } from 'ac-ledger-core';
import type { ChannelAdapter, InboundMessage } from 'ac-inbound-core';
import { InboundService, type PostOfficeLike } from '../src/service.ts';
import { DEFAULT_CUSTODY, normalizeCustody, type CustodyBucket } from '../src/custody.ts';
import { parseInboundConfig } from '../src/config.ts';
import { createWebuiAdapter } from '../src/webui-adapter.ts';

// cr-1767 落盘写面用例要替换 fs.renameSync：node:fs 命名空间是 ESM 非 configurable（vi.spyOn 不可用），
// 展开成普通对象放行——全部导出直通原值，对其余用例零差异。
vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()) }));

const ROOT = path.join('sandbox', 'test-inbound-tickets-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));
const TICKETS_FILE = path.join(ROOT, 'meta', 'inbound-tickets.json');
const RECEPTION_ROWS = { include: ['host-face-client'] };
const SCOPE = { channel: 'qq', openid: 'u1' };
/** 全局判定职位块（cr-1899：判定者住 inbound.reception；通道只带入口属性） */
const RECEPTION = { agentId: 'admin' };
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

/** fake 邮局：捕获 dispatch_task 的信封 */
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
  /** webServer 桩的 RPC 表：registerRpc 注册面与 callRpc 调用面共用（与真 webServer 同一张表）；用例据此注入 interaction/reply 应答桩（cr-1709） */
  rpc: Map<string, (p: unknown) => unknown>;
  setInbound(over: Record<string, unknown>): void;
  /** 加 webui 通道（cr-1898）：fake 通道保留，webui 走真适配器 */
  setInboundWithWebui(webuiOver?: Record<string, unknown>): void;
  /** 壳控制面桩（cr-1600 取消协作）：fn = null = 无活壳 / 无编排面（降级路径）；frames 收全部控制帧 */
  shell: {
    fn: ((agentId: string, frame: Record<string, unknown>) => Promise<unknown>) | null;
    readonly frames: Array<{ agentId: string; frame: Record<string, unknown> }>;
  };
  /** 服务台桩收到的 session.register 载荷（dispatch_task new 的会话登记面） */
  regs: Array<Record<string, unknown>>;
  /** 壳状态镜像桩（cr-1613 看护相位扫）：null = 本拍无数据（编排面缺席 / 无订阅） */
  mirror: { snapshot: Map<string, { conversations: ReadonlyArray<CustodyBucket> }> | null };
  dispose(): Promise<void>;
}

const CHANNEL = {
  id: 'qq', adapter: 'fake', allowFrom: ['u1'],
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
  // 进程内 RPC 桩（cr-1709）：callRpc 与注册面共用一张表、未注册抛 unknown-method——与真
  // webServer.callRpc 同义（inbound 行经它调 interaction/reply，与 WebUI 待答卡同一入口）
  ctx.provide('webServer', {
    registerRpc: (n: string, h: (p: unknown) => unknown) => { calls.set(n, h); },
    callRpc: async (m: string, p?: unknown) => {
      const handler = calls.get(m);
      if (handler === undefined) throw new Error('unknown method: ' + m);
      return handler(p);
    },
  } as never);
  setup?.(ctx);
  const shell: Harness['shell'] = { fn: null, frames: [] };
  const mirror: Harness['mirror'] = { snapshot: null };
  const regs: Array<Record<string, unknown>> = [];
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  await f1;
  const setInbound = (o: Record<string, unknown>): void => {
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [{ ...CHANNEL, ...o }] });
  };
  // webui 通道在场（cr-1898）：与 fake 通道并存（ CHANNEL 仍是 qq 主通道——既有用例零差异）
  const setInboundWithWebui = (webuiOver: Record<string, unknown> = {}): void => {
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [
      { ...CHANNEL },
      { ...CHANNEL, id: 'webui', adapter: 'webui', allowFrom: ['operator'], ...webuiOver },
    ] });
  };
  // 配置先于行装载（cr-1899：与生产同序——判定职位块在场时行首启；此前「装行后再设配置」
  // 会让首启 reload 撞上「全局块缺席」的 error，污染日志断言）
  setInbound(over);
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) {
      super(c, {
        dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter, webui: () => createWebuiAdapter() }, // webui 走真适配器（cr-1898）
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
        runStateSnapshot: () => mirror.snapshot,
      });
    }
  });
  await f2;
  return {
    ctx, svc: ctx.get('inbound') as InboundService, adapter, po, setInbound, setInboundWithWebui, shell, regs, mirror, rpc: calls,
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
  runSettled(h, conv, 'rt-1', 'completed', '这是回复');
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
function runSettled(h: Harness, conversationId: string, run: string, finish: string, text = '', extra: Record<string, unknown> = {}): void {
  h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId, run, finish, text, ...extra }] } } });
}
const interaction = (id: string, key = 'conv-a', kind = 'ask_questions') => ({
  id, key, kind, payload: {}, state: 'pending' as const, createdAt: 1, updatedAt: 1, // DurableInteraction 全字段（记录形；帧 wire 整形由 interactionFrame 做）
});

/**
 * 交互帧面（cr-1709）：壳内 durable-interaction/* 经旁带流 + stream-bridge 投影到宿主观察面
 * （post-office/frame-projected）的前端帧——§7.3 的唯一事件源（cordis 事件不出进程）。
 * opened 的 ask_questions 载荷按 stream-bridge interactionWireOf 整形：questions 上提顶层、
 * payload 剥除——与生产帧逐字段同形（改前用例直发宿主 ctx 事件，测的是生产不存在的路径）。
 */
function interactionFrame(h: Harness, type: 'opened' | 'replied' | 'closed', record: Record<string, unknown>): void {
  const { payload, ...rest } = record;
  const p = payload as { questions?: unknown } | undefined;
  const wire = type === 'opened' && record.kind === 'ask_questions' && Array.isArray(p?.questions)
    ? { ...rest, questions: p.questions }
    : record;
  h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'durable-interaction/' + type, data: { args: [wire] } } });
}

/** 会话账本（对账回读面）：agents/<agent>/sessions/<conv>/messages.jsonl */
function writeLedger(conversationId: string, rows: Array<Record<string, unknown>>): void {
  const dir = path.join(ROOT, 'agents', 'worker', 'sessions', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/** 账本收束切片（writer.settle 同形：终稿 message 行 + run-end 行同批）——对账补结回读的就是它 */
function settledSlice(run: string, finish: string, text = '', extra: Record<string, unknown> = {}): Array<Record<string, unknown>> {
  return [
    { type: 'message', role: 'agent', run, content: text, timestamp: 1 },
    { type: 'run-end', run, finish, timestamp: 2, ...extra },
  ];
}

interface ListResult { disabled: boolean; tickets?: Ticket[]; omitted?: number }
interface ActResult { disabled?: boolean; ok?: boolean; error?: string; revoked?: string[] }
const list = async (h: Harness, p: Record<string, unknown> = {}): Promise<ListResult> => (await h.tickets(p)) as ListResult;
const act = async (h: Harness, p: Record<string, unknown>): Promise<ActResult> => (await h.tickets(p)) as ActResult;

describe('任务账 B1：在场与开关（§3.7）', () => {
  it('缺省开：账在场（RPC list → disabled:false）；无票不建文件；IM 链路与改前一致', async () => {
    const h = await boot();
    try {
      expect(await list(h)).toMatchObject({ disabled: false, tickets: [], omitted: 0 });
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
        expect(await h.tickets(p)).toMatchObject({ disabled: true });
      }
      // 关闭期间帧 / 交互 / 入站消息照常流动：账面零动作、零报错
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      runSettled(h, 'conv-a', 'r1', 'completed', 'x');
      interactionFrame(h, 'opened', interaction('ask-1'));
      interactionFrame(h, 'replied', interaction('ask-1'));
      interactionFrame(h, 'closed', interaction('ask-1'));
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
      runSettled(h, 'conv-a', 'r1', 'completed', 'x');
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
      expect(await h.tickets({})).toMatchObject({ disabled: true });
      expect(h.adapter.started).toBe(true); // 通道不因账开关重启
      const snap = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, 'conv-a', 'r1', 'completed', 'x');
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
      expect(await list(h)).toMatchObject({ disabled: false, tickets: [], omitted: 0 });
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
      runSettled(h, 'conv-a', 'r1', 'completed', '结果');
      t = ticketOf('tk-1');
      expect(dispatchOf(t, 'qd-1')).toMatchObject({ runId: 'r1', outcome: 'ok', finish: 'completed' });
      expect(t.status).toBe('done');
      expect(h.adapter.sent).toHaveLength(0); // 账的结算零出向（配对表无此 run）
    } finally { await h.dispose(); }
  });

  // 收束词自 cr-1616 全链同拼写、事实链上不并词：循环结果 → 账本 run-end 行的原样入账锁在
  // ac-shell-conversation 用例，行 → 帧锁在 ac-wire-format 用例——本用例锁行侧。
  it('结局口径：ok ⇔ completed——interrupted / error / max-steps / veto 记 failed 且收束词原样留存；缺席按 error 记 failed → recoverable；再派开新轮', async () => {
    seedFile();
    const h = await boot();
    try {
      const cases = [['interrupted', 'interrupted'], ['error', 'error'], ['max-steps', 'max-steps'], ['veto', 'veto'], ['', 'error']] as const;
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

  it('收束词表对拍（cr-1616）：票面词表 ≡ 账本词表（ac-ticket-core 与 ac-ledger-core 零依赖并存，任一处改词另一处没跟上即红）', () => {
    expect([...RUN_FINISH_WORDS].sort()).toEqual([...LEDGER_RUN_FINISH_WORDS].sort());
  });

  it('未命中不结算：无 ticketId / 未知票 / 会话不符 / 已绑幂等——账面不变', async () => {
    seedFile();
    const h = await boot();
    try {
      const before = fs.readFileSync(TICKETS_FILE, 'utf8');
      runStarted(h, 'conv-a', 'foreign', { inboundRequestId: 'qd-1' }); // 无 ticketId：不是本账的 run
      runStarted(h, 'conv-a', 'r9', { ticketId: 'tk-unknown' });       // 未知票
      runSettled(h, 'conv-a', 'r9', 'completed', 'x');                       // 索引无此 run
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1' });
      const bound = fs.readFileSync(TICKETS_FILE, 'utf8');
      runStarted(h, 'conv-a', 'r2', { ticketId: 'tk-1' }); // 已绑：幂等不覆盖
      runSettled(h, 'conv-b', 'r1', 'completed', 'x');          // 会话不符：不命中
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(bound);
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
    } finally { await h.dispose(); }
  });

  it('同一帧两账各写各的：带 ticketId 的帧——配对绑定 / 回发不变，账面同步记 runId 与结局', async () => {
    seedFile(() => {}, 'conv-w');
    const h = await boot();
    try {
      // 配对表侧的派活条目（B2 的 dispatch_task 路径将落此形态；此处手工登记）
      h.svc['table'].register({ requestId: 'qd-1', source: { channel: 'qq', openid: 'u1', msgRef: 'm-9' }, conversationId: 'conv-w', timeoutMs: 600_000 });
      runStarted(h, 'conv-w', 'r1', { inboundRequestId: 'qd-1', ticketId: 'tk-1' });
      expect(h.svc.pairingOf('qd-1')?.runId).toBe('r1');
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
      runSettled(h, 'conv-w', 'r1', 'completed', '任务结果');
      await sleep(50);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '任务结果', msgRef: 'm-9' }]);
      expect(h.svc.pairingOf('qd-1')?.status).toBe('sent');
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1')).toMatchObject({ outcome: 'ok', finish: 'completed' });
      expect(ticketOf('tk-1').status).toBe('done');
    } finally { await h.dispose(); }
  });

  it('interaction：开 → 记在该会话最近的派活（cr-1613：run 收束后仍在）；replied 出账（审批卡答复后不 close）；closed 出账', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    try {
      interactionFrame(h, 'opened', interaction('ap-1', 'conv-a', 'approval'));
      expect(ticketOf('tk-1').blockers).toEqual([{ interactionId: 'ap-1', requestId: 'qd-1' }]);
      interactionFrame(h, 'replied', interaction('ap-1', 'conv-a', 'approval'));
      expect(ticketOf('tk-1').blockers).toEqual([]);
      interactionFrame(h, 'opened', interaction('ask-2'));
      expect(ticketOf('tk-1').blockers).toHaveLength(1);
      interactionFrame(h, 'closed', interaction('ask-2'));
      expect(ticketOf('tk-1').blockers).toEqual([]);
      // 结算后（run 收束）再开的交互仍归该会话最近的派活——等人是会话事实，不动五态
      runSettled(h, 'conv-a', 'r1', 'completed');
      interactionFrame(h, 'opened', interaction('ap-3'));
      expect(ticketOf('tk-1').blockers).toEqual([{ interactionId: 'ap-3', requestId: 'qd-1' }]);
      expect(ticketOf('tk-1').status).toBe('done');
    } finally { await h.dispose(); }
  });
});

describe('任务账 B1：持久化与启动恢复（§3.7）', () => {
  it('宿主重启后账面不变：帧 / 交互写入已落盘，重建服务后账面一致、run 索引可用', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    interactionFrame(h, 'opened', interaction('ask-1'));
    expect(ticketOf('tk-1').blockers).toHaveLength(1);
    await h.dispose();
    const before = rawTickets();
    const h2 = await boot();
    try {
      expect((await list(h2)).tickets).toEqual(before);
      // fromJSON 重建 run 索引：重启后同 run 的收束帧仍命中
      runSettled(h2, 'conv-a', 'r1', 'completed');
      const t = ticketOf('tk-1');
      expect(t.status).toBe('done');
      expect(t.blockers).toEqual([{ interactionId: 'ask-1', requestId: 'qd-1' }]); // 收束不清等人（cr-1613）
    } finally { await h2.dispose(); }
  });

  it('对账补结·任务账单边（cr-1622）：派活在飞而已无在飞配对条目，账本已有收束行 → 60s 扫补结局（无回程锚不投信）；读不到 / 词外 = 不猜', async () => {
    seedFile((t) => {
      t.onRunStarted({ conversationId: 'conv-a', runId: 'r-ok', ticketId: 'tk-1' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-2', conversationId: 'conv-b', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-b', runId: 'r-int', ticketId: 'tk-1', requestId: 'qd-2' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-3', conversationId: 'conv-c', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-c', runId: 'r-weird', ticketId: 'tk-1', requestId: 'qd-3' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-4', conversationId: 'conv-d', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-d', runId: 'r-live', ticketId: 'tk-1', requestId: 'qd-4' });
      t.register({ ticketId: 'tk-1', scope: SCOPE, requestId: 'qd-5', conversationId: 'conv-e', delivery: 'queue' });
      t.onRunStarted({ conversationId: 'conv-e', runId: 'r-bare', ticketId: 'tk-1', requestId: 'qd-5' });
    });
    writeLedger('conv-a', settledSlice('r-ok', 'completed', '结果'));
    writeLedger('conv-b', settledSlice('r-int', 'interrupted'));
    writeLedger('conv-c', [{ type: 'run-end', run: 'r-weird', finish: 'weird' }]); // 词外
    writeLedger('conv-d', [{ type: 'message', role: 'agent', content: '还在跑' }]); // 无收束行
    writeLedger('conv-e', [{ type: 'run-end', run: 'r-bare', finish: 'completed' }]); // 无终稿行：票面只记结局事实，无回程可丢
    const warns: string[] = [];
    const h = await boot({}, (ctx) => {
      vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    });
    try {
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').outcome).toBeUndefined(); // 载入时不单边结算——等 60s 扫连回程一起办
      h.svc['sweepExpired']();
      await sleep(20);
      const t = ticketOf('tk-1');
      expect(dispatchOf(t, 'qd-1')).toMatchObject({ outcome: 'ok', finish: 'completed' });
      expect(dispatchOf(t, 'qd-2')).toMatchObject({ outcome: 'failed', finish: 'interrupted' });
      expect(dispatchOf(t, 'qd-3').outcome).toBeUndefined(); // 词外不猜
      expect(dispatchOf(t, 'qd-4').outcome).toBeUndefined(); // 仍在飞
      expect(dispatchOf(t, 'qd-5')).toMatchObject({ outcome: 'ok', finish: 'completed' }); // 收束行在场即成立（终稿行缺席只影响回程）
      expect(t.status).toBe('working');
      // 来源条目不在配对表 → 任务收束信无回程锚，不投（warn 留痕）
      expect(h.po.dispatched).toHaveLength(0);
      expect(warns.filter((w) => w.includes('任务收束信无回程锚'))).toHaveLength(3);
    } finally { await h.dispose(); vi.restoreAllMocks(); }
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
      t.onRunSettled({ conversationId: 'conv-c', runId: 'r3', finish: 'completed' });
    });
    const h = await boot();
    try {
      const all = await list(h);
      expect(all.disabled).toBe(false);
      expect(all.omitted).toBe(0);
      expect(all.tickets!.map((t) => t.ticketId)).toEqual(['tk-1', 'tk-2', 'tk-3']); // 等人置顶，其余保持铸账序
      expect(dispatchOf(all.tickets![0], 'qd-1')).toMatchObject({ requestId: 'qd-1', conversationId: 'conv-a', runId: 'r1' });
      expect(all.tickets![2]).toMatchObject({ status: 'done', decision: '第三件', scope: SCOPE });
      expect(dispatchOf(all.tickets![2], 'qd-3')).toMatchObject({ outcome: 'ok', finish: 'completed' });
      const u2 = await list(h, { channel: 'qq', openid: 'u2' });
      expect(u2.tickets!.map((t) => t.ticketId)).toEqual(['tk-2']);
      const cut = await list(h, { limit: 2 });
      expect(cut.tickets!.map((t) => t.ticketId)).toEqual(['tk-1', 'tk-2']);
      expect(cut.omitted).toBe(1);
    } finally { await h.dispose(); }
  });

  it('cr-1890 前台树读面：list 回执带 reception[]（判定会话索引）+ channels[]（通道索引）；派活条目带执行者 agentId；账停用同样带索引', async () => {
    // 注册表里已有派活会话的 meta（dispatch_task new 登记面落的）——执行者由它反查
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-a.json'), JSON.stringify({ id: 'conv-a', agentId: 'worker' }), 'utf8');
    seedFile((t) => t.register({ scope: SCOPE, requestId: 'qd-2', conversationId: 'conv-b', delivery: 'queue', decision: '乙的任务' }));
    const h = await boot();
    try {
      const r = (await h.tickets({})) as { disabled: boolean; reception: Array<Record<string, unknown>>; channels: Array<Record<string, unknown>>; tickets: Ticket[] };
      expect(r.disabled).toBe(false);
      // 判定会话索引（cr-1899 全局一条）：恒一条 key:'global'；判定者 = 全局块；通道索引只带入口属性
      const conv = h.svc.status()[0].receptionConversationId as string;
      expect(r.reception).toEqual([{ key: 'global', conversationId: conv, agentId: 'admin' }]);
      expect(r.channels).toEqual([{ id: 'qq', adapter: 'fake', running: true }]);
      // 派活执行者：有 meta 的带 agentId，没有的不带（不臆造）
      const tk1 = r.tickets.find((t) => t.ticketId === 'tk-1')!;
      expect(tk1.dispatches[0]).toMatchObject({ conversationId: 'conv-a', agentId: 'worker' });
      const tk2 = r.tickets.find((t) => t.ticketId === 'tk-2')!;
      expect(tk2.dispatches[0]).toMatchObject({ conversationId: 'conv-b' });
      expect(tk2.dispatches[0]).not.toHaveProperty('agentId');
      // 账停用：树仍可画根 + 判定会话叶
      h.setInbound({ ticketLedger: { enabled: false } });
      const off = (await h.tickets({})) as { disabled: boolean; reception: unknown[]; channels: unknown[] };
      expect(off.disabled).toBe(true);
      expect(off.reception).toEqual(r.reception);
      expect(off.channels).toEqual(r.channels);
    } finally { await h.dispose(); }
  });

  it('cr-1899 判定会话索引恒一条（key:global）；登记 origin agent:inbound-global、不带 channel 词形；多用户 / 多通道不增条', async () => {
    const h = await boot({ allowFrom: ['u1', 'u2'] });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-iso' }));
      h.adapter.onMessage!(MSG({ msgId: 'm-iso-2', from: { id: 'u2', name: '小红' } }));
      await sleep(60);
      h.setInboundWithWebui();
      await h.svc.deliverInbound('运营者的任务');
      await sleep(60);
      const r = (await h.tickets({})) as { reception: Array<Record<string, unknown>>; channels: Array<Record<string, unknown>> };
      expect(r.reception).toHaveLength(1);
      expect(r.reception[0]).toEqual({ key: 'global', conversationId: h.svc.status()[0]!.receptionConversationId, agentId: 'admin' });
      expect(r.channels.map((c) => c.id).sort()).toEqual(['qq', 'webui']);
      const reg = h.regs.find((x) => x.id === r.reception[0]!.conversationId);
      expect(reg).toMatchObject({ agentId: 'admin', origin: 'agent:inbound-global', participants: ['admin'], rebind: true });
      expect(reg).not.toHaveProperty('channel'); // 判定会话不属于任何入口
      expect(reg).not.toHaveProperty('workspaceId'); // 未配 workspace 也入册（WebUI 前台树经 singles/get 打开）
      // 三个来源（u1 / u2 / 运营者）的配对条目都落同一判定会话
      expect(h.svc.pairingOf('qqb-m-iso')!.conversationId).toBe(r.reception[0]!.conversationId);
      expect(h.svc.pairingOf('qqb-m-iso-2')!.conversationId).toBe(r.reception[0]!.conversationId);
      expect(h.svc.pairingOf('webuib-' + h.svc.pairings().find((p) => p.source.channel === 'webui')!.requestId.slice('webuib-'.length))!.conversationId).toBe(r.reception[0]!.conversationId);
    } finally { await h.dispose(); }
  });

  it('stop：在飞票 → cancelled、revoked = 在飞派活 requestId、等人出账；幂等；此后帧不再改账；未知票拒', async () => {
    seedFile((t) => t.onRunStarted({ conversationId: 'conv-a', runId: 'r1', ticketId: 'tk-1' }));
    const h = await boot();
    try {
      interactionFrame(h, 'opened', interaction('ask-1'));
      expect(ticketOf('tk-1').blockers).toHaveLength(1);
      expect(await act(h, { action: 'stop', ticketId: 'tk-1' })).toEqual({ ok: true, ticketId: 'tk-1', revoked: ['qd-1'] });
      const t = ticketOf('tk-1');
      expect(t.status).toBe('cancelled');
      expect(t.blockers).toEqual([]);
      expect(dispatchOf(t, 'qd-1').outcome).toBe('cancelled');
      const snap = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, 'conv-a', 'r1', 'completed', 'x'); // 索引已撤 → 不结算
      interactionFrame(h, 'opened', interaction('ask-2'));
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
      expect(env.delivery).toBe('queue'); // cr-1946：判据 = 判定 run 真在飞（run-started 帧），非 pending 判定条目在场
      expect(env.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(env.text).toContain('【任务重试】');
      expect(env.text).toContain('tk-1');
      expect(env.text).toContain('整理周报');
      expect(env.text).toContain('conv-a · failed（被中断）'); // cr-1618：收束词按词表标注写明
      expect(env.payload.meta.inboundRequestId).toBe('qd-1'); // dispatch_task / send_reply 按它取入站来源
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before); // 账面零写入

      // 重试 run 起跑 / 收束：配对表零出向（锚条目非在飞、非通知在飞——终稿不当答复发）
      runStarted(h, env.uuid, 'rr-1', { inboundRequestId: 'qd-1' });
      runSettled(h, env.uuid, 'rr-1', 'completed', '重试 run 的终稿');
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
      t.onRunSettled({ conversationId: 'conv-c', runId: 'r3', finish: 'completed' }); // tk-3：done，配对表无条目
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
      expect(await h.tickets({ action: 'nope' })).toMatchObject({ disabled: true });
    } finally { await h.dispose(); }
  });
});
// ---------------- B2（cr-1600）：dispatch_task 接登记——票走真派活路径 ----------------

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

describe('任务账 B2：dispatch_task 接登记（§3.0 插入点 / §六 B2）', () => {
  it('一条 IM 消息 → 判定 → dispatch_task → 有 ticket（铸新 + 首派）；worker 收束 → 记 outcome、票面 done、终稿回发不变', async () => {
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
      // 服务台收到的登记含判定会话恒登记（cr-1890）——按会话 id 取派活登记
      expect(h.regs.find((x) => x.id === out.conversationId)).toMatchObject({ agentId: 'worker', origin: 'agent:admin', channel: 'qq@u1' });
      // worker 收束：run-started 绑 run → run/settled 记 outcome（ok ⇔ stop）
      runStarted(h, out.conversationId, 'run-' + env.requestId, { inboundRequestId: out.requestId, ticketId: out.ticketId });
      expect(dispatchOf(ticketOf(out.ticketId!), out.requestId).runId).toBe('run-' + env.requestId);
      expect(h.svc.pairingOf(out.requestId)?.runId).toBe('run-' + env.requestId);
      runSettled(h, out.conversationId, 'run-' + env.requestId, 'completed', '周报已整理');
      await sleep(40);
      expect(dispatchOf(ticketOf(out.ticketId!), out.requestId)).toMatchObject({ outcome: 'ok', finish: 'completed' });
      expect(ticketOf(out.ticketId!).status).toBe('done');
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '周报已整理', msgRef: 'm-1' }]); // 回发分毫不变（off 直发）
      expect(h.shell.frames).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('续投同票（dispatch_task 带 ticket）：已收束再派开新轮、decision 缺省沿用（给则覆写）；steer 并入派活随主收束', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const first = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '写方案', summary: '写发布方案' })).result as DispatchOut;
      runStarted(h, first.conversationId, 'r1', { inboundRequestId: first.requestId, ticketId: first.ticketId });
      runSettled(h, first.conversationId, 'r1', 'completed', '方案 v1');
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
        [first.requestId, 'ok', 'completed'], [out2.requestId, 'failed', 'error'], [out3.requestId, 'failed', 'error'],
      ]);
      expect(after.status).toBe('recoverable');
      expect(h.svc.pairingOf(out3.requestId)?.status).toBe('settled'); // 配对表 cascade 照旧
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
      expect(await list(h)).toMatchObject({ disabled: false, tickets: [], omitted: 0 });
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
      runSettled(h, out.conversationId, 'r1', 'completed', '结果');
      await sleep(40);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '结果', msgRef: 'm-1' }]);
      expect(await act(h, { action: 'stop', ticketId: 'tk-ghost' })).toMatchObject({ disabled: true });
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
  it('pending 表之后并入：全量投影（cr-1899——所有入口 / 用户的票一张表，票行带通道标签）、decision 不截断、派活压缩、等人置顶 + 不可续投标注、总量上限；账停用无此段', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h, 'm-1', '第一句');
      const long = '一句话任务描述。'.repeat(30);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: long })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      interactionFrame(h, 'opened', interaction('ask-1', a.conversationId)); // 等人
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙的任务' })).result as DispatchOut;
      h.svc['tickets']!.register({ scope: { channel: 'tg', openid: 'u2' }, requestId: 'qd-u2', conversationId: 'conv-u2', delivery: 'queue', decision: '别人的任务' });
      await inbound(h, 'm-2', '第二句');
      const text = (h.po.dispatched.at(-1) as { text: string }).text;
      const idx = text.indexOf('[任务账]');
      expect(idx).toBeGreaterThan(text.indexOf('[pending 分派表]'));
      const section = text.slice(idx);
      expect(section).toContain('[任务账] 3 件'); // 他入口 / 他用户的票也可见（判定者统管全部入口）
      expect(section).toContain('- 票 ' + b.ticketId + ' · working · 通道 qq · 第 1 轮 · 乙的任务'); // 票行带通道标签
      expect(section).toMatch(/- 票 [0-9a-f-]+ · working · 通道 tg · 第 1 轮 · 别人的任务/);
      // 等人置顶：a 排在 b 之前；decision 不截断；派活压缩行；不可续投标注
      expect(section).toContain('- 票 ' + a.ticketId + ' · working · 通道 qq · 等人中 · 不可续投：同票有在飞派活，续投将排在其后 · 第 1 轮 · ' + long);
      expect(section).toContain('  派活：会话 …' + a.conversationId.slice(-8) + ' · in-flight · 第 1 轮');
      expect(section.indexOf('票 ' + a.ticketId)).toBeLessThan(section.indexOf('票 ' + b.ticketId));
      // 总量上限：按任务数截断、省略计数；等人票不因截断被挤掉
      for (let i = 0; i < 22; i++) h.svc['tickets']!.register({ scope: SCOPE, requestId: 'fill-' + i, conversationId: 'conv-' + i, delivery: 'queue', decision: '填充' + i });
      await inbound(h, 'm-3', '第三句');
      const cut = (h.po.dispatched.at(-1) as { text: string }).text;
      const cutSection = cut.slice(cut.indexOf('[任务账]'));
      expect(cutSection).toContain('[任务账] 25 件');
      expect(cutSection.match(/^- 票 /gm)).toHaveLength(20);
      expect(cutSection).toContain('…另有 5 件未列（上限 20，如需全量请查 inbound/tickets）');
      expect(cutSection).toContain('票 ' + a.ticketId);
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
      runSettled(h, a.conversationId, 'r1', 'completed', '结果');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string; uuid: string; delivery: string; payload: { meta: Record<string, unknown> } };
      expect(notice.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(notice.delivery).toBe('queue'); // cr-1946：判定 run 已收束（判定者 dispatch_task 完终稿），pending 等 send_reply——不再 steer 注入会话上别的 run
      expect(notice.text).toContain('【结束通知】');
      expect(notice.text).toContain('任务账：票 ' + a.ticketId + ' · 本派活 ok → 票面 done（第 1 轮）');
      expect(notice.text).toContain('- 收束态：正常完成');
      expect(notice.text).toContain('同票续投');
      expect(notice.payload.meta.inboundRequestId).toBe(a.requestId);
      expect(h.adapter.sent).toHaveLength(0); // 通知在飞，等判定者 send_reply
      // 失败结局 → recoverable：点明续投路径
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙' })).result as DispatchOut;
      runStarted(h, b.conversationId, 'r2', { inboundRequestId: b.requestId, ticketId: b.ticketId });
      runSettled(h, b.conversationId, 'r2', 'error', '');
      await sleep(40);
      const notice2 = h.po.dispatched.at(-1) as { text: string };
      expect(notice2.text).toContain('本派活 failed（运行出错） → 票面 recoverable'); // cr-1618：失败原因按词表标注写明
      expect(notice2.text).toContain('- 收束态：运行出错');
      expect(notice2.text).toContain('dispatch_task 带 ticket=' + b.ticketId + ' 续投');
    } finally { await h.dispose(); }
  });

  it('结束通知落全局判定会话（cr-1899：发件人各异也同一会话——与任务账三封信同源；cr-1627 的 per-openid 落点退役）；同通道他用户判定条目在飞仍 steer', async () => {
    const h = await boot({ allowFrom: ['u1', 'u2'], digestMode: 'always' });
    try {
      const inId = await inbound(h, 'm-1');
      h.adapter.onMessage!(MSG({ msgId: 'm-2', from: { id: 'u2', name: '小红' }, text: '另一件事' }));
      await sleep(40);
      const u1Conv = h.svc.pairingOf(inId)!.conversationId;
      expect(u1Conv).toBe(h.svc.pairingOf('qqb-m-2')!.conversationId); // 全局一条
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, 'r1', 'completed', '结果');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string; uuid: string; delivery: string };
      expect(notice.text).toContain('【结束通知】');
      expect(notice.uuid).toBe(u1Conv);
      // cr-1946：判定 run 未在飞（m-1 判定 run 已收束）→ queue；跨源不并批判据仍在（judgeDeliveryOf 循环体），
      // 本例验证落点；同源在飞 steer 见 service.test cr-1946 用例
      expect(notice.delivery).toBe('queue');
    } finally { await h.dispose(); }
  });

  it('三封判定信同规则（cr-1899 方案 a）：他通道判定条目在飞时，本通道的结束通知 / 重试信 queue；判定会话空闲时 steer', async () => {
    seedFile();
    const h = await boot({ digestMode: 'always' });
    // 两通道并存且都走通知链路（setInboundWithWebui 的 qq 通道是 digestMode:off——此处直接设）
    (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [
      { ...CHANNEL, digestMode: 'always' },
      { ...CHANNEL, id: 'webui', adapter: 'webui', allowFrom: ['operator'] },
    ] });
    try {
      // 运营者前台发言 → webui 判定条目在飞（他通道）

      await h.svc.deliverInbound('运营者的任务');
      await sleep(40);
      const webuiEntry = h.svc.pairings().find((p) => p.source.channel === 'webui')!;
      expect(webuiEntry.status).toBe('pending');
      // qq 入站 → 判定 → dispatch_task → 收束 → 结束通知：webui 条目在飞 → queue（不注入运营者的判定 run）
      const inId = await inbound(h, 'm-1');
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, 'r1', 'interrupted', '');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string; uuid: string; delivery: string };
      expect(notice.text).toContain('【结束通知】');
      expect(notice.delivery).toBe('queue');
      expect(notice.uuid).toBe(webuiEntry.conversationId);
      // 重试信（任务账侧）：锚 = 已收束的派活条目（通知在飞收口 + sent）；webui 条目仍在飞 → queue
      h.svc['table'].settleNotified(a.requestId);
      h.svc['table'].markSent(a.requestId);

      expect(await act(h, { action: 'retry', ticketId: a.ticketId! })).toMatchObject({ ok: true, dispatchedTo: webuiEntry.conversationId });
      const retry = h.po.dispatched.at(-1) as { text: string; delivery: string };
      expect(retry.text).toContain('【任务重试】');
      expect(retry.delivery).toBe('queue');
      // 运营者的判定条目收束（判定会话空闲）→ 同票再重试：cr-1946 起判据 = 判定 run 真在飞（run-started 帧），
      // 不是「pending 判定条目在场」——此处无 run-started → queue（空闲即起 run，与 steer 同效）
      h.svc['table'].settleRun({ conversationId: webuiEntry.conversationId, runId: 'r-webui', text: '已派' });
      h.svc['table'].bindRun({ conversationId: webuiEntry.conversationId, requestId: webuiEntry.requestId, runId: 'r-webui' });
      h.svc['table'].settleRun({ conversationId: webuiEntry.conversationId, runId: 'r-webui', text: '已派' });
      h.svc['table'].markSent(webuiEntry.requestId);
      expect(h.svc.pairingOf(webuiEntry.requestId)!.status).toBe('sent');
      expect(await act(h, { action: 'retry', ticketId: a.ticketId! })).toMatchObject({ ok: true });
      const retry2 = h.po.dispatched.at(-1) as { text: string; delivery: string };
      expect(retry2.delivery).toBe('queue');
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
      expect(letter.delivery).toBe('queue'); // cr-1946：判据 = 判定 run 真在飞（run-started 帧），非 pending 判定条目在场
      expect(letter.text).toContain('【任务收束】你分派的派活已收束，但配对表无在飞条目（经任务账路由）：票 tk-1');
      expect(letter.text).toContain('- 任务：整理周报');
      expect(letter.text).toContain('会话 conv-w · failed（被中断） → 票面 recoverable（第 1 轮）');
      expect(letter.text).toContain('dispatch_task 带 ticket=tk-1');
      expect(letter.payload.meta.inboundRequestId).toBe('qqb-m-1');
      expect(h.adapter.sent).toHaveLength(0); // 配对表无此 run：不直发
      expect(ticketOf('tk-1').status).toBe('recoverable');
      // 无锚（派活 / 来源条目都不在配对表）→ 不发信、记 warn；账面照常结算
      const before2 = h.po.dispatched.length;
      runSettled(h, 'conv-z', 'rz', 'completed', 'x');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before2);
      expect(warns.some((w) => w.includes('任务收束信无回程锚'))).toBe(true);
      expect(ticketOf('tk-2').status).toBe('done');
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });
});


// ---------------- channel:webui（cr-1898）：WebUI 运营者前台作为虚拟通道 ----------------

describe('channel:webui（cr-1898）：运营者发言经入站链进账——dispatch_task 核心路径不改', () => {
  it('deliverInbound → 配对登记 + 判定信（带入站锚 + 工具面 meta）；白名单外丢弃；isWebuiReception 只认真判定会话', async () => {
    const h = await boot();
    h.setInboundWithWebui();
    await sleep(60);
    try {
      expect(h.svc.isWebuiReception('conv-plain')).toBe(false);
      const conv = h.svc.status().find((s) => s.id === 'webui')!.receptionConversationId as string;
      expect(h.svc.isWebuiReception(conv)).toBe(true);
      const n0 = h.po.dispatched.length;
      expect(await h.svc.deliverInbound('整理周报派给 X')).toBe(true);
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(n0 + 1);
      const env = h.po.dispatched[n0] as { to: string; uuid: string; origin: string; text: string; payload: { meta: Record<string, unknown> } };
      expect(env.to).toBe('admin');
      expect(env.uuid).toBe(conv);
      expect(env.origin).toBe('inbound');
      expect(env.text).toContain('来自 运营者(operator)');
      expect(env.text).toContain('本条来自 WebUI 运营者前台');
      expect(env.text).not.toContain('你是入向通道判定者');
      expect(env.payload.meta).toMatchObject({ inboundRequestId: expect.stringMatching(/^webuib-/), toolMode: 'tc-base', toolsOverride: true, tools: expect.arrayContaining(['dispatch_task', 'send_reply']) });
      const rec = h.svc.pairingOf(env.payload.meta.inboundRequestId as string)!;
      expect(rec.source).toEqual({ channel: 'webui', openid: 'operator' });
      expect(rec.conversationId).toBe(conv);
      // 判定 run 收束（直答，未 dispatch_task）→ 终稿不出向 IM（webui 适配器不发送），条目 sent
      runStarted(h, conv, 'rj', { inboundRequestId: rec.requestId });
      runSettled(h, conv, 'rj', 'completed', '已收到');
      await sleep(40);
      expect(h.svc.pairingOf(rec.requestId)?.status).toBe('sent');
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('判定者 dispatch_task → 票 scope = webui × operator；worker 收束 → 结束通知回 webui 判定会话（写终稿措辞，无 send_reply 要求）；send_reply 落通信卷不报错', async () => {
    const h = await boot();
    h.setInboundWithWebui({ digestMode: 'always' });
    await sleep(60);
    try {
      await h.svc.deliverInbound('整理周报派给 X');
      await sleep(60);
      const conv = h.svc.status().find((s) => s.id === 'webui')!.receptionConversationId as string;
      // 入站键 = 配对表里 webui 通道的 pending 条目（requestId 由内容指纹铸——不猜键）
      const inRec = [...h.svc.pairings()].find((r) => r.source.channel === 'webui' && r.conversationId === conv)!;
      const a = (await h.svc.dispatchNew({ inboundRequestId: inRec.requestId, targetAgent: 'worker', text: '调研并整理周报', summary: '整理周报' })).result as DispatchOut;
      expect(ticketOf(a.ticketId!)).toMatchObject({ status: 'working', scope: { channel: 'webui', openid: 'operator' }, origin: [inRec.requestId] });
      expect(h.regs.find((x) => x.id === a.conversationId)).toMatchObject({ agentId: 'worker', channel: 'webui@operator' });
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, 'r1', 'completed', '周报已整理');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string; uuid: string; payload: { meta: Record<string, unknown> } };
      expect(notice.uuid).toBe(conv);
      expect(notice.text).toContain('【结束通知】');
      expect(notice.text).toContain('把结果直接写在你的终稿里给运营者');
      expect(notice.text).not.toContain('然后 send_reply 回用户');
      expect(h.adapter.sent).toHaveLength(0);
      // 判定者仍可 send_reply（落通信卷即送达——运营者在会话里看）
      const r = await h.svc.replyToSource(a.requestId, '周报摘要');
      expect(r.ok).toBe(true);
      expect(h.adapter.sent).toHaveLength(0);
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('决策卡不转发（不入挂起队列——下一条发言不被吞作答案）；重试信锚 webui 派活条目、写明 send_reply 不可用', async () => {
    const h = await boot();
    h.setInboundWithWebui();
    await sleep(60);
    try {
      await h.svc.deliverInbound('甲');
      await sleep(60);
      const conv = h.svc.status().find((s) => s.id === 'webui')!.receptionConversationId as string;
      const inRec = [...h.svc.pairings()].find((r) => r.source.channel === 'webui' && r.conversationId === conv)!;
      const a = (await h.svc.dispatchNew({ inboundRequestId: inRec.requestId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      interactionFrame(h, 'opened', { ...interaction('ask-1', a.conversationId), payload: { questions: [{ question: '用哪个方案？', options: ['A', 'B'] }] } });
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('awaiting_answer');
      expect(ticketOf(a.ticketId!).blockers).toHaveLength(1);
      // 运营者下一句不是答案——是新的判定输入（不入队 = 不吞）
      const n0 = h.po.dispatched.length;
      expect(await h.svc.deliverInbound('顺便再查一下别的事')).toBe(true);
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(n0 + 1);
      expect((h.po.dispatched[n0] as { text: string }).text).toContain('顺便再查一下别的事');
      // 重试信
      runSettled(h, a.conversationId, 'r1', 'error', '');
      await sleep(40);
      const before = h.po.dispatched.length;
      expect(await act(h, { action: 'retry', ticketId: a.ticketId })).toMatchObject({ ok: true });
      const letter = h.po.dispatched[before] as { text: string; uuid: string };
      expect(letter.uuid).toBe(conv);
      expect(letter.text).toContain('send_reply 不可用');
      expect(letter.text).not.toContain('send_reply 告知用户');
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });
});

describe('收束词表批 2（cr-1618）：veto 收束兜底 + 结束通知写明原因', () => {
  it('veto 收束兜底：run 起跑前被拦截不发 run-started——收束帧带驱动信封 id，按它补绑未绑的派活条目；两账当场结算（failed + veto），不等配对超时', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      const envelopeId = h.svc.pairingOf(a.requestId)!.dispatchEnvelopeId!;
      expect(h.svc.pairingOf(a.requestId)?.runId).toBeUndefined(); // 未绑（无 run-started 帧）
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId).runId).toBeUndefined();
      const run = 'run-' + envelopeId;
      // 无 run-started 帧（veto 不发）；收束帧带 run-end 行投影的 envelopeId
      runSettled(h, a.conversationId, run, 'veto', '本会话起跑前被策略拦截', { envelopeId });
      await sleep(40);
      // 配对表：补绑 → settled → 拦截说明照发用户（off 直发）→ sent；不再等超时告知
      expect(h.svc.pairingOf(a.requestId)).toMatchObject({ runId: run, status: 'sent' });
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '本会话起跑前被策略拦截', msgRef: 'm-1' }]);
      // 任务账：run 绑定 + 当场结算 failed（veto）→ recoverable（此前：等配对超时才记「超时」）
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ runId: run, outcome: 'failed', finish: 'veto' });
      expect(ticketOf(a.ticketId!).status).toBe('recoverable');
    } finally { await h.dispose(); }
  });

  it('veto 收束兜底（always 档）：结束通知写明「起跑前被拦截」——收束态与任务账行都按词表标注；拦截器空文本时给用户可读兜底', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      const run = 'run-' + h.svc.pairingOf(a.requestId)!.dispatchEnvelopeId!;
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, run, 'veto', '', { envelopeId: h.svc.pairingOf(a.requestId)!.dispatchEnvelopeId });
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string };
      expect(notice.text).toContain('- 收束态：起跑前被拦截');
      expect(notice.text).toContain('本派活 failed（起跑前被拦截） → 票面 recoverable（第 1 轮）');
      expect(h.adapter.sent).toHaveLength(0); // 通知在飞，等判定者 send_reply
      // 判定会话读得到空正文的事实：任务账侧收束词原样留存
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'failed', finish: 'veto' });
    } finally { await h.dispose(); }
  });

  it('兜底是结构命中：信封 id 不符 / 会话不符的收束帧不绑——账面与配对表不变、零出向', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      const envelopeId = h.svc.pairingOf(a.requestId)!.dispatchEnvelopeId!;
      const before = fs.readFileSync(TICKETS_FILE, 'utf8');
      runSettled(h, a.conversationId, 'run-foreign', 'completed', '外来终稿', { envelopeId: 'inbound-dispatch-other' }); // 信封 id 不符
      runSettled(h, 'conv-other', 'run-x', 'veto', 'x', { envelopeId }); // 会话不符
      expect(h.svc.pairingOf(a.requestId)?.runId).toBeUndefined();
      expect(fs.readFileSync(TICKETS_FILE, 'utf8')).toBe(before);
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('结束通知写明原因：步数耗尽 → 收束态与任务账行写「步数预算耗尽」（末步旁白非空不再读成正常完成）；同轮其余派活的显式原因（超时）进文案', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      const inId = await inbound(h);
      const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '甲', summary: '甲' })).result as DispatchOut;
      // 同轮扇出（a 在飞时续投同票）：b 另派一个会话，随后按超时显式结算（sweepExpired 同一入口）
      const b = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '乙', summary: '乙', ticketId: a.ticketId })).result as DispatchOut;
      expect(b.ticketId).toBe(a.ticketId);
      expect(ticketOf(a.ticketId!).round).toBe(1);
      h.svc['ticketSettleFailed']([b.requestId], '超时');
      runStarted(h, a.conversationId, 'r1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      runSettled(h, a.conversationId, 'r1', 'max-steps', '末步旁白');
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = h.po.dispatched[before] as { text: string };
      expect(notice.text).toContain('- 收束态：步数预算耗尽');
      expect(notice.text).toContain('本派活 failed（步数预算耗尽） → 票面 recoverable（第 1 轮）');
      expect(notice.text).toContain('- 本轮其余派活：会话 ' + b.conversationId + ' · failed（超时）');
    } finally { await h.dispose(); }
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
      runSettled(h, a.conversationId, 'run-b', 'completed', '迟到的结果');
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
    const h = await boot();
    // 应答面桩 = interaction/reply RPC（与 WebUI 待答卡同一入口）
    h.rpc.set('interaction/reply', (p) => {
      const { id, answer } = p as { id: string; answer: unknown };
      replied.push([id, answer]);
      return { status: 'ok' };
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
      interactionFrame(h, 'opened', ask('ask-1', 'conv-a'));
      interactionFrame(h, 'opened', ask('ask-2', 'conv-b'));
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
      interactionFrame(h, 'opened', ask('ask-3', 'conv-a'));
      interactionFrame(h, 'closed', interaction('ask-3', 'conv-a'));
      h.adapter.onMessage!(MSG({ msgId: 'a-3', text: '这不是答案' }));
      await sleep(40);
      expect(replied).toHaveLength(2);
      expect(h.po.dispatched).toHaveLength(2);
    } finally { await h.dispose(); }
  });
});

// ---------------- B3（cr-1601）：强度 Gate——bot 作者只登记 observed 票、不起判定 run ----------------

describe('任务账 B3：强度 Gate（§二处理序 / §六 B3）', () => {
  it('bot 作者的 IM 消息只产生 observed ticket：无判定投递、无配对条目、不进合并缓冲；票面记来源与所见', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: 'CI #42 构建失败：tests/auth.test.ts 超时', author: 'bot' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(0); // 不起判定 run
      expect(h.svc.pairingOf('qqb-b-1')).toBeUndefined(); // 不登记配对（消息账与它无关）
      expect(fs.existsSync(path.join(ROOT, 'meta', 'inbound-buffer.json'))).toBe(false); // 不进合并缓冲
      expect(h.adapter.sent).toHaveLength(0);
      const res = await list(h);
      expect(res.tickets).toHaveLength(1);
      expect(res.tickets![0]).toMatchObject({ status: 'observed', round: 0, dispatches: [], blockers: [], origin: ['qqb-b-1'], scope: SCOPE });
      expect(res.tickets![0].decision).toBe('bot 作者：CI #42 构建失败：tests/auth.test.ts 超时');
    } finally { await h.dispose(); }
  });

  it('observed 票进判定输入任务段（判定者看得见机器所见）；人（author 缺省 / human）照常判定不受 Gate 影响', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: '部署完成 v1.2.3', author: 'bot' }));
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(0);
      await inbound(h, 'm-1', '看看刚才的部署');
      expect(h.po.dispatched).toHaveLength(1);
      const tid = await firstTicketId(h);
      expect((h.po.dispatched[0] as { text: string }).text).toContain('- 票 ' + tid + ' · observed · 通道 qq · 第 0 轮 · bot 作者：部署完成 v1.2.3');

      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '我是人', author: 'human' }));
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(2);
      expect(h.svc.pairingOf('qqb-m-2')?.status).toBe('pending');
    } finally { await h.dispose(); }
  });

  it('幂等：同 msgId 重投不重复登记（无配对条目——按任务账 origin 判重）；不同 msgId 各自成票', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: '事件一', author: 'bot' }));
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: '事件一', author: 'bot' }));
      h.adapter.onMessage!(MSG({ msgId: 'b-2', text: '事件二', author: 'bot' }));
      await sleep(40);
      const res = await list(h);
      expect(res.tickets!.map((t) => t.decision).sort()).toEqual(['bot 作者：事件一', 'bot 作者：事件二']); // 读面新→旧，不依赖到达序
      expect(res.omitted).toBe(0);
    } finally { await h.dispose(); }
  });

  it('长正文压一行截断（事件载荷不整段进账）；纯附件给计数', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: 'line1\n\n   line2 ' + 'x'.repeat(500), author: 'bot' }));
      h.adapter.onMessage!(MSG({ msgId: 'b-2', text: '', attachments: [{ kind: 'image', url: 'https://x/a.png' }], author: 'bot' }));
      await sleep(40);
      const decisions = (await list(h)).tickets!.map((t) => t.decision);
      expect(decisions).toContain('bot 作者：line1 line2 ' + 'x'.repeat(200 - 'line1 line2 '.length)); // 截断作用于压行后的正文
      expect(decisions).toContain('bot 作者：（无文字，附件 1 个）');
    } finally { await h.dispose(); }
  });

  it('账停用：bot 消息照旧不起判定 run（闸门与账开关无关）、不写文件、不报错', async () => {
    const h = await boot({ ticketLedger: { enabled: false } });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: '机器人说', author: 'bot' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-b-1')).toBeUndefined();
      expect(fs.existsSync(TICKETS_FILE)).toBe(false);
      // 同通道的人照常判定
      await inbound(h);
      expect(h.po.dispatched).toHaveLength(1);
    } finally { await h.dispose(); }
  });

  it('登记失败：告警、不起判定 run、不抛（bot 恒不命令判定——不回落判定）', async () => {
    const warns: string[] = [];
    const h = await boot({}, (ctx) => {
      vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    });
    try {
      vi.spyOn(h.svc['tickets']!, 'observe').mockImplementationOnce(() => { throw new Error('disk full'); });
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: '机器人说', author: 'bot' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(0);
      expect(warns.some((w) => w.includes('登记失败') && w.includes('disk full'))).toBe(true);
      expect(await list(h)).toMatchObject({ disabled: false, tickets: [], omitted: 0 });
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });

  it('处理序：交互答复在强度 Gate 之前（I1 豁免）——挂起 ask 时 bot 消息先作答案回投，不登记 observed', async () => {
    const replied: Array<[string, unknown]> = [];
    const h = await boot();
    h.rpc.set('interaction/reply', (p) => {
      const { id, answer } = p as { id: string; answer: unknown };
      replied.push([id, answer]);
      return { status: 'ok' };
    });
    try {
      await inbound(h);
      h.svc['table'].register({ requestId: 'qd-0', source: { channel: 'qq', openid: 'u1' }, conversationId: 'conv-a', timeoutMs: 600_000 });
      h.svc['table'].bindRun({ conversationId: 'conv-a', requestId: 'qd-0', runId: 'run-0' });
      interactionFrame(h, 'opened', { ...interaction('ask-1', 'conv-a'), payload: { questions: [{ question: '用哪个方案？', options: ['A', 'B'] }] } });
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: 'A', author: 'bot' }));
      await sleep(40);
      expect(replied).toEqual([['ask-1', { answers: ['A'] }]]);
      expect((await list(h)).tickets).toEqual([]);
      expect(h.po.dispatched).toHaveLength(1); // 只有最初那条判定投递
    } finally { await h.dispose(); }
  });
});

/** 首张票 id（list 读面按等人置顶 + 新→旧——单票场景即唯一票） */
async function firstTicketId(h: Harness): Promise<string> {
  const res = await list(h);
  const t = res.tickets![0];
  if (t === undefined) throw new Error('无票');
  return t.ticketId;
}

// ---------------- B6（cr-1602）：线程键——同线程键的后续事件直通所属票，不触发判定 run ----------------

/** 线程票播种：带线程键的入站 → 判定 dispatchNew（票继承线程键）；返回首派与入站键 */
async function seedThreadTicket(h: Harness, thread = 'pr-42'): Promise<{ a: DispatchOut; inId: string }> {
  h.adapter.onMessage!(MSG({ msgId: 'm-1', text: '修 PR 的评审意见', thread }));
  await sleep(40);
  const inId = 'qqb-m-1';
  const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '改代码', summary: '修 PR' })).result as DispatchOut;
  return { a, inId };
}

interface Envelope { to: string; uuid: string; delivery?: string; text: string; requestId: string; payload?: { meta: Record<string, unknown> } }
const envelopeAt = (h: Harness, i: number): Envelope => h.po.dispatched[i] as unknown as Envelope;

describe('任务账 B6：线程键（§四 B6 / §六 B6）', () => {
  it('票继承线程键：带 thread 的入站 → 配对条目带键、判定输入标注 [线程]；dispatch_task 后票面带键、任务段标注、RPC 按线程查询', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      expect(h.svc.pairingOf('qqb-m-1')?.thread).toBe('pr-42');
      expect(envelopeAt(h, 0).text).toContain('[线程] pr-42（分派出的票将继承该线程键');
      expect(ticketOf(a.ticketId!).thread).toBe('pr-42');
      expect(h.svc.pairingOf(a.requestId)?.thread).toBeUndefined(); // 派活条目不带（线程键是来源消息的属性，票面是归宿）
      expect((await list(h, { thread: 'pr-42' })).tickets!.map((t) => t.ticketId)).toEqual([a.ticketId]);
      expect((await list(h, { thread: 'nope' })).tickets).toEqual([]);
      await inbound(h, 'm-2', '继续');
      const text = envelopeAt(h, h.po.dispatched.length - 1).text;
      expect(text).toContain('· 线程 pr-42 ·');
      expect(text).not.toContain('[线程]'); // 无键消息不标注
    } finally { await h.dispose(); }
  });

  it('同线程键的后续事件不触发判定 run，直接续投到所属票（queue：无活跃 run）；入站键即派活条目——收束回程走它', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      runStarted(h, a.conversationId, 'run-1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      runSettled(h, a.conversationId, 'run-1', 'completed', '改好了');
      await sleep(40);
      expect(ticketOf(a.ticketId!).status).toBe('done');
      h.adapter.sent.length = 0;
      const before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充：也修一下测试', thread: 'pr-42' }));
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(before + 1); // 只有派活信封，无判定投递
      const env = envelopeAt(h, before);
      expect(env.to).toBe('worker');
      expect(env.uuid).toBe(a.conversationId); // 票的最近派活会话
      expect(env.delivery).toBe('queue');
      expect(env.text).toContain('【线程续投】线程「pr-42」的后续消息，来自 小明(u1)');
      expect(env.text).toContain('未经判定直通所属任务）\n补充：也修一下测试');
      expect(env.payload!.meta).toMatchObject({ inboundRequestId: 'qqb-m-2', ticketId: a.ticketId });
      // 票：第 2 轮在飞；派活 requestId = 入站键；origin 记续投来源
      const t = ticketOf(a.ticketId!);
      expect(t).toMatchObject({ status: 'working', round: 2, thread: 'pr-42', decision: '修 PR' });
      expect(t.dispatches.map((d) => [d.requestId, d.round, d.delivery])).toEqual([[a.requestId, 1, 'queue'], ['qqb-m-2', 2, 'queue']]);
      expect(t.origin).toEqual(['qqb-m-1', 'qqb-m-2']);
      // 配对：入站键即派活条目（唯一一张——无第二张「来源条目」）
      expect(h.svc.pairingOf('qqb-m-2')).toMatchObject({ status: 'pending', conversationId: a.conversationId, ticketId: a.ticketId, thread: 'pr-42' });
      expect(h.svc.pairings().filter((r) => r.conversationId === a.conversationId)).toHaveLength(2); // 首派 + 直通
      // 不进合并缓冲（无判定投递）——盘上缓冲里没有本条（窗口 0 的判定投递不回收缓冲，故只查本条）
      const buffered = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'inbound-buffer.json'), 'utf8')) as Array<{ requestId: string }>;
      expect(buffered.some((x) => x.requestId === 'qqb-m-2')).toBe(false);
      // worker 收束：帧绑定入站键、终稿回发用户（off 直发）、票面 done
      runStarted(h, a.conversationId, 'run-2', { inboundRequestId: 'qqb-m-2', ticketId: a.ticketId });
      expect(h.svc.pairingOf('qqb-m-2')?.runId).toBe('run-2');
      runSettled(h, a.conversationId, 'run-2', 'completed', '测试也修好了');
      await sleep(40);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '测试也修好了', msgRef: 'm-2' }]);
      expect(ticketOf(a.ticketId!).status).toBe('done');
      expect(h.svc.pairingOf('qqb-m-2')?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('目标会话有活跃 run → steer 注入（并入主 pending，补充材料语义）；主收束随主结算；主收束后新事件走 queue', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      runStarted(h, a.conversationId, 'run-1', { inboundRequestId: a.requestId, ticketId: a.ticketId });
      const before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充：注意边界', thread: 'pr-42' }));
      await sleep(60);
      const env = envelopeAt(h, before);
      expect(env.delivery).toBe('steer');
      expect(h.svc.pairingOf('qqb-m-2')).toMatchObject({ status: 'pending', mergedInto: a.requestId });
      expect(ticketOf(a.ticketId!).dispatches.map((d) => [d.requestId, d.round, d.delivery])).toEqual([[a.requestId, 1, 'queue'], ['qqb-m-2', 1, 'steer']]); // 有在飞 → 同轮扇出
      runSettled(h, a.conversationId, 'run-1', 'completed', '改好了');
      await sleep(40);
      expect(ticketOf(a.ticketId!).dispatches.find((d) => d.requestId === 'qqb-m-2')).toMatchObject({ outcome: 'ok', finish: 'completed' }); // 随主
      expect(ticketOf(a.ticketId!).status).toBe('done');
      h.adapter.sent.length = 0;
      const before2 = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-3', text: '再来一点', thread: 'pr-42' }));
      await sleep(60);
      expect(envelopeAt(h, before2).delivery).toBe('queue'); // 无活跃 → 排队开新轮
      expect(ticketOf(a.ticketId!).round).toBe(2);
    } finally { await h.dispose(); }
  });

  it('回落判定：无归属票 / 所属票已撤回 / 只有 observed 票（bot 登记，无会话）→ 照常起判定 run，不投派活信封', async () => {
    const h = await boot();
    try {
      // 无归属
      let before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-9', text: '新话题', thread: 'pr-nope' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).to).toBe('admin');
      expect(h.svc.pairingOf('qqb-m-9')?.conversationId).toBe(h.svc.status()[0].receptionConversationId);
      // observed 票（bot 带）不算归属
      before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'b-1', text: 'CI 开始', author: 'bot', thread: 'ci-7' }));
      h.adapter.onMessage!(MSG({ msgId: 'm-8', text: '人来说话', thread: 'ci-7' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).to).toBe('admin');
      expect(ticketOf((await list(h, { thread: 'ci-7' })).tickets![0].ticketId).status).toBe('observed');
      // 所属票已撤回 → 不续投（register 拒），回落判定
      const { a } = await seedThreadTicket(h);
      await act(h, { action: 'stop', ticketId: a.ticketId });
      before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '撤回后再来', thread: 'pr-42' }));
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).to).toBe('admin');
      expect(ticketOf(a.ticketId!).dispatches).toHaveLength(1);
      expect(h.svc.pairingOf('qqb-m-2')?.conversationId).toBe(h.svc.status()[0].receptionConversationId);
    } finally { await h.dispose(); }
  });

  it('幂等：同 msgId 重投不重复续投（入站键已是配对主键）', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      const before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充', thread: 'pr-42' }));
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充', thread: 'pr-42' }));
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(ticketOf(a.ticketId!).dispatches).toHaveLength(2);
    } finally { await h.dispose(); }
  });

  it('直通不是后门：目标不在白名单（热更配置后）→ 三闸拒、照常判定', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      h.setInbound({ route: { allowedTargets: ['admin'], templates: {} } });
      const before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充', thread: 'pr-42' }));
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).to).toBe('admin');
      expect(ticketOf(a.ticketId!).dispatches).toHaveLength(1);
      expect(h.svc.pairingOf('qqb-m-2')?.conversationId).not.toBe(a.conversationId);
    } finally { await h.dispose(); }
  });

  it('投递失败：配对条目取消（不留到超时误报）、派活 failed、直接告知用户，不回落判定', async () => {
    const h = await boot();
    try {
      const { a } = await seedThreadTicket(h);
      h.po.failWith = '邮局炸了';
      const before = h.po.dispatched.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '补充', thread: 'pr-42' }));
      await sleep(60);
      expect(h.po.dispatched).toHaveLength(before);
      expect(h.svc.pairingOf('qqb-m-2')?.status).toBe('cancelled');
      expect(ticketOf(a.ticketId!).dispatches.find((d) => d.requestId === 'qqb-m-2')).toMatchObject({ outcome: 'failed', reason: '投递失败' });
      expect(h.adapter.sent.some((s) => s.text.includes('没能续投到所属任务'))).toBe(true);
    } finally { await h.dispose(); }
  });
});

// ---------------- B4（cr-1603）：看护——循环 / 预算走帧面，停滞走定时扫（对账补结之后才判） ----------------

/** tool/result 帧（宿主观察面；载荷 = step/tool-call-result 行投影：conversationId / run / name / arguments / result） */
function toolResult(h: Harness, conversationId: string, run: string, result: Record<string, unknown>, extra: Record<string, unknown> = {}): void {
  h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'tool/result', data: { args: [{ conversationId, run, toolCallId: 'tc', result, ...extra }] } } });
}

/** 壳状态镜像桩（cr-1613 看护相位扫）：worker 壳一个会话桶（queue / pending 缺省为空） */
const mirrorOf = (conversationId: string, bucket: Partial<Omit<CustodyBucket, 'conversationId'>> = {}): Harness['mirror']['snapshot'] =>
  new Map([['worker', { conversations: [{ conversationId, queue: [], pending: [], ...bucket }] }]]);

/** 在飞派活播种：入站 → 判定 run 收束（来源条目终态——升级信的回程锚）→ dispatchNew → run-started 绑 run-1 */
async function seedInFlight(h: Harness, opts: { bind?: boolean } = {}): Promise<{ a: DispatchOut; inId: string }> {
  const inId = await inbound(h);
  const recep = String(h.svc.status()[0].receptionConversationId);
  runStarted(h, recep, 'jr-1', { inboundRequestId: inId });
  runSettled(h, recep, 'jr-1', 'completed', '已交给 worker 处理');
  await sleep(30);
  const a = (await h.svc.dispatchNew({ inboundRequestId: inId, targetAgent: 'worker', text: '改代码', summary: '修 bug' })).result as DispatchOut;
  if (opts.bind !== false) runStarted(h, a.conversationId, 'run-1', { inboundRequestId: a.requestId, ticketId: a.ticketId }); // bind=false：派活已投、run 未起（排队判据）
  h.adapter.sent.length = 0;
  return { a, inId };
}

const custodyLetters = (h: Harness): Envelope[] => h.po.dispatched.filter((x) => typeof x.text === 'string' && x.text.includes('【任务看护】')) as unknown as Envelope[];

describe('任务账 B4：看护（§3.5 / §六 B4）', () => {
  it('循环：同一错误重复 3 次 → nudge 执行会话（steer 事件信）；再 3 次 → escalate 判定会话收【任务看护】信；再 3 次 → 三级只通知（升级信写明未自动撤回，票与 run 不动）；面板手动 stop 仍撤回', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      const fail = (): void => toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'ENOENT: no such file' }, { name: 'read', arguments: '{"file_path":"a.ts"}' });
      fail(); fail();
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before); // 未达阈值
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      fail();
      await sleep(40);
      // 一级 nudge：投执行会话（worker），steer，不带绑定键 / ticketId
      expect(h.po.dispatched).toHaveLength(before + 1);
      const nudge = envelopeAt(h, before);
      expect(nudge).toMatchObject({ to: 'worker', uuid: a.conversationId, delivery: 'steer' });
      expect(nudge.text).toContain('【看护提醒】你正在执行的任务（修 bug）疑似循环：同一错误重复 3 次：ENOENT: no such file');
      expect(nudge.text).toContain('请换一种做法或缩小范围');
      expect(nudge.payload!.meta).toEqual({ custody: 'nudge' });
      expect(ticketOf(a.ticketId!).interventions).toEqual([expect.objectContaining({ level: 'nudge', kind: 'loop', round: 1, detail: '同一错误重复 3 次：ENOENT: no such file' })]);
      // 二级 escalate：判定会话收注意信（回程锚 = 已收束的来源条目）
      fail(); fail(); fail();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 2);
      const letter = envelopeAt(h, before + 1);
      expect(letter.to).toBe('admin');
      expect(letter.uuid).toBe(h.svc.status()[0].receptionConversationId);
      expect(letter.delivery).toBe('queue'); // cr-1946：判据 = 判定 run 真在飞（run-started 帧），非 pending 判定条目在场
      expect(letter.text).toContain('【任务看护】需要你注意：票 ' + a.ticketId + '（修 bug）疑似循环——同一错误重复 3 次：ENOENT: no such file');
      expect(letter.text).toContain('- 派活：' + a.requestId + ' · 会话 ' + a.conversationId + ' · run run-1 · 第 1 轮');
      expect(letter.text).toContain('dispatch_task{continue, delivery:"steer", ticket:' + a.ticketId + '}');
      expect(letter.text).toContain('再介入一次会再次升级（不自动撤回）');
      expect(letter.payload!.meta.inboundRequestId).toBe('qqb-m-1');
      expect(ticketOf(a.ticketId!).interventions.map((i) => i.level)).toEqual(['nudge', 'escalate']);
      // 判定输入任务段标注介入次数
      await inbound(h, 'm-2', '怎么样了');
      expect(envelopeAt(h, h.po.dispatched.length - 1).text).toContain('· 看护已介入 2 次 ·');
      // 三级（cr-1612）：只通知不撤回——判定会话收升级信（写明未自动撤回），票不落 cancelled、run 不中断
      const beforeThird = h.po.dispatched.length;
      fail(); fail(); fail();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(beforeThird + 1);
      const third = envelopeAt(h, beforeThird);
      expect(third.to).toBe('admin');
      expect(third.text).toContain('【任务看护】已连续 3 次介入未改善：票 ' + a.ticketId + '（修 bug）疑似循环——同一错误重复 3 次：ENOENT: no such file');
      expect(third.text).toContain('未自动撤回');
      const t = ticketOf(a.ticketId!);
      expect(t.status).not.toBe('cancelled');
      expect(t.interventions.map((i) => [i.level, i.kind, i.round])).toEqual([['nudge', 'loop', 1], ['escalate', 'loop', 1], ['stop', 'loop', 1]]);
      expect(h.svc.pairingOf(a.requestId)?.status).not.toBe('cancelled');
      expect(h.shell.frames.some((f) => f.frame.ctrl === 'interrupt')).toBe(false);
      // 再命中：仍是升级信（持续升级，不撤回）
      fail(); fail(); fail();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(beforeThird + 2);
      expect(envelopeAt(h, beforeThird + 1).text).toContain('已连续 4 次介入未改善');
      // 撤回权留给人：面板手动 stop → 两账 cancelled + 活壳 interrupt
      h.shell.fn = vi.fn(async (_agentId: string, frame: Record<string, unknown>) =>
        frame.op === 'run-state' ? { runs: [{ conversationId: a.conversationId, runId: 'run-1' }] } : { interrupted: true });
      await act(h, { action: 'stop', ticketId: a.ticketId! });
      expect(ticketOf(a.ticketId!).status).toBe('cancelled');
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('cancelled');
      await waitUntil(() => h.shell.frames.some((f) => f.frame.ctrl === 'interrupt'));
      // 撤回后帧不再介入
      fail(); fail(); fail();
      await sleep(20);
      expect(ticketOf(a.ticketId!).interventions).toHaveLength(4);
    } finally { await h.dispose(); }
  });

  it('循环判据边界：非本账 run 不计数；不同错误文本不合并；错误被成功调用隔开仍计；同一步骤连续同参同果 3 次 = 循环；run 收束释放计数', async () => {
    const h = await boot();
    try {
      for (let i = 0; i < 6; i++) toolResult(h, 'nobody~x', 'run-x', { ok: false, error: 'same' });
      await sleep(20);
      expect((await list(h)).tickets).toEqual([]);
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'A' });
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'B' });
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'C' });
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' });
      toolResult(h, a.conversationId, 'run-1', { ok: true, output: 'x' }, { name: 'read', arguments: '{"f":1}' });
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' });
      toolResult(h, a.conversationId, 'run-1', { ok: true, output: 'y' }, { name: 'read', arguments: '{"f":2}' });
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before);
      toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' }); // 第三次 boom（隔着成功调用）
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).text).toContain('同一错误重复 3 次：boom');
      const same = (): void => toolResult(h, a.conversationId, 'run-1', { ok: true, output: 'z' }, { name: 'grep', arguments: '{"pattern":"x"}' });
      same(); same(); same();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 2);
      expect(envelopeAt(h, before + 1).text).toContain('疑似循环——同一步骤（grep）连续重复 3 次');
      expect(ticketOf(a.ticketId!).interventions.map((i) => [i.level, i.kind])).toEqual([['nudge', 'loop'], ['escalate', 'loop']]);
      // run 收束 → 计数释放、帧不再归属（已非在飞）
      runSettled(h, a.conversationId, 'run-1', 'completed', '完成');
      await sleep(40);
      for (let i = 0; i < 6; i++) toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' });
      await sleep(20);
      expect(ticketOf(a.ticketId!).interventions).toHaveLength(2);
      expect(ticketOf(a.ticketId!).status).toBe('done');
    } finally { await h.dispose(); }
  });

  it('预算（cr-1608）：缺省不限——用量再大也不判越线不介入；显式阈值只登记越线（不投信、不终止）；用量记账照旧', async () => {
    // 缺省（未配置 budgetTokens）→ 0 = 不限：累计用量超旧缺省 200 万也零记录、零信封
    const d = await boot();
    try {
      const { a } = await seedInFlight(d);
      runSettled(d, a.conversationId, 'run-1', 'completed', 'v1', { usage: { prompt: 1, completion: 300_000, promptAccumulated: 2_500_000, steps: 900 } });
      await sleep(40);
      expect(d.svc['tickets']!.ticketUsage(a.ticketId!)).toBe(2_800_000); // 记账照旧
      expect(ticketOf(a.ticketId!).interventions).toEqual([]); // 不限 → 不判越线
      expect(custodyLetters(d)).toEqual([]);
    } finally { await d.dispose(); }
    // 显式阈值：越线只落一条观测记录 + 日志，绝不投判定会话 / 终止 run
    const h = await boot({ custody: { budgetTokens: 1000 } });
    try {
      const { a, inId } = await seedInFlight(h);
      runSettled(h, a.conversationId, 'run-1', 'completed', 'v1', { usage: { prompt: 10, completion: 300, promptAccumulated: 700, steps: 4 } });
      await sleep(40);
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId).usage).toEqual({ promptAccumulated: 700, completion: 300, steps: 4 });
      expect(ticketOf(a.ticketId!).interventions).toEqual([]); // 1000 ≤ 1000 未越线
      // 续投开新轮：再收束 500 → 累计 1500 > 1000 → 只登记
      const b = (await h.svc.dispatchContinue({ inboundRequestId: inId, conversationId: a.conversationId, text: 'v2', delivery: 'queue', ticketId: a.ticketId })).result as DispatchOut;
      runStarted(h, a.conversationId, 'run-2', { inboundRequestId: b.requestId, ticketId: a.ticketId });
      runSettled(h, a.conversationId, 'run-2', 'completed', 'v2', { usage: { prompt: 1, completion: 200, promptAccumulated: 300, totalAccumulated: 500, steps: 2 } });
      await sleep(40);
      expect(custodyLetters(h)).toEqual([]); // 关键：越线不再投判定会话（不 steer）
      expect(ticketOf(a.ticketId!).status).not.toBe('cancelled'); // 不终止 run / 不 cancel（本票可正常收束为 done）
      expect(ticketOf(a.ticketId!).interventions).toEqual([
        expect.objectContaining({ level: 'escalate', kind: 'budget', round: 2, detail: '累计用量 1500 tokens 超阈值 1000（跨轮累计，仅观测）' }),
      ]);
      // 第 3 轮扇出两条：d 帧结算（越线 → 本轮第一条观测记录）；c 的帧丢了、账本有 run-end usage → 对账补结算计用量，同轮不重复记录
      const c = (await h.svc.dispatchContinue({ inboundRequestId: inId, conversationId: a.conversationId, text: 'v3', delivery: 'queue', ticketId: a.ticketId })).result as DispatchOut;
      const dd = (await h.svc.dispatchContinue({ inboundRequestId: inId, conversationId: a.conversationId, text: 'v4', delivery: 'queue', ticketId: a.ticketId })).result as DispatchOut;
      runStarted(h, a.conversationId, 'run-3', { inboundRequestId: c.requestId, ticketId: a.ticketId });
      runStarted(h, a.conversationId, 'run-4', { inboundRequestId: dd.requestId, ticketId: a.ticketId });
      writeLedger(a.conversationId, settledSlice('run-3', 'completed', 'v3', { usage: { prompt: 1, completion: 100, promptAccumulated: 400, steps: 3 } }));
      expect(h.svc['tickets']!.ticketUsage(a.ticketId!)).toBe(1500); // run-3 帧未到，不计其账本 usage
      runSettled(h, a.conversationId, 'run-4', 'completed', 'v4', { usage: { prompt: 1, completion: 100, promptAccumulated: 500, steps: 2 } });
      await sleep(40);
      expect(h.svc['tickets']!.ticketUsage(a.ticketId!)).toBe(2100);
      h.svc['sweepExpired'](); // run-3 的收束帧丢了 → 对账补结（cr-1622）
      await sleep(40);
      expect(h.svc.pairingOf(c.requestId)?.status).toBe('sent'); // 连回程一起办（off 档直发）
      await sleep(40);
      expect(h.svc['tickets']!.ticketUsage(a.ticketId!)).toBe(2600);
      expect(custodyLetters(h)).toEqual([]); // 全程零看护信
      expect(ticketOf(a.ticketId!).interventions.map((i) => [i.kind, i.round])).toEqual([['budget', 2], ['budget', 3]]);
    } finally { await h.dispose(); }
  });

  it('相位扫·丢帧先补结（cr-1622）：镜像报 thinking 超时但账本已有收束切片 → 对账补结（含 usage）连回程一起办，零看护介入、零看护信、不误 cancel', async () => {
    const h = await boot({ custody: { thinkingMs: 1 } });
    try {
      const { a } = await seedInFlight(h);
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', 'x', { usage: { prompt: 1, completion: 50, promptAccumulated: 100, steps: 2 } }));
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'thinking', since: Date.now() - 5_000 } });
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(20);
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'ok', finish: 'completed', usage: { promptAccumulated: 100, completion: 50, steps: 2 } });
      expect(ticketOf(a.ticketId!)).toMatchObject({ status: 'done', interventions: [] });
      expect(h.svc.pairingOf(a.requestId)).toMatchObject({ status: 'sent' }); // 回程照办（off 档直发）——不再等配对超时
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: 'x', msgRef: 'm-1' }]);
      expect(h.po.dispatched).toHaveLength(before);
      expect(h.shell.frames).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('相位扫·按相位判（cr-1613）：acting 再久不判、无相位不判、等人不判；thinking 超时 → nudge → 冷却内不连跳 → escalate → 三级只通知不撤回', async () => {
    // cr-1766：thinkingMs 同时是「介入冷却」时长（sweepPhases：距上次介入不足阈值不再介入）——
    // 取 200 让冷却远宽于 sleep 对齐误差；nudge 触发靠 since 预设 600s 前不受阈值大小影响。
    // 此前 50ms 时「冷却内再扫」与 nudge 相距 30+20=50 恰撞边界，全量并发下必偶发误 escalate。
    const h = await boot({ custody: { thinkingMs: 200, queuedMs: 50 } });
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      // acting：工具执行 30 分钟无账本写入——时长无关（只看循环内容），零介入
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'acting', since: Date.now() - 30 * 60_000 } });
      h.svc['sweepExpired']();
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      // 无相位（首 step 前窗口 / 老壳回填）= 未知 → 不判
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1' } });
      h.svc['sweepExpired']();
      await sleep(20);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      // 等人：会话有未答复提问 → 不判停滞（等人是一等事实）
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'thinking', since: Date.now() - 600_000 }, pending: [{ id: 'ask-1', kind: 'ask', since: 1 }] });
      h.svc['sweepExpired']();
      await sleep(20);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      // thinking 超阈值 → 先对账（账本无 run-end 行 → 仍在飞）→ nudge 执行会话
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'thinking', since: Date.now() - 600_000 } });
      h.svc['sweepExpired']();
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before)).toMatchObject({ to: 'worker', delivery: 'steer' });
      expect(envelopeAt(h, before).text).toContain('疑似停滞：模型调用 ');
      expect(envelopeAt(h, before).text).toContain('未返回');
      expect(envelopeAt(h, before).text).toContain('若在等待外部结果');
      expect(ticketOf(a.ticketId!).interventions).toEqual([expect.objectContaining({ level: 'nudge', kind: 'stall', round: 1 })]);
      // 冷却内再扫：不连跳（距 nudge 约 50ms < 200 冷却）
      h.svc['sweepExpired']();
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before + 1);
      // 冷却过后再扫 → escalate（判定会话）
      await sleep(200);
      h.svc['sweepExpired']();
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(before + 2);
      expect(envelopeAt(h, before + 1).text).toContain('疑似停滞——模型调用 ');
      // 再冷却过后 → 三级（cr-1612）：只通知不撤回
      await sleep(230);
      h.svc['sweepExpired']();
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(before + 3);
      expect(envelopeAt(h, before + 2).text).toContain('已连续 3 次介入未改善');
      expect(envelopeAt(h, before + 2).text).toContain('未自动撤回');
      expect(ticketOf(a.ticketId!).status).not.toBe('cancelled');
      expect(ticketOf(a.ticketId!).interventions.map((i) => [i.level, i.kind])).toEqual([['nudge', 'stall'], ['escalate', 'stall'], ['stop', 'stall']]);
      expect(h.shell.frames.some((f) => f.frame.ctrl === 'interrupt')).toBe(false);
      expect(h.adapter.sent).toEqual([]); // 全程只发机制信（nudge / 升级信），用户侧零出向
    } finally { await h.dispose(); }
  });

  it('相位扫·无镜像不判（cr-1613）：编排面缺席 / 本拍无数据 / 镜像无该壳 = 未知——宁漏不误', async () => {
    const h = await boot({ custody: { thinkingMs: 1 } });
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      h.svc['sweepExpired'](); // 镜像端口返回 null
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before);
      h.mirror.snapshot = new Map(); // 镜像在场但无该壳（探测失败 / 壳不在）
      h.svc['sweepExpired']();
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
    } finally { await h.dispose(); }
  });

  it('相位扫·排队超时（cr-1613）：派活已投 run 未起、会话桶有排队 → 直升判定会话（nudge 位越级）；无桶内排队不判', async () => {
    const h = await boot({ custody: { queuedMs: 50 } });
    try {
      const { a } = await seedInFlight(h, { bind: false });
      const before = h.po.dispatched.length;
      // 会话桶无排队（尚未入壳队列）→ 无从计时，不判
      h.mirror.snapshot = mirrorOf(a.conversationId);
      h.svc['sweepExpired']();
      await sleep(20);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      // 排队超阈值 → 升级判定会话（nudge 对排队中的派活无目标，不投执行会话）
      h.mirror.snapshot = mirrorOf(a.conversationId, { queue: [{ enqueuedAt: Date.now() - 20 * 60_000 }] });
      h.svc['sweepExpired']();
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const letter = envelopeAt(h, before);
      expect(letter.to).toBe('admin');
      expect(letter.text).toContain('疑似停滞——排队 ');
      expect(letter.text).toContain('未起 run');
      expect(ticketOf(a.ticketId!).interventions).toEqual([expect.objectContaining({ level: 'escalate', kind: 'stall', round: 1 })]);
      expect(h.adapter.sent).toEqual([]);
    } finally { await h.dispose(); }
  });

  it('相位扫·壳报 run 不在飞而账面未收束（cr-1613）：连续两拍才成立（镜像滞后一拍，宁漏不误）——账本有收束切片的已由对账补结（不介入），无的才介入', async () => {
    // 分支一：首拍只记首见；账本随后落了 run-end 行（丢帧）→ 第二拍先补结局，不介入
    const h = await boot({ custody: { thinkingMs: 1 } });
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      h.mirror.snapshot = new Map([['worker', { conversations: [] }]]); // 该壳已无此会话的在途 run
      h.svc['sweepExpired']();
      await sleep(30);
      expect(h.po.dispatched).toHaveLength(before); // 首拍不介入（刚起跑的 run 可能尚未入镜像）
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      writeLedger(a.conversationId, settledSlice('run-1', 'completed'));
      h.svc['sweepExpired']();
      await sleep(30);
      expect(ticketOf(a.ticketId!).status).toBe('done');
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('sent'); // 连回程一起办
      expect(h.po.dispatched).toHaveLength(before);
    } finally { await h.dispose(); }
    // 分支二：无 run-end 行（中断丢失）→ 第二拍介入
    const h2 = await boot({ custody: { thinkingMs: 1 } });
    try {
      const { a } = await seedInFlight(h2);
      const before2 = h2.po.dispatched.length;
      h2.mirror.snapshot = new Map([['worker', { conversations: [] }]]);
      h2.svc['sweepExpired']();
      h2.svc['sweepExpired']();
      await sleep(30);
      expect(h2.po.dispatched).toHaveLength(before2 + 1);
      expect(envelopeAt(h2, before2).text).toContain('run run-1 已不在飞但账面未收束');
      expect(ticketOf(a.ticketId!).interventions).toEqual([expect.objectContaining({ level: 'nudge', kind: 'stall' })]);
    } finally { await h2.dispose(); }
  });

  it('开关：custody.enabled=false → 帧不计数、相位不扫、预算不对账（用量照落账面——账面事实与看护开关无关）', async () => {
    const h = await boot({ custody: { enabled: false, thinkingMs: 1, budgetTokens: 1 } });
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      for (let i = 0; i < 9; i++) toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' });
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'thinking', since: Date.now() - 5_000 } });
      h.svc['sweepExpired']();
      runSettled(h, a.conversationId, 'run-1', 'completed', 'v1', { usage: { prompt: 1, completion: 50, promptAccumulated: 50, steps: 1 } });
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before);
      expect(ticketOf(a.ticketId!).interventions).toEqual([]);
      expect(ticketOf(a.ticketId!).dispatches[0].usage).toEqual({ promptAccumulated: 50, completion: 50, steps: 1 });
      expect(ticketOf(a.ticketId!).status).toBe('done');
    } finally { await h.dispose(); }
  });

  it('单检测关闭：loopRepeats=0 只关循环（相位照扫）；配置归一（非法回缺省、0 = 关、未配置 = 全缺省、旧键 stallMs 不再识别）', async () => {
    expect(normalizeCustody(undefined)).toEqual(DEFAULT_CUSTODY);
    expect(normalizeCustody({ loopRepeats: -3, budgetTokens: 'x', thinkingMs: 1200.7, queuedMs: -1, enabled: 'no' })).toEqual({ enabled: true, loopRepeats: 0, budgetTokens: 0, thinkingMs: 1200, queuedMs: 0 });
    expect(normalizeCustody({ stallMs: 5 })).toEqual(DEFAULT_CUSTODY); // 账本写入时长判据退役（cr-1613）
    const cfg = parseInboundConfig({ reception: RECEPTION, channels: [{ ...CHANNEL, id: 'qq', custody: { budgetTokens: 0 } }] }).channels[0];
    expect(cfg.custody).toEqual({ enabled: true, loopRepeats: 3, budgetTokens: 0, thinkingMs: 600_000, queuedMs: 600_000 });
    expect(parseInboundConfig({ reception: RECEPTION, channels: [{ ...CHANNEL, id: 'qq' }] }).channels[0].custody).toBeUndefined();
    const h = await boot({ custody: { loopRepeats: 0, thinkingMs: 1 } });
    try {
      const { a } = await seedInFlight(h);
      const before = h.po.dispatched.length;
      for (let i = 0; i < 9; i++) toolResult(h, a.conversationId, 'run-1', { ok: false, error: 'boom' });
      await sleep(20);
      expect(h.po.dispatched).toHaveLength(before); // 循环关
      h.mirror.snapshot = mirrorOf(a.conversationId, { run: { runId: 'run-1', phase: 'thinking', since: Date.now() - 5_000 } });
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1); // 相位照扫 → nudge
      expect(ticketOf(a.ticketId!).interventions[0]).toMatchObject({ level: 'nudge', kind: 'stall' });
    } finally { await h.dispose(); }
  });
});

// ---------------- 配对表对账补结（cr-1622）：帧是通知不是账本——收束帧丢失的条目按账本收束切片重放 ----------------

describe('配对表对账补结（cr-1622）', () => {
  it('已绑 run 只丢收束帧（off 档）：按账本切片重放——配对条目 sent、终稿回发用户、票 done（含 usage）；不等配对超时', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('pending');
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '周报好了', { usage: { prompt: 1, completion: 10, promptAccumulated: 100, steps: 2 } }));
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(a.requestId)).toMatchObject({ status: 'sent', text: '周报好了' });
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '周报好了', msgRef: 'm-1' }]);
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'ok', finish: 'completed', usage: { promptAccumulated: 100, completion: 10, steps: 2 } });
      expect(ticketOf(a.ticketId!).status).toBe('done');
      expect(h.po.dispatched).toHaveLength(before); // off 档：零信封
    } finally { await h.dispose(); }
  });

  it('always 档：对账补结走结束通知——判定会话收【结束通知】带任务账行（一次收束恒一封）+ 投递态（cr-1944：切片带 submission / deliverable，已提交不被补结成「未调 submit」），条目 settled + 通知在飞锚', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      const { a } = await seedInFlight(h);
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '结果', {
        deliverable: { kind: 'result', via: 'submit' }, submission: { result: '结果', status: 'completed', via: 'submit' },
      }));
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.po.dispatched).toHaveLength(before + 1);
      const notice = envelopeAt(h, before);
      expect(notice.text).toContain('【结束通知】');
      expect(notice.text).toContain('任务账：票 ' + a.ticketId + ' · 本派活 ok → 票面 done（第 1 轮）');
      expect(notice.text).toContain('（已显式提交）');
      expect(notice.text).not.toContain('未调 submit');
      expect(notice.payload?.meta?.inboundRequestId).toBe(a.requestId);
      expect(h.svc.pairingOf(a.requestId)).toMatchObject({ status: 'settled', notifiedAt: expect.any(Number) });
      expect(h.adapter.sent).toHaveLength(0); // 通知在飞，等判定者 send_reply
    } finally { await h.dispose(); }
  });

  it('对账补结的投递态（cr-1944）：切片有契约无提交 → 「未调 submit」保留；切片无契约 → 不标注（与实时帧同判）', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      const { a } = await seedInFlight(h);
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '草稿', { deliverable: { kind: 'result', via: 'submit' } }));
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(40);
      expect(envelopeAt(h, before).text).toContain('未调 submit');
    } finally { await h.dispose(); }
    const h2 = await boot({ digestMode: 'always' });
    try {
      // 无契约切片（续投到非 worker 会话的存量）→ 不标注，与实时帧同判
      const { a: b } = await seedInFlight(h2);
      writeLedger(b.conversationId, settledSlice('run-1', 'completed', '普通终稿')); // seedInFlight 绑的是 run-1
      const before = h2.po.dispatched.length;
      h2.svc['sweepExpired']();
      await sleep(40);
      const plain = envelopeAt(h2, before).text;
      expect(plain).toContain('【结束通知】');
      expect(plain).not.toContain('未调 submit');
      expect(plain).not.toContain('已显式提交');
    } finally { await h2.dispose(); }
  });

  it('迟到帧幂等：补结后同 run 的收束帧才到——查不到在飞条目，零重复出向、零重复通知；下一拍不重放', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      const dispatched = h.po.dispatched.length;
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '周报好了'));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.adapter.sent).toHaveLength(1);
      runSettled(h, a.conversationId, 'run-1', 'completed', '周报好了'); // 帧迟到
      h.svc['sweepExpired'](); // 下一拍：条目已终态，不重放
      await sleep(40);
      expect(h.adapter.sent).toHaveLength(1);
      expect(h.po.dispatched).toHaveLength(dispatched);
    } finally { await h.dispose(); }
  });

  it('未绑 run 的派活（run-started / 收束两帧都丢）：按 run-end 行的驱动信封 id 结构命中——补绑、两账结算、回发；信封 id 不符的不动', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h, { bind: false });
      const envId = h.svc.pairingOf(a.requestId)!.dispatchEnvelopeId!;
      expect(h.svc.pairingOf(a.requestId)?.runId).toBeUndefined();
      writeLedger(a.conversationId, settledSlice('run-' + envId, 'veto', 'x', { envelopeId: 'inbound-other' }));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('pending'); // 信封 id 不符：不绑不动
      writeLedger(a.conversationId, settledSlice('run-' + envId, 'veto', '拦截说明', { envelopeId: envId }));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(a.requestId)).toMatchObject({ status: 'sent', runId: 'run-' + envId });
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'failed', finish: 'veto', runId: 'run-' + envId });
      expect(ticketOf(a.ticketId!).status).toBe('recoverable');
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '拦截说明', msgRef: 'm-1' }]); // 拦截说明照发用户
    } finally { await h.dispose(); }
  });

  it('无在飞配对条目的任务账派活（条目已超时）：补结局 + 投【任务收束】信——结果此前没人办过', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      // 账停用期间的形态：条目按超龄 expired、票面没跟着结算（夹具直接落 expired——PairingTable 的时钟注入不到行）
      Object.assign(h.svc['table']['records'].get(a.requestId)!, { status: 'expired', expiredAt: Date.now() });
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '结果'));
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(40);
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'ok', finish: 'completed' });
      expect(ticketOf(a.ticketId!).status).toBe('done');
      expect(h.po.dispatched).toHaveLength(before + 1);
      expect(envelopeAt(h, before).text).toContain('【任务收束】你分派的派活已收束，但配对表无在飞条目（经任务账路由）：票 ' + a.ticketId);
      expect(envelopeAt(h, before).payload?.meta?.inboundRequestId).toBe(a.requestId);
      expect(h.adapter.sent).toHaveLength(0); // 配对表无在飞条目：不直发
    } finally { await h.dispose(); }
  });

  it('无在飞配对条目的任务账派活（条目 settled / sent）：回程已由帧路径办过（账停用期间收束）——只静默结算票面，不重复投信', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      h.svc['table'].settleRun({ conversationId: a.conversationId, runId: 'run-1', text: '结果' });
      h.svc['table'].markSent(a.requestId);
      writeLedger(a.conversationId, settledSlice('run-1', 'completed', '结果'));
      const before = h.po.dispatched.length;
      h.svc['sweepExpired']();
      await sleep(40);
      expect(ticketOf(a.ticketId!)).toMatchObject({ status: 'done' }); // 票面不再卡 working / 不可续投
      expect(h.po.dispatched).toHaveLength(before);
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('不猜：账本无收束行 / 词外 / completed 无终稿行（压缩收束、读尾截断）→ 条目不动、仍走超时', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      writeLedger(a.conversationId, [
            { type: 'compaction', run: 'cmp', timestamp: 1 }, { type: 'run-end', run: 'cmp', finish: 'completed', timestamp: 2 }, // 不是本条目的 run
            { type: 'message', role: 'agent', run: 'run-1', content: 'x', timestamp: 3 }, { type: 'run-end', run: 'run-1', finish: 'weird', timestamp: 4 }, // 词外
      ]);
      h.svc['sweepExpired']();
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('pending');
      writeLedger(a.conversationId, [{ type: 'run-end', run: 'run-1', finish: 'completed', timestamp: 1 }]); // 无终稿行
      h.svc['sweepExpired']();
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('pending');
      expect(ticketOf(a.ticketId!).status).toBe('working');
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('对账不受任务账开关影响：账停用时判定 run（无票）的收束帧丢失照补——判定终稿回发用户', async () => {
    const h = await boot({ ticketLedger: { enabled: false } });
    try {
      const inId = await inbound(h);
      const conv = h.svc.pairingOf(inId)!.conversationId;
      runStarted(h, conv, 'rt-1', { inboundRequestId: inId });
      writeLedger(conv, settledSlice('rt-1', 'completed', '这是回复'));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(inId)?.status).toBe('sent');
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
    } finally { await h.dispose(); }
  });

  it('异常收束无正文：对账补结照发可读失败文案（cr-1422 口径），不静默标记 sent', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      writeLedger(a.conversationId, settledSlice('run-1', 'error', ''));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(a.requestId)?.status).toBe('sent');
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '处理这条消息时出错了。可以重发一次；若反复出现，请换一种说法或拆分需求。', msgRef: 'm-1' }]);
      expect(dispatchOf(ticketOf(a.ticketId!), a.requestId)).toMatchObject({ outcome: 'failed', finish: 'error' });
    } finally { await h.dispose(); }
  });

  it('判定 run 起跑 / 收束两帧都丢（cr-1623）：判定信封 id 落条目——对账按信封 id 结构命中，判定直答回发用户；不等判定超时告知', async () => {
    const h = await boot();
    try {
      const inId = await inbound(h, 'm-1', '今天天气怎么样');
      const conv = h.svc.pairingOf(inId)!.conversationId;
      const env = h.po.dispatched[0] as { requestId: string; uuid: string };
      expect(h.svc.pairingOf(inId)?.dispatchEnvelopeId).toBe(env.requestId); // 判定信封 id 已落条目
      expect(env.uuid).toBe(conv);
      expect(h.svc.pairingOf(inId)?.runId).toBeUndefined(); // 两帧都丢：条目未绑 run
      writeLedger(conv, settledSlice('jr-lost', 'completed', '今天晴，25°C', { envelopeId: env.requestId }));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.svc.pairingOf(inId)).toMatchObject({ status: 'sent', runId: 'jr-lost' });
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '今天晴，25°C', msgRef: 'm-1' }]);
    } finally { await h.dispose(); }
  });

  it('合并批两帧都丢（cr-1623）：一批 N 条落同一个判定信封 id——对账一次补绑整批并收口（归宿与帧路径逐字一致：主条目 sent、其余 settled、终稿只回发一次）', async () => {
    const h = await boot({ mergeWindowMs: 40 });
    try {
      const first = await inbound(h, 'm-1', '帮我查一下天气');
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '顺便看看新闻' }));
      await sleep(200); // 等合并窗口过、批次投出
      const second = h.svc.pairingOf('qqb-m-2')!;
      const judge = h.po.dispatched.filter((x) => (x as { uuid?: string }).uuid === second.conversationId);
      expect(judge).toHaveLength(1); // 一个信封驱动一批
      const env = judge[0] as { requestId: string };
      expect(h.svc.pairingOf(first)?.dispatchEnvelopeId).toBe(env.requestId);
      expect(second.dispatchEnvelopeId).toBe(env.requestId);
      writeLedger(second.conversationId, settledSlice('jr-batch', 'completed', '晴；头条是…', { envelopeId: env.requestId }));
      const before = h.adapter.sent.length;
      h.svc['sweepExpired']();
      await sleep(40);
      // 批次收口是既有语义（cr-1455：settleRun 批次收口只标 settled、不各自发送——N 条消息一个答复，
      // 不发 N 遍；非主条目留在 settled 等通知链路兜底）。对账重放与帧路径同形，此处断言的就是它
      expect(h.svc.pairingOf(first)).toMatchObject({ status: 'sent', runId: 'jr-batch' });
      expect(h.svc.pairingOf('qqb-m-2')).toMatchObject({ status: 'settled', runId: 'jr-batch' });
      expect(h.adapter.sent).toHaveLength(before + 1); // 同一终稿：只回发一次
      expect(h.adapter.sent.at(-1)?.text).toBe('晴；头条是…');
    } finally { await h.dispose(); }
  });

  it('通知 / 重试 run 的收束帧丢失不误补（cr-1623）：它们带的 inboundRequestId 指向终态条目——对账只认在飞条目，零重复出向', async () => {
    const h = await boot();
    try {
      const { a } = await seedInFlight(h);
      runSettled(h, a.conversationId, 'run-1', 'completed', '结果'); // 派活收束（off 档直发）
      await sleep(40);
      expect(h.adapter.sent).toHaveLength(1);
      // 判定者事后对同一来源发 send_reply（run 由通知 / 重试类信封驱动，帧丢失）——账本有收束切片
      const origin = h.svc.pairingOf('qqb-m-1')!;
      writeLedger(origin.conversationId, settledSlice('jr-reply', 'completed', '补充说明', { envelopeId: 'inbound-digest-xyz' }));
      h.svc['sweepExpired']();
      await sleep(40);
      expect(h.adapter.sent).toHaveLength(1); // 来源条目已 sent：不重放
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
    } finally { await h.dispose(); }
  });
});

// cr-1767：两账落盘写面撞 Windows 瞬时占用（rename EACCES/EBUSY/EPERM——杀毒 / 索引器短暂锁目标
// 文件，并发 / 高负载下偶发；本机实测 EPERM）→ 有界退避重试；耗尽 / 非瞬时错 → 告警、内存态照走（P8）。
// node:fs 命名空间是 ESM 非 configurable（vi.spyOn 不可用）——直接赋值替换 renameSync，afterEach 还原。
describe('落盘写面：Windows 瞬时占用有界重试（cr-1767）', () => {
  const realRename = fs.renameSync;
  const PAIRINGS_FILE = path.join(ROOT, 'meta', 'inbound-pairings.json');
  interface RenameLock { remaining: number; calls: number }
  const locks = new Map<string, { lock: RenameLock; code: string }>();
  /** 让指定盘面（文件名后缀）的 rename 撞瞬时占用码 remaining 次（缺省持续占用）；其余文件照常真 rename（用例 finally restoreAllMocks 还原） */
  function lockRename(fileSuffix: string, remaining = Number.POSITIVE_INFINITY, code = 'EBUSY'): RenameLock {
    const lock = { remaining, calls: 0 };
    locks.set(fileSuffix, { lock, code });
    if (locks.size === 1) {
      vi.spyOn(fs, 'renameSync').mockImplementation(((src: fs.PathLike, dst: fs.PathLike) => {
        const hit = [...locks.entries()].find(([suffix]) => String(dst).endsWith(suffix))?.[1];
        if (hit === undefined) return realRename(src, dst);
        hit.lock.calls += 1;
        if (hit.lock.remaining > 0) {
          hit.lock.remaining -= 1;
          throw Object.assign(new Error(hit.code + ': operation not permitted, rename'), { code: hit.code, syscall: 'rename' });
        }
        return realRename(src, dst);
      }) as typeof fs.renameSync);
    }
    return lock;
  }
  afterEach(() => { locks.clear(); });


  it('rename 撞瞬时占用码（EPERM / EBUSY）→ 退避重试后成功：两账盘面追平内存、零告警', async () => {
    seedFile(() => {}, 'conv-w');
    const errors: string[] = [];
    const h = await boot({}, (ctx) => { vi.spyOn(ctx.logger, 'error').mockImplementation((m: string) => { errors.push(m); }); });
    try {
      const tk = lockRename('inbound-tickets.json', 3, 'EPERM');
      const pair = lockRename('inbound-pairings.json', 2, 'EBUSY');
      h.svc['table'].register({ requestId: 'qd-1', source: { channel: 'qq', openid: 'u1', msgRef: 'm-9' }, conversationId: 'conv-w', timeoutMs: 600_000 });
      runStarted(h, 'conv-w', 'r1', { inboundRequestId: 'qd-1', ticketId: 'tk-1' }); // 任务账绑定 + 配对绑定各落盘一次
      expect(tk.calls).toBe(4); // 撞 3 次 + 第 4 次成功
      expect(pair.calls).toBe(3); // 撞 2 次 + 第 3 次成功
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1').runId).toBe('r1');
      // cr-1796 起落盘形态为 { records, seqs }（fromJSON 兼容读旧数组）
      const pairDisk = JSON.parse(fs.readFileSync(PAIRINGS_FILE, 'utf8')) as { records: Array<{ requestId: string; runId?: string }> };
      expect(pairDisk.records.find((r) => r.requestId === 'qd-1')?.runId).toBe('r1');
      expect(errors).toEqual([]);
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });

  it('持续占用 → 重试耗尽：error 告警一次、内存态照走（P8）、盘面停上一拍、tmp 无残留；占用解除后下次写入补齐', async () => {
    seedFile();
    const errors: string[] = [];
    const h = await boot({}, (ctx) => { vi.spyOn(ctx.logger, 'error').mockImplementation((m: string) => { errors.push(m); }); });
    try {
      const tk = lockRename('inbound-tickets.json');
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1', inboundRequestId: 'qd-1' });
      expect(tk.calls).toBe(11); // 首次 + 10 次重试
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('任务账落盘失败');
      expect(errors[0]).toContain('EBUSY');
      expect(h.svc['tickets']!.toJSON()[0]!.dispatches[0]!.runId).toBe('r1'); // 内存态照走
      expect(dispatchOf(rawTickets()[0]!, 'qd-1').runId).toBeUndefined(); // 盘面停上一拍
      expect(fs.readdirSync(path.dirname(TICKETS_FILE)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
      tk.remaining = 0; // 占用解除
      runSettled(h, 'conv-a', 'r1', 'completed', '结果');
      expect(dispatchOf(ticketOf('tk-1'), 'qd-1')).toMatchObject({ runId: 'r1', outcome: 'ok' }); // 下次写入补齐
      expect(errors).toHaveLength(1);
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });

  it('非瞬时错（EIO）不重试：首次即 error 告警', async () => {
    seedFile();
    const errors: string[] = [];
    const h = await boot({}, (ctx) => { vi.spyOn(ctx.logger, 'error').mockImplementation((m: string) => { errors.push(m); }); });
    try {
      const tk = lockRename('inbound-tickets.json', Number.POSITIVE_INFINITY, 'EIO');
      runStarted(h, 'conv-a', 'r1', { ticketId: 'tk-1', inboundRequestId: 'qd-1' });
      expect(tk.calls).toBe(1);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('EIO');
    } finally { await h.dispose(); vi.restoreAllMocks(); }
  });
});
