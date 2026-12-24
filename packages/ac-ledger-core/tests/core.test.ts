// ============================================================
// core.test.ts —— 文法/边界单源测试（cr-1245 B1）
// 红绿锚：改 compactionBoundaryOf / rowShadowedBy / domainFactsOf 任一
// 判据即红——8+2 案回归锁的纯核半边（行为锁半边在 ac-ledger 既有测试）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { compactionBoundaryOf, domainFactsOf, runDeliveryStateOf, runDeliverableOf, runSubmissionOf } from '../src/events-core.ts';
import { foldStepsOf } from '../src/fold-core.ts';
import { rowShadowedBy, isArchiveReviewResidue, archiveReviewRunShadowed, ARCHIVE_REVIEW_RUN_PREFIX, stepShadowMapOf, snapBoundaryToStep, firstSeenStepOrderOf } from '../src/fold-core.ts';
import type { LedgerRow } from '../src/records.ts';

describe('compactionBoundaryOf（cr-1245 B1 单源——cr-1192/cr-1156 回归锚）', () => {
  it('declared 大于 0 取声明值', () => {
    expect(compactionBoundaryOf(1323, 1465)).toBe(1323);
  });
  it('declared 为 0/负/缺席（存量老 writer 显式写 0 现场）回落事件自身 seq', () => {
    expect(compactionBoundaryOf(0, 42)).toBe(42);
    expect(compactionBoundaryOf(undefined, 42)).toBe(42);
    expect(compactionBoundaryOf(-1, 42)).toBe(42);
  });
  it('双双缺席为 0（无边界——读面同判无效）', () => {
    expect(compactionBoundaryOf(undefined, undefined)).toBe(0);
  });
});

describe('rowShadowedBy（cr-1160 P2 三级裁决——cr-1156/cr-1191 回归锚）', () => {
  const b = { boundarySeq: 100, endTs: 1000 };
  it('时刻放行前置：落账时刻晚于收束时刻恒 kept（seq 倒挂现场）', () => {
    expect(rowShadowedBy({ seq: 50, timestamp: 2000 }, b)).toBe(false);
  });
  it('位置维：seq 小于等于 boundarySeq 即 shadowed', () => {
    expect(rowShadowedBy({ seq: 100 }, b)).toBe(true);
    expect(rowShadowedBy({ seq: 101 }, b)).toBe(false);
  });
  it('时刻维（无 seq 行）：timestamp 小于等于 endTs 即 shadowed', () => {
    expect(rowShadowedBy({ timestamp: 999 }, b)).toBe(true);
    expect(rowShadowedBy({ timestamp: 1001 }, b)).toBe(false);
  });
  it('文件位置维兜底：v1 无 seq 无 timestamp 行按 beforeEvent（保守放行）', () => {
    expect(rowShadowedBy({}, b, true)).toBe(true);
    expect(rowShadowedBy({}, b)).toBe(false);
  });
  it('整理轮残留（cr-1702）：seq 大于边界仍按时刻随本代出清；事件后落账的残留照旧放行', () => {
    // 残留在保留尾部——按 seq 判不中边界（旧病灶），带 residue 标记改按时刻
    expect(rowShadowedBy({ seq: 105, timestamp: 995 }, b)).toBe(false); // 不标记 = 原口径不变
    expect(rowShadowedBy({ seq: 105, timestamp: 995, residue: true }, b)).toBe(true);
    expect(rowShadowedBy({ seq: 105, timestamp: 1001, residue: true }, b)).toBe(false); // 时刻放行前置照旧
  });
  it('整理轮残留判别（isArchiveReviewResidue）：请求行 source + 整理轮 run 前缀', () => {
    expect(isArchiveReviewResidue({ source: 'archive-review-request' })).toBe(true);
    expect(isArchiveReviewResidue({ run: ARCHIVE_REVIEW_RUN_PREFIX + '1' })).toBe(true);
    expect(isArchiveReviewResidue({ source: 'archive-summary' })).toBe(false); // 摘要行不是整理轮残留（走通用 shadow 判定：最新代留主日志、旧代随代归档 cr-1755）
    expect(isArchiveReviewResidue({ run: 'run-send-1' })).toBe(false);
  });
  it('投递槽五态判读（cr-1931 runDeliveryStateOf；cr-1939 命名对齐）：无契约 / 载体缺席 / 未提交 / 受阻 / 已提交；run-end 行 deliverable 经 domainFactsOf 投影', () => {
    expect(runDeliveryStateOf(undefined)).toBe('none');
    expect(runDeliveryStateOf({})).toBe('none');
    expect(runDeliveryStateOf({ deliverable: { kind: '' } })).toBe('none'); // 脏值当缺席
    expect(runDeliveryStateOf({ deliverable: { kind: 'result', via: 'submit' } })).toBe('unsubmitted');
    expect(runDeliveryStateOf({ deliverable: { kind: 'result', via: 'submit', carrierAbsent: true } })).toBe('carrier-absent');
    expect(runDeliveryStateOf({ deliverable: { kind: 'result' }, submission: { result: 'x', status: 'blocked', via: 'submit' } })).toBe('blocked');
    expect(runDeliveryStateOf({ deliverable: { kind: 'summary', via: 'session_digest' }, submission: { result: 'x', status: 'completed', via: 'session_digest' } })).toBe('submitted');
    // 读侧归一：via 原样保留（消费方按 via 校验）、脏 via 丢弃
    expect(runSubmissionOf({ result: 'x', status: 'completed', via: 'session_digest' })).toEqual({ result: 'x', status: 'completed', via: 'session_digest' });
    expect(runSubmissionOf({ result: 'x', status: 'completed', via: 7 })).toEqual({ result: 'x', status: 'completed' });
    expect(runDeliverableOf({ kind: 'result', via: 'submit', stop: true, carrierAbsent: false })).toEqual({ kind: 'result', via: 'submit' }); // stop 不入账本事实
    // 盘面 → run 事实：run-end 行 deliverable / submission 投影进 end
    const end = { type: 'run-end', run: 'run-1', finish: 'completed', timestamp: 1, seq: 1,
      deliverable: { kind: 'summary', via: 'session_digest' }, submission: { result: '总结', status: 'completed', via: 'session_digest' } } as unknown as LedgerRow;
    const rf = domainFactsOf('a', 2, [end], [], []).runs.get('run-1')!;
    expect(runDeliveryStateOf(rf.end)).toBe('submitted');
  });
  it('整理轮 run 级出清（archiveReviewRunShadowed，cr-1702）：起步不晚于压缩收束即整轮出清；步事件已搬走时回落收束时刻', () => {
    const step = { type: 'step/content', run: 'run-archive-run-1', step: 0, text: '整理', timestamp: 990, seq: 5 } as unknown as LedgerRow;
    const end = { type: 'run-end', run: 'run-archive-run-1', finish: 'completed', timestamp: 995, seq: 6 } as unknown as LedgerRow;
    const full = domainFactsOf('a', 2, [step, end], [], []).runs.get('run-archive-run-1')!;
    // 仅剩终态（步事件随归档段搬走——news~news 现场形态）
    const bare = domainFactsOf('a', 2, [end], [], []).runs.get('run-archive-run-1')!;
    const gen = { run: 'c', summary: '', boundarySeq: 1, endTs: 1000 };
    expect(archiveReviewRunShadowed(full, [gen])).toBe(true);
    expect(archiveReviewRunShadowed(bare, [gen])).toBe(true);
    // 压缩收束早于整理轮起步（该整理轮的编排尚未落边界）→ 不出清
    expect(archiveReviewRunShadowed(full, [{ ...gen, endTs: 900 }])).toBe(false);
  });
});

describe('domainFactsOf（归一化纯核——cr-1190 混合会话回归锚）', () => {
  it('v1 头行混合 v2 事件行：按行面判别不按头行（版本判据 = 行面）', () => {
    const rows: LedgerRow[] = [
      { type: 'message', role: 'agent', content: '答', agent_id: 'a', message_id: 'm1', timestamp: Date.parse('2026-11-20T10:00:00.000Z'), seq: 2 } as LedgerRow,
      { role: 'agent', content: '旧', agent_id: 'user', message_id: 'm0', timestamp: Date.parse('2026-11-20T09:00:00.000Z') } as LedgerRow,
    ];
    const facts = domainFactsOf('a', 1, rows, [], []); // 头行 version=1 而行面已 v2
    expect(facts.speech).toHaveLength(2); // 两代行都在场——不因头行 v1 丢行
  });
  it('未知 type 且无 role 的裸行不进任何事件面（撕裂/异形行容错——读侧保守）', () => {
    // 无 role 键的未知 type 行：V2_TYPES 外 → v1 分支 role 判别 miss →
    // 不进 speech/contexts（保守读——撕裂行不入事件面）
    const rows: LedgerRow[] = [
      { type: 'who-knows', content: 'x', agent_id: 'a', message_id: 'm9', timestamp: '', role: 'context', source: 'skill' } as unknown as LedgerRow,
    ];
    const facts = domainFactsOf('a', 2, rows, [], []);
    expect(facts.contexts).toHaveLength(1); // role=context 走 v1 判别面
    expect(facts.speech).toHaveLength(0);
  });
});

describe('步末计量挂末相位行 = tool-call（cr-1489 回归锚）', () => {
  // 写侧 service.journalStep 把 meter Object.assign 到步内末行——纯工具步 /
  // 正文先于工具的步，末行都是 step/tool-call。读侧三词同等收 meters。
  const rows = [
    { type: 'step/tool-call', run: 'r1', step: 0, toolCallId: 't1', name: 'x', arguments: '{}', timestamp: 1000, seq: 1, usage: { prompt: 3, completion: 5, total: 8 }, elapsedMs: 120 },
    { type: 'step/reasoning', run: 'r1', step: 1, text: '想', timestamp: 1100, seq: 2, usage: { prompt: 10, completion: 2, total: 12 } },
    { type: 'run-end', run: 'r1', finish: 'completed', usage: { prompt: 10, completion: 7, total: 12, steps: 2 }, timestamp: 1200, seq: 3 },
  ] as unknown as LedgerRow[];

  it('tool-call 行携带的计量进 meters（此前后者只认 reasoning/content → 整步丢失）', () => {
    const rf = domainFactsOf('a', 2, rows, [], []).runs.get('r1')!;
    expect(rf.meters.size).toBe(2);
    expect(rf.meters.get(0)?.usage?.total).toBe(8);
    expect(rf.meters.get(0)?.elapsedMs).toBe(120);
    expect(rf.meters.get(1)?.usage?.total).toBe(12);
  });

  it('foldStepsOf 读回步投影 usage / elapsedMs（写作单源）', () => {
    const rf = domainFactsOf('a', 2, rows, [], []).runs.get('r1')!;
    const steps = foldStepsOf(rf, [])!.steps;
    expect(steps).toHaveLength(2);
    expect(steps[0]!.usage?.total).toBe(8);
    expect(steps[0]!.elapsedMs).toBe(120);
    expect(steps[1]!.usage?.total).toBe(12);
  });
});

describe('cr-1761 步级停因 stopReason 随 meter 往返', () => {
  const rows = [
    { type: 'step/reasoning', run: 'r1', step: 0, text: '推演到一半', timestamp: 1000, seq: 1, aborted: true, stopReason: 'error' },
    { type: 'run-end', run: 'r1', finish: 'error', errorMessage: '模型流被服务端终止', timestamp: 1200, seq: 3 },
  ] as unknown as LedgerRow[];
  it('v2 行 → meters → fold 投影：三词（reasoning/content/tool-call）末行承载均可读回', () => {
    const rf = domainFactsOf('a', 2, rows, [], []).runs.get('r1')!;
    expect(rf.meters.get(0)?.stopReason).toBe('error');
    const steps = foldStepsOf(rf, [])!.steps;
    expect(steps[0]!.stopReason).toBe('error');
    expect(steps[0]!.aborted).toBe(true);
  });
  it('事件 → v2 行序列化（session-chain phaseRow）保留 stopReason', async () => {
    const { eventToV2Row } = await import('../src/session-chain.ts');
    const ev = domainFactsOf('a', 2, rows, [], []).runs.get('r1')!.events[0]!;
    const row = eventToV2Row(ev) as Record<string, unknown>;
    expect(row.stopReason).toBe('error');
  });
});

describe('cr-1804 同 runId 续跑步序回落 → 新段开桶（存量兜底）', () => {
  // cr-667 原地续跑同 runId、loop 步计数曾从 0 重起：按 step 序号归桶把两段并成
  // 一步（续跑终稿埋进旧步正文、末步变中断前口述——前端按「末步正文 = 终稿」
  // 取值即丢终稿）。写面已改步序续接（LoopRunRequest.stepBase），本面兜存量。
  const seg = (step: number, ts: number, text: string, call?: string) => [
    { type: 'step/reasoning', run: 'r1', step, stepId: 'r1:' + step, text: '想' + step, timestamp: ts, seq: ts },
    { type: 'step/content', run: 'r1', step, stepId: 'r1:' + step, text, timestamp: ts, seq: ts + 1 },
    ...(call ? [{ type: 'step/tool-call', run: 'r1', step, stepId: 'r1:' + step, toolCallId: call, name: 'x', arguments: '{}', timestamp: ts, seq: ts + 2 }] : []),
  ];
  const fold = (rows: unknown[]) => foldStepsOf(domainFactsOf('a', 2, rows as unknown as LedgerRow[], [], []).runs.get('r1')!, [])!.steps;
  it('段界 = 步序回落：两段各自独立、续跑终稿为末步、新段步身份键加段缀', () => {
    const steps = fold([
      ...seg(0, 100, '旧零', 'c0'), ...seg(1, 200, '旧一', 'c1'),
      ...seg(0, 900, '新零', 'd0'), ...seg(1, 1000, '新终稿'),
      { type: 'run-end', run: 'r1', finish: 'completed', timestamp: 1100, seq: 1100 },
    ]);
    expect(steps.map((s) => s.content)).toEqual(['旧零', '旧一', '新零', '新终稿']);
    expect(steps.map((s) => s.toolCalls?.length)).toEqual([1, 1, 1, undefined]);
    expect(steps.map((s) => s.ts)).toEqual([100, 200, 900, 1000]);
    expect(steps.map((s) => s.stepId)).toEqual(['r1:0', 'r1:1', 'r1:0~1', 'r1:1~1']);
  });
  it('单步原段（步序 0 → 回落 0）靠同步号异步时刻判段', () => {
    const steps = fold([...seg(0, 100, '旧零', 'c0'), ...seg(0, 900, '新零'), { type: 'run-end', run: 'r1', finish: 'completed', timestamp: 1000, seq: 1000 }]);
    expect(steps.map((s) => s.content)).toEqual(['旧零', '新零']);
  });
  it('同一步相位行恒同戳（journalStep 单戳）——正文后置 / 多调用不被误拆', () => {
    const steps = fold([
      { type: 'step/content', run: 'r1', step: 0, stepId: 'r1:0', text: '正文先于工具', timestamp: 500, seq: 1 },
      { type: 'step/tool-call', run: 'r1', step: 0, stepId: 'r1:0', toolCallId: 'c0', name: 'x', arguments: '{}', timestamp: 500, seq: 2 },
      { type: 'step/tool-call', run: 'r1', step: 0, stepId: 'r1:0', toolCallId: 'c1', name: 'x', arguments: '{}', timestamp: 500, seq: 3 },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.toolCalls).toHaveLength(2);
  });
});

describe('cr-1775 run-end 行 provider 往返', () => {
  const rows = [
    { type: 'step/content', run: 'r1', step: 0, text: '答', timestamp: 1000, seq: 1 },
    { type: 'run-end', run: 'r1', finish: 'completed', usage: { prompt: 10, completion: 7, total: 17, steps: 1 }, model: 'glm-5.4', provider: 'zhipu', timestamp: 1200, seq: 2 },
  ] as unknown as LedgerRow[];
  it('v2 行 → RunEndEvent 读回 model / provider 并列；事件 → v2 行（迁移/归档往返）不丢', async () => {
    const end = domainFactsOf('a', 2, rows, [], []).runs.get('r1')!.end!;
    expect(end.model).toBe('glm-5.4');
    expect(end.provider).toBe('zhipu');
    const { eventToV2Row } = await import('../src/session-chain.ts');
    expect(eventToV2Row(end)).toMatchObject({ type: 'run-end', model: 'glm-5.4', provider: 'zhipu' });
  });
  it('存量行无 provider：事件上缺席（不合成占位值）', () => {
    const legacy = [{ type: 'run-end', run: 'r2', finish: 'completed', model: 'glm-5.4', timestamp: 1200, seq: 3 }] as unknown as LedgerRow[];
    const end = domainFactsOf('a', 2, legacy, [], []).runs.get('r2')!.end!;
    expect(end.model).toBe('glm-5.4');
    expect('provider' in end).toBe(false);
  });
});

describe('步级出清（cr-2006——跨压缩代 run：前半由摘要承载、后半由轨迹承载）', () => {
  // run-x：步 0 [seq 1..3]、步 1 [4..6]（子调用卡 seq 7 不参与）、inject seq 8、步 2 [9]
  const rows = (): LedgerRow[] => [
    { type: 'step/content', run: 'run-x', step: 0, text: 's0', timestamp: 10, seq: 1 } as unknown as LedgerRow,
    { type: 'step/tool-call', run: 'run-x', step: 0, toolCallId: 't0', name: 'read', arguments: '{}', timestamp: 10, seq: 2 } as unknown as LedgerRow,
    { type: 'step/tool-call-result', run: 'run-x', toolCallId: 't0', result: { ok: true }, timestamp: 11, seq: 3 } as unknown as LedgerRow,
    { type: 'step/content', run: 'run-x', step: 1, text: 's1', timestamp: 20, seq: 4 } as unknown as LedgerRow,
    { type: 'step/tool-call', run: 'run-x', step: 1, toolCallId: 't1', name: 'read', arguments: '{}', timestamp: 20, seq: 5 } as unknown as LedgerRow,
    { type: 'step/tool-call-result', run: 'run-x', toolCallId: 't1', result: { ok: true }, timestamp: 21, seq: 6 } as unknown as LedgerRow,
    { type: 'step/tool-call-result', run: 'run-x', toolCallId: 't1#1', subcall: true, name: 'read', result: { ok: true }, timestamp: 21, seq: 7 } as unknown as LedgerRow,
    { type: 'inject', run: 'run-x', content: '注入', injectSource: 'skill', timestamp: 25, seq: 8 } as unknown as LedgerRow,
    { type: 'step/content', run: 'run-x', step: 2, text: 's2', timestamp: 30, seq: 9 } as unknown as LedgerRow,
  ];
  const b = (boundarySeq: number) => ({ run: 'c', summary: '', boundarySeq, endTs: 1000 });
  it('stepShadowMapOf：边界落在步中间 → 整步保留；整步在边界内 → 出清；result 经 toolCallId 归步、子调用卡不参与', () => {
    const rf = domainFactsOf('a', 2, rows(), [], []).runs.get('run-x')!;
    expect(firstSeenStepOrderOf(rf)).toEqual([0, 1, 2]);
    expect(stepShadowMapOf(rf, [b(5)]).get(0)).toBe(true); // [1,3] 全在边界内
    expect(stepShadowMapOf(rf, [b(5)]).get(1)).toBe(false); // tool-call(5) 过界、result(6) 未过 → 整步保留
    expect(stepShadowMapOf(rf, [b(6)]).get(1)).toBe(true); // host result 也过界 → 整步出清
    expect(stepShadowMapOf(rf, [b(5)]).get(2)).toBe(false);
    expect(stepShadowMapOf(rf, []).size).toBe(0); // 无边界 → 空表（消费方视为全保留）
  });
  it('snapBoundaryToStep：切点在步中间 → 退到该步首行之前；对齐步末不动；在飞 run 末步视为无上界', () => {
    const flying = domainFactsOf('a', 2, rows(), [], []); // 无 run-end = 在飞
    expect(snapBoundaryToStep(5, flying)).toBe(3); // 步 1 [4..6] 中间 → 退到 3
    expect(snapBoundaryToStep(6, flying)).toBe(6); // 步 1 末行——对齐，不动
    expect(snapBoundaryToStep(8, flying)).toBe(8); // inject 行不是步——不动
    expect(snapBoundaryToStep(9, flying)).toBe(8); // 在飞末步 [9, ∞) → 退到 8
    expect(snapBoundaryToStep(0, flying)).toBe(0);
    const settled = domainFactsOf('a', 2, [...rows(), { type: 'run-end', run: 'run-x', finish: 'completed', timestamp: 40, seq: 10 } as unknown as LedgerRow], [], []);
    expect(snapBoundaryToStep(9, settled)).toBe(9); // 已收束：末步有上界（9）——步末对齐
    expect(snapBoundaryToStep(10, settled)).toBe(10);
  });
});
