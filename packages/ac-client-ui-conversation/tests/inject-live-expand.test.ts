// ============================================================
// inject-live-expand.test.ts —— 注入卡直播期可展开（cr-2164 2026-12-29 立；
// cr-2225 2026-12-30 换机制：落盘确证投影 context/journaled 取代 500ms 去抖重拉）
//
// 用户现场「发送消息后立即展示的注入上下文，无法点击展开」三层根因各锁一条，
// cr-2225 后的机制形态：
//  ① before-run 材料帧（session/context-injected）只上屏、零 RPC；紧随其后
//     的 context/journaled（账本行 fsync 后的投影）按锚把正文补进直播行——
//     此前靠 500ms 去抖 + 全量首屏重拉同锚吸收；
//  ② 用户点开载入中的卡 → feed.loadInjectBodies 立即强制重拉（不带指纹）
//     → 吸收——现为丢帧兜底，之后无定时器二次往返；
//  ③ 上一 run 收束的 durable 重拉刚到、排队信紧接起跑 → 注入路径零 RPC
//     （此前注入重拉曾被「兜底冗余」守卫吞掉——整条路径已退役）；
//  ④ cr-2188 小体积正文随帧——到帧即可展开；journal 帧同锚到达不覆盖不翻倍。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let feedFns: typeof import('../client/feed.ts');
let chatCore: typeof import('../client/chat-core.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedFns = await import('../client/feed.ts');
  chatCore = await import('../client/chat-core.ts');
});

const CONV = 'alpha~user';
const R = 'run-send-1';
const MATS: Array<[string, string, string]> = [
  ['datetime', '时间信息', '[当前时间] 2026-12-29'],
  ['mcp', 'MCP 服务器', '## MCP 服务器'],
  ['skill', '技能目录', '## 技能目录'],
  ['executor', '执行者角色清单', '## 执行者角色清单'],
];

function rpcStub() {
  const eventHandlers: Array<(type: string, args: unknown[]) => void> = [];
  const state = { records: [] as unknown[], historyCalls: [] as Array<Record<string, unknown>> };
  return {
    eventHandlers,
    state,
    call(method: string, params?: Record<string, unknown>) {
      if (method === 'session/history') {
        state.historyCalls.push(params ?? {});
        return Promise.resolve({ records: state.records, total: state.records.length, hasMore: false });
      }
      if (method === 'conversation/stats') return Promise.resolve({ running: [] });
      return Promise.resolve({});
    },
    onEvent(h: (type: string, args: unknown[]) => void) { eventHandlers.push(h); return () => undefined; },
    onOpen() { return () => undefined; },
    onAck() { return () => undefined; },
  };
}

/** 服务端权威行（journal-inject 已落账：同锚 + run 键 + 正文） */
const authoritative = (userTs = 500) => [
  { role: 'user', content: '你好', agent_id: 'user', message_id: 'u1', timestamp: userTs },
  ...MATS.map(([kind, label, body], i) => ({ role: 'context', content: body, source: kind, label, message_id: 'inj-' + (i + 1), timestamp: 1000 + i, agent_id: 'alpha', run: R, bytes: body.length })),
];

async function setup() {
  const rpc = rpcStub();
  const roster = new RosterCore();
  const feed = feedCore.createFeedCore(rpc as never, () => roster);
  const core = chatCore.createChatCore(reactive(feed) as never, rpc as never, () => roster);
  core.init();
  roster.selectAgent('alpha');
  feed.loadHistory(feedFns.directDialog('alpha'), 'user', 'alpha');
  await new Promise((r) => setTimeout(r, 30));
  const D = feedFns.directDialog('alpha');
  const fire = (type: string, args: unknown[]) => { for (const h of rpc.eventHandlers) h(type, args); };
  // 直播帧（事件先于落盘）：只上屏 + bytes 载入态，不带正文
  const materials = () => MATS.forEach(([kind, label], i) => fire('session/context-injected', [CONV, 'alpha', { source: kind, label, injectionId: 'inj-' + (i + 1), run: R, bytes: 300 }]));
  // 落盘确证帧（ledger/event-appended 投影——账本行 fsync 后到窗，全文随帧）
  const journaled = () => MATS.forEach(([kind, label, body], i) => fire('context/journaled', [{ agent: 'alpha', conversationId: CONV, seq: 10 + i, anchor: 'inj-' + (i + 1), run: R, source: kind, label, content: body, ts: 1000 + i }]));
  const dialog = () => (feed as unknown as { dialogs: { value: Record<string, { rawMessages: Array<Record<string, unknown>> }> } }).dialogs.value[D as string]!;
  const liveInj = () => dialog().rawMessages.filter((m) => typeof m.persistedMsgId === 'string' && String(m.persistedMsgId).startsWith('inj-'));
  return { rpc, feed, D, fire, materials, journaled, dialog, liveInj, calls: () => rpc.state.historyCalls.length };
}

describe('cr-2164 / cr-2225：注入卡直播期可展开（落盘确证投影）', () => {
  it('① 材料帧 ×4 零 RPC；context/journaled ×4 到帧 → 直播行全部吸收 contextContent（无定时重拉）', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.materials(); // before-run 帧先于 run-started 到窗
    t.fire('loop/run-started', [{ agent: 'alpha', conversationId: CONV, sender: 'user', run: R }]);
    expect(t.liveInj().map((m) => m.contextContent)).toEqual([undefined, undefined, undefined, undefined]); // 载入态
    t.journaled();
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body)); // 帧到即有正文
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(0); // 500ms 去抖重拉已退役
  });

  it('② 点开载入中的卡 → loadInjectBodies 立即强制重拉（无指纹）→ 吸收；之后无二次往返（丢帧兜底）', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.materials(); // journal 帧丢失的形态：卡停在载入态
    await new Promise((r) => setTimeout(r, 40));
    t.rpc.state.records = authoritative();
    t.feed.loadInjectBodies('alpha', CONV);
    await new Promise((r) => setTimeout(r, 60));
    expect(t.calls() - before).toBe(1);
    expect(t.rpc.state.historyCalls.at(-1)).not.toHaveProperty('fingerprint'); // 用户手势：不受指纹短路
    expect(t.liveInj().every((m) => m.contextContent !== undefined)).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(t.calls() - before).toBe(1);
  });

  it('③ 上一 run 收束的 durable 重拉刚到 → 紧接的 before-run 帧零 RPC，journal 帧照样吸收', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.fire('run/settled', [{ agent: 'alpha', conversationId: CONV, run: 'run-prev', finish: 'completed', text: '上一轮' }]); // durable 重拉 delay=0
    t.materials(); // 排队信紧接起跑
    t.fire('loop/run-started', [{ agent: 'alpha', conversationId: CONV, sender: 'user', run: R }]);
    t.journaled();
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(1); // 只有 durable 那 1 次——注入路径不再重拉
    expect(t.liveInj().length).toBe(MATS.length);
    expect(t.liveInj().every((m) => m.contextContent !== undefined)).toBe(true);
  });

  // cr-2188 2026-12-29：小体积正文随帧——到帧即有 contextContent；journal 帧同锚
  // 到达不覆盖直播值（历史值不回卷直播值）、行不翻倍。
  it('④ 小体积正文随帧 → 到帧即有 contextContent；journal 帧同锚到达不覆盖不翻倍，零 RPC', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    MATS.forEach(([kind, label, body], i) => t.fire('session/context-injected', [CONV, 'alpha', { source: kind, label, injectionId: 'inj-' + (i + 1), run: R, bytes: body.length, content: body }]));
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body)); // 帧到即有正文
    t.journaled(); // 投影行正文与直播值不同也不回卷：这里同值——断言不翻倍、不改写
    expect(t.liveInj()).toHaveLength(MATS.length);
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body));
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(0);
  });

  // 只吸收不建行：无同锚直播行（IM 档不建卡 / 帧先到分区未落首屏 / 帧丢失后
  // 用户已切走）→ 不凭投影帧建行，历史重拉覆盖。
  it('⑤ 未命中直播行 → 不建行（IM 档与未加载分区同形）', async () => {
    const t = await setup();
    t.feed.setViewMode(t.D as never, 'im' as never);
    t.materials(); // IM 档不建注入卡
    t.journaled();
    expect(t.liveInj()).toHaveLength(0);
    const t2 = await setup();
    t2.journaled(); // 分区有、直播行无
    expect(t2.liveInj()).toHaveLength(0);
  });
});
