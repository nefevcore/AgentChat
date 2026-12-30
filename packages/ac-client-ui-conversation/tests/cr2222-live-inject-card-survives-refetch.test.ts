// @vitest-environment jsdom
// ============================================================
// cr2222-live-inject-card-survives-refetch.test.ts —— 在途 run 的首屏重拉不得吞直播注入卡（cr-2222）
//
// 用户现场（2026-12-30 21:28 新会话）：注入卡闪现即消失、隔一会儿又回来。
// cr-2221 的 streamingTail 过滤把「run 键对不上在途登记」的直播注入卡当孤儿剔除，
// 而 recordContext 先发帧后落盘、context-injected 帧自带的 500ms 重拉落在权威行可见
// 之前——直播卡此刻是唯一载体，剔了即消失，下次重拉账本有了才回。d.runId 又是有损键
//（切档 reset 不恢复 / 恢复快照不经 run-started / 隐藏机制轮覆盖登记）。
// 口径回到「宁重不丢」：直播尾整体保留，权威行到位后同锚吸收。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');
let feedFns: typeof import('../client/feed.ts');
let chatOps: typeof import('../client/chatOps.ts');

type Row = { persistedMsgId?: string; contextContent?: string };

const SID = '01a2bf91-14ea-78bd-bb39-3f83ce552202';
const DIALOG = 'single:' + SID;
const R = 'run-send-1-r'; // 主轮（用户消息触发的可见 run）
const M = 'run-archive-m'; // 兄弟机制轮（归档整理等隐藏 run：run-started 覆盖在途登记）
const X = 'run-inbound-x'; // 已收束的旧 run

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
  feedFns = await import('../client/feed.ts');
  chatOps = await import('../client/chatOps.ts');
  chatOps.chatPresence.knownSingles.add(SID);
});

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
  // 历史页：用户行 + 一轮旧回复；本 run 的行尚未可见（先发帧后落盘）
  state.records = [
    { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: 1000 },
    { role: 'agent', content: '旧轮回复', agent_id: 'alpha', message_id: 'm1', run: 'P', turnId: 'P', timestamp: 3000, steps: [{ content: '旧轮回复', stepId: 'P:0', ts: 3000 }] },
  ];
  feed.loadHistory(feedFns.singleDialog(SID), 'user', 'alpha', SID);
  await new Promise((r) => setTimeout(r, 30));
  feed.setActiveSingle(SID as never);
  const fire = (t: string, a: unknown[]) => { for (const h of handlers) h(t, a); };
  const started = (run: string, origin = 'direct') =>
    fire('loop/run-started', [{ agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: run, origin }]);
  const step = (run: string) =>
    fire('llm/delta', [{ model: 'm', meta: { agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: run, stepId: run + ':0' } }, { reasoning: '思考中' }]);
  const inject = (injectionId: string, run: string | undefined, label: string) =>
    fire('session/context-injected', [SID, 'alpha', { source: 'datetime', label, injectionId, ...(run !== undefined ? { run } : {}), bytes: 20 }]);
  const settledX = () => fire('run/settled', [{ agent: 'alpha', conversationId: SID, run: X, finish: 'completed', text: '' }]);
  // context-injected 帧的 delay=500 重拉等价形态：强制首屏重拉（绕指纹短路）
  const refetch = () => feed.loadHistory(feedFns.singleDialog(SID), 'user', 'alpha', SID, true);
  const rows = () => (feed.getRaw(DIALOG as never) as Row[]);
  const ids = () => rows().map((m) => m.persistedMsgId);
  return { feed, state, started, step, inject, settledX, refetch, rows, ids };
}

describe('cr-2222：在途 run 的首屏重拉不吞直播注入卡（宁重不丢）', () => {
  it('带 run 键且与在途登记同键：保留（基线）', async () => {
    const t = await setup();
    t.started(R);
    t.inject('inj-a', R, '时间信息');
    t.refetch();
    await new Promise((r) => setTimeout(r, 60));
    expect(t.ids()).toContain('inj-a');
  });

  it('无 run 键（死窗口帧形态）：账本行未可见时同样是唯一载体，保留', async () => {
    const t = await setup();
    t.started(R);
    t.inject('inj-y', undefined, '长期记忆增量注入');
    t.refetch();
    await new Promise((r) => setTimeout(r, 60));
    expect(t.ids()).toContain('inj-y');
  });

  it('在途登记被兄弟机制轮覆盖（run-started 覆盖、尾内无流式载体）：主轮的卡保留', async () => {
    const t = await setup();
    t.started(R);
    t.inject('inj-a', R, '时间信息');
    t.started(M, 'archive');
    t.refetch();
    await new Promise((r) => setTimeout(r, 60));
    expect(t.ids()).toContain('inj-a');
  });

  it('权威行到位后同锚吸收：单行、展开体来自账本行', async () => {
    const t = await setup();
    t.started(R);
    t.inject('inj-a', R, '时间信息');
    t.state.records = [...(t.state.records as unknown[]), { role: 'context', content: '正文-时间', label: '时间信息', agent_id: 'alpha', message_id: 'inj-a', timestamp: 4000, source: 'datetime', run: R }];
    t.refetch();
    await new Promise((r) => setTimeout(r, 60));
    const hits = t.rows().filter((m) => m.persistedMsgId === 'inj-a');
    expect(hits.length).toBe(1);
    expect(hits[0]?.contextContent).toBe('正文-时间');
  });

  it('无 run 在途的重拉：直播尾让位历史行——有锚注入卡例外（账本无同锚行即保留，权威行到场再让位；cr-2223）', async () => {
    const t = await setup();
    t.inject('inj-x', X, '时间信息');
    t.settledX();
    await new Promise((r) => setTimeout(r, 60));
    // 账本无同锚行：直播卡是唯一载体，不以 run 在途为门（cr-2223 改口径）
    expect(t.ids()).toContain('inj-x');
    // 权威行到位 → 历史行胜出、单行、带正文
    t.state.records = [...(t.state.records as unknown[]), { role: 'context', content: '正文-x', label: '时间信息', agent_id: 'alpha', message_id: 'inj-x', timestamp: 4000, source: 'datetime', run: X }];
    t.refetch();
    await new Promise((r) => setTimeout(r, 60));
    const hits = t.rows().filter((m) => m.persistedMsgId === 'inj-x');
    expect(hits.length).toBe(1);
    expect(hits[0]?.contextContent).toBe('正文-x');
  });
});
