// ============================================================
// ac-sap-adt：大对象读/导出全量完整性回归（cr-1349）
//
// 用户曾反馈「read 与 export_objects 同源 64KB 截断且无 truncated 标记」。
// 实测（2026-11-27，内核 0.12.0，demo 端到端）：85KB 源码 adt_object_read
// 完整读回（source == bigSource、totalLines 1501/2401），export_objects
// 落盘字节数与源一致——双链无 64KB 截断。旧观察对旧版成立或指真实
// 后端行为。本测试把「大对象全量回」锁进基线：若未来引入截断，
// 断言让截断**显式可见**（长度差 + 无 note 标记即失败）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as sapAdtRow from '../src/index.ts';
import { Context, type Fiber } from '@agentchat/cordis';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'adt-bigobj-'));
  process.env.AGENTCHAT_DATA_ROOT = dataRoot;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [sapAdtRow, { demo: true, demoPort: 0 }],
  ];
  for (const [plugin, config] of rows as Array<[unknown, any]>) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber; fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, dataRoot };
}

afterEach(() => {
  delete process.env.AGENTCHAT_DATA_ROOT;
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) void fiber.dispose();
    }
  }
});

describe('大对象读/导出全量完整性（cr-1349 回归锁）', () => {
  it('85KB 源码：read 完整读回、export 落盘字节一致（无 64KB 截断）', async () => {
    const { ctx, dataRoot } = await boot();
    const bigSource = 'REPORT zbig_full.\n' +
      Array.from({ length: 2400 }, (_, i) => `WRITE: / 'l' && ${i} && '$y$y$y$y'.`).join('\n');
    expect(bigSource.length).toBeGreaterThan(64 * 1024); // 前提：对象确实超过 64KB

    const w = await ctx.tools.execute({
      name: 'adt_object_write',
      args: { type: 'PROG', name: 'ZBIG_FULL', source: bigSource, description: 'repro', packageName: '$TMP', destination: 'demo' },
    } as never) as { ok: boolean; error?: string };
    expect(w.ok, w.error).toBe(true);

    // ① read 全量：source 长度与写入一致（截断即显式失败）
    const r = await ctx.tools.execute({
      name: 'adt_object_read',
      args: { type: 'PROG', name: 'ZBIG_FULL', destination: 'demo' },
    } as never) as { ok: boolean; output?: { source?: string; totalLines?: number }; error?: string };
    expect(r.ok, r.error).toBe(true);
    expect((r.output?.source ?? '').length).toBe(bigSource.length);
    expect(r.output?.totalLines).toBe(2401);

    // ② export 全量：落盘文件字节一致
    const exportDir = join(dataRoot, 'sap-adt', 'export-full');
    mkdirSync(exportDir, { recursive: true });
    const ex = await ctx.tools.execute({
      name: 'adt_export_objects',
      args: { objects: [{ name: 'ZBIG_FULL', type: 'PROG' }], targetDir: exportDir, destination: 'demo' },
    } as never) as { ok: boolean; output?: { exported?: number; failed?: number }; error?: string };
    expect(ex.ok, ex.error).toBe(true);
    expect(ex.output?.exported).toBe(1);
    expect(ex.output?.failed ?? 0).toBe(0);
    const exported = readFileSync(join(exportDir, 'ZBIG_FULL.prog.abap'), 'utf8');
    expect(exported.length).toBe(bigSource.length);
  }, 120_000);
});