// @vitest-environment jsdom
// ============================================================
// history-refresh.test.ts —— 会话页手动刷新（刷新钮 / 右键菜单项）
//
// refreshHistory 的四形态语义锁（挂载姿势与 history-top-recheck 同款：feed =
// 真 createFeedCore 挂起型 rpc 桩驱动真实状态机，chatStore / roster = 薄转发）：
//   · direct / single：convergeDialog(force)——请求**不带 fingerprint**（本地
//     直播行可能从未落盘，服务端「未变」也要换回权威行），status converging，
//     收口走首载姿势（isInitialHistoryLoad → 滚底）；
//   · pair：直接重拉首屏（status loading），convKey 对桶键；group：group/history
//     重拉——两者 status watch 早退，装载完显式滚底；
//   · 首屏在途互斥：converging / loading 期间再点刷新 no-op（与上翻同口径）。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ref, computed, nextTick, createApp, h, defineComponent } from 'vue';
import { createFeedCore } from '../client/feed-core.ts';
import { directDialog, pairDialog, groupDialog } from '../client/feed.ts';
import { useConversationHistory, type TranscriptListHandle } from '../client/useConversationHistory.ts';

const stub = vi.hoisted(() => ({ chatStore: null as unknown, feed: null as unknown, roster: null as unknown }));
vi.mock('../client/chatStore.ts', () => ({ useChatStore: () => stub.chatStore }));
vi.mock('../client/feedStore.ts', () => ({ useFeedStore: () => stub.feed }));
vi.mock('ac-client-ui-agents/client/api', () => ({ useRosterCore: () => stub.roster }));

interface Call {
  method: string;
  params: Record<string, unknown> | undefined;
  resolve: (r: unknown) => void;
  reject: (e: unknown) => void;
}

/** 挂起型 rpc 桩：session/history 与 group/history 逐调用挂起（calls[i]） */
function manualRpc() {
  const calls: Call[] = [];
  return {
    calls,
    call(method: string, params?: Record<string, unknown>): Promise<unknown> {
      if (method === 'session/history' || method === 'group/history') {
        return new Promise((resolve, reject) => { calls.push({ method, params, resolve, reject }); });
      }
      return Promise.resolve({});
    },
    onEvent() { return () => undefined; },
  };
}
type Rpc = ReturnType<typeof manualRpc>;

const rowsOf = (ids: string[]) => ids.map((id) => ({ role: 'user', content: id, message_id: id, timestamp: 1000 + Number(id.slice(1)) }));
async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await nextTick();
  await nextTick();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

const SCROLL_HEIGHT = 2000;
const CLIENT_HEIGHT = 500;
const BOTTOM = SCROLL_HEIGHT - CLIENT_HEIGHT;
type Form = 'direct' | 'pair' | 'group';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); });

/** 挂载使用 useConversationHistory 的宿主（三形态同一姿势：feed 真状态机 + jsdom 容器） */
async function mountView(rpc: Rpc, form: Form) {
  const activeAgentId = ref<string | null>('alpha');
  const feed = createFeedCore(rpc as never, () => ({ activeAgentId, agents: ref([]) } as never));
  stub.feed = feed;
  stub.roster = { activeAgentId };
  stub.chatStore = {
    loadHistory: (from: string, to: string, session?: string) => {
      feed.loadHistory(session ? directDialog(to) : directDialog(to), from, to, session);
    },
    loadMoreHistory: () => { const d = feed.activeDialogId.value; if (d) feed.loadMoreHistory(d); },
    get loadingHistory() { return feed.loadingHistory.value; },
    get hasMoreHistory() { return feed.hasMoreHistory.value; },
  };
  const box = document.createElement('div');
  const geo = { scrollTop: 0 };
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => SCROLL_HEIGHT });
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => CLIENT_HEIGHT });
  Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => geo.scrollTop, set: (v: number) => { geo.scrollTop = v; } });
  const transcript = ref<TranscriptListHandle>({
    container: () => box,
    scrollToBottom: () => { geo.scrollTop = BOTTOM; },
    reset: () => {},
    reveal: async () => false,
    holdAcross: async (change) => { await change(); },
  });
  const id = form === 'pair' ? pairDialog('alpha', 'beta') : form === 'group' ? groupDialog('g1') : directDialog('alpha');
  const identity = {
    dialogId: computed(() => id),
    rawMessages: computed(() => feed.getRaw(id)),
    feedDialog: computed(() => feed.getDialog(id)),
    isGroup: ref(form === 'group'),
    isSingle: ref(false),
    isPair: ref(form === 'pair'),
  };
  const props = {
    group: form === 'group' ? { group_id: 'g1' } : null,
    single: null,
    a: form === 'pair' ? 'alpha' : null,
    b: form === 'pair' ? 'beta' : null,
  };
  let history!: ReturnType<typeof useConversationHistory>;
  const Host = defineComponent({
    setup() {
      history = useConversationHistory({ props: props as never, identity: identity as never, transcript });
      return () => h('div');
    },
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp(Host);
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  await flush();
  return { feed, id, geo, history, rpc };
}

/** 首屏落地（direct：session/history 行；pair：同方法对桶键；group：group/history 空页） */
async function landFirstPage(t: Awaited<ReturnType<typeof mountView>>) {
  const c = t.rpc.calls[0];
  if (c.method === 'group/history') c.resolve({ messages: [{ id: 'm1', from: 'alice', content: 'hi', at: 1 }] });
  else c.resolve({ records: rowsOf(['u5', 'u6', 'u7', 'u8', 'u9']), hasMore: true, fingerprint: 'fp1' });
  await flush();
}

describe('refreshHistory', () => {
  it('direct：convergeDialog(force)——请求不带 fingerprint、status converging；收口走首载姿势滚底', async () => {
    const rpc = manualRpc();
    const t = await mountView(rpc, 'direct');
    expect(rpc.calls.length).toBe(1);
    expect(rpc.calls[0].params?.fingerprint).toBeUndefined(); // 首载无指纹
    await landFirstPage(t);
    expect(t.geo.scrollTop).toBe(BOTTOM);
    expect(t.feed.getDialog(t.id)?.historyFingerprint).toBe('fp1');
    t.geo.scrollTop = 30; // 用户上翻
    t.history.refreshHistory();
    expect(rpc.calls.length).toBe(2);
    expect(rpc.calls[1].method).toBe('session/history');
    expect(rpc.calls[1].params?.fingerprint).toBeUndefined(); // force：禁指纹短路（本地有 fp1 也不带）
    expect(rpc.calls[1].params?.turnOffset).toBe(0);
    expect(t.feed.getDialog(t.id)?.status).toBe('converging');
    expect(t.history.firstPageBusy.value).toBe(true);
    // 收口（merged）：滚底（isInitialHistoryLoad 首载姿势）
    rpc.calls[1].resolve({ records: rowsOf(['u5', 'u6', 'u7', 'u8', 'u9', 'u10']), hasMore: true, fingerprint: 'fp2' });
    await flush();
    expect(t.feed.getDialog(t.id)?.status).toBe('ready');
    expect(t.feed.getRaw(t.id).length).toBe(6);
    expect(t.geo.scrollTop).toBe(BOTTOM);
    expect(rpc.calls.length).toBe(2); // 内容满屏 → 不自动续拉
  });

  it('首屏在途互斥：converging 期间再点刷新 no-op；收束静默收敛同样挡', async () => {
    const rpc = manualRpc();
    const t = await mountView(rpc, 'direct');
    await landFirstPage(t);
    // run 收束 → 静默收敛在途（与刷新同一互斥口径）
    t.feed.ingestFrame('run/settled', [{ agent: 'alpha', conversationId: 'alpha~user', run: 'r1', finish: 'completed', text: '' }]);
    await new Promise((r) => setTimeout(r, 30));
    expect(rpc.calls.length).toBe(2);
    t.history.refreshHistory();
    expect(rpc.calls.length).toBe(2); // 挡下
    rpc.calls[1].resolve({ unchanged: true, fingerprint: 'fp1' });
    await flush();
    t.history.refreshHistory();
    expect(rpc.calls.length).toBe(3); // 收口后可刷
    rpc.calls[2].resolve({ unchanged: true, fingerprint: 'fp1' });
    await flush();
  });

  it('pair：直接重拉首屏（对桶键寻址、status loading），装载完滚底；group：group/history 重拉同姿势', async () => {
    const rpc = manualRpc();
    const p = await mountView(rpc, 'pair');
    expect(rpc.calls[0].params?.conversationId).toBe('alpha~beta');
    await landFirstPage(p);
    expect(p.geo.scrollTop).toBe(BOTTOM);
    p.geo.scrollTop = 10;
    p.history.refreshHistory();
    expect(rpc.calls.length).toBe(2);
    expect(rpc.calls[1].params?.conversationId).toBe('alpha~beta');
    expect(p.feed.getDialog(p.id)?.status).toBe('loading');
    expect(p.history.firstPageBusy.value).toBe(true);
    p.history.refreshHistory();
    expect(rpc.calls.length).toBe(2); // 在途互斥
    rpc.calls[1].resolve({ records: rowsOf(['u5', 'u6']) });
    await flush();
    expect(p.geo.scrollTop).toBe(BOTTOM);

    const rpc2 = manualRpc();
    const g = await mountView(rpc2, 'group');
    expect(rpc2.calls[0].method).toBe('group/history');
    expect(rpc2.calls[0].params?.groupId).toBe('g1');
    await landFirstPage(g);
    g.geo.scrollTop = 10;
    g.history.refreshHistory();
    expect(rpc2.calls.length).toBe(2);
    expect(rpc2.calls[1].method).toBe('group/history');
    expect(g.feed.getDialog(g.id)?.status).toBe('loading');
    rpc2.calls[1].resolve({ messages: [{ id: 'm1', from: 'alice', content: 'hi', at: 1 }] });
    await flush();
    expect(g.geo.scrollTop).toBe(BOTTOM);
  });
});
