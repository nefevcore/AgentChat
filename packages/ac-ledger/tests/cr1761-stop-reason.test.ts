// cr-1761：步级停因 stopReason 随步末计量落盘 → fold 读回恒等。
// 背景：2026-12-15 GLM 流截断事故后，末步 finish_reason 无从查证（meter 不含停因）。
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionDir } from '../src/writer.ts';
import { foldStepsOf } from '../src/fold.ts';
import { readDomainFacts } from '../src/events-v2.ts';

const ROOT = path.join('sandbox', 'test-ledger-cr1761-' + process.pid);
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('cr-1761 stopReason 落盘往返', () => {
  it('journalStep 带 stopReason → 末相位行携带 → fold 投影读回原值', async () => {
    const { Context } = await import('@agentchat/cordis');
    const { makeLedgerRow } = await import('../src/service.ts');
    fs.mkdirSync(ROOT, { recursive: true });
    const ctx = new Context();
    const fiber = ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'sr' }));
    await fiber;
    try {
      const svc = ctx.ledger as unknown as {
        journalStep(uuid: string, run: string, step: unknown): Promise<void>;
      };
      const uid = 'user~sr';
      // 截断步形态：只有 reasoning、无 usage、stopReason 哨兵
      await svc.journalStep(uid, 'run-sr', {
        index: 0, stepId: 'run-sr:0', text: '', reasoning: '推演到一半',
        toolCalls: [], toolResults: [], reasoningMs: 27000, elapsedMs: 29000,
        aborted: true, stopReason: 'error',
      });
      // 正常工具步形态：停因 tool_calls（随末相位行 = tool-call 行承载）
      await svc.journalStep(uid, 'run-sr', {
        index: 1, stepId: 'run-sr:1', text: '', toolCalls: [{ id: 'c1', name: 'read', arguments: '{}' }], toolResults: [],
        usage: { prompt: 10, completion: 2 }, elapsedMs: 1500, stopReason: 'tool_calls',
      });
      const dir = sessionDir(ROOT, 'sr', uid);
      const steps = foldStepsOf(readDomainFacts(dir, 'sr').runs.get('run-sr')!, [])!.steps;
      expect(steps[0]).toMatchObject({ aborted: true, stopReason: 'error', reasoningMs: 27000 });
      expect(steps[0]!.usage).toBeUndefined();
      expect(steps[1]).toMatchObject({ stopReason: 'tool_calls', usage: { prompt: 10, completion: 2 } });
      // 盘面：stopReason 挂在步内末相位行
      const raw = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf-8');
      expect(raw).toContain('"stopReason":"error"');
      expect(raw).toContain('"stopReason":"tool_calls"');
    } finally {
      if (fiber.uid !== null) await fiber.dispose();
    }
  });
});
