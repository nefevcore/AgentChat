// ============================================================
// cr2044-single-identity.test.ts —— single 会话发言人身份（cr-2044）
//
// 根因回放：single 分区的直播占位经 agentKeyOf 取身份，未登记时末位回落
// session key（uuid）——后台 run 流进尚未打开的会话（定时 / 子 Agent / 别的
// 标签页）时激活登记缺席，行 agent_id = uuid：名册查不到原样显示，与后来正确
// 行在 buildTurns 按 agent_id 裂成两组；mergeHistory 在途保留 streamingTail 使
// 页内刷新换不掉，此前只能 F5。
// 锁定：
//   ① 帧携带的 agentId 即身份源——未激活的 single 分区收帧，行 agent_id =
//      帧 agent（不是 session key）；
//   ② 帧不带 agent 留下的 uuid 行，在后续帧 / 激活登记后就地改写，同 run 步
//      行并回一轮；
//   ③ 同身份重登记幂等——行对象身份不变（帧热路径零扫描）。
// node 环境（真 createFeedCore，rpc 桩）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let feedMod: typeof import('../client/feed.ts');
let chatOps: typeof import('../client/chatOps.ts');

// single 会话键 = uuid 形（isUuidKey 词法闸——非 uuid 形不进 knownSingles）
const SID = '0e5a1319-0000-4000-8000-000000000044';
const DIALOG = 'single:' + SID;

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedMod = await import('../client/feed.ts');
  chatOps = await import('../client/chatOps.ts');
  chatOps.chatPresence.knownSingles.add(SID);
});

function newFeed() {
  const rpc = {
    call(method: string) {
      return Promise.resolve(method === 'session/history' ? { records: [], hasMore: false } : {});
    },
    onEvent: () => () => undefined,
    onOpen: () => () => undefined,
    onAck: () => () => undefined,
  };
  const feed = feedCore.createFeedCore(rpc as never, () => new RosterCore());
  feed.init();
  return feed;
}

type Row = { id: string; role: string; agent_id?: string };
const rows = (feed: ReturnType<typeof newFeed>) => feed.getRaw(DIALOG as never) as Row[];
const delta = (meta: Record<string, unknown>, chunk: Record<string, unknown>) =>
  [{ model: 'm', meta: { conversationId: SID, sender: 'user', source: 'user', ...meta } }, chunk];

describe('cr-2044 single 会话发言人身份', () => {
  it('未激活分区收帧：行 agent_id = 帧携带的 agent，而非 session key', () => {
    const feed = newFeed();
    feed.ingestFrame('llm/delta', delta({ agent: 'creator', runId: 'r1', stepId: 'r1:0' }, { delta: '后台跑' }));
    const agentRows = rows(feed).filter(m => m.role === 'agent');
    expect(agentRows.length).toBeGreaterThan(0);
    expect(agentRows.map(m => m.agent_id)).toEqual(['creator']);
  });

  it('帧不带 agent 留下的 uuid 行：后续帧登记后就地改写，同 run 步行并回一轮', () => {
    const feed = newFeed();
    // 末位回落域仍在（帧无 agent 且从未登记）：占位 agent_id = session key
    feed.ingestFrame('llm/delta', delta({ runId: 'r1', stepId: 'r1:0' }, { delta: '早到' }));
    expect(rows(feed).filter(m => m.role === 'agent').map(m => m.agent_id)).toEqual([SID]);
    // 后续帧携带 agent → 登记并改写既有行；新步行取登记身份
    feed.ingestFrame('llm/delta', delta({ agent: 'creator', runId: 'r1', stepId: 'r1:1' }, { delta: '后来' }));
    const raw = rows(feed);
    expect(raw.some(m => m.agent_id === SID)).toBe(false);
    expect(raw.filter(m => m.role === 'agent').map(m => m.agent_id)).toEqual(['creator', 'creator']);
    // 修前：两步 sender 异值被 buildTurns 拆成两组（uuid 名 + 正确名）；修后一轮
    const turns = feedMod.buildTurns(raw as never, false);
    expect(turns.map(t => t.agent_id)).toEqual(['creator']);
  });

  it('激活登记同样改写既有 uuid 行；同身份重登记幂等（行对象不变）', () => {
    const feed = newFeed();
    feed.ingestFrame('llm/delta', delta({ runId: 'r1', stepId: 'r1:0' }, { delta: '早到' }));
    feed.setActiveSingle(SID, 'creator');
    const after = rows(feed);
    expect(after.some(m => m.agent_id === SID)).toBe(false);
    expect(after.filter(m => m.role === 'agent').map(m => m.agent_id)).toEqual(['creator']);
    // 同身份再登记（帧热路径每 delta 都经此）：早退不换身
    feed.setActiveSingle(SID, 'creator');
    expect(rows(feed)).toEqual(after);
    expect(rows(feed)[0]).toBe(after[0]);
  });
});
