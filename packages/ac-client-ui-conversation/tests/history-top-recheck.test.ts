// @vitest-environment jsdom
// ============================================================
// history-top-recheck.test.ts —— 首屏收口补判顶部阈值（cr-1647）
//
// 顶部阈值的续拉触发此前只有滚动事件一条路（useChatShell.onScroll）。两种
// 「视口停在阈值内、仍有更早历史、却无人触发」的形态：
//   ① 首屏请求在途（切回答发装载 / run 收束的静默收敛）时滚到顶——
//      triggerLoadMore 被在途守卫挡下（分页状态未定），收口后无重触发；
//   ② 视口本就停在顶部（泊位复位 / 续拉补偿未把它带离阈值区）时首屏重载
//      收口——内容未变即无 scroll 事件。
// 修法：feed 分区记首屏收口计数（firstPageSettleCount：merged / unchanged /
// 失败皆 +1），视图侧收口时补判——视口在阈值内即补触发一次（四形态经
// onTopThreshold 分发；续拉落地不计，由滚动补偿接管）。
//
// store 门面经 vi.mock 换成受控实例：feed = 真 createFeedCore（挂起型 rpc 桩
// 驱动真实状态机），chatStore / roster = 薄转发。jsdom 无布局：容器几何用
// defineProperty 覆写（scroll-clamp 同款），scrollToBottom 桩同步写 scrollTop。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import { ref, computed, nextTick, createApp, h, defineComponent } from 'vue';
import { createFeedCore } from '../client/feed-core.ts';
import { directDialog, singleDialog } from '../client/feed.ts';
import { useConversationHistory, type TranscriptListHandle } from '../client/useConversationHistory.ts';
import { TOP_THRESHOLD } from '../client/useChatShell.ts';

const stub = vi.hoisted(() => ({ chatStore: null as unknown, feed: null as unknown, roster: null as unknown }));
vi.mock('../client/chatStore.ts', () => ({ useChatStore: () => stub.chatStore }));
vi.mock('../client/feedStore.ts', () => ({ useFeedStore: () => stub.feed }));
vi.mock('ac-client-ui-agents/client/api', () => ({ useRosterCore: () => stub.roster }));

interface Call {
  params: Record<string, unknown> | undefined;
  resolve: (r: unknown) => void;
  reject: (e: unknown) => void;
}

/** 挂起型 rpc 桩：session/history 逐调用挂起（calls[i]），按序手动放行 */
function manualRpc() {
  const calls: Call[] = [];
  return {
    calls,
    call(method: string, params?: Record<string, unknown>): Promise<unknown> {
      if (method === 'session/history') {
        return new Promise((resolve, reject) => { calls.push({ params, resolve, reject }); });
      }
      return Promise.resolve({});
    },
    onEvent() { return () => undefined; },
  };
}
type Rpc = ReturnType<typeof manualRpc>;

const rowsOf = (ids: string[]) => ids.map((id) => ({ role: 'user', content: id, message_id: id, timestamp: 1000 + Number(id.slice(1)) }));
/** 微任务 + 两轮 flush（watch 的 nextTick 补判落地） */
async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await nextTick();
  await nextTick();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCROLL_HEIGHT = 2000;
const CLIENT_HEIGHT = 500;
const SETTLED = [{ agent: 'alpha', conversationId: 'alpha~user', run: 'r1', finish: 'completed', text: '' }];

/** 挂载使用 useConversationHistory 的宿主：feed = 真状态机，transcript = jsdom 容器 */
async function mountView(rpc: Rpc) {
  const activeAgentId = ref<string | null>('alpha');
  const feed = createFeedCore(rpc as never, () => ({ activeAgentId, agents: ref([]) } as never));
  const id = directDialog('alpha');
  stub.feed = feed;
  stub.roster = { activeAgentId };
  stub.chatStore = {
    loadHistory: (from: string, to: string, session?: string) => {
      feed.loadHistory(session ? singleDialog(session) : directDialog(to), from, to, session);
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
    scrollToBottom: () => { geo.scrollTop = SCROLL_HEIGHT - CLIENT_HEIGHT; },
    reset: () => {},
    reveal: async () => false,
    anchorPrepend: () => null,
  });
  const identity = {
    dialogId: computed(() => (activeAgentId.value ? directDialog(activeAgentId.value) : null)),
    rawMessages: computed(() => feed.getRaw(id)),
    feedDialog: computed(() => feed.getDialog(id)),
    isGroup: ref(false),
    isSingle: ref(false),
    isPair: ref(false),
  };
  const props = { group: null, single: null, a: null, b: null };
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
  await flush();
  return { feed, id, geo, history, unmount: () => { app.unmount(); root.remove(); } };
}

/** 首屏落地（5 轮 u5..u9，还有更早历史）→ 首载滚底 */
async function landFirstPage(rpc: Rpc) {
  rpc.calls[0].resolve({ records: rowsOf(['u5', 'u6', 'u7', 'u8', 'u9']), hasMore: true, fingerprint: 'fp1' });
  await flush();
}

describe('首屏收口补判顶部阈值（cr-1647）', () => {
  it('形态①：静默收敛在途时滚到顶（意图被挡下）→ 收口后补触发续拉', async () => {
    const rpc = manualRpc();
    const t = await mountView(rpc);
    expect(rpc.calls.length).toBe(1); // 挂载即首屏装载
    await landFirstPage(rpc);
    expect(t.geo.scrollTop).toBe(SCROLL_HEIGHT - CLIENT_HEIGHT); // 首载滚底：视口在底部
    expect(rpc.calls.length).toBe(1); // 不在阈值内 → 首屏收口不触发
    // run 收束 → 静默收敛在途（首屏请求占住互斥）
    t.feed.ingestFrame('run/settled', SETTLED);
    await tick(30);
    expect(rpc.calls.length).toBe(2);
    expect(t.feed.getDialog(t.id)?.status).toBe('converging');
    // 用户滚到顶：阈值回调被在途守卫挡下——不发请求（此前到此为止，之后无重触发）
    t.geo.scrollTop = TOP_THRESHOLD - 20;
    t.history.onTopThreshold();
    expect(rpc.calls.length).toBe(2);
    // 收口（文件未变 → unchanged）：补判 → 视口仍在阈值内 → 续拉
    rpc.calls[1].resolve({ unchanged: true, fingerprint: 'fp1' });
    await flush();
    expect(rpc.calls.length).toBe(3);
    expect(rpc.calls[2].params?.turnOffset).toBe(5);
    rpc.calls[2].resolve({ records: rowsOf(['u0', 'u1', 'u2', 'u3', 'u4']), hasMore: false });
    await flush();
    expect(rpc.calls.length).toBe(3); // 续拉落地不补判
    expect(t.feed.getRaw(t.id).length).toBe(10);
    t.unmount();
  });

  it('反向：收口时视口不在阈值内 → 不补触发', async () => {
    const rpc = manualRpc();
    const t = await mountView(rpc);
    await landFirstPage(rpc);
    t.feed.ingestFrame('run/settled', SETTLED);
    await tick(30);
    t.geo.scrollTop = TOP_THRESHOLD + 200; // 用户停在阈值区之下
    rpc.calls[1].resolve({ unchanged: true, fingerprint: 'fp1' });
    await flush();
    expect(rpc.calls.length).toBe(2);
    t.unmount();
  });

  it('形态②：视口本就停在顶部时首屏重载收口（merged，保留更早页）→ 补触发续拉', async () => {
    const rpc = manualRpc();
    const t = await mountView(rpc);
    await landFirstPage(rpc);
    // 上翻加载一页；jsdom 内容高度恒定，补偿后视口仍停在阈值内
    t.geo.scrollTop = 30;
    t.history.onTopThreshold();
    expect(rpc.calls.length).toBe(2);
    rpc.calls[1].resolve({ records: rowsOf(['u0', 'u1', 'u2', 'u3', 'u4']), hasMore: true });
    await flush();
    expect(rpc.calls.length).toBe(2); // 续拉落地不计（否则与空页响应成环）
    // run 收束 → 收敛在途 → 全量首屏落地（同键重叠，更早页保留；内容未变无 scroll 事件）
    t.feed.ingestFrame('run/settled', SETTLED);
    await tick(30);
    expect(rpc.calls.length).toBe(3);
    rpc.calls[2].resolve({ records: rowsOf(['u5', 'u6', 'u7', 'u8', 'u9']), hasMore: true, fingerprint: 'fp2' });
    await flush();
    expect(t.feed.getRaw(t.id).length).toBe(10); // 更早页在，未塌回最近一页
    expect(rpc.calls.length).toBe(4); // 收口（merged）→ 补判 → 续拉
    expect(rpc.calls[3].params?.turnOffset).toBe(10);
    rpc.calls[3].resolve({ records: [], hasMore: false });
    await flush();
    t.unmount();
  });
});
