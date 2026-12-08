// ============================================================
// ac-run-code 测试：cr-1670 vars 常量入参 → cr-1673 纯文本段格式（回归锁）
// · 段名注入：程序体按名引用、零字面量；值恒为字符串（不再收 JSON 对象/任意类型）
// · 大内容保真：反引号 / ${ / 反斜杠 / 引号 逐字直达子调用参数（不进字符串字面量、不套 JSON）
// · 校验（主线程 fail-fast）：非字符串 vars / 段名不安全 / 首段前非空行 / 段名重复 /
//   形似段头——整体拒绝、不执行程序，不静默丢段
// · 无 vars 时行为不变（闭包三参数路径不受影响）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as diRow from 'ac-durable-interaction';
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
const run = (ctx: Context, code: string, vars: string | undefined, id: string) =>
  ctx.tools.execute({ name: 'run_code', args: vars === undefined ? { code } : { code, vars }, agentId: 'tester', conversationId: 'conv-1673', toolCallId: id }) as Promise<R>;

describe('cr-1673 vars 纯文本：段名注入', () => {
  it('多段按名可达、零字面量；值恒为字符串（结构化数据由程序 JSON.parse）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const vars = '=== page ===\n<p>hi</p>\n=== cfg ===\n{"rows":[{"id":1,"label":"a\\"b"}]}\n=== n ===\n21\n';
    const r = await run(ctx, 'return { pageLen: page.length, rows: JSON.parse(cfg).rows.length, first: JSON.parse(cfg).rows[0], n: Number(n) * 2, types: [typeof page, typeof cfg, typeof n] };', vars, 'tc-vars-1');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ pageLen: 9, rows: 1, first: { id: 1, label: 'a"b' }, n: 42, types: ['string', 'string', 'string'] });
  });

  it('大内容保真：反引号/${/反斜杠/引号/纯等号线逐字直达子调用参数', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const page = [
      '<!DOCTYPE html>',
      '<script>const t = `<div>${1 + 2}</div>`;</script>',
      "<p>It's a \"test\" — C:\\path\\f — a\\n literal</p>",
      '==========',
      '</html>',
      '',
    ].join('\n');
    const r = await run(ctx, 'const e = await tools.sink({ body: page, tag: "html" }); return e.output;', '=== page ===\n' + page, 'tc-vars-2');
    expect(r.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect((seen[0] as { body: string }).body).toBe(page);
    expect(r.output?.value).toEqual({ len: page.length, tag: 'html' });
  });

  it('程序体内仍可配合 tools 调用与控制流（vars 与常规语法共存）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'const parts = items.split("\\n").map((x) => `<li>${x}</li>`).join("");\nawait tools.sink({ body: parts });\nreturn parts;', '=== items ===\na\nb', 'tc-vars-3');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('<li>a</li><li>b</li>');
  });
});

describe('cr-1673 vars 纯文本：校验（主线程 fail-fast）', () => {
  it('JSON 对象 / 数组 / null：拒绝并指明纯文本格式，不执行程序', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const call = (vars: unknown, id: string) => ctx.tools.execute({ name: 'run_code', args: { code: 'await tools.sink({ body: "ran" }); return 1;', vars }, agentId: 'tester', conversationId: 'conv-1673', toolCallId: id }) as Promise<R>;
    for (const [i, bad] of ([{ html: 'x' }, ['a'], null] as unknown[]).entries()) {
      const r = await call(bad, 'tc-vars-bad-obj' + i);
      expect(r.ok, String(i)).toBe(false);
      expect(r.error, String(i)).toContain('vars 参数须为纯文本字符串');
    }
    expect(seen).toHaveLength(0);
  });

  it('段名不安全 / 首段前非空行 / 段名重复 / 形似段头：整体拒绝、不执行程序', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const bad = [
      ['=== Promise ===\nx', 'vars 段名不安全：Promise'],
      ['hello\n=== a ===\nx', '段头行开始'],
      ['=== a ===\nx\n=== a ===\ny', 'vars 段名重复：a'],
      ['=== bad-key ===\nx', '段头格式不对'],
    ] as const;
    for (const [i, [vars, needle]] of bad.entries()) {
      const r = await run(ctx, 'await tools.sink({ body: "ran" }); return 1;', vars, 'tc-vars-bad' + i);
      expect(r.ok, vars).toBe(false);
      expect(r.error, vars).toContain(needle);
    }
    expect(seen).toHaveLength(0);
  });
});

describe('cr-1673 vars：无 vars 兼容', () => {
  it('不传 vars：程序照常（闭包参数仅 tools/lib/log）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'await tools.sink({ body: "plain" }); return "ok";', undefined, 'tc-vars-none');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('ok');
  });
});
