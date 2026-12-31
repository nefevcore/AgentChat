// ============================================================
// ac-inbound-row Service 层测试：入站 → 白名单 → 配对
// 登记 → 判定投递（信封 meta 绑定键）→ run 绑定 → 终稿回发 全链；
// 幂等 / 未绑不回发 / 空文本 / 超时 / 持久化 / 非白名单零投递。
// fake adapter + fake postOffice（不起真壳真网络）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import type { ChannelAdapter, InboundMessage, OutboundMedia, Recipient } from 'ac-inbound-core';
import { fileURLToPath } from 'node:url';
import { writeAgentConfig } from 'ac-agents-core';
import { isEventEnvelope } from 'ac-envelope-core';
import { InboundService, receptionAgentProblem, type PostOfficeLike } from '../src/service.ts';
import { DEFAULT_RECEPTION_TOOLS, RECEPTION_WORKSPACE_ID, receptionWorkspaceDir } from '../src/config.ts';

const ROOT = path.join('sandbox', 'test-inbound-row-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

/** 谓词轮询：合并窗口类的正断言（「窗口过后应已投出」）用它，不用固定睡眠
 *  ——满载下 timer 出窗可能晚于窗口 + 任意固定余量；轮询到条件成立
 *  即返回，冷机更快、满载不误报。负断言（「窗口内不该投」）仍用固定等待。 */
async function waitUntil(pred: () => boolean, timeoutMs = 8_000, pollMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时（' + timeoutMs + 'ms）：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  // 行目录投影（writeAgentConfig 的 capability 源——缺它 rows 落空）
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(ROOT, { recursive: true, force: true }); });

/** fake 适配器：捕获 onMessage 回调 + 记录出向发送 */
class FakeAdapter implements ChannelAdapter {
  readonly id = 'fake';
  onMessage: ((m: InboundMessage) => void) | null = null;
  readonly sent: Array<{ to: string; text: string; msgRef?: string }> = [];
  /** 行侧供给的被动序号（与 sent 平行索引；undefined = 主动消息无锚） */
  readonly seqs: Array<number | undefined> = [];
  /** 富媒体发送记录（kind + url 或本地 path/filename） */
  readonly media: Array<{ to: string; kind: string; url?: string; path?: string; filename?: string; msgRef?: string }> = [];
  started = false;
  /** 模拟平台拒收——非空则 send 返回 {ok:false, error}（契约：失败不抛） */
  rejectWith: string | null = null;
  /** 模拟富媒体失败——非空则 sendMedia 返回 {ok:false,error} */
  mediaRejectWith: string | null = null;
  async start(opts: { onMessage: (m: InboundMessage) => void }): Promise<void> { this.onMessage = opts.onMessage; this.started = true; }
  async send(to: Recipient, text: string, msgRef?: string): Promise<{ ok: boolean; error?: string }> {
    this.sent.push({ to: to.id, text, ...(msgRef !== undefined ? { msgRef } : {}) });
    this.seqs.push(to.seq);
    if (this.rejectWith !== null) return { ok: false, error: this.rejectWith };
    return { ok: true };
  }
  async sendMedia(to: { id: string }, m: OutboundMedia, msgRef?: string): Promise<{ ok: boolean; error?: string }> {
    this.media.push({
      to: to.id,
      kind: m.kind,
      ...(m.url !== undefined ? { url: m.url } : {}),
      ...(m.path !== undefined ? { path: m.path } : {}),
      ...(m.filename !== undefined ? { filename: m.filename } : {}),
      ...(msgRef !== undefined ? { msgRef } : {}),
    });
    if (this.mediaRejectWith !== null) return { ok: false, error: this.mediaRejectWith };
    return { ok: true };
  }
  stop(): void { this.started = false; }
}

/** fake 邮局：捕获 dispatch_task 的信封 */
class FakePostOffice implements PostOfficeLike {
  readonly dispatched: Array<Record<string, unknown>> = [];
  async dispatch(envelope: unknown): Promise<unknown> { this.dispatched.push(envelope as Record<string, unknown>); return [{ to: 'x', channel: 'direct', ack: { ack: 'ok', fresh: true } }]; }
}

interface Harness { ctx: Context; svc: InboundService; adapter: FakeAdapter; po: FakePostOffice; dispose(): Promise<void>; }

/** 判定 Agent 行集（cr-2169 起行集不设限——工具面由系统固化；此处沿用它只是沿用历史夹具） */
const RECEPTION_ROWS = { include: ['host-face-client'] };
/** 全局判定职位块（判定者住 inbound.reception；通道只带入口属性） */
const RECEPTION = { agentId: 'admin' };

async function boot(over: Record<string, unknown> = {}, regs?: Array<Record<string, unknown>>): Promise<Harness> {
  // 判定 Agent 须存在（存在性校验 fail-loud）
  writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
  const adapter = new FakeAdapter();
  const po = new FakePostOffice();
  const ctx = new Context();
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) {
      super(c, {
        dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
        // 宿主服务台桩：session.register 载荷直投捕获（dispatch_task new 登记面断言用）
        ...(regs !== undefined ? { desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } } } : {}),
      });
    }
  });
  await Promise.all([f1, f2]);
  const svc = ctx.get('inbound') as InboundService;
  // 判定者住全局块——over.reception 覆盖职位块（agentId / timezone；tools / workspace 已退役，在场即忽略），其余键归通道
  const { reception, ...channel } = over;
  (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
    reception: { ...RECEPTION, ...((reception as Record<string, unknown> | undefined) ?? {}) },
    channels: [{
      id: 'qq', adapter: 'fake', allowFrom: ['u1'],
      receptionTimeoutMs: 60_000, pendingTimeoutMs: 600_000, maxReplyChars: 100,
      // 缺省 off——本文件用例都按「终稿直发」路径断言（分片/去重/
      // undelivered/超时告知）；通知链路（always）另有专测 describe。
      // 生产缺省是 always，此处显式收窄到直发面。
      digestMode: 'off',
      route: { allowedTargets: '*', templates: {} },
      mergeWindowMs: 0, // 本文件用例按「立即投递」断言;合并另有专测
      ...channel,
    }],
  });
  return {
    ctx, svc, adapter, po,
    async dispose() { await f2.dispose(); await f1.dispose(); },
  };
}

const MSG = (over: Partial<InboundMessage> = {}): InboundMessage => ({
  channel: 'qq', from: { id: 'u1', name: '小明' }, text: '你好', msgId: 'm-1', at: Date.now(), ...over,
});

/** 分派 / 通知信封的注入正文（事件信封——text 是本体字段，不在 payload） */
const textOf = (e: unknown): string => String((e as { text?: unknown } | null | undefined)?.text ?? '');

/**
 * 交互帧面：壳内 durable-interaction/* 经旁带流 + stream-bridge 投影到宿主观察面
 * （post-office/frame-projected）的前端帧——§7.3 的唯一事件源（cordis 事件不出进程）。
 * opened 的 ask_questions 载荷按 stream-bridge interactionWireOf 整形：questions 上提顶层、
 * payload 剥除——与生产帧逐字段同形。
 */
function interactionFrame(h: Harness, type: 'opened' | 'replied' | 'closed', record: Record<string, unknown>): void {
  const { payload, ...rest } = record;
  const p = payload as { questions?: unknown } | undefined;
  const wire = type === 'opened' && record.kind === 'ask_questions' && Array.isArray(p?.questions)
    ? { ...rest, questions: p.questions }
    : record;
  h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'durable-interaction/' + type, data: { args: [wire] } } });
}

describe('入站 → 判定投递', () => {
  it('白名单消息：登记配对 + 投递信封（meta.meta.inboundRequestId + origin:inbound）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      expect(h.po.dispatched).toHaveLength(1);
      // 判定投递 = 事件信封（无 sender；origin 本体字段；meta 仍带配对键）
      const env = h.po.dispatched[0] as { to: string; origin: string; payload: { meta: Record<string, unknown> } };
      expect(isEventEnvelope(env)).toBe(true);
      expect(env.to).toBe('admin');
      expect(env.origin).toBe('inbound');
      expect(env.payload.meta.inboundRequestId).toBe('qqb-m-1');
      expect(textOf(env)).toContain('你好');
      // 配对表已登记
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
    } finally { await h.dispose(); }
  });

  it('非白名单：丢弃且零投递零登记（§6.1 fail-closed）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ from: { id: 'stranger' }, msgId: 'm-x' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(h.po.dispatched).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-m-x')).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('同 msgId 重投幂等（不重复登记/投递）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 80));
      expect(h.po.dispatched).toHaveLength(1);
    } finally { await h.dispose(); }
  });
});

describe('被动回复序号：同 msgRef 跨宿主重启续增（QQ 按 (msg_id, msg_seq) 去重，重号静默丢弃）', () => {
  it('重启（service 重建、配对表从盘面恢复）后终稿回发的序号接着重启前已发的 send_reply，不回到 1', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG()); // msgRef m-1
      await waitUntil(() => h.po.dispatched.length === 1);
      // 重启前：判定者 send_reply「已派活」→ seq 1
      expect((await h.svc.replyToSource('qqb-m-1', '已派活')).ok).toBe(true);
      expect(h.adapter.seqs).toEqual([1]);
    } finally { await h.dispose(); }
    // 宿主重启：同 dataRoot 重建——配对表 + 序号表从盘面恢复
    const h2 = await boot();
    try {
      expect(h2.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
      const conv = h2.svc.pairingOf('qqb-m-1')!.conversationId;
      h2.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-1', meta: { inboundRequestId: 'qqb-m-1' } }] } },
      });
      h2.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-1', text: '终稿：处理结果' }] } },
      });
      await waitUntil(() => h2.svc.pairingOf('qqb-m-1')?.status === 'sent');
      // 修前：适配器进程内 Map 随重启清零 → seq 回 1 → 与「已派活」同键被 QQ 静默丢弃（status 仍 sent、零报错）
      expect(h2.adapter.seqs).toEqual([2]);
    } finally { await h2.dispose(); }
  });

  it('序号按 msgRef 独立计数；主动消息（notify 无被动锚）不分配序号', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '第二条' }));
      await waitUntil(() => h.po.dispatched.length === 2);
      expect((await h.svc.replyToSource('qqb-m-1', '一')).ok).toBe(true);
      expect((await h.svc.replyToSource('qqb-m-2', '二')).ok).toBe(true);
      expect((await h.svc.replyToSource('qqb-m-1', '一二')).ok).toBe(true);
      expect((await h.svc.notifySend({ channel: 'qq', openid: 'u1', text: '主动' })).ok).toBe(true);
      expect(h.adapter.seqs).toEqual([1, 1, 2, undefined]);
    } finally { await h.dispose(); }
  });
});

describe('run 绑定与终稿回发', () => {
  it('run-started 帧绑定 → run/settled 帧回发（含分片）→ sent', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      const run = 'run-1';
      // run-started：meta.inboundRequestId 命中
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run, meta: { inboundRequestId: 'qqb-m-1' } }] } },
      });
      expect(h.svc.pairingOf('qqb-m-1')?.runId).toBe(run);
      // run/settled：终稿回发
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run, text: '这是回复' }] } },
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '这是回复', msgRef: 'm-1' }]);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('未绑 run 的终稿不回发（宁漏不误）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      // 同会话但 run 未绑定（WebUI 直聊/外来 run）
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run: 'foreign-run', text: '外来终稿' }] } },
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(h.adapter.sent).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
    } finally { await h.dispose(); }
  });

  it('空文本终稿：不回发但状态照走', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: conv, run: 'r1', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: conv, run: 'r1', text: '   ' }] } } });
      await new Promise((r) => setTimeout(r, 50));
      expect(h.adapter.sent).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('分片：超长终稿按 maxReplyChars 切分多条发送', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      const long = Array.from({ length: 30 }, (_, i) => '行' + i).join('\n');
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: conv, run: 'r2', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: conv, run: 'r2', text: long }] } } });
      await new Promise((r) => setTimeout(r, 50));
      expect(h.adapter.sent.length).toBeGreaterThan(1);
      expect(h.adapter.sent.map((s) => s.text).join('\n')).toContain('行29');
    } finally { await h.dispose(); }
  });
});

describe('dispatch_task（判定 run → 目标会话）', () => {
  it('continue 形态：登记分派配对（源复制）+ 投递信封（meta.inboundRequestId / delivery；queue 带投递契约 + 正文交付指令，steer 不带）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      h.po.dispatched.length = 0; // 只看分派投递
      // steer 需有并入主（活跃 pending）——先建一条 next-run 主条目
      const host = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: 'admin~user', text: '主任务',
        delivery: 'queue',
      });
      expect(host.ok).toBe(true);
      // queue = 排队新轮——本轮契约随信封（driveRun 信封显式源）+ 交付契约指令随正文
      const hostEnv = h.po.dispatched[0] as { text: string; payload: { meta: Record<string, unknown> } };
      expect(hostEnv.payload.meta.deliverable).toEqual({ kind: 'result', via: 'submit' });
      expect(hostEnv.text).toContain('【交付契约】');
      expect(hostEnv.text.startsWith('主任务')).toBe(true);
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: 'admin~user', text: '按这个改',
        delivery: 'steer',
      });
      expect(res.ok).toBe(true);
      const out = res.result as { requestId: string };
      const rec = h.svc.pairingOf(out.requestId)!;
      expect(rec.conversationId).toBe('admin~user');
      expect(rec.source.openid).toBe('u1');
      expect(rec.source.msgRef).toBe('m-1');
      // steer 条目挂到主条目上（随主同生共死）
      expect(rec.mergedInto).toBe(host.result !== undefined ? (host.result as { requestId: string }).requestId : undefined);
      expect(h.po.dispatched).toHaveLength(2); // 主条目 + steer
      const env = h.po.dispatched[1] as { to: string; uuid: string; delivery?: string; payload: Record<string, unknown> };
      expect(env.to).toBe('admin');
      expect(env.uuid).toBe('admin~user');
      expect(env.delivery).toBe('steer'); // delivery 进事件本体字段（不进 payload）
      expect('lane' in env.payload).toBe(false);
      expect((env.payload.meta as Record<string, unknown>).inboundRequestId).toBe(out.requestId);
      // steer 注入活跃 run——本轮契约已定，不带（否则机制 meta 固化进非 worker 会话、指令注入无契约的 run）
      expect((env.payload.meta as Record<string, unknown>).deliverable).toBeUndefined();
      expect(textOf(env)).not.toContain('【交付契约】');
    } finally { await h.dispose(); }
  });

  it('白名单外目标拒（三闸 fail-closed）', async () => {
    const h = await boot({ route: { allowedTargets: ['admin~user'], templates: {} }, mergeWindowMs: 0 });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: 'other~someone', text: 'x',
        delivery: 'queue',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('allowedTargets');
    } finally { await h.dispose(); }
  });

  it('入站条目不存在 → 拒（已过期/外来）', async () => {
    const h = await boot();
    try {
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'nope', conversationId: 'admin~user', text: 'x',
        delivery: 'queue',
      });
      expect(res.ok).toBe(false);
    } finally { await h.dispose(); }
  });
});

describe('dispatch_task new / send_reply / notify / awaiting_answer', () => {
  it('dispatch_task new：铸新会话 + session.register + 投递（meta 绑定键）', async () => {
    const regs: Array<Record<string, unknown>> = [];
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const adapter = new FakeAdapter();
    const po = new FakePostOffice();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, {
          dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } },
        });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'],
        route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
    });
    try {
      adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      po.dispatched.length = 0;
      const res = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '调研一下' });
      expect(res.ok).toBe(true);
      const out = res.result as { requestId: string; conversationId: string };
      // 判定会话恒登记（origin agent:inbound-global——全局一条不带通道键；挂靠系统判定工作区 cr-2169）
      expect(regs.find((r) => r.origin === 'agent:inbound-global')).toMatchObject({ agentId: 'admin', participants: ['admin'], rebind: true, workspaceId: RECEPTION_WORKSPACE_ID });
      expect(regs.find((r) => r.origin === 'agent:inbound-global')).not.toHaveProperty('channel');
      const dispatchRegs = regs.filter((r) => r.origin === 'agent:admin');
      expect(dispatchRegs).toHaveLength(1);
      expect(dispatchRegs[0].agentId).toBe('worker');
      expect(dispatchRegs[0].id).toBe(out.conversationId);
      // 契约 C4 双字段：origin = 判定 Agent；channel = 通道@用户
      expect(dispatchRegs[0].origin).toBe('agent:admin');
      expect(dispatchRegs[0].channel).toBe('qq@u1');
      const env = po.dispatched[0] as { to: string; uuid: string; payload: Record<string, unknown> };
      expect(env.to).toBe('worker');
      expect(env.uuid).toBe(out.conversationId);
      expect((env.payload.meta as Record<string, unknown>).inboundRequestId).toBe(out.requestId);
      // 分派条目源复制（终稿回发同一用户）
      expect(svc.pairingOf(out.requestId)?.source.openid).toBe('u1');
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('dispatch_task new：白名单外目标拒；模板超档拒（三闸 fail-closed）', async () => {
    const h = await boot({ route: { allowedTargets: ['ok-agent'], maxApprovalTier: 'allow-sandbox', templates: { bad: { approval: 'allow-full' } } } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const denied = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'stranger', text: 'x' });
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('allowedTargets');
      const overTier = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'ok-agent', text: 'x', templateId: 'bad' });
      expect(overTier.ok).toBe(false);
      expect(overTier.error).toContain('超出通道上限');
    } finally { await h.dispose(); }
  });

  it('send_reply：锚定本源发送 + 频控上限（maxRepliesPerPending）', async () => {
    const h = await boot({ maxRepliesPerPending: 2 });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const r1 = await h.svc.replyToSource('qqb-m-1', '进度 50%');
      expect(r1.ok).toBe(true);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '进度 50%', msgRef: 'm-1' }]);
      expect((await h.svc.replyToSource('qqb-m-1', '进度 80%')).ok).toBe(true);
      const over = await h.svc.replyToSource('qqb-m-1', '又一次');
      expect(over.ok).toBe(false);
      expect(over.error).toContain('上限');
    } finally { await h.dispose(); }
  });

  it('send_reply：无入站来源拒（fail-closed）', async () => {
    const h = await boot();
    try {
      const res = await h.svc.replyToSource('ghost', 'x');
      expect(res.ok).toBe(false);
    } finally { await h.dispose(); }
  });

  it('notify：显式收件人须白名单；白名单外拒', async () => {
    const h = await boot();
    try {
      expect((await h.svc.notifySend({ text: 'hi', channel: 'qq', openid: 'u1' })).ok).toBe(true);
      const bad = await h.svc.notifySend({ text: 'hi', channel: 'qq', openid: 'stranger' });
      expect(bad.ok).toBe(false);
      expect(bad.error).toContain('白名单');
      // 无来源兜底 → 拒
      expect((await h.svc.notifySend({ text: 'hi' })).ok).toBe(false);
    } finally { await h.dispose(); }
  });

  it('awaiting_answer：目标 run 开 ask（opened 帧）→ 转 awaiting_answer + 问题转发；用户回复经 interaction/reply 回投为答案', async () => {
    const h = await boot();
    const calls: Array<{ method: string; params: unknown }> = [];
    // 应答面桩 = interaction/reply RPC（与 WebUI 待答卡同一入口）
    h.ctx.provide('webServer', {
      callRpc: async (method: string, params?: unknown) => { calls.push({ method, params }); return { status: 'ok' }; },
    } as never);
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const rec = h.svc.pairingOf('qqb-m-1')!;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'run-9', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
      expect(h.svc.pairingOf('qqb-m-1')?.runId).toBe('run-9');
      // 交互开启（宿主观察面 opened 帧——wire 形：questions 上提顶层、无 payload）→ 转发问题 + 状态转移
      interactionFrame(h, 'opened', {
        id: 'int-1', key: rec.conversationId, kind: 'ask_questions', state: 'pending',
        payload: { questions: [{ question: '选哪个？', options: ['A 方案', 'B 方案'] }] },
        createdAt: Date.now(), updatedAt: Date.now(),
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('awaiting_answer');
      expect(h.adapter.sent.some((s) => s.text.includes('选哪个？'))).toBe(true);
      expect(h.adapter.sent.some((s) => s.text.includes('A. A 方案'))).toBe(true);
      // 用户回复 → 经 interaction/reply RPC 回投（载荷与 WebUI 作答同形）→ 配对续走 pending
      h.adapter.onMessage!(MSG({ text: 'B 方案', msgId: 'ans-1' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(calls).toEqual([{ method: 'interaction/reply', params: { id: 'int-1', answer: { answers: ['B 方案'] } } }]);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
      expect(h.po.dispatched).toHaveLength(1); // 答案消息不另起判定 run
    } finally { await h.dispose(); }
  });
});
describe('多用户 / 多通道并存', () => {
  it('不同 openid → 同一判定会话（全局一条），配对条目 openid 各异', async () => {
    const h = await boot({ allowFrom: ['u1', 'u2'] });
    try {
      h.adapter.onMessage!(MSG({ from: { id: 'u1' }, msgId: 'a1' }));
      h.adapter.onMessage!(MSG({ from: { id: 'u2' }, msgId: 'b1' }));
      await new Promise((r) => setTimeout(r, 80));
      const a = h.svc.pairingOf('qqb-a1')!;
      const b = h.svc.pairingOf('qqb-b1')!;
      expect(a.conversationId).toBe(b.conversationId);
      expect(a.source.openid).toBe('u1');
      expect(b.source.openid).toBe('u2');
      expect(h.po.dispatched).toHaveLength(2);
    } finally { await h.dispose(); }
  });

  it('多通道并存：两通道各自收发、终稿按来源三元组分发不串扰', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake1: () => a1, fake2: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'c1', adapter: 'fake1', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'c2', adapter: 'fake2', allowFrom: ['u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      a1.onMessage!(MSG({ channel: 'c1', from: { id: 'u1' }, msgId: 'x1', text: '来自 c1' }));
      a2.onMessage!(MSG({ channel: 'c2', from: { id: 'u2' }, msgId: 'x2', text: '来自 c2' }));
      await new Promise((r) => setTimeout(r, 80));
      expect(po.dispatched).toHaveLength(2);
      // 各自绑定自己的 run 并回发到自己的适配器
      for (const [ch, adapter, openid] of [['c1', a1, 'u1'], ['c2', a2, 'u2']] as const) {
        const rec = svc.pairingOf(ch + 'b-' + (ch === 'c1' ? 'x1' : 'x2'))!;
        ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'r-' + ch, meta: { inboundRequestId: rec.requestId } }] } } });
        ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'r-' + ch, text: '回给 ' + openid }] } } });
        await new Promise((r) => setTimeout(r, 40));
        expect(adapter.sent).toEqual([{ to: openid, text: '回给 ' + openid, msgRef: rec.source.msgRef }]);
      }
      // 不串扰：c1 适配器只收到自己的
      expect(a1.sent.every((s) => s.to === 'u1')).toBe(true);
      expect(a2.sent.every((s) => s.to === 'u2')).toBe(true);
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});
describe('出向脱敏（§6.4）', () => {
  it('终稿含密钥形态 → 出向文本被脱敏', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: conv, run: 'rr', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: conv, run: 'rr', text: '你的密钥 api_key = "abcdef0123456789abcdef" 已就绪' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent).toHaveLength(1);
      expect(h.adapter.sent[0].text).not.toContain('abcdef0123456789abcdef');
      expect(h.adapter.sent[0].text).toContain('api_key');
    } finally { await h.dispose(); }
  });
});
describe('§5.1 判定 Agent 校验（cr-2169：只校存在性——工具面由系统固化，与行集无关）', () => {
  const check = (rows: unknown) => {
    writeAgentConfig(ROOT, { id: 'probe', model: 'mock', rows: rows as never });
    return receptionAgentProblem(ROOT, 'probe');
  };
  // rows 用对象形态 {include: [...]}（数组形态需 shellRows 才转 v3 菜单）

  it('任意行集 → 通过（含工作类行的高权 Agent 也可入住：判定会话工具面恒为系统清单）', () => {
    expect(check({ include: ['host-face-client'] })).toBeUndefined();
    expect(check({ include: ['host-face-client', 'fs-tools', 'shell-tools'] })).toBeUndefined();
    expect(check({ include: ['fs-tools', 'shell-tools', 'browser', 'subagent', 'run-code'] })).toBeUndefined();
  });

  it('Agent 不存在 → 问题文案', () => {
    expect(receptionAgentProblem(ROOT, 'nobody')).toContain('不存在');
  });

  it('判定 Agent 不存在 → 全部通道拒启 + 一条 error（适配器不启动；全局块）', async () => {
    const adapter = new FakeAdapter();
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => adapter } }); }
    });
    await Promise.all([f1, f2]);
    const errors: string[] = [];
    vi.spyOn(ctx.logger, 'error').mockImplementation((m: string) => { errors.push(m); });
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'ghost' },
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      expect(adapter.started).toBe(false);
      expect((ctx.get('inbound') as InboundService).status()).toHaveLength(0);
      // 一条 error（不按通道逐条 warn）——fail-closed 不变，文案点出不存在的 Agent
      const rejected = errors.filter((s) => s.includes('判定职位不可用') && s.includes('全部通道拒启'));
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toContain('ghost');
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('全局块缺席 → 全部通道拒启 + 一条 error；补上块后 config/changed 热启', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const adapter = new FakeAdapter();
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => adapter } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    const errors: string[] = [];
    vi.spyOn(ctx.logger, 'error').mockImplementation((m: string) => { errors.push(m); });
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      expect(adapter.started).toBe(false);
      expect(svc.status()).toHaveLength(0);
      expect(errors.filter((s) => s.includes('inbound.reception 缺席'))).toHaveLength(1);
      // 补上全局块 → 热启（职位就绪即通道可启）
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      expect(adapter.started).toBe(true);
      expect(svc.status()).toHaveLength(1);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('通道级 receptionAgentId 残留 → warn 列键，运行取全局值', async () => {
    writeAgentConfig(ROOT, { id: 'other', model: 'mock', rows: RECEPTION_ROWS });
    const warns: string[] = [];
    const h = await boot();
    vi.spyOn(h.ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    try {

      // 触发一次 reload（config/changed）让诊断进日志
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', receptionAgentId: 'other', userIsolation: true, allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      const diag = warns.find((s) => s.includes('退役键被忽略'));
      expect(diag).toBeDefined();
      expect(diag).toContain('receptionAgentId');
      expect(diag).toContain('userIsolation');
      // 运行取全局值 admin（不是残留的 other）
      expect(h.svc.status()[0]!.receptionAgentId).toBe('admin');
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      expect((h.po.dispatched[0] as { to: string }).to).toBe('admin');
    } finally { await h.dispose(); }
  });
});
describe('审批卡答复形态（ac-permission-gate ApprovalAnswer 同形）', () => {
  async function withInteraction(): Promise<{ h: Harness; replies: Array<{ id: string; answer: unknown }> }> {
    const h = await boot();
    const replies: Array<{ id: string; answer: unknown }> = [];
    // 应答面桩 = interaction/reply RPC（与 WebUI 待答卡同一入口；记录 send_reply 载荷）
    h.ctx.provide('webServer', {
      callRpc: async (method: string, params?: unknown) => {
        if (method !== 'interaction/reply') throw new Error('unknown method: ' + method);
        const { id, answer } = params as { id: string; answer: unknown };
        replies.push({ id, answer });
        return { status: 'ok' };
      },
    } as never);
    h.adapter.onMessage!(MSG());
    await new Promise((r) => setTimeout(r, 50));
    const rec = h.svc.pairingOf('qqb-m-1')!;
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rq', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
    return { h, replies };
  }

  it('审批卡「同意」→ {approved:true}（不带 scope=run——§6.3 单次档）', async () => {
    const { h, replies } = await withInteraction();
    try {
      const rec = h.svc.pairingOf('qqb-m-1')!;
      interactionFrame(h, 'opened', {
        id: 'ap-1', key: rec.conversationId, kind: 'approval', state: 'pending',
        payload: { tool: 'pwsh', args: { command: 'ls' }, need: '执行命令' },
        createdAt: Date.now(), updatedAt: Date.now(),
      });
      await new Promise((r) => setTimeout(r, 30));
      // 转发文案：need 文案作首行 + 参数全文——改前首行恒空，用户只看到一串参数 JSON
      const card = h.adapter.sent.find((s) => s.text.includes('【需要你审批】'))!;
      expect(card.text).toContain('执行命令');
      expect(card.text).toContain('"command":"ls"');
      h.adapter.onMessage!(MSG({ text: '同意', msgId: 'ans-1' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(replies).toHaveLength(1);
      expect(replies[0].answer).toEqual({ approved: true });
      expect(replies[0].answer).not.toHaveProperty('scope');
    } finally { await h.dispose(); }
  });

  it('审批卡「拒绝」→ {approved:false}', async () => {
    const { h, replies } = await withInteraction();
    try {
      const rec = h.svc.pairingOf('qqb-m-1')!;
      interactionFrame(h, 'opened', { id: 'ap-2', key: rec.conversationId, kind: 'approval', state: 'pending', payload: { tool: 'pwsh', args: { command: 'ls' } }, createdAt: Date.now(), updatedAt: Date.now() });
      await new Promise((r) => setTimeout(r, 30));
      h.adapter.onMessage!(MSG({ text: '拒绝', msgId: 'ans-2' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(replies[0].answer).toEqual({ approved: false });
    } finally { await h.dispose(); }
  });

  it('审批卡无法判定的答复 → 不投递 + 提示重答（保持挂起）', async () => {
    const { h, replies } = await withInteraction();
    try {
      const rec = h.svc.pairingOf('qqb-m-1')!;
      interactionFrame(h, 'opened', { id: 'ap-3', key: rec.conversationId, kind: 'approval', state: 'pending', payload: { tool: 'pwsh', args: { command: 'ls' } }, createdAt: Date.now(), updatedAt: Date.now() });
      await new Promise((r) => setTimeout(r, 30));
      const before = h.adapter.sent.length;
      h.adapter.onMessage!(MSG({ text: '随便说点什么', msgId: 'ans-3' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(replies).toHaveLength(0);
      expect(h.adapter.sent.slice(before).some((s) => s.text.includes('同意'))).toBe(true);
    } finally { await h.dispose(); }
  });

  it('ask_questions 答复 → {answers:[...]}（不误用 approved 形态）', async () => {
    const { h, replies } = await withInteraction();
    try {
      const rec = h.svc.pairingOf('qqb-m-1')!;
      interactionFrame(h, 'opened', { id: 'ask-1', key: rec.conversationId, kind: 'ask_questions', state: 'pending', payload: { questions: [{ question: '选哪个？', options: ['A', 'B'] }] }, createdAt: Date.now(), updatedAt: Date.now() });
      await new Promise((r) => setTimeout(r, 30));
      h.adapter.onMessage!(MSG({ text: 'A', msgId: 'ans-4' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(replies[0].answer).toEqual({ answers: ['A'] });
    } finally { await h.dispose(); }
  });
});
describe('交互转发链：宿主观察面 = frame-projected（cordis 事件不出进程）', () => {
  const ASK = (key: string): Record<string, unknown> => ({
    id: 'ask-x', key, kind: 'ask_questions', state: 'pending',
    payload: { questions: [{ question: '选哪个？', options: ['A', 'B'] }] },
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const forwarded = (h: Harness): number => h.adapter.sent.filter((s) => s.text.includes('【需要你确认】')).length;

  /** IM 往返到「派活 run 在飞」：入站 → 判定投递 → run 绑定（ask 只在已绑 run 的派活上转发）→ 返回会话键 */
  async function inFlight(h: Harness): Promise<string> {
    h.adapter.onMessage!(MSG());
    await sleep(50);
    const rec = h.svc.pairingOf('qqb-m-1')!;
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'run-a', meta: { inboundRequestId: 'qqb-m-1' } }] } } });
    return rec.conversationId;
  }

  it('单一事件源：进程内 durable-interaction 事件零效果（壳进程内才发射）——只认帧，不重复转发、不重复入队', async () => {
    const h = await boot();
    try {
      const conv = await inFlight(h);
      // 进程内事件契约类型归 ac-durable-interaction（本包不依赖它）——按结构直发
      (h.ctx as unknown as { emit(name: string, payload: unknown): void }).emit('durable-interaction/opened', ASK(conv));
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
      expect(h.adapter.sent).toHaveLength(0);
      interactionFrame(h, 'opened', ASK(conv));
      await sleep(30);
      expect(forwarded(h)).toBe(1);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('awaiting_answer');
    } finally { await h.dispose(); }
  });

  it('转发被平台拒收 → 撤出挂起队列 + 配对态回 pending：下一条消息走正常判定，不被无声吞作答案', async () => {
    const h = await boot();
    const calls: unknown[] = [];
    h.ctx.provide('webServer', { callRpc: async (m: string, p?: unknown) => { calls.push({ m, p }); return { status: 'ok' }; } } as never);
    try {
      const conv = await inFlight(h);
      h.adapter.rejectWith = '主动消息超出配额'; // 开启时已超被动窗口 → 主动消息被平台拒
      interactionFrame(h, 'opened', ASK(conv));
      await sleep(40);
      expect(forwarded(h)).toBe(1); // 确实尝试过转发（被拒）
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('pending'); // 配对态回滚（区别于「从未转发」）
      h.adapter.rejectWith = null;
      h.adapter.onMessage!(MSG({ text: '这不是答案，是新需求', msgId: 'n-1' }));
      await sleep(50);
      expect(calls).toHaveLength(0); // 没被吞作答案
      expect(h.po.dispatched).toHaveLength(2); // 走正常判定投递
    } finally { await h.dispose(); }
  });

  it('应答面回 closed（WebUI 已答后帧丢失 / 超时关闭）→ 出队：本条与其后消息都走正常判定', async () => {
    const h = await boot();
    h.ctx.provide('webServer', { callRpc: async () => ({ status: 'closed' }) } as never);
    try {
      const conv = await inFlight(h);
      interactionFrame(h, 'opened', ASK(conv));
      await sleep(30);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('awaiting_answer');
      h.adapter.onMessage!(MSG({ text: 'A', msgId: 'a-1' }));
      await sleep(50);
      h.adapter.onMessage!(MSG({ text: 'A', msgId: 'a-2' }));
      await sleep(50);
      expect(h.po.dispatched).toHaveLength(3); // 首条投递 + 两条都走判定
      expect(h.adapter.sent.some((s) => s.text.includes('已收到你的答复'))).toBe(false);
    } finally { await h.dispose(); }
  });

  it('无 web-server 行（无应答面）→ 挂起期间的回复照常走判定投递（不吞、不丢）', async () => {
    const h = await boot(); // 夹具不装 webServer
    try {
      const conv = await inFlight(h);
      interactionFrame(h, 'opened', ASK(conv));
      await sleep(30);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('awaiting_answer');
      h.adapter.onMessage!(MSG({ text: 'A', msgId: 'a-1' }));
      await sleep(50);
      expect(h.po.dispatched).toHaveLength(2);
    } finally { await h.dispose(); }
  });
});
describe('群消息明确拒收', () => {
  it('带 groupId 的消息：拒收（零投递零登记），不误当私聊', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ groupId: 'g-1', msgId: 'grp-1' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(h.po.dispatched).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-grp-1')).toBeUndefined();
    } finally { await h.dispose(); }
  });
});
describe('超时告知（§4.2：expired 须告知用户）', () => {
  it('判定超时 → 发「没能及时处理」提示；分派超时 → 发「处理超时」提示', async () => {
    const h = await boot({ receptionTimeoutMs: 1, pendingTimeoutMs: 1 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'to-1' }));
      await new Promise((r) => setTimeout(r, 60));
      // 私有扫描方法（定时器 60s 太长——直接触发一轮）
      (h.svc as unknown as { sweepExpired(): void }).sweepExpired();
      await new Promise((r) => setTimeout(r, 40));
      expect(h.svc.pairingOf('qqb-to-1')?.status).toBe('expired');
      expect(h.adapter.sent.some((s) => s.text.includes('没能及时处理'))).toBe(true);
    } finally { await h.dispose(); }
  });

  it('分派超时：另一会话的条目 → 「处理超时」文案（区分判定/分派）', async () => {
    const h = await boot({ pendingTimeoutMs: 1 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'to-2' }));
      await new Promise((r) => setTimeout(r, 60));
      await h.svc.dispatchContinue({ inboundRequestId: 'qqb-to-2', conversationId: 'admin~user', text: 'x', delivery: 'queue' });
      await new Promise((r) => setTimeout(r, 20));
      (h.svc as unknown as { sweepExpired(): void }).sweepExpired();
      await new Promise((r) => setTimeout(r, 40));
      expect(h.adapter.sent.some((s) => s.text.includes('处理超时'))).toBe(true);
    } finally { await h.dispose(); }
  });

  it('未过期不误报（长超时下扫描一轮无发送）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'to-3' }));
      await new Promise((r) => setTimeout(r, 60));
      const before = h.adapter.sent.length;
      (h.svc as unknown as { sweepExpired(): void }).sweepExpired();
      await new Promise((r) => setTimeout(r, 30));
      expect(h.adapter.sent.length).toBe(before);
      expect(h.svc.pairingOf('qqb-to-3')?.status).toBe('pending');
    } finally { await h.dispose(); }
  });
});
describe('多通道隔离 / 被动窗口 / 计数回收', () => {
  it('status 的 pending 按通道计（不报全局数）；判定输入不跨通道泄漏', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { f1: () => a1, f2: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'ca', adapter: 'f1', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'cb', adapter: 'f2', allowFrom: ['u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'm1', text: '通道A的任务' }));
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u2' }, msgId: 'm2', text: '通道B的任务' }));
      await new Promise((r) => setTimeout(r, 100));
      const st = svc.status();
      expect(st.find((s) => s.id === 'ca')?.pending).toBe(1);
      expect(st.find((s) => s.id === 'cb')?.pending).toBe(1);
      // 判定投递正文：A 通道的只含自己的 pending，不含 B 的任务描述
      const textA = textOf(po.dispatched[0]);
      const textB = textOf(po.dispatched[1]);
      expect(textA).toContain('cab-m1');
      expect(textA).not.toContain('cbb-m2');
      expect(textB).not.toContain('cab-m1');
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('被动窗口：窗口内带 msgRef；超窗回落 undefined（主动消息）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'w-1' }));
      await new Promise((r) => setTimeout(r, 50));
      const rec = h.svc.pairingOf('qqb-w-1')!;
      // 窗口内：带锚
      const inWin = (h.svc as unknown as { passiveRefOf(s: unknown, t: number): string | undefined })
        .passiveRefOf(rec.source, rec.createdAt);
      expect(inWin).toBe('w-1');
      // 超窗（61 分钟前——C2C 单聊窗口 60 分钟）：不带锚
      const stale = (h.svc as unknown as { passiveRefOf(s: unknown, t: number): string | undefined })
        .passiveRefOf(rec.source, Date.now() - 61 * 60 * 1000);
      expect(stale).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('频控计数随条目终结回收（不随 run 数增长）', async () => {
    const h = await boot({ maxRepliesPerPending: 5 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'rc-1' }));
      await new Promise((r) => setTimeout(r, 50));
      const rec = h.svc.pairingOf('qqb-rc-1')!;
      await h.svc.replyToSource('qqb-rc-1', '进度一');
      const counts = (h.svc as unknown as { replyCounts: Map<string, number> }).replyCounts;
      expect(counts.has('qqb-rc-1')).toBe(true);
      // 终稿收束 → 计数回收
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rr1', meta: { inboundRequestId: 'qqb-rc-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'rr1', text: '完成' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(counts.has('qqb-rc-1')).toBe(false);
    } finally { await h.dispose(); }
  });
});
describe('dispatch_task→会话链契约（C1 会话先在 / C4 双字段）', () => {
  it('C1：continue 缺显式目的地 conversationId → 拒，且零副作用（不登记配对、不投递）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      h.po.dispatched.length = 0;
      const before = h.svc.status().length;
      for (const bad of ['', '   ', undefined as unknown as string]) {
        const res = await h.svc.dispatchContinue({ inboundRequestId: 'qqb-m-1', conversationId: bad, text: 'x', delivery: 'queue' });
        expect(res.ok).toBe(false);
        expect(res.error).toContain('C1');
      }
      expect(h.svc.status()).toHaveLength(before);
      expect(h.po.dispatched).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('C4：无用户身份的来源（openid 缺席）→ channel 只给 channelId（事件源词形）', async () => {
    const regs: Array<Record<string, unknown>> = [];
    const h = await boot({}, regs);
    try {
      // 白名单按 from.name 命中（allowFrom=['u1']），openid 缺席 → 来源三元组 openid=''
      h.adapter.onMessage!(MSG({ from: { id: '', name: 'u1' } }));
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x' });
      expect(res.ok).toBe(true);
      const dispatchRegs = regs.filter((r) => r.origin === 'agent:admin');
      expect(dispatchRegs).toHaveLength(1);
      expect(dispatchRegs[0].origin).toBe('agent:admin');
      expect(dispatchRegs[0].channel).toBe('qq');
    } finally { await h.dispose(); }
  });
});

describe('uuid 会话的目标推断', () => {
  it('dispatch_task new 开出的 uuid 会话可被 continue 追加', async () => {
    const regs: Array<Record<string, unknown>> = [];
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    writeAgentConfig(ROOT, { id: 'worker', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const adapter = new FakeAdapter();
    const po = new FakePostOffice();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
          // fake 服务台：把 session.register 载荷落到 meta/sessions/<id>.json（与真实行同形）
          desk: { async handle(frame) {
            const p = frame.payload as Record<string, unknown>;
            regs.push(p);
            const dir = path.join(ROOT, 'meta', 'sessions');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, String(p.id) + '.json'), JSON.stringify({ id: p.id, agentId: p.agentId, origin: p.origin }), 'utf8');
            return { ok: true };
          } },
        });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
    });
    try {
      adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      po.dispatched.length = 0;
      // 先 dispatch_task new（uuid 会话）
      const created = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '调研一下' });
      expect(created.ok).toBe(true);
      const uuidConv = (created.result as { conversationId: string }).conversationId;
      po.dispatched.length = 0;
      // 再 continue 同一 uuid 会话（用户补一句）
      const follow = await svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: uuidConv, text: '补充：只看最近的',
        delivery: 'steer',
      });
      expect(follow.ok).toBe(true);
      expect(regs.some((r) => r.agentId === 'worker')).toBe(true);
      const env = po.dispatched[0] as { to: string; uuid: string };
      expect(env.to).toBe('worker');
      expect(env.uuid).toBe(uuidConv);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('uuid 会话未登记 agentId → 明确报错（不静默错投）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: '00000000-0000-7000-8000-000000000000', text: 'x',
        delivery: 'queue',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('无法推断目标 Agent');
    } finally { await h.dispose(); }
  });
});
describe('通道停用时在飞任务的处置', () => {
  it('停用通道 → 告知用户 + 条目终结（不留悬挂、不靠别的通道扫）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'stop-1' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(h.svc.pairingOf('qqb-stop-1')?.status).toBe('pending');
      const before = h.adapter.sent.length;
      // 关闭通道（enabled:false → reload 停用）
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], enabled: false, route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      await new Promise((r) => setTimeout(r, 60));
      // 条目已终结（非 pending）
      expect(h.svc.pairingOf('qqb-stop-1')?.status).toBe('expired');
      // 用户收到停用告知
      expect(h.adapter.sent.slice(before).some((s) => s.text.includes('通道已停用'))).toBe(true);
    } finally { await h.dispose(); }
  });

  it('停用不影响其他通道的在飞任务（隔离）', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fa: () => a1, fb: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'ca', adapter: 'fa', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'cb', adapter: 'fb', allowFrom: ['u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'ka' }));
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u2' }, msgId: 'kb' }));
      await new Promise((r) => setTimeout(r, 100));
      // 只停 ca
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [
          { id: 'ca', adapter: 'fa', allowFrom: ['u1'], enabled: false, route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
          { id: 'cb', adapter: 'fb', allowFrom: ['u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        ],
      });
      await new Promise((r) => setTimeout(r, 60));
      expect(svc.pairingOf('cab-ka')?.status).toBe('expired');
      expect(svc.pairingOf('cbb-kb')?.status).toBe('pending'); // 另一通道不受影响
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});
describe('/1417 自审：配对表裁剪 / 判定者热切换', () => {
  it('终态条目超留痕期被裁；在飞条目恒保留', async () => {
    const { PairingTable } = await import('ac-inbound-core');
    const now = { t: 1_000_000 };
    const t = new PairingTable(() => now.t);
    t.register({ requestId: 'done-1', source: { channel: 'qq', openid: 'u' }, conversationId: 'c' });
    t.bindRun({ conversationId: 'c', requestId: 'done-1', runId: 'r1' });
    t.settleRun({ conversationId: 'c', runId: 'r1', text: 'x' });
    t.register({ requestId: 'live-1', source: { channel: 'qq', openid: 'u' }, conversationId: 'c2' });
    // 24h 内不裁
    now.t += 60_000;
    expect(t.prune(24 * 3600_000)).toBe(0);
    expect(t.get('done-1')).toBeDefined();
    // 超期：只裁终态
    now.t += 25 * 3600_000;
    expect(t.prune(24 * 3600_000)).toBe(1);
    expect(t.get('done-1')).toBeUndefined();
    expect(t.get('live-1')).toBeDefined();
  });

  it('判定者热切换（全局块）：配对表不动（旧 pending 由绑定 run 照常收束）；判定会话 uuid 不变 + 重新登记刷新注册表 agentId', async () => {
    const regs: Array<Record<string, unknown>> = [];
    const h = await boot({}, regs);
    try {
      writeAgentConfig(ROOT, { id: 'admin2', model: 'mock', rows: RECEPTION_ROWS });
      h.adapter.onMessage!(MSG({ msgId: 'hs-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-hs-1')!;
      expect(rec.conversationId).toBe(h.svc.status()[0]!.receptionConversationId);
      expect(regs.filter((r) => r.origin === 'agent:inbound-global')).toHaveLength(1);
      expect(regs[0]).toMatchObject({ id: rec.conversationId, agentId: 'admin', rebind: true });
      // 切换判定者（admin2——行集不设限，cr-2169）
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'admin2' },
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      await new Promise((r) => setTimeout(r, 60));
      // 配对表不动：旧条目仍在，且原判定会话键保留；判定会话 uuid 不变（职位换人不换会话）
      expect(h.svc.pairingOf('qqb-hs-1')?.conversationId).toBe(rec.conversationId);
      expect(h.svc.pairingOf('qqb-hs-1')?.status).toBe('pending');
      expect(h.svc.status()[0]!.receptionConversationId).toBe(rec.conversationId);
      expect(h.svc.status()[0]!.receptionAgentId).toBe('admin2');
      // 重新登记：同 uuid、新判定者、rebind（singles 行据此刷新注册表 agentId）
      expect(regs.filter((r) => r.origin === 'agent:inbound-global')).toHaveLength(2);
      expect(regs[1]).toMatchObject({ id: rec.conversationId, agentId: 'admin2', rebind: true });
      // 旧 pending 的 run 收束照常回发（与判定者无关）
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rH', meta: { inboundRequestId: 'qqb-hs-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'rH', text: '切换前任务的终稿' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent.some((s) => s.text.includes('切换前任务的终稿'))).toBe(true);
      // 新消息投给新判定者（同一会话）
      h.po.dispatched.length = 0;
      h.adapter.onMessage!(MSG({ msgId: 'hs-2' }));
      await new Promise((r) => setTimeout(r, 60));
      expect((h.po.dispatched[0] as { to: string; uuid: string }).to).toBe('admin2');
      expect((h.po.dispatched[0] as { to: string; uuid: string }).uuid).toBe(rec.conversationId);
      // 热切换被拒（目标 Agent 不存在——唯一拒因，cr-2169）→ 保留旧职位 + warn，通道照常
      const warns: string[] = [];
      vi.spyOn(h.ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'ghost3' },
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      expect(warns.some((s) => s.includes('热更新被拒') && s.includes('保留判定者 admin2'))).toBe(true);
      expect(h.svc.status()[0]!.receptionAgentId).toBe('admin2');
      expect(h.adapter.started).toBe(true);
      // inbound/reload 不改判定会话 uuid（通道生命周期与判定会话解耦）
      expect(h.svc.reloadChannel('qq').ok).toBe(true);
      expect(h.svc.status()[0]!.receptionConversationId).toBe(rec.conversationId);
    } finally { await h.dispose(); }
  });
});
describe('send_reply 与终稿去重', () => {
  it('终稿与最近 send_reply 相同 → 不重发（但条目照常终态）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'dedup-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-dedup-1')!;
      await h.svc.replyToSource('qqb-dedup-1', '全部完成了');
      const before = h.adapter.sent.length;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rd', meta: { inboundRequestId: 'qqb-dedup-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'rd', text: '全部完成了' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent.length).toBe(before); // 未重发
      expect(h.svc.pairingOf('qqb-dedup-1')?.status).toBe('sent'); // 条目仍终结
    } finally { await h.dispose(); }
  });

  it('终稿与 send_reply 不同 → 正常发送', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'dedup-2' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-dedup-2')!;
      await h.svc.replyToSource('qqb-dedup-2', '进度 50%');
      const before = h.adapter.sent.length;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rd2', meta: { inboundRequestId: 'qqb-dedup-2' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'rd2', text: '最终结果：完成' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent.length).toBe(before + 1);
      expect(h.adapter.sent.at(-1)?.text).toContain('最终结果');
    } finally { await h.dispose(); }
  });
});
describe('判定上下文预算（§5.3 token 硬上限）', () => {
  it('pending 表超上限 → 只列 20 条 + 报总数（不撑爆上下文）', async () => {
    const h = await boot();
    try {
      // 造 25 条在飞任务
      for (let i = 0; i < 25; i++) {
        h.svc['table'].register({
          requestId: 'filler-' + i,
          source: { channel: 'qq', openid: 'u1' },
          conversationId: 'conv-' + i,
          dispatchNote: '填充任务 ' + i,
        });
      }
      h.adapter.onMessage!(MSG({ msgId: 'budget-1' }));
      await new Promise((r) => setTimeout(r, 80));
      const env = h.po.dispatched.find((d) => (d as { to: string }).to === 'admin') as { payload: { text: string } };
      const text = textOf(env);
      // 只列 20 条 + 省略提示
      expect(text).toContain('另有 6 条在飞任务');
      expect(text.split('\n').filter((l) => l.startsWith('- ')).length).toBeLessThanOrEqual(20);
    } finally { await h.dispose(); }
  });

  it('list_conversations 总量预算：超预算即止（不按条目数硬吃到爆）', async () => {
    const { conversationsView } = await import('../src/face.ts');
    // 造 30 个会话，每个预览接近上限
    const dir = path.join(ROOT, 'agents', 'a1', 'sessions');
    for (let i = 0; i < 30; i++) {
      const d = path.join(dir, 'sess-' + String(i).padStart(2, '0'));
      fs.mkdirSync(d, { recursive: true });
      const body = 'x'.repeat(390);
      fs.writeFileSync(path.join(d, 'messages.jsonl'), JSON.stringify({ type: 'message', content: body, ts: Date.now() - i }) + '\n', 'utf8');
    }
    // 30 × ~560（400 预览 + 键名结构）≈ 17k，未超 40k 预算 → 全给
    const all = conversationsView(ROOT, 'a1', 40);
    const total = all.reduce((n, it) => n + JSON.stringify(it).length, 0);
    expect(total).toBeLessThanOrEqual(40000);
    expect(all).toHaveLength(30);
    // 造超预算场景：100 个会话 → 必被截断
    for (let i = 30; i < 130; i++) {
      const d = path.join(dir, 'sess-' + String(i).padStart(3, '0'));
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'messages.jsonl'), JSON.stringify({ type: 'message', content: 'y'.repeat(390), ts: Date.now() - i }) + '\n', 'utf8');
    }
    const capped = conversationsView(ROOT, 'a1', 40);
    const cappedTotal = capped.reduce((n, it) => n + JSON.stringify(it).length, 0);
    expect(cappedTotal).toBeLessThanOrEqual(40000);
    expect(capped.length).toBeLessThan(130);
  });
});
describe('自激闸 / 可摘除性降级', () => {
  it('dispatch_task 到判定会话本身 → 拒（防自激）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'self-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-self-1')!;
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-self-1', conversationId: rec.conversationId, text: '回给自己',
        delivery: 'queue',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('自激');
    } finally { await h.dispose(); }
  });

  it('无 hostFaceRegistry（inbound-face 缺席）→ 判定提示降级为纯直答', async () => {
    const h = await boot(); // boot 无 hostFaceRegistry 服务
    try {
      h.adapter.onMessage!(MSG({ msgId: 'deg-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const env = h.po.dispatched[0] as { payload: { text: string } };
      expect(textOf(env)).toContain('未装配任务分派能力');
      expect(textOf(env)).not.toContain('dispatch_task{continue}');
    } finally { await h.dispose(); }
  });
});
describe('/1421/1422 自审：启动重试 / 失败告知（图片保留期清理随 cr-2123 退役——回收归数据根 GC 按引用判）', () => {
  it('适配器启动失败 → 退避重试（非一次放弃）', async () => {
    let attempts = 0;
    const flaky = {
      id: 'flaky',
      async start(): Promise<void> { attempts += 1; if (attempts < 2) throw new Error('boot fail'); },
      async send(): Promise<{ ok: boolean }> { return { ok: true }; },
      stop(): void { /* noop */ },
    };
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { flaky: () => flaky as never } }); }
    });
    await Promise.all([f1, f2]);
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qf', adapter: 'flaky', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(attempts).toBe(1); // 首次失败
      // 5s 后重试（测试里直接调用内部方法加速）
      const svc2 = ctx.get('inbound') as InboundService;
      const rt = svc2['runtimes'].get('qf')!;
      svc2['bootAdapter'](rt, () => {}, 1);
      await new Promise((r) => setTimeout(r, 50));
      expect(attempts).toBe(2); // 重试成功
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('run 异常收束且无正文 → 发失败文案（不静默标 sent）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'fail-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-fail-1')!;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'rf', meta: { inboundRequestId: 'qqb-fail-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'rf', text: '', finish: 'error' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent).toHaveLength(1);
      expect(h.adapter.sent[0].text).toContain('出错了');
    } finally { await h.dispose(); }
  });

  it('run 正常收束（finish=stop）空正文 → 仍不发（无事可报）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'ok-1' }));
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairingOf('qqb-ok-1')!;
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'ro', meta: { inboundRequestId: 'qqb-ok-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'ro', text: '  ', finish: 'completed' }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent).toHaveLength(0);
    } finally { await h.dispose(); }
  });
});
describe('inbound/list 分页与过滤', () => {
  function makeRpcCtx(): { calls: Map<string, (p: unknown) => unknown>; ctx: Context } {
    const calls = new Map<string, (p: unknown) => unknown>();
    const ctx = new Context();
    // webServer 桩：registerRpc 收集处理器
    ctx.provide('webServer', { registerRpc: (n: string, h: (p: unknown) => unknown) => { calls.set(n, h); } } as never);
    return { calls, ctx };
  }

  it('缺省只给最近 20 条终态 + 全部在飞；total 报真实数', async () => {
    const { calls, ctx } = makeRpcCtx();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const adapter = new FakeAdapter();
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => adapter } }); }
    });
    await Promise.all([f1, f2]);
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      const svc = ctx.get('inbound') as InboundService;
      // 造 1 条在飞 + 30 条终态
      svc['table'].register({ requestId: 'live', source: { channel: 'qq', openid: 'u' }, conversationId: 'c' });
      for (let i = 0; i < 30; i++) {
        svc['table'].register({ requestId: 'done-' + i, source: { channel: 'qq', openid: 'u' }, conversationId: 'c' + i });
        svc['table'].bindRun({ conversationId: 'c' + i, requestId: 'done-' + i, runId: 'r' + i });
        svc['table'].settleRun({ conversationId: 'c' + i, runId: 'r' + i, text: 'x' });
      }
      const handler = calls.get('inbound/list')!;
      const res = handler({}) as { active: unknown[]; recent: unknown[]; total: number; limit: number };
      expect(res.active).toHaveLength(1);
      expect(res.recent).toHaveLength(20); // 缺省上限
      expect(res.total).toBe(30);
      expect(res.limit).toBe(20);
      // all=true 取全量
      const all = handler({ all: true }) as { recent: unknown[]; total: number };
      expect(all.recent).toHaveLength(30);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('按 status / channel 过滤', async () => {
    const { calls, ctx } = makeRpcCtx();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter() } }); }
    });
    await Promise.all([f1, f2]);
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      const svc = ctx.get('inbound') as InboundService;
      svc['table'].register({ requestId: 'a1', source: { channel: 'qq', openid: 'u' }, conversationId: 'c1' });
      svc['table'].bindRun({ conversationId: 'c1', requestId: 'a1', runId: 'r1' });
      svc['table'].settleRun({ conversationId: 'c1', runId: 'r1', text: 'x' });
      svc['table'].register({ requestId: 'b1', source: { channel: 'other', openid: 'u' }, conversationId: 'c2' });
      svc['table'].bindRun({ conversationId: 'c2', requestId: 'b1', runId: 'r2' });
      svc['table'].settleRun({ conversationId: 'c2', runId: 'r2', text: 'x' });
      const handler = calls.get('inbound/list')!;
      const byChan = handler({ channel: 'qq' }) as { recent: Array<{ source: { channel: string } }> };
      expect(byChan.recent.every((r) => r.source.channel === 'qq')).toBe(true);
      const byStatus = handler({ status: 'settled' }) as { recent: unknown[] };
      expect(byStatus.recent.length).toBeGreaterThanOrEqual(2);
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});

describe('inbound/channels 设置面板读面（cr-2168）', () => {
  function makeRpcCtx(): { calls: Map<string, (p: unknown) => unknown>; ctx: Context } {
    const calls = new Map<string, (p: unknown) => unknown>();
    const ctx = new Context();
    ctx.provide('webServer', { registerRpc: (n: string, h: (p: unknown) => unknown) => { calls.set(n, h); } } as never);
    return { calls, ctx };
  }
  type View = {
    adapters: string[]; defaults: Record<string, unknown>; diagnostics: string[];
    reception: Record<string, unknown> | null; enabled: boolean;
    channels: Array<{ id: string; running: boolean; problem?: string; egress?: string }>;
  };

  it('每条配置通道的运行态：在跑 / 已停用 / 适配器未知 / 凭据不可用各报各因；解析期跳过的条目不进清单', async () => {
    const { calls, ctx } = makeRpcCtx();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter(), nocred: () => null } }); }
    });
    await Promise.all([f1, f2]);
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [
          { id: 'on', adapter: 'fake', allowFrom: ['u1'] },
          { id: 'off', adapter: 'fake', enabled: false, allowFrom: ['u1'] },
          { id: 'ghost', adapter: 'nope', allowFrom: ['u1'] },
          { id: 'nocred', adapter: 'nocred', allowFrom: ['u1'] },
          { adapter: 'fake' }, // 缺 id——解析期跳过，只在诊断面
        ],
      });
      const res = calls.get('inbound/channels')!({}) as View;
      expect(res.adapters).toEqual(expect.arrayContaining(['fake', 'nocred', 'qqbot', 'webui', 'system']));
      expect(res.reception).toEqual({ agentId: 'admin', workspace: RECEPTION_WORKSPACE_ID }); // 工作区由系统指定（只读回显，cr-2169）
      expect(res.enabled).toBe(true);
      expect(res.defaults.mergeWindowMs).toBe(1200);
      expect(res.defaults.maxApprovalTier).toBe('allow-sandbox');
      expect(res.channels.map((c) => c.id)).toEqual(['on', 'off', 'ghost', 'nocred']);
      const by = Object.fromEntries(res.channels.map((c) => [c.id, c]));
      expect(by.on).toMatchObject({ running: true, egress: 'self' }); // FakeAdapter 有 send → self
      expect(by.off).toMatchObject({ running: false, problem: '已停用（enabled = false）' });
      expect(by.ghost!.running).toBe(false);
      expect(String(by.ghost!.problem)).toContain('适配器未知：nope');
      expect(String(by.nocred!.problem)).toContain('凭据不可用');
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('判定职位缺席 → reception null + 通道 problem 指向职位不可用 + 诊断在场；总开关关闭 → enabled false + 全部「总开关已关闭」', async () => {
    const { calls, ctx } = makeRpcCtx();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter() } }); }
    });
    await Promise.all([f1, f2]);
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    try {
      const cfg = ctx.get('config') as { set(k: string, v: unknown): void };
      cfg.set('inbound', { channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'] }] });
      const absent = calls.get('inbound/channels')!({}) as View;
      expect(absent.reception).toBeNull();
      expect(absent.channels[0]!.problem).toContain('判定职位不可用');
      expect(absent.diagnostics.join('\n')).toContain('inbound.reception');
      cfg.set('inbound', { reception: RECEPTION, channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'] }] });
      cfg.set('settings.inbound.enabled', false);
      const off = calls.get('inbound/channels')!({}) as View;
      expect(off.enabled).toBe(false);
      expect(off.reception).toEqual({ agentId: 'admin', workspace: RECEPTION_WORKSPACE_ID }); // 职位本身仍就绪（与通道启停解耦）
      expect(off.channels[0]).toMatchObject({ running: false, problem: '总开关已关闭' });
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});

describe('§8 settings 分层开关', () => {
  it('全局 settings.inbound.enabled=false → 所有通道不启动（热生效）', async () => {
    const h = await boot();
    try {
      expect(h.svc.status()).toHaveLength(1); // 先有通道
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('settings.inbound.enabled', false);
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.status()).toHaveLength(0); // 全停
      // 开回来
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('settings.inbound.enabled', true);
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.status()).toHaveLength(1); // 恢复
    } finally { await h.dispose(); }
  });

  it('Agent 层 settings.inbound.enabled=false → 判定 Agent 不收消息（丢且不登记）', async () => {
    // 给 admin 配 settings.inbound.enabled=false（经 agents 服务无法在纯行测试里注入，
    // 这里以 fake agents 服务模拟——面形态 = 宿主 AgentsEditService / 壳 AgentsShim
    // 的同形交集，仅 get。桩须取宿主真有的方法：桩成宿主没有的方法会
    // 测试绿而宿主进程炸）
    const h = await boot();
    const realGet = h.ctx.get.bind(h.ctx) as (k: string, d?: boolean) => unknown;
    (h.ctx as unknown as { get: (k: string, d?: boolean) => unknown }).get = (k: string, d?: boolean): unknown =>
      (k === 'agents'
        ? { get: (id: string): unknown => (id === 'admin' ? { settings: { inbound: { enabled: false } } } : undefined) }
        : realGet(k, d));
    try {
      h.adapter.onMessage!(MSG({ msgId: 'ag-1' }));
      await new Promise((r) => setTimeout(r, 80));
      expect(h.po.dispatched).toHaveLength(0);
      expect(h.svc.pairingOf('qqb-ag-1')).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('目标 Agent 不接受通道消息 → dispatch_task 拒（new/continue 两形态）', async () => {
    const h = await boot();
    const realGet = h.ctx.get.bind(h.ctx) as (k: string, d?: boolean) => unknown;
    (h.ctx as unknown as { get: (k: string, d?: boolean) => unknown }).get = (k: string, d?: boolean): unknown =>
      (k === 'agents' ? { get: (id: string): unknown => (id === 'worker' ? { settings: { inbound: { enabled: false } } } : undefined) } : realGet(k, d));
    try {
      h.adapter.onMessage!(MSG({ msgId: 'ag-2' }));
      await new Promise((r) => setTimeout(r, 60));
      const viaNew = await h.svc.dispatchNew({ inboundRequestId: 'qqb-ag-2', targetAgent: 'worker', text: 'x' });
      expect(viaNew.ok).toBe(false);
      expect(viaNew.error).toContain('已关闭通道消息');
      const viaCont = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-ag-2', conversationId: 'worker~user', text: 'x',
        delivery: 'queue',
      });
      expect(viaCont.ok).toBe(false);
      expect(viaCont.error).toContain('已关闭通道消息');
    } finally { await h.dispose(); }
  });
});

describe('入站入口错误边界（onInbound 异步异常不逃逸）', () => {
  it('onInbound 内抛错 → 行内 warn 记录 + 不产生 unhandledRejection + 服务照常', async () => {
    // 已知事故形态：agents 面在 onInbound 内被读到即抛
    // （settingLayers 调宿主编辑面没有的 settingsOf → TypeError）；裸 void 丢弃
    // promise → unhandledRejection → 宿主进程退出。vitest 对 unhandledRejection
    // 判失败——本用例通过即证边界接住。
    const h = await boot();
    const realGet = h.ctx.get.bind(h.ctx) as (k: string, d?: boolean) => unknown;
    (h.ctx as unknown as { get: (k: string, d?: boolean) => unknown }).get = (k: string, d?: boolean): unknown =>
      (k === 'agents' ? { get: (): never => { throw new Error('boom-1586'); } } : realGet(k, d));
    // 内置 buffer 导出器阈值是 INFO（warn 被滤）——自挂全量导出器取证
    const logs: Array<{ type: string; args: unknown[] }> = [];
    const unexport = h.ctx.logger.exporter({ levels: { default: 3 }, export: (m) => { logs.push(m); } });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'crash-1' }));
      const warns = (): string[] => logs.filter((m) => m.type === 'warn').map((m) => String(m.args[0]));
      await waitUntil(() => warns().some((s) => s.includes('入站处理异常')));
      const line = warns().find((s) => s.includes('入站处理异常'))!;
      expect(line).toContain('msgId=crash-1');
      expect(line).toContain('boom-1586');
      expect(h.po.dispatched).toHaveLength(0);
      expect(h.svc.status()).toHaveLength(1); // 服务照常在
    } finally { unexport(); await h.dispose(); }
  });
});
describe('判定会话全局一条 × 多通道交叉', () => {
  it('两通道 × 两用户 → 同一判定会话（配对 / 回程各异）；投递按判定 run 在飞判据（无 run 在飞全 queue）；终稿按各自通道 + 用户回发', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fa: () => a1, fb: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'ca', adapter: 'fa', allowFrom: ['u1', 'u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'cb', adapter: 'fb', allowFrom: ['u1', 'u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'x1', text: 'A通道-u1' }));
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u2' }, msgId: 'x2', text: 'A通道-u2' }));
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u1' }, msgId: 'x3', text: 'B通道-u1' }));
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u2' }, msgId: 'x4', text: 'B通道-u2' }));
      await new Promise((r) => setTimeout(r, 120));
      const convs = ['cab-x1', 'cab-x2', 'cbb-x3', 'cbb-x4'].map((id) => svc.pairingOf(id)!.conversationId);
      // 同一判定会话（全局一条）；配对条目 source 各异（回程按来源三元组反查通道运行时）
      expect(new Set(convs).size).toBe(1);
      expect(convs[0]).toBe(svc.status()[0]!.receptionConversationId);
      expect(svc.status().every((s) => s.receptionConversationId === convs[0])).toBe(true);
      expect(['cab-x1', 'cab-x2', 'cbb-x3', 'cbb-x4'].map((id) => svc.pairingOf(id)!.source.channel)).toEqual(['ca', 'ca', 'cb', 'cb']);
      expect(['cab-x1', 'cab-x2', 'cbb-x3', 'cbb-x4'].map((id) => svc.pairingOf(id)!.source.openid)).toEqual(['u1', 'u2', 'u1', 'u2']);
      // 判据 = 判定 run 真在飞（run-started 帧）：四条投出时均无 run 在飞 → 全 queue（空闲即起 run）。
      // 不能按「pending 判定条目在场」代理判 steer——该代理会把结束通知注入归档整理轮。
      // 跨源不并批判据见下一用例（rA 在飞时同源 steer / 跨源 queue）。
      expect(po.dispatched).toHaveLength(4);
      expect(po.dispatched.map((d) => (d as { delivery?: string }).delivery)).toEqual(['queue', 'queue', 'queue', 'queue']);
      expect(po.dispatched.every((d) => (d as { uuid: string }).uuid === convs[0])).toBe(true);
      const others = ['A通道-u1', 'A通道-u2', 'B通道-u1', 'B通道-u2'];
      for (const d of po.dispatched) {
        const t = textOf(d);
        const mine = others.filter((x) => t.includes(x));
        expect(mine).toHaveLength(1); // 只含自己的消息正文（合并按通道缓冲）
        // 分派表已过滤自身条目（四条都在判定会话上）
        expect(t.split('\n').filter((l) => l.startsWith('- ')).length).toBe(0);
      }
      // 终稿按各自通道 + 各自用户回发
      const map: Array<[string, FakeAdapter, string, string]> = [
        ['cab-x1', a1, 'u1', 'r1'], ['cab-x2', a1, 'u2', 'r2'],
        ['cbb-x3', a2, 'u1', 'r3'], ['cbb-x4', a2, 'u2', 'r4'],
      ];
      for (const [reqId, ad, openid, run] of map) {
        const rec = svc.pairingOf(reqId)!;
        ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run, meta: { inboundRequestId: reqId } }] } } });
        ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run, text: '回给' + openid }] } } });
      }
      await new Promise((r) => setTimeout(r, 80));
      expect(a1.sent.map((s) => s.to).sort()).toEqual(['u1', 'u2']);
      expect(a2.sent.map((s) => s.to).sort()).toEqual(['u1', 'u2']);
      expect(a1.sent.every((s) => s.text.startsWith('回给'))).toBe(true);
      expect(a2.sent.every((s) => s.text.startsWith('回给'))).toBe(true);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('判据 = 判定 run 真在飞（run-started 帧）：首条投出时无 run → queue；判定 run 起跑后同源第二条 steer 并入；跨源 queue；run 收束后 queue；再起跑再 steer', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fa: () => a1, fb: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'ca', adapter: 'fa', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'cb', adapter: 'fb', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      const delivery = (): string[] => po.dispatched.map((d) => String((d as { delivery?: string }).delivery));
      // ca 条目已绑 run（判定 run 在飞）→ 只有 ca 条目在判定会话上：steer
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y1', text: 'A' }));
      await new Promise((r) => setTimeout(r, 60));
      const conv = svc.pairingOf('cab-y1')!.conversationId;
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: conv, run: 'rA', meta: { inboundRequestId: 'cab-y1' } }] } } });
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y2', text: 'A-同源' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery()).toEqual(['queue', 'steer']); // 首条投出时判定 run 未起 → queue；rA 在飞后同源第二条并入
      // 跨源：cb 条目到达 → queue（不注入 ca 的 run）
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u1' }, msgId: 'y3', text: 'B-跨源' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery()).toEqual(['queue', 'steer', 'queue']);
      // 未绑 run 的他源条目也算（关掉「已投递、run-started 帧未到」竞态窗——steer 会被壳注入刚起的异源 run）：
      // cb 的 y3 仍 pending → ca 再来一条 → queue
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y4', text: 'A-再同源' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery()).toEqual(['queue', 'steer', 'queue', 'queue']);
      const envId = (i: number): string => String((po.dispatched[i] as { requestId: string }).requestId);
      // ca 的 run 收束（y1 + 并入的 y2 按驱动信封 id 补绑、随批结算）→ 判定会话上只剩 cb 的 y3（未绑）→ ca 新条目仍 queue
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: conv, run: 'rA', text: 'A 的终稿', envelopeId: envId(0), inboundRequestIds: [envId(0), envId(1)] }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(svc.pairingOf('cab-y1')!.status).toBe('sent');
      expect(svc.pairingOf('cab-y2')!.status).toBe('settled');
      expect(svc.pairingOf('cbb-y3')!.status).toBe('pending'); // cb 条目（requestId 前缀 = 通道 id）
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y5', text: 'A-又一条' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery()).toEqual(['queue', 'steer', 'queue', 'queue', 'queue']);
      // cb 的条目收束（它的 run 起跑后收束——按驱动信封 id 补绑）→ 会话空闲：ca 新条目 queue（无 run 在飞——空闲时 queue 与 steer 同效）
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: conv, run: 'rB', text: 'B 的终稿', envelopeId: envId(2), inboundRequestIds: [envId(2), envId(3)] }] } } });
      await new Promise((r) => setTimeout(r, 60));
      expect(svc.pairingOf('cbb-y3')!.status).toBe('sent');
      expect(svc.pairingOf('cab-y4')!.status).toBe('settled');


      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y6', text: 'A-空闲后' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery()).toEqual(['queue', 'steer', 'queue', 'queue', 'queue', 'queue']);
      // 判定 run 再起跑 → 同源回 steer
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: conv, run: 'rC', meta: { inboundRequestId: 'cab-y6' } }] } } });
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'y7', text: 'A-再同源' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(delivery().at(-1)).toBe('steer');
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});
describe('交叉维度：停用×多用户 / send_reply×多通道（入站图自 cr-2123 起落内容寻址快照、按判定者分桶，不再按 openid 分目录）', () => {
  it('通道停用：只终结本通道的判定条目（expireChannel 按通道——全部用户；判定会话本身不动）', async () => {
    const h = await boot({ allowFrom: ['u1', 'u2'] });
    try {
      h.adapter.onMessage!(MSG({ from: { id: 'u1' }, msgId: 's1' }));
      h.adapter.onMessage!(MSG({ from: { id: 'u2' }, msgId: 's2' }));
      await new Promise((r) => setTimeout(r, 100));
      expect(h.svc.pairingOf('qqb-s1')?.status).toBe('pending');
      expect(h.svc.pairingOf('qqb-s2')?.status).toBe('pending');
      const conv = h.svc.pairingOf('qqb-s1')!.conversationId;
      expect(conv).toBe(h.svc.pairingOf('qqb-s2')!.conversationId);
      expect(h.svc.isReception(conv)).toBe(true);
      // 停用通道
      (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1', 'u2'], enabled: false, route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      // 零通道在场：判定会话仍在（职位与通道启停解耦）
      expect(h.svc.isReception(conv)).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect(h.svc.pairingOf('qqb-s1')?.status).toBe('expired');
      expect(h.svc.pairingOf('qqb-s2')?.status).toBe('expired');
    } finally { await h.dispose(); }
  });

  it('send_reply × 多通道：send_reply 只发到本源通道（不串到另一通道适配器）', async () => {
    const a1 = new FakeAdapter();
    const a2 = new FakeAdapter();
    const po = new FakePostOffice();
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fa: () => a1, fb: () => a2 } }); }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [
        { id: 'ca', adapter: 'fa', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
        { id: 'cb', adapter: 'fb', allowFrom: ['u2'], route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 },
      ],
    });
    try {
      a1.onMessage!(MSG({ channel: 'ca', from: { id: 'u1' }, msgId: 'r1' }));
      a2.onMessage!(MSG({ channel: 'cb', from: { id: 'u2' }, msgId: 'r2' }));
      await new Promise((r) => setTimeout(r, 100));
      // send_reply 到 ca 的条目 → 只进 a1
      const res1 = await svc.replyToSource('cab-r1', '进度 A');
      expect(res1.ok).toBe(true);
      expect(a1.sent).toEqual([{ to: 'u1', text: '进度 A', msgRef: 'r1' }]);
      expect(a2.sent).toHaveLength(0); // 不串
      // send_reply 到 cb 的条目 → 只进 a2
      await svc.replyToSource('cbb-r2', '进度 B');
      expect(a2.sent).toEqual([{ to: 'u2', text: '进度 B', msgRef: 'r2' }]);
      expect(a1.sent).toHaveLength(1); // 未被污染
      // notify 指定通道也按通道走
      await svc.notifySend({ text: '通知 A', channel: 'ca', openid: 'u1' });
      expect(a1.sent).toHaveLength(2);
      expect(a2.sent).toHaveLength(1);
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});
describe('持久化与诊断面', () => {
  it('配对表落盘：重启后配对仍可查（跨填 shell 重启）', async () => {
    const h1 = await boot();
    h1.adapter.onMessage!(MSG());
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(path.join(ROOT, 'meta', 'inbound-pairings.json'))).toBe(true);
    await h1.dispose();
    const h2 = await boot();
    try {
      expect(h2.svc.pairingOf('qqb-m-1')?.status).toBe('pending');
    } finally { await h2.dispose(); }
  });

  it('判定会话 uuid 稳定（持久化；跨重启同值）', async () => {
    const h1 = await boot();
    const conv1 = h1.svc.status()[0]?.receptionConversationId;
    await h1.dispose();
    const h2 = await boot();
    try {
      expect(h2.svc.status()[0]?.receptionConversationId).toBe(conv1);
    } finally { await h2.dispose(); }
  });

  it('sendDirect：运营者直发不经判定 run', async () => {
    const h = await boot();
    try {
      const res = await h.svc.sendDirect('qq', 'u1', '直发消息');
      expect(res.ok).toBe(true);
      expect(h.adapter.sent).toEqual([{ to: 'u1', text: '直发消息' }]);
    } finally { await h.dispose(); }
  });
});

describe('前台会话契约', () => {
  it('判定 Agent 校验只校存在性：高权 Agent 通过、不存在的 Agent 拒（原判据①②随 tools 键退役，cr-2169）', () => {
    writeAgentConfig(ROOT, { id: 'admin7', model: 'mock', rows: { include: ['fs-tools', 'shell-tools', 'run-code'] } });
    expect(receptionAgentProblem(ROOT, 'admin7')).toBeUndefined();
    expect(receptionAgentProblem(ROOT, 'nobody')).toContain('不存在');
  });

  it('高权判定 Agent（行集含工作类行）→ 通道照启（工具面系统固化，无需任何配置）', async () => {
    writeAgentConfig(ROOT, { id: 'boss', model: 'mock', rows: { include: ['fs-tools', 'shell-tools'] } });
    const adapter = new FakeAdapter();
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => adapter } }); }
    });
    await Promise.all([f1, f2]);
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'boss' },
        channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'],
          route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 }],
      });
      expect(adapter.started).toBe(true);
      expect((ctx.get('inbound') as InboundService).status()).toHaveLength(1);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('判定会话铸造 → 重定向表条目 + 首投信封 meta.tools 固化（缺省 12 工具含 load_skill/session_digest）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const tableFile = path.join(ROOT, 'meta', 'session-redirects.json');
      expect(fs.existsSync(tableFile)).toBe(true);
      const table = JSON.parse(fs.readFileSync(tableFile, 'utf8')) as Record<string, { session: string }>;
      const uuids = Object.keys(table);
      expect(uuids).toHaveLength(1);
      expect(table[uuids[0]].session).toBe('reception/sessions/' + uuids[0]);
      const env = h.po.dispatched[0] as { uuid: string; payload: { meta: Record<string, unknown> } };
      expect(env.uuid).toBe(uuids[0]);
      // load_skill 在场——工作区手册技能目录注入后，正文经它加载
      // 判定者读面（历史/检索/状态/侦察）+ 记忆写入
      // session_digest 在场——归档整理轮提交面（守卫仍在 archive 行）
      expect(env.payload.meta.tools).toEqual([
        'dispatch_task', 'list_conversations', 'send_reply', 'load_skill',
        'read_conversation', 'search_history', 'dispatch_status', 'probe_path',
        'memory_write', 'memory_grep', 'session_digest', 'resolve_alert', // 告警闭卷口 resolve_alert 进缺省面；notify 不在缺省面
      ]);
      // toolsOverride——配置即快照（否则能力面更新到不了存量会话）
      expect(env.payload.meta.toolsOverride).toBe(true);
    } finally { await h.dispose(); }
  });

  it('全局块 tools 键已退役：在场即忽略，首投 meta.tools 恒为系统清单（cr-2169）', async () => {
    const h = await boot({ reception: { tools: ['dispatch_task', 'list_conversations'] } });

    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const env = h.po.dispatched[0] as { payload: { meta: Record<string, unknown> } };
      expect(env.payload.meta.tools).toEqual([...DEFAULT_RECEPTION_TOOLS]);
    } finally { await h.dispose(); }
  });

  it('系统工具面清单：含 session_digest / resolve_alert，不含 notify 与任何执行面工具（安全不变量）', () => {
    expect(DEFAULT_RECEPTION_TOOLS).toContain('session_digest');
    expect(DEFAULT_RECEPTION_TOOLS).toContain('resolve_alert'); // 告警闭卷口进清单
    expect(DEFAULT_RECEPTION_TOOLS).not.toContain('notify'); // notify 不在清单
    expect(DEFAULT_RECEPTION_TOOLS.filter((t) => t === 'session_digest')).toHaveLength(1);
    // 执行面一律不进判定会话：IM 消息是外部输入，判定者一旦具备执行面，注入攻击的成功面
    // 就从「消息投错会话」升级为「代码执行」（原低权判据的 WORK_ROWS 面随 cr-2169 退役，
    // 不变量改由本清单自身守住）
    for (const t of ['run_code', 'read', 'write', 'edit', 'pwsh', 'bash', 'spawn_subagent', 'browser', 'computer', 'web_search', 'mcp']) {
      expect(DEFAULT_RECEPTION_TOOLS).not.toContain(t);
    }
  });
});

describe('双端账本（通道端通信账）', () => {
  it('判定会话铸造 → 重定向表双条目（session + delegation 同键 reception 域）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 80));
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), 'utf8')) as Record<string, { session: string; delegation: string }>
      const uuids = Object.keys(table);
      expect(uuids).toHaveLength(1);
      expect(table[uuids[0]].session).toBe('reception/sessions/' + uuids[0]);
      expect(table[uuids[0]].delegation).toBe('reception/delegations/' + uuids[0]);
      // 通信账入向开卷（通道端卷宗有用户消息行）
      const dfile = path.join(ROOT, 'reception', 'delegations', uuids[0], 'messages.jsonl');
      expect(fs.existsSync(dfile)).toBe(true);
      const lines = fs.readFileSync(dfile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines[0].type).toBe('session-header');
      // 结构化形态——content 纯原文 + payload.direction
      expect(lines[1].content).toBe('你好');
      expect(lines[1].payload.direction).toBe('in');
      expect(lines[1].delivered).toBe(true);
    } finally { await h.dispose(); }
  });

  it('出向回执入账（send_reply 经通道发出 → delegation 卷出向行）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 80));
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), 'utf8')) as Record<string, string | { session: string }>;
      const uuid = Object.keys(table)[0];
      const rec = h.svc.pairings().find((r) => r.conversationId === uuid);
      expect(rec).toBeDefined();
      const res = await h.svc.replyToSource(rec!.requestId, '处理进展：已完成一半');
      expect(res.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 80));
      const dfile = path.join(ROOT, 'reception', 'delegations', uuid, 'messages.jsonl');
      const lines = fs.readFileSync(dfile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const out = lines.find((l) => l.payload?.direction === 'out');
      expect(out).toBeDefined();
      expect(out.content).toContain('处理进展');
      expect(out.payload.direction).toBe('out');
    } finally { await h.dispose(); }
  });
});

describe('升级路径：存量单端重定向表补 delegation 条目', () => {
  it('reception-convs.json 有旧 uuid + 表只有 session → 通道启动后表补 delegation', async () => {
    // 造存量态：单端重定向表的数据
    const uuid = '01a20000-0000-7000-8000-0000000000aa';
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-reception.json'), JSON.stringify({ qq: uuid }));
    fs.writeFileSync(path.join(ROOT, 'meta', 'session-redirects.json'),
      JSON.stringify({ [uuid]: { session: 'reception/sessions/' + uuid } }));
    const h = await boot();
    try {
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), 'utf8')) as Record<string, { session?: string; delegation?: string }>;
      expect(table[uuid]?.session).toBe('reception/sessions/' + uuid);
      expect(table[uuid]?.delegation).toBe('reception/delegations/' + uuid);
    } finally { await h.dispose(); }
  });
});

describe('回到前台（分派 = 事件信封，回程归 run-end 订阅面）', () => {
  it('dispatch_task new：事件信封（origin=inbound、无 sender / replyTo / replyConversation）投新 uuid；worker 收束经订阅面直发用户', async () => {
    const h = await boot(); // boot 缺省 digestMode:'off'——直发档
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 80));
      const judgeConv = (h.po.dispatched[0] as { uuid: string }).uuid;
      const svc = h.svc as unknown as {
        dispatchNew(input: { inboundRequestId: string; targetAgent: string; text: string }): Promise<{ ok: boolean; result?: unknown; error?: string }>,
      };
      // 判定条目 = 首投的 pending（conversationId = 判定会话）
      const rec = h.svc.pairings().find((r) => r.conversationId === judgeConv);
      expect(rec).toBeDefined();
      const res = await svc.dispatchNew({ inboundRequestId: rec!.requestId, targetAgent: 'tester', text: '回前台测试' });
      expect(res.ok).toBe(true);
      const env = h.po.dispatched[1] as { to: string; origin: string; uuid: string; replyTo?: unknown; payload: { replyConversation?: unknown } };
      expect(env.to).toBe('tester');
      expect(isEventEnvelope(env)).toBe(true);
      expect(env.origin).toBe('inbound');
      expect(env.uuid).not.toBe(judgeConv);
      // 分派信封不带回程——回程一律归 inbound 行的 run/settled 订阅面
      expect(env.replyTo).toBeUndefined();
      expect(env.payload.replyConversation).toBeUndefined();
      // 回程经订阅面：worker 收束 → off 档直发用户（不靠 worker postReply 回投判定者）
      h.po.dispatched.length = 0;
      const out = res.result as { requestId: string; conversationId: string };
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'tester',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'tester', conversationId: out.conversationId, run: 'run-rf', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'tester',
        frame: { type: 'run/settled', data: { args: [{ agent: 'tester', conversationId: out.conversationId, run: 'run-rf', text: '回前台结果' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.some((s) => s.text.includes('回前台结果'))).toBe(true);
      expect(h.po.dispatched.filter((e) => String((e as { requestId?: string }).requestId).startsWith('inbound-digest-'))).toHaveLength(0); // off 档无通知层
    } finally { await h.dispose(); }
  });

  it('dispatch_task continue：同款事件信封（delivery 进本体字段）；目标 = 判定会话（自激）不投（上游闸拦截）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 80));
      const judgeConv = (h.po.dispatched[0] as { uuid: string }).uuid;
      const svc = h.svc as unknown as {
        dispatchContinue(input: { inboundRequestId: string; conversationId: string; text: string; delivery: 'steer' | 'queue' }): Promise<{ ok: boolean; result?: unknown; error?: string }>,
      };
      const rec = h.svc.pairings().find((r) => r.conversationId === judgeConv);
      // 已注册的会话键（admin~user 形态可反演 agent——continue 三闸的前置）
      fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
      const other = '01a99999-0000-7000-8000-0000000000cc';
      fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', other + '.json'), JSON.stringify({ id: other, agentId: 'tester', participants: ['tester'] }));
      const res = await svc.dispatchContinue({ inboundRequestId: rec!.requestId, conversationId: other, text: '续会话', delivery: 'queue' });
      if (!res.ok) throw new Error('dispatchContinue 被拒: ' + res.error);
      const env = h.po.dispatched[1] as { to: string; origin: string; delivery?: string; replyTo?: unknown; payload: { replyConversation?: unknown } };
      expect(env.to).toBe('tester');
      expect(isEventEnvelope(env)).toBe(true);
      expect(env.origin).toBe('inbound');
      expect(env.delivery).toBe('queue');
      expect(env.replyTo).toBeUndefined();
      expect(env.payload.replyConversation).toBeUndefined();
    } finally { await h.dispose(); }
  });
});

describe('steer 并入（无主即拒）', () => {
  it('目标会话无活跃 pending 时 steer → 拒并提示换 delivery=queue', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchContinue({
        inboundRequestId: 'qqb-m-1', conversationId: 'admin~user', text: '补充说明',
        delivery: 'steer',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('无活跃 pending');
      expect(res.error).toContain('delivery=queue');
    } finally { await h.dispose(); }
  });
});

describe('DSML 裸文本拦截', () => {
  it('终稿为 DSML 标记文本 → 不回发用户', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-dsml', meta: { inboundRequestId: 'qqb-m-1' } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-dsml', text: '\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="dispatch_task">' }] } },
      });
      await new Promise((r) => setTimeout(r, 60));
      expect(h.adapter.sent.length).toBe(0);
    } finally { await h.dispose(); }
  });

  it('send_reply 工具传 DSML 文本 → 拒', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const rec = h.svc.pairings().find((r) => r.status === 'pending');
      const res = await h.svc.replyToSource(rec!.requestId, '<｜｜DSML｜｜ invoke name="send_reply">');
      expect(res.ok).toBe(false);
      expect(res.error).toContain('工具标记');
    } finally { await h.dispose(); }
  });
});

describe('分派工作区挂靠', () => {
  it('dispatchNew 带 workspaceId → session.register 载荷透传', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    // workspace 校验在服务层（模板/显式同一闸）——先登记工作区
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'), JSON.stringify([{ id: 'ws-main', name: '主工作区' }]), 'utf8');
    const regs: Array<Record<string, unknown>> = [];
    const ctx = new Context();
    const adapter = new FakeAdapter();
    const po = new FakePostOffice();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } },
        });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], workspaceMenu: ['ws-main'], route: { allowedTargets: '*' } }],
    });
    try {
      adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '干活', workspaceId: 'ws-main' });
      expect(res.ok).toBe(true);
      expect(regs.some((r) => r.workspaceId === 'ws-main')).toBe(true);
      // 不带：载荷无键
      const res2 = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '再干' });
      expect(res2.ok).toBe(true);
      const uuid2 = (res2.result as { conversationId: string }).conversationId;
      const reg2 = regs.find((r) => r.id === uuid2);
      expect(reg2).toBeDefined();
      expect(reg2!.workspaceId).toBeUndefined();
      // 回执回显：带 → 回显 workspaceId；不带 → null + 落点
      // 警示（防「派活落 Agent 专用空间」静默错位）
      const out1 = res.result as { workspaceId?: string | null; workspaceNote?: string };
      expect(out1.workspaceId).toBe('ws-main');
      expect(out1.workspaceNote).toBeUndefined();
      const out2 = res2.result as { workspaceId?: string | null; workspaceNote?: string };
      expect(out2.workspaceId).toBeNull();
      expect(out2.workspaceNote).toContain('未挂工作区');
    } finally {
      await f2.dispose();
      await f1.dispose();
    }
  });
});

describe('模板 model 物化（模板级模型选择）', () => {
  /** 模型池桩（config.json llmProviders 同形；$ 前缀 = 池内部键，不算连接） */
  const POOL = {
    'zai-coding-cn': { base_url: 'https://zai', defaultModel: 'glm-5.4', models: ['glm-5.4', 'glm-4.5'] },
    deepseek: { base_url: 'https://ds', defaultModel: 'deepseek-flash', models: [{ model: 'deepseek-flash' }] },
    bare: { base_url: 'https://bare', defaultModel: 'solo-1' }, // 无发现清单
    $internal: { note: 'not-a-connection' },
  };
  const bootPool = async (templates: Record<string, Record<string, unknown>>, pool: unknown = POOL): Promise<Harness> => {
    const h = await boot({ route: { allowedTargets: '*', templates } });
    (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('llmProviders', pool);
    h.adapter.onMessage!(MSG());
    await new Promise((r) => setTimeout(r, 50));
    return h;
  };
  const metaOf = (h: Harness): Record<string, unknown> =>
    (h.po.dispatched.at(-1) as { payload: { meta: Record<string, unknown> } }).payload.meta;

  it('模板带 model → 派活信封 meta.model + 回执回显；只读面投影 model；不带模板无键', async () => {
    const h = await bootPool({ payg: { model: 'deepseek@deepseek-flash', approval: 'allow-sandbox' } });
    try {
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'payg' });
      expect(res.ok).toBe(true);
      expect(metaOf(h).model).toBe('deepseek@deepseek-flash');
      expect(metaOf(h).approval).toBe('allow-sandbox');
      const out = res.result as Record<string, unknown>;
      expect(out.model).toBe('deepseek@deepseek-flash');
      expect(out.templateApplied).toEqual(['approval', 'model']);
      expect(h.svc.templatesOf('qqb-m-1')).toEqual([
        { id: 'payg', approval: 'allow-sandbox', model: 'deepseek@deepseek-flash' },
      ]);
      const plain = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'y' });
      expect(plain.ok).toBe(true);
      expect(metaOf(h).model).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('model 引用的连接不在模型池 → fail-closed 零投递；problem 进只读面；$ 内部键不算连接', async () => {
    const h = await bootPool({ bad: { model: 'ghost@glm-5.4' } });
    try {
      const before = h.po.dispatched.length;
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'bad' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('连接不在模型池：ghost');
      expect(res.error).toContain('可用连接：zai-coding-cn / deepseek / bare');
      expect(res.error).toContain('fail-closed');
      expect(h.po.dispatched.length).toBe(before);
      expect(h.svc.templatesOf('qqb-m-1')).toEqual([
        { id: 'bad', model: 'ghost@glm-5.4', problem: expect.stringContaining('连接不在模型池') },
      ]);
    } finally { await h.dispose(); }
  });

  it('模型不在连接清单 → fail-closed；连接清单为空（未做发现）则不判', async () => {
    const h = await bootPool({ off: { model: 'deepseek@nope-9' }, fresh: { model: 'bare@solo-2' } });
    try {
      const before = h.po.dispatched.length;
      const off = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'off' });
      expect(off.ok).toBe(false);
      expect(off.error).toContain('模型 nope-9 不在连接 deepseek 的清单内');
      expect(h.po.dispatched.length).toBe(before);
      const fresh = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'y', templateId: 'fresh' });
      expect(fresh.ok).toBe(true);
      expect(metaOf(h).model).toBe('bare@solo-2');
    } finally { await h.dispose(); }
  });

  it('裸模型名：被某连接清单收录 → 放行；未收录 → fail-closed；全部清单为空 → 不判', async () => {
    const h = await bootPool({ ok: { model: 'glm-4.5' }, lost: { model: 'nope-9' } });
    try {
      const lost = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'lost' });
      expect(lost.ok).toBe(false);
      expect(lost.error).toContain('裸模型名不在任何连接的模型清单内');
      const ok = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'y', templateId: 'ok' });
      expect(ok.ok).toBe(true);
      expect(metaOf(h).model).toBe('glm-4.5');
    } finally { await h.dispose(); }
    const h2 = await bootPool({ any: { model: 'whatever-1' } }, { only: { base_url: 'https://o', defaultModel: 'a-1' } });
    try {
      const res = await h2.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'z', templateId: 'any' });
      expect(res.ok).toBe(true);
      expect(metaOf(h2).model).toBe('whatever-1');
    } finally { await h2.dispose(); }
  });
});

describe('模板 approval 物化（发信端 meta）', () => {
  it('模板带 approval → 信封 meta.approval；模板无 approval/不带模板 → 无键', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const adapter = new FakeAdapter();
    const po = new FakePostOffice();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
          desk: { async handle() { return { ok: true }; } } });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: RECEPTION,
      channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'],
        route: { allowedTargets: '*', templates: { dev: { approval: 'allow-sandbox' }, noappr: {} } }, mergeWindowMs: 0 }],
    });
    try {
      adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'dev' });
      expect(res.ok).toBe(true);
      const env = po.dispatched.at(-1) as { payload: { meta?: Record<string, unknown> } };
      expect(env.payload.meta?.approval).toBe('allow-sandbox');
      expect(env.payload.meta?.dispatchTemplate).toBe('dev');
      expect(env.payload.meta?.deliverable).toEqual({ kind: 'result', via: 'submit' }); // worker 会话的投递契约随首信封
      expect(env.payload.meta?.submit).toBeUndefined();
      const res2 = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'y', templateId: 'noappr' });
      expect(res2.ok).toBe(true);
      const env2 = po.dispatched.at(-1) as { payload: { meta?: Record<string, unknown> } };
      expect(env2.payload.meta?.approval).toBeUndefined();
      const res3 = await svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'z' });
      expect(res3.ok).toBe(true);
      const env3 = po.dispatched.at(-1) as { payload: { meta?: Record<string, unknown> } };
      expect(env3.payload.meta?.approval).toBeUndefined();
    } finally {
      await f2.dispose();
      await f1.dispose();
    }
  });
});

describe('路由模板完整派活契约', () => {
  const seedWorkspaces = (list: Array<{ id: string; name?: string }>) => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'), JSON.stringify(list), 'utf8');
  };
  const seedAgent = (id: string) => fs.mkdirSync(path.join(ROOT, 'agents', id), { recursive: true });

  it('模板补缺：workspace/agent/digest/outputLimit 全生效 + 回执标来源', async () => {
    seedWorkspaces([{ id: 'ws-main', name: '主工作区' }]);
    seedAgent('worker');
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { dev: { workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800 } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', text: '干活', templateId: 'dev' });
      expect(res.ok).toBe(true);
      const out = res.result as Record<string, unknown>;
      expect(out.agentId).toBe('worker');
      expect(out.workspaceId).toBe('ws-main');
      expect(out.digest).toBe(true);
      expect(out.outputLimit).toBe(800);
      expect(out.templateApplied).toEqual(['workspace', 'agent', 'digest', 'outputLimit']);
      const env = h.po.dispatched.at(-1) as { to: string; payload: { text: string; meta: Record<string, unknown> } };
      expect(env.to).toBe('worker');
      expect(textOf(env)).toContain('【输出约束】终稿 ≤ 800 字');
      expect(textOf(env)).toContain('【交付契约】'); // 交付契约指令随派活正文（冻结前缀吞 GUIDELINES_SUBMIT）
      expect(env.payload.meta.workspaceId).toBe('ws-main');
      expect(env.payload.meta.outputLimit).toBe(800);
      expect(h.svc.pairingOf(out.requestId as string)?.digest).toBe(true);
    } finally { await h.dispose(); }
  });

  it('显式参数优先：agent/workspace/digest/outputLimit 均可覆盖模板', async () => {
    seedWorkspaces([{ id: 'ws-main' }, { id: 'ws-other' }]);
    seedAgent('worker');
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { dev: { workspace: 'ws-main', agent: 'worker', digest: true, outputLimit: 800 } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({
        inboundRequestId: 'qqb-m-1', targetAgent: 'admin', text: '干活', templateId: 'dev',
        workspaceId: 'ws-other', digest: false, outputLimit: 200,
      });
      expect(res.ok).toBe(true);
      const out = res.result as Record<string, unknown>;
      expect(out.agentId).toBe('admin');
      expect(out.workspaceId).toBe('ws-other');
      expect(out.digest).toBe(false);
      expect(out.outputLimit).toBe(200);
      expect(out.templateApplied).toBeUndefined();
      const env = h.po.dispatched.at(-1) as { payload: { text: string } };
      expect(textOf(env)).toContain('【输出约束】终稿 ≤ 200 字');
    } finally { await h.dispose(); }
  });

  it('模板 workspace 不在可用清单 → fail-closed 拒绝，零投递', async () => {
    seedWorkspaces([{ id: 'ws-main' }]);
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { bad: { workspace: 'ghost-ws' } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const before = h.po.dispatched.length;
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'bad' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('workspace 不在可用工作区清单内');
      expect(res.error).toContain('fail-closed');
      expect(h.po.dispatched.length).toBe(before);
    } finally { await h.dispose(); }
  });

  it('模板 agent 不存在 → fail-closed 拒绝（不凭模板开盲会话）', async () => {
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { bad: { agent: 'ghost-agent' } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', text: 'x', templateId: 'bad' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('agent 不存在');
      expect(res.error).toContain('fail-closed');
    } finally { await h.dispose(); }
  });

  it('模板 approval 非法档位名 → fail-closed（不被 indexOf(-1) 静默放行）', async () => {
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { bad: { approval: 'full-access' } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'bad' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('approval=full-access 非法');
      expect(res.error).toContain('allow-full');
    } finally { await h.dispose(); }
  });

  it('模板未实现字段/拼写错误字段 → fail-closed（不静默失效）', async () => {
    const h = await boot({ route: {
      allowedTargets: '*', maxApprovalTier: 'allow-sandbox',
      templates: { legacy: { tools: ['fs-tools'] }, typo: { workspcae: 'ws-main' } },
    } });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const legacy = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'legacy' });
      expect(legacy.ok).toBe(false);
      expect(legacy.error).toContain('未实现字段');
      const typo = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', templateId: 'typo' });
      expect(typo.ok).toBe(false);
      expect(typo.error).toContain('未知字段');
    } finally { await h.dispose(); }
  });

  it('显式 outputLimit 非法 → fail-closed', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: 'x', outputLimit: 0 });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('outputLimit 非法');
    } finally { await h.dispose(); }
  });
});

describe('通知在飞态：层1派生 + 层2登记', () => {
  it('通知投出后「重启」→ 在飞集合与计时锚从盘面恢复（durable——原内存 Map 清零即丢）', async () => {
    const h = await boot({ digestMode: 'always' });
    let out: { requestId: string; conversationId: string };
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理' });
      out = res.result as { requestId: string; conversationId: string };
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-r', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-r', text: '结果' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 通知已投出 → notifiedAt 落行（在飞成立）
      expect(h.svc.pairingOf(out.requestId)?.notifiedAt).toBeDefined();
      expect(h.svc.pairingOf(out.requestId)?.text).toContain('结果');
    } finally { await h.dispose(); }
    // 「重启」：同数据根重铸服务（内存全清）——在飞集合须从盘面恢复
    const h2 = await boot({ digestMode: 'always' });
    try {
      const rec = h2.svc.pairingOf(out.requestId);
      expect(rec?.notifiedAt).toBeDefined(); // 计时锚不丢——两级超时跨重启继续
      // 跨重启超时兜底：拨回 11 分钟 → sweep 一级升级仍可达
      const real = (h2.svc as unknown as { table: { records: Map<string, { notifiedAt?: number }> } }).table.records;
      for (const [k, v] of real) { if (k === out.requestId) { v.notifiedAt = Date.now() - 11 * 60_000; real.set(k, v); } }
      (h2.svc as unknown as { sweepDigesting(): void }).sweepDigesting();
      await new Promise((r) => setTimeout(r, 80));
      const escEnv = h2.po.dispatched.find((e) => String(textOf(e)).includes('超时升级'));
      expect(escEnv).toBeDefined();
    } finally { await h2.dispose(); }
  });

  it('跨条目不复制：通知 run 收束只收口自己那条——同判定会话另一条在飞不动', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      // 两条分派（同用户、不同 requestId）
      const r1 = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '任务A' });
      const o1 = r1.result as { requestId: string; conversationId: string };
      const r2 = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '任务B' });
      const o2 = r2.result as { requestId: string; conversationId: string };
      // 两个 worker 都收束 → 两条通知在飞
      for (const o of [o1, o2]) {
        h.ctx.emit('post-office/frame-projected', {
          agentId: 'worker',
          frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: o.conversationId, run: 'run-' + o.requestId.slice(-4), meta: { inboundRequestId: o.requestId } }] } },
        });
        h.ctx.emit('post-office/frame-projected', {
          agentId: 'worker',
          frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: o.conversationId, run: 'run-' + o.requestId.slice(-4), text: o.requestId + ' 结果' }] } },
        });
      }
      await new Promise((r) => setTimeout(r, 80));
      // 通知 run 只对 o1 直答回答（run-started 回记 notifiedRun 后收束）
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(notifyEnv).toBeDefined();
      const notifConv = (notifyEnv as { uuid?: string }).uuid;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-notif-1', meta: { inboundRequestId: o1.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-notif-1', text: '只属于任务A的直答' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 只一条出向——不按 conv 广播（同 conv 多条目会发 N 条）
      expect(h.adapter.sent.length).toBe(1);
      expect(h.adapter.sent[0]!.text).toContain('只属于任务A的直答');
      // o1 收口、o2 仍在飞（通知未收口）
      expect(h.svc.pairingOf(o1.requestId)?.status).toBe('sent');
      expect(h.svc.pairingOf(o1.requestId)?.notifiedAt).toBeUndefined();
      expect(h.svc.pairingOf(o2.requestId)?.notifiedAt).toBeDefined();
    } finally { await h.dispose(); }
  });
});

describe('升级 run 终稿不走直答兜底', () => {
  it('升级通知（meta.escalation）run 收束、判定者不回 → 零出向（终稿=判断结论非用户内容）', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理' });
      const out = res.result as { requestId: string; conversationId: string };
      // worker 收束 → 通知在飞
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-w1', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-w1', text: '结果' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.pairingOf(out.requestId)?.notifiedAt).toBeDefined();
      // 升级通知投出（等价 escalateDigest 的信封形态——带 meta.escalation）
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(notifyEnv).toBeDefined();
      const notifConv = (notifyEnv as { uuid?: string }).uuid;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-esc', meta: { inboundRequestId: out.requestId, escalation: true } }] } },
      });
      // 判定者分析后决定不回（终稿=分析结论）→ 收束
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-esc', text: '这条升级是误报，不需要重发' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 零出向（修前必红：终稿「这条升级是误报…」会直发用户）
      expect(h.adapter.sent.length).toBe(0);
      // 锚保留——两级超时第二轮照常兜底
      expect(h.svc.pairingOf(out.requestId)?.notifiedAt).toBeDefined();
      // 对照：普通通知 run 回记后收束 → 兜底出向（正路径不变）
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-esc2', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-esc2', text: '给用户的正常直答' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(1);
      expect(h.adapter.sent[0]!.text).toContain('给用户的正常直答');
    } finally { await h.dispose(); }
  });
});

describe('出向账逐片记账', () => {
  it('超长终稿 → 出向行 = 分片数（payload.part/parts/fullLength）', async () => {
    const h = await boot({ maxReplyChars: 10 });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-parts', meta: { inboundRequestId: 'qqb-m-1' } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run: 'run-parts', text: '0123456789abcdefghij' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(2); // 20 字 / 10 上限 = 2 片
      // 通道端账：出向行数 = 2（整段 1 行会失真）
      const dfile = path.join(ROOT, 'reception', 'delegations', conv, 'messages.jsonl');
      const lines = fs.readFileSync(dfile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const outs = lines.filter((l) => l.payload?.direction === 'out');
      expect(outs.length).toBe(2);
      expect(outs[0].payload.part).toBe(1);
      expect(outs[0].payload.parts).toBe(2);
      expect(outs[0].payload.fullLength).toBe(20);
      expect(outs[1].payload.part).toBe(2);
      expect(outs[1].content.length).toBeLessThanOrEqual(10);
    } finally { await h.dispose(); }
  });
});

describe('digest 摘要出口', () => {
  it('digest 分派 → 终稿不直发，投判定会话摘要请求 → send_reply 出向收口', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const originId = 'qqb-m-1';
      // digest 分派（fake po 记录 dispatched 信封）
      const res = await h.svc.dispatchNew({ inboundRequestId: originId, targetAgent: 'worker', text: '整理桌面文件', digest: true });
      expect(res.ok).toBe(true);
      const out = res.result as { requestId: string; conversationId: string };
      const uuidConv = out.conversationId;
      h.po.dispatched.length = 0;
      // worker 终稿（超长——正是 digest 场景）
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: uuidConv, run: 'run-long', meta: { inboundRequestId: out.requestId } }] } },
      });
      // run 绑定需要 meta.inboundRequestId = 分派 requestId——先取分派信封的
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: uuidConv, run: 'run-long', text: '超长报告 '.repeat(500) }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 用户不应直接收到终稿
      expect(h.adapter.sent.length).toBe(0);
      // 判定会话收到摘要请求（dispatch_task 信封 to=admin、正文带摘要指令）
      const digestEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(digestEnv).toBeDefined();
      const envText = String(textOf(digestEnv));
      expect(envText).toContain('摘要任务');
      expect(envText).toContain('超长报告');
      // 信封形态与判定投递同款：事件信封（无 sender，回程归订阅面）
      // + 工具面固化
      expect(isEventEnvelope(digestEnv)).toBe(true);
      expect((digestEnv as { payload?: { broadcast?: unknown } }).payload?.broadcast).toBeUndefined();
      const meta = (digestEnv as { payload?: { meta?: Record<string, unknown> } }).payload?.meta;
      expect(Array.isArray(meta?.tools)).toBe(true);
      expect(String(meta?.toolMode)).toBe('tc-base');
    } finally { await h.dispose(); }
  });

  it('通知超时（10 分钟未收 send_reply）→ 一级异常分析通知 → 二级 undelivered 补发（两级兜底）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理', digest: true });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-t', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-t', text: '结果全文在此' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(0); // digest：不直发
      // 伪造超时（锚在配对表 notifiedAt——拨表不拨内存 Map）
      const svc = h.svc as unknown as { sweepDigesting(): void };
      const backdateNotified = () => {
        const rec = h.svc.pairings().find((r) => r.requestId === out.requestId);
        expect(rec?.notifiedAt).toBeDefined();
        const dg = (h.svc as unknown as { table: { records?: Map<string, { notifiedAt?: number }> } }).table?.records;
        // 内部记录直改（pairingOf 返回快照副本——改盘面须经内部面）
        const direct = (h.svc as unknown as { table: { get2?: unknown; records: Map<string, { notifiedAt?: number }> } }).table.records as Map<string, { notifiedAt?: number }> | undefined;
        for (const r of direct ?? new Map<string, { notifiedAt?: number }>()) { /* 快照迭代 */ }
        const real = (h.svc as unknown as { table: { records: Map<string, { notifiedAt?: number }> } }).table.records;
        for (const [k, v] of real) { if (k === out.requestId) { v.notifiedAt = Date.now() - 11 * 60_000; real.set(k, v); } }
      };
      backdateNotified();
      svc.sweepDigesting();
      await new Promise((r) => setTimeout(r, 80));
      // 一级：异常分析通知投判定会话（不直发用户）
      expect(h.adapter.sent.length).toBe(0);
      const escEnv = h.po.dispatched.find((e) => String(textOf(e)).includes('超时升级'));
      expect(escEnv).toBeDefined();
      // 二级：再拨 11 分钟 + sweep → 条目转 undelivered（等用户下一条消息被动窗补发）
      backdateNotified();
      svc.sweepDigesting();
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(0); // 仍未直发——补发走 flushUndelivered
      const rec = h.svc.pairingOf(out.requestId);
      expect(rec?.undelivered?.text).toContain('结果全文在此');
      expect(rec?.undelivered?.error).toContain('两级超时');
    } finally { await h.dispose(); }
  });
});

describe('通知链路（digestMode 三档）', () => {
  it('always：普通分派收束 → 投结束通知（不携终稿全文）；send_reply 出向收口', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理桌面文件' });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-a', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-a', text: '超长报告 '.repeat(500) }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 用户不直收终稿
      expect(h.adapter.sent.length).toBe(0);
      // 判定会话收到结束通知：指令化正文、含 worker 会话 id、不含终稿全文
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(notifyEnv).toBeDefined();
      const envText = String(textOf(notifyEnv));
      expect(envText).toContain('结束通知');
      expect(envText).toContain(out.conversationId);
      expect(envText).toContain('read_conversation');
      expect(envText).not.toContain('超长报告');
      // 信封形态：事件信封 + 工具面固化（与判定投递同款）
      expect(isEventEnvelope(notifyEnv)).toBe(true);
      expect((notifyEnv as { payload?: { broadcast?: unknown } }).payload?.broadcast).toBeUndefined();
      const meta = (notifyEnv as { payload?: { meta?: Record<string, unknown> } }).payload?.meta;
      expect(String(meta?.toolMode)).toBe('tc-base');
      // send_reply 出向收口：判定者发摘要 → 用户收到 + 条目 sent
      const r2 = await h.svc.replyToSource(out.requestId, '已整理完成：桌面 23 个文件归入 4 类（报告/截图/安装包/临时）');
      expect(r2.ok).toBe(true);
      expect(h.adapter.sent.length).toBe(1);
      expect(h.svc.pairingOf(out.requestId)?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('结束通知的投递态走五态——有契约无提交 → 未调 submit 草稿提示；submission → 已显式提交 / 受阻提交；载体缺席 → 「无提交面」；无契约 → 不标注；脏值当缺席', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const CONTRACT = { kind: 'result', via: 'submit' };
      const settle = async (run: string, extra: Record<string, unknown>): Promise<string> => {
        const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '任务 ' + run });
        const out = res.result as { requestId: string; conversationId: string };
        h.po.dispatched.length = 0;
        h.ctx.emit('post-office/frame-projected', {
          agentId: 'worker',
          frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run, meta: { inboundRequestId: out.requestId } }] } },
        });
        h.ctx.emit('post-office/frame-projected', {
          agentId: 'worker',
          frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run, finish: 'completed', text: '结果', ...extra }] } },
        });
        await new Promise((r) => setTimeout(r, 80));
        const env = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
        return String(textOf(env));
      };
      expect(await settle('run-s1', { deliverable: CONTRACT })).toContain('未调 submit');
      const done = await settle('run-s2', { deliverable: CONTRACT, submission: { result: '结果', status: 'completed', via: 'submit' } });
      expect(done).toContain('（已显式提交）');
      expect(done).not.toContain('未调 submit');
      expect(await settle('run-s3', { deliverable: CONTRACT, submission: { result: '缺凭据', status: 'blocked' } })).toContain('（受阻提交');
      // 脏值提交当缺席：有契约 → 未调 submit（否则与「无契约」同形）
      expect(await settle('run-s4', { deliverable: CONTRACT, submission: 'garbage' })).toContain('未调 submit');
      // 载体缺席：目标未装 submit 行——不是 worker 没交（按能力行判会出 dispatch_task 假阳性）
      const absent = await settle('run-s5', { deliverable: { ...CONTRACT, carrierAbsent: true } });
      expect(absent).toContain('无提交面');
      expect(absent).not.toContain('未调 submit');
      // 无契约（帧不带 deliverable：续投到非 worker 会话 / 存量）→ 不读成「未调 submit」
      const none = await settle('run-s6', {});
      expect(none).toContain('【结束通知】');
      expect(none).not.toContain('未调 submit');
      expect(none).not.toContain('已显式提交');
    } finally { await h.dispose(); }
  });

  it('判定 run 已收束、pending 条目仍在（等 send_reply）时，结束通知 queue 而非 steer——否则注入会话上别的 run（真机：归档整理轮一步即收束）；判定 run 真在飞才 steer', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const recep = h.svc.status()[0]!.receptionConversationId;
      const judgeRun = 'run-j-' + Date.now();
      // 判定 run 起跑 + 收束（判定者已 dispatch_task，run 结束；pending 条目等 send_reply）
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: recep, run: judgeRun, meta: { inboundRequestId: 'qqb-m-1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: recep, run: judgeRun, text: '已派出', finish: 'completed' }] } } });
      // 第二条入站（判定 run 已收束后到达——judgeRuns 空）；判定者用它 dispatch_task
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '派个活' }));
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-2', targetAgent: 'worker', text: '任务' });
      expect(res.ok).toBe(true);
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'loop/run-started', data: { args: [{ conversationId: out.conversationId, run: 'run-w', meta: { inboundRequestId: out.requestId } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'run/settled', data: { args: [{ conversationId: out.conversationId, run: 'run-w', finish: 'completed', text: '结果', deliverable: { kind: 'result', via: 'submit' }, submission: { result: '结果', status: 'completed' } }] } } });
      await new Promise((r) => setTimeout(r, 80));
      const notice = h.po.dispatched.find((e) => String(textOf(e)).includes('【结束通知】')) as { delivery?: string } | undefined;
      expect(notice).toBeDefined();
      expect(notice!.delivery).toBe('queue'); // 无在飞判定 run → queue（空闲即起 run）
      // 对照：判定 run 在飞（started 未 settled）→ 同源 steer 并批。第三条入站驱动新判定 run
      h.adapter.onMessage!(MSG({ msgId: 'm-3', text: '第三条' }));
      await new Promise((r) => setTimeout(r, 60));
      const judgeRun2 = 'run-j2-' + Date.now();
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: recep, run: judgeRun2, meta: { inboundRequestId: 'qqb-m-3' } }] } } });
      const res2 = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-3', targetAgent: 'worker', text: '任务2' });
      expect(res2.ok).toBe(true);
      const out2 = res2.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'loop/run-started', data: { args: [{ conversationId: out2.conversationId, run: 'run-w2', meta: { inboundRequestId: out2.requestId } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'run/settled', data: { args: [{ conversationId: out2.conversationId, run: 'run-w2', finish: 'completed', text: '结果2' }] } } });
      await new Promise((r) => setTimeout(r, 80));
      const notice2 = h.po.dispatched.find((e) => String(textOf(e)).includes('【结束通知】')) as { delivery?: string } | undefined;
      expect(notice2).toBeDefined();
      expect(notice2!.delivery).toBe('steer');
    } finally { await h.dispose(); }
  });

  it('explicit：digest:true 走全文形态（旧语义保持）——通知含终稿原文', async () => {
    const h = await boot({ digestMode: 'explicit' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理', digest: true });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-e', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-e', text: '结果全文在此' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      const envText = String(textOf(notifyEnv));
      expect(envText).toContain('摘要任务');
      expect(envText).toContain('结果全文在此');
    } finally { await h.dispose(); }
  });

  it('off：digest:true 仍触发（判定者显式声明优先于模式档位）', async () => {
    const h = await boot({ digestMode: 'off' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理', digest: true });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-o', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-o', text: '结果' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // off 不拦显式 digest——仍投通知（explicit 形态）
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(notifyEnv).toBeDefined();
    } finally { await h.dispose(); }
  });

  it('通知 run 直答（不调 send_reply）→ 终稿兜底出向收口；分派信封无 replyConversation', async () => {
    const h = await boot({ digestMode: 'always' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理' });
      const out = res.result as { requestId: string; conversationId: string };
      // 分派信封不带 replyConversation（通知信封是唯一回程）
      const dispatchEnv = h.po.dispatched.find((e) => String((e as { requestId?: string }).requestId ?? '').startsWith('inbound-dispatch-'));
      expect((dispatchEnv as { payload?: { replyConversation?: unknown } }).payload?.replyConversation).toBeUndefined();
      h.po.dispatched.length = 0;
      // worker 收束 → 通知投判定会话
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-n', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-n', text: '结果全文' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(0); // 不直发
      // 判定会话通知 run 直答（不调 send_reply）。
      // 通知 run 先 run-started（meta.inboundRequestId 回记对账键）
      const notifyEnv = h.po.dispatched.find((e) => String((e as { requestId?: string }).requestId ?? '').startsWith('inbound-digest-'));
      expect(notifyEnv).toBeDefined();
      const notifConv = (notifyEnv as { uuid?: string }).uuid;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-notify', meta: { inboundRequestId: out.requestId } }] } },
      });
      // 收束（键匹配 notifiedRun=run-notify → 命中唯一条目收口出向）
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'admin',
        frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: notifConv, run: 'run-notify', text: '判定者直答的摘要' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      // 兜底出向：用户收到判定者直答终稿 + 条目收口（notifyAt 清、status sent）
      expect(h.adapter.sent.length).toBe(1);
      expect(h.adapter.sent[0]!.text).toContain('判定者直答的摘要');
      expect(h.svc.pairingOf(out.requestId)?.notifiedAt).toBeUndefined();
      expect(h.svc.pairingOf(out.requestId)?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('分派信封 = 事件信封——三档均无 sender / broadcast / replyTo / replyConversation', async () => {
    type Env = { requestId: string; origin?: string; sender?: unknown; replyTo?: unknown; payload: { broadcast?: unknown; replyConversation?: unknown } };
    const dispatchEnvsOf = (h: Awaited<ReturnType<typeof boot>>) =>
      h.po.dispatched.filter((e) => String((e as Env).requestId).startsWith('inbound-dispatch-')) as unknown as Env[];
    // 三档同形：分派是事件，回程一律归 run-end 订阅面
    for (const mode of ['always', 'off', 'explicit'] as const) {
      const h = await boot({ digestMode: mode });
      try {
        h.adapter.onMessage!(MSG());
        await new Promise((r) => setTimeout(r, 60));
        await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理', ...(mode === 'explicit' ? { digest: true } : {}) });
        if (mode !== 'explicit') {
          await h.svc.dispatchContinue({ inboundRequestId: 'qqb-m-1', conversationId: 'admin~user', text: '继续', delivery: 'queue' });
        }
        const envs = dispatchEnvsOf(h);
        expect(envs).toHaveLength(mode === 'explicit' ? 1 : 2);
        for (const env of envs) {
          expect(isEventEnvelope(env)).toBe(true); // 没有 sender——不是谁说的
          expect(env.origin).toBe('inbound');
          expect('sender' in env).toBe(false);
          expect(env.payload.broadcast).toBeUndefined(); // 事件信封不需要 broadcast 胶布
          expect(env.replyTo).toBeUndefined();
          expect(env.payload.replyConversation).toBeUndefined();
        }
      } finally { await h.dispose(); }
    }
  });

  it('off：普通分派收束直发（无通知层——旧行为）', async () => {
    const h = await boot({ digestMode: 'off' });
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '整理' });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-d', meta: { inboundRequestId: out.requestId } }] } },
      });
      h.ctx.emit('post-office/frame-projected', {
        agentId: 'worker',
        frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-d', text: '结果直发' }] } },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.length).toBe(1);
      const notifyEnv = h.po.dispatched.find((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-digest-'));
      expect(notifyEnv).toBeUndefined();
    } finally { await h.dispose(); }
  });
});

describe('附件出向（send_reply/notify 富媒体随发）', () => {
  it('send_reply 带 attachment：文本先发 + 富媒体跟发（同锚）；结果带 media 无错', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const r1 = await h.svc.replyToSource('qqb-m-1', '报告已生成，详见附件', { kind: 'file', url: 'https://example.com/report.md' });
      expect(r1.ok).toBe(true);
      expect((r1.result as { media?: unknown }).media).toBeUndefined();
      // 文本 + 富媒体都到达
      expect(h.adapter.sent.length).toBe(1);
      expect(h.adapter.sent[0]!.text).toContain('报告已生成');
      expect(h.adapter.media.length).toBe(1);
      expect(h.adapter.media[0]!.kind).toBe('file');
      expect(h.adapter.media[0]!.url).toBe('https://example.com/report.md');
    } finally { await h.dispose(); }
  });

  it('富媒体失败不回滚文本（fail-soft：结果带 media 错误说明）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      h.adapter.mediaRejectWith = 'upload 413 文件超限';
      const r1 = await h.svc.replyToSource('qqb-m-1', '正文照发', { kind: 'file', url: 'https://example.com/big.bin' });
      expect(r1.ok).toBe(true);
      expect((r1.result as { media?: unknown }).media).toContain('413');
      expect(h.adapter.sent.length).toBe(1); // 文本已达
    } finally { await h.dispose(); }
  });

  it('notify 带 attachment：主动消息 + 富媒体（无被动锚）', async () => {
    const h = await boot();
    try {
      const r1 = await h.svc.notifySend({ text: '定时任务完成', channel: 'qq', openid: 'u1', attachment: { kind: 'image', url: 'https://example.com/chart.png' } });
      expect(r1.ok).toBe(true);
      expect(h.adapter.sent.length).toBe(1);
      expect(h.adapter.sent[0]!.msgRef).toBeUndefined(); // notify 恒主动
      expect(h.adapter.media.length).toBe(1);
      expect(h.adapter.media[0]!.msgRef).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('send_reply 带本地附件 path：path/filename 原样交给适配器（不等同 url 通道）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const local = path.join(ROOT, 'files', 'admin', 'shot.png');
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, Buffer.from([1, 2, 3]));
      const r1 = await h.svc.replyToSource('qqb-m-1', '见截图', { kind: 'image', path: local, filename: 'shot.png' });
      expect(r1.ok).toBe(true);
      expect((r1.result as { media?: unknown }).media).toBeUndefined();
      expect(h.adapter.media).toHaveLength(1);
      expect(h.adapter.media[0]).toMatchObject({ kind: 'image', path: local, filename: 'shot.png' });
      expect(h.adapter.media[0]!.url).toBeUndefined();
    } finally { await h.dispose(); }
  });
});

describe('判定会话工作区挂靠（cr-2169：系统指定 <数据根>/reception-workspace，登记表自动补条目）', () => {
  function bootWithRegs(regs: Array<Record<string, unknown>>) {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const adapter = new FakeAdapter();
    const po = new FakePostOffice();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => adapter },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } } });
      }
    });
    return { ctx, adapter, svc: () => ctx.get('inbound') as InboundService,
      start: async () => { await Promise.all([f1, f2]); }, dispose: async () => { await f2.dispose(); await f1.dispose(); } };
  }
  const setInbound = (ctx: Context) => (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
    reception: { ...RECEPTION },
    channels: [{ id: 'qq', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*' } }],
  });

  it('职位就绪 → 目录物化 + 登记表补固定 id 条目 + session.register 带 workspaceId（幂等）', async () => {
    const regs: Array<Record<string, unknown>> = [];
    const h = bootWithRegs(regs);
    await h.start();
    try {
      setInbound(h.ctx);
      const dir = receptionWorkspaceDir(ROOT);
      expect(fs.existsSync(dir)).toBe(true);
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'workspaces.json'), 'utf8')) as Array<Record<string, unknown>>;
      expect(table).toEqual([expect.objectContaining({ id: RECEPTION_WORKSPACE_ID, name: 'reception-workspace', path: dir })]);
      // 零消息依赖：职位就绪即铸造 + 登记（与通道启停解耦）
      const reg = regs.find((r) => r.workspaceId === RECEPTION_WORKSPACE_ID);
      expect(reg).toBeDefined();
      expect(reg!.agentId).toBe('admin');
      expect(reg!.origin).toBe('agent:inbound-global');
      expect(reg!.id).toBe(h.svc().status()[0]!.receptionConversationId);
      // 配置再变（热更）→ 登记表仍是那一条（在场不重登、不覆写）
      setInbound(h.ctx);
      expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'workspaces.json'), 'utf8'))).toHaveLength(1);
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 120));
      // 进程内去重：消息投递不发 session.register（受理方零负担）
      regs.length = 0;
      h.adapter.onMessage!(MSG({ msgId: 'm-2' }));
      await new Promise((r) => setTimeout(r, 120));
      expect(regs.filter((r) => r.workspaceId === RECEPTION_WORKSPACE_ID).length).toBe(0);
    } finally { await h.dispose(); }
  });

  it('在场条目不覆写：运营者已登记同 id（改名 / 改路径）→ 原样沿用，只物化其目录', async () => {
    const regs: Array<Record<string, unknown>> = [];
    const custom = path.join(ROOT, 'handbook-elsewhere');
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'), JSON.stringify([
      { id: RECEPTION_WORKSPACE_ID, name: '前台手册', path: custom, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]), 'utf8');
    const h = bootWithRegs(regs);
    await h.start();
    try {
      setInbound(h.ctx);
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'workspaces.json'), 'utf8')) as Array<Record<string, unknown>>;
      expect(table).toHaveLength(1);
      expect(table[0]).toMatchObject({ id: RECEPTION_WORKSPACE_ID, name: '前台手册', path: custom, updatedAt: '2026-01-01T00:00:00.000Z' });
      expect(fs.existsSync(custom)).toBe(true);
      expect(fs.existsSync(receptionWorkspaceDir(ROOT))).toBe(false); // 不另造系统目录
      expect(regs.find((r) => r.origin === 'agent:inbound-global')!.workspaceId).toBe(RECEPTION_WORKSPACE_ID);
    } finally { await h.dispose(); }
  });
});

describe('判定会话键形迁移（meta/inbound-reception.json）', () => {
  function bootWithFile(file: unknown, regs: Array<Record<string, unknown>>): Promise<{ svc: InboundService; dispose(): Promise<void> }> {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-reception.json'), JSON.stringify(file), 'utf8');
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter() },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } } });
      }
    });
    return Promise.all([f1, f2]).then(() => {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq2', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*' } }],
      });
      return { svc: ctx.get('inbound') as InboundService, async dispose() { await f2.dispose(); await f1.dispose(); } };
    });
  }
  const readBack = (): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'inbound-reception.json'), 'utf8'));

  it('旧 map 形恰一条 → 采用为全局 uuid（零迁移；不另铸、不改写盘面）', async () => {
    const legacyUuid = '01a00000-0000-7000-8000-000000000001';
    const regs: Array<Record<string, unknown>> = [];
    const h = await bootWithFile({ qq2: legacyUuid }, regs);
    try {
      expect(h.svc.status()[0]!.receptionConversationId).toBe(legacyUuid);
      expect(h.svc.isReception(legacyUuid)).toBe(true);
      expect(regs.find((r) => r.id === legacyUuid)).toMatchObject({ agentId: 'admin', origin: 'agent:inbound-global', rebind: true });
      expect(regs.filter((r) => r.origin === 'agent:inbound-global')).toHaveLength(1);
      // 盘面不改写（旧 map 形原样——下次启动仍恰一条 → 继续 adopts）
      expect(readBack()).toEqual({ qq2: legacyUuid });
      // 重定向表存量 uuid 补 delegation 条目（升级路径）
      const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), 'utf8')) as Record<string, { session: string; delegation: string }>;
      expect(table[legacyUuid]).toEqual({ session: 'reception/sessions/' + legacyUuid, delegation: 'reception/delegations/' + legacyUuid });
    } finally { await h.dispose(); }
  });

  it('旧 map 形多条 → warn 列出全部 + 铸新（旧会话不删，留作历史）', async () => {
    const a = '01a00000-0000-7000-8000-00000000000a';
    const b = '01a00000-0000-7000-8000-00000000000b';
    const warns: string[] = [];
    const regs: Array<Record<string, unknown>> = [];
    const ctx = new Context();
    vi.spyOn(ctx.logger, 'warn').mockImplementation((m: string) => { warns.push(m); });
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-reception.json'), JSON.stringify({ qqGone: a, qqOther: b }), 'utf8');
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter() },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } } });
      }
    });
    await Promise.all([f1, f2]);
    try {
      const w = warns.find((s) => s.includes('旧 map 形') && s.includes('2 条判定会话'));
      expect(w).toBeDefined();
      expect(w).toContain('qqGone=' + a);
      expect(w).toContain('qqOther=' + b);
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: RECEPTION,
        channels: [{ id: 'qq2', adapter: 'fake', allowFrom: ['u1'], route: { allowedTargets: '*' } }],
      });
      const svc = ctx.get('inbound') as InboundService;
      const fresh = svc.status()[0]!.receptionConversationId as string;
      expect(fresh).not.toBe(a);
      expect(fresh).not.toBe(b);
      expect(svc.isReception(a)).toBe(false); // 旧会话 = 历史会话，不是判定会话
      expect(svc.isReception(fresh)).toBe(true);
      // 盘面改写为新单值形；只登记新会话（旧的留作历史，不碰）
      expect(readBack()).toEqual({ reception: fresh });
      expect(regs.map((r) => r.id)).toEqual([fresh]);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('零通道在场（全局块在、channels 空）→ 判定会话仍铸造 + 登记 + 重定向表（运营者可从 WebUI 进去说话）', async () => {
    const regs: Array<Record<string, unknown>> = [];
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, { dataRoot: ROOT, adapterFactories: { fake: () => new FakeAdapter() },
          desk: { async handle(frame) { regs.push(frame.payload as Record<string, unknown>); return { ok: true }; } } });
      }
    });
    await Promise.all([f1, f2]);
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [] });
      const svc = ctx.get('inbound') as InboundService;
      expect(svc.status()).toHaveLength(0);
      fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
      const conv = (readBack() as { reception: string }).reception;
      expect(conv).toMatch(/^[0-9a-f-]{36}$/);
      expect(svc.isReception(conv)).toBe(true);
      expect(svc.isWebuiReception(conv)).toBe(false); // webui 通道缺席 → 发言不经入站链（直投 run）
      expect(regs.map((r) => r.id)).toEqual([conv]);
      expect(regs[0]).toMatchObject({ agentId: 'admin', origin: 'agent:inbound-global', participants: ['admin'] });
      expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), 'utf8'))).toHaveProperty(conv);
      // inbound/tickets 索引面：reception 恒 ≤ 1 条、channels 空
      const r = await (svc as unknown as { ticketsRpc(p: unknown): Promise<Record<string, unknown>> }).ticketsRpc({});
      expect(r.reception).toEqual([{ key: 'global', conversationId: conv, agentId: 'admin' }]);
      expect(r.channels).toEqual([]);
    } finally { await f2.dispose(); await f1.dispose(); }
  });
});

describe('入站幂等（内容指纹兜底）', () => {
  it('msgId 缺席 → 同文本窗内只登记一次；异文本照常登记', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: '', text: '同一句话' }));
      await new Promise((r) => setTimeout(r, 60));
      const before = h.svc.pairings().length;
      expect(before).toBe(1);
      // 同文本重投（平台 id 缺席——通道补投形态）→ 不新增、不重复分派
      h.adapter.onMessage!(MSG({ msgId: '', text: '同一句话' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(h.svc.pairings().length).toBe(before);
      expect(h.po.dispatched.filter((e) => (e as { requestId?: string }).requestId?.startsWith('inbound-')).length).toBe(1);
      // 异文本 → 正常登记
      h.adapter.onMessage!(MSG({ msgId: '', text: '另一句' }));
      await new Promise((r) => setTimeout(r, 60));
      expect(h.svc.pairings().length).toBe(before + 1);
    } finally { await h.dispose(); }
  });

  it('msgId 在场 → 幂等键恒为平台 id（跨窗也不重复）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      const before = h.svc.pairings().length;
      h.adapter.onMessage!(MSG()); // 同 msgId 'm-1'
      await new Promise((r) => setTimeout(r, 60));
      expect(h.svc.pairings().length).toBe(before);
    } finally { await h.dispose(); }
  });
});

describe('判定投递时序标注', () => {
  it('首投：正文含 平台接收/首次受理/本次投递 三行 + 时区偏移', async () => {
    const h = await boot();
    try {
      const msg = MSG();
      h.adapter.onMessage!(msg);
      await new Promise((r) => setTimeout(r, 60));
      const env = h.po.dispatched[0] as { payload: { text: string; meta: Record<string, unknown> } };
      const text = textOf(env);
      expect(text).toContain('[时间] 平台接收 ');
      expect(text).toContain('首次受理 ');
      expect(text).toContain('本次投递 ');
      // 格式：YYYY-MM-DD 周X HH:mm:ss +HH:MM
      expect(text).toMatch(/\d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/);
      expect(text).toContain('（与首次受理同一时刻）');
      // meta 双时间戳（壳侧补投声明与审计用）
      expect(typeof env.payload.meta.deliveredAt).toBe('number');
      expect(env.payload.meta.receivedAt).toBe(msg.at);
    } finally { await h.dispose(); }
  });

  it('全局块配 timezone → 标注按该时区（非进程本地；时区住全局判定职位块）', async () => {
    const h = await boot({ reception: { timezone: 'UTC' } });
    try {
      // 平台接收 = 固定时刻，便于断言偏移
      const at = Date.UTC(2026, 10, 29, 8, 40, 23);
      h.adapter.onMessage!(MSG({ at }));
      await new Promise((r) => setTimeout(r, 60));
      const text = textOf(h.po.dispatched[0]);
      expect(text).toContain('平台接收 2026-11-29 周日 08:40:23 +00:00');
    } finally { await h.dispose(); }
  });

  it('平台时间戳缺席 → 显式说明（不静默填当前时间）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ at: 0 }));
      await new Promise((r) => setTimeout(r, 60));
      const text = textOf(h.po.dispatched[0]);
      expect(text).toContain('平台接收 未知（适配器未提供时间戳）');
    } finally { await h.dispose(); }
  });

  it('pending 表带绝对受理时刻 + 相对年龄（长挂项可对时）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 60));
      // 造一条在飞分派（非判定会话自身）
      const res = await h.svc.dispatchNew({ inboundRequestId: 'qqb-m-1', targetAgent: 'worker', text: '干活' });
      expect(res.ok).toBe(true);
      h.po.dispatched.length = 0;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '再来一条' }));
      await new Promise((r) => setTimeout(r, 60));
      const text = textOf(h.po.dispatched[0]);
      expect(text).toContain('受理于 ');
      expect(text).toMatch(/受理于 \d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2} [+-]\d{2}:\d{2}，/);
      expect(text).toMatch(/，\d+ 分(?: \d+ 秒)?前|，\d+(?:\.\d)? 秒前/);
    } finally { await h.dispose(); }
  });
});

describe('合并投递', () => {
  it('窗口内连发 3 条 → 一次投递（正文分节，requestId 与时刻各自保留）', async () => {
    const h = await boot({ mergeWindowMs: 300, mergeMax: 5 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'b1', text: '第一条' }));
      h.adapter.onMessage!(MSG({ msgId: 'b2', text: '第二条' }));
      h.adapter.onMessage!(MSG({ msgId: 'b3', text: '第三条' }));
      await waitUntil(() => h.po.dispatched.length >= 1);
      // 一次投递（不是三次）——出窗后再给一个短固定窗口确认无第二投（负断言）
      await new Promise((r) => setTimeout(r, 150));
      expect(h.po.dispatched.length).toBe(1);
      const env = h.po.dispatched[0] as { payload: { text: string; meta: Record<string, unknown> } };
      const text = textOf(env);
      expect(text).toContain('本轮合并 3 条');
      expect(text).toContain('—— 第 1/3 条 · requestId = qqb-b1 ——');
      expect(text).toContain('—— 第 3/3 条 · requestId = qqb-b3 ——');
      expect(text).toContain('第一条');
      expect(text).toContain('第三条');
      // 逐条时刻在场（不是只给批次头）
      const stamps = text.match(/平台接收 \d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/g) ?? [];
      expect(stamps.length).toBe(3);
      // meta：单条与全量清单都给（逐条判重与批量收口）
      expect(env.payload.meta.inboundRequestId).toBe('qqb-b1');
      expect(env.payload.meta.inboundRequestIds).toEqual(['qqb-b1', 'qqb-b2', 'qqb-b3']);
      // 配对表：三条各自登记（幂等键不合并）
      expect(h.svc.pairings().filter((p) => p.status === 'pending')).toHaveLength(3);
    } finally { await h.dispose(); }
  });

  it('超过上限（mergeMax=2）→ 立即转下一批，不丢不发散', async () => {
    const h = await boot({ mergeWindowMs: 300, mergeMax: 2 });
    try {
      for (const id of ['c1', 'c2', 'c3', 'c4', 'c5']) h.adapter.onMessage!(MSG({ msgId: id, text: id }));
      await waitUntil(() => h.po.dispatched.length >= 3);
      // 5 条 → 2 + 2 + 1 三批——出窗后再给一个短固定窗口确认无第四投（负断言）
      await new Promise((r) => setTimeout(r, 150));
      expect(h.po.dispatched.length).toBe(3);
      const sizes = h.po.dispatched.map((e) => String(textOf(e)).includes('本条 requestId'));
      expect(sizes.every(Boolean)).toBe(true);
      // 全部 5 条都进了配对表（无丢失）
      expect(h.svc.pairings()).toHaveLength(5);
    } finally { await h.dispose(); }
  });

  it('窗口外到达 → 不合并（先一条投出，后一条另起）', async () => {
    const h = await boot({ mergeWindowMs: 200, mergeMax: 5 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'd1', text: '早' }));
      await waitUntil(() => h.po.dispatched.length >= 1); // 等窗口到点投出（固定睡眠满载会错过）
      h.adapter.onMessage!(MSG({ msgId: 'd2', text: '晚' }));
      await waitUntil(() => h.po.dispatched.length >= 2);
      expect(h.po.dispatched.length).toBe(2);
      expect(String(textOf(h.po.dispatched[0]))).not.toContain('本轮合并');
      expect(String(textOf(h.po.dispatched[1]))).not.toContain('本轮合并');
    } finally { await h.dispose(); }
  });

  it('合并判定须知：正文给出同话题合并 / 异话题分派 / 逐条判重判据', async () => {
    const h = await boot({ mergeWindowMs: 300, mergeMax: 5 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'e1', text: 'a' }));
      h.adapter.onMessage!(MSG({ msgId: 'e2', text: 'b' }));
      await waitUntil(() => h.po.dispatched.length >= 1);
      const text = String(textOf(h.po.dispatched[0]));
      expect(text).toContain('合并判定须知');
      expect(text).toContain('同一话题');
      expect(text).toContain('不同话题');
      expect(text).toContain('逐条判重按各自 requestId');
    } finally { await h.dispose(); }
  });

  it('同通道不同用户的连发按通道缓冲合并（合并键按通道）', async () => {
    const h = await boot({ mergeWindowMs: 300, mergeMax: 5, allowFrom: ['u1', 'u2'] });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'f1', text: 'u1 的话' }));
      h.adapter.onMessage!(MSG({ msgId: 'f2', text: 'u2 的话', from: { id: 'u2', name: '小红' } }));
      await waitUntil(() => h.po.dispatched.length >= 1);
      await new Promise((r) => setTimeout(r, 150));
      expect(h.po.dispatched).toHaveLength(1);
      const t = textOf(h.po.dispatched[0]);
      expect(t).toContain('本轮合并 2 条');
      expect(t).toContain('u1 的话');
      expect(t).toContain('u2 的话');
      // 配对条目各自独立（requestId 一个不丢）
      expect(h.svc.pairingOf('qqb-f1')).toBeDefined();
      expect(h.svc.pairingOf('qqb-f2')).toBeDefined();
    } finally { await h.dispose(); }
  });
});

describe('缓冲持久性（崩溃/强杀可恢复）', () => {
  it('入缓冲即落盘（meta/inbound-buffer.json），投出后清空', async () => {
    const h = await boot({ mergeWindowMs: 400, mergeMax: 5 });
    const bufFile = path.join(ROOT, 'meta', 'inbound-buffer.json');
    try {
      h.adapter.onMessage!(MSG({ msgId: 'p1', text: '落盘测试' }));
      await new Promise((r) => setTimeout(r, 80));
      // 窗口内：盘上有条目、尚未投递
      expect(h.po.dispatched.length).toBe(0);
      expect(fs.existsSync(bufFile)).toBe(true);
      const staged = JSON.parse(fs.readFileSync(bufFile, 'utf8')) as Array<{ requestId: string; msg: { text: string } }>;
      expect(staged).toHaveLength(1);
      expect(staged[0].requestId).toBe('qqb-p1');
      expect(staged[0].msg.text).toBe('落盘测试'); // 正文在盘上（强杀可恢复）
      // 投出后：条目出盘、文件删
      await new Promise((r) => setTimeout(r, 500));
      expect(h.po.dispatched.length).toBe(1);
      expect(fs.existsSync(bufFile)).toBe(false);
    } finally { await h.dispose(); }
  });

  it('强杀等价形态：上代窗口内未投出 → 新代启动恢复并投递（不丢、不重）', async () => {
    // 第一代：窗口设很长，消息只落盘不投出（= 进程在窗口内被杀）。
    // 注意：不能 dispose gen1——dispose 会走 stopChannel → flushAllBuffers，
    // 那就不是「硬杀」而是优雅退出了（本用例要的正是「没有 flush 机会」）。
    const gen1 = await boot({ mergeWindowMs: 60_000, mergeMax: 5 });
    const bufFile = path.join(ROOT, 'meta', 'inbound-buffer.json');
    gen1.adapter.onMessage!(MSG({ msgId: 'r1', text: '恢复一' }));
    gen1.adapter.onMessage!(MSG({ msgId: 'r2', text: '恢复二' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(gen1.po.dispatched.length).toBe(0);
    expect(JSON.parse(fs.readFileSync(bufFile, 'utf8'))).toHaveLength(2);
    // 第二代：同数据根启动 → 恢复盘上条目 → 合并投出
    const gen2 = await boot({ mergeWindowMs: 200, mergeMax: 5 });
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(gen2.po.dispatched.length).toBe(1);
      const text = String(textOf(gen2.po.dispatched[0]));
      expect(text).toContain('崩溃恢复补投');
      expect(text).toContain('恢复一');
      expect(text).toContain('恢复二');
      const ids = (gen2.po.dispatched[0] as { payload: { meta: { inboundRequestIds?: string[] } } }).payload.meta.inboundRequestIds ?? [];
      expect([...ids].sort()).toEqual(['qqb-r1', 'qqb-r2']);
      // 配对表：两条都在（各自登记，幂等键不合并）
      expect(gen2.svc.pairings().filter((p) => p.status === 'pending')).toHaveLength(2);
      // 缓冲盘清空
      expect(fs.existsSync(bufFile)).toBe(false);
    } finally {
      await gen2.dispose();
      await gen1.dispose();
    }
  });

  it('已判定终结的条目不重投（防重复）', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    // 预置：配对表里该条已 settled（上代已判过）+ 缓冲盘残留。盘面写旧词 completed——
    // 兼容读：升级时在飞 / 待发条目不因状态词换名而整表载入失败
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-pairings.json'), JSON.stringify([{
      requestId: 'qqb-done1',
      source: { channel: 'qq', openid: 'u1' },
      conversationId: 'conv-z',
      status: 'completed',
      createdAt: Date.now() - 1000,
      settledAt: Date.now() - 500,
    }]), 'utf8');
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-buffer.json'), JSON.stringify([{
      requestId: 'qqb-done1',
      receptionConv: 'conv-z',
      at: Date.now() - 1000,
      msg: { channel: 'qq', from: { id: 'u1', name: '小明' }, text: '已经判过了', msgId: 'done1', at: Date.now() - 1000 },
    }]), 'utf8');
    const h = await boot({ mergeWindowMs: 200, mergeMax: 5 });
    try {
      await new Promise((r) => setTimeout(r, 400));
      expect(h.po.dispatched.length).toBe(0); // 不重投
      expect(fs.existsSync(path.join(ROOT, 'meta', 'inbound-buffer.json'))).toBe(false); // 残留清掉
      expect(h.svc.pairingOf('qqb-done1')?.status).toBe('settled'); // 旧词读入即归一（不是空表）
    } finally { await h.dispose(); }
  });
});

describe('通道身份归一（适配器 channel ≠ 通道 id 时崩溃恢复仍命中）', () => {
  it('线上形态：通道 id=qq-main、适配器吐 channel=qq → 盘面条目与配对键均按通道身份落，重启可恢复', async () => {
    // 复现前提（真机形态）：qqbot 适配器硬编码 channel:'qq'，而线上通道 id 是
    // 'qq-main'。修前 recoverBuffers 按 msg.channel === cfg.id 过滤恒空 → 缓冲
    // 滞留永不重投。本用例的适配器照旧吐 'qq'，断言入口归一后的盘面形态。
    const gen1 = await boot({ id: 'qq-main', mergeWindowMs: 60_000, mergeMax: 5 });
    const bufFile = path.join(ROOT, 'meta', 'inbound-buffer.json');
    gen1.adapter.onMessage!(MSG({ msgId: 'k1', text: '通道身份' })); // MSG 缺省 channel:'qq'
    await new Promise((r) => setTimeout(r, 80));
    const staged = JSON.parse(fs.readFileSync(bufFile, 'utf8')) as Array<{ requestId: string; msg: { channel: string } }>;
    expect(staged[0].msg.channel).toBe('qq-main');
    expect(staged[0].requestId).toBe('qq-mainb-k1');
    expect(gen1.svc.pairingOf('qq-mainb-k1')?.status).toBe('pending');
    // 第二代同数据根：恢复命中（修前此处 dispatched 恒 0、盘面不清）
    const gen2 = await boot({ id: 'qq-main', mergeWindowMs: 200, mergeMax: 5 });
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(gen2.po.dispatched.length).toBe(1);
      expect(fs.existsSync(bufFile)).toBe(false);
    } finally {
      await gen2.dispose();
      await gen1.dispose();
    }
  });
});

describe('存量盘面迁移（旧格式落盘条目仍可恢复）', () => {
  it('旧代条目 msg.channel=适配器占位值，按 requestId 前缀仍被本通道恢复投出', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-buffer.json'), JSON.stringify([{
      requestId: 'qq-mainb-legacy1',
      receptionConv: 'conv-legacy',
      at: Date.now() - 500,
      // 旧格式形态：msg.channel 是适配器占位 'qq'（≠ 通道 id 'qq-main'）
      msg: { channel: 'qq', from: { id: 'u1', name: '小明' }, text: '旧代落盘的消息', msgId: 'legacy1', at: Date.now() - 500 },
    }]), 'utf8');
    const h = await boot({ id: 'qq-main', mergeWindowMs: 200, mergeMax: 5 });
    try {
      await new Promise((r) => setTimeout(r, 400));
      expect(h.po.dispatched.length).toBe(1);
      const text = String(textOf(h.po.dispatched[0]));
      expect(text).toContain('旧代落盘的消息');
      expect(fs.existsSync(path.join(ROOT, 'meta', 'inbound-buffer.json'))).toBe(false);
    } finally { await h.dispose(); }
  });
});

describe('投递后-出盘前崩溃窗口（不重复投递）', () => {
  it('配对已绑 run（上代投递成功）→ 盘上残留不重投', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-pairings.json'), JSON.stringify([{
      requestId: 'qqb-bound1',
      source: { channel: 'qq', openid: 'u1' },
      conversationId: 'conv-b',
      status: 'pending',
      runId: 'run-old',
      createdAt: Date.now() - 1000,
    }]), 'utf8');
    fs.writeFileSync(path.join(ROOT, 'meta', 'inbound-buffer.json'), JSON.stringify([{
      requestId: 'qqb-bound1',
      receptionConv: 'conv-b',
      at: Date.now() - 1000,
      msg: { channel: 'qq', from: { id: 'u1', name: '小明' }, text: '已投递过', msgId: 'bound1', at: Date.now() - 1000 },
    }]), 'utf8');
    const h = await boot({ mergeWindowMs: 200, mergeMax: 5 });
    try {
      await new Promise((r) => setTimeout(r, 400));
      expect(h.po.dispatched.length).toBe(0); // 已投递过 → 不双投
      expect(fs.existsSync(path.join(ROOT, 'meta', 'inbound-buffer.json'))).toBe(false);
    } finally { await h.dispose(); }
  });
});

describe('判定投递带图片多模态附件', () => {
  it('图片消息 → 信封 payload.attachments（绝对路径 + mime + detail:low）', async () => {
    const h = await boot();
    try {
      // 桩 fetch：返回 1x1 PNG 字节
      const png = Buffer.from('89504E470D0A1A0A0000000D4948445200000001000000010806000000', 'hex');
      vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) }));
      h.adapter.onMessage!(MSG({ text: '', msgId: 'img-1', attachments: [{ kind: 'image', url: 'https://x/1.png', mime: 'image/png' }] }));
      await new Promise((r) => setTimeout(r, 120));
      const env = h.po.dispatched[0] as { payload: { text: string; attachments?: Array<Record<string, unknown>> } };
      expect(env.payload.attachments).toBeDefined();
      expect(env.payload.attachments).toHaveLength(1);
      const att = env.payload.attachments![0]!;
      expect(att.kind).toBe('image');
      expect(att.mime).toBe('image/png');
      expect(att.detail).toBe('low'); // 判定只需认出是什么——低细节档压 token
      // ref 是数据根相对的内容寻址快照引用（files/<判定者>/_tmp/<sha1-12>.<ext>，
      // provider 经 workspace.resolveFile 物化；cr-2123——不再落 exports/inbound）
      expect(String(att.ref)).toMatch(/^files\/[^/]+\/_tmp\/[0-9a-f]{12}\.png$/);
      expect(fs.existsSync(path.join(ROOT, String(att.ref)))).toBe(true);
      expect(String(att.ref)).not.toContain('exports');
      // 正文不含 read_image 提示；图片消息说明「已随消息提供」
      expect(textOf(env)).not.toContain('read_image');
      expect(textOf(env)).toContain('多模态附件');
      expect(textOf(env)).toContain('纯图片消息');
    } finally {
      vi.unstubAllGlobals();
      await h.dispose();
    }
  });

  it('下载失败 → 无 attachments（不挂坏引用），正文带失败原因', async () => {
    const h = await boot();
    try {
      vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
      h.adapter.onMessage!(MSG({ text: '', msgId: 'img-2', attachments: [{ kind: 'image', url: 'https://x/bad.png' }] }));
      await new Promise((r) => setTimeout(r, 120));
      const env = h.po.dispatched[0] as { payload: { text: string; attachments?: unknown } };
      expect(env.payload.attachments).toBeUndefined();
      expect(textOf(env)).toContain('下载失败');
    } finally {
      vi.unstubAllGlobals();
      await h.dispose();
    }
  });
});

describe('图片张数上限', () => {
  it('单批 >5 张 → 只挂 5 张多模态，余下明示（不静默丢）', async () => {
    const h = await boot();
    try {
      const png = Buffer.from('89504E470D0A1A0A', 'hex');
      vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) }));
      const atts = Array.from({ length: 8 }, (_, i) => ({ kind: 'image' as const, url: 'https://x/' + i + '.png', mime: 'image/png' }));
      h.adapter.onMessage!(MSG({ text: '', msgId: 'img-many', attachments: atts }));
      await new Promise((r) => setTimeout(r, 200));
      const env = h.po.dispatched[0] as { payload: { text: string; attachments?: unknown[] } };
      expect(env.payload.attachments).toHaveLength(5);
      // 超过上限的部分明说（判定者要知道有图没附上）
      expect(textOf(env)).toContain('另有 3 张图未附多模态');
      expect(textOf(env)).toContain('单批上限 5 张');
    } finally {
      vi.unstubAllGlobals();
      await h.dispose();
    }
  });
});

describe('出向发送：SendResult.ok 必须被检查（平台拒收 ≠ 发送成功）', () => {
  /** 走完「入站 → 绑 run → 终稿」并把终稿触发出去 */
  async function settle(h: Harness, text: string, run = 'run-r'): Promise<void> {
    h.adapter.onMessage!(MSG());
    await new Promise((r) => setTimeout(r, 50));
    const conv = h.svc.pairingOf('qqb-m-1')!.conversationId;
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run, meta: { inboundRequestId: 'qqb-m-1' } }] } } });
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run, text }] } } });
    await new Promise((r) => setTimeout(r, 80));
  }
  function outboundRows(conv: string): Array<{ payload: { part?: number } }> {
    const f = path.join(ROOT, 'reception', 'delegations', conv, 'messages.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.payload?.direction === 'out');
  }

  it('终稿被平台拒收（{ok:false}）→ 条目留在 settled、不记出向账、不冒充 sent', async () => {
    const h = await boot();
    try {
      h.adapter.rejectWith = 'sendC2C 400 msg id expired';
      await settle(h, '这是回复');
      expect(h.adapter.sent).toHaveLength(1); // 确实尝试发了
      const rec = h.svc.pairingOf('qqb-m-1')!;
      expect(rec.status).toBe('settled'); // 未发出即收束 = settled，不是 sent
      expect(rec.sentAt).toBeUndefined();
      expect(outboundRows(rec.conversationId)).toHaveLength(0); // 未发出：不记 delivered:true 的 outgoing 行
    } finally { await h.dispose(); }
  });

  it('分片中途被拒 → 整段视为未送达（不记任何出向行），状态留 settled', async () => {
    const h = await boot({ maxReplyChars: 10 });
    try {
      // 第 1 片成功、第 2 片被拒
      let n = 0;
      h.adapter.send = async (to, text, msgRef) => {
        h.adapter.sent.push({ to: to.id, text, ...(msgRef !== undefined ? { msgRef } : {}) });
        n += 1;
        return n === 1 ? { ok: true } : { ok: false, error: 'sendC2C 429 rate limited' };
      };
      await settle(h, '0123456789abcdefghij');
      expect(h.adapter.sent).toHaveLength(2);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('settled');
      expect(outboundRows(h.svc.pairingOf('qqb-m-1')!.conversationId)).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('拒收后平台恢复 → send_reply 补发正常送达并记账（无脏状态残留）', async () => {
    const h = await boot();
    try {
      h.adapter.rejectWith = 'sendC2C 500';
      await settle(h, '第一次', 'run-a');
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('settled');
      h.adapter.rejectWith = null;
      const r = await h.svc.replyToSource('qqb-m-1', '补发的回复');
      expect(r.ok).toBe(true);
      expect(h.adapter.sent.at(-1)?.text).toBe('补发的回复');
      expect(outboundRows(h.svc.pairingOf('qqb-m-1')!.conversationId)).toHaveLength(1);
    } finally { await h.dispose(); }
  });

  it('send_reply 工具：平台拒收 → ok:false + 平台原文，不记出向账、不计频控', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG());
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 403 forbidden';
      const r = await h.svc.replyToSource('qqb-m-1', ' hi');
      expect(r.ok).toBe(false);
      expect(r.error).toContain('403 forbidden');
      expect(outboundRows(h.svc.pairingOf('qqb-m-1')!.conversationId)).toHaveLength(0);
      // 频控计数不消耗（没发出去不算一次 send_reply）：首次成功 send_reply 后 remaining 应仍是 上限-1
      h.adapter.rejectWith = null;
      const r2 = await h.svc.replyToSource('qqb-m-1', '真正发出去的');
      expect(r2.ok).toBe(true);
      const r3 = await h.svc.replyToSource('qqb-m-1', '第二次');
      expect((r3.result as { remaining: number }).remaining).toBe((r2.result as { remaining: number }).remaining - 1);
    } finally { await h.dispose(); }
  });

  it('notify：平台拒收 → ok:false 带原因（主动消息无被动锚，被拒是常态）', async () => {
    const h = await boot();
    try {
      h.adapter.rejectWith = 'sendC2C 400 active message quota exhausted';
      const r = await h.svc.notifySend({ channel: 'qq', openid: 'u1', text: '主动通知' });
      expect(r.ok).toBe(false);
      expect(r.error).toContain('quota exhausted');
    } finally { await h.dispose(); }
  });

  it('过期告知被拒 → 只记日志不抛（sweep 不因拒收中断，其他条目照常过期）', async () => {
    const h = await boot({ receptionTimeoutMs: 1 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'e1' }));
      h.adapter.onMessage!(MSG({ msgId: 'e2' }));
      await new Promise((r) => setTimeout(r, 60));
      h.adapter.rejectWith = 'sendC2C 400';
      (h.svc as unknown as { sweepExpired(): void }).sweepExpired();
      await new Promise((r) => setTimeout(r, 40));
      expect(h.svc.pairingOf('qqb-e1')?.status).toBe('expired');
      expect(h.svc.pairingOf('qqb-e2')?.status).toBe('expired');
      expect(h.adapter.sent.length).toBeGreaterThanOrEqual(2);
    } finally { await h.dispose(); }
  });
});

describe('未送达出向：拒收留痕 + 下一条入站补发', () => {
  function outboundRows(conv: string): Array<{ payload: { part?: number } }> {
    const f = path.join(ROOT, 'reception', 'delegations', conv, 'messages.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.payload?.direction === 'out');
  }
  async function settle(h: Harness, text: string, run = 'run-r'): Promise<void> {
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: h.svc.pairingOf('qqb-m-1')!.conversationId, run, meta: { inboundRequestId: 'qqb-m-1' } }] } } });
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: h.svc.pairingOf('qqb-m-1')!.conversationId, run, text }] } } });
    await new Promise((r) => setTimeout(r, 80));
  }

  it('终稿被拒 → 条目带 undelivered（正文 + 原因）；该用户新消息到达 → 用新 msgRef 补发「【补发·原回复】」→ sent 且 undelivered 清', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 400 msg id expired';
      await settle(h, '这是回复');
      const rec = h.svc.pairingOf('qqb-m-1')!;
      expect(rec.status).toBe('settled');
      // 原因 = sendParts 包装文（通道/片序 + 平台原文）——比裸适配器文案更可定位
      expect(rec.undelivered).toEqual({
        text: '这是回复', error: '通道 qq 发送第 1/1 片被拒：sendC2C 400 msg id expired',
        at: expect.any(Number), attempts: 0, nextAttemptAt: expect.any(Number), terminal: true,
      });
      // 平台恢复 + 用户发来新消息（新鲜被动锚）
      h.adapter.rejectWith = null;
      const before = h.adapter.sent.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '在吗' }));
      await new Promise((r) => setTimeout(r, 80));
      const flushed = h.adapter.sent.slice(before);
      expect(flushed).toHaveLength(1);
      expect(flushed[0]!.text).toMatch(/^【补发·原回复 \d{2}:\d{2}】/);
      expect(flushed[0]!.text).toContain('这是回复');
      expect(flushed[0]!.msgRef).toBe('m-2'); // 用新锚——不走主动消息
      expect(flushed[0]!.to).toBe('u1');
      const after = h.svc.pairingOf('qqb-m-1')!;
      expect(after.status).toBe('sent');
      expect(after.undelivered).toBeUndefined();
      // 出向账：补发片记账（trigger = 原 requestId）
      expect(outboundRows(after.conversationId)).toHaveLength(1);
      // 本条新消息照常登记投递（补发不影响判定）
      expect(h.svc.pairingOf('qqb-m-2')?.status).toBe('pending');
    } finally { await h.dispose(); }
  });

  it('补发再被拒 → 条目仍带 undelivered（原因刷新），不重复轰炸；恢复后再补发', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 400';
      await settle(h, '第一次');
      h.adapter.rejectWith = 'sendC2C 429 quota';
      const before = h.adapter.sent.length;
      h.adapter.onMessage!(MSG({ msgId: 'm-2', text: '在吗' }));
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.sent.slice(before)).toHaveLength(1); // 只试了一次（不循环重试）
      const rec = h.svc.pairingOf('qqb-m-1')!;
      expect(rec.status).toBe('settled');
      expect(rec.undelivered?.error).toBe('通道 qq 发送第 1/1 片被拒：sendC2C 429 quota');
      expect(rec.undelivered?.text).toBe('第一次'); // 原文保留，不叠【补发】前缀
      expect(rec.undelivered?.attempts).toBe(1);
      expect(outboundRows(rec.conversationId)).toHaveLength(0); // 没发出去 = 不记
      h.adapter.rejectWith = null;
      h.adapter.onMessage!(MSG({ msgId: 'm-3', text: '还在吗' }));
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
      expect(h.svc.pairingOf('qqb-m-1')?.undelivered).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('过期告知被拒 → 条目带 undelivered；下一条入站补发后清', async () => {
    const h = await boot({ receptionTimeoutMs: 1 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'e1' }));
      await new Promise((r) => setTimeout(r, 60));
      h.adapter.rejectWith = 'sendC2C 400';
      (h.svc as unknown as { sweepExpired(): void }).sweepExpired();
      await waitUntil(() => h.svc.pairingOf('qqb-e1')?.undelivered !== undefined); // 等 undelivered 落位（晚于 status 翻转；固定 40ms 满载不够，cr-2236）
      const rec = h.svc.pairingOf('qqb-e1')!;
      expect(rec.status).toBe('expired');
      expect(rec.undelivered?.error).toContain('sendC2C 400');
      expect(rec.undelivered?.text).toContain('超时');
      h.adapter.rejectWith = null;
      h.adapter.onMessage!(MSG({ msgId: 'e9', text: '继续' }));
      await waitUntil(() => h.svc.pairingOf('qqb-e1')?.undelivered === undefined); // 补发清账谓词化（cr-2236）
      expect(h.svc.pairingOf('qqb-e1')?.undelivered).toBeUndefined();
      expect(h.svc.pairingOf('qqb-e1')?.status).toBe('expired'); // 状态语义不变
      expect(h.adapter.sent.at(-1)?.text).toContain('超时');
    } finally { await h.dispose(); }
  });

  it('undelivered 随配对表持久化（重启不丢待补发事实）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 400';
      await settle(h, '持久化我');
      const table = h.svc.pairings(); // toJSON 投影
      const row = table.find((p) => p.requestId === 'qqb-m-1')!;
      expect(row.undelivered?.text).toBe('持久化我');
    } finally { await h.dispose(); }
  });

  /** 把条目的下次重试时刻拨到过去（测试不真等 5s 退避） */
  function dueNow(h: Harness, requestId: string): void {
    const table = (h.svc as unknown as {
      table: { records: Map<string, { createdAt: number; undelivered?: { nextAttemptAt: number; partsSent?: number } }> };
    }).table;
    const rec = table.records.get(requestId);
    if (rec?.undelivered !== undefined) rec.undelivered.nextAttemptAt = 0;
  }
  async function sweep(h: Harness): Promise<void> {
    await (h.svc as unknown as { sweepUndelivered(): Promise<void> }).sweepUndelivered();
  }

  it('定时扫描自动重试：不依赖用户新消息，复用原 msg_id 补发并成功清 undelivered', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 500 fetch failed';
      await settle(h, '自动补我');
      const fail = h.svc.pairingOf('qqb-m-1')!;
      expect(fail.undelivered?.attempts).toBe(0);
      expect(fail.undelivered?.terminal).toBeUndefined();
      h.adapter.rejectWith = null;
      const before = h.adapter.sent.length;
      dueNow(h, 'qqb-m-1');
      await sweep(h);
      const resent = h.adapter.sent.slice(before);
      expect(resent).toHaveLength(1);
      expect(resent[0]!.msgRef).toBe('m-1'); // 复用原入站 msg_id（被动窗内）
      expect(resent[0]!.text).toMatch(/^【补发·原回复 \d{2}:\d{2}】/);
      expect(resent[0]!.text).toContain('自动补我');
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
      expect(h.svc.pairingOf('qqb-m-1')?.undelivered).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it('自动重试再败 → attempts 递增且原文不叠前缀；未到点不再发；400 expired 标 terminal 停自动重试', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 500 fetch failed';
      await settle(h, '原文正文');
      h.adapter.rejectWith = 'sendC2C 429 rate limited';
      dueNow(h, 'qqb-m-1');
      await sweep(h);
      const r1 = h.svc.pairingOf('qqb-m-1')!;
      expect(r1.undelivered?.attempts).toBe(1);
      expect(r1.undelivered?.text).toBe('原文正文');
      expect(r1.undelivered?.error).toContain('429 rate limited');
      expect(r1.undelivered?.nextAttemptAt).toBeGreaterThan(Date.now());
      const before = h.adapter.sent.length;
      await sweep(h); // 未到 nextAttemptAt → 不再发
      expect(h.adapter.sent.length).toBe(before);
      h.adapter.rejectWith = 'sendC2C 400 msg id expired';
      dueNow(h, 'qqb-m-1');
      await sweep(h);
      expect(h.svc.pairingOf('qqb-m-1')?.undelivered?.terminal).toBe(true);
    } finally { await h.dispose(); }
  });

  it('自动重试出 60 分钟被动窗 → 标 terminal 不再自动重试（入站兜底仍保留）', async () => {
    const h = await boot();
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      h.adapter.rejectWith = 'sendC2C 500 fetch failed';
      await settle(h, '窗外的我');
      const table = (h.svc as unknown as { table: { records: Map<string, { createdAt: number }> } }).table;
      table.records.get('qqb-m-1')!.createdAt = Date.now() - 61 * 60_000;
      dueNow(h, 'qqb-m-1');
      const before = h.adapter.sent.length;
      await sweep(h);
      expect(h.adapter.sent.length).toBe(before);
      expect(h.svc.pairingOf('qqb-m-1')?.undelivered?.terminal).toBe(true);
    } finally { await h.dispose(); }
  });

  it('多片部分失败 → 续发只重发未送达片，不重发已成功片', async () => {
    const h = await boot({ maxReplyChars: 40 });
    try {
      h.adapter.onMessage!(MSG({ msgId: 'm-1' }));
      await new Promise((r) => setTimeout(r, 50));
      const base = h.adapter.send.bind(h.adapter);
      let calls = 0;
      h.adapter.send = async (to, text, msgRef) => {
        calls++;
        if (calls === 2) return { ok: false, error: 'sendC2C 500 boom' };
        return base(to, text, msgRef);
      };
      const body = '长终稿'.repeat(30);
      await settle(h, body);
      const rec = h.svc.pairingOf('qqb-m-1')!;
      expect(rec.undelivered?.partsSent).toBe(1);
      expect(rec.undelivered?.text).toBe(body); // 原文（不带前缀）
      const firstPart = h.adapter.sent[0]!.text;
      h.adapter.send = base;
      h.adapter.rejectWith = null;
      const before = h.adapter.sent.length;
      dueNow(h, 'qqb-m-1');
      await sweep(h);
      const resent = h.adapter.sent.slice(before);
      expect(resent.length).toBeGreaterThan(0);
      expect(resent.every((p) => p.text !== firstPart)).toBe(true);
      expect(h.svc.pairingOf('qqb-m-1')?.status).toBe('sent');
      expect(h.svc.pairingOf('qqb-m-1')?.undelivered).toBeUndefined();
    } finally { await h.dispose(); }
  });
});

describe('出口路由：none / redirect（出向不默认「来源通道能发」）', () => {
  /** 事件源形态的适配器：只入站（不实现 send——能力即契约，行侧据此解析出口 none） */
  class IngressOnlyAdapter implements ChannelAdapter {
    readonly id = 'event-source';
    onMessage: ((m: InboundMessage) => void) | null = null;
    async start(opts: { onMessage: (m: InboundMessage) => void }): Promise<void> { this.onMessage = opts.onMessage; }
    stop(): void { /* 无连接 */ }
  }
  interface EgressHarness {
    ctx: Context; svc: InboundService; git: IngressOnlyAdapter; qq: FakeAdapter; po: FakePostOffice;
    setConfig(gitOver: Record<string, unknown>, qqOver: Record<string, unknown>): void;
    dispose(): Promise<void>;
  }
  const GIT_CHANNEL = { id: 'git', adapter: 'event-source', allowFrom: ['git'], digestMode: 'off',
    route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 };
  const QQ_CHANNEL = { id: 'qq', adapter: 'fake', allowFrom: ['u1', 'alice'], receptionTimeoutMs: 60_000, pendingTimeoutMs: 600_000,
    maxReplyChars: 100, digestMode: 'off', route: { allowedTargets: '*', templates: {} }, mergeWindowMs: 0 };
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  async function bootEgress(gitOver: Record<string, unknown> = {}, qqOver: Record<string, unknown> = {}): Promise<EgressHarness> {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const git = new IngressOnlyAdapter();
    const qq = new FakeAdapter();
    const po = new FakePostOffice();
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, adapterFactories: { fake: () => qq, 'event-source': () => git } }); }
    });
    await Promise.all([f1, f2]);
    const setConfig = (g: Record<string, unknown>, q: Record<string, unknown>): void => {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [{ ...GIT_CHANNEL, ...g }, { ...QQ_CHANNEL, ...q }] });
    };
    setConfig(gitOver, qqOver);
    return { ctx, svc: ctx.get('inbound') as InboundService, git, qq, po, setConfig, async dispose() { await f2.dispose(); await f1.dispose(); } };
  }
  /** CI 事件（人触发 → author human → 过强度 Gate 起判定 run；requestId = gitb-<事件 id>） */
  const EVENT = (msgId: string, text = 'CI「build」失败 · main'): InboundMessage => ({ channel: 'git', from: { id: 'git' }, text, msgId, at: Date.now(), author: 'human' });
  async function settleGit(h: EgressHarness, msgId: string, text: string, run = 'run-1'): Promise<void> {
    const conv = h.svc.pairingOf('gitb-' + msgId)!.conversationId;
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ agent: 'admin', conversationId: conv, run, meta: { inboundRequestId: 'gitb-' + msgId } }] } } });
    h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ agent: 'admin', conversationId: conv, run, text }] } } });
    await sleep(80);
  }
  function outboundRows(conv: string): Array<{ payload: Record<string, unknown> }> {
    const f = path.join(ROOT, 'reception', 'delegations', conv, 'messages.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.payload?.direction === 'out');
  }

  it('缺省出口按适配器能力：无 send → none；有 send → self；status 暴露路由摘要', async () => {
    const h = await bootEgress({ egress: { channel: 'qq', openid: 'alice' } });
    try {
      const st = Object.fromEntries(h.svc.status().map((s) => [s.id, s.egress]));
      expect(st).toEqual({ git: 'redirect → qq:alice', qq: 'self' });
      h.setConfig({}, {});
      h.svc.reload();
      expect(h.svc.status().find((s) => s.id === 'git')!.egress).toBe('none'); // 出口属性热生效
    } finally { await h.dispose(); }
  });

  it('none：终稿只落通信卷——不发送、不积压、不补发；下一条入站零重试（修前每条新事件触发一次必败发送）', async () => {
    const h = await bootEgress();
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      await settleGit(h, 'e1', '构建失败：tests/red.test.ts');
      const rec = h.svc.pairingOf('gitb-e1')!;
      expect(rec.status).toBe('sent');
      expect(rec.undelivered).toBeUndefined();
      expect(h.qq.sent).toHaveLength(0);
      const rows = outboundRows(rec.conversationId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.payload).toMatchObject({ egress: 'none', channel: 'git', to: 'git' });
      h.git.onMessage!(EVENT('e2'));
      await waitUntil(() => h.po.dispatched.length === 2);
      expect(h.qq.sent).toHaveLength(0);
      expect(h.svc.pairingOf('gitb-e1')?.undelivered).toBeUndefined();
      // inbound/send 直发对无出向能力的适配器明确拒绝（适配器级直发，不经出口路由）
      expect((await h.svc.sendDirect('git', 'git', 'x')).ok).toBe(false);
    } finally { await h.dispose(); }
  });

  it('none：send_reply 只落卷（ok）；notify 兜底到来源 → 明确拒绝、显式 channel + openid 照常；ask 不转发不入队', async () => {
    const h = await bootEgress();
    const calls: unknown[] = [];
    h.ctx.provide('webServer', { callRpc: async (m: string, p?: unknown) => { calls.push({ m, p }); return { status: 'ok' }; } } as never);
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      const rec = h.svc.pairingOf('gitb-e1')!;
      expect((await h.svc.replyToSource('gitb-e1', '已派活')).ok).toBe(true);
      expect(outboundRows(rec.conversationId)).toHaveLength(1); // send_reply 落卷
      const n = await h.svc.notifySend({ inboundRequestId: 'gitb-e1', text: '主动通知' });
      expect(n.ok).toBe(false);
      expect(n.error).toContain('无出口');
      expect((await h.svc.notifySend({ inboundRequestId: 'gitb-e1', text: '主动通知', channel: 'qq', openid: 'alice' })).ok).toBe(true);
      expect(h.qq.sent).toEqual([{ to: 'alice', text: '主动通知' }]);
      // ask 开启：不转发、不入队——下一条事件走判定，不被吞作答案
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'r1', meta: { inboundRequestId: 'gitb-e1' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'durable-interaction/opened', data: { args: [{ id: 'ask-1', key: rec.conversationId, kind: 'ask_questions', state: 'pending', payload: { questions: [{ question: '继续？', options: ['是', '否'] }] } }] } } });
      await sleep(30);
      expect(h.qq.sent).toHaveLength(1);
      h.git.onMessage!(EVENT('e2', '是'));
      await waitUntil(() => h.po.dispatched.length === 2);
      expect(calls).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('none：结束通知文案不要求 send_reply（发不到任何人），改指引 notify 显式指定收件人', async () => {
    const h = await bootEgress({ digestMode: 'always' });
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      const res = await h.svc.dispatchNew({ inboundRequestId: 'gitb-e1', targetAgent: 'worker', text: '修复 CI' });
      const out = res.result as { requestId: string; conversationId: string };
      h.po.dispatched.length = 0;
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'loop/run-started', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-a', meta: { inboundRequestId: out.requestId } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'run/settled', data: { args: [{ agent: 'worker', conversationId: out.conversationId, run: 'run-a', text: '已修复' }] } } });
      await waitUntil(() => h.po.dispatched.some((e) => String((e as { requestId?: unknown }).requestId).startsWith('inbound-digest-')));
      const notice = h.po.dispatched.find((e) => String((e as { requestId?: unknown }).requestId).startsWith('inbound-digest-'))!;
      expect(textOf(notice)).toContain('无出口');
      expect(textOf(notice)).not.toContain('notify'); // notify 不在缺省面——面里没有就不教
      expect(textOf(notice)).not.toContain('完成后用 send_reply');
    } finally { await h.dispose(); }
  });

  it('redirect：终稿 / send_reply / ask 经出口转送到目标通道收件人（主动消息，无来源锚）；notify 兜底到出口收件人；答案从目标通道回来', async () => {
    const h = await bootEgress({ egress: { channel: 'qq', openid: 'alice' } });
    const calls: unknown[] = [];
    h.ctx.provide('webServer', { callRpc: async (m: string, p?: unknown) => { calls.push({ m, p }); return { status: 'ok' }; } } as never);
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      expect((await h.svc.replyToSource('gitb-e1', '已派活')).ok).toBe(true);
      await settleGit(h, 'e1', '构建失败原因：类型错误');
      expect(h.qq.sent).toEqual([{ to: 'alice', text: '已派活' }, { to: 'alice', text: '构建失败原因：类型错误' }]);
      const rec = h.svc.pairingOf('gitb-e1')!;
      expect(rec.status).toBe('sent');
      expect(outboundRows(rec.conversationId)[0]!.payload).toMatchObject({ egress: 'redirect', via: 'qq', channel: 'git', to: 'alice' });
      expect((await h.svc.notifySend({ inboundRequestId: 'gitb-e1', text: '进度' })).ok).toBe(true);
      expect(h.qq.sent.at(-1)).toEqual({ to: 'alice', text: '进度' });
      // 第二条事件在飞（ask 只转发在飞条目）→ ask → alice；alice 在 qq 回答 → 作为答案回投
      //（挂起键 = 出口收件人，不是来源 openid 'git'）
      h.git.onMessage!(EVENT('e2', 'CI「lint」失败'));
      await waitUntil(() => h.po.dispatched.length === 2);
      h.ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'r2', meta: { inboundRequestId: 'gitb-e2' } }] } } });
      h.ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'durable-interaction/opened', data: { args: [{ id: 'ask-1', key: rec.conversationId, kind: 'ask_questions', state: 'pending', payload: { questions: [{ question: '继续？', options: ['是', '否'] }] } }] } } });
      await sleep(30);
      expect(h.svc.pairingOf('gitb-e2')?.status).toBe('awaiting_answer');

      expect(h.qq.sent.at(-1)).toMatchObject({ to: 'alice' });
      expect(h.qq.sent.at(-1)!.text).toContain('【需要你确认】');
      expect(h.qq.sent.at(-1)!.msgRef).toBeUndefined(); // 主动消息——git 事件无 msgRef
      h.qq.onMessage!(MSG({ from: { id: 'alice' }, msgId: 'a-1', text: '是' }));
      await sleep(60);
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0])).toContain('interaction/reply');
      expect(JSON.stringify(calls[0])).toContain('ask-1');
    } finally { await h.dispose(); }
  });

  it('redirect 目标不可达（收件人不在白名单）→ undelivered 带原因；修正白名单后该收件人下一条入站 → 用其新鲜锚补发', async () => {
    const h = await bootEgress({ egress: { channel: 'qq', openid: 'bob' } }, { allowFrom: ['u1', 'alice'] });
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      await settleGit(h, 'e1', '结果');
      const rec = h.svc.pairingOf('gitb-e1')!;
      expect(rec.status).toBe('settled');
      expect(rec.undelivered?.error).toContain('白名单');
      expect(h.qq.sent).toHaveLength(0);
      expect(outboundRows(rec.conversationId)).toHaveLength(0); // 没发出去 = 不记
      h.setConfig({ egress: { channel: 'qq', openid: 'bob' } }, { allowFrom: ['u1', 'alice', 'bob'] });
      h.svc.reload();
      h.qq.onMessage!(MSG({ from: { id: 'bob' }, msgId: 'b-1', text: '在吗' }));
      await sleep(80);
      expect(h.qq.sent.some((s) => s.to === 'bob' && s.text.includes('【补发·原回复') && s.text.includes('结果') && s.msgRef === 'b-1')).toBe(true);
      expect(h.svc.pairingOf('gitb-e1')?.undelivered).toBeUndefined();
      expect(h.svc.pairingOf('gitb-e1')?.status).toBe('sent');
    } finally { await h.dispose(); }
  });

  it('redirect 目标通道未运行 → undelivered 原因「出口通道未运行」', async () => {
    const h = await bootEgress({ egress: { channel: 'nope', openid: 'x' } });
    try {
      h.git.onMessage!(EVENT('e1'));
      await waitUntil(() => h.po.dispatched.length === 1);
      await settleGit(h, 'e1', '结果');
      expect(h.svc.pairingOf('gitb-e1')?.undelivered?.error).toContain('出口通道未运行');
    } finally { await h.dispose(); }
  });
});

describe('notify 攒批（日程降噪，cr-2144）', () => {
  /** 日程行替身（结构子集）：reachable / until 可变——模拟撤销与窗 */
  function fakeSchedule(h: Harness, state: { reachable: boolean; until: number }): Fiber {
    class FakeSchedule extends Service {
      constructor(c: Context) { super(c, 'schedule'); }
      isReachableAt(): boolean { return state.reachable; }
      unreachableWindowAt(): { untilMs: number } | undefined { return state.reachable ? undefined : { untilMs: state.until }; }
    }
    return h.ctx.plugin(FakeSchedule);
  }

  it('不可达窗内入队不投（回执 held + 入队可查）；撤销 → schedule/changed 合并一条摘要；可达期直发回归', async () => {
    const h = await boot();
    const state = { reachable: false, until: Date.now() + 3_600_000 };
    const f3 = fakeSchedule(h, state);
    await f3;
    try {
      const r1 = await h.svc.notifySend({ text: '通知 1', channel: 'qq', openid: 'u1' });
      expect(r1).toMatchObject({ ok: true, result: { held: 'schedule', queued: 1 } });
      expect((r1.result as { until: string }).until).toBe(new Date(state.until).toISOString());
      await h.svc.notifySend({ text: '通知 2', channel: 'qq', openid: 'u1' });
      expect(h.adapter.sent).toHaveLength(0); // 窗内零投出
      expect(h.svc.heldNotifies()).toHaveLength(1);
      expect(h.svc.heldNotifies()[0]).toMatchObject({ channel: 'qq', openid: 'u1', count: 2, until: state.until });
      // 用户撤销行程 → 日程行 emit schedule/changed → 合并一条摘要
      state.reachable = true;
      h.ctx.emit('schedule/changed', { events: 0 });
      await waitUntil(() => h.adapter.sent.length === 1);
      expect(h.adapter.sent[0]!.text).toContain('【日程静默期攒批 2 条】');
      expect(h.adapter.sent[0]!.text).toContain('1. 通知 1\n2. 通知 2');
      expect(h.svc.heldNotifies()).toEqual([]);
      // 可达期直发（回归）
      const r3 = await h.svc.notifySend({ text: '直发', channel: 'qq', openid: 'u1' });
      expect(r3).toMatchObject({ ok: true, result: { sent: 1 } });
      expect(h.adapter.sent).toHaveLength(2);
    } finally { await f3.dispose(); await h.dispose(); }
  });

  it('带附件的 notify 不攒（附件不可合并——直发）；日程行缺席 = 恒直发', async () => {
    const h = await boot();
    const f3 = fakeSchedule(h, { reachable: false, until: Date.now() + 3_600_000 });
    await f3;
    try {
      const r = await h.svc.notifySend({ text: '带图', channel: 'qq', openid: 'u1', attachment: { kind: 'image', url: 'https://x/y.png' } });
      expect(r).toMatchObject({ ok: true, result: { sent: 1 } });
      expect(h.adapter.sent).toHaveLength(1);
      expect(h.svc.heldNotifies()).toEqual([]);
    } finally { await f3.dispose(); await h.dispose(); }
    const h2 = await boot();
    try {
      expect(await h2.svc.notifySend({ text: '无日程行', channel: 'qq', openid: 'u1' })).toMatchObject({ ok: true, result: { sent: 1 } });
      expect(h2.svc.heldNotifies()).toEqual([]);
    } finally { await h2.dispose(); }
  });
});

