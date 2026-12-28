// ============================================================
// ac-wire-mux/tests/mux.test.ts —— Carrier/Rpc/Mux/Client 分层与逻辑流
// （cr-2152）：ready 世代超时/协议校验、open/item/end/cancel、旧世代丢弃、
// 链路关闭收束、换代重连、业务错/传输错分离、follow 首帧 snapshot。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import {
  CarrierError, RpcRemoteError, RpcLayer, MuxLayer, MuxClient,
  type Carrier, type LinkFrame, type MuxLink, type CallOptions,
} from '../src/index.ts';

class MemoryLink implements MuxLink {
  sent: LinkFrame[] = [];
  private msgHandlers = new Set<(f: LinkFrame) => void>();
  private closeHandlers = new Set<(reason: string) => void>();
  closed = false;
  send(frame: LinkFrame): void { this.sent.push(frame); }
  close(reason = 'client-close'): void {
    if (this.closed) return;
    this.closed = true;
    for (const h of [...this.closeHandlers]) h(reason);
  }
  onMessage(h: (f: LinkFrame) => void): () => void {
    this.msgHandlers.add(h);
    return () => { this.msgHandlers.delete(h); };
  }
  onClose(h: (reason: string) => void): () => void {
    this.closeHandlers.add(h);
    return () => { this.closeHandlers.delete(h); };
  }
  serverSend(frame: LinkFrame): void {
    for (const h of [...this.msgHandlers]) h(frame);
  }
}

function readyFrame(generation = 1): LinkFrame {
  return { type: 'mux/ready', data: { protocol: 1, clientId: 'c1', generation, caps: ['stream', 'follow'] } };
}

describe('MuxLayer：ready 世代不变量', () => {
  it('首帧 ready 前不处理数据帧；超时 → CarrierError timeout', async () => {
    vi.useFakeTimers();
    const link = new MemoryLink();
    const mux = new MuxLayer(link, { readyTimeoutMs: 50 });
    const assertion = expect(mux.ready()).rejects.toMatchObject({ code: 'timeout', transient: true });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
    mux.close();
    vi.useRealTimers();
  });

  it('协议版本不匹配 → protocol 错误；正常 ready 返回 generation/caps', async () => {
    const link = new MemoryLink();
    const mux = new MuxLayer(link);
    link.serverSend({ type: 'mux/ready', data: { protocol: 2, generation: 1 } });
    await expect(mux.ready()).rejects.toMatchObject({ code: 'protocol' });
    mux.close();

    const link2 = new MemoryLink();
    const mux2 = new MuxLayer(link2);
    link2.serverSend(readyFrame(7));
    const ready = await mux2.ready();
    expect(ready).toMatchObject({ protocol: 1, generation: 7, clientId: 'c1' });
    expect(ready.caps).toContain('stream');
    mux2.close();
  });
});

describe('MuxLayer：逻辑流 open/item/end/cancel', () => {
  it('open → item/end → collect 完整收齐；上行 item/end/cancel 帧形正确', async () => {
    const link = new MemoryLink();
    const mux = new MuxLayer(link);
    link.serverSend(readyFrame(2));
    await mux.ready();
    const stream = await mux.openStream('http/stream', { path: '/x' });
    const open = link.sent.find((f) => f.type === 'mux/open');
    expect(open).toMatchObject({
      type: 'mux/open',
      generation: 2,
      data: { endpoint: 'http/stream', payload: { path: '/x' } },
    });
    const streamId = open!.data!.streamId as string;
    link.serverSend({ type: 'mux/item', generation: 2, data: { streamId, payload: 'a' } });
    link.serverSend({ type: 'mux/item', generation: 2, data: { streamId, payload: 'b' } });
    link.serverSend({ type: 'mux/end', generation: 2, data: { streamId } });
    expect(await stream.collect()).toEqual(['a', 'b']);
    expect(mux.openStreamCount()).toBe(0);

    // 上行 item/end
    const s2 = await mux.openStream('upload');
    s2.sendItem('chunk-1');
    s2.end();
    const up = link.sent.filter((f) => f.data?.streamId === s2.streamId);
    expect(up.map((f) => f.type)).toEqual(['mux/open', 'mux/item', 'mux/end']);

    // 取消：上行 mux/cancel + 本地等待者立即失败
    const s3 = await mux.openStream('slow');
    const pending = s3.collect();
    s3.cancel('user');
    await expect(pending).rejects.toMatchObject({ code: 'disconnected' });
    expect(link.sent.some((f) => f.type === 'mux/cancel' && f.data?.streamId === s3.streamId)).toBe(true);
    mux.close();
  });

  it('旧世代帧丢弃（generation < 当前）', async () => {
    const link = new MemoryLink();
    const mux = new MuxLayer(link);
    link.serverSend(readyFrame(5));
    await mux.ready();
    const stream = await mux.openStream('ep');
    const sid = stream.streamId;
    link.serverSend({ type: 'mux/item', generation: 4, data: { streamId: sid, payload: 'stale' } });
    link.serverSend({ type: 'mux/item', generation: 5, data: { streamId: sid, payload: 'fresh' } });
    link.serverSend({ type: 'mux/end', generation: 5, data: { streamId: sid } });
    expect(await stream.collect()).toEqual(['fresh']);
    mux.close();
  });

  it('服务端 mux/error 以协议错误收束流', async () => {
    const link = new MemoryLink();
    const mux = new MuxLayer(link);
    link.serverSend(readyFrame(1));
    await mux.ready();
    const stream = await mux.openStream('ep');
    link.serverSend({ type: 'mux/error', data: { streamId: stream.streamId, code: 'refused', message: 'no auth' } });
    await expect(stream.collect()).rejects.toMatchObject({ code: 'refused', transient: false });
    mux.close();
  });

  it('链路关闭 / 换代重连：在途流以 transient 错误收束，新世代可开新流', async () => {
    const link = new MemoryLink();
    const mux = new MuxLayer(link);
    link.serverSend(readyFrame(1));
    await mux.ready();
    const old = await mux.openStream('ep');
    const oldPending = old.collect();
    const link2 = new MemoryLink();
    const reconnectPromise = mux.reconnect(link2);
    await expect(oldPending).rejects.toMatchObject({ code: 'disconnected', transient: true });
    link2.serverSend(readyFrame(3));
    const ready = await reconnectPromise;
    expect(ready.generation).toBe(3);
    const fresh = await mux.openStream('ep2');
    expect(link2.sent.find((f) => f.type === 'mux/open')?.generation).toBe(3);
    link2.serverSend({ type: 'mux/item', generation: 3, data: { streamId: fresh.streamId, payload: 1 } });
    link2.serverSend({ type: 'mux/end', generation: 3, data: { streamId: fresh.streamId } });
    expect(await fresh.collect()).toEqual([1]);
    // 关闭链路：再开流失败
    link2.close('boom');
    await expect(mux.openStream('x')).rejects.toMatchObject({ code: 'disconnected' });
    mux.close();
  });
});

class FakeCarrier implements Carrier {
  calls: Array<{ endpoint: string; payload?: unknown }> = [];
  callImpl: (endpoint: string, payload?: unknown, opts?: CallOptions) => Promise<unknown> = async () => ({ ok: true, value: 'ok' });
  link: MemoryLink = new MemoryLink();
  async call(endpoint: string, payload?: unknown, opts?: CallOptions): Promise<unknown> {
    this.calls.push({ endpoint, payload });
    return this.callImpl(endpoint, payload, opts);
  }
  async openLink(): Promise<MuxLink> {
    setTimeout(() => this.link.serverSend(readyFrame(1)), 0);
    return this.link;
  }
}

describe('RpcLayer / MuxClient：错误分类与 follow 门面', () => {
  it('业务错 → RpcRemoteError；传输错 → CarrierError；ok 信封解包', async () => {
    const c = new FakeCarrier();
    const rpc = new RpcLayer(c);
    expect(await rpc.call('agents/list')).toBe('ok'); // {ok:true,value}
    c.callImpl = async () => ({ ok: false, error: { code: 'denied', message: 'nope' } });
    await expect(rpc.call('x')).rejects.toBeInstanceOf(RpcRemoteError);
    c.callImpl = async () => { throw new Error('socket gone'); };
    await expect(rpc.call('x')).rejects.toMatchObject({ code: 'disconnected' });
    c.callImpl = async () => { throw new CarrierError('refused', 'refused'); };
    await expect(rpc.call('x')).rejects.toMatchObject({ code: 'refused' });
  });

  it('MuxClient.connect 等 ready；follow 取首帧 snapshot', async () => {
    const c = new FakeCarrier();
    const { client, ready } = await MuxClient.connect(c);
    expect(ready.generation).toBe(1);
    const followPromise = client.follow('sess-1');
    // 等 openStream 发出 mux/open
    await new Promise((r) => setTimeout(r, 0));
    const open = c.link.sent.find((f) => f.type === 'mux/open' && f.data?.endpoint === 'session/follow');
    expect(open).toBeTruthy();
    const sid = open!.data!.streamId as string;
    c.link.serverSend({ type: 'mux/item', data: { streamId: sid, payload: { cursor: 5, latestSeq: 5 } } });
    const handle = await followPromise;
    expect(await handle.snapshot).toEqual({ cursor: 5, latestSeq: 5 });
    c.link.serverSend({ type: 'mux/item', data: { streamId: sid, payload: { seq: 6 } } });
    c.link.serverSend({ type: 'mux/end', data: { streamId: sid } });
    // 流队列保留已收到的首帧 snapshot（多播面）——迭代面看到完整帧序
    expect(await handle.stream.collect()).toEqual([{ cursor: 5, latestSeq: 5 }, { seq: 6 }]);
    client.close();
  });
});
