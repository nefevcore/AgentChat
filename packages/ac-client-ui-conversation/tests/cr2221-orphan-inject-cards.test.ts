// @vitest-environment jsdom
// ============================================================
// cr2221-orphan-inject-cards.test.ts —— 收束重拉不保留非在途 run 的直播注入卡（cr-2221）
//
// 用户现场（判定会话 2026-12-30）：回复之后挂着 6 张「时间信息 / 系统状态变化 /
// 技能目录 / 长期记忆增量注入」卡，刷新即消失。根因链：注入帧先于落账发射，部分
// 帧无对应账本行（落账失败 / run 死窗口）；收束重拉时 viewer 行遥远的会话 +
// 归档轮恒在途 → streamingTail 整段保留，孤儿卡每次重拉都带过来；挂轮不上 →
// buildTurns 降级成末尾独立卡。现在直播尾里的注入卡只认在途 run 自己的。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');
let feedFns: typeof import('../client/feed.ts');
let chatOps: typeof import('../client/chatOps.ts');

const SID = '01a2bf91-14ea-78bd-bb39-3f83ce552201';
const DIALOG = 'single:' + SID;
const A = 'run-archive-run-1'; // 收束点触发的归档整理轮（判定会话恒在途形态）
const X = 'run-inbound-x'; // 上一轮 inbound run（已收束）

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
  // viewer 行遥远（判定会话形态：唯一的 user 行在会话早期）、其后已有多轮
  state.records = [
    { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: 1000 },
    { role: 'agent', content: '旧轮回复', agent_id: 'alpha', message_id: 'm1', run: 'P', turnId: 'P', timestamp: 3000, steps: [{ content: '旧轮回复', stepId: 'P:0', ts: 3000 }] },
  ];
  feed.loadHistory(feedFns.singleDialog(SID), 'user', 'alpha', SID);
  await new Promise((r) => setTimeout(r, 30));
  const fire = (t: string, a: unknown[]) => { for (const h of handlers) h(t, a); };
  const inject = (injectionId: string, run: string | undefined, label: string) =>
    fire('session/context-injected', [SID, 'alpha', { source: 'datetime', label, injectionId, ...(run !== undefined ? { run } : {}), bytes: 20 }]);
  const startedA = () => fire('loop/run-started', [{ agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: A, origin: 'archive' }]);
  const stepA = () => fire('llm/delta', [{ model: 'm', meta: { agent: 'alpha', conversationId: SID, sender: 'event', source: 'event', runId: A, stepId: A + ':0' } }, { reasoning: '整理中' }]);
  const settledX = () => fire('run/settled', [{ agent: 'alpha', conversationId: SID, run: X, finish: 'completed', text: '' }]);
  const ids = () => (feed.getRaw(DIALOG as never) as Array<{ persistedMsgId?: string }>).map((m) => m.persistedMsgId);
  return { feed, fire, inject, startedA, stepA, settledX, ids };
}

describe('cr-2221：收束重拉（归档轮在途）不保留非在途 run / 无 run 键的直播注入卡', () => {
  it('旧 run 的卡与无 run 键的卡被清，在途归档轮自己的卡保留', async () => {
    const t = await setup();
    t.feed.setActiveSingle(SID as never);
    // X（已收束、账本无对应行——落账失败现场）与无 run 键（死窗口帧形态）的直播卡
    t.inject('inj-x', X, '时间信息');
    t.inject('inj-y', undefined, '长期记忆增量注入');
    // X 收束 → 同步发起重拉（合并异步）；归档整理轮 A 立即起步并有步载体 → 合并时在途
    t.settledX();
    t.startedA();
    t.stepA();
    t.inject('inj-a', A, '时间信息');
    await new Promise((r) => setTimeout(r, 60));
    const ids = t.ids();
    expect(ids).not.toContain('inj-x');
    expect(ids).not.toContain('inj-y');
    expect(ids).toContain('inj-a');
  });

  it('无 run 在途的重拉（既有口径）：直播尾整体让位历史行', async () => {
    const t = await setup();
    t.feed.setActiveSingle(SID as never);
    t.inject('inj-x', X, '时间信息');
    t.settledX();
    await new Promise((r) => setTimeout(r, 60));
    expect(t.ids()).not.toContain('inj-x');
  });
});
