// ============================================================
// e2e-fake-platform.test.ts —— 真适配器 × 假 QQ 平台（cr-1435）
//
// 意义：此前 FakeAdapter 测的是「服务逻辑」，网关测试测的是「适配器状态机」；
// 两者之间「真适配器 ↔ 服务」这条缝没测过。本用例起一个说 QQ 协议的本地
// WS 服务器 + mock REST，让 **真的 ac-im-qqbot** 与 **真的 InboundService**
// 跑全链：平台注入消息 → 适配器解析 → 服务判定投递 → run 收束 → 适配器回发。
//
// 不碰 QQ 真实服务器，因此不需要凭据；测的是我们这侧的集成正确性。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import { createQqBotAdapter } from 'ac-im-qqbot';
import { InboundService } from '../src/service.ts';

const ROOT = path.join('sandbox', 'test-fake-platform-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

let wss: WebSocketServer;
let conns: WsSocket[] = [];
let port = 0;
/** 平台侧收到的 REST 发送请求（POST /v2/users/<openid>/messages） */
let restSends: Array<{ openid: string; body: Record<string, unknown> }> = [];

beforeEach(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  conns = [];
  restSends = [];
  wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  port = (wss.address() as { port: number }).port;
  wss.on('connection', (ws) => { conns.push(ws); });
  // 假 QQ REST：token / gateway / 主动与被动发送
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const u = String(url);
    if (u.includes('getAppAccessToken')) {
      return { ok: true, json: async () => ({ access_token: 'tok-e2e', expires_in: 7200 }) };
    }
    if (u.endsWith('/gateway')) {
      return { ok: true, text: async () => JSON.stringify({ url: 'ws://127.0.0.1:' + port }) };
    }
    const m = /\/v2\/users\/([^/]+)\/messages/.exec(u);
    if (m !== null) {
      restSends.push({ openid: decodeURIComponent(m[1]!), body: JSON.parse(init?.body ?? '{}') as Record<string, unknown> });
      return { ok: true, text: async () => JSON.stringify({ id: 'sent-' + (restSends.length) }) };
    }
    return { ok: false, status: 404, text: async () => '' };
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const c of conns) { try { c.terminate(); } catch { /* 已断 */ } }
  await new Promise<void>((r) => wss.close(() => r()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('真适配器 × 假 QQ 平台（适配器↔服务集成缝）', () => {
  it('平台注入消息 → 服务判定投递 → run 收束 → 适配器回发到平台', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
    const dispatched: Array<Record<string, unknown>> = [];
    const po = { async dispatch(env: unknown) { dispatched.push(env as Record<string, unknown>); return []; } };
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, {
          dataRoot: ROOT, postOffice: po,
          // 用真适配器（唯一覆盖点）
          adapterFactories: { qqbot: (cfg) => createQqBotAdapter({ appId: 'a', clientSecret: 'b' }) },
        });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'admin' },
        channels: [{
          id: 'qq', adapter: 'qqbot', allowFrom: ['u-e2e'],
          maxReplyChars: 1400, route: { allowedTargets: '*', templates: {} },
        }],
      });
      // 等真适配器连上假平台
      await waitFor(() => conns.length > 0);
      const srv = conns[0]!;
      const sentByUs: Array<Record<string, unknown>> = [];
      srv.on('message', (d) => { try { sentByUs.push(JSON.parse(String(d)) as Record<string, unknown>); } catch { /* 非 JSON */ } });
      // 平台握手
      srv.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }));
      await waitFor(() => sentByUs.some((f) => f.op === 2)); // IDENTIFY
      srv.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-e2e', user: { username: 'e2e-bot' } } }));
      await waitFor(() => svc.status().length === 1);

      // 平台注入一条 C2C 消息（真适配器解析 → 服务）
      srv.send(JSON.stringify({
        op: 0, t: 'C2C_MESSAGE_CREATE', s: 2,
        d: { id: 'plat-msg-1', content: '帮我查下天气', author: { user_openid: 'u-e2e', username: '小明' }, timestamp: Date.parse('2026-11-29T10:00:00+08:00') },
      }));
      await waitFor(() => dispatched.length > 0);
      // 服务已登记配对 + 投递判定
      const rec = svc.pairingOf('qqb-plat-msg-1')!;
      expect(rec).toBeDefined();
      expect(rec.source.openid).toBe('u-e2e');
      expect(rec.source.msgRef).toBe('plat-msg-1');
      const env = dispatched[0] as { to: string; text: string; payload: { meta: Record<string, unknown> } }; // cr-1520 C1：事件信封（text 本体字段）
      expect(env.to).toBe('admin');
      expect(env.text).toContain('帮我查下天气');
      expect(env.payload.meta.inboundRequestId).toBe('qqb-plat-msg-1');

      // 模拟 run 收束 → 真适配器应把终稿发回假平台 REST
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'loop/run-started', data: { args: [{ conversationId: rec.conversationId, run: 'run-e2e', meta: { inboundRequestId: 'qqb-plat-msg-1' } }] } } });
      ctx.emit('post-office/frame-projected', { agentId: 'admin', frame: { type: 'run/settled', data: { args: [{ conversationId: rec.conversationId, run: 'run-e2e', text: '**今天晴**，25°C', finish: 'completed' }] } } });
      await waitFor(() => restSends.length > 0);
      const sent = restSends[0]!;
      expect(sent.openid).toBe('u-e2e');
      // markdown 瘦身生效（plainify 去粗体标记）
      expect(String(sent.body.content)).toContain('今天晴');
      expect(String(sent.body.content)).not.toContain('**');
      // 被动回复锚透传
      expect(sent.body.msg_id).toBe('plat-msg-1');
      // 注意：rec 是收束前快照——状态要重新读
      await waitFor(() => svc.pairingOf('qqb-plat-msg-1')?.status === 'sent');
      expect(svc.pairingOf('qqb-plat-msg-1')?.status).toBe('sent');
    } finally { await f2.dispose(); await f1.dispose(); }
  }, 30_000);

  // cr-1600 任务账 B2：真适配器 + 缺省 digestMode（always）下的完整链——IM → 判定 → dispatch → 有票
  // → worker 收束 → 记 outcome + 结束通知带任务账行（§六 B2 验证目标的集成缝复证）
  it('平台注入消息 → 判定 → dispatch new（有 ticket）→ worker 收束 → outcome + 结束通知带任务账行', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
    const dispatched: Array<Record<string, unknown>> = [];
    const po = { async dispatch(env: unknown) { dispatched.push(env as Record<string, unknown>); return []; } };
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) {
        super(c, {
          dataRoot: ROOT, postOffice: po,
          adapterFactories: { qqbot: (cfg) => createQqBotAdapter({ appId: 'a', clientSecret: 'b' }) },
        });
      }
    });
    await Promise.all([f1, f2]);
    const svc = ctx.get('inbound') as InboundService;
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
        reception: { agentId: 'admin' },
        channels: [{ id: 'qq', adapter: 'qqbot', allowFrom: ['u-e2e'], route: { allowedTargets: '*', templates: {} } }],
      });
      await waitFor(() => conns.length > 0);
      const srv = conns[0]!;
      const sentByUs: Array<Record<string, unknown>> = [];
      srv.on('message', (d) => { try { sentByUs.push(JSON.parse(String(d)) as Record<string, unknown>); } catch { /* 非 JSON */ } });
      srv.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }));
      await waitFor(() => sentByUs.some((f) => f.op === 2));
      srv.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-e2e', user: { username: 'e2e-bot' } } }));
      await waitFor(() => svc.status().length === 1);
      srv.send(JSON.stringify({
        op: 0, t: 'C2C_MESSAGE_CREATE', s: 2,
        d: { id: 'plat-msg-2', content: '帮我把这周的缺陷整理成周报', author: { user_openid: 'u-e2e', username: '小明' }, timestamp: Date.now() },
      }));
      await waitFor(() => dispatched.length > 0);
      // 判定者分派（与真适配器同一服务实例；判定输入无票时无任务段）
      expect(String(dispatched[0]!.text)).not.toContain('[任务账]');
      const res = await svc.dispatchNew({ inboundRequestId: 'qqb-plat-msg-2', targetAgent: 'worker', text: '整理本周缺陷周报', summary: '缺陷周报' });
      expect(res.ok).toBe(true);
      const out = res.result as { requestId: string; conversationId: string; ticketId: string };
      expect(out.ticketId).toMatch(/^[0-9a-f-]{36}$/);
      expect((dispatched[1]!.payload as { meta: Record<string, unknown> }).meta).toMatchObject({ inboundRequestId: out.requestId, ticketId: out.ticketId });
      expect(svc.pairingOf(out.requestId)?.ticketId).toBe(out.ticketId);
      // worker 收束：绑 run → 记 outcome；缺省 always → 结束通知投判定会话，带任务账行
      ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'loop/run-started', data: { args: [{ conversationId: out.conversationId, run: 'run-w', meta: { inboundRequestId: out.requestId, ticketId: out.ticketId } }] } } });
      ctx.emit('post-office/frame-projected', { agentId: 'worker', frame: { type: 'run/settled', data: { args: [{ conversationId: out.conversationId, run: 'run-w', text: '周报好了', finish: 'completed' }] } } });
      await waitFor(() => dispatched.length > 2);
      expect(dispatched[2]!.text).toContain('【结束通知】');
      expect(dispatched[2]!.text).toContain('任务账：票 ' + out.ticketId + ' · 本派活 ok → 票面 done（第 1 轮）');
      expect(dispatched[2]!.uuid).toBe(svc.status()[0]!.receptionConversationId);
      const tickets = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'inbound-tickets.json'), 'utf8')) as Array<{
        ticketId: string; status: string; decision: string; dispatches: Array<{ requestId: string; runId?: string; outcome?: string; finish?: string }>;
      }>;
      expect(tickets).toHaveLength(1);
      expect(tickets[0]).toMatchObject({ ticketId: out.ticketId, status: 'done', decision: '缺陷周报' });
      expect(tickets[0]!.dispatches[0]).toMatchObject({ requestId: out.requestId, runId: 'run-w', outcome: 'ok', finish: 'completed' });
    } finally { await f2.dispose(); await f1.dispose(); }
  }, 30_000);
});
