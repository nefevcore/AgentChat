// ============================================================
// ac-run-code 测试：cr-1670 vars 常量入参（回归锁）
// · 键名注入：程序体按名引用、零字面量；非字符串值（对象/数字）按结构保真
// · 大内容保真：反引号 / ${ / 反斜杠 / 引号 逐字直达（不进字符串字面量）
// · 键名校验：全局名（Promise 等）/ 保留字 / 内置注入名（tools/lib/log）整体拒绝，
//   不静默丢部分键；非法 vars 形态（数组/null）拒绝
// · 无 vars 时行为不变（闭包三参数路径不受影响）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as diRow from 'ac-durable-interaction';
import { isVarsKeySafe } from 'ac-run-code-core';
import * as runCodeRow from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
async function boot(seen: unknown[] = []) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) fibers.push(await ctx.plugin(row as any));
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      c.tools.register({
        name: 'sink', description: '接收内容并原样回传',
        parameters: { type: 'object', properties: { body: { type: 'string' }, tag: { type: 'string' } }, required: ['body'] },
        execute: (args) => { seen.push(args); return { ok: true, output: { len: String(args.body).length, tag: String(args.tag ?? '') } }; },
      });
    },
  } as any));
  fibers.push(await ctx.plugin(runCodeRow as any));
  const entry = { ctx, fibers };
  booted.push(entry);
  return entry;
}
afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) { try { if (fiber.uid !== null) await fiber.dispose(); } catch { /* */ } }
  }
});
type R = { ok: boolean; error?: string; output?: { value?: unknown } };
const run = (ctx: Context, code: string, vars: Record<string, unknown> | undefined, id: string) =>
  ctx.tools.execute({ name: 'run_code', args: vars === undefined ? { code } : { code, vars }, agentId: 'tester', conversationId: 'conv-1670', toolCallId: id }) as Promise<R>;

describe('cr-1670 vars：键名注入', () => {
  it('字符串/对象/数字按名可达，零字面量；对象结构保真', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'return { pageLen: page.length, rows: cfg.rows.length, first: cfg.rows[0], n: n * 2 };',
      { page: '<p>hi</p>', cfg: { rows: [{ id: 1, label: 'a"b' }] }, n: 21 }, 'tc-vars-1');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ pageLen: 9, rows: 1, first: { id: 1, label: 'a"b' }, n: 42 });
  });

  it('大内容保真：反引号/${/反斜杠/引号逐字直达子调用参数', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const page = [
      '<!DOCTYPE html>',
      '<script>const t = `<div>${1 + 2}</div>`;</script>',
      "<p>It's a \"test\" — C:\\path\\f — \\n literal</p>",
      '</html>',
    ].join('\n');
    const r = await run(ctx, 'const e = await tools.sink({ body: page, tag: "html" }); return e.output;', { page }, 'tc-vars-2');
    expect(r.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect((seen[0] as { body: string }).body).toBe(page);
    expect(r.output?.value).toEqual({ len: page.length, tag: 'html' });
  });

  it('程序体内仍可配合 tools 调用与控制流（vars 与常规语法共存）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'const parts = items.map((x) => `<li>${x}</li>`).join("");\nawait tools.sink({ body: parts });\nreturn parts;',
      { items: ['a', 'b'] }, 'tc-vars-3');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('<li>a</li><li>b</li>');
  });
});

describe('cr-1670 vars：键名校验（主线程 fail-fast）', () => {
  it('全局名 Promise：整体拒绝、不执行程序（遮蔽会静默走坏）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'await tools.sink({ body: "ran" }); return 1;', { Promise: 'x' }, 'tc-vars-bad1');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('vars 键名不安全：Promise');
    expect(seen).toHaveLength(0);
  });
  it('内置注入名 tools / 保留字 class / 非法标识符：拒绝并点名', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    expect((await run(ctx, 'return 1;', { tools: {} }, 'tc-vars-bad2')).error).toContain('vars 键名不安全：tools');
    expect((await run(ctx, 'return 1;', { class: 1 }, 'tc-vars-bad3')).error).toContain('vars 键名不安全：class');
    expect((await run(ctx, 'return 1;', { 'bad-key': 1 }, 'tc-vars-bad4')).error).toContain('vars 键名不安全：bad-key');
  });
  it('非对象 vars（数组 / null）：拒绝', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    expect((await run(ctx, 'return 1;', [1, 2] as unknown as Record<string, unknown>, 'tc-vars-bad5')).error).toContain('vars 参数须为对象');
    const r = await (ctx.tools.execute({ name: 'run_code', args: { code: 'return 1;', vars: null }, agentId: 'tester', conversationId: 'conv-1670', toolCallId: 'tc-vars-bad6' }) as unknown as Promise<R>);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('vars 参数须为对象');
  });
});

describe('cr-1670 vars：isVarsKeySafe 纯函数 + 无 vars 兼容', () => {
  it('isVarsKeySafe：合法标识符放行；全局名/内置名/保留字/非法形态拒绝', () => {
    for (const k of ['html', 'PANEL', '_x', '$y', 'a1', 'true_']) expect(isVarsKeySafe(k)).toBe(true);
    for (const k of ['bad-key', '', '1abc', 'with space', 'Promise', 'Object', 'JSON', 'process', 'Buffer', 'console',
      'tools', 'lib', 'log', 'await', 'class', 'return', 'true', 'undefined', 'NaN', 'if', 'arguments', 'this']) {
      expect(isVarsKeySafe(k), k).toBe(false);
    }
  });
  it('不传 vars：程序照常（闭包参数仅 tools/lib/log）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'await tools.sink({ body: "plain" }); return "ok";', undefined, 'tc-vars-none');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('ok');
  });
});
