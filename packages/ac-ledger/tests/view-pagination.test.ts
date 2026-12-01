// ============================================================
// view-pagination.test.ts —— cr-1509：轮级分页 + fold 指纹缓存
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assembleSessionView, pageByTurns, type ViewRow } from '../src/view.ts';
import { clearFoldCache, foldSessionCached } from '../src/fold.ts';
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