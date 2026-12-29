// @vitest-environment jsdom
// ============================================================
// archive-request-live.test.ts —— 归档整理请求的直播可见性（cr-2176 2026-12-29）
//
// 用户现场（ABAP 会话）：「归档请求触发的时候，没有注入上下文，等跑完一步
// 或整 run 的时候才会出现」。两层根因各锁一条：
//  ① 请求行是 deliverRow 直落（不经 loop 消费点）——archive 行此前不发任何
//     直播帧，前端要等下一次重拉才见请求卡与「正在整理」态。现在落账即发
//     session/context-injected（同锚同 run 键）→ 帧到窗即占位轮 + 正在整理；
//     读侧投影行（fold 恒归口）同形。
//  ② cr-2141 占位轮在非流式态下创建 → 链栏折叠位初始化为「历史轮默认折叠」
//     ——首步到达后同键复用组件实例，流式链栏停留在折叠态，链头注入卡与思考
//     过程全部不可见。现在出生于占位形态的轮在流式链首次在场时默认展开；
//     用户手动切换过（停靠位）则尊重。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive, createApp, h } from 'vue';
import { createPinia } from 'pinia';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');
let feedFns: typeof import('../client/feed.ts');
let chatOps: typeof import('../client/chatOps.ts');
let itemsMod: typeof import('../client/useTurnDisplayItems.ts');
let parking: typeof import('../client/viewParking.ts');
let listMod: { default: unknown };
import { toHistoryMessages } from '../client/historyApi.ts';

const SID = '01a2bf91-14ea-78bd-bb39-3f83ce55ae08';
const DIALOG = 'single:' + SID;
const REQ = 'archive-run-1798527796719';
const A = 'run-' + REQ; // 整理轮 id = 'run-' + 请求 requestId（archive 行派生，fold 归口同键）

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
  feedFns = await import('../client/feed.ts');
  chatOps = await import('../client/chatOps.ts');
  itemsMod = await import('../client/useTurnDisplayItems.ts');
  parking = await import('../client/viewParking.ts');
  listMod = await import('../client/TranscriptList.vue');
  chatOps.chatPresence.knownSingles.add(SID);
});

/** 上一 run 已收束的 single 会话（历史行带 turnId）+ 直播帧面 */
async function setup() {
  const state = { records: [] as unknown[] };
  const handlers: Array<(t: string, a: unknown[]) => void> = [];
  const rpc = {
    call(method: string) {
      if (method === 'session/history') return Promise.resolve({ records: state.records, total: state.records.length, hasMore: false });
      if (method === 'conversation/stats') return Promise.resolve({ running: [] });
      return Promise.resolve({});
    },
    onEvent(h: (t: string, a: unknown[]) => void) { handlers.push(h); return () => undefined; },
    onOpen() { return () => undefined; },
    onAck() { return () => undefined; },
  };
  const roster = new RosterCore();
  const feed = feedCore.createFeedCore(rpc as never, () => roster);
  const core = chatCore.createChatCore(reactive(feed) as never, rpc as never, () => roster);
  core.init();
  core.setSingleContext(SID, 'alpha');
  state.records = [
    { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: 1000 },
    { role: 'agent', content: '等回归完成通知就继续。', agent_id: 'alpha', message_id: 'm1', run: 'P', turnId: 'P', timestamp: 3000, steps: [{ content: '等回归完成通知就继续。', stepId: 'P:0', ts: 3000 }] },
  ];
  feed.loadHistory(feedFns.singleDialog(SID), 'user', 'alpha', SID);
  await new Promise((r) => setTimeout(r, 30));
  const fire = (t: string, a: unknown[]) => { for (const h of handlers) h(t, a); };
  const request = () => fire('session/context-injected', [SID, 'alpha', { source: 'archive-review-request', label: '归档整理请求', injectionId: REQ, run: A, bytes: 1200 }]);
  const request2 = () => fire('session/context-injected', [SID, 'alpha', { source: 'archive-review-request', label: '归档整理请求', injectionId: REQ + '-2', run: 'run-' + REQ + '-2', bytes: 1200 }]);
  const started = () => fire('loop/run-started', [{ agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: A, origin: 'archive' }]);
  const datetime = () => fire('session/context-injected', [SID, 'alpha', { source: 'datetime', label: '时间信息', injectionId: 'inj-dt', run: A, bytes: 47 }]);
  const firstStep = () => fire('llm/delta', [{ model: 'm', meta: { agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: A, stepId: A + ':0' } }, { reasoning: 'Let me write the digest' }]);
  const turns = () => feedFns.buildTurns(feed.getRaw(DIALOG as never), true);
  return { feed, state, fire, request, request2, started, datetime, firstStep, turns };
}

describe('cr-2176 ①：归档请求帧到窗即占位轮 + 正在整理', () => {
  it('请求帧（run 键 = 整理轮）→ 占位轮挂「归档整理请求」，正在整理点亮；整理轮起步后时间信息同组 ×2', async () => {
    const t = await setup();
    t.feed.setActiveSingle(SID as never);
    t.request(); // 上一 run 收束后、整理轮起步前（busy 排队窗口）
    await new Promise((r) => setTimeout(r, 20));
    expect(t.feed.archivePending.value).toBe(true);
    let turns = t.turns();
    const ph = turns.find((x) => x.turnId === A)!;
    expect(ph.steps).toEqual([]);
    expect(ph.injects?.map((c) => [c.label, c.afterStep, c.runId])).toEqual([['归档整理请求', 0, A]]);
    t.started(); t.datetime();
    await new Promise((r) => setTimeout(r, 20));
    turns = t.turns();
    expect(turns.find((x) => x.turnId === A)?.injects?.map((c) => c.label)).toEqual(['归档整理请求', '时间信息']);
    // 「正在整理」熄灭只认整理轮自身收束：收束点触发的归档，请求帧之后紧跟触发
    // run（上一轮 P）自己的 run/settled——不得熄灭；整理轮 A 的收束才熄灭
    t.fire('run/settled', [{ agent: 'alpha', conversationId: SID, run: 'P', finish: 'completed', text: '' }]);
    expect(t.feed.archivePending.value).toBe(true);
    t.fire('run/settled', [{ agent: 'alpha', conversationId: SID, run: A, finish: 'completed', text: '' }]);
    expect(t.feed.archivePending.value).toBe(false);
    // 整理轮缺席形态（载体缺席 / 投递失败直接落边界）：archive/completed 收口
    t.request2();
    expect(t.feed.archivePending.value).toBe(true);
    t.fire('archive/completed', [{ agentId: 'alpha', conversationId: SID, archived: 1, reason: 'carrier-absent' }]);
    expect(t.feed.archivePending.value).toBe(false);
  });

  it('刷新投影行同形：带 run 键的请求行（fold 恒归口）+ 时间信息行，整理轮尚无步 → 同占位轮', () => {
    const rows = [
      { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: 1000 },
      { role: 'agent', content: '上一轮', agent_id: 'alpha', message_id: 'm1', run: 'P', turnId: 'P', timestamp: 3000 },
      { role: 'context', content: '[归档整理] …', source: 'archive-review-request', label: '归档整理请求', agent_id: 'alpha', message_id: REQ, timestamp: 3500, run: A, bytes: 1200 },
      { role: 'context', content: '[当前时间] …', source: 'datetime', label: '时间信息', agent_id: 'alpha', message_id: 'inj-dt', timestamp: 3510, run: A, bytes: 47 },
    ] as never;
    const turns = feedFns.buildTurns(toHistoryMessages(rows, SID).map((r) => feedFns.historyRowToChatMessage(r)));
    const ph = turns.find((x) => x.turnId === A)!;
    expect(ph.agent_id).toBe('alpha');
    expect(ph.injects?.map((c) => [c.label, c.content !== undefined])).toEqual([['归档整理请求', true], ['时间信息', true]]);
  });
});

describe('cr-2176 ②：占位轮 → 真轮同键复用，流式链栏默认展开（链头注入卡可见）', () => {
  function mountList(feed: ReturnType<typeof feedCore.createFeedCore>) {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const itemsRef = itemsMod.useTurnDisplayItems(feed.getTurns(DIALOG as never));
    const app = createApp({ render: () => h(listMod.default as never, {
      items: itemsRef.value, messageCount: itemsRef.value.length, streamingTailLen: 0,
      onTopThreshold: () => {}, loading: false, firstLoadPending: false,
      emptyText: '空', showActions: false, settingsAgentId: 'user', conversationId: SID, bottomInset: 0, bottomTail: 0,
    }) });
    app.use(createPinia());
    app.mount(root);
    return { root, app };
  }
  const archiveTurnDom = (root: HTMLElement) => Array.from(root.querySelectorAll('.turn-item')).find((el) => (el.querySelector('.chain-header .cl-title')?.textContent || '').includes('思考过程') || el.querySelector('.inject-group') || el.querySelector('.inject-card'));

  it('占位（卡可见）→ 首步到达 → 链栏自动展开，链头「上下文注入 ×2」在 DOM', async () => {
    parking.__clearViewParkingForTest();
    const t = await setup();
    const { root, app } = mountList(t.feed);
    try {
      t.request(); t.started(); t.datetime();
      await new Promise((r) => setTimeout(r, 30));
      expect(root.querySelectorAll('.turn-item.turn-left .inject-card').length).toBeGreaterThan(0); // 占位轮头卡
      t.firstStep();
      await new Promise((r) => setTimeout(r, 30));
      const turn = archiveTurnDom(root)!;
      expect(turn.querySelector('.chain-body')).not.toBeNull(); // 流式链默认展开（此前停留在折叠态）
      expect(turn.querySelector('.inject-group .cl-title')?.textContent?.trim()).toBe('上下文注入 ×2');
    } finally { app.unmount(); root.remove(); }
  });

  it('用户手动切换过（停靠位登记折叠）→ 首步到达后仍尊重折叠', async () => {
    parking.__clearViewParkingForTest();
    const t = await setup();
    t.request();
    await new Promise((r) => setTimeout(r, 20));
    const key = 'turn-' + A;
    parking.noteChainExpanded(key, false); // 用户在此前挂载里手动折叠过
    const { root, app } = mountList(t.feed);
    try {
      t.started(); t.datetime(); t.firstStep();
      await new Promise((r) => setTimeout(r, 30));
      const turn = archiveTurnDom(root)!;
      expect(turn.querySelector('.chain-body')).toBeNull();
    } finally { parking.__clearViewParkingForTest(); app.unmount(); root.remove(); }
  });
});
