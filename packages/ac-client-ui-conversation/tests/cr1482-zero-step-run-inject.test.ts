// ============================================================
// cr-1482-zero-step-run-inject.test.ts —— 零步 run 注入卡挂靠
//
// 场景：error 收束的 run（空终稿行——content/thinking/toolCalls 皆空，
// 零步产出）在窗口内夹在「注入卡之后、后续正常轮之前」。其注入卡不得
// 挂到会话末轮链尾（时间线漂移），也不得 defer 永悬——剥键走位置启发，
// 挂到该 run 时间线上所属位置（其后第一个 agent 轮头）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { buildTurns } from 'ac-client-ui-conversation/client/feed.ts';
import { readFallbackProbes, resetFallbackProbes } from 'ac-client-ui-conversation/client/fallback-probes.ts';

/** 注入 event 行（帧行 run 键同形——cr-1285） */
const liveInj = (id: string, ts: number, runId: string) => ({
  id, role: 'event', content: '[当前时间] x', agent_id: 'system', timestamp: ts,
  source: { kind: 'datetime' }, contextContent: '[当前时间] x', runId,
} as never);

/** 空终稿行（error 收束零步 run——fold 终稿层投影形态） */
const emptyFinal = (runId: string, ts: number) => ({
  id: 'ef-' + runId, role: 'agent', content: '', agent_id: 'a', timestamp: ts, runId,
} as never);

const step = (id: string, ts: number, runId: string, text: string) => ({
  id, role: 'agent', content: text, agent_id: 'a', timestamp: ts, runId,
} as never);

describe('cr-1482：零步 run（error 收束空终稿行）的注入卡挂靠', () => {
  it('空终稿行不计「run 在窗」——卡剥键挂后续轮头，不 defer 不漂尾', () => {
    resetFallbackProbes();
    const turns = buildTurns([
      { id: 'u1', role: 'user', content: '问', agent_id: 'user', timestamp: 500 } as never,
      liveInj('c1', 600, 'run-gone'),           // 注入卡（归属 run-gone）
      emptyFinal('run-gone', 700),               // error 收束：零步空终稿行
      { id: 'u2', role: 'user', content: '继续', agent_id: 'user', timestamp: 800 } as never,
      step('s1', 900, 'run-next', '下一轮回答'),  // 后续正常 run 首步
    ]);
    // run-gone 无承载步：卡不得 defer 永悬后由收尾兜底漂挂末轮链尾
    const owner = turns.find(t => t.agent_id === 'a');
    expect(owner?.injects?.length).toBe(1);
    expect(owner?.injects?.[0].runId).toBeUndefined();       // 剥键
    expect(owner?.injects?.[0].afterStep).toBe(0);            // 挂轮头（非链尾）
    expect(owner?.steps.length).toBe(1);                      // 末轮不含漂移卡
    expect(readFallbackProbes()['inject-run-miss']).toBeDefined(); // 剥键探针计数
  });

  it('对照：正常 run（首步在场）仍走 run 键精确挂靠——判据收窄不回归', () => {
    resetFallbackProbes();
    const turns = buildTurns([
      liveInj('c1', 600, 'run-ok'),
      step('s1', 900, 'run-ok', '回答'),
    ]);
    const owner = turns.find(t => t.agent_id === 'a');
    expect(owner?.injects?.length).toBe(1);
    expect(owner?.injects?.[0].runId).toBe('run-ok');
    expect(owner?.injects?.[0].afterStep).toBe(0);
    expect(readFallbackProbes()['inject-run-miss']).toBeUndefined();
  });
});