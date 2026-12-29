// ============================================================
// inject-live-expand.test.ts —— 注入卡直播期可展开（cr-2164 2026-12-29）
//
// 直播帧超阈值不带正文（cr-2188 起小体积随帧）：卡可展开依赖重拉同锚吸收 contextContent。
// 用户现场「发送消息后立即展示的注入上下文，无法点击展开」——三层根因
// 各锁一条：
//  ① before-run 材料帧同拍 ×N（20ms 内连发）→ 只发一次延迟重拉（去抖——
//     此前每帧各起一个定时器，N 次 RPC 仅末个应答生效）→ 直播行吸收正文；
//  ② 用户点开载入中的卡 → feed.loadInjectBodies 立即强制重拉（不带指纹、
//     不等 500ms 定时器）→ 吸收；在途定时器作废不二次往返；
//  ③ 上一 run 收束的 durable 重拉刚到、排队信紧接起跑（before-run 帧在
//     2s 内到窗）→ 注入重拉不再被「兜底冗余」守卫吞掉（守卫已撤）；
//  ④ cr-2188：小体积正文随帧——到帧即可展开，不等重拉；重拉照发不覆盖。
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
  const materials = () => MATS.forEach(([kind, label], i) => fire('session/context-injected', [CONV, 'alpha', { source: kind, label, injectionId: 'inj-' + (i + 1), run: R, bytes: 300 }]));
  const dialog = () => (feed as unknown as { dialogs: { value: Record<string, { rawMessages: Array<Record<string, unknown>> }> } }).dialogs.value[D as string]!;
  const liveInj = () => dialog().rawMessages.filter((m) => typeof m.persistedMsgId === 'string' && String(m.persistedMsgId).startsWith('inj-'));
  return { rpc, feed, D, fire, materials, dialog, liveInj, calls: () => rpc.state.historyCalls.length };
}

describe('cr-2164：注入卡直播期可展开', () => {
  it('① 同拍材料帧 ×4 → 只发一次延迟重拉（去抖）→ 直播行全部吸收 contextContent', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.materials(); // before-run 帧先于 run-started 到窗
    t.fire('loop/run-started', [{ agent: 'alpha', conversationId: CONV, sender: 'user', run: R }]);
    t.rpc.state.records = authoritative();
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(1);
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body));
  });

  it('② 点开载入中的卡 → loadInjectBodies 立即强制重拉（无指纹）→ 吸收；在途定时器作废', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.materials();
    await new Promise((r) => setTimeout(r, 40)); // 用户在 500ms 定时器到期前点开
    t.rpc.state.records = authoritative();
    t.feed.loadInjectBodies('alpha', CONV);
    await new Promise((r) => setTimeout(r, 60));
    expect(t.calls() - before).toBe(1);
    expect(t.rpc.state.historyCalls.at(-1)).not.toHaveProperty('fingerprint'); // 用户手势：不受指纹短路
    expect(t.liveInj().every((m) => m.contextContent !== undefined)).toBe(true);
    await new Promise((r) => setTimeout(r, 600)); // 被作废的定时器不再二次往返
    expect(t.calls() - before).toBe(1);
  });

  it('③ 上一 run 收束的 durable 重拉刚到 → 紧接的 before-run 帧仍触发重拉（守卫已撤）', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    t.fire('run/settled', [{ agent: 'alpha', conversationId: CONV, run: 'run-prev', finish: 'completed', text: '上一轮' }]); // durable 重拉 delay=0
    t.materials(); // 排队信紧接起跑
    t.fire('loop/run-started', [{ agent: 'alpha', conversationId: CONV, sender: 'user', run: R }]);
    t.rpc.state.records = authoritative();
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(2); // durable 1 + 注入 1（此前注入重拉被 2s 守卫吞掉）
    expect(t.liveInj().length).toBeGreaterThan(0);
    expect(t.liveInj().every((m) => m.contextContent !== undefined)).toBe(true);
  });

  // cr-2188 2026-12-29：小体积正文随帧——到帧即有 contextContent，不等 500ms
  // 去抖 + 全量首屏重拉；重拉照发（权威行换身 / 附件 / persistedMsgId 仍需），
  // 同锚吸收「历史值不回卷直播值」保证正文不被覆盖、行不翻倍。
  it('④ 小体积正文随帧 → 直播行到帧即有 contextContent；重拉同锚吸收不覆盖不翻倍', async () => {
    const t = await setup();
    const before = t.calls();
    t.feed.append(t.D as never, { id: 'u1', role: 'user', content: '你好', agent_id: 'user', timestamp: Date.now() } as never);
    MATS.forEach(([kind, label, body], i) => t.fire('session/context-injected', [CONV, 'alpha', { source: kind, label, injectionId: 'inj-' + (i + 1), run: R, bytes: body.length, content: body }]));
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body)); // 帧到即有正文，零 RPC
    expect(t.calls() - before).toBe(0);
    t.rpc.state.records = authoritative();
    await new Promise((r) => setTimeout(r, 650));
    expect(t.calls() - before).toBe(1); // 去抖重拉照发一次
    expect(t.liveInj()).toHaveLength(MATS.length); // 同锚去重：权威行吸收不翻倍
    expect(t.liveInj().map((m) => m.contextContent)).toEqual(MATS.map(([, , body]) => body));
  });
});
