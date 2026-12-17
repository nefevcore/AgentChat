// ============================================================
// ac-run-code 测试：worker 引导链（cr-1744 / ISSUE-48 修复锁定）
// · buildWorkerImage：esbuild 自包含镜像——零非 node: import（与磁盘源码解耦）
// · 事故复现：dev 源码坏（import 了不存在的导出）→ 构建预检拦下 → 磁盘镜像靴成跑通
//   （12-08：news 短寿壳 29 次候选耗尽——旧快照 import 钉活源码，与 dev 同死）
// · 进程内钉住：首次靴成后 pinned 优先，dev 后续变坏不击穿本进程
// · 候选耗尽文案：不指使调用方 Agent 改源码（收信方未必是开发者）
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as diRow from 'ac-durable-interaction';
import { buildWorkerImage } from '../src/boot.ts';
import { __runCodeTestHooks } from '../src/tool.ts';
import * as runCodeRow from '../src/index.ts';

const REAL_WORKER = fileURLToPath(new URL('../src/worker.ts', import.meta.url));
/** 事故形态的坏源码：worker.ts 已 import 并使用 core 尚未导出的名字（两次 edit 之间——
 *  12-08 实况：worker.ts 调 isVarsKeySafe，core/src/index.ts 的 re-export 块还没加）。
 *  必须有使用点：esbuild 对未使用的命名导入直接 tree-shake，不触发 missing-export 诊断。 */
const BROKEN_WORKER = readFileSync(REAL_WORKER, 'utf8').replace(
  "import { normalizeSource, indexCodeHash, findBannedModuleSyntax, snippetAt, HASH_HINT, precheckInvokeArgs, renderHelp } from 'ac-run-code-core';",
  "import { normalizeSource, indexCodeHash, findBannedModuleSyntax, snippetAt, HASH_HINT, precheckInvokeArgs, renderHelp, nameCoreDoesNotExportYet } from 'ac-run-code-core';\nif (typeof nameCoreDoesNotExportYet !== 'function') throw new Error('unreachable');",
);
/** 临时 dev 入口（与真实 worker.ts 同目录——相对导入 ./protocol.ts 等形态一致；独立文件名，afterEach 删除，不碰真实 worker.ts） */
const FIXTURE_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const FIXTURE_WORKER = FIXTURE_DIR + 'worker.__testfixture__.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) fibers.push(await ctx.plugin(row as any));
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      c.tools.register({ name: 'echo', description: '回声', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, execute: (args) => ({ ok: true, output: { echoed: String(args.text ?? '') } }) });
    },
  } as any));
  fibers.push(await ctx.plugin(runCodeRow as any));
  const entry = { ctx, fibers };
  booted.push(entry);
  return entry;
}
/** 磁盘镜像备份（引导链用例会改写它——beforeEach 快照、afterEach 还原，不污染开发机上在跑的壳） */
let diskBackup: { js: string | null } = { js: null };
beforeEach(() => {
  diskBackup = __runCodeTestHooks.backupDiskSnapshot();
});
afterEach(async () => {
  __runCodeTestHooks.setPinnedImage(null);
  __runCodeTestHooks.restoreDiskSnapshot(diskBackup);
  rmSync(FIXTURE_WORKER, { force: true }); // 只删 fixture 文件——FIXTURE_DIR 是真实 src/
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) { try { if (fiber.uid !== null) await fiber.dispose(); } catch { /* */ } }
  }
});

const PROG = "const e = await tools.echo({ text: 'snap' }); return { ok: e.ok, echoed: e.output?.echoed };";

describe('buildWorkerImage（自包含镜像）', () => {
  it('真实 worker 源 → 零非 node: import 的 ESM（依赖全部内联——与磁盘源码解耦）', async () => {
    const js = await buildWorkerImage(REAL_WORKER, readFileSync(REAL_WORKER, 'utf8'));
    expect(js).toBeDefined();
    for (const line of js!.split('\n')) {
      const m = /^import\s+(?:type\s+)?[^' ]*\s+from\s+'([^']+)';$/.exec(line.trim());
      if (m) expect(m[1].startsWith('node:')).toBe(true);
    }
  });
  it('dev 源码坏（import 了 core 尚未导出的名字）→ 构建失败 → undefined（不花 spawn）', async () => {
    expect(BROKEN_WORKER).not.toBe(readFileSync(REAL_WORKER, 'utf8')); // 替换真的发生了（防 import 行文本漂移后用例空转）
    expect(await buildWorkerImage(REAL_WORKER, BROKEN_WORKER)).toBeUndefined();
  });
});

describe('引导链（cr-1744）', () => {
  it('事故复现：dev 坏 + 无进程内镜像 + 无磁盘镜像 → 候选耗尽，文案不指使调用方改源码', async () => {
    const { ctx } = await boot();
    writeFileSync(FIXTURE_WORKER, BROKEN_WORKER);
    // 短寿壳初态：无进程内镜像、无磁盘镜像
    const restore = __runCodeTestHooks.overrideWorkerEntries(() => FIXTURE_WORKER, () => FIXTURE_DIR + '/missing-bundle.mjs');
    try {
      __runCodeTestHooks.setPinnedImage(null);
      __runCodeTestHooks.clearDiskSnapshot();
      const r = await ctx.tools.execute({ name: 'run_code', args: { code: PROG }, agentId: 'tester', conversationId: 'conv-x', toolCallId: 'tc-x' });
      expect(r.ok).toBe(false);
      // dev 不可构建 + bundle 缺席 + 无镜像 = 无候选可试——部署形态不完整
      expect(r.error).toContain('部署形态不完整');
      expect(r.error).not.toContain('git checkout');
    } finally {
      restore();
    }
  });

  it('事故复现（续）：dev 坏但有磁盘镜像 → 磁盘镜像靴成并跑通完整程序', async () => {
    const { ctx } = await boot();
    writeFileSync(FIXTURE_WORKER, BROKEN_WORKER);
    const restore = __runCodeTestHooks.overrideWorkerEntries(() => FIXTURE_WORKER, () => FIXTURE_DIR + '/missing-bundle.mjs');
    try {
      const js = (await buildWorkerImage(REAL_WORKER, readFileSync(REAL_WORKER, 'utf8')))!;
      __runCodeTestHooks.seedDiskSnapshot(js);
      const r = await ctx.tools.execute({ name: 'run_code', args: { code: PROG }, agentId: 'tester', conversationId: 'conv-x', toolCallId: 'tc-x' });
      expect(r.ok).toBe(true);
      expect((r.output as { value?: { echoed?: string } })?.value?.echoed).toBe('snap');
      expect((r.output as { bootDegraded?: string })?.bootDegraded).toContain('磁盘');
    } finally {
      restore();
    }
  });

  it('进程内钉住：首次 dev 靴成后 pinned 优先——dev 后续变坏不击穿本进程', async () => {
    const { ctx } = await boot();
    writeFileSync(FIXTURE_WORKER, readFileSync(REAL_WORKER));
    const restore = __runCodeTestHooks.overrideWorkerEntries(() => FIXTURE_WORKER, () => FIXTURE_DIR + '/missing-bundle.mjs');
    try {
      const r1 = await ctx.tools.execute({ name: 'run_code', args: { code: PROG }, agentId: 'tester', conversationId: 'conv-x', toolCallId: 'tc-1' });
      expect(r1.ok).toBe(true);
      expect((r1.output as { bootDegraded?: string })?.bootDegraded).toBeUndefined();
      // 开发者编辑中途态：worker.ts 变坏（此时进程内已钉住好镜像）
      writeFileSync(FIXTURE_WORKER, BROKEN_WORKER);
      const r2 = await ctx.tools.execute({ name: 'run_code', args: { code: PROG }, agentId: 'tester', conversationId: 'conv-2', toolCallId: 'tc-2' });
      expect(r2.ok).toBe(true);
      // pinned 是正常路径（钉住后不再读活 dev）——不告警
      expect((r2.output as { bootDegraded?: string })?.bootDegraded).toBeUndefined();
    } finally {
      restore();
    }
  });
});
