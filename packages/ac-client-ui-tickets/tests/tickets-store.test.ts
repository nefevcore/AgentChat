// ============================================================
// ac-client-ui-tickets/tests/tickets-store.test.ts —— 任务账常驻态（cr-1979 两源 + 事件触发）
//
// 覆盖：两源并联一 refresh / 在途共享 / 事件触发去抖合并（500ms）/ 兜底轮询（60s）/
// digest 短路保引用 / 单源降级 / 重连恢复（onOpen / onEpoch → 两源皆不可用退避重试）/
// 行卸载停止。假 rpc：call 按方法分派；onEvent / onOpen / onEpoch 收 handler 供用例
// 触发并记 disposers。node 环境 document 缺席 → 轮询按页面可见处理。
// ============================================================
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { RpcClientFace } from 'ac-client-runtime';
import {
  createTicketsStore, TICKETS_EVENT_DEBOUNCE_MS, TICKETS_POLL_MS, TICKETS_TRIGGER_EVENTS, type TicketsRpc,
} from '../client/ticketsStore.ts';

type CallFace = RpcClientFace['call'];
type Handler = (type: string, args: unknown[]) => void;

/** impl 同步抛错也走 call 的 reject（async 壳） */
function fakeRpc(impl: (method: string, params?: unknown) => unknown) {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const events = new Set<Handler>();
  const lifecycles = { open: new Set<() => void>(), epoch: new Set<() => void>() };
  const rpc: TicketsRpc = {
    call: (async (method: string, params?: unknown) => {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return impl(method, params);
    }) as CallFace,
    onEvent: (h: Handler) => { events.add(h); return () => { events.delete(h); }; },
    onOpen: (h: () => void) => { lifecycles.open.add(h); return () => { lifecycles.open.delete(h); }; },
    onEpoch: (h: () => void) => { lifecycles.epoch.add(h); return () => { lifecycles.epoch.delete(h); }; },
  };
  return {
    rpc, calls,
    inboundCalls: () => calls.filter((c) => c.method === 'inbound/tickets'),
    leadCalls: () => calls.filter((c) => c.method === 'tasks/list'),
    emit: (type: string) => { for (const h of events) h(type, []); },
    fire: (which: 'open' | 'epoch') => { for (const h of lifecycles[which]) h(); },
    listeners: () => ({ events: events.size, open: lifecycles.open.size, epoch: lifecycles.epoch.size }),
  };
}

const inboundTicket = (ticketId: string, conversationId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ticketId, scope: { channel: 'qq-main', openid: 'u1' }, status: 'working', round: 1, origin: [], decision: ticketId,
  dispatches: [{ requestId: 'r-' + conversationId, conversationId, delivery: 'queue', round: 1 }], blockers: [], interventions: [], createdAt: 1, ...over,
});
const leadTicket = (ticketId: string, conversationId: string, leadId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...inboundTicket(ticketId, conversationId), scope: { channel: 'agent', openid: leadId }, leadId, updatedAt: 1, ...over,
});

/** 缺省回执：inbound 一张进行中票；lead 两张（ld-2 done 仍等人——lead 口径） */
function defaultImpl(method: string): unknown {
  if (method === 'inbound/tickets') return { disabled: false, tickets: [inboundTicket('in-1', 'conv-in')], omitted: 0, reception: [], channels: [] };
  return {
    tasks: [leadTicket('ld-1', 'conv-ld', 'lead-a'), leadTicket('ld-2', 'conv-ld2', 'lead-a', { status: 'done', blockers: [{ interactionId: 'i', requestId: 'r-conv-ld2' }] })],
    total: 2, activeCount: 1, waitingCount: 1, omitted: 0, digest: 'd1',
  };
}

describe('cr-1979 ticketsStore：两源并联 + 事件触发重拉', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('start 首拉两源并联（inbound/tickets + tasks/list 各一次）；ticketOf 两账并查；徽章口径只计 inbound 等人', async () => {
    const f = fakeRpc(defaultImpl);
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(f.inboundCalls()).toHaveLength(1);
    expect(f.leadCalls()).toHaveLength(1);
    expect(store.loaded.value).toBe(true);
    expect(store.snapshot.value?.tickets.map((t) => t.ticketId)).toEqual(['in-1']);
    expect(store.leads.value?.tickets.map((t) => t.leadId)).toEqual(['lead-a', 'lead-a']);
    expect(store.ticketOf('conv-in')?.ticketId).toBe('in-1');
    expect(store.ticketOf('conv-ld2')?.ticketId).toBe('ld-2');
    expect(store.ticketOf('conv-none')).toBeUndefined();
    expect(store.waitingCount.value).toBe(0); // lead 票 ld-2 等人不计（D-3）
    stop();
  });

  it('在途共享：并发 refresh 共用一趟（事件 + 轮询 + 挂载补拉撞在一起只发一对）', async () => {
    const f = fakeRpc(defaultImpl);
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await Promise.all([store.refresh(), store.refresh(), store.refresh()]);
    expect(f.inboundCalls()).toHaveLength(1);
    expect(f.leadCalls()).toHaveLength(1);
    expect(store.refreshing.value).toBe(false);
    stop();
  });

  it('事件触发重拉：触发帧去抖 500ms 合并一次；非触发帧忽略；窗口内不发', async () => {
    const f = fakeRpc(defaultImpl);
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect([...TICKETS_TRIGGER_EVENTS]).toEqual(['subagents/updated', 'tasks/updated', 'durable-interaction/opened', 'durable-interaction/replied', 'durable-interaction/closed']);
    f.emit('llm/delta');
    await vi.advanceTimersByTimeAsync(TICKETS_EVENT_DEBOUNCE_MS);
    expect(f.inboundCalls()).toHaveLength(1);
    f.emit('tasks/updated');
    f.emit('subagents/updated');
    await vi.advanceTimersByTimeAsync(TICKETS_EVENT_DEBOUNCE_MS - 100);
    f.emit('durable-interaction/closed');
    await vi.advanceTimersByTimeAsync(TICKETS_EVENT_DEBOUNCE_MS - 1);
    expect(f.inboundCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.inboundCalls()).toHaveLength(2); // 三帧 → 一次
    expect(f.leadCalls()).toHaveLength(2);
    stop();
  });

  it('兜底轮询 60s：59s 不发、60s 发一次；停后不再轮询', async () => {
    const f = fakeRpc(defaultImpl);
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(TICKETS_POLL_MS).toBe(60_000);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(f.inboundCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.inboundCalls()).toHaveLength(2);
    expect(f.leadCalls()).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.inboundCalls()).toHaveLength(2);
  });

  it('digest 短路：第二轮带上一轮 digest；unchanged → leads 引用不变（inbound 照换新对象）', async () => {
    let reply: unknown = defaultImpl('tasks/list');
    const f = fakeRpc((method) => (method === 'tasks/list' ? reply : defaultImpl(method)));
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(f.leadCalls()[0]?.params).toEqual({ limit: 100 });
    const first = store.leads.value;
    const firstInbound = store.snapshot.value;
    reply = { unchanged: true, digest: 'd1', generatedAt: 1 };
    await store.refresh();
    expect(f.leadCalls()[1]?.params).toEqual({ limit: 100, digest: 'd1' });
    expect(store.leads.value).toBe(first);
    expect(store.snapshot.value).not.toBe(firstInbound);
    stop();
  });

  it('单源降级：tasks/list 抛错 → leads null、inbound 照常（无 previous 不带 digest）；两源皆抛 → 皆 null 且 loaded', async () => {
    const f = fakeRpc((method) => { if (method === 'tasks/list') throw new Error('no route'); return defaultImpl(method); });
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    await store.refresh();
    expect(store.leads.value).toBeNull();
    expect(store.snapshot.value?.tickets).toHaveLength(1);
    expect(store.ticketOf('conv-in')).toBeDefined();
    expect(f.leadCalls()[1]?.params).toEqual({ limit: 100 });
    stop();
    const g = fakeRpc(() => { throw new Error('down'); });
    const s2 = createTicketsStore();
    const stop2 = s2.start(g.rpc);
    await s2.refresh();
    expect(s2.snapshot.value).toBeNull();
    expect(s2.leads.value).toBeNull();
    expect(s2.loaded.value).toBe(true);
    stop2();
  });

  it('重连 / 换代恢复：onOpen / onEpoch 即刷；两源皆不可用 → 退避 2s 重试到成功为止', async () => {
    let down = true;
    const f = fakeRpc((method) => { if (down) throw new Error('boot window'); return defaultImpl(method); });
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(f.inboundCalls()).toHaveLength(1);
    down = false;
    f.fire('open');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.snapshot.value?.tickets).toHaveLength(1);
    // 两源皆不可用：resyncRetry 退避——首拍失败 → 2s 后重试
    down = true;
    f.fire('epoch');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.snapshot.value).toBeNull();
    expect(f.inboundCalls()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(f.inboundCalls()).toHaveLength(3);
    down = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(f.inboundCalls()).toHaveLength(4);
    expect(store.snapshot.value?.tickets).toHaveLength(1);
    stop();
  });

  it('行卸载停止：清轮询、退订事件 / onOpen / onEpoch、丢弃在途去抖', async () => {
    const f = fakeRpc(defaultImpl);
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(f.listeners()).toEqual({ events: 1, open: 1, epoch: 1 });
    f.emit('tasks/updated');
    stop();
    expect(f.listeners()).toEqual({ events: 0, open: 0, epoch: 0 });
    await vi.advanceTimersByTimeAsync(120_000);
    f.emit('tasks/updated');
    f.fire('open');
    await vi.advanceTimersByTimeAsync(TICKETS_EVENT_DEBOUNCE_MS);
    expect(f.inboundCalls()).toHaveLength(1);
  });

  it('行卸载停止：取消在途退避链（两源皆不可用 → 退避排程中 stop → 不再重试、不再用陈旧 rpc）', async () => {
    const f = fakeRpc(() => { throw new Error('boot window'); });
    const store = createTicketsStore();
    const stop = store.start(f.rpc);
    await store.refresh();
    expect(f.inboundCalls()).toHaveLength(1);
    f.fire('open');
    await vi.advanceTimersByTimeAsync(0); // 首拍失败 → 退避 2s 排程中
    expect(f.inboundCalls()).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.inboundCalls()).toHaveLength(2); // 退避重试已被取消（cr-1979 验收 L-1）
  });
});
