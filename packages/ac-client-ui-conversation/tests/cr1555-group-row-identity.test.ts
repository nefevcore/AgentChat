// ============================================================
// cr1555-group-row-identity.test.ts —— 群 IM 行轮身份键（cr-1555）
//
// 根因回放：cr-1547 群视图收成纯 IM 行后，群历史行与 group/message-posted
// 直播帧都不带 turnId——buildTurns 键缺席域按 sender 并轮，纯正文轮只显示
// 末条 = 同发言人连续行被吞（实测 user 账本 8 行只显 4 行）。
// 锁定：群行身份 = 行 requestId（历史 expandGroupRecord 与直播帧同键）——
// ① 同发言人连续行各自成轮；② 重投帧在场即弃；③ 刷新重拉与 fetch 窗口内
// 已上屏行双键去重。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let feedMod: typeof import('../client/feed.ts');
let histMod: typeof import('../client/historyApi.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedMod = await import('../client/feed.ts');
  histMod = await import('../client/historyApi.ts');
});

const GID = 'g-1';
const DIALOG = 'group:' + GID;

function rpcStub(history: () => unknown) {
  return {
    call(method: string) {
      return method === 'group/history' ? Promise.resolve(history()) : Promise.resolve({});
    },
    onEvent() { return () => undefined; },
    onOpen() { return () => undefined; },
    onAck() { return () => undefined; },
  };
}

function newFeed(rpc: unknown) {
  const feed = feedCore.createFeedCore(rpc as never, () => new RosterCore());
  feed.init();
  return feed;
}

// 实测形态复刻：user 出站行 ×2 连发 + 成员发言 ×2 连发（愉快玩耍 user 账本 seq 5-8）
const PAGE = {
  messages: [
    { id: 'g-u1', from: 'user', content: 'RPC 探针：出站行', at: 1_000 },
    { id: 'g-u2', from: 'user', content: '测试，各回复简短消息', at: 2_000 },
    { id: 'g-t1', from: 'tester', content: '探针回执', at: 3_000 },
    { id: 'g-t2', from: 'tester', content: '探针2 回执', at: 4_000 },
    { id: 'g-t3', from: 'tester', content: 'tester 收到', at: 5_000 },
  ],
};

describe('cr-1555 群行轮身份键', () => {
  it('历史路径：同发言人连续群行各自成轮——每行 final 可见（修前并轮只余末条）', async () => {
    const { messages } = await histMod.fetchGroupHistory(GID, 0, 50, { call: async () => PAGE } as never);
    const rows = messages.map(m => feedMod.historyRowToChatMessage(m, { idPrefix: 'grp' }));
    expect(rows.map(r => r.id)).toEqual(['g-u1', 'g-u2', 'g-t1', 'g-t2', 'g-t3']); // 锚即行身份
    expect(rows.map(r => r.turnId)).toEqual(['g-u1', 'g-u2', 'g-t1', 'g-t2', 'g-t3']);
    const turns = feedMod.buildTurns(rows, false);
    expect(turns.map(t => `${t.agent_id}(${t.turnId})`)).toEqual(['user(g-u1)', 'user(g-u2)', 'tester(g-t1)', 'tester(g-t2)', 'tester(g-t3)']);
    expect(turns.map(t => t.final?.content)).toEqual(['RPC 探针：出站行', '测试，各回复简短消息', '探针回执', '探针2 回执', 'tester 收到']);
  });

  it('直播路径：同发言人连续帧各自成轮（id/turnId = 帧 message.id）；重投帧在场即弃', () => {
    const feed = newFeed(rpcStub(() => ({ messages: [] })));
    feed.ingestFrame('group/message-posted', [GID, { id: 'g-a1', from: 'beta', content: '一', at: 1 }]);
    feed.ingestFrame('group/message-posted', [GID, { id: 'g-a2', from: 'beta', content: '二', at: 2 }]);
    feed.ingestFrame('group/message-posted', [GID, { id: 'g-a2', from: 'beta', content: '二', at: 2 }]); // 重投
    const raw = feed.getRaw(DIALOG as never) as Array<{ id: string; turnId?: string; persistedMsgId?: string }>;
    expect(raw.map(m => m.id)).toEqual(['g-a1', 'g-a2']);
    expect(raw.map(m => m.turnId)).toEqual(['g-a1', 'g-a2']);
    expect(raw.map(m => m.persistedMsgId)).toEqual(['g-a1', 'g-a2']);
    const turns = feedMod.buildTurns(raw as never, false);
    expect(turns.map(t => t.final?.content)).toEqual(['一', '二']);
  });

  it('刷新重拉：fetch 窗口内已上屏且已落账的行双键去重——不双显', async () => {
    let release: (v: unknown) => void = () => undefined;
    const rpc = {
      call(method: string) {
        return method === 'group/history' ? new Promise((r) => { release = r; }) : Promise.resolve({});
      },
      onEvent() { return () => undefined; },
      onOpen() { return () => undefined; },
      onAck() { return () => undefined; },
    };
    const feed = newFeed(rpc);
    const pending = feed.loadGroupHistory(DIALOG as never, GID);
    // 窗口内直播帧先上屏（服务端已落账同 id 行）
    feed.ingestFrame('group/message-posted', [GID, { id: 'g-a2', from: 'beta', content: '二', at: 2_000 }]);
    release({ messages: [{ id: 'g-a1', from: 'alpha', content: '一', at: 1_000 }, { id: 'g-a2', from: 'beta', content: '二', at: 2_000 }] });
    await pending;
    const raw = feed.getRaw(DIALOG as never) as Array<{ id: string }>;
    expect(raw.map(m => m.id)).toEqual(['g-a1', 'g-a2']);
  });
});
