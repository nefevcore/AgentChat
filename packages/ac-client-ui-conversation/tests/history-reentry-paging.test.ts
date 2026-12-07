// @vitest-environment jsdom
// ============================================================
// history-reentry-paging.test.ts —— 历史分页状态机回归（cr-1641 / cr-1646）
//
// 分页状态（hasMore / 轮游标 / 已加载的更早页行）是「落地状态」：首屏请求
// 在途期间不动，由应答结局定稿。
//   · unchanged / 失败 / 被顶掉的旧请求：本地行未动 → 状态不动（cr-1641：
//     此前 loadHistory 预清 hasMore/游标，短路后停在预清态 → 上翻被守卫挡死）
//   · 全量首屏落地：与本地行有同键重叠 → 只换首屏区间，更早页保留、游标 /
//     hasMore 原样（cr-1646：此前整体替换 → 上翻阅读中收束，历史塌回最近一
//     页）；无重叠 → 整体替换 + 游标归零
//   · 续拉：游标合并落地才推进（此前请求时刻预推进，失败 / 被丢弃即跳页）
//   · 首屏收口计数（cr-1647 视图侧补判信号）：merged / unchanged / 失败皆
//     +1，续拉落地不计
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { ref } from 'vue';
import type { FeedCore } from '../client/feed-core.ts';
import type { DialogId, HistoryRow } from '../client/feed.ts';
import type { ChatMessage } from '../client/types.ts';

let feedCore: typeof import('../client/feed-core.ts');
let feedFns: typeof import('../client/feed.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedFns = await import('../client/feed.ts');
});

interface Call {
  method: string;
  params: Record<string, unknown> | undefined;
  resolve: (r: unknown) => void;
  reject: (e: unknown) => void;
}

/** 挂起型 rpc 桩：session/history 与 group/history 逐调用挂起（calls[i]），按序手动放行/拒绝 */
function manualRpc() {
  const calls: Call[] = [];
  return {
    calls,
    call(method: string, params?: Record<string, unknown>): Promise<unknown> {
      if (method === 'session/history' || method === 'group/history') {
        return new Promise((resolve, reject) => { calls.push({ method, params, resolve, reject }); });
      }
      return Promise.resolve({});
    },
    onEvent() { return () => undefined; },
  };
}
type Rpc = ReturnType<typeof manualRpc>;

/** 微任务排空（rpc.then 链 + mergeHistory 同步落地） */
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PAGE = 5;
const rowsOf = (ids: string[]): HistoryRow[] => ids.map((id) => ({ role: 'user', content: id, message_id: id, timestamp: 1000 + Number(id.slice(1)) }));
/** [a, b) 轮的消息 id 列表（u0 最旧） */
function range(a: number, b: number): string[] {
  const ids: string[] = [];
  for (let i = a; i < b; i++) ids.push('u' + i);
  return ids;
}
/** 20 轮会话 u0..u19 的一页：尾部第 turnOffset 轮起 5 轮（服务端 pageByTurns 同口径） */
function pageAt(turnOffset: number, total = 20) {
  const end = total - turnOffset;
  const start = Math.max(0, end - PAGE);
  return { records: rowsOf(range(start, end)), hasMore: start > 0 };
}

function newFeed(rpc: Rpc): FeedCore {
  return feedCore.createFeedCore(rpc as never, () => ({ activeAgentId: ref('alpha'), agents: ref([]) } as never));
}
const contents = (feed: FeedCore, id: DialogId) => feed.getRaw(id).map((m) => m.content);
/** run 收束 → 静默收敛重拉首屏（scheduleSettlementReload 的 durable 驱动） */
async function settleRun(feed: FeedCore, id: DialogId) {
  feed.ingestFrame('run/settled', [{ agent: 'alpha', conversationId: 'alpha~user', run: 'r1', finish: 'completed', text: '' }]);
  await tick(30);
}

/** 首屏 + morePages 页续拉：分区持有 5 + 5×morePages 轮、游标 5×morePages、hasMore=true */
async function pagedFeed(rpc: Rpc, morePages: number) {
  const feed = newFeed(rpc);
  const id = feedFns.directDialog('alpha');
  feed.loadHistory(id, 'user', 'alpha');
  rpc.calls[0].resolve({ ...pageAt(0), fingerprint: 'fp1' });
  await settle();
  for (let p = 1; p <= morePages; p++) {
    feed.loadMoreHistory(id);
    expect(rpc.calls[p].params?.turnOffset).toBe(PAGE * p);
    rpc.calls[p].resolve(pageAt(PAGE * p));
    await settle();
  }
  expect(feed.getRaw(id).length).toBe(5 + PAGE * morePages);
  return { feed, id };
}

describe('首屏在途不动分页状态（cr-1641）', () => {
  it('切走再切回（unchanged 短路）：在途期 hasMore 不清零，收口后上翻续拉接续', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 1); // 已加载 u10..u19，游标 5
    feed.loadHistory(id, 'user', 'alpha'); // 切回重入
    expect(feed.getDialog(id)?.status).toBe('loading');
    expect(feed.hasMoreHistory.value).toBe(true); // 在途期不清零（此前预清 → 守卫挡死）
    rpc.calls[2].resolve({ unchanged: true, fingerprint: 'fp1' });
    await settle();
    expect(feed.getDialog(id)?.status).toBe('ready');
    expect(contents(feed, id)).toEqual(range(10, 20)); // 本地行原样保留
    expect(feed.hasMoreHistory.value).toBe(true);
    feed.loadMoreHistory(id);
    expect(rpc.calls[3].params?.turnOffset).toBe(10); // 接续已加载页
    rpc.calls[3].resolve(pageAt(10));
    await settle();
    expect(feed.getRaw(id).length).toBe(15);
  });

  it('同槽重入两次（切回路径的重复 loadHistory）：迟到旧首屏不解互斥，新首屏收口', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 1);
    feed.loadHistory(id, 'user', 'alpha');
    feed.loadHistory(id, 'user', 'alpha');
    expect(rpc.calls.length).toBe(4);
    rpc.calls[2].resolve({ unchanged: true, fingerprint: 'fp1' }); // 旧请求先到
    await settle();
    expect(feed.getDialog(id)?.status).toBe('loading'); // 新请求互斥未被旧响应解开
    rpc.calls[3].resolve({ unchanged: true, fingerprint: 'fp1' });
    await settle();
    expect(feed.getDialog(id)?.status).toBe('ready');
    expect(contents(feed, id)).toEqual(range(10, 20));
    expect(feed.hasMoreHistory.value).toBe(true);
  });

  it('首屏请求失败：状态不动（本地行未替换，仍可上翻续拉）；迟到重试被续拉取代后丢弃', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 1);
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[2].reject(new Error('rpc down'));
    await settle();
    expect(feed.getDialog(id)?.status).toBe('ready');
    expect(feed.hasMoreHistory.value).toBe(true);
    feed.loadMoreHistory(id);
    expect(rpc.calls[3].params?.turnOffset).toBe(10);
    rpc.calls[3].resolve(pageAt(10));
    await settle();
    // 失败路径 800ms 后同 reqId 重试首屏——已被续拉请求取代（stale 丢弃）
    await tick(850);
    expect(rpc.calls.length).toBe(5);
    rpc.calls[4].resolve({ records: rowsOf(['stale']), hasMore: false });
    await settle();
    expect(contents(feed, id)).toEqual(range(5, 20)); // 迟到重试未覆盖本地行（u10..u19 + 续拉的 u5..u9）
  });
});

describe('首屏重载保留更早页（cr-1646）', () => {
  it('上翻阅读中 run 收束（文件已变 → 全量首屏）：更早页原位保留，游标 / hasMore 原样', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 2); // 已加载 u5..u19，游标 10
    await settleRun(feed, id);
    expect(feed.getDialog(id)?.status).toBe('converging');
    // 收束 = 追加一轮 u20：新首屏 u16..u20 与本地 u16..u19 同键重叠
    rpc.calls[3].resolve({ records: rowsOf(range(16, 21)), hasMore: true, fingerprint: 'fp2' });
    await settle();
    expect(contents(feed, id)).toEqual(range(5, 21)); // u5..u15 更早页保留 + 新首屏
    expect(feed.hasMoreHistory.value).toBe(true);
    feed.loadMoreHistory(id);
    expect(rpc.calls[4].params?.turnOffset).toBe(15); // 游标原样：下一页 = 尾部第 15 轮起
    rpc.calls[4].resolve({ records: rowsOf(range(1, 6)), hasMore: true }); // u1..u5（u5 重叠去重）
    await settle();
    expect(contents(feed, id)).toEqual(range(1, 21));
  });

  it('文件未变的全量重载（force 收敛）：首屏区间换权威行，更早页不动', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 1);
    feed.convergeDialog(id, true);
    expect(feed.getDialog(id)?.status).toBe('converging');
    rpc.calls[2].resolve({ records: rowsOf(range(15, 20)), hasMore: true, fingerprint: 'fp1' });
    await settle();
    expect(contents(feed, id)).toEqual(range(10, 20));
    expect(feed.hasMoreHistory.value).toBe(true);
  });

  it('无重叠（切走期间追加整页以上的轮）：整体替换 + 游标归零 + hasMore 按回显', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 2); // u5..u19
    feed.loadHistory(id, 'user', 'alpha'); // 切走期间追加 15 轮（u20..u34）后切回
    rpc.calls[3].resolve({ records: rowsOf(range(30, 35)), hasMore: true, fingerprint: 'fp9' });
    await settle();
    expect(contents(feed, id)).toEqual(range(30, 35));
    expect(feed.hasMoreHistory.value).toBe(true);
    feed.loadMoreHistory(id);
    expect(rpc.calls[4].params?.turnOffset).toBe(5); // 从新首屏起算
    rpc.calls[4].resolve({ records: [], hasMore: false });
    await settle();
    expect(feed.hasMoreHistory.value).toBe(false);
  });

  it('resetDialog 清场（换档 / 归档 / 淘汰）后重拉：整体替换，游标从 0 起算', async () => {
    const rpc = manualRpc();
    const { feed, id } = await pagedFeed(rpc, 2); // 游标 10
    feed.resetDialog(id);
    expect(feed.getRaw(id).length).toBe(0);
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[3].resolve({ ...pageAt(0), fingerprint: 'fp1' });
    await settle();
    expect(contents(feed, id)).toEqual(range(15, 20));
    feed.loadMoreHistory(id);
    expect(rpc.calls[4].params?.turnOffset).toBe(5); // 不沿用清场前的游标 10（否则跳页）
    rpc.calls[4].resolve(pageAt(5));
    await settle();
    expect(contents(feed, id)).toEqual(range(10, 20));
  });
});

describe('续拉游标落地推进（cr-1646）', () => {
  it('续拉请求失败：游标不推进，下一次续拉重试同一页', async () => {
    const rpc = manualRpc();
    const feed = newFeed(rpc);
    const id = feedFns.directDialog('alpha');
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[0].resolve({ ...pageAt(0), fingerprint: 'fp1' });
    await settle();
    feed.loadMoreHistory(id);
    expect(rpc.calls[1].params?.turnOffset).toBe(5);
    rpc.calls[1].reject(new Error('rpc down'));
    await settle();
    expect(feed.getDialog(id)?.status).toBe('ready');
    expect(feed.hasMoreHistory.value).toBe(true); // 在途期未动，失败不回滚
    feed.loadMoreHistory(id);
    expect(rpc.calls[2].params?.turnOffset).toBe(5); // 同一页（此前已预推进到 10 → 跳页）
    rpc.calls[2].resolve(pageAt(5));
    await settle();
    expect(contents(feed, id)).toEqual(range(10, 20));
  });

  it('续拉在途被首屏请求顶掉：续拉响应 stale 丢弃，游标不推进', async () => {
    const rpc = manualRpc();
    const feed = newFeed(rpc);
    const id = feedFns.directDialog('alpha');
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[0].resolve({ ...pageAt(0), fingerprint: 'fp1' });
    await settle();
    feed.loadMoreHistory(id); // 续拉在途（offset 5）
    await settleRun(feed, id); // 续拉往返期间 run 收束 → 首屏重载顶掉它
    rpc.calls[1].resolve(pageAt(5)); // 续拉迟到
    await settle();
    expect(feed.getDialog(id)?.status).toBe('converging');
    rpc.calls[2].resolve({ records: rowsOf(range(15, 20)), hasMore: true, fingerprint: 'fp2' });
    await settle();
    expect(contents(feed, id)).toEqual(range(15, 20)); // 续拉页未落地
    feed.loadMoreHistory(id);
    expect(rpc.calls[3].params?.turnOffset).toBe(5); // 重取被丢弃的那一页
    rpc.calls[3].resolve(pageAt(5));
    await settle();
    expect(contents(feed, id)).toEqual(range(10, 20));
  });
});

describe('首屏收口计数（cr-1647 视图侧补判信号）', () => {
  it('merged / unchanged / 失败皆 +1；续拉落地不计；被顶掉的旧请求失败不计', async () => {
    const rpc = manualRpc();
    const feed = newFeed(rpc);
    const id = feedFns.directDialog('alpha');
    const count = () => feed.getDialog(id)?.firstPageSettleCount;
    expect(count()).toBeUndefined(); // 分区未建
    feed.loadHistory(id, 'user', 'alpha');
    expect(count()).toBe(0);
    rpc.calls[0].resolve({ unchanged: true, fingerprint: 'fp1' });
    await settle();
    expect(count()).toBe(1);
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[1].reject(new Error('rpc down'));
    await settle();
    expect(count()).toBe(2);
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[2].resolve({ ...pageAt(0), fingerprint: 'fp2' });
    await settle();
    expect(count()).toBe(3);
    feed.loadMoreHistory(id);
    rpc.calls[3].resolve(pageAt(5));
    await settle();
    expect(count()).toBe(3); // 续拉落地不计
    feed.loadHistory(id, 'user', 'alpha');
    feed.loadHistory(id, 'user', 'alpha');
    rpc.calls[4].reject(new Error('superseded')); // 旧请求失败
    await settle();
    expect(count()).toBe(3);
    rpc.calls[5].resolve({ unchanged: true, fingerprint: 'fp2' });
    await settle();
    expect(count()).toBe(4);
  });
});

describe('pair / group 首屏重载同样保留更早页', () => {
  it('pair 只读视角：loadPairHistory 重载保留更早页，offset = 已加载行数', async () => {
    const rpc = manualRpc();
    const feed = newFeed(rpc);
    const id = feedFns.pairDialog('alpha', 'beta');
    const row50 = (base: number) => Array.from({ length: 50 }, (_, i) => ({ role: 'agent', content: 'r' + (base + i), message_id: 'r' + (base + i), timestamp: 1000 + base + i, agent_id: 'alpha' }));
    const first = feed.loadPairHistory(id, 'alpha', 'beta');
    expect(rpc.calls[0].params?.limit).toBe(50);
    rpc.calls[0].resolve({ records: row50(50) }); // 首屏 = 最新 50 行 r50..r99
    await first;
    expect(feed.getDialog(id)?.hasMore).toBe(true);
    const older = feed.loadOlderPairHistory(id, 'alpha', 'beta');
    expect(rpc.calls[1].params?.offset).toBe(50);
    rpc.calls[1].resolve({ records: row50(0) }); // 更早一页 r0..r49
    expect(await older).toHaveLength(50);
    expect(feed.getDialog(id)?.offset).toBe(100);
    const reload = feed.loadPairHistory(id, 'alpha', 'beta', true); // 首屏重载（r100 追加后）
    rpc.calls[2].resolve({ records: row50(51) }); // r51..r100
    await reload;
    expect(feed.getRaw(id).length).toBe(101); // r0..r50 更早页保留 + 新首屏
    expect(feed.getDialog(id)?.offset).toBe(101);
    expect(feed.getDialog(id)?.hasMore).toBe(true);
    const more = feed.loadOlderPairHistory(id, 'alpha', 'beta');
    expect(rpc.calls[3].params?.offset).toBe(101);
    rpc.calls[3].resolve({ records: [] });
    expect(await more).toHaveLength(0);
    expect(feed.getDialog(id)?.firstPageSettleCount).toBe(2); // 首屏两次收口（续拉不计）
  });

  it('group：loadGroupHistory 重载保留更早页', async () => {
    const rpc = manualRpc();
    const feed = newFeed(rpc);
    const id = feedFns.groupDialog('g1');
    const grp = (base: number) => Array.from({ length: 50 }, (_, i) => ({ id: 'g' + (base + i), from: 'alpha', content: 'c' + (base + i), at: 1000 + base + i }));
    const first = feed.loadGroupHistory(id, 'g1');
    rpc.calls[0].resolve({ messages: grp(50) }); // 首屏 = 最新 50 行 g50..g99
    await first;
    const older = feed.loadOlderGroupHistory(id, 'g1');
    expect(rpc.calls[1].params?.offset).toBe(50);
    rpc.calls[1].resolve({ messages: grp(0) }); // 更早一页 g0..g49
    expect(await older).toHaveLength(50);
    expect(feed.getDialog(id)?.offset).toBe(100);
    const reload = feed.loadGroupHistory(id, 'g1'); // 重连对账重载（g100 追加后）
    rpc.calls[2].resolve({ messages: grp(51) });
    await reload;
    expect(feed.getRaw(id).length).toBe(101);
    expect(feed.getDialog(id)?.offset).toBe(101);
    expect(feed.getDialog(id)?.hasMore).toBe(true);
    expect(feed.getDialog(id)?.firstPageSettleCount).toBe(2);
  });
});

describe('olderPrefixOf（更早页切分，纯函数）', () => {
  const msg = (message_id: string, persisted: boolean = true): ChatMessage =>
    feedFns.historyRowToChatMessage({ role: 'agent', content: message_id, message_id: persisted ? message_id : undefined, timestamp: Number(message_id.slice(1)) });
  it('同键重叠：首个重叠行之前 = 更早页', () => {
    expect(feedFns.olderPrefixOf([msg('m3'), msg('m4')], [msg('m1'), msg('m2'), msg('m3'), msg('m4'), msg('m9')]).map((m) => m.id)).toEqual(['m1', 'm2']);
  });
  it('首行即重叠（本地只有首屏区间）→ 无更早页', () => {
    expect(feedFns.olderPrefixOf([msg('m3')], [msg('m3'), msg('m4')])).toEqual([]);
  });
  it('无重叠 → 不保留（调用方整体替换）', () => {
    expect(feedFns.olderPrefixOf([msg('m3'), msg('m4')], [msg('m1'), msg('m2')])).toEqual([]);
  });
  it('无服务端锚的行（空键）不作重叠判据', () => {
    const noAnchor = msg('live', false);
    expect(feedFns.olderPrefixOf([msg('m2'), noAnchor], [noAnchor, msg('m1'), msg('m2')]).map((m) => m.id)).toEqual([noAnchor.id, 'm1']);
  });
  it('任一侧为空 → 不保留', () => {
    expect(feedFns.olderPrefixOf([], [msg('m1')])).toEqual([]);
    expect(feedFns.olderPrefixOf([msg('m1')], [])).toEqual([]);
  });
});
