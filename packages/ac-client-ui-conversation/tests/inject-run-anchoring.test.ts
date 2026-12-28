// ============================================================
// inject-run-anchoring.test.ts —— 注入卡直播挂靠：按 run 键挂靠
//
// 注入卡挂靠三路径（刷新 / 直播 / 上翻）恒同。
// 双拍同形断言：同一注入事实——直播帧行（带 run 键）与刷新投影行
//（journal-inject 落账带 run）——经 buildTurns 产出恒同挂靠（轮 +
// afterStep）。无 run 键的后端帧回落位置启发。
// ============================================================
import { describe, it, expect } from 'vitest';
import { buildTurns, historyRowToChatMessage } from '../client/feed.ts';
import { toHistoryMessages } from '../client/historyApi.ts';
import { readFallbackProbes, resetFallbackProbes } from '../client/fallback-probes.ts';

/** 直播注入行（showEventNotice 产物同形，带 runId） */
const liveInj = (id: string, ts: number, runId?: string) => ({
  id, role: 'event', content: '已加载技能 demo', agent_id: 'system', timestamp: ts,
  source: { kind: 'skill' }, contextContent: '<system-reminder>技能正文</system-reminder>',
  ...(runId !== undefined ? { runId } : {}),
} as never);

/** agent 步行（历史展开形——带 runId/stepId） */
const step = (id: string, ts: number, runId: string, persistedMsgId: string) => ({
  id, role: 'agent', content: '', thinking: '想', agent_id: 'a', timestamp: ts,
  toolCalls: [], runId, stepId: runId + ':0', persistedMsgId,
} as never);

describe('run 键挂靠：直播卡挂到归属 run 的轮（按键不猜）', () => {
  it('run 中途注入（帧行 run 键在场，卡在步1 与步2 之间）→ afterStep=1', () => {
    resetFallbackProbes();
    const turns = buildTurns([
      step('s1', 1000, 'run1', 'a1'),
      liveInj('c1', 1500, 'run1'),
      step('s2', 2000, 'run1', 'a1'),
    ]);
    expect(turns.length).toBe(1); // 不拆轮
    expect(turns[0].injects?.length).toBe(1);
    expect(turns[0].injects?.[0].afterStep).toBe(1); // 步1 后
    expect(turns[0].injects?.[0].runId).toBe('run1');
    expect(readFallbackProbes()['inject-run-miss']).toBeUndefined(); // 键命中不走兜底
  });

  it('注入先于 run 首步（卡到窗早于步）→ 延迟挂该 run 轮头（afterStep=0）', () => {
    const turns = buildTurns([
      { id: 'u1', role: 'user', content: '问', agent_id: 'user', timestamp: 500 } as never,
      liveInj('c1', 600, 'run1'),
      step('s1', 1000, 'run1', 'a1'),
      step('s2', 2000, 'run1', 'a1'),
    ]);
    const owner = turns.find(t => t.agent_id === 'a');
    expect(owner?.injects?.length).toBe(1);
    expect(owner?.injects?.[0].afterStep).toBe(0); // 轮头
  });

  it('归属 run 不在窗口（窗口边界态）→ 剥键走兜底 + 探针计数', () => {
    resetFallbackProbes();
    const turns = buildTurns([
      liveInj('c1', 1100, 'run-gone'), // 无同 run 步在窗
      step('s1', 2000, 'run9', 'a9'),
    ]);
    // 剥键后走位置启发：挂窗口内 agent 轮头
    const owner = turns.find(t => t.agent_id === 'a');
    expect(owner?.injects?.length).toBe(1);
    expect(owner?.injects?.[0].runId).toBeUndefined();
    expect(readFallbackProbes()['inject-run-miss']).toEqual({ hits: 1, rows: 1 });
  });

  it('无 run 键帧：回落位置启发', () => {
    resetFallbackProbes();
    const turns = buildTurns([
      step('s1', 1000, 'run1', 'a1'),
      liveInj('c1', 1500), // 无 run 键
      step('s2', 2000, 'run1', 'a1'),
    ]);
    expect(turns[0].injects?.[0].afterStep).toBe(1); // 位置启发原位
    expect(readFallbackProbes()['inject-run-miss']).toBeUndefined();
  });
});

describe('双拍同形：直播行与刷新投影行恒同挂靠', () => {
  // 同一注入事实两形态：
  //   直播 = session/context-injected 帧行（run 键 + agent_id=system）
  //   刷新 = journal-inject 投影行（run 归口 + ts 恢复落盘位）
  it('run 中途注入：直播 afterStep == 刷新 afterStep', () => {
    // 直播拍：帧行插在步1 与步2 之间（append 序 = 落盘序）
    const liveTurns = buildTurns([
      step('s1', 1000, 'run1', 'a1'),
      liveInj('c1', 1500, 'run1'),
      step('s2', 2000, 'run1', 'a1'),
    ]);
    // 刷新拍：投影行（fold projectInject 产物形——run 键 + 时间全序落位）。
    // steps[].ts = epoch ms，与行 timestamp 同基准（Date.UTC(2026,0,1) 起）——
    // 卡 ts 落在步1 与步2 之间（还原落盘位，与直播拍同事实）
    const T0 = Date.UTC(2026, 0, 1);
    const rows = [
      { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: Date.parse('2026-01-01T00:00:00.500Z') },
      {
        role: 'agent', content: '', agent_id: 'a', message_id: 'm1', run: 'run1', timestamp: Date.parse('2026-01-01T00:00:02Z'),
        steps: [
          { content: '', reasoning: '想', stepId: 'run1:0', ts: T0 + 1000 },
          { content: '终', stepId: 'run1:1', ts: T0 + 2000 },
        ],
      },
      { role: 'context', content: '<system-reminder>技能正文</system-reminder>', source: 'skill', label: '已加载技能 demo', agent_id: 'a', message_id: 'inj-1', timestamp: Date.parse('2026-01-01T00:00:01.500Z'), run: 'run1' },
    ];
    const histTurns = buildTurns(toHistoryMessages(rows as never, 'a~user').map(r => historyRowToChatMessage(r)));
    // 双拍挂靠恒同：同轮 + 同 afterStep
    const liveOwner = liveTurns.find(t => t.agent_id === 'a');
    const histOwner = histTurns.find(t => t.agent_id === 'a');
    expect(liveOwner?.injects?.length).toBe(1);
    expect(histOwner?.injects?.length).toBe(1);
    expect(liveOwner?.injects?.[0].afterStep).toBe(histOwner?.injects?.[0].afterStep);
  });
});

// ============================================================
// cr-2141 2026-12-28 —— run 首步前到窗：before-run 材料（时间信息 / MCP 目录 /
// 技能目录 / 执行者清单）的直播帧先于首步入窗（before-run 消费点发射早于
// loop/run-started），刷新投影行同形（fold 活投影/尾段直落带 run）。此前
// runsInWindow 判不出来 → 剥键走位置启发 → cur 是用户轮 → 降级逐张「独立上下文」
// 卡（发送后立即冒出 4 张、首步到达再跳进链头——用户现场）。
// ============================================================
describe('run 首步前到窗（cr-2141）：尾段 run 键卡 → 占位轮', () => {
  const R = 'run-send-1798470238640-szfd';
  const user = (id: string, ts: number) => ({ id, role: 'user', content: '你好', agent_id: 'user', timestamp: ts } as never);
  /** 直播注入行（showEventNotice 产物同形：帧带 run 键 + 注入目标 agent 归属） */
  const material = (id: string, ts: number, kind: string, label: string, agent = 'a', runId: string | undefined = R) => ({
    id, role: 'event', content: label, agent_id: agent, timestamp: ts,
    source: { kind, summary: '' }, injectBytes: 300, ...(runId !== undefined ? { runId } : {}),
  } as never);
  const four = (ts: number, agent = 'a', runId?: string) => [
    material('inj-1', ts, 'datetime', '时间信息', agent, runId),
    material('inj-2', ts + 6, 'mcp', 'MCP 服务器', agent, runId),
    material('inj-3', ts + 10, 'skill', '技能目录', agent, runId),
    material('inj-4', ts + 15, 'executor', '执行者角色清单', agent, runId),
  ];

  it('直播：用户消息 → 材料 ×4（首步未到）→ 占位 agent 轮挂轮头，不降级独立上下文、不走剥键探针', () => {
    resetFallbackProbes();
    const turns = buildTurns([user('u1', 640), ...four(899)], true);
    expect(turns.map((t) => t.agent_id)).toEqual(['user', 'a']);
    const ph = turns[1]!;
    expect(ph.steps).toEqual([]);
    expect(ph.final).toBeNull();
    expect(ph.turnId).toBe(R); // 占位轮与真轮同键（渲染 key 稳定）
    expect(ph.injects?.map((c) => [c.label, c.afterStep, c.runId])).toEqual([
      ['时间信息', 0, R], ['MCP 服务器', 0, R], ['技能目录', 0, R], ['执行者角色清单', 0, R],
    ]);
    expect(turns.some((t) => t.agent_id === 'system')).toBe(false);
    expect(readFallbackProbes()['inject-run-miss']).toBeUndefined();
  });

  it('首步到达 → 真轮接替（同 turnId = run 键），材料转链头 afterStep=0', () => {
    const turns = buildTurns([user('u1', 640), ...four(899), step('s1', 5000, R, 'a1')], true);
    expect(turns.map((t) => t.agent_id)).toEqual(['user', 'a']);
    const owner = turns[1]!;
    expect(owner.turnId).toBe(R);
    expect(owner.steps).toHaveLength(1);
    expect(owner.injects?.map((c) => c.afterStep)).toEqual([0, 0, 0, 0]);
    expect(turns.some((t) => t.agent_id === 'system')).toBe(false);
  });

  it('刷新投影行同形（toHistoryMessages：用户行 + 带 run 的 context 行，run 尚无步）→ 同占位轮', () => {
    const rows = toHistoryMessages([
      { role: 'user', content: '你好', agent_id: 'user', message_id: 'u1', timestamp: 640, turnId: 'u1' },
      { role: 'context', content: '[当前时间] 2026-12-28', source: 'datetime', label: '时间信息', agent_id: 'a', message_id: 'inj-1', timestamp: 899, bytes: 24, run: R },
      { role: 'context', content: '## MCP 服务器', source: 'mcp', label: 'MCP 服务器', agent_id: 'a', message_id: 'inj-2', timestamp: 905, bytes: 11, run: R },
    ] as never, 'a~user');
    const turns = buildTurns(rows.map((r) => historyRowToChatMessage(r)));
    expect(turns.map((t) => t.agent_id)).toEqual(['user', 'a']);
    expect(turns[1]!.turnId).toBe(R);
    expect(turns[1]!.injects?.map((c) => [c.label, c.afterStep, c.content])).toEqual([
      ['时间信息', 0, '[当前时间] 2026-12-28'], ['MCP 服务器', 0, '## MCP 服务器'],
    ]);
    expect(turns.some((t) => t.agent_id === 'system')).toBe(false);
  });

  it('多轮：前一 agent 轮在场 → 占位轮接在用户轮之后，不挂前一轮链尾', () => {
    const turns = buildTurns([
      step('s0', 100, 'run0', 'a0'), { id: 'f0', role: 'agent', content: '上一轮回复', agent_id: 'a', timestamp: 200, runId: 'run0', turnId: 'run0' } as never,
      user('u2', 300), ...four(350),
    ]);
    expect(turns.map((t) => t.agent_id)).toEqual(['a', 'user', 'a']);
    expect(turns[0]!.injects).toBeUndefined(); // 前一轮不被污染
    expect(turns[2]!.turnId).toBe(R);
    expect(turns[2]!.injects).toHaveLength(4);
  });

  it('非尾段（其后已有别的轮）→ 维持剥键兜底 + 探针（窗口边界态不变）', () => {
    resetFallbackProbes();
    const turns = buildTurns([...four(899), user('u2', 950), step('s1', 5000, 'run9', 'a9')]);
    const owner = turns.find((t) => t.agent_id === 'a')!;
    expect(owner.injects?.every((c) => c.runId === undefined && c.afterStep === 0)).toBe(true);
    expect(readFallbackProbes()['inject-run-miss']).toEqual({ hits: 4, rows: 4 });
  });

  it('归属缺席（system）无法成轮 → 回落降级 system 空轮（独立卡）', () => {
    const turns = buildTurns([user('u1', 640), ...four(899, 'system')]);
    expect(turns.map((t) => t.agent_id)).toEqual(['user', 'system']);
    expect(turns[1]!.injects).toHaveLength(4);
  });
});
