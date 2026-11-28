// ============================================================
// ac-sap-adt：OCC 快照链路回归（cr-1349）
//
// 用户曾反馈「OCC 快照与系统 saved 脱钩，activate 用旧快照回写」。实测
//（2026-11-27，内核 0.12.0，demo 端到端）双行为均正确：
//   ① write/edit/push 的 postWriteStatus 在 verifyPersisted 读回后刷新快照
//      （saveSnapshot）——连续编辑不需重读；
//   ② 服务器内容与快照 baseHash 不符（他人保存）→ edit 拒绝并报
//      [CONFLICT]（本次修改未应用、服务器未触碰）。本测试锁两态。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as sapAdtRow from '../src/index.ts';
import { Context, type Fiber } from '@agentchat/cordis';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'adt-occ-'));
  process.env.AGENTCHAT_DATA_ROOT = dataRoot;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const pair of [[toolsRow], [llmRow], [loopRow], [sapAdtRow, { demo: true, demoPort: 0 }]] as Array<Array<any>>) {
    const plugin = pair[0];
    const config = pair.length > 1 ? pair[1] : undefined;
    const fiber = config === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, config);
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

describe('OCC 快照链路（cr-1349 回归锁）', () => {
  it('write 后快照刷新（连续编辑免重读）；服务器被他人改 → edit 报 CONFLICT 且不落写', async () => {
    const { ctx, dataRoot } = await boot();
    const exec = (name: string, args: Record<string, unknown>) => ctx.tools.execute({ name, args } as never) as Promise<any>;
    const NL = String.fromCharCode(10);
    const V1 = 'REPORT zocc_lock.' + NL + "WRITE: / 'v1'.";
    const V2 = 'REPORT zocc_lock.' + NL + "WRITE: / 'v2'.";
    const w1 = await exec('adt_object_write', { type: 'PROG', name: 'ZOCC_LOCK', source: V1, description: 'r', packageName: '$TMP', destination: 'demo' });
    expect(w1.ok, w1.error).toBe(true);

    // ① write 已刷新快照 → 不重读直接 edit 成功
    const e2 = await exec('adt_object_edit', { type: 'PROG', name: 'ZOCC_LOCK', source: V2, destination: 'demo' });
    expect(e2.ok, e2.error).toBe(true);
    expect(e2.output?.persisted).toBe(true);

    // ② 服务器内容偏离快照 baseHash（模拟他人保存）→ edit 拒绝 + 服务器未动
    const rd = await exec('adt_object_read', { type: 'PROG', name: 'ZOCC_LOCK', destination: 'demo' });
    expect(rd.ok, rd.error).toBe(true);
    const sideFile = join(dataRoot, 'sap-adt', '.adt-snapshots', 'demo', 'zocc_lock.prog.abap.json');
    const side = JSON.parse(readFileSync(sideFile, 'utf8')) as { baseHash: string };
    writeFileSync(sideFile, JSON.stringify({ ...side, baseHash: 'deadbeef'.repeat(8) }));
    const e3 = await exec('adt_object_edit', { type: 'PROG', name: 'ZOCC_LOCK', source: V2, destination: 'demo' });
    expect(e3.ok).toBe(false);
    expect(String(e3.error)).toMatch(/\[CONFLICT\]/);
    expect(String(e3.error)).toMatch(/NOT applied/);

    // 服务器仍是 v2（冲突路径不落写）
    const rd2 = await exec('adt_object_read', { type: 'PROG', name: 'ZOCC_LOCK', destination: 'demo' });
    expect(String(rd2.output?.source)).toContain("'v2'");
  }, 120_000);
});