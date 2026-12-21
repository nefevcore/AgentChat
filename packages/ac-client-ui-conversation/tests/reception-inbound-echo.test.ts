// ============================================================
// reception-inbound-echo.test.ts —— cr-1912 判定会话入站链回显：本地乐观
// viewer 行按入站卡 platformMessageId（= 前端 requestId）身份互认
//
// 场景：webui 运营者前台（cr-1898 channel:webui）发言经入站链落账——服务端
// 恒无 viewer 行，同一事实的形态是通信卷 im-inbound context 行（时间线入站
// 卡，payload.platformMessageId = 前端 requestId = 本地行 id）。首屏合并的
// 「未落盘 viewer 消息保护」此前只认 viewer 行 → 本地「介入」气泡被保护拷贝、
// 与入站卡双现直到刷新。
// 入站行经真实投影管线（toHistoryMessages → historyRowToChatMessage）成形，
// 行形取自生产账本（reception/delegations/<uuid> 的 context im-inbound 行）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let feedMod: typeof import('../client/feed.ts');
let historyApi: typeof import('../client/historyApi.ts');
let views: typeof import('../client/injectCardViews.ts');
let offlineRpc: typeof import('../client/feedStore.ts').offlineRpc;

const CONV = '0e5a1912-0000-4000-8000-000000000001';
const DIALOG = ('single:' + CONV) as never;
/** 本地乐观行 id = requestId（chat-core sendMessage 铸造形）；web-api 透传为 msgId */
const RID = 'send-1797852348022-hjl7';
const TEXT = '继续，已修复模型无法传透的问题，且额度已重置';
const T0 = 1797852348000;

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedMod = await import('../client/feed.ts');
  historyApi = await import('../client/historyApi.ts');
  views = await import('../client/injectCardViews.ts');
  offlineRpc = (await import('../client/feedStore.ts')).offlineRpc;
});

/** 通信卷 im-inbound context 行（生产账本 seq 315 同形） */
function inboundRecord(platformMessageId: string) {
  return {
    type: 'context', role: 'context', content: TEXT, agent_id: 'channel:webui',
    message_id: 'webui-in-' + platformMessageId, requestId: 'webui-in-' + platformMessageId,
    origin: 'inbound', source: 'im-inbound', delivered: true,
    payload: { channel: 'webui', platform: 'webui', openid: 'operator', name: '运营者', platformMessageId, direction: 'in' },
    timestamp: T0 + 20, seq: 315,
  };
}

/** 判定者终稿行（判定会话真身卷） */
function judgeRecord() {
  return {
    type: 'message', role: 'agent', content: '已续投第 5 轮', agent_id: 'admin', run: 'run-inbound-1',
    requestId: 'reply-inbound-1', message_id: 'reply-inbound-1', timestamp: T0 + 5000, seq: 2035,
  };
}

/** 服务端首屏页：记录 → 投影行 → ChatMessage（与 onHistory 同管线） */
function firstPage(records: Array<Record<string, unknown>>) {
  return historyApi.toHistoryMessages(records as never, CONV).map((r) => feedMod.historyRowToChatMessage(r));
}

function newFeed() {
  const feed = feedCore.createFeedCore(offlineRpc as never, () => new RosterCore());
  // 本地乐观行：chat-core sendMessage 非排队路径的出生形（无 persistedMsgId）
  feed.append(DIALOG, { id: RID, role: 'agent', content: TEXT, agent_id: 'user', turnId: RID, timestamp: T0 } as never);
  return feed;
}

describe('cr-1912 入站链回显身份互认（mergeHistory 锚保护）', () => {
  it('入站卡 platformMessageId = 本地行 id → 不保护拷贝：viewer 行退场，时间线只剩入站卡 + 判定轮', () => {
    const feed = newFeed();
    feed.mergeHistory(DIALOG, firstPage([inboundRecord(RID), judgeRecord()]), true);
    const raw = feed.getRaw(DIALOG);
    expect(raw.some((m) => m.agent_id === 'user')).toBe(false);
    expect(raw.filter((m) => m.source?.kind === 'im-inbound')).toHaveLength(1);
    expect(raw.map((m) => m.role)).toEqual(['event', 'agent']);
    // 渲染面：入站卡（timeline 位）+ 判定轮——无 viewer 轮（刷新后同形）
    const off = views.registerInjectCardView('im-inbound', { template: '<div/>' } as never, { placement: 'timeline' });
    try {
      const turns = feedMod.buildTurns(raw, false);
      expect(turns.map((t) => t.agent_id)).toEqual(['system', 'admin']);
      expect(turns[0]!.injects?.[0]).toMatchObject({ kind: 'im-inbound', payload: { platformMessageId: RID } });
    } finally {
      off();
    }
  });

  it('入站卡未落盘（flush 延迟窗）→ 保护拷贝照旧：本地 viewer 行保留', () => {
    const feed = newFeed();
    feed.mergeHistory(DIALOG, firstPage([judgeRecord()]), true);
    const raw = feed.getRaw(DIALOG);
    expect(raw.filter((m) => m.agent_id === 'user')).toHaveLength(1);
    expect(raw.find((m) => m.agent_id === 'user')?.content).toBe(TEXT);
  });

  it('身份非内容：同文入站卡属于另一条消息（platformMessageId 异）→ 本地行仍保护', () => {
    const feed = newFeed();
    feed.mergeHistory(DIALOG, firstPage([inboundRecord('send-other'), judgeRecord()]), true);
    const raw = feed.getRaw(DIALOG);
    expect(raw.filter((m) => m.agent_id === 'user')).toHaveLength(1);
    expect(raw.filter((m) => m.source?.kind === 'im-inbound')).toHaveLength(1);
  });
});
