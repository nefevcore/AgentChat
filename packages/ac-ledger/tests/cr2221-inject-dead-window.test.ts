// ============================================================
// cr2221-inject-dead-window.test.ts —— 注入消费点 run 身份 + 落账失败可追溯
//
// 现场（判定会话 2026-12-30）：直播收到「时间信息 / 技能目录 / 长期记忆增量注入」
// 卡，账本却无对应 inject 行——当时按「runId 为空时 journalInject 早退」立兜底
//（cr-2221：降级直落会话级 context 行）。cr-2226 校准：生产主路径上壳 driveRun
// 在 loop 前已铸 'run-'+requestId、loop 对空串亦铸号（run 身份恒非空），该分支
// 不可达——按死代码退役；消费点对空 / 缺席 runId 与 undefined 同归早退（无 run
// 身份 = 无落账面）。壳侧 recordContext 的「run 不活跃 → 直落会话级 context 行」
// 是合法无 run 态，不在此处。落账失败 warn 日志（cr-2221 后端半）保留。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-cr2221-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const uuid = '0192aaaa-bbbb-7ccc-8ddd-eeeeffff2221';

async function bootLedger(root: string, agentId: string): Promise<{ ctx: import('@agentchat/cordis').Context; stop(): Promise<void> }> {
  const { Context } = await import('@agentchat/cordis');
  const { makeLedgerRow } = await import('../src/service.ts');
  const ctx = new Context();
  const fiber = ctx.plugin(makeLedgerRow({ dataRoot: root, agentId }));
  await fiber;
  return { ctx, async stop() { await fiber.dispose(); } };
}

async function rowsOf(root: string, agent: string, conv: string): Promise<Array<Record<string, unknown>>> {
  const { readLedger } = await import('../src/reader.ts');
  return readLedger(sessionDir(root, agent, conv)).rows as unknown as Array<Record<string, unknown>>;
}

describe('注入消费点 run 身份（cr-2221 立 · cr-2226 校准）', () => {
  it("runId 为空：无 run 身份 = 不发帧不落账（loop 铸号保证恒非空；消费点对空串 fail-closed 早退——cr-2221 的降级直落按死代码退役）", async () => {
    const h = await bootLedger(ROOT, 'a1');
    try {
      const frames: Array<Record<string, unknown>> = [];
      h.ctx.on('session/context-injected', (_cid: string, agent: string, meta: Record<string, unknown>) => { frames.push({ agent, ...meta }); });
      const svc = (h.ctx as unknown as { ledger: { journalInject: (...a: unknown[]) => Promise<void>; deliverRow: (...a: unknown[]) => Promise<boolean> } }).ledger;
      const ji = vi.spyOn(svc, 'journalInject');
      const dr = vi.spyOn(svc, 'deliverRow');
      h.ctx.emit('loop/inject-consumed', 'a1', uuid, '', [{
        message: { role: 'user', content: '[当前时间] 2026-12-30 周三 20:29' },
        meta: { injectSource: 'datetime', label: '时间信息', injectionId: 'inj-dead-1', replay: 'wrapper' },
      }] as never);
      await new Promise((r) => setTimeout(r, 40)); // 落账异步面（void 链）
      expect(frames).toHaveLength(0);
      expect(ji).not.toHaveBeenCalled();
      expect(dr).not.toHaveBeenCalled();
    } finally { await h.stop(); }
  });

  it('runId 在场：既有口径不变——帧带 run、journalInject 落 inject 行', async () => {
    const h = await bootLedger(ROOT, 'a2');
    try {
      const frames: Array<Record<string, unknown>> = [];
      h.ctx.on('session/context-injected', (_cid: string, _agent: string, meta: Record<string, unknown>) => { frames.push(meta); });
      h.ctx.emit('loop/inject-consumed', 'a2', uuid, 'run-inbound-1', [{
        message: { role: 'user', content: '[当前时间] x' }, meta: { injectSource: 'datetime', label: '时间信息', injectionId: 'inj-live-1', replay: 'wrapper' },
      }] as never);
      await new Promise((r) => setTimeout(r, 40));
      expect(frames[0]).toMatchObject({ run: 'run-inbound-1', injectionId: 'inj-live-1' });
      const rows = await rowsOf(ROOT, 'a2', uuid);
      expect(rows.find((r) => r.type === 'inject')).toMatchObject({ run: 'run-inbound-1', injectionId: 'inj-live-1' });
      expect(rows.some((r) => r.role === 'context')).toBe(false);
    } finally { await h.stop(); }
  });

  it('落账失败不静默：logger.warn 可追溯（直播帧已发不阻断）', async () => {
    const h = await bootLedger(ROOT, 'a3');
    try {
      const svc = (h.ctx as unknown as { ledger?: { journalInject: (...a: unknown[]) => Promise<void> } }).ledger;
      expect(svc).toBeDefined();
      vi.spyOn(svc!, 'journalInject').mockRejectedValue(new Error('EIO disk'));
      const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => undefined);
      h.ctx.emit('loop/inject-consumed', 'a3', uuid, 'run-inbound-2', [{
        message: { role: 'user', content: 'x' }, meta: { injectSource: 'datetime', label: '时间信息', injectionId: 'inj-fail-1', replay: 'wrapper' },
      }] as never);
      await new Promise((r) => setTimeout(r, 40));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('inj-fail-1');
      expect(String(warn.mock.calls[0]![0])).toContain('EIO');
    } finally { await h.stop(); }
  });
});
