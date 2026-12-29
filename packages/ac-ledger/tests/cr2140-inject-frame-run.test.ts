// ============================================================
// cr2140-inject-frame-run.test.ts —— 消费点直播帧随带 run 键：
// loop/inject-consumed → session/context-injected 帧与 journal-inject 落账行
// 同键（run）。此前帧缺 run：前端对首步前到窗的 before-run 材料（时间信息 /
// MCP 目录 / 技能目录 / 执行者清单）只能剥键走位置启发——挂不上任何轮，
// 降级成逐张「独立上下文」卡。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join('sandbox', 'test-ledger-cr2140-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const uuid = '0192aaaa-bbbb-7ccc-8ddd-eeeeffff2140';

async function bootLedger(root: string, agentId: string): Promise<{ ctx: import('@agentchat/cordis').Context; stop(): Promise<void> }> {
  const { Context } = await import('@agentchat/cordis');
  const { makeLedgerRow } = await import('../src/service.ts');
  const ctx = new Context();
  const fiber = ctx.plugin(makeLedgerRow({ dataRoot: root, agentId }));
  await fiber;
  return { ctx, async stop() { await fiber.dispose(); } };
}

describe('消费点直播帧 run 键（cr-2140）', () => {
  it('before-run 材料（face 注入消费）→ 帧带 run / source / label / injectionId，与落账行同键', async () => {
    const h = await bootLedger(ROOT, 'a1');
    try {
      const frames: Array<Record<string, unknown>> = [];
      h.ctx.on('session/context-injected', (_cid: string, agent: string, meta: Record<string, unknown>) => {
        frames.push({ agent, ...meta });
      });
      h.ctx.emit('loop/inject-consumed', 'a1', uuid, 'run-send-1', [{
        message: { role: 'user', content: '[当前时间] 2026-12-28 周一 23:03' },
        meta: { injectSource: 'datetime', label: '时间信息', injectionId: 'inj-dt-1', replay: 'wrapper' },
      }] as never);
      await new Promise((r) => setTimeout(r, 30));
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ agent: 'a1', run: 'run-send-1', source: 'datetime', label: '时间信息', injectionId: 'inj-dt-1' });
      expect(frames[0]!.origin).toBeUndefined(); // 非事件信封——source 不改写为 event
      expect(frames[0]!.content).toBe('[当前时间] 2026-12-28 周一 23:03'); // 正文随事件（cr-2188），壳侧帧构造按阈值裁
      expect(frames[0]!.bytes).toBe(38); // UTF-8 字节数（cr-2189）：该正文码元数 26、字节 38
    } finally { await h.stop(); }
  });
});
