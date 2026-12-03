// ============================================================
// view.test.ts —— 会话读面视图组装单测（cr-768）：lite 投影语义 +
// 零变异纪律（cr-55 病理防复发）+ 视图指纹（短路判据）+ 组装投影面。
// cr-973：viewer 物化账本退役——终稿层经 projectUserReplay 读时投影，
// 种子行改为 agent 域 LedgerWriter 直落（user.test/derive.test 同期退役）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assembleSessionView, historyView } from '../src/view.ts';
import { LedgerWriter, sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-view-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const LONG = 'x'.repeat(5 * 1024);
const BIG = { blob: 'y'.repeat(10 * 1024) };

/** 种一个会话：agent 域终稿行（run 键）+ journal（含超长步） */
async function seed(conv: string): Promise<void> {
  const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
  await w.deliver({ role: 'agent', content: '终稿', agent_id: 'alpha', requestId: 'rq-1', uuid: conv, run: 'run-1', timestamp: '2026-11-09T10:00:00.000Z' });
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
    await w.appendEvents([{ type: 'step/content', run: 'run-q1', step: 0, text: '半途', ts: 1 }]);
    await w.settle({ role: 'agent', content: '', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'error', undefined, 'LLM 响应超时');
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
    await w2.deliver({ role: 'agent', content: '第二稿', agent_id: 'alpha', requestId: 'rq-2', uuid: 'fp-1', run: 'run-2', timestamp: '2026-11-09T10:00:01.000Z' });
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
    await w.settle({ role: 'agent', content: '一并回答', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'ok', undefined, undefined, 'viewer', ['q1', 'q2']);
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
    await w.settle({ role: 'agent', content: '答', agent_id: 'alpha', requestId: 'reply-q1', uuid: conv, run: 'run-q1' }, 'run-q1', 'ok', undefined, undefined, 'viewer', ['q1']);
    const out = assembleSessionView(ROOT, conv);
    expect(out.find((r) => r.role === 'assistant' && r.content === '答')!.mergedCount).toBeUndefined();
    const raw = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', conv), 'messages.jsonl'), 'utf-8');
    expect(raw).not.toContain('inboundRequestIds');
  });
});