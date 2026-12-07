// ============================================================
// ac-skill/tests/catalog-compaction.test.ts —— cr-1645 端到端（真账本）
//   技能目录注入 × ac-ledger 压缩边界：目录行经消费点落账 → 回放读面在场
//   （不重注）→ compaction 边界 shadow 该行 → recordsFor 不再投影（cr-1191）
//   → 下一 run 重注同字节目录（锚仍命中——重注由回放在场判定驱动）。
//   此前两侧各有单测（行侧锚判定 / 账本侧 shadowed 过滤），接缝「私有锚
//   ≠ 回放在场」无用例——cr-1191、cr-1645 两次同根缺陷均落在此缝。
// ============================================================
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import { makeLedgerRow } from 'ac-ledger';
import * as skillRow from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const tmps: string[] = [];

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function mkSkill(root: string, name: string): void {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + name + ' 测试技能\n---\n正文', 'utf-8');
}

interface LedgerFace {
  recordsFor(u: string): Array<{ source?: string; content: string; seq?: number }>;
  compactionFor(u: string, run: string, opts?: Record<string, unknown>): Promise<number>;
}

describe('ac-skill 目录注入 × 真账本压缩边界（cr-1645）', () => {
  it('目录行落账 → 回放在场不重注 → 压缩 shadow → 读面不投影 → 下一 run 重注同字节', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1645-'));
    tmps.push(root);
    mkSkill(root, 'demo-skill');
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const rows = [
      toolsRow, llmRow,
      {
        name: 'mock-provider',
        inject: ['llm'],
        apply(c: Context) {
          c.llm.register('mock', () => ({
            stream: async function* (_input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
              yield { delta: 'ok' };
              yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
            },
          }), { models: ['mock-1'] });
        },
      },
      { name: 'agents-stub', apply(c: Context) { c.provide('agents', { settingsOf: () => undefined }); } },
      loopRow,
      makeLedgerRow({ dataRoot: root, agentId: 'a1' }),
      // session 读面 = 壳侧 SessionShim.records 的最小等价（转发 ledger.recordsFor）
      {
        name: 'session-shim',
        inject: ['ledger'],
        apply(c: Context) {
          c.provide('session', { records: (id: string) => c.ledger.recordsFor(id) });
        },
      },
    ];
    for (const row of rows) {
      const fiber = ctx.plugin(row as any);
      await fiber;
      fibers.push(fiber);
    }
    const skillFiber = ctx.plugin(skillRow as any, { root });
    await skillFiber;
    fibers.push(skillFiber);
    booted.push({ ctx, fibers });
    const blocks: string[] = [];
    ctx.on('loop/inject-consumed', (_a, _c, _r, items) => {
      for (const c of items) blocks.push(String(c.message.content));
    });
    const ledger = ctx.ledger as unknown as LedgerFace;
    const run = (text: string) => ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: text }],
    });
    const skillRows = () => ledger.recordsFor('u~a1').filter((r) => r.source === 'skill');

    await run('hi');
    expect(blocks).toHaveLength(1); // 首注
    // 消费点落账异步（journalInject fire-and-forget）：等账本行出现；落账字节 = 注入块
    await vi.waitFor(() => expect(skillRows()).toHaveLength(1));
    expect(skillRows()[0]!.content).toBe(blocks[0]);

    await run('again');
    expect(blocks).toHaveLength(1); // 锚命中且回放在场 → 不重注

    // 压缩：边界盖过目录行（整理轮收束写边界的最小等价——cr-1160 单事件）
    const boundary = await ledger.compactionFor('u~a1', 'run-compaction', {});
    expect(boundary).toBeGreaterThan(0);
    expect(skillRows()).toHaveLength(0); // 读面按回放口径不再投影（cr-1191）；锚仍命中

    await run('after-compaction');
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toBe(blocks[0]); // 同字节目录重注（落新代）
    await vi.waitFor(() => expect(skillRows()).toHaveLength(1)); // 重注行在新代在场
    await run('next');
    expect(blocks).toHaveLength(2); // 回到稳态
  });
});
