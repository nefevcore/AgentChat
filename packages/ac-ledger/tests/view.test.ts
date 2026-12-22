// ============================================================
// view.test.ts —— 会话读面视图组装单测（cr-768）：lite 投影语义 +
// 零变异纪律（cr-55 病理防复发）+ 视图指纹（短路判据）+ 组装投影面。
// cr-973：viewer 物化账本退役——终稿层经 projectUserReplay 读时投影，
// 种子行改为 agent 域 LedgerWriter 直落（user.test/derive.test 同期退役）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RunFinish } from 'ac-ledger-core';
import { assembleSessionView, historyView, runStepsOf } from '../src/view.ts';
import { foldLlmReplay, foldSession } from '../src/fold.ts';
import { LedgerWriter, sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-view-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const LONG = 'x'.repeat(5 * 1024);
const BIG = { blob: 'y'.repeat(10 * 1024) };

/** 种一个会话：agent 域终稿行（run 键）+ journal（含超长步） */
async function seed(conv: string): Promise<void> {
  const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
  await w.deliver({ role: 'agent', content: '终稿', agent_id: 'alpha', requestId: 'rq-1', uuid: conv, run: 'run-1', timestamp: Date.parse('2026-11-09T10:00:00.000Z') });
  const journalFile = path.join(sessionDir(ROOT, 'alpha', conv), 'journal', 'partials.jsonl');
  fs.mkdirSync(path.dirname(journalFile), { recursive: true });
  fs.writeFileSync(journalFile, [
    JSON.stringify({ type: 'journal-step', run: 'run-1', step: 1, content: '想', reasoning: LONG, toolCalls: [{ id: 'c1', name: 'read', arguments: LONG }], toolResults: [{ ok: true, output: BIG }] }),
    JSON.stringify({ type: 'journal-settled', run: 'run-1', finish: 'ok' }),
  ].join('\n') + '\n', 'utf-8');
}

describe('cr-807 error 收束错误行读面透传', () => {
  it('error run（空终稿）：盲区投 steps 行 + context+error 行紧随——刷新后红条可见', async () => {
    const conv = 'err-view-1';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '用户问', agent_id: 'user', requestId: 'q1', uuid: conv });
    await w.appendEvents([{ type: 'step/content', run: 'run-q1', step: 0, text: '半途', timestamp: 1 }]);
    await w.settle({ role: 'agent', content: '', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'error', { errorMessage: 'LLM 响应超时' });
    const out = assembleSessionView(ROOT, conv, {});
    // 盲区 steps 行（cr-628/698 既有）+ 错误行（cr-807 新增）
    const errRow = out.find((r) => r.role === 'error');
    expect(errRow).toMatchObject({ content: 'LLM 响应超时', agent_id: 'alpha', run: 'run-q1' });
    // 错误行位于盲区 steps 行之后（渲染序：轨迹 → 红条）
    const stepIdx = out.findIndex((r) => Array.isArray(r.steps));
    expect(out.indexOf(errRow!)).toBeGreaterThan(stepIdx);
  });
});

describe('lite 视图投影（cr-768 回填 cr-54/55）', () => {
  it('超长 reasoning/arguments 截断为摘要，result 换 truncated 摘要对象', async () => {
    await seed('lite-1');
    const out = assembleSessionView(ROOT, 'lite-1', { view: 'lite' });
    const step = (out.find((r) => Array.isArray(r.steps))!.steps as Array<{ reasoning?: string; toolCalls?: Array<{ arguments: string; result: unknown; resultTruncated?: boolean }> }>)[0]!;
    expect(step.reasoning).toMatch(/^x{2048}…\[\+3072B 截断\]$/);
    expect(step.toolCalls![0]!.arguments).toMatch(/^x{2048}…\[\+3072B 截断\]$/);
    expect(step.toolCalls![0]!.resultTruncated).toBe(true);
    expect(step.toolCalls![0]!.result).toMatchObject({ truncated: true });
  });

  it('零变异：lite 投影后磁盘原文重读不变（浅拷贝纪律——cr-55 病理防复发）', async () => {
    await seed('lite-2');
    const before = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', 'lite-2'), 'journal', 'partials.jsonl'), 'utf-8');
    assembleSessionView(ROOT, 'lite-2', { view: 'lite' });
    const after = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', 'lite-2'), 'journal', 'partials.jsonl'), 'utf-8');
    expect(after).toBe(before);
    // 同批 full 视图（不带 lite）不受 lite 投影污染——两视图行内容互不干扰
    const full = assembleSessionView(ROOT, 'lite-2');
    const step = (full.find((r) => Array.isArray(r.steps))!.steps as Array<{ reasoning?: string }>)[0]!;
    expect(step.reasoning).toBe(LONG);
  });

  it('短字段原样直通（低于阈值不截断——语义等价）', async () => {
    await seed('lite-3');
    const jf = path.join(sessionDir(ROOT, 'alpha', 'lite-3'), 'journal', 'partials.jsonl');
    fs.writeFileSync(jf, [
      JSON.stringify({ type: 'journal-step', run: 'run-1', step: 1, content: '想', reasoning: '短思考', toolCalls: [{ id: 'c9', name: 'read', arguments: '{}' }], toolResults: [{ ok: true, output: '小结果' }] }),
      JSON.stringify({ type: 'journal-settled', run: 'run-1', finish: 'ok' }),
    ].join('\n') + '\n', 'utf-8');
    const out = assembleSessionView(ROOT, 'lite-3', { view: 'lite' });
    const step = (out.find((r) => Array.isArray(r.steps))!.steps as Array<{ reasoning?: string; toolCalls?: Array<{ arguments: string; result: unknown; resultTruncated?: boolean }> }>)[0]!;
    expect(step.reasoning).toBe('短思考');
    expect(step.toolCalls![0]!.arguments).toBe('{}');
    expect(step.toolCalls![0]!.result).toEqual({ ok: true, output: '小结果' });
    expect(step.toolCalls![0]!.resultTruncated).toBeUndefined();
  });
});

describe('historyView 视图指纹（cr-768 回填 2026-09-19 短路判据）', () => {
  it('文件未变 → 指纹不变；追加行 → 指纹变', async () => {
    await seed('fp-1');
    const v1 = historyView(ROOT, 'fp-1');
    expect(v1.fingerprint).not.toBe('');
    expect(v1.domains).toEqual(['alpha']);
    expect(historyView(ROOT, 'fp-1').fingerprint).toBe(v1.fingerprint);
    // 追加终稿行（agent 域账本变化）→ 指纹必变（agent 域账本是 replay
    // 输入——指纹必须盖住；cr-973 起 viewer 域不再存在）
    const w2 = new LedgerWriter(sessionDir(ROOT, 'alpha', 'fp-1'), { participants: ['alpha', 'user'], kind: 'user' });
    await w2.deliver({ role: 'agent', content: '第二稿', agent_id: 'alpha', requestId: 'rq-2', uuid: 'fp-1', run: 'run-2', timestamp: Date.parse('2026-11-09T10:00:01.000Z') });
    expect(historyView(ROOT, 'fp-1').fingerprint).not.toBe(v1.fingerprint);
  });

  it('agent 域 journal 追加 → 指纹变（跨域复合——单域指纹盖不住的窗口）', async () => {
    await seed('fp-2');
    const v1 = historyView(ROOT, 'fp-2');
    const jf = path.join(sessionDir(ROOT, 'alpha', 'fp-2'), 'journal', 'partials.jsonl');
    fs.appendFileSync(jf, JSON.stringify({ type: 'journal-step', run: 'run-1', step: 2, content: '补步' }) + '\n', 'utf-8');
    expect(historyView(ROOT, 'fp-2').fingerprint).not.toBe(v1.fingerprint);
  });
});

describe('assembleSessionView 组装投影面（行为等价锁定）', () => {
  it('peer 行带 steps + 注入行归口 + 盲区 run 投出', async () => {
    await seed('asm-1');
    // 盲区 run：journal 有步无终稿行
    const jf = path.join(sessionDir(ROOT, 'alpha', 'asm-1'), 'journal', 'partials.jsonl');
    fs.appendFileSync(jf, [
      JSON.stringify({ type: 'journal-step', run: 'orphan-1', step: 1, content: '孤儿步' }),
    ].join('\n') + '\n', 'utf-8');
    const out = assembleSessionView(ROOT, 'asm-1');
    const peer = out.find((r) => r.role === 'assistant' && r.content === '终稿');
    expect(peer).toBeDefined();
    expect(peer!.run).toBe('run-1');
    expect((peer!.steps as unknown[]).length).toBe(1);
    expect(peer!.partial).toBeUndefined();
    const orphan = out.find((r) => r.run === 'orphan-1');
    expect(orphan).toBeDefined();
    expect(orphan!.partial).toBe(true);
    expect(orphan!.agent_id).toBe('alpha');
  });
});

// cr-1544：合并回复标注落账→投影端到端（run-end 行 inboundRequestIds →
// 终稿行 mergedCount——前端链栏「合并回复 N 条」的数据源）
describe('cr-1544 合并消费标注（cr-1543 合并批 → 终稿行 mergedCount）', () => {
  it('N≥2：run-end 落 inboundRequestIds，投影终稿行带 mergedCount', async () => {
    const conv = 'merge-2';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', uuid: conv });
    await w.deliver({ role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', uuid: conv });
    await w.settle({ role: 'agent', content: '一并回答', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'completed', { origin: 'viewer', inboundRequestIds: ['q1', 'q2'] });
    const out = assembleSessionView(ROOT, conv);
    const final = out.find((r) => r.role === 'assistant' && r.content === '一并回答')!;
    expect(final.mergedCount).toBe(2);
    // 落盘面：run-end 行携带 id 集（读侧派生不另存副本）
    const raw = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', conv), 'messages.jsonl'), 'utf-8');
    const end = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === 'run-end')!;
    expect(end.inboundRequestIds).toEqual(['q1', 'q2']);
  });
  it('N=1：run-end 不落键、终稿行无 mergedCount（单条 run 存量形态零变化）', async () => {
    const conv = 'merge-1';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', uuid: conv });
    await w.settle({ role: 'agent', content: '答', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'completed', { origin: 'viewer', inboundRequestIds: ['q1'] });
    const out = assembleSessionView(ROOT, conv);
    expect(out.find((r) => r.role === 'assistant' && r.content === '答')!.mergedCount).toBeUndefined();
    const raw = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', conv), 'messages.jsonl'), 'utf-8');
    expect(raw).not.toContain('inboundRequestIds');
  });
});

// cr-1618：非 completed 收束标注——run-end 行 finish 派生到 run 主投影行的 finish / finishLabel。
// 标注落读侧投影而非帧处理：收束后视图以账本重拉为准，帧上标的会被重拉覆盖。
describe('cr-1618 非正常收束标注（读侧投影派生）', () => {
  const writer = (conv: string) => new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });

  it('max-steps / veto / error：终稿行带 finish + 词表标注；completed 行不带（常态不标）', async () => {
    const w = writer('finish-marks');
    const cases: Array<[RunFinish, string, string]> = [['max-steps', '步数预算耗尽', '末步旁白'], ['veto', '起跑前被拦截', '拦截说明'], ['error', '运行出错', '出错了']];
    for (const [i, [finish, label, text]] of cases.entries()) {
      await w.deliver({ role: 'agent', content: '问' + i, agent_id: 'user', requestId: 'q' + i, uuid: 'finish-marks' });
      await w.settle({ role: 'agent', content: text, agent_id: 'alpha', requestId: 'reply-q' + i, uuid: 'finish-marks', run: 'run-q' + i }, 'run-q' + i, finish);
    }
    await w.deliver({ role: 'agent', content: '再问', agent_id: 'user', requestId: 'qc', uuid: 'finish-marks' });
    await w.settle({ role: 'agent', content: '正常答', agent_id: 'alpha', requestId: 'reply-qc', uuid: 'finish-marks', run: 'run-qc' }, 'run-qc', 'completed');
    const out = assembleSessionView(ROOT, 'finish-marks');
    for (const [finish, label, text] of cases) {
      expect(out.find((r) => r.content === text)).toMatchObject({ finish, finishLabel: label });
    }
    const ok = out.find((r) => r.content === '正常答')!;
    expect(ok.finish).toBeUndefined();
    expect(ok.finishLabel).toBeUndefined();
  });

  it('空正文的非 completed 收束：终稿行被终稿层剔除——标注随盲区 steps 行（interrupted）', async () => {
    const w = writer('finish-blind');
    await w.deliver({ role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', uuid: 'finish-blind' });
    await w.appendEvents([{ type: 'step/content', run: 'run-q1', step: 0, text: '半途', timestamp: 1 }]);
    await w.settle({ role: 'agent', content: '', agent_id: 'alpha', requestId: 'reply-q1', uuid: 'finish-blind', run: 'run-q1' }, 'run-q1', 'interrupted');
    const out = assembleSessionView(ROOT, 'finish-blind');
    expect(out.find((r) => r.run === 'run-q1' && Array.isArray(r.steps))).toMatchObject({ role: 'assistant', finish: 'interrupted', finishLabel: '被中断' });
  });
});

// ── cr-1588：送达时刻排序（排队信展示序 = 落账序） ──
// 排队信 = run 在途时用户又发一条，发言时刻早于落账时刻（cr-1345 消费点
// 落账）。投影若只按 timestamp 排，它会插到在途 run 的终稿之前——展示序
// ≠ 落账序，LLM 回放里「问二」跑到「答一」之前。排序键 = deliveredAt ??
// timestamp（存量行缺席回落发言时刻，老行为不变）。
describe('cr-1588 送达时刻排序（排队信展示序 = 落账序）', () => {
  const writeRows = (conv: string, rows: Array<Record<string, unknown>>): void => {
    const dir = sessionDir(ROOT, 'alpha', conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' },
      ...rows,
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };
  // 账本形态（与写面一致）：只有**排队信**（run 在途时发出、收束后补落）带
  // deliveredAt；其余行恒缺席（读面回落 timestamp）。deliveredAt 与 timestamp
  // 同量级（真实写入是 Date.now()）——混量级会让排序键失去意义。
  const T0 = Date.parse('2026-12-04T10:00:00.000Z');
  const queueRows = (withDeliveredAt: boolean): Array<Record<string, unknown>> => {
    const at = (v: number): Record<string, number> => (withDeliveredAt ? { deliveredAt: v } : {});
    return [
      { type: 'message', role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-12-04T10:00:00.000Z'), seq: 1, delivered: true },
      { type: 'step/content', run: 'run-1', step: 0, text: '答一', timestamp: 1004, seq: 2 },
      { type: 'message', role: 'agent', content: '答一', agent_id: 'alpha', requestId: 'r1', run: 'run-1', message_id: 'r1', timestamp: Date.parse('2026-12-04T10:00:09.000Z'), seq: 3, delivered: 'final' },
      { type: 'run-end', run: 'run-1', finish: 'completed', timestamp: 5001, seq: 4 },
      // 排队第二问：发送时刻 10:00:03（早于答一），落账在 run-1 收束之后（5002）
      { type: 'message', role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', message_id: 'q2', timestamp: Date.parse('2026-12-04T10:00:03.000Z'), ...at(T0 + 12_000), seq: 5, delivered: true },
      { type: 'step/content', run: 'run-2', step: 0, text: '答二', timestamp: 5003, seq: 6 },
      { type: 'message', role: 'agent', content: '答二', agent_id: 'alpha', requestId: 'r2', run: 'run-2', message_id: 'r2', timestamp: Date.parse('2026-12-04T10:00:20.000Z'), seq: 7, delivered: 'final' },
      { type: 'run-end', run: 'run-2', finish: 'completed', timestamp: 6001, seq: 8 },
    ];
  };

  it('投影：问二落在答一之后（按 deliveredAt 而非发送时刻）', () => {
    writeRows('queue-1', queueRows(true));
    const out = assembleSessionView(ROOT, 'queue-1');
    expect(out.filter((r) => r.role === 'user' || r.role === 'assistant').map((r) => r.content))
      .toEqual(['问一', '答一', '问二', '答二']);
  });

  it('LLM 回放同口径：答一不被读成对问二的回答', () => {
    writeRows('queue-2', queueRows(true));
    const msgs = foldLlmReplay(foldSession(ROOT, 'queue-2'), 'alpha', ROOT, 'queue-2');
    expect(msgs.map((m) => m.content)).toEqual(['问一', '答一', '问二', '答二']);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('写面：deliveredAt 只随显式声明落盘（writer 不自行打戳——写入时刻 ≠ 语义位置）', async () => {
    const conv = 'queue-writer';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    // 常规落账（缺省）：不落 deliveredAt——否则迁移/物化等事后补写会整体排到末尾
    await w.deliver({ role: 'agent', content: '常规问', agent_id: 'user', requestId: 'q1', uuid: conv });
    await w.settle({ role: 'agent', content: '常规答', agent_id: 'alpha', requestId: 'r1', uuid: conv, run: 'run-q1' }, 'run-q1', 'completed');
    // 消费点补落（显式——deliverQueuedRow 的形态）：保留声明值
    await w.deliver({ role: 'agent', content: '排队问', agent_id: 'user', requestId: 'q2', uuid: conv, timestamp: Date.parse('2026-12-04T10:00:00.000Z'), deliveredAt: 1796400000000 });
    const rows = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', conv), 'messages.jsonl'), 'utf-8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const speech = rows.filter((row) => row.type === 'message');
    const byId = new Map(speech.map((row) => [row.requestId as string, row]));
    expect(byId.get('q1')!.deliveredAt).toBeUndefined();
    expect(byId.get('r1')!.deliveredAt).toBeUndefined();
    expect(byId.get('q2')!.deliveredAt).toBe(1796400000000);
  });

  it('跨域去重：保留副本无 deliveredAt 时按消息键归集（消费时刻不丢）', () => {
    // 排队信两份：user 域出站行（发送时落，无 deliveredAt）+ agent 域入站行
    //（消费点落，带 deliveredAt）。foldUserReplay 保留 user 域那份——归集让
    // 消费时刻跟过来，投影不被排回发送位置。
    const conv = 'queue-cross';
    const udir = sessionDir(ROOT, 'user', conv);
    const adir = sessionDir(ROOT, 'alpha', conv);
    fs.mkdirSync(udir, { recursive: true });
    fs.mkdirSync(adir, { recursive: true });
    const header = { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' };
    fs.writeFileSync(path.join(udir, 'messages.jsonl'), [header,
      { type: 'message', role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-12-04T10:00:00.000Z'), seq: 1, delivered: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(adir, 'messages.jsonl'), [header,
      { type: 'message', role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-12-04T10:00:00.000Z'), seq: 1, delivered: true },
      { type: 'message', role: 'agent', content: '答一', agent_id: 'alpha', requestId: 'r1', run: 'run-1', message_id: 'r1', timestamp: Date.parse('2026-12-04T10:00:09.000Z'), seq: 2, delivered: 'final' },
      { type: 'run-end', run: 'run-1', finish: 'completed', timestamp: 5001, seq: 3 },
      // 排队问二：发送时刻早于答一，收起后消费点补落（带 deliveredAt）
      { type: 'message', role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', message_id: 'q2', timestamp: Date.parse('2026-12-04T10:00:03.000Z'), deliveredAt: Date.parse('2026-12-04T10:00:12.000Z'), seq: 4, delivered: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const out = assembleSessionView(ROOT, conv);
    expect(out.filter((r) => r.role === 'user' || r.role === 'assistant').map((r) => r.content))
      .toEqual(['问一', '答一', '问二']);
  });

  // cr-1737：ask 作答 user 域出站行的结构化载荷（问答 Q/A——前端 QA 气泡数据面）
  // 经 user 回放 → 主投影用户行透传；普通发言行不落 payload 键
  it('cr-1737：user 域发言行 payload 透传到主投影用户行', () => {
    const conv = 'ask-payload';
    const udir = sessionDir(ROOT, 'user', conv);
    const adir = sessionDir(ROOT, 'alpha', conv);
    fs.mkdirSync(udir, { recursive: true });
    fs.mkdirSync(adir, { recursive: true });
    const header = { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' };
    const at = Date.parse('2026-12-04T10:00:00.000Z');
    fs.writeFileSync(path.join(udir, 'messages.jsonl'), [header,
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: at, seq: 1, delivered: true },
      { type: 'message', role: 'agent', content: '- 「继续？」: 是', agent_id: 'user', requestId: 'ask-dur-1', message_id: 'ask-dur-1', timestamp: at + 2000, seq: 2, delivered: true,
        payload: { interactionId: 'dur-1', questions: [{ question: '继续？', options: ['是', '否'] }], answers: ['是'], outcome: 'answered' } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(adir, 'messages.jsonl'), [header,
      { type: 'message', role: 'agent', content: '答', agent_id: 'alpha', requestId: 'r1', run: 'run-1', message_id: 'r1', timestamp: at + 1000, seq: 1, delivered: 'final' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const users = assembleSessionView(ROOT, conv).filter((r) => r.role === 'user');
    expect(users.map((r) => [r.content, r.payload])).toEqual([
      ['问', undefined],
      ['- 「继续？」: 是', { interactionId: 'dur-1', questions: [{ question: '继续？', options: ['是', '否'] }], answers: ['是'], outcome: 'answered' }],
    ]);
  });

  it('存量行缺席 deliveredAt：回落发言时刻（老行为不变）', () => {
    writeRows('queue-3', queueRows(false));
    const out = assembleSessionView(ROOT, 'queue-3');
    expect(out.filter((r) => r.role === 'user' || r.role === 'assistant').map((r) => r.content))
      .toEqual(['问一', '问二', '答一', '答二']);
  });
});

// ── cr-1589：时刻键统一后的两处排序语义回归锁（迁移彩排对拍实锤——旧码读旧盘
// vs 新码读迁移后盘，仅此两类行位次漂移；修复 = 保持旧口径） ──
describe('cr-1589 时刻键统一：无时刻行的排序位次（旧行为等价锁）', () => {
  const writeRows = (conv: string, rows: Array<Record<string, unknown>>): void => {
    const dir = sessionDir(ROOT, 'alpha', conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' },
      ...rows,
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };
  const T0 = Date.parse('2026-11-09T10:00:00.000Z');

  it('注入行 timestamp=0（v1→v2 迁移边对无盖戳 journal 行的落值）视同 now——不排到时间线头部', () => {
    writeRows('tz-inject', [
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: T0, seq: 1 },
      { type: 'inject', run: 'run-1', content: '插话', injectionId: 'inj-1', timestamp: 0, seq: 2 },
      { type: 'step/content', run: 'run-1', step: 0, text: '答', timestamp: T0 + 5000, seq: 3 },
      { type: 'message', role: 'agent', content: '答', agent_id: 'alpha', requestId: 'r1', run: 'run-1', message_id: 'r1', timestamp: T0 + 6000, seq: 4 },
    ]);
    const out = assembleSessionView(ROOT, 'tz-inject');
    // 旧口径 ev.ts || Date.now()：0 视同 now → 注入卡落在时间线末（不抢到首位）
    expect(out.map((r) => [r.role, r.message_id])).toEqual([
      ['user', 'q1'], ['assistant', 'r1'], ['context', 'inj-1'],
    ]);
  });

  it('缺 timestamp 的裸发言行：视图守尾（同旧口径 NaN 守尾），不排到头部', () => {
    writeRows('tz-bare', [
      { type: 'message', role: 'agent', content: '旧问', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: T0, seq: 1 },
      { type: 'message', role: 'agent', content: '裸行', agent_id: 'user', requestId: 'q2', message_id: 'q2', seq: 2 },
      { type: 'message', role: 'agent', content: '新答', agent_id: 'alpha', requestId: 'r1', message_id: 'r1', timestamp: T0 + 9000, seq: 3 },
    ]);
    const out = assembleSessionView(ROOT, 'tz-bare');
    expect(out.map((r) => r.message_id)).toEqual(['q1', 'r1', 'q2']);
  });
});

// ── cr-1926：显式提交（cr-1918）收束的终稿归位——视图消费方（前端 toHistoryMessages /
// summary 档 summaryRow）按「末步正文 = 终稿」契约只读末步 content、不读行级 content；
// submit 收束的 run 末步是纯工具步，终稿正文只在终稿行 → 不归位即收束重拉后终稿丢失
//（01a29b8a 现场实锤：行级 40 字、steps[0].content 长度 0） ──
describe('cr-1926 submit 收束：提交正文归位末步（视图层步投影）', () => {
  const writeRows = (conv: string, rows: Array<Record<string, unknown>>): void => {
    const dir = sessionDir(ROOT, 'alpha', conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' },
      ...rows,
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };
  const T0 = Date.parse('2026-12-22T10:18:18.000Z');
  const RUN = 'run-send-1';
  /** submit 收束 run（现场同形：末步 = run_code 宿主调用 + submit 子调用，无 step/content） */
  const submitRows = (narration?: string): Array<Record<string, unknown>> => [
    { type: 'message', role: 'agent', content: '测试 submit 调用', agent_id: 'user', requestId: 'send-1', message_id: 'send-1', timestamp: T0, seq: 1, delivered: true },
    // 同步相位行恒同 timestamp（写面不变量——stepBucketKeyer 据此分桶，异戳会被拆段）
    { type: 'step/reasoning', run: RUN, step: 0, stepId: RUN + ':0', text: '想', timestamp: T0 + 1, seq: 2 },
    ...(narration !== undefined ? [{ type: 'step/content', run: RUN, step: 0, stepId: RUN + ':0', text: narration, timestamp: T0 + 1, seq: 3 }] : []),
    { type: 'step/tool-call', run: RUN, step: 0, stepId: RUN + ':0', toolCallId: 'call-1', name: 'run_code', arguments: '{}', timestamp: T0 + 1, seq: 4 },
    { type: 'step/tool-call-result', run: RUN, toolCallId: 'call-1#1', result: { ok: true }, durationMs: 0, name: 'submit', subcall: true, arguments: '{"result":"答案 42"}', timestamp: T0 + 4, seq: 5 },
    { type: 'step/tool-call-result', run: RUN, toolCallId: 'call-1', result: { ok: true, output: {} }, durationMs: 95, name: 'run_code', timestamp: T0 + 5, seq: 6 },
    { type: 'message', role: 'agent', content: '答案 42', agent_id: 'alpha', requestId: 'reply-send-1', run: RUN, message_id: 'reply-send-1', timestamp: T0 + 6, seq: 7, delivered: 'final' },
    { type: 'run-end', run: RUN, finish: 'completed', submission: { result: '答案 42', status: 'completed' }, timestamp: T0 + 7, seq: 8 },
  ];

  it('终稿行：行级 content 与末步 content 同为提交正文（前端按步展开即见终稿）', () => {
    writeRows('submit-view-1', submitRows());
    const row = assembleSessionView(ROOT, 'submit-view-1').find((r) => r.run === RUN)!;
    expect(row.content).toBe('答案 42');
    const steps = row.steps as Array<{ content: string; toolCalls?: Array<{ name: string }> }>;
    expect(steps.at(-1)!.content).toBe('答案 42');
    // 步骨架不动：仍是工具步（宿主 run_code + submit 子调用卡）
    expect(steps.at(-1)!.toolCalls!.map((tc) => tc.name)).toEqual(['run_code', 'submit']);
  });

  it('summary 档（cr-1661 剥行级 content）：末步 content 仍为提交正文且不截', () => {
    writeRows('submit-view-2', submitRows());
    const row = assembleSessionView(ROOT, 'submit-view-2', { steps: 'summary' }).find((r) => r.run === RUN)!;
    expect(row.content).toBe('');
    expect(row.stepsSummary).toBe(true);
    expect((row.steps as Array<{ content: string }>).at(-1)!.content).toBe('答案 42');
  });

  it('session/steps（runStepsOf，链栏展开换身）：与视图行同源——末步 content = 提交正文', () => {
    writeRows('submit-view-3', submitRows());
    expect(runStepsOf(ROOT, 'submit-view-3', RUN)!.at(-1)!.content).toBe('答案 42');
  });

  it('末步带旁白（口述 + submit 同步）：旁白保留在前、提交正文接后——不丢字不重投', () => {
    writeRows('submit-view-4', submitRows('我来提交'));
    const row = assembleSessionView(ROOT, 'submit-view-4').find((r) => r.run === RUN)!;
    expect((row.steps as Array<{ content: string }>).at(-1)!.content).toBe('我来提交\n\n答案 42');
  });

  it('聚合轨迹（journal 收束即清后的 v1 物化 segment 行）：直通支同样归位', () => {
    writeRows('submit-view-7', [
      { type: 'message', role: 'agent', content: '测试 submit 调用', agent_id: 'user', requestId: 'send-1', message_id: 'send-1', timestamp: T0, seq: 1, delivered: true },
      { type: 'segment', role: 'agent', source: 'segment', run: RUN, content: '', timestamp: T0 + 1, seq: 2,
        steps: [{ content: '', toolCalls: [{ id: 'call-1', name: 'run_code', arguments: '{}', result: { ok: true, output: {} } }], ts: T0 + 1, stepId: RUN + ':0' }] },
      { type: 'message', role: 'agent', content: '答案 42', agent_id: 'alpha', requestId: 'reply-send-1', run: RUN, message_id: 'reply-send-1', timestamp: T0 + 6, seq: 7, delivered: 'final' },
      { type: 'run-end', run: RUN, finish: 'completed', submission: { result: '答案 42', status: 'completed' }, timestamp: T0 + 7, seq: 8 },
    ]);
    expect(runStepsOf(ROOT, 'submit-view-7', RUN)!.at(-1)!.content).toBe('答案 42');
  });

  it('自然收束（无 submission）：末步 content 原样——归位只在 run-end 行带 submission 时生效', () => {
    writeRows('submit-view-5', [
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: T0, seq: 1, delivered: true },
      { type: 'step/content', run: RUN, step: 0, stepId: RUN + ':0', text: '自然终稿', timestamp: T0 + 1, seq: 2 },
      { type: 'message', role: 'agent', content: '自然终稿', agent_id: 'alpha', requestId: 'r1', run: RUN, message_id: 'r1', timestamp: T0 + 2, seq: 3, delivered: 'final' },
      { type: 'run-end', run: RUN, finish: 'completed', timestamp: T0 + 3, seq: 4 },
    ]);
    expect(runStepsOf(ROOT, 'submit-view-5', RUN)!.at(-1)!.content).toBe('自然终稿');
  });

  it('零变异：归位不写回盘（fold 缓存复用两次投影同值，盘上原文不变）', () => {
    writeRows('submit-view-6', submitRows());
    const file = path.join(sessionDir(ROOT, 'alpha', 'submit-view-6'), 'messages.jsonl');
    const before = fs.readFileSync(file, 'utf-8');
    const a = assembleSessionView(ROOT, 'submit-view-6').find((r) => r.run === RUN)!;
    const b = assembleSessionView(ROOT, 'submit-view-6').find((r) => r.run === RUN)!;
    expect((a.steps as Array<{ content: string }>).at(-1)!.content).toBe('答案 42');
    expect((b.steps as Array<{ content: string }>).at(-1)!.content).toBe('答案 42');
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });
});
