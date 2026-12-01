// ============================================================
// view-pagination.test.ts —— cr-1509：轮级分页 + fold 指纹缓存
//                            cr-1511：steps 摘要档 + runStepsOf 懒加载
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assembleSessionView, pageByTurns, runStepsOf, type ViewRow } from '../src/view.ts';
import { clearFoldCache, foldSession, foldSessionCached, summarizeStep, STEP_SUMMARY } from '../src/fold.ts';
import { conversationFingerprint } from '../src/fingerprint.ts';
import { readLedger } from '../src/reader.ts';
import { LedgerWriter, sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-turnpage-' + process.pid);
beforeEach(() => { fs.mkdirSync(ROOT, { recursive: true }); clearFoldCache(); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const row = (role: ViewRow['role'], content: string, extra: Partial<ViewRow> = {}): ViewRow => ({ role, content, ...extra });

describe('pageByTurns：轮 = user 行 + 其后非 user 行', () => {
  it('尾部 N 轮：大 run 不吃页、短回复不撑页', () => {
    const all: ViewRow[] = [
      row('user', 'q1'), row('assistant', 'a1-步1'), row('assistant', 'a1-步2'), row('assistant', 'a1-步3'),
      row('user', 'q2'), row('assistant', 'a2'),
      row('user', 'q3'), row('context', '注入', { source: 'inject' }), row('assistant', 'a3'),
    ];
    const p = pageByTurns(all, 2);
    expect(p.page.map((r) => r.content)).toEqual(['q2', 'a2', 'q3', '注入', 'a3']);
    expect(p.totalTurns).toBe(3);
    expect(p.hasMore).toBe(true);
  });
  it('turnOffset 上翻：跳过尾部 M 轮取 N 轮；到顶 hasMore=false', () => {
    const all = [row('user', 'q1'), row('assistant', 'a1'), row('user', 'q2'), row('assistant', 'a2'), row('user', 'q3'), row('assistant', 'a3')];
    expect(pageByTurns(all, 1, 1).page.map((r) => r.content)).toEqual(['q2', 'a2']);
    expect(pageByTurns(all, 1, 1).hasMore).toBe(true);
    expect(pageByTurns(all, 2, 2).page.map((r) => r.content)).toEqual(['q1', 'a1']);
    expect(pageByTurns(all, 2, 2).hasMore).toBe(false);
  });
  it('会话首行非 user（前导 agent/context 段）归入首轮', () => {
    const all = [row('context', '技能注入'), row('assistant', 'a0'), row('user', 'q1'), row('assistant', 'a1')];
    const p = pageByTurns(all, 1);
    expect(p.totalTurns).toBe(2);
    expect(p.page.map((r) => r.content)).toEqual(['q1', 'a1']);
    expect(pageByTurns(all, 1, 1).page.map((r) => r.content)).toEqual(['技能注入', 'a0']);
  });
  it('空会话', () => {
    expect(pageByTurns([], 5)).toEqual({ page: [], totalTurns: 0, hasMore: false });
  });
});

describe('foldSessionCached：指纹命中复用、文件变化失效', () => {
  it('同数据根同会话：指纹不变 → 同引用；追加行 → 新 fold', async () => {
    const conv = 'cache-1';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '一', agent_id: 'user', requestId: 'q1', uuid: conv, timestamp: '2026-12-01T10:00:00.000Z' });
    const f1 = foldSessionCached(ROOT, conv);
    expect(foldSessionCached(ROOT, conv)).toBe(f1); // 命中同引用
    expect(assembleSessionView(ROOT, conv).length).toBe(1);
    await w.deliver({ role: 'agent', content: '二', agent_id: 'user', requestId: 'q2', uuid: conv, timestamp: '2026-12-01T10:00:01.000Z' });
    const f2 = foldSessionCached(ROOT, conv);
    expect(f2).not.toBe(f1); // 失效重算
    expect(f2.speech.length).toBe(2);
    expect(assembleSessionView(ROOT, conv).map((r) => r.content)).toEqual(['一', '二']);
  });
});
describe('cr-1511 steps 摘要档 + runStepsOf 懒加载', () => {
  const LONG = 'x'.repeat(10 * 1024);
  it('summarizeStep：reasoning/content/args 截断，result 信封保 ok/error、output 换占位', () => {
    const s = summarizeStep({
      content: 'c'.repeat(2000), reasoning: 'r'.repeat(2000), stepId: 'run-1:0', reasoningMs: 1234,
      toolCalls: [
        { id: 'a', name: 'read', arguments: '{"p":"' + LONG + '"}', result: { ok: true, output: { text: LONG } } },
        { id: 'b', name: 'bash', arguments: '{}', result: { ok: false, error: '炸了' } },
        { id: 'c', name: 'tiny', arguments: '{}', result: { ok: true, output: 'small' } },
      ],
    });
    expect(s.content).toHaveLength(STEP_SUMMARY.contentChars);
    expect(s.reasoning).toHaveLength(STEP_SUMMARY.reasoningChars);
    expect(s.stepId).toBe('run-1:0'); // 小字段全留
    expect(s.reasoningMs).toBe(1234);
    const [a, b, c] = s.toolCalls!;
    expect(a!.arguments).toHaveLength(STEP_SUMMARY.fieldChars);
    expect(a!.result).toEqual({ ok: true, output: { truncated: true, bytes: expect.any(Number) } }); // 信封骨架 + 占位
    expect(b!.result).toEqual({ ok: false, error: '炸了' }); // 错误信封小 → 原样
    expect(c!.result).toEqual({ ok: true, output: 'small' }); // 小结果不动
  });
  it('非信封 result（裸 output 形）整体换占位', () => {
    const s = summarizeStep({ content: '', toolCalls: [{ id: 'a', name: 'x', arguments: '{}', result: { status: 'success', data: LONG } }] });
    expect(s.toolCalls![0]!.result).toEqual({ truncated: true, bytes: expect.any(Number) });
  });
  it('steps:summary 投影：带 steps 行打 stepsSummary 标记；全量档无标记', async () => {
    const conv = 'sum-1';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '问', agent_id: 'user', requestId: 'q1', uuid: conv, timestamp: '2026-12-01T10:00:00.000Z' });
    await w.appendEvents([{ type: 'step/reasoning', run: 'run-1', step: 0, stepId: 'run-1:0', text: LONG, ts: 1 }, { type: 'step/content', run: 'run-1', step: 0, text: '答', ts: 2 }]);
    await w.settle({ role: 'agent', content: '答', agent_id: 'alpha', requestId: 'a1', uuid: conv, run: 'run-1' }, 'run-1', 'ok');
    const full = assembleSessionView(ROOT, conv);
    const sum = assembleSessionView(ROOT, conv, { steps: 'summary' });
    const fullStepped = full.find((r) => Array.isArray(r.steps))!;
    const sumStepped = sum.find((r) => Array.isArray(r.steps))!;
    expect(fullStepped.stepsSummary).toBeUndefined();
    expect((fullStepped.steps![0]!.reasoning ?? '').length).toBe(LONG.length);
    expect(sumStepped.stepsSummary).toBe(true);
    expect(sumStepped.steps![0]!.reasoning).toHaveLength(STEP_SUMMARY.reasoningChars);
    expect(sum.find((r) => r.role === 'user')?.stepsSummary).toBeUndefined();
  });
  it('runStepsOf：按 run 取全量步（与全量视图行 steps 深等）；未知 run → null', async () => {
    const conv = 'sum-2';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.appendEvents([{ type: 'step/reasoning', run: 'run-1', step: 0, text: LONG, ts: 1 }, { type: 'step/content', run: 'run-1', step: 0, text: '答', ts: 2 }]);
    await w.settle({ role: 'agent', content: '答', agent_id: 'alpha', requestId: 'a1', uuid: conv, run: 'run-1' }, 'run-1', 'ok');
    const fromView = assembleSessionView(ROOT, conv).find((r) => r.run === 'run-1' && Array.isArray(r.steps))!.steps!;
    const lazy = runStepsOf(ROOT, conv, 'run-1');
    expect(lazy).toEqual(fromView);
    expect(lazy![0]!.reasoning).toHaveLength(LONG.length); // 全量，不截
    expect(runStepsOf(ROOT, conv, 'run-nope')).toBeNull();
  });
});
describe('cr-1512 归档段读面：展示口径并入、回放口径不并入、指纹含段', () => {
  it('compact 物理回收后——assembleSessionView 仍投全量历史；foldSession 缺省不读段', async () => {
    const conv = 'arch-1';
    const dir = sessionDir(ROOT, 'alpha', conv);
    const w = new LedgerWriter(dir, { participants: ['alpha', 'user'], kind: 'user' });
    const ts = (s: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + s * 1000).toISOString();
    await w.deliver({ role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', uuid: conv, timestamp: ts(0) });
    await w.appendEvents([{ type: 'step/reasoning', run: 'run-1', step: 0, text: '想一', ts: Date.parse(ts(1)) }, { type: 'step/content', run: 'run-1', step: 0, text: '答一', ts: Date.parse(ts(1)) }, { type: 'run-end', run: 'run-1', finish: 'completed', ts: Date.parse(ts(2)) }]);
    await w.deliver({ role: 'agent', content: '答一', agent_id: 'alpha', requestId: 'a1', uuid: conv, run: 'run-1', timestamp: ts(2) });
    await w.deliver({ role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', uuid: conv, timestamp: ts(10) });
    await w.deliver({ role: 'agent', content: '答二', agent_id: 'alpha', requestId: 'a2', uuid: conv, run: 'run-2', timestamp: ts(11) });
    const { rows } = readLedger(dir);
    const baselineSeq = rows.reduce((m, r) => Math.max(m, r.seq ?? 0), 0);
    // 物理回收：首轮全部行（问一 + 3 相位行 + 终稿）进归档段（gzip），主日志只留第二轮
    const archived = rows.slice(0, 5);
    const keep = rows.slice(5);
    await w.compact({ archive: archived, keep, baselineSeq, compress: true });
    expect(fs.readdirSync(path.join(dir, 'archive')).some((n) => /^history_1\.jsonl\.gz$/.test(n))).toBe(true);
    expect(readLedger(dir).rows.length).toBe(keep.length); // 主日志确实缩短
    clearFoldCache();
    const view = assembleSessionView(ROOT, conv);
    // 展示口径：两轮都在（归档不截断历史查看——cr-1512）
    expect(view.map((r) => r.content)).toEqual(['问一', '答一', '问二', '答二']);
    expect(view.find((r) => r.run === 'run-1')?.steps?.[0]?.reasoning).toBe('想一'); // 归档段里的思维过程可见
    // 回放口径：缺省 foldSession 不读段（模型上下文不含归档行）
    const replayFold = foldSession(ROOT, conv);
    expect(replayFold.speech.map((s) => s.content)).toEqual(['问二', '答二']);
    expect(replayFold.runs.has('run-1')).toBe(false);
    // 懒加载归档段里的 run
    expect(runStepsOf(ROOT, conv, 'run-1')?.[0]?.reasoning).toBe('想一');
  });
  it('指纹含归档段：新段落盘 → 缓存失效；明文段亦读', async () => {
    const conv = 'arch-2';
    const dir = sessionDir(ROOT, 'alpha', conv);
    const w = new LedgerWriter(dir, { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '一', agent_id: 'user', requestId: 'q1', uuid: conv, timestamp: '2026-12-01T10:00:00.000Z' });
    await w.deliver({ role: 'agent', content: '二', agent_id: 'user', requestId: 'q2', uuid: conv, timestamp: '2026-12-01T10:00:01.000Z' });
    clearFoldCache();
    const f1 = foldSessionCached(ROOT, conv);
    expect(foldSessionCached(ROOT, conv)).toBe(f1);
    const fp1 = conversationFingerprint(ROOT, conv);
    // 直接落一个明文归档段（模拟回收）——主日志不动，仅段文件新增
    fs.mkdirSync(path.join(dir, 'archive'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'archive', 'history_1.jsonl'), JSON.stringify({ type: 'message', role: 'agent', agent_id: 'user', content: '零', message_id: 'q0', timestamp: '2026-12-01T09:59:00.000Z', seq: 1 }) + '\n');
    expect(conversationFingerprint(ROOT, conv)).not.toBe(fp1);
    const f2 = foldSessionCached(ROOT, conv);
    expect(f2).not.toBe(f1);
    expect(f2.speech.map((s) => s.content)).toEqual(['零', '一', '二']);
  });
});