// ============================================================
// p3-event-appended.test.ts —— cr-976 直播管线 B 案 ledger 半边：
// 落账切片 durable 后泛化通知 ledger/event-appended（D3-2——step-journaled
// 的泛化形态）。断言面：
//   · 步相位批：rows = journalStep 切片内追加行全集（含 seq，行序即步内序）
//   · 收束切片：终稿 message 行 + run-end 行同批（E-2 因果链数据源——
//     宿主据此投影 run/settled，落盘通知与重拉权威同一事实）
//   · 工具结果行：单行批（tool/after-execute 落账面）
//   · 注入行：单行批（inject 不投影前端帧，通知仍发射——消费方自决）
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-ledger-p3-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const uuid = '0192aaaa-bbbb-7ccc-8ddd-eeeeffff2001';

type Appended = { agent: string; conversationId: string; rows: Array<Record<string, unknown>> };

async function bootLedger(root: string, agentId: string): Promise<{ ctx: import('@agentchat/cordis').Context; got: Appended[]; stop(): Promise<void> }> {
  const { Context } = await import('@agentchat/cordis');
  const { makeLedgerRow } = await import('../src/service.ts');
  const ctx = new Context();
  const fiber = ctx.plugin(makeLedgerRow({ dataRoot: root, agentId }));
  await fiber;
  const got: Appended[] = [];
  ctx.on('ledger/event-appended', (p: Appended) => { got.push(p); });
  return {
    ctx,
    got,
    async stop() { await fiber.dispose(); },
  };
}

describe('ledger/event-appended（cr-976 泛化通知）', () => {
  it('journalStep：步相位批 rows 全集 + 行序即步内序 + seq 与落盘行一致', async () => {
    const h = await bootLedger(ROOT, 'p3a');
    try {
      await (h.ctx.ledger as unknown as { journalStep(u: string, r: string, s: unknown): Promise<void> })
        .journalStep(uuid, 'run-p', { index: 0, stepId: 'run-p:0', reasoning: '思考', text: '正文', toolCalls: [{ id: 'c1', name: 'hello', arguments: '{}' }], toolResults: [] });
      expect(h.got).toHaveLength(1);
      const p = h.got[0]!;
      expect(p).toMatchObject({ agent: 'p3a', conversationId: uuid });
      expect(p.rows.map((r) => r.type)).toEqual(['step/reasoning', 'step/tool-call', 'step/content']);
      // 行序即步内序（cr-946 相位序：正文先行步 text 先于工具调用行）
      const seqs = p.rows.map((r) => r.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => (a as number) - (b as number)));
      // 载荷行即落盘行（durable 后通知——读回对拍）
      const { readLedger } = await import('../src/reader.ts');
      const rows = readLedger(sessionDir(ROOT, 'p3a', uuid)).rows as unknown as Array<Record<string, unknown>>;
      expect(rows.filter((r) => String(r.type).startsWith('step/')).map((r) => r.seq)).toEqual(seqs);
    } finally { await h.stop(); }
  });

  it('settleRun：终稿 message + run-end 同批（收束切片原子）', async () => {
    const h = await bootLedger(ROOT, 'p3b');
    try {
      await (h.ctx.ledger as unknown as {
        settleRun(u: string, p: string[], k: string, row: unknown, runId: string, finish: 'completed' | 'interrupted' | 'error', err?: string): Promise<void>;
      }).settleRun(uuid, ['p3b', 'user'], 'user', { role: 'agent', content: '终稿', agent_id: 'p3b' }, 'run-s', 'completed');
      // settle 切片之前无其他批（首写即收束）
      const batch = h.got.at(-1)!;
      expect(batch.rows.map((r) => r.type)).toEqual(['message', 'run-end']);
      expect(batch.rows[1]).toMatchObject({ run: 'run-s', finish: 'completed' });
      // 终稿行与 run-end 行同批（宿主投影 run/settled 的 text 取源）
      expect(batch.rows[0]).toMatchObject({ content: '终稿' });
    } finally { await h.stop(); }
  });

  it('tool/after-execute 落账：单行 step/tool-call-result 批（name 恒落——cr-1143）', async () => {
    const h = await bootLedger(ROOT, 'p3c');
    try {
      h.ctx.emit('tool/after-execute', { agentId: 'p3c', conversationId: uuid, runId: 'run-t', toolCallId: 'call-9', name: 'hello' } as never, { ok: true, output: '输出' } as never, undefined, 30);
      await new Promise((r) => setTimeout(r, 20)); // 落账异步面（void 链）
      const hit = h.got.find((p) => p.rows.some((r) => r.type === 'step/tool-call-result'));
      expect(hit).toBeDefined();
      expect(hit!.rows).toHaveLength(1);
      // name 恒落：顶层直调行也带名（tool/result 帧按名路由——todo/goal
      // dock 刷新触发；cr-1143 前仅 run_code 子调用落 name）
      expect(hit!.rows[0]).toMatchObject({ run: 'run-t', toolCallId: 'call-9', name: 'hello', durationMs: 30 });
    } finally { await h.stop(); }
  });

  it('journalInject：单行 inject 批（通知发射——投影取舍归消费方）', async () => {
    const h = await bootLedger(ROOT, 'p3d');
    try {
      await (h.ctx.ledger as unknown as { journalInject(u: string, r: string, c: string, rq?: string): Promise<void> })
        .journalInject(uuid, 'run-i', '插话', 'steer-1');
      const hit = h.got.find((p) => p.rows.some((r) => r.type === 'inject'));
      expect(hit).toBeDefined();
      expect(hit!.rows[0]).toMatchObject({ run: 'run-i', content: '插话', requestId: 'steer-1' });
    } finally { await h.stop(); }
  });

  it('收束词写面（cr-1616）：五词原样落 run-end 行；词外拒写、盘面不留行', async () => {
    const h = await bootLedger(ROOT, 'p3e');
    try {
      const ledger = h.ctx.ledger as unknown as { settleMechanismFor(u: string, r: string, f: string): Promise<void> };
      const words = ['completed', 'max-steps', 'veto', 'error', 'interrupted'];
      for (const [i, word] of words.entries()) await ledger.settleMechanismFor(uuid, 'run-' + i, word);
      const ends = h.got.flatMap((p) => p.rows).filter((r) => r.type === 'run-end');
      expect(ends.map((r) => [r.run, r.finish])).toEqual(words.map((w, i) => ['run-' + i, w]));
      // 词外拒写（fail-loud）：旧别名 ok / stop 与任意词外串都进不了盘面
      for (const bad of ['ok', 'stop', '']) {
        await expect(ledger.settleMechanismFor(uuid, 'run-bad', bad)).rejects.toThrow(/收束词词外/);
      }
      const { readLedger } = await import('../src/reader.ts');
      const rows = readLedger(sessionDir(ROOT, 'p3e', uuid)).rows as unknown as Array<Record<string, unknown>>;
      expect(rows.filter((r) => r.type === 'run-end')).toHaveLength(words.length);
    } finally { await h.stop(); }
  });

  it('驱动信封 id 随 run-end 落账（cr-1618）：独立键 envelopeId（不复用行级 requestId）；缺席不落键；读侧事件带出；中断原因入账（cr-1619）', async () => {
    const h = await bootLedger(ROOT, 'p3f');
    try {
      const ledger = h.ctx.ledger as unknown as {
        settleRun(u: string, p: string[], k: string, row: unknown, runId: string, finish: string, facts?: Record<string, unknown>): Promise<void>;
      };
      await ledger.settleRun(uuid, ['p3f', 'user'], 'user', { role: 'agent', content: '拦截说明', agent_id: 'p3f', requestId: 'reply-q1' }, 'run-e1', 'veto', { origin: 'viewer', envelopeId: 'env-1' });
      await ledger.settleRun(uuid, ['p3f', 'user'], 'user', { role: 'agent', content: '答', agent_id: 'p3f', requestId: 'reply-q2' }, 'run-e2', 'completed');
      // cr-1619：中断原因入账（facts.interruptReason）——run-end 行与读侧事件都带
      await ledger.settleRun(uuid, ['p3f', 'user'], 'user', { role: 'agent', content: '', agent_id: 'p3f', requestId: 'reply-q3' }, 'run-e3', 'interrupted',
        { envelopeId: 'env-3', interruptReason: { type: 'user-abort', reason: 'stop 请求' } });
      const ends = h.got.flatMap((p) => p.rows).filter((r) => r.type === 'run-end');
      expect(ends.map((r) => [r.run, r.envelopeId, r.requestId])).toEqual([['run-e1', 'env-1', undefined], ['run-e2', undefined, undefined], ['run-e3', 'env-3', undefined]]);
      expect(ends[2]).toMatchObject({ finish: 'interrupted', interruptReason: { type: 'user-abort', reason: 'stop 请求' } });
      expect(ends[0]).not.toHaveProperty('interruptReason');
      const { readDomainFacts } = await import('../src/events-v2.ts');
      const facts = readDomainFacts(sessionDir(ROOT, 'p3f', uuid), 'p3f');
      expect(facts.runs.get('run-e1')?.end).toMatchObject({ finish: 'veto', envelopeId: 'env-1' });
      expect(facts.runs.get('run-e2')?.end?.envelopeId).toBeUndefined();
      expect(facts.runs.get('run-e3')?.end).toMatchObject({ finish: 'interrupted', interruptReason: { type: 'user-abort', reason: 'stop 请求' } });
    } finally { await h.stop(); }
  });

  it('显式提交随 run-end 落账（cr-1918）：facts.submission → 行键 + 读侧事件；缺席不落键；脏值读侧当缺席', async () => {
    const h = await bootLedger(ROOT, 'p3g');
    try {
      const ledger = h.ctx.ledger as unknown as {
        settleRun(u: string, p: string[], k: string, row: unknown, runId: string, finish: string, facts?: Record<string, unknown>): Promise<void>;
      };
      const sub = { result: '受阻：缺凭据', status: 'blocked', artifacts: ['sandbox/out.md'] };
      await ledger.settleRun(uuid, ['p3g', 'user'], 'user', { role: 'agent', content: sub.result, agent_id: 'p3g', requestId: 'reply-s1' }, 'run-s1', 'completed', { submission: sub });
      await ledger.settleRun(uuid, ['p3g', 'user'], 'user', { role: 'agent', content: '直接答', agent_id: 'p3g', requestId: 'reply-s2' }, 'run-s2', 'completed');
      const ends = h.got.flatMap((p) => p.rows).filter((r) => r.type === 'run-end');
      expect(ends.map((r) => [r.run, r.submission])).toEqual([['run-s1', sub], ['run-s2', undefined]]);
      const { readDomainFacts } = await import('../src/events-v2.ts');
      const facts = readDomainFacts(sessionDir(ROOT, 'p3g', uuid), 'p3g');
      expect(facts.runs.get('run-s1')?.end).toMatchObject({ finish: 'completed', submission: sub });
      expect(facts.runs.get('run-s2')?.end).not.toHaveProperty('submission');
      // 脏值：读侧归一当缺席（不猜）
      const { runSubmissionOf } = await import('ac-ledger-core');
      expect(runSubmissionOf('garbage')).toBeUndefined();
      expect(runSubmissionOf({ result: 'x' })).toBeUndefined();
      expect(runSubmissionOf({ result: 'x', status: 'completed', artifacts: 'oops' })).toEqual({ result: 'x', status: 'completed' });
    } finally { await h.stop(); }
  });
});
