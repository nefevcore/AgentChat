// ============================================================
// cr1534-session-roster.test.ts —— 「用户会话」判据的账本面（cr-1534）
//
// uuid 会话键三态同形（用户 singles / 子 Agent 任务 / Agent 间任务——
// cr-1366），viewer 面的分向此前按「meta 缺 origin 即 user」收编，子 Agent 与
// Agent 间任务会话混进用户会话列表。判据单源 = 账本头名册（participants，壳
// 首次落账写定——ledgerKindOf 同源）：sessionRostersOf 只读首行、剔除 user
// 收信镜像域；sessionHasUser 三态（含 user / 不含 / 无账本）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionRostersOf, sessionHasUser } from '../src/user.ts';
import { readLedgerHeader, readLedger } from '../src/reader.ts';
import { sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-cr1534-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const UUID = '0192aaaa-bbbb-7ccc-8ddd-eeeeffff4001';

function writeRaw(domain: string, participants: string[], rows: Array<Record<string, unknown>> = [{ role: 'agent', agent_id: domain, content: 'x', uuid: UUID }]): void {
  const dir = sessionDir(ROOT, domain, UUID);
  fs.mkdirSync(dir, { recursive: true });
  const header = { type: 'session-header', version: 2, createdAt: '2026-12-02T00:00:00.000Z', participants, kind: 'private' };
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [header, ...rows].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

describe('readLedgerHeader（首行只读）', () => {
  it('读头行；文件缺席 / 首行非头 = null；不随行数增长', () => {
    writeRaw('alpha', ['alpha', 'user'], Array.from({ length: 500 }, (_, i) => ({ role: 'agent', agent_id: 'user', content: '长会话'.repeat(50) + i, uuid: UUID })));
    expect(readLedgerHeader(sessionDir(ROOT, 'alpha', UUID))?.participants).toEqual(['alpha', 'user']);
    expect(readLedgerHeader(sessionDir(ROOT, 'nobody', UUID))).toBeNull();
    const bare = sessionDir(ROOT, 'legacy', UUID);
    fs.mkdirSync(bare, { recursive: true });
    fs.writeFileSync(path.join(bare, 'messages.jsonl'), JSON.stringify({ role: 'agent', agent_id: 'user', content: '无头行存量', uuid: UUID }) + '\n');
    expect(readLedgerHeader(bare)).toBeNull();
    expect(readLedger(bare).rows).toHaveLength(1); // 对照：全量读面不受影响
  });
});

describe('sessionRostersOf / sessionHasUser（cr-1534 用户会话判据）', () => {
  it('无账本 = null（meta 先行的空会话——调用方按来由回落）', () => {
    expect(sessionRostersOf(ROOT, UUID)).toBeNull();
    expect(sessionHasUser(ROOT, UUID)).toBeNull();
  });

  it('用户会话：agent 域头名册含 user', () => {
    writeRaw('alpha', ['alpha', 'user']);
    expect(sessionHasUser(ROOT, UUID)).toBe(true);
    expect(sessionRostersOf(ROOT, UUID)).toEqual([{ domain: 'alpha', participants: ['alpha', 'user'] }]);
  });

  it('子 Agent 任务（[child, parent]）与 Agent 间任务（[target, initiator]）= 非用户会话——发起方可自名册解析', () => {
    writeRaw('child', ['child', 'parent']);
    expect(sessionHasUser(ROOT, UUID)).toBe(false);
    writeRaw('admin', ['admin', '__creator__']);
    const rosters = sessionRostersOf(ROOT, UUID)!.map((r) => ({ domain: r.domain, other: r.participants.find((p) => p !== r.domain) }));
    expect(rosters).toEqual([{ domain: 'admin', other: '__creator__' }, { domain: 'child', other: 'parent' }]);
  });

  it('user 收信镜像域不计（任务会话终稿转投用户时 user 域也落该 uuid——计入即判成用户会话）', () => {
    writeRaw('admin', ['admin', '__creator__']);
    writeRaw('user', ['user', 'admin']);
    expect(sessionHasUser(ROOT, UUID)).toBe(false);
  });

  it('多域任一含 user 即用户会话（迁移 / 镜像对桶形态）', () => {
    writeRaw('admin', ['admin', '__creator__']);
    writeRaw('news', ['news', 'user']);
    expect(sessionHasUser(ROOT, UUID)).toBe(true);
  });
});