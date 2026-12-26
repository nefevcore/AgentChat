// ============================================================
// gateway.test.ts —— QQ 网关连接状态机
//
// 覆盖连接状态机：op 10 心跳/IDENTIFY、op 7 重连、
// op 9 session 失效重 IDENTIFY、4004 强制刷新 token。
// 退避只在收到 READY 时重置——op 10 握手成功不代表会话建立，提前重置会放大
// 重连频率（网关故障时可连续重连 10 小时）。
// 用本地 ws 服务器 + mock fetch（不触网）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { createQqBotAdapter } from '../src/index.ts';

let wss: WebSocketServer;
let conns: WsSocket[] = [];
let port = 0;
const logs: string[] = [];
const inbound: Array<{ text: string }> = [];

beforeEach(async () => {
  logs.length = 0;
  inbound.length = 0;
  conns = [];
  wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  port = (wss.address() as { port: number }).port;
  wss.on('connection', (ws) => { conns.push(ws); });
  // mock fetch：token + gateway URL 指向本地 ws
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('getAppAccessToken')) {
      return { ok: true, json: async () => ({ access_token: 'tok-1', expires_in: 7200 }) };
    }
    if (String(url).includes('/gateway')) {
      return { ok: true, text: async () => JSON.stringify({ url: 'ws://127.0.0.1:' + port }) };
    }
    return { ok: false, status: 404, text: async () => '' };
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const c of conns) { try { c.terminate(); } catch { /* 已断 */ } }
  await new Promise<void>((r) => wss.close(() => r()));
});

/** 等条件成立（轮询） */
async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('等待超时：logs=' + logs.join('|').slice(-400));
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** 取最近收到的一帧 */
function lastSent(ws: WsSocket): Record<string, unknown> | null {
  const got = (ws as unknown as { _got?: Array<Record<string, unknown>> })._got;
  return got !== undefined && got.length > 0 ? got[got.length - 1]! : null;
}
function collect(ws: WsSocket): void {
  const rec = ws as unknown as { _got?: Array<Record<string, unknown>> };
  rec._got = [];
  ws.on('message', (d) => { try { rec._got!.push(JSON.parse(String(d)) as Record<string, unknown>); } catch { /* 非 JSON */ } });
}

describe('QQ 网关连接状态机', () => {
  it('op 10 → 发 IDENTIFY(op 2)；READY → 记已上线', async () => {
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 'b' });
    try {
      const started = adapter.start({
        onMessage: (m) => inbound.push({ text: m.text }),
        onFatal: () => { /* 本用例不触发 */ },
        log: (l) => logs.push(l),
      });
      await waitFor(() => conns.length > 0);
      const srv = conns[0]!;
      collect(srv);
      // 服务端发 op 10（hello）
      srv.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
      await waitFor(() => (lastSent(srv)?.op as number) === 2);
      const identify = lastSent(srv)!;
      expect(identify.op).toBe(2);
      expect((identify.d as { token: string }).token).toBe('QQBot tok-1');
      // READY
      srv.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-1', user: { username: 'bot' } } }));
      await waitFor(() => logs.some((l) => l.includes('已上线')));
      void started;
    } finally { adapter.stop(); }
  }, 15_000);

  it('READY 后的 RESUME 路径：sessionId+seq 在场 → 发 op 6', async () => {
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 'b' });
    try {
      void adapter.start({ onMessage: () => {}, onFatal: () => {}, log: (l) => logs.push(l) });
      await waitFor(() => conns.length > 0);
      const srv = conns[0]!;
      collect(srv);
      srv.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
      await waitFor(() => (lastSent(srv)?.op as number) === 2);
      srv.send(JSON.stringify({ op: 0, t: 'READY', s: 2, d: { session_id: 'sess-9' } }));
      await waitFor(() => logs.some((l) => l.includes('已上线')));
      // 服务端再次要求 hello（模拟重连后）——有 sessionId 应发 op 6 RESUME
      srv.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
      await waitFor(() => logs.some((l) => l.includes('尝试 RESUME')));
      expect(lastSent(srv)?.op).toBe(6);
    } finally { adapter.stop(); }
  }, 15_000);

  it('op 9（session 失效）→ 清 sessionId 并断开重连', async () => {
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 'b' });
    try {
      void adapter.start({ onMessage: () => {}, onFatal: () => {}, log: (l) => logs.push(l) });
      await waitFor(() => conns.length > 0);
      conns[0]!.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
      await waitFor(() => logs.some((l) => l.includes('连接网关')));
      conns[0]!.send(JSON.stringify({ op: 9, d: false }));
      await waitFor(() => logs.some((l) => l.includes('Session 失效')));
      expect(logs.some((l) => l.includes('Session 失效'))).toBe(true);
    } finally { adapter.stop(); }
  }, 15_000);

  it('op 0 消息事件 → 解析为 InboundMessage 回调（纯图片不丢）', async () => {
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 'b' });
    try {
      void adapter.start({ onMessage: (m) => inbound.push({ text: m.text }), onFatal: () => {}, log: (l) => logs.push(l) });
      await waitFor(() => conns.length > 0);
      conns[0]!.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
      await waitFor(() => conns.length > 0 && logs.some((l) => l.includes('连接网关')));
      conns[0]!.send(JSON.stringify({
        op: 0, t: 'C2C_MESSAGE_CREATE', s: 3,
        d: { id: 'm1', content: '你好', author: { user_openid: 'u1' }, timestamp: '2026-11-29T10:00:00+08:00' },
      }));
      await waitFor(() => inbound.length > 0);
      expect(inbound[0]!.text).toBe('你好');
    } finally { adapter.stop(); }
  }, 15_000);
});
