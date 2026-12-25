// ============================================================
// ac-client-ui-runview/tests/activity-projection.test.ts —— activity[] 分桶投影（cr-1614）
//
// runs/snapshot 载荷自 running[] 改 activity[]（壳 → 镜像 → RPC 分桶一贯到底）：
//   · run 在场 = 运行中（矩阵运行中格与 runningTotal 口径不变）
//   · run 缺席：等人优先于排队（提问挡住了后面的消息），会话桶只归一组
//   · 旧宿主（无 activity 字段）→ 三组皆空
// ============================================================
import { describe, it, expect } from 'vitest';
import { sessionActivityCount, toRunsSnapshot, type PRunsSnapshot } from '../client/index.ts';

const AGENTS = [{ id: 'user' }, { id: 'alpha' }, { id: 'beta' }];

describe('toRunsSnapshot · activity 分桶投影（cr-1614）', () => {
  it('run 在场 = 运行中；run 缺席时等人优先于排队；会话桶只归一组；分类复用 M19 规则', () => {
    const s = toRunsSnapshot({
      ledgers: [],
      groups: [{ groupId: 'g-1', name: '群一', memberCount: 2 }],
      activity: [
        { agentId: 'alpha', conversationId: 'user~alpha', handle: 'user~alpha', run: { runId: 'r1', startedAt: 10, phase: 'acting', since: 11, step: 1, tools: [{ name: 'pwsh', startedAt: 11 }] }, queue: [{ id: 'q9', enqueuedAt: 12, source: 'user' }], pending: [] },
        { agentId: 'beta', conversationId: 'uuid-1', handle: 'uuid-1~beta', queue: [{ id: 'q1', enqueuedAt: 20, source: 'user' }, { id: 'q2', enqueuedAt: 25, source: 'agent' }], pending: [] },
        { agentId: 'alpha', conversationId: 'alpha~beta', handle: 'alpha~beta~alpha', queue: [{ id: 'q3', enqueuedAt: 30, source: 'user' }], pending: [{ id: 'dur-1', kind: 'ask', since: 28 }, { id: 'dur-2', kind: 'approval', since: 26 }] },
        { agentId: 'alpha', conversationId: 'g-1', handle: 'g-1~alpha', queue: [], pending: [{ id: 'dur-3', kind: 'ask', since: 40 }] },
      ],
    } satisfies PRunsSnapshot, AGENTS);
    // 运行中：口径与改前一致（带排队的在跑会话仍只在运行中组）
    expect(s.running).toEqual([{ convKey: 'chat~user~alpha', kind: 'chat', agentId: 'alpha', startedAt: 10 }]);
    expect(s.coverage.runningTotal).toBe(1);
    // 排队中：最早入队时刻 + 条数
    expect(s.queued).toEqual([{ convKey: 'single~uuid-1', kind: 'single', agentId: 'beta', since: 20, count: 2 }]);
    // 等人中：最早发起时刻 + 条数 + 种类去重；同时有排队的会话只归等人组
    expect(s.pending).toEqual([
      { convKey: 'chat~alpha~beta', kind: 'chat', agentId: 'alpha', since: 26, count: 2, kinds: ['ask', 'approval'] },
      { convKey: 'group~g-1~alpha', kind: 'group', agentId: 'alpha', since: 40, count: 1, kinds: ['ask'] },
    ]);
    // cr-1851 rail 徽章口径 = 三桶求和（会话数，不是条数：排队 2 条的会话只算 1）
    expect(sessionActivityCount(s)).toBe(4);
  });

  it('旧宿主（无 activity / ledgers 字段）→ 三组皆空、矩阵空态（不镜像不猜）', () => {
    const legacy = { groups: [] } as unknown as PRunsSnapshot;
    const s = toRunsSnapshot(legacy, AGENTS);
    expect(s.running).toEqual([]);
    expect(s.queued).toEqual([]);
    expect(s.pending).toEqual([]);
    expect(s.ledgers).toEqual([]);
    expect(s.coverage).toEqual({ pairSessions: 0, runningTotal: 0 });
    expect(sessionActivityCount(s)).toBe(0);
  });

  it('账本行有向落格（cr-1854）：会话 × 持有人域 → (owner, peer)；非端点域（user 镜像）无格但计会话数', () => {
    const s = toRunsSnapshot({
      ledgers: [
        { conversationId: 'user~alpha', domain: 'alpha', messageCount: 3, size: 300, updatedAt: 7, windows: { h1: 0, d1: 3, d3: 3, d7: 3, d30: 3 }, contextTokens: 100, maxContextTokens: 1000 },
        { conversationId: 'alpha~beta', domain: 'beta', messageCount: 5, size: 500, updatedAt: 9 },
        // user 镜像域对 agent⇄agent 任务会话也有投递行——非端点域，无格可落
        { conversationId: 'alpha~beta', domain: 'user', messageCount: 9, size: 900, updatedAt: 11 },
        // 未注册端点 / singles 不入矩阵
        { conversationId: 'alpha~ghost', domain: 'alpha', messageCount: 1, size: 10, updatedAt: 1 },
        { conversationId: 'uuid-1', domain: 'alpha', messageCount: 2, size: 20, updatedAt: 2 },
      ],
      activity: [],
      groups: [],
    } satisfies PRunsSnapshot, AGENTS);
    expect(s.ledgers).toEqual([
      // 上下文热力字段（cr-1855）透传；缺省字段不出现（镜像 / 未入账账本）
      { key: 'chat~user~alpha', owner: 'alpha', peer: 'user', messageCount: 3, lastActivity: 7, bytes: 300, windows: { h1: 0, d1: 3, d3: 3, d7: 3, d30: 3 }, contextTokens: 100, maxContextTokens: 1000 },
      { key: 'chat~alpha~beta', owner: 'beta', peer: 'alpha', messageCount: 5, lastActivity: 9, bytes: 500 },
    ]);
    // 会话数按对桶会话计（两端注册），不是账本行数
    expect(s.coverage.pairSessions).toBe(2);
  });

  it('列轴加群（cr-2025）：在册群全体进 groups（kind group，无成员流也占列）；成员流账本行 → group~gid / 持有人 = 成员 / peer = 群；他域行与非名册持有人丢弃；pairSessions 只数对桶', () => {
    const s = toRunsSnapshot({
      ledgers: [
        { conversationId: 'g-1~alpha', domain: 'alpha', messageCount: 4, size: 400, updatedAt: 5, windows: { h1: 1, d1: 4, d3: 4, d7: 4, d30: 4 }, contextTokens: 50, maxContextTokens: 1000 },
        { conversationId: 'g-1~beta', domain: 'beta', messageCount: 2, size: 200, updatedAt: 6 },
        // 持有人 ≠ 右段成员（他域投递行）→ 无行可落
        { conversationId: 'g-1~alpha', domain: 'beta', messageCount: 9, size: 900, updatedAt: 9 },
        // 持有人不在名册 → 无行可落
        { conversationId: 'g-1~ghost', domain: 'ghost', messageCount: 1, size: 10, updatedAt: 1 },
        // 孤儿群流（群不在册）→ 不认（宿主已滤，前端同口径）
        { conversationId: 'g-gone~alpha', domain: 'alpha', messageCount: 1, size: 10, updatedAt: 1 },
        // 对桶行不受影响
        { conversationId: 'alpha~beta', domain: 'alpha', messageCount: 3, size: 300, updatedAt: 7 },
      ],
      activity: [],
      groups: [{ groupId: 'g-1', name: '群一', memberCount: 3 }, { groupId: 'g-2', name: '群二', memberCount: 1 }],
    } satisfies PRunsSnapshot, AGENTS);
    expect(s.groups).toEqual([
      { id: 'g-1', name: '群一', kind: 'group', memberCount: 3 },
      { id: 'g-2', name: '群二', kind: 'group', memberCount: 1 },
    ]);
    expect(s.ledgers).toEqual([
      { key: 'group~g-1', owner: 'alpha', peer: 'g-1', messageCount: 4, lastActivity: 5, bytes: 400, windows: { h1: 1, d1: 4, d3: 4, d7: 4, d30: 4 }, contextTokens: 50, maxContextTokens: 1000 },
      { key: 'group~g-1', owner: 'beta', peer: 'g-1', messageCount: 2, lastActivity: 6, bytes: 200 },
      { key: 'chat~alpha~beta', owner: 'alpha', peer: 'beta', messageCount: 3, lastActivity: 7, bytes: 300 },
    ]);
    // 行轴不含群（群只有列）；覆盖面只数对桶
    expect(s.members.some((m) => m.kind === 'group')).toBe(false);
    expect(s.coverage.pairSessions).toBe(1);
  });

  it('sessionActivityCount：快照缺席（域件未装载 / 首拉前）= 0 → 徽章不渲染', () => {
    expect(sessionActivityCount(null)).toBe(0);
    expect(sessionActivityCount(undefined)).toBe(0);
  });
});
