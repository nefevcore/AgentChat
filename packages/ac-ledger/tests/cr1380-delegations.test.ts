// cr-1380 A2/A3：委派方账本域（delegations/）分流与 openDelegation 原语
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readLedger } from '../src/reader.ts';

const ROOT = path.join('sandbox', 'test-delegations-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const A = '0198d1c1-0000-7000-8000-00000000000a';
const B = '0198d1c1-0000-7000-8000-00000000000b';
const C = '0198d1c1-0000-7000-8000-00000000000c'; // 非委派会话（对照）

async function mkSvc(agentId: string) {
  const { Context } = await import('@agentchat/cordis');
  const { makeLedgerRow } = await import('../src/service.ts');
  const ctx = new Context();
  const fiber = ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId }));
  await fiber;
  const svc = ctx.ledger as unknown as {
    sessionDirOf(u: string): string;
    sessionRoots(): string[];
    delegationRows(u: string): Array<{ requestId?: string; seq?: number; content?: string }>;
    openDelegation(u: string, p: string[], k: string, row: Record<string, unknown>): Promise<boolean>;
    deliverRow(u: string, p: string[], k: string, row: Record<string, unknown>): Promise<boolean>;
    hasInboundRow(u: string, requestId: string): boolean;
    historyMessagesFor(u: string): Array<{ role: string; content: string }>;
    inboxStore(u: string, env: { requestId: string; payload: unknown }): void;
    pendingInboxRequestIds(): Set<string>;
  };
  return { ctx, svc, dispose: () => fiber.dispose() };
}

const agentDir = () => path.join(ROOT, 'agents', 'alpha');

describe('sessionDirOf 分流（cr-1380 A2）', () => {
  it('sessionDirOf 恒 sessions/（cr-1381 修正：委派目录在场也不改路由）', async () => {
    const { svc, dispose } = await mkSvc('alpha');
    try {
      expect(svc.sessionDirOf(A)).toBe(path.join(agentDir(), 'sessions', A));
      fs.mkdirSync(path.join(agentDir(), 'delegations', A), { recursive: true });
      expect(svc.sessionDirOf(A)).toBe(path.join(agentDir(), 'sessions', A)); // 委派目录在场不改路由
    } finally { await dispose(); }
  });

  it('sessionRoots 两根：sessions/ 在前 delegations/ 在后', async () => {
    const { svc, dispose } = await mkSvc('alpha');
    try {
      expect(svc.sessionRoots()).toEqual([path.join(agentDir(), 'sessions'), path.join(agentDir(), 'delegations')]);
    } finally { dispose(); }
  });
});

describe('openDelegation + 两域隔离（cr-1380 A3）', () => {
  it('开启后本壳对该 uuid 的 deliverRow / inbox / history 全部落委派方域；对照会话不受影响', async () => {
    const { svc, dispose } = await mkSvc('alpha');
    try {
      const first = await svc.openDelegation(A, ['alpha', 'alpha'], 'self', {
        role: 'agent', content: '帮我读三个文件', agent_id: 'alpha', requestId: 'deleg-a1', uuid: A,
      });
      expect(first).toBe(true);
      // 委派方域：只有「我发出了什么」
      expect(fs.existsSync(path.join(agentDir(), 'delegations', A, 'messages.jsonl'))).toBe(true);
      expect(svc.delegationRows(A).map((r) => r.requestId)).toEqual(['deleg-a1']);
      // 被委派方域此刻还是空的（run 尚未落账）
      expect(fs.existsSync(path.join(agentDir(), 'sessions', A))).toBe(false);
      // conv 面落账（run 轨迹 / inbox）恒走被委派方域——cr-1381：不靠盘面旁路
      await svc.deliverRow(A, ['alpha', 'alpha'], 'self', { role: 'agent', content: '子终稿', agent_id: 'alpha', requestId: 'reply-deleg-a1', uuid: A });
      const runRows = readLedger(path.join(agentDir(), 'sessions', A)).rows;
      expect(runRows.map((r) => r.requestId)).toEqual(['reply-deleg-a1']);
      expect(svc.hasInboundRow(A, 'reply-deleg-a1')).toBe(true);
      expect(svc.historyMessagesFor(A).some((m) => m.content === '子终稿')).toBe(true);
      svc.inboxStore(A, { requestId: 'deleg-a2', payload: { text: 'x' } });
      expect(fs.existsSync(path.join(agentDir(), 'sessions', A, 'inbox', 'deleg-a2.json'))).toBe(true);
      expect([...svc.pendingInboxRequestIds()]).toContain('deleg-a2');
      // 两域 seq 各自独立（委派域 1 行、run 域 1 行，都是 seq=1）
      expect(svc.delegationRows(A).map((r) => r.seq)).toEqual([1]);
      expect(runRows.map((r) => r.seq)).toEqual([1]);
      // 对照：非委派会话仍落 sessions/，且不产生委派域
      await svc.deliverRow(C, ['alpha', 'user'], 'private', { role: 'agent', content: 'hi', agent_id: 'user', requestId: 'c1', uuid: C });
      expect(fs.existsSync(path.join(agentDir(), 'sessions', C, 'messages.jsonl'))).toBe(true);
      expect(fs.existsSync(path.join(agentDir(), 'delegations', C))).toBe(false);
    } finally { await dispose(); }
  });

  it('并发两个委派：四目录各自 seq 单调、头行各一次', async () => {
    const { svc, dispose } = await mkSvc('alpha');
    try {
      await svc.openDelegation(A, ['alpha', 'alpha'], 'self', { role: 'agent', content: '任务A', agent_id: 'alpha', requestId: 'da', uuid: A });
      await svc.openDelegation(B, ['alpha', 'alpha'], 'self', { role: 'agent', content: '任务B', agent_id: 'alpha', requestId: 'db', uuid: B });
      // 模拟子 run 落账（被委派方域——直接用 writer 落 sessions/）
      const { LedgerWriter, sessionDir } = await import('../src/writer.ts');
      const wa = new LedgerWriter(sessionDir(ROOT, 'alpha', A), { participants: ['alpha', 'alpha'], kind: 'self' });
      const wb = new LedgerWriter(sessionDir(ROOT, 'alpha', B), { participants: ['alpha', 'alpha'], kind: 'self' });
      await wa.deliver({ role: 'agent', content: 'A 终稿', agent_id: 'alpha', requestId: 'reply-da', uuid: A });
      await wb.deliver({ role: 'agent', content: 'B 终稿', agent_id: 'alpha', requestId: 'reply-db', uuid: B });
      for (const [u, expected] of [[A, ['reply-da']], [B, ['reply-db']]] as const) {
        const s = readLedger(path.join(agentDir(), 'sessions', u)).rows;
        const d = readLedger(path.join(agentDir(), 'delegations', u)).rows;
        expect(s.map((r) => r.requestId)).toEqual(expected);
        expect(d.map((r) => r.requestId)).toEqual(['d' + u.slice(-1)]);
        expect(s.map((r) => r.seq)).toEqual([1]);
        expect(d.map((r) => r.seq)).toEqual([1]);
      }
    } finally { dispose(); }
  });

  it('openDelegation 幂等：目录已在只补首行（requestId 幂等门）', async () => {
    const { svc, dispose } = await mkSvc('alpha');
    try {
      const row = { role: 'agent', content: 'x', agent_id: 'alpha', requestId: 'dup', uuid: A };
      expect(await svc.openDelegation(A, ['alpha', 'alpha'], 'self', row)).toBe(true);
      expect(await svc.openDelegation(A, ['alpha', 'alpha'], 'self', row)).toBe(false); // 同 requestId 幂等拒绝
      expect(readLedger(path.join(agentDir(), 'delegations', A)).rows).toHaveLength(1);
    } finally { await dispose(); }
  });
});
