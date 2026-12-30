// ============================================================
// cr2221-inject-dead-window.test.ts —— 注入消费点 run 死窗口兜底 + 落账失败可追溯
//
// 现场（判定会话 2026-12-30）：直播收到「时间信息 / 技能目录 / 长期记忆增量注入」
// 卡，账本却无对应 inject 行——帧先于落账发射，runId 为空时 journalInject 早退、
// 写失败被 .catch(()=>{}) 吞掉；直播卡无权威行可同锚吸收，收束重拉后沉淀为
// 末尾孤儿卡。与壳侧 recordContext 同口径：run 为空降级直落会话级 context 行
//（requestId = injectionId → message_id 同锚）；落账失败记日志不静默。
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

describe('注入消费点 run 死窗口兜底（cr-2221）', () => {
  it("runId 为空：帧不带 run 键，落账降级直落会话级 context 行且 message_id = injectionId", async () => {
    const h = await bootLedger(ROOT, 'a1');
    try {
      const frames: Array<Record<string, unknown>> = [];
      h.ctx.on('session/context-injected', (_cid: string, agent: string, meta: Record<string, unknown>) => { frames.push({ agent, ...meta }); });
      h.ctx.emit('loop/inject-consumed', 'a1', uuid, '', [{
        message: { role: 'user', content: '[当前时间] 2026-12-30 周三 20:29' },
        meta: { injectSource: 'datetime', label: '时间信息', injectionId: 'inj-dead-1', replay: 'wrapper' },
      }] as never);
      await new Promise((r) => setTimeout(r, 40)); // 落账异步面（void 链）
      // 帧：照发（直播可见），但不带 run 键——与刷新后会话级 context 行同形（无 run 锚）
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ agent: 'a1', source: 'datetime', label: '时间信息', injectionId: 'inj-dead-1' });
      expect(frames[0]!.run).toBeUndefined();
      // 账本：role context 行在场（此前 journalInject 对空 run 早退 = 只发帧不落账）
      const rows = await rowsOf(ROOT, 'a1', uuid);
      const ctxRow = rows.find((r) => r.role === 'context' && String(r.content).includes('当前时间'));
      expect(ctxRow).toBeDefined();
      expect(ctxRow).toMatchObject({ type: 'context', source: 'datetime', label: '时间信息', agent_id: 'a1', message_id: 'inj-dead-1' });
      expect(ctxRow!.run).toBeUndefined();
      expect(rows.some((r) => r.type === 'inject')).toBe(false); // 不走 journalInject（空 run 本就不落）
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
