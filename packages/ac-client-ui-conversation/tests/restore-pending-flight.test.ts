// ============================================================
// restore-pending-flight.test.ts —— pending 交互恢复在途共享（cr-1776）：
// 首屏 init 直发 + onOpen 同拍只发一趟 interaction/list；一趟载荷按 kind
// 分发两列（approval / ask_questions）；落定后再触发（onOpen / resync）
// 发新航班。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
});

interface RecordedCall { method: string; params?: Record<string, unknown> }

/** 记录 rpc 调用 + interaction/list 航班悬停的桩（release 放闸才落定）；
 *  onOpen 订阅可重复触发（首屏 / 重连），事件处理器可注入 resync 信令。 */
function recordingRpc() {
  const calls: RecordedCall[] = [];
  const opens: Array<() => void> = [];
  const handlers: Array<(type: string, args: unknown[]) => void> = [];
  let payload: unknown[] = [];
  let release: () => void = () => {};
  let gate = new Promise<void>((r) => { release = r; });
  return {
    calls,
    opens,
    /** 换一份待发载荷并重新关闸（下一航班用） */
    arm(next: unknown[]) { payload = next; gate = new Promise<void>((r) => { release = r; }); },
    release: () => release(),
    emit: (type: string, args: unknown[] = []) => { for (const h of handlers) h(type, args); },
    call(method: string, params?: Record<string, unknown>) {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      if (method === 'agents/list') return Promise.resolve({ agents: [{ id: 'alpha' }] });
      if (method === 'conversation/stats') return Promise.resolve({ running: [] });
      if (method === 'interaction/list') return gate.then(() => ({ interactions: payload }));
      return Promise.resolve({});
    },
    onEvent(handler: (type: string, args: unknown[]) => void) { handlers.push(handler); return () => undefined; },
    onOpen(handler: () => void) { opens.push(handler); return () => undefined; },
    onAck() { return () => undefined; },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 10));
const listCalls = (rpc: { calls: RecordedCall[] }) => rpc.calls.filter((c) => c.method === 'interaction/list');

/** durable store 行形（interaction/list 返回原行：payload 内装 kind 专属载荷） */
const approvalRow = (id: string, createdAt: number) => ({ id, kind: 'approval', owner: 'alpha', createdAt, payload: { tool: 'bash', args: 'ls', need: '提权' } });
const askRow = (id: string, createdAt: number) => ({ id, kind: 'ask_questions', owner: 'alpha', createdAt, payload: { questions: [{ question: '选哪个？', options: ['A', 'B'] }] } });

function setup(rpc: ReturnType<typeof recordingRpc>) {
  const roster = new RosterCore();
  const feed = feedCore.createFeedCore(rpc as never, () => roster);
  const core = chatCore.createChatCore(reactive(feed) as never, rpc as never, () => roster);
  return { roster, core };
}

describe('pending 恢复在途共享（cr-1776）', () => {
  it('首屏 init 直发 + onOpen 同拍只发一趟 interaction/list；一趟载荷按 kind 分发两列；落定后 onOpen 再发是新航班', async () => {
    const rpc = recordingRpc();
    rpc.arm([approvalRow('apr-1', 2000), askRow('ask-1', 1000)]);
    const { roster, core } = setup(rpc);
    core.init(); // 首屏：restorePending 直发（航班悬停）
    for (const h of rpc.opens) h(); // socket 打开：onOpen 同拍再触发
    await tick();
    expect(listCalls(rpc).length).toBe(1);
    expect(listCalls(rpc)[0]!.params).toEqual({ state: 'pending' });
    rpc.release();
    await tick();
    // 两列各自恢复（上下文路由：无 key 行回落 owner 匹配）
    roster.selectAgent('alpha');
    expect(core.approval.value?.interaction_id).toBe('apr-1');
    expect(core.approval.value?.tool).toBe('bash');
    expect(core.pendingInteractions.value.map((p) => p.interaction_id)).toEqual(['ask-1']);
    expect(core.interaction.value?.interaction_id).toBe('ask-1');
    // 航班落定即释放：再次 onOpen（重连）发新航班；对账真源——快照里没有的旧条目剔除
    rpc.arm([askRow('ask-2', 3000)]);
    for (const h of rpc.opens) h();
    await tick();
    expect(listCalls(rpc).length).toBe(2);
    rpc.release();
    await tick();
    expect(core.pendingInteractions.value.map((p) => p.interaction_id)).toEqual(['ask-2']);
    expect(core.approval.value).toBeNull();
  });

  it('remote/resync 与在途航班同拍 → 不另发；航班落定后 resync → 新航班', async () => {
    const rpc = recordingRpc();
    rpc.arm([]);
    const { core } = setup(rpc);
    core.init();
    rpc.emit('remote/resync'); // 航班在途：并入同一趟
    await tick();
    expect(listCalls(rpc).length).toBe(1);
    rpc.release();
    await tick();
    rpc.emit('remote/resync'); // 航班已落定：信令触发新航班
    await tick();
    expect(listCalls(rpc).length).toBe(2);
    rpc.release();
    await tick();
  });
});
