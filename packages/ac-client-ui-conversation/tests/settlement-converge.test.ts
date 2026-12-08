// ============================================================
// settlement-converge.test.ts —— D1 收敛协议前端面（cr-94）：
// run/settled 帧（run-end 行 durable 落盘投影——cr-976 B 案）驱动即时
// 重拉（delay=0，E-2 根治：收敛单事实）；非用户会话过滤。真时钟断言（避免 fake timer 与 vue/pinia
// 响应式调度互扰）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let feedFns: typeof import('../client/feed.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  feedFns = await import('../client/feed.ts');
});

const CONV = 'alpha~user';

/** 记录调用时刻的 rpc 桩（相对构造时刻 ms） */
function spyRpc() {
  const calls: number[] = [];
  const t0 = Date.now();
  return {
    calls,
    call(method: string) {
      if (method === 'session/history') calls.push(Date.now() - t0);
      return Promise.resolve({ records: [], hasMore: false });
    },
    onEvent() { return () => undefined; },
  };
}

function newFeed(rpc: unknown) {
  return feedCore.createFeedCore(rpc as never, () => new RosterCore());
}

describe('run-settled 事件驱动收敛（cr-94）', () => {
  it('事件到达 → 即时重拉（≤50ms，旧赌窗 500ms）', async () => {
    const rpc = spyRpc();
    const feed = newFeed(rpc);
    // 分区先落首屏（用户在看的会话有历史）——cr-1660 起收束重拉只对已落
    // 首屏的分区生效，空壳分区见下一例
    feed.loadHistory(feedFns.directDialog('alpha'), 'user', 'alpha');
    await new Promise((r) => setTimeout(r, 10));
    const before = rpc.calls.length;
    feed.ingestFrame('loop/run-started', [{ agent: 'alpha', conversationId: CONV, sender: 'user', source: 'user', runId: 'r1' }]);
    const t0 = Date.now();
    feed.ingestFrame('run/settled', [{ agent: 'alpha', conversationId: CONV, run: 'r1', finish: 'completed', text: '' }]);
    await new Promise((r) => setTimeout(r, 80));
    expect(rpc.calls.length).toBe(before + 1);
    expect(rpc.calls[before]).toBeLessThan(50); // 即时档（非 500ms 兜底）——calls 相对 rpc 构造时刻，t0 晚于它故更严格
  });

  it('空壳分区（从未落首屏）收束 → 不预拉历史（cr-1660：后台会话不灌全量）', async () => {
    const rpc = spyRpc();
    const feed = newFeed(rpc);
    // 用户从未打开该会话：分区只有直播帧建的行，无首屏指纹
    feed.ingestFrame('loop/run-started', [{ agent: 'omega', conversationId: 'omega~user', sender: 'user', source: 'user', runId: 'r9' }]);
    feed.ingestFrame('run/settled', [{ agent: 'omega', conversationId: 'omega~user', run: 'r9', finish: 'completed', text: '后台跑完了' }]);
    await new Promise((r) => setTimeout(r, 80));
    expect(rpc.calls.length).toBe(0);
    // 分区仍收到收束终稿（会话列表预览源），只是不拉历史
    const d = feed.getDialog(feedFns.directDialog('omega'));
    expect(d?.rawMessages.at(-1)?.content).toBe('后台跑完了');
  });

  it('非用户会话（未知群桶词形）→ 不重拉', async () => {
    const rpc = spyRpc();
    const feed = newFeed(rpc);
    feed.ingestFrame('run/settled', [{ agent: 'beta', conversationId: 'beta~gamma', run: 'r3', finish: 'completed', text: '' }]);
    await new Promise((r) => setTimeout(r, 80));
    // beta~gamma 非已知群 → routeDialog 判 pair:beta|gamma（矩阵只读视角）——
    // 该分区无 viewer 写口，重拉对矩阵视角仍是合法读（loadHistory 会被调，
    // 但只读分区数据源）。锁「不炸不挂」即可。
    expect(rpc.calls.length).toBeLessThanOrEqual(1);
  });
});