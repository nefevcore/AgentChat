// @vitest-environment jsdom
// ============================================================
// rpc-wire.test.ts —— 浏览器 wire 事件帧解包测试
//
// 不变量：批帧在 wire 入口展开为逐帧 llm/delta（参数序 [input(投影), chunk, meta]）。
// llm/delta-batch 是 stream-bridge 经 LlmDeltaBatcher 合帧的下行词汇——
// 若原样到达 feed-core（只认 case 'llm/delta'），流式 delta 会被全部静默丢弃。
// notify（cr-2120）：单向上行——线形仍是 rpc/call（宿主入站只分发该型）：method =
// 帧名、params { args }、每拍新铸 requestId（宿主 method+requestId 30s 去重窗）且
// 不登记 pending（回执由结果路由静默丢弃）；panel/presence 在场回报的发送面；
// 断线静默（不入重连队列——在场靠周期重报补齐）。
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import { wireRpcBrowser, setWireSocketFactory, RECONNECT_BASE_MS } from '../client/rpc-wire.ts';
// jsdom location 自带（ws URL 构造用）；vitest 单测间单例跨用例共享，
// disposeForTest 不在 beforeEach 调——onEvent 卸载靠返回的 disposer缺失无碍（hook 幂等累积不破坏断言面）

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 1; // OPEN（构造即通——惰性建连不需要握手态机）
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  sent: string[] = [];
  constructor() {
    FakeWebSocket.instances.push(this);
    // 处理器在 socket() 内构造后同步挂载——微任务时点触发 open（建连即通）
    queueMicrotask(() => this.onopen?.());
  }
  send(text: string): void { this.sent.push(text); }
  close(): void { this.readyState = 3; }
  /** 注入一帧下行 */
  feed(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

/** 客户端当前持有的 socket（socket() 惰性建连自建实例——本地 new 不是它） */
function currentSocket(): FakeWebSocket {
  return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
}

describe('rpc-wire 批帧解包', () => {
  beforeEach(() => {
    setWireSocketFactory(FakeWebSocket as unknown as typeof WebSocket);
  });

  it('llm/delta-batch 展开为逐帧 llm/delta（feed-core 可消费参数序）', () => {
    const got: Array<[string, unknown[]]> = [];
    wireRpcBrowser.onEvent((type, args) => got.push([type, args]));
    currentSocket().feed({
      type: 'llm/delta-batch',
      data: { args: [{ deltas: [['__standard__', { delta: '你' }, { agent: 'a' }], ['__standard__', { delta: '好' }, { agent: 'a' }]] }] },
    });
    expect(got.map(([t]) => t)).toEqual(['llm/delta', 'llm/delta']);
    expect(got[0][1]).toEqual(['__standard__', { delta: '你' }, { agent: 'a' }]);
  });

  it('普通事件帧原样直转（解包不改变非批帧行为）', () => {
    const got: Array<[string, unknown[]]> = [];
    wireRpcBrowser.onEvent((type, args) => got.push([type, args]));
    currentSocket().feed({ type: 'llm/delta-end', data: { args: [{ model: 'm', meta: {} }, {}] } });
    expect(got).toEqual([['llm/delta-end', [{ model: 'm', meta: {} }, {}]]]);
  });

  it('rpc/result 路由不因事件面改动受扰', async () => {
    const ws = currentSocket();
    const p = wireRpcBrowser.call('conversation/stats', undefined, 'req-1', 1000);
    await new Promise((r) => setTimeout(r, 0)); // send 在 socket() 的微任务链上
    expect(JSON.parse(ws.sent[0]).data.method).toBe('conversation/stats');
    ws.feed({ type: 'rpc/result', data: { requestId: 'req-1', ok: true, result: { busy: 0 } } });
    await expect(p).resolves.toEqual({ busy: 0 });
  });

  it('RECONNECT_BASE_MS 导出面维持（重连语义未动）', () => {
    expect(RECONNECT_BASE_MS).toBe(2000);
  });

  it('WS_READY epoch 变化触发换代钩子（同代不触发）', async () => {
    const fired: number[] = [];
    const off = wireRpcBrowser.onEpoch(() => fired.push(1));
    const ws = currentSocket();
    // 首连基线（lastEpoch 空 → 记录不触发）
    ws.feed({ type: 'ws/ready', data: { protocol: 1, connId: 'c1', epoch: 'e1' } });
    expect(fired).toHaveLength(0);
    // 同代重连（网络闪断）→ 不触发
    ws.feed({ type: 'ws/ready', data: { protocol: 1, connId: 'c2', epoch: 'e1' } });
    expect(fired).toHaveLength(0);
    // 宿主换代 → 触发
    ws.feed({ type: 'ws/ready', data: { protocol: 1, connId: 'c3', epoch: 'e2' } });
    expect(fired).toHaveLength(1);
    off();
  });

  it('reconcile 触发换代恢复链（onEpoch）——不触发 onOpen、单订阅者异常不殃及', () => {
    const epoch: number[] = [];
    const opened: number[] = [];
    const offEpoch = wireRpcBrowser.onEpoch(() => epoch.push(1));
    const offThrow = wireRpcBrowser.onEpoch(() => { throw new Error('boom'); });
    const offAfter = wireRpcBrowser.onEpoch(() => epoch.push(2));
    const offOpen = wireRpcBrowser.onOpen(() => opened.push(1));
    wireRpcBrowser.reconcile();
    expect(epoch).toEqual([1, 2]);
    expect(opened).toEqual([]);
    offEpoch(); offThrow(); offAfter(); offOpen();
  });

  it('notify：rpc/call 线形（method + params.args + 每拍新 requestId，不登记 pending）；回执静默；非 OPEN 静默丢弃', async () => {
    // 本用例置末：断线分支把当前 socket 置为非 OPEN，后续用例的 currentSocket 语义会变
    wireRpcBrowser.onEvent(() => undefined); // 有订阅即拉起连接（FakeWebSocket 构造即 OPEN）
    await new Promise((r) => setTimeout(r, 0));
    const ws = currentSocket();
    const before = ws.sent.length;
    const entry = { key: 'user~alpha', types: [{ type: 'checklist', uses: [] }] };
    wireRpcBrowser.notify('panel/presence', [entry]);
    wireRpcBrowser.notify('panel/presence', [{ key: 'user~alpha', types: [] }, { key: 'sid-9', types: entry.types }]);
    expect(ws.sent).toHaveLength(before + 2);
    const f1 = JSON.parse(ws.sent[before]) as { type: string; data: { method: string; requestId: string; params: unknown } };
    const f2 = JSON.parse(ws.sent[before + 1]) as typeof f1;
    // 宿主只分发 rpc/call：method = 帧名、params = { args }（多条目同帧）
    expect(f1.type).toBe('rpc/call');
    expect(f1.data.method).toBe('panel/presence');
    expect(f1.data.params).toEqual({ args: [entry] });
    expect(f2.data.params).toEqual({ args: [{ key: 'user~alpha', types: [] }, { key: 'sid-9', types: entry.types }] });
    // 每拍 requestId 不同（宿主 method+requestId 30s 去重窗——同 id 重放会被吞）
    expect(typeof f1.data.requestId).toBe('string');
    expect(f1.data.requestId.length).toBeGreaterThan(0);
    expect(f2.data.requestId).not.toBe(f1.data.requestId);
    // 回执无人认领：结果路由静默丢弃（不抛、不误配到在途 call）
    expect(() => ws.feed({ type: 'rpc/result', data: { requestId: f1.data.requestId, ok: true, result: { delivered: 1 } } })).not.toThrow();
    // 断线：readyState 非 OPEN → 静默
    ws.readyState = 3;
    const n = ws.sent.length;
    expect(() => wireRpcBrowser.notify('panel/presence', [])).not.toThrow();
    expect(ws.sent).toHaveLength(n);
    ws.readyState = 1; // 复位（单例跨用例共享）
  });
});
