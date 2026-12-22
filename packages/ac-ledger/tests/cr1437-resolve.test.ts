// cr-1437 寻址契约测试：resolveDir 双视角 + 布局根可配 + 重定向表命中/回退 + sessionRoots 穿透
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { makeLedgerRow } from '../src/service.ts';

const ROOT = path.resolve(path.join('sandbox', 'test-cr1437-' + process.pid));
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

async function mkSvc(options: { dataRoot: string; agentId: string; sessionRootOverride?: string; delegationRootOverride?: string; agentDirOverride?: string }) {
  const ctx = new Context();
  const fiber = ctx.plugin(makeLedgerRow(options));
  await fiber;
  const svc = ctx.ledger as unknown as {
    sessionDirOf(u: string): string;
    delegationsDirOf(): string;
    sessionRoots(): string[];
    resolveDir(role: 'session' | 'delegation', u: string): string;
    sessionDirOf(u: string): string;
    inboxStore(u: string, env: unknown): void;
    inboxSnapshot(): Map<string, string[]>;
  };
  return { ctx, svc, dispose: () => fiber.dispose() };
}

/** 重定向会话登记（宿主受理面 session.register 的落盘形态——meta/sessions/<uuid>.json agentId） */
const registerSession = (uuid: string, agentId: string) => {
  fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', uuid + '.json'), JSON.stringify({ id: uuid, agentId }));
};
const seedInbox = (dir: string, requestId: string, uuid: string, to: string) => {
  fs.mkdirSync(path.join(dir, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'inbox', requestId + '.json'), JSON.stringify({ uuid, requestId, to, origin: 'inbound', text: 'x', kind: 'event' }));
};

const table = () => path.join(ROOT, 'meta', 'session-redirects.json');
const writeTable = (v: unknown) => {
  fs.mkdirSync(path.dirname(table()), { recursive: true });
  fs.writeFileSync(table(), JSON.stringify(v));
};

describe('cr-1437 resolveDir 寻址单源', () => {
  it('缺省：session/delegation 各归布局根（与旧行为等价）', async () => {
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(svc.sessionDirOf('u1')).toBe(path.join(ROOT, 'agents', 'bot-a', 'sessions', 'u1'));
      expect(svc.delegationsDirOf()).toBe(path.join(ROOT, 'agents', 'bot-a', 'delegations'));
      expect(svc.resolveDir('delegation', 'u1')).toBe(path.join(ROOT, 'agents', 'bot-a', 'delegations', 'u1'));
    } finally { dispose(); }
  });

  it('agentDirOverride 影子形态：双根随物化域', async () => {
    const { svc, dispose } = await mkSvc({
      dataRoot: ROOT, agentId: 'kid',
      agentDirOverride: path.join(ROOT, 'agents', 'lamda', 'children', 'kid'),
    });
    try {
      expect(svc.sessionDirOf('u1')).toBe(path.join(ROOT, 'agents', 'lamda', 'children', 'kid', 'sessions', 'u1'));
    } finally { dispose(); }
  });

  it('布局根可配（物理目录架构调整改点）：sessionRootOverride / delegationRootOverride', async () => {
    const { svc, dispose } = await mkSvc({
      dataRoot: ROOT, agentId: 'bot-a',
      sessionRootOverride: path.join(ROOT, 'custom', 's'),
      delegationRootOverride: path.join(ROOT, 'custom', 'd'),
    });
    try {
      expect(svc.sessionDirOf('u1')).toBe(path.join(ROOT, 'custom', 's', 'u1'));
      expect(svc.delegationsDirOf()).toBe(path.join(ROOT, 'custom', 'd'));
    } finally { dispose(); }
  });

  it('重定向表命中：session 走表值；delegation 视角不受 session 条目影响', async () => {
    writeTable({ r1: { session: 'reception/sessions/r1' } });
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(svc.sessionDirOf('r1')).toBe(path.join(ROOT, 'reception', 'sessions', 'r1'));
      expect(svc.resolveDir('delegation', 'r1')).toBe(path.join(ROOT, 'agents', 'bot-a', 'delegations', 'r1'));
      expect(svc.sessionDirOf('other')).toBe(path.join(ROOT, 'agents', 'bot-a', 'sessions', 'other'));
    } finally { dispose(); }
  });

  it('delegation 条目在场时 delegation 视角走表值（双视角独立）', async () => {
    writeTable({ r1: { session: 'reception/sessions/r1', delegation: 'reception/delegations/r1' } });
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(svc.resolveDir('delegation', 'r1')).toBe(path.join(ROOT, 'reception', 'delegations', 'r1'));
    } finally { dispose(); }
  });

  it('sessionRoots 穿透：布局根双根 + 重定向目录（去重）', async () => {
    writeTable({ r1: { session: 'reception/sessions/r1' }, r2: { session: 'reception/sessions/r2' } });
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      const roots = svc.sessionRoots();
      expect(roots).toContain(path.join(ROOT, 'agents', 'bot-a', 'sessions'));
      expect(roots).toContain(path.join(ROOT, 'agents', 'bot-a', 'delegations'));
      expect(roots).toContain(path.join(ROOT, 'reception', 'sessions'));
      expect(roots.filter((r) => r === path.join(ROOT, 'reception', 'sessions'))).toHaveLength(1);
    } finally { dispose(); }
  });

  // cr-1947：真机 2026-12-22 19:49——__creator__ 壳 boot 快照枚举了 admin 判定会话（reception
  // 重定向域）的 inbox，恢复面把 admin 在途的归档整理信当「上代遗留」偷跑：两进程同写一本账
  //（seq 撞号 / compaction 双落）。归属闸：重定向会话只认 meta/sessions 登记 agentId === 本壳。
  it('cr-1947 inboxSnapshot 归属闸：重定向会话登记给别壳 → 不进本壳快照；登记本壳 → 进；无登记 → 不进（fail-closed）', async () => {
    const recDir = path.join(ROOT, 'reception', 'sessions', 'rec');
    fs.mkdirSync(recDir, { recursive: true });
    writeTable({ rec: { session: 'reception/sessions/rec' } });
    seedInbox(recDir, 'in-flight-admin', 'rec', 'admin');
    const ownDir = path.join(ROOT, 'agents', 'bot-a', 'sessions', 'u1');
    seedInbox(ownDir, 'own-1', 'u1', 'bot-a');
    // 未登记：非本壳（fail-closed）
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      const snap = svc.inboxSnapshot();
      expect(snap.get('u1')).toEqual(['own-1']);
      expect(snap.has('rec')).toBe(false);
    } finally { dispose(); }
    // 登记给别壳（admin）：仍不进
    registerSession('rec', 'admin');
    const b = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(b.svc.inboxSnapshot().has('rec')).toBe(false);
    } finally { b.dispose(); }
    // 登记给本壳：进（自己的重定向会话自己的恢复面管）
    registerSession('rec', 'bot-a');
    const c = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      const snapC = c.svc.inboxSnapshot();
      expect(snapC.get('rec')).toEqual(['in-flight-admin']);
    } finally { c.dispose(); }
  });

  it('表缺席/损坏：回退布局根不抛（fail-soft）', async () => {
    fs.mkdirSync(path.dirname(table()), { recursive: true });
    fs.writeFileSync(table(), 'not-json{');
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(svc.sessionDirOf('u1')).toBe(path.join(ROOT, 'agents', 'bot-a', 'sessions', 'u1'));
    } finally { dispose(); }
  });

  it('表增长：mtime 前进后新条目可见（跨进程只增语义）', async () => {
    writeTable({});
    const { svc, dispose } = await mkSvc({ dataRoot: ROOT, agentId: 'bot-a' });
    try {
      expect(svc.sessionDirOf('r1')).toBe(path.join(ROOT, 'agents', 'bot-a', 'sessions', 'r1'));
      writeTable({ r1: { session: 'reception/sessions/r1' } });
      const future = new Date(Date.now() + 10_000);
      fs.utimesSync(table(), future, future);
      expect(svc.sessionDirOf('r1')).toBe(path.join(ROOT, 'reception', 'sessions', 'r1'));
    } finally { dispose(); }
  });
});
