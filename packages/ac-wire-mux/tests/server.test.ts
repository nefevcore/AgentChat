// ============================================================
// ac-wire-mux/tests/server.test.ts —— MuxServer（cr-2158）
// ready 首帧/世代守卫/流式 item→end/错误帧/取消/并发上限。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import { MuxServer, type LinkFrame, type MuxStreamContext } from '../src/index.ts';

function makeServer(overrides: Partial<ConstructorParameters<typeof MuxServer>[0]> = {}) {
  const frames: LinkFrame[] = [];
  const server = new MuxServer({
    send: (f) => frames.push(f),
    handle: async (payload, ctx) => {
      ctx.item({ echo: payload });
    },
    generation: 1,
    clientId: 'core-1',
    ...overrides,
  });
  return { server, frames };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('MuxServer', () => {
  it('emitReady 下发首帧 mux/ready（协议版本/世代/caps；幂等）', () => {
    const { server, frames } = makeServer();
    server.emitReady();
    server.emitReady();
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe('mux/ready');
    expect(frames[0].data).toMatchObject({ protocol: 1, clientId: 'core-1', generation: 1 });
    expect(Array.isArray(frames[0].data?.caps)).toBe(true);
  });

  it('mux/open → handler 逐条 item → mux/end（帧带世代）', async () => {
    const { server, frames } = makeServer();
    server.emitReady();
    const handled = server.handleFrame({
      type: 'mux/open',
      generation: 1,
      data: { streamId: 's1', endpoint: 'agents/list', payload: { q: 1 } },
    });
    expect(handled).toBe(true);
    await tick();
    const items = frames.filter((f) => f.type === 'mux/item');
    expect(items).toHaveLength(1);
    expect(items[0].data).toMatchObject({ streamId: 's1', payload: { echo: { q: 1 } } });
    expect(items[0].generation).toBe(1);
    const ends = frames.filter((f) => f.type === 'mux/end');
    expect(ends).toHaveLength(1);
    expect(ends[0].data).toMatchObject({ streamId: 's1' });
    expect(server.activeCount()).toBe(0);
  });

  it('无 ready 时收到 open 会先补发 mux/ready（首帧不变量）', async () => {
    const { server, frames } = makeServer();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'x' } });
    expect(frames[0].type).toBe('mux/ready');
    await tick();
  });

  it('旧世代帧一律丢弃（不触发 handler）', async () => {
    const handle = vi.fn();
    const { server, frames } = makeServer({ generation: 3, handle });
    server.emitReady();
    server.handleFrame({ type: 'mux/open', generation: 2, data: { streamId: 'old', endpoint: 'x' } });
    await tick();
    expect(handle).not.toHaveBeenCalled();
    expect(frames.filter((f) => f.type === 'mux/item')).toHaveLength(0);
  });

  it('handler 抛错 → mux/error（带 streamId/code/message），清理活跃流', async () => {
    const { server, frames } = makeServer({
      handle: async () => { throw new Error('boom'); },
    });
    server.emitReady();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'bad' } });
    await tick();
    const err = frames.find((f) => f.type === 'mux/error');
    expect(err?.data).toMatchObject({ streamId: 's1', code: 'protocol', message: 'boom' });
    expect(server.activeCount()).toBe(0);
  });

  it('mux/cancel 中止 handler 并丢弃后续 item', async () => {
    let captured: MuxStreamContext | null = null;
    let release: () => void = () => {};
    const { server, frames } = makeServer({
      handle: async (_payload, ctx) => {
        captured = ctx;
        ctx.item('first');
        await new Promise<void>((r) => { release = r; });
        ctx.item('late');
      },
    });
    server.emitReady();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'slow' } });
    await tick();
    expect(captured!.aborted).toBe(false);
    server.handleFrame({ type: 'mux/cancel', generation: 1, data: { streamId: 's1' } });
    expect(captured!.aborted).toBe(true);
    expect(captured!.item('after-cancel')).toBe(false);
    release();
    await tick();
    expect(frames.filter((f) => f.type === 'mux/item')).toHaveLength(1);
    expect(frames.filter((f) => f.type === 'mux/end')).toHaveLength(0);
    expect(server.activeCount()).toBe(0);
  });

  it('并发流上限 → mux/error refused', async () => {
    const { server, frames } = makeServer({
      maxStreams: 1,
      handle: async (_p, ctx) => { await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r())); },
    });
    server.emitReady();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'x' } });
    await tick();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's2', endpoint: 'x' } });
    const err = frames.find((f) => f.type === 'mux/error');
    expect(err?.data).toMatchObject({ streamId: 's2', code: 'refused' });
    server.close();
    expect(server.activeCount()).toBe(0);
  });

  it('重复 streamId → mux/error protocol；非 mux 帧 handleFrame 返回 false', async () => {
    const { server, frames } = makeServer({
      handle: async (_p, ctx) => { await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r())); },
    });
    expect(server.handleFrame({ type: 'rpc/call' })).toBe(false);
    server.emitReady();
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'x' } });
    server.handleFrame({ type: 'mux/open', generation: 1, data: { streamId: 's1', endpoint: 'x' } });
    const err = frames.find((f) => f.type === 'mux/error');
    expect(err?.data).toMatchObject({ streamId: 's1', code: 'protocol' });
    server.close();
  });
});
