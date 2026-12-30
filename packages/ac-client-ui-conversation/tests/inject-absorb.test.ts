// ============================================================
// inject-absorb.test.ts —— 注入卡展开体：
// inFlight 首屏合并的同锚注入行——历史行是 contextContent 唯一载体，
// 直播行丢弃语义会让正文永久缺席（卡片裸 label 不可展开）。吸收语义：
// 丢弃历史行前把 contextContent 补进直播行。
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

const INJ_BODY = '<system-reminder>技能正文（5525 字）</system-reminder>';

function rpcStub() {
  const eventHandlers: Array<(type: string, args: unknown[]) => void> = [];
  const state = { records: [] as unknown[] };
  return {
    eventHandlers,
    state,
    call(method: string) {
      if (method === 'session/history') {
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

/** 注入帧上屏（锚 inj-1）→ 首屏重拉合并权威行 → 分区消息集（直播行已吸收）。
 *  重拉由调用方显式触发（cr-2225 2026-12-30 起注入帧不再自调度 500ms 重拉——
 *  正文常态由 context/journaled 落盘确证帧按锚补入，见 inject-live-expand；
 *  本文件锁的是历史合并的同锚吸收语义：重连 / 收束 / 丢帧兜底仍走它）。 */
async function absorbWith(injectMeta: Record<string, unknown>, records: unknown[]): Promise<Array<Record<string, unknown>>> {
  const rpc = rpcStub();
  const roster = new RosterCore();
  const feed = feedCore.createFeedCore(rpc as never, () => roster);
  const core = chatCore.createChatCore(reactive(feed) as never, rpc as never, () => roster);
  core.init();
  roster.selectAgent('alpha');
  // 用户在看的会话：先落首屏（收束/注入重拉只对发过首屏的分区生效；
  // 真实使用中切进会话即拉——此处补齐该前提，roster 桩不接视图 watch）
  feed.loadHistory(feedFns.directDialog('alpha'), 'user', 'alpha');
  await new Promise((r) => setTimeout(r, 30));
  // ① run 进行中：流式步占位在场（inFlight 判定源：run-started 点亮分区 streaming）
  for (const h of rpc.eventHandlers) h('loop/run-started', [{ agent: 'alpha', conversationId: 'alpha~user', sender: 'user' }]);
  // ② 注入帧上屏（直播行无正文/附件，锚 inj-1）
  for (const h of rpc.eventHandlers) h('session/context-injected', ['alpha~user', 'alpha', { injectionId: 'inj-1', ...injectMeta }]);
  await new Promise((r) => setTimeout(r, 40));
  // ③ 服务端权威行已落账（重拉返回同锚历史行）
  rpc.state.records = records;
  // ④ 触发重拉：丢帧兜底的真实入口——用户点开载入卡（force + 收束同款静默重拉）
  feed.loadInjectBodies('alpha', 'alpha~user');
  await new Promise((r) => setTimeout(r, 60));
  const dialogs = (feed as unknown as { dialogs: { value: Record<string, { rawMessages: Array<Record<string, unknown>> }> } }).dialogs;
  return Object.values(dialogs.value).flatMap((d) => d.rawMessages);
}

describe('注入卡展开体：inFlight 同锚吸收', () => {
  it('注入帧上屏（无正文）→ 重拉合并（带正文历史行）→ 直播行吸收 contextContent', async () => {
    const all = await absorbWith({ source: 'skill', label: '已加载技能 demo' }, [
      { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: 500 },
      { role: 'context', content: INJ_BODY, source: 'skill', label: '已加载技能 demo', message_id: 'inj-1', timestamp: 1000, agent_id: 'alpha' },
    ]);
    // ⑤ 断言：直播注入行已吸收正文（未吸收则卡片不可展开）
    const inj = all.find((m) => m.persistedMsgId === 'inj-1');
    expect(inj).toBeTruthy();
    expect((inj as { contextContent?: string }).contextContent).toBe(INJ_BODY);
  });

  // 附件同吸收——注入卡图片面（read_image 注入的图片直接渲染）。
  // 历史行是附件唯一载体（直播帧瘦身不带），只补 contextContent 会让 run
  // 存续期间注入卡无图可渲。
  it('同锚吸收补 files（注入附件——历史行是附件唯一载体）', async () => {
    const att = [{ kind: 'image', ref: 'files/alpha/shot.png', mime: 'image/png' }];
    const all = await absorbWith({ source: 'image', label: '已注入图片 shot.png' }, [
      { role: 'user', content: '看图', agent_id: 'user', message_id: 'u1', timestamp: 500 },
      { role: 'context', content: '已注入图片 shot.png', source: 'image', label: '已注入图片 shot.png', message_id: 'inj-1', timestamp: 1000, agent_id: 'alpha', attachments: att },
    ]);
    const inj = all.find((m) => m.persistedMsgId === 'inj-1') as { contextContent?: string; files?: Array<{ text?: string }> } | undefined;
    expect(inj?.contextContent).toBe('已注入图片 shot.png');
    expect(inj?.files?.map((f) => f.text)).toEqual(['files/alpha/shot.png']);
  });
});