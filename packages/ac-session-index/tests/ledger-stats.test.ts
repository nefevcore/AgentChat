// ============================================================
// ledger-stats.test.ts —— 账本级账面 / 聚合（cr-1854 双账本矩阵快照）
//
// 覆盖：files 表 domain 列迁移回填（存量库 ALTER + 路径回填，Σ域 = catalog）；
// ledgerCatalog 按 conv×domain 聚合；ledgerStats 发言 / 时间窗 / 活跃代上下文
// 按域分解（Σ域 contextTokens == activeContextTokens、Σ域 speech == roster speech）；
// 未入账会话无行（只读聚合不建索引）；键集分片。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SessionIndex } from '../src/core.ts';

let root: string;
let dbFile: string;
const openIdx: SessionIndex[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-session-index-ledger-'));
  dbFile = path.join(root, 'index', 'session-index.db');
});
afterEach(() => {
  for (const idx of openIdx.splice(0)) idx.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function newIndex(file?: string): SessionIndex {
  const idx = new SessionIndex(file ?? dbFile);
  openIdx.push(idx);
  return idx;
}

function sessionDir(domain: string, convId: string): string {
  return path.join(root, 'agents', domain, 'sessions', convId);
}

function writeSession(domain: string, convId: string, lines: string[]): string {
  const dir = sessionDir(domain, convId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'messages.jsonl');
  fs.writeFileSync(file, lines.map((l) => l + '\n').join(''), 'utf-8');
  return file;
}

const speech = (id: string, agent: string, text: string, ts: number) => JSON.stringify({ type: 'message', role: 'agent', agent_id: agent, content: text, message_id: id, timestamp: ts });
const runEnd = (run: string, ts: number) => JSON.stringify({ type: 'run-end', run, finish: 'completed', timestamp: ts });
const H = 3_600_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

describe('cr-1854 · 账本级账面 / 聚合', () => {
  it('存量库迁移：files 表补 domain 列并按路径回填；新写入带列；Σ域账面 = catalog', () => {
    writeSession('alpha', 'alpha~beta', [speech('m1', 'beta', 'x', NOW - H)]);
    // 旧 schema 形态：无 domain 列的 files 表（cr-1854 前建库）
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const db = new DatabaseSync(dbFile);
    db.exec('CREATE TABLE files (path TEXT PRIMARY KEY, conv TEXT NOT NULL, consumed INTEGER NOT NULL, size INTEGER NOT NULL, mtimeMs REAL NOT NULL)');
    const file = path.join(sessionDir('alpha', 'alpha~beta'), 'messages.jsonl');
    const st = fs.statSync(file);
    db.prepare('INSERT INTO files (path, conv, consumed, size, mtimeMs) VALUES (?, ?, ?, ?, ?)').run(file, 'alpha~beta', 0, st.size, st.mtimeMs);
    db.close();

    const idx = newIndex();
    const probe = new DatabaseSync(dbFile);
    try {
      const cols = (probe.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toContain('domain');
      expect(probe.prepare('SELECT conv, domain FROM files').get()).toEqual({ conv: 'alpha~beta', domain: 'alpha' });
    } finally { probe.close(); }
    const cat = idx.ledgerCatalog();
    expect(cat).toEqual([{ conv: 'alpha~beta', domain: 'alpha', size: st.size, mtimeMs: st.mtimeMs }]);
    expect(idx.catalog()).toEqual([{ conv: 'alpha~beta', size: st.size, mtimeMs: st.mtimeMs }]);
    // 新写入路径带 domain（refreshStats 补 journal 空文件行 / indexFile 全量入账）
    fs.mkdirSync(path.join(sessionDir('alpha', 'alpha~beta'), 'journal'), { recursive: true });
    fs.writeFileSync(path.join(sessionDir('alpha', 'alpha~beta'), 'journal', 'partials.jsonl'), '', 'utf-8');
    idx.refreshStats(root, 'alpha~beta');
    idx.refreshConversation(root, 'alpha~beta');
    const probe2 = new DatabaseSync(dbFile);
    try {
      expect(probe2.prepare('SELECT DISTINCT domain FROM files').all()).toEqual([{ domain: 'alpha' }]);
    } finally { probe2.close(); }
  });

  it('ledgerCatalog 按 conv×domain 聚合（跨域不求和——双账本两端各一行）', () => {
    const f1 = writeSession('alpha', 'alpha~beta', [speech('m1', 'beta', 'x', NOW)]);
    const f2 = writeSession('beta', 'alpha~beta', [speech('m2', 'alpha', 'y', NOW)]);
    const idx = newIndex();
    idx.refreshStats(root, 'alpha~beta');
    const cat = new Map(idx.ledgerCatalog().map((r) => [r.domain, r]));
    expect([...cat.keys()].sort()).toEqual(['alpha', 'beta']);
    expect(cat.get('alpha')!.size).toBe(fs.statSync(f1).size);
    expect(cat.get('beta')!.size).toBe(fs.statSync(f2).size);
    expect(idx.catalog()).toHaveLength(1);
  });

  it('ledgerStats：发言 / 时间窗 / 活跃代上下文按域分解——Σ域 == activeContextTokens 与 roster speech', () => {
    // alpha 域：2 发言（1 在 1h 内）+ 工具轨迹行 + run-end；beta 域：3 发言（2 天前一行只落 d3 窗）
    writeSession('alpha', 'alpha~beta', [
      speech('m1', 'beta', '问', NOW - 30 * 60_000),
      JSON.stringify({ type: 'step/tool-call-result', run: 'r1', toolCallId: 'c1', result: { ok: true, output: 'o'.repeat(200) }, timestamp: NOW - 20 * 60_000 }),
      speech('m2', 'alpha', '答', NOW - 2 * H),
      runEnd('r1', NOW - 2 * H + 1),
    ]);
    writeSession('beta', 'alpha~beta', [
      speech('n1', 'alpha', '问', NOW - 30 * 60_000),
      speech('n2', 'beta', '答', NOW - 2 * H),
      speech('n3', 'alpha', '再问', NOW - 2 * 24 * H),
    ]);
    writeSession('alpha', 's-single', [speech('s1', 'user', 'hi', NOW)]);
    const idx = newIndex();
    idx.refreshConversation(root, 'alpha~beta');
    idx.refreshConversation(root, 's-single');
    const stats = idx.ledgerStats(['alpha~beta', 'ghost'], NOW);
    expect(stats.map((s) => s.conv + '@' + s.domain).sort()).toEqual(['alpha~beta@alpha', 'alpha~beta@beta']); // 未入账键无行
    const a = stats.find((s) => s.domain === 'alpha')!;
    expect(a.speech).toBe(2);
    expect(a.windows).toEqual({ h1: 1, d1: 2, d3: 2, d7: 2, d30: 2 });
    const b = stats.find((s) => s.domain === 'beta')!;
    expect(b.speech).toBe(3);
    expect(b.windows).toEqual({ h1: 1, d1: 2, d3: 3, d7: 3, d30: 3 });
    // 上下文估算域内分解之和 == 既有 activeContextTokens（含轨迹行估算）
    const total = idx.activeContextTokens(root, 'alpha~beta', { refresh: false })!;
    expect(a.contextTokens + b.contextTokens).toBe(total);
    expect(a.contextTokens).toBeGreaterThan(b.contextTokens - 1); // alpha 域含 200 字符工具结果，不少于 beta 域
    // 发言行数之和 == roster speech（跨域合计口径不变）
    expect(idx.rosterSnapshot().find((r) => r.key === 'alpha~beta')!.speech).toBe(a.speech + b.speech);
  });

  it('压缩后活跃代：旧代行不计、最新有摘要代摘要头计入对应域', () => {
    writeSession('alpha', 'alpha~beta', [
      speech('m1', 'beta', '旧', NOW - 10 * H),
      JSON.stringify({ type: 'compaction', run: 'rc', boundarySeq: 1, timestamp: NOW - 9 * H, summary: '概要'.repeat(200) }),
      speech('m2', 'alpha', '新', NOW - H),
      runEnd('r2', NOW - H + 1),
    ]);
    const idx = newIndex();
    idx.refreshConversation(root, 'alpha~beta');
    const a = idx.ledgerStats(['alpha~beta'], NOW)[0]!;
    expect(a.speech).toBe(2); // 发言计数不受压缩代影响（全行）
    expect(a.windows.d30).toBe(2);
    const total = idx.activeContextTokens(root, 'alpha~beta', { refresh: false })!;
    expect(a.contextTokens).toBe(total);
    // 活跃上下文 = 最新有摘要代的摘要头（'概要'×200 = 400 字 CJK = 240 token）+ 新代行
    //（'新' = 1）；records 全行 est 合计只有 2（旧代 '旧' 不计、摘要不在 records）
    expect(a.contextTokens).toBeGreaterThan(200);
    const probe = new DatabaseSync(dbFile);
    try {
      expect((probe.prepare('SELECT SUM(est_tokens) AS n FROM records').get() as { n: number }).n).toBe(2);
    } finally { probe.close(); }

  });

  it('键集分片：>500 键跨片聚合（SQLite 主机参数上限保守值）——未入账键跨片仍无行', () => {
    writeSession('alpha', 'alpha~beta', [speech('m1', 'beta', 'x', NOW)]);
    writeSession('beta', 'alpha~beta', [speech('m2', 'alpha', 'y', NOW)]);
    const idx = newIndex();
    idx.refreshConversation(root, 'alpha~beta');
    // 503 键：已入账 1 个 + 502 个幽灵键（分两片——第二片不丢行、不抛参数上限）
    const keys = ['alpha~beta', ...Array.from({ length: 502 }, (_, i) => 'ghost' + i + '~beta')];
    const stats = idx.ledgerStats(keys, NOW);
    expect(stats.map((s) => s.domain).sort()).toEqual(['alpha', 'beta']);
    expect(stats.reduce((n, s) => n + s.windows.h1, 0)).toBe(2);
    expect(idx.ledgerStats([], NOW)).toEqual([]);
  });

});
