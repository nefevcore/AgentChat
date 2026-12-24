// ============================================================
// projection.test.ts —— 回放投影单源测试（cr-1245 B2）
// 红绿锚：改 replayProjection 任一段（shadow 过滤/伪行合成/摘要头选择）
// 即红。cr-1214（版本判据 = 行面）/cr-1229（伪行计量）回归锁。
// ============================================================
import { describe, it, expect } from 'vitest';
import { replayProjection, replayTokensFor } from '../src/projection.ts';
import { domainFactsOf } from 'ac-ledger-core';
import type { LedgerRow } from 'ac-ledger-core';

// 同一步相位行恒同戳（journalStep 单次调用单戳——cr-1804 fold 段界判据依赖此不变量；
// 异步时刻的同步号行会被判为续跑新段）
const v2Rows = (run: string): LedgerRow[] => [
  { type: 'step/content', run, step: 0, text: '查一下', timestamp: 100, seq: 1 } as unknown as LedgerRow,
  { type: 'step/tool-call', run, step: 0, toolCallId: 't1', name: 'run_code', arguments: '{}', timestamp: 100, seq: 2 } as unknown as LedgerRow,
  { type: 'step/tool-call-result', run, toolCallId: 't1', result: { ok: true, output: '结果' }, timestamp: 102, seq: 3 } as unknown as LedgerRow,
  { type: 'run-end', run, finish: 'completed', timestamp: 103, seq: 4 } as unknown as LedgerRow,
  { type: 'message', role: 'agent', content: '答', agent_id: 'a', message_id: 'm1', timestamp: Date.parse('2026-11-22T10:00:00.000Z'), seq: 5 } as LedgerRow,
];

describe('replayProjection（cr-1245 B2 单源——cr-1214/1229 回归锚）', () => {
  it('v2 事件行折叠出伪行（估算器口径 = 物化时代恒等）——cr-1229', () => {
    const rows = v2Rows('r1');
    const facts = domainFactsOf('a', 2, rows, [], []);
    const proj = replayProjection(rows, facts, null, { viewer: 'a' });
    expect(proj.pseudo).toHaveLength(1);
    expect(proj.pseudo[0]!.steps).toHaveLength(1);
  });
  it('版本判据 = 行面：头行 v1 而行面 v2 → 伪行照合成（cr-1214 混合会话）', () => {
    const rows = v2Rows('r1');
    const facts = domainFactsOf('a', 1, rows, [], []); // version=1 而行面 v2
    const proj = replayProjection(rows, facts, null, { viewer: 'a' });
    expect(proj.pseudo.length).toBeGreaterThan(0);
  });
  it('伪行计回放口径（steps 展开——不为 0）', () => {
    const rows = v2Rows('r1');
    const facts = domainFactsOf('a', 2, rows, [], []);
    const proj = replayProjection(rows, facts, null, { viewer: 'a' });
    expect(replayTokensFor(proj, 'a')).toBeGreaterThan(0);
  });
  it('activeOnly：代边界后落账的行放行（时刻维），边界前行 shadow', () => {
    const rows: LedgerRow[] = [
      { type: 'compaction', run: 'c1', boundarySeq: 10, timestamp: Date.parse('2026-11-21T00:00:00.000Z'), seq: 11 } as unknown as LedgerRow,
      { type: 'message', role: 'agent', content: '旧', agent_id: 'a', message_id: 'old', timestamp: Date.parse('2026-11-20T09:00:00.000Z'), seq: 5 } as LedgerRow, // 落账早于收束 → shadow
      { type: 'message', role: 'agent', content: '新', agent_id: 'a', message_id: 'new', timestamp: Date.parse('2026-11-22T09:00:00.000Z'), seq: 12 } as LedgerRow, // 晚于收束 → 时刻放行
    ];
    const facts = domainFactsOf('a', 2, rows, [], []);
    const proj = replayProjection(rows, facts, null, { activeOnly: true, viewer: 'a' });
    expect(proj.picked.some((r) => (r as { message_id?: string }).message_id === 'new')).toBe(true);
    expect(proj.picked.some((r) => (r as { message_id?: string }).message_id === 'old')).toBe(false);
  });
  it('整理轮残留随本代压缩出清（cr-1702）——请求行与整理轮的行/伪行不进活跃投影（按时刻，不看 seq）', () => {
    const t0 = Date.parse('2026-12-10T15:00:00.000Z');
    const rows: LedgerRow[] = [
      { type: 'message', role: 'agent', content: '近期对话', agent_id: 'a', message_id: 'm-keep', timestamp: t0 + 1000, seq: 2 } as LedgerRow,
      { role: 'context', source: 'archive-review-request', content: '[归档整理] 请提交总结', agent_id: 'a', message_id: 'archive-run-1', timestamp: t0 + 2000, seq: 3 } as unknown as LedgerRow,
      { type: 'step/content', run: 'run-archive-run-1', step: 0, text: '整理中间步', timestamp: t0 + 3000, seq: 4 } as unknown as LedgerRow,
      { type: 'message', role: 'agent', content: '整理完成', agent_id: 'a', message_id: 'reply-archive-run-1', run: 'run-archive-run-1', timestamp: t0 + 4000, seq: 5 } as unknown as LedgerRow,
      // 边界在残留之前（残留在保留尾部）——按 seq 判残留恒活跃
      { type: 'compaction', run: 'c1', boundarySeq: 1, timestamp: t0 + 5000, seq: 6 } as unknown as LedgerRow,
    ];
    const facts = domainFactsOf('a', 2, rows, [], []);
    const proj = replayProjection(rows, facts, null, { activeOnly: true, viewer: 'a' });
    // 请求行 / 整理轮终稿出清（compaction 事件行自身不经 shadow 谓词——排除面在消费方）
    expect(proj.picked.filter((r) => r.message_id).map((r) => r.message_id)).toEqual(['m-keep']);
    expect(proj.pseudo).toHaveLength(0); // 整理轮轨迹伪行出清
    // 压缩未发生（非 activeOnly）时照常投影——出清由压缩边界驱动，不是词面黑名单
    const full = replayProjection(rows, facts, null, { viewer: 'a' });
    expect(full.picked).toHaveLength(5);
    expect(full.pseudo).toHaveLength(1);
  });
});

describe('cr-2006 估算 = 注入口径（跨边界 run 步级过滤 + 图片附件计入）', () => {
  const straddle = (): LedgerRow[] => [
    { type: 'step/content', run: 'r9', step: 0, text: 'a', timestamp: 10, seq: 1 } as unknown as LedgerRow,
    { type: 'step/tool-call', run: 'r9', step: 0, toolCallId: 't0', name: 'x', arguments: '{}', timestamp: 10, seq: 2 } as unknown as LedgerRow,
    { type: 'step/tool-call-result', run: 'r9', toolCallId: 't0', result: { ok: true }, timestamp: 11, seq: 3 } as unknown as LedgerRow,
    { type: 'step/content', run: 'r9', step: 1, text: 'b', timestamp: 20, seq: 4 } as unknown as LedgerRow,
    { type: 'step/tool-call', run: 'r9', step: 1, toolCallId: 't1', name: 'x', arguments: '{}', timestamp: 20, seq: 5 } as unknown as LedgerRow,
    { type: 'step/tool-call-result', run: 'r9', toolCallId: 't1', result: { ok: true }, timestamp: 21, seq: 6 } as unknown as LedgerRow,
    { type: 'run-end', run: 'r9', finish: 'completed', timestamp: 22, seq: 7 } as unknown as LedgerRow,
    { type: 'message', role: 'agent', content: '答', agent_id: 'a', message_id: 'm9', timestamp: 30, seq: 8 } as LedgerRow,
  ];
  const withGen = (boundarySeq: number): LedgerRow[] => [...straddle(), { type: 'compaction', run: 'c9', boundarySeq, timestamp: 1000, seq: 9 } as unknown as LedgerRow];
  const pseudoStepsOf = (boundarySeq: number) => {
    const rows = withGen(boundarySeq);
    return replayProjection(rows, domainFactsOf('a', 2, rows, [], []), null, { activeOnly: true, viewer: 'a' }).pseudo[0]?.steps ?? [];
  };
  it('跨边界 run：伪行 steps 按步过滤——步中间边界整步保留（不是按行切）、步末边界整步出清、全在边界内伪行消失', () => {
    expect(pseudoStepsOf(2).map((s) => s.content)).toEqual(['a', 'b']); // 步 0 中间 → 步 0 整步保留
    expect(pseudoStepsOf(3).map((s) => s.content)).toEqual(['b']); // 步 0 末行 → 步 0 出清
    expect(pseudoStepsOf(5).map((s) => s.content)).toEqual(['b']); // 步 1 中间（result 未过）→ 步 1 整步保留
    expect(pseudoStepsOf(5)[0]?.toolCalls?.[0]?.result).toEqual({ ok: true }); // 保留的是整步（含 result）
    expect(pseudoStepsOf(6)).toEqual([]); // 全部整步在边界内 → 伪行消失
  });
  it('图片附件按张计入（正文只是标签文本）——high 1000 / low 256 / 缺省按 high', () => {
    const base = replayTokensFor(replayProjection([{ type: 'message', role: 'agent', content: '已注入图片 a.png、b.png', agent_id: 'a', message_id: 'i', timestamp: 1, seq: 1 } as LedgerRow], domainFactsOf('a', 2, [], [], []), null, { viewer: 'a' }), 'a');
    const withImg = replayTokensFor(replayProjection([{ type: 'message', role: 'agent', content: '已注入图片 a.png、b.png', agent_id: 'a', message_id: 'i', timestamp: 1, seq: 1, attachments: [{ kind: 'image', detail: 'high' }, { kind: 'image', detail: 'low' }, { kind: 'image' }] } as unknown as LedgerRow], domainFactsOf('a', 2, [], [], []), null, { viewer: 'a' }), 'a');
    expect(withImg - base).toBe(1000 + 256 + 1000);
  });
});
