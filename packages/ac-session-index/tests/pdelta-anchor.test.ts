// ============================================================
// pdelta-anchor.test.ts —— P+delta 锚面（cr-1194）
// 锚 = 末次 run 在 records 的末行时刻（纯 records 自足——journal_lines
// 对多数会话不入账，不作判定依据）；delta = 活跃代 ts_num > 锚 的 est 合计；
// 跨代断层 = null：末代 compaction end_ts 不早于末次 run 的 LLM 首调（cr-2028
// 按首调判——run 内压缩时末行越界而末步 prompt 仍是旧代）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SessionIndex } from '../src/core.ts';

const ROOT0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pdelta-'));
const ROOT = ROOT0;
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

function writeLedger(agent: string, cid: string, rows: Array<Record<string, unknown>>): void {
  const dir = path.join(ROOT, 'agents', agent, 'sessions', cid);
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

const iso = (ms: number) => new Date(ms).toISOString();

describe('P+delta 锚面（cr-1194）', () => {
  it('锚 = 末次 run 的末行时刻；锚后新行计入 delta，锚前行不计', () => {
    const uuid = 'pd-basic';
    const T = Date.parse('2026-11-21T12:00:00Z');
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '好久以前的消息', message_id: 'm0', timestamp: T - 60_000 },
      { role: 'agent', agent_id: 'user', content: '本 run 的入站', message_id: 'm1', run: 'r1', timestamp: T - 5000 },
      { role: 'agent', agent_id: 'alpha', content: '答', message_id: 'm2', run: 'r1', timestamp: T },
      { role: 'agent', agent_id: 'user', content: '收束后新行', message_id: 'm3', timestamp: T + 5000 },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      const a = idx.pdeltaAnchorOf(ROOT, uuid);
      expect(a).not.toBeNull();
      expect(a!.anchorTs).toBe(T); // run=r1 的末行（'答'）
      expect(a!.estSince).toBeGreaterThan(0); // 只含「收束后新行」
      expect(a!.estSince).toBeLessThan(5);
    } finally { idx.close(); }
  });

  it('从未跑过 run（无带 run 的 records 行）= null', () => {
    const uuid = 'pd-norun';
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '只有消息没跑过', message_id: 'm1', timestamp: Date.now() },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      expect(idx.pdeltaAnchorOf(ROOT, uuid)).toBeNull();
    } finally { idx.close(); }
  });

  it('跨代断层：锚早于末代 compaction end_ts → null（归档后 P 作废）', () => {
    const uuid = 'pd-cross';
    const T = Date.parse('2026-11-21T12:00:00Z');
    const ARCH = T + 1000;
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '旧代入站', message_id: 'm1', run: 'r1', timestamp: T },
      { type: 'compaction', run: 'r-arch', boundarySeq: 0, timestamp: ARCH },
      { role: 'agent', agent_id: 'user', content: '新代消息', message_id: 'm2', timestamp: ARCH + 5000 },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      expect(idx.pdeltaAnchorOf(ROOT, uuid)).toBeNull();
    } finally { idx.close(); }
  });

  it('归档后新 run 重锚：锚晚于末代 end_ts → 有效，delta 只算锚后行', () => {
    const uuid = 'pd-reanchor';
    const T0 = Date.parse('2026-11-21T11:00:00Z');
    const ARCH = T0 + 1000;
    const T1 = ARCH + 10_000;
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '旧代入站', message_id: 'm1', run: 'r1', timestamp: T0 },
      { type: 'compaction', run: 'r-arch', boundarySeq: 0, timestamp: ARCH },
      { role: 'agent', agent_id: 'user', content: '新代入站', message_id: 'm2', run: 'r2', timestamp: T1 },
      { role: 'agent', agent_id: 'alpha', content: '新代答', message_id: 'm3', run: 'r2', timestamp: T1 + 2000 },
      { role: 'agent', agent_id: 'user', content: '收束后', message_id: 'm4', timestamp: T1 + 6000 },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      const a = idx.pdeltaAnchorOf(ROOT, uuid);
      expect(a).not.toBeNull();
      expect(a!.anchorTs).toBe(T1 + 2000); // 末次 run=r2 的末行
      expect(a!.estSince).toBeGreaterThan(0);
      expect(a!.estSince).toBeLessThan(5);
    } finally { idx.close(); }
  });

  it('run 内压缩（cr-1982 自主压缩）：压缩点落在末次 run 中段——末行晚于 end_ts 仍 null（run 内剩余步骤跑全量，末步 prompt 是旧代）', () => {
    const uuid = 'pd-inrun';
    const T0 = Date.parse('2026-11-21T12:00:00Z');
    const DIGEST = T0 + 30_000;
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '压缩前入站', message_id: 'm1', run: 'r1', timestamp: T0 },
      { type: 'step/content', run: 'r1', text: '压缩前步骤', timestamp: T0 + 10_000 },
      { type: 'compaction', run: 'r1', boundarySeq: 2, timestamp: DIGEST },
      { type: 'step/content', run: 'r1', text: '压缩点之后仍跑全量上下文的步骤', timestamp: DIGEST + 10_000 },
      { role: 'agent', agent_id: 'alpha', content: '答', message_id: 'm2', run: 'r1', timestamp: DIGEST + 20_000 },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      expect(idx.pdeltaAnchorOf(ROOT, uuid)).toBeNull();
    } finally { idx.close(); }
  });

  it('入站行早于压缩点、run 的 LLM 首调晚于它（整理轮排队形态）→ 有效：首调已在新代', () => {
    const uuid = 'pd-queued';
    const T0 = Date.parse('2026-11-21T12:00:00Z');
    const ARCH = T0 + 1000;
    writeLedger('alpha', uuid, [
      { role: 'agent', agent_id: 'user', content: '旧代入站', message_id: 'm0', run: 'r0', timestamp: T0 },
      { type: 'compaction', run: 'r-arch', boundarySeq: 0, timestamp: ARCH },
      { role: 'agent', agent_id: 'user', content: '整理轮期间先到的用户消息', message_id: 'm1', run: 'r2', timestamp: ARCH - 500 },
      { type: 'step/content', run: 'r2', text: '压缩后才起跑的首步', timestamp: ARCH + 5000 },
      { role: 'agent', agent_id: 'alpha', content: '答', message_id: 'm2', run: 'r2', timestamp: ARCH + 6000 },
    ]);
    const idx = new SessionIndex(path.join(ROOT, 'index', 'session-index.db'));
    try {
      idx.refreshConversation(ROOT, uuid);
      const a = idx.pdeltaAnchorOf(ROOT, uuid);
      expect(a).not.toBeNull();
      expect(a!.anchorTs).toBe(ARCH + 6000);
    } finally { idx.close(); }
  });
});
