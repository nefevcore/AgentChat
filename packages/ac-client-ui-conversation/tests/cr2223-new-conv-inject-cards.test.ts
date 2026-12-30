// @vitest-environment jsdom
// ============================================================
// cr2223-new-conv-inject-cards.test.ts —— 有锚直播注入卡按锚保留（cr-2223）：真实帧序的 500ms 重拉 × 账本三态，
// 以及兄弟 run 收束触发的非在途即时重拉——两条路都不丢卡
//
// 真实帧序（2026-12-30 22:25 / 22:27 两个新会话，用户实拍账本 + runbeat）：
//   sendMessage → 本地用户行（无锚）+ streaming=true
//   → 4 张 session/context-injected（datetime / mcp / skill / executor，带 run，15ms 内连发 → 去抖成一次 500ms 重拉）
//   → loop/run-started（晚 5–17ms）
//   → 500ms 重拉落在首步 delta 之前；账本此刻可能：整段不可见 / 只见用户行 / 全可见。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');
let feedFns: typeof import('../client/feed.ts');
let chatOps: typeof import('../client/chatOps.ts');

type Row = { id?: string; persistedMsgId?: string; contextContent?: string; role?: string; agent_id?: string };

const SID = '01a2c757-4e42-7b85-b2de-fd246a656236';
const DIALOG = 'single:' + SID;
const R = 'run-send-1798640717601-lwfa';
const A = 'alpha';
const CARDS: Array<[string, string, string]> = [['inj-d', 'datetime', '时间信息'], ['inj-m', 'mcp', 'MCP 工具'], ['inj-s', 'skill', '技能目录'], ['inj-e', 'executor', '执行者目录']];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
  feedFns = await import('../client/feed.ts');
  chatOps = await import('../client/chatOps.ts');
  chatOps.chatPresence.knownSingles.add(SID);
});

async function setup(traceMode = false) {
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
  core.setSingleContext(SID, A);
  state.records = []; // 新会话：首屏为空
  feed.loadHistory(feedFns.singleDialog(SID), 'user', A, SID);
  await wait(30);
  feed.setActiveSingle(SID as never);
  if (traceMode) feed.setViewMode(feedFns.singleDialog(SID) as never, 'trace' as never);
  await wait(30);
  const fire = (t: string, a: unknown[]) => { for (const h of handlers) h(t, a); };
  const started = () => fire('loop/run-started', [{ agent: A, conversationId: SID, sender: 'user', source: 'user', runId: R, origin: 'direct' }]);
  const inject = (id: string, src: string, label: string) =>
    fire('session/context-injected', [SID, A, { source: src, label, injectionId: id, run: R, bytes: 300 }]);
  const rows = () => (feed.getRaw(DIALOG as never) as Row[]);
  return { feed, core, state, fire, started, inject, rows, ids: () => rows().map((m) => m.persistedMsgId) };
}

// 真实帧序：发送 → 4 张注入帧 → run-started；返回本地行 id（= requestId = 服务端 message_id）
async function firstTurn(t: Awaited<ReturnType<typeof setup>>) {
  t.core.sendMessage('hi');
  const rid = t.rows()[0]?.id ?? 'send-x';
  for (const [id, src, label] of CARDS) t.inject(id, src, label);
  t.started();
  return rid;
}

const userRow = (rid: string) => ({ role: 'agent', content: 'hi', agent_id: 'user', message_id: rid, turnId: rid, timestamp: 1000, type: 'message' });
const injectRows = () => CARDS.map(([id, , label], i) => ({ role: 'context', content: '正文-' + id, label, agent_id: A, message_id: id, timestamp: 1100 + i, source: 'x', run: R }));

describe('cr-2223：新会话首轮注入卡——500ms 重拉（账本三态）与兄弟轮收束的即时重拉都不丢', () => {
  it('S0 轨迹视图 + 账本只见用户行：卡保留（用户视频 22:47 现场的视图档）', async () => {
    const t = await setup(true);
    const rid = await firstTurn(t);
    t.state.records = [userRow(rid)] as never;
    await wait(700);
    console.log('S0 ids =', JSON.stringify(t.ids()), 'view =', JSON.stringify((t.feed.getDialog(feedFns.singleDialog(SID) as never) as any)?.viewMode));
    expect(t.ids()).toEqual(expect.arrayContaining(CARDS.map((c) => c[0])));
  });
  it('S1 账本整段不可见', async () => {
    const t = await setup();
    await firstTurn(t);
    t.state.records = [];
    await wait(700);
    console.log('S1 ids =', JSON.stringify(t.ids()));
    expect(t.ids()).toEqual(expect.arrayContaining(CARDS.map((c) => c[0])));
  });
  it('S2 只见用户行', async () => {
    const t = await setup();
    const rid = await firstTurn(t);
    t.state.records = [userRow(rid)] as never;
    await wait(700);
    console.log('S2 ids =', JSON.stringify(t.ids()));
    expect(t.ids()).toEqual(expect.arrayContaining(CARDS.map((c) => c[0])));
  });
  it('S3 用户行 + 注入行全可见', async () => {
    const t = await setup();
    const rid = await firstTurn(t);
    t.state.records = [userRow(rid), ...injectRows()] as never;
    await wait(700);
    console.log('S3 ids =', JSON.stringify(t.ids()));
    expect(t.ids()).toEqual(expect.arrayContaining(CARDS.map((c) => c[0])));
  });

  // 兄弟机制轮收束（run/settled）→ onChatEnd 整清 streaming → delay=0 即时重拉；
  // 主 run 首步 delta 未到、无流式载体 → inFlight 为假——这是「非在途重拉」的真实入口。
  const settledSibling = (t: Awaited<ReturnType<typeof setup>>) =>
    t.fire('run/settled', [{ agent: A, conversationId: SID, run: 'run-archive-m', finish: 'completed', text: '' }]);
  it('S4 兄弟轮收束触发即时重拉（无载体、账本只见用户行）：卡保留', async () => {
    const t = await setup();
    const rid = await firstTurn(t);
    t.state.records = [userRow(rid)] as never;
    settledSibling(t);
    await wait(120);
    console.log('S4 ids =', JSON.stringify(t.ids()));
    expect(t.ids()).toEqual(expect.arrayContaining(CARDS.map((c) => c[0])));
  });
  it('S5 同上但账本全可见：每锚单行、历史行胜出（带正文）', async () => {
    const t = await setup();
    const rid = await firstTurn(t);
    t.state.records = [userRow(rid), ...injectRows()] as never;
    settledSibling(t);
    await wait(120);
    for (const [id] of CARDS) {
      const hits = t.rows().filter((m) => m.persistedMsgId === id);
      expect(hits.length).toBe(1);
      expect(hits[0]?.contextContent).toBe('正文-' + id);
    }
  });
});
