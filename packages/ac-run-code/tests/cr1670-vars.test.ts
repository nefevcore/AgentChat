// ============================================================
// ac-run-code 测试：cr-1670 vars 常量入参 → cr-2019 载体定稿 Record<string,string>（回归锁）
// · 键名注入：程序体按名引用、零字面量；值恒为字符串（cr-1670 的任意 JSON 值收窄为
//   string；cr-1673 的纯文本段格式撤销——那是对类型收窄的误读）
// · 大内容保真：反引号 / ${ / 反斜杠 / 引号 逐字直达子调用参数（不进字符串字面量）
// · 校验（主线程 fail-fast）：非对象 vars（含 cr-1673 段头文本）/ 键名不安全 / 值非字符串
//   ——整体拒绝、不执行程序，不静默丢键
// · 无 vars 时行为不变（闭包参数路径不受影响）
// · cr-2029：vars 对象本身注入作用域（闭包第三参）——vars.<键> ≡ 裸名、vars[name] 动态取值；
//   只读（写入抛错；未知键按 JS 常规 undefined——抛错型 get 会误伤 JSON.stringify / String 的属性探测）；
//   键名 vars 禁用（与 tools/lib 同槽互斥）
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
const run = (ctx: Context, code: string, vars: unknown, id: string) =>
  ctx.tools.execute({ name: 'run_code', args: vars === undefined ? { code } : { code, vars }, agentId: 'tester', conversationId: 'conv-2019', toolCallId: id }) as Promise<R>;

describe('cr-2019 vars 对象：键名注入', () => {
  it('多键按名可达、零字面量；值恒为字符串（结构化数据由程序 JSON.parse）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const vars = { page: '<p>hi</p>', cfg: '{"rows":[{"id":1,"label":"a\\"b"}]}', n: '21' };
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
    const r = await run(ctx, 'const e = await tools.sink({ body: page, tag: "html" }); return e.output;', { page }, 'tc-vars-2');
    expect(r.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect((seen[0] as { body: string }).body).toBe(page);
    expect(r.output?.value).toEqual({ len: page.length, tag: 'html' });
  });

  it('程序体内仍可配合 tools 调用与控制流（vars 与常规语法共存）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'const parts = items.split("\\n").map((x) => `<li>${x}</li>`).join("");\nawait tools.sink({ body: parts });\nreturn parts;', { items: 'a\nb' }, 'tc-vars-3');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('<li>a</li><li>b</li>');
  });
});

describe('cr-2019 vars 对象：校验（主线程 fail-fast）', () => {
  it('非对象（cr-1673 段头文本 / 字符串 / 数组 / null）：拒绝并指明对象格式，不执行程序', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    for (const [i, bad] of (['=== page ===\n<p>x</p>', 'hello', ['a'], null] as unknown[]).entries()) {
      const r = await run(ctx, 'await tools.sink({ body: "ran" }); return 1;', bad, 'tc-vars-bad-obj' + i);
      expect(r.ok, String(i)).toBe(false);
      expect(r.error, String(i)).toContain('vars 参数须为 JSON 对象');
    }
    expect(seen).toHaveLength(0);
  });

  it('键名不安全 / 值非字符串：整体拒绝、不执行程序', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const bad = [
      [{ Promise: 'x' }, 'vars 键名不安全：Promise'],
      [{ n: 21 }, 'vars 值须为字符串：n'],
      [{ cfg: { a: 1 } }, 'vars 值须为字符串：cfg'],
      [{ list: ['a'] }, 'vars 值须为字符串：list'],
    ] as const;
    for (const [i, [vars, needle]] of bad.entries()) {
      const r = await run(ctx, 'await tools.sink({ body: "ran" }); return 1;', vars, 'tc-vars-bad' + i);
      expect(r.ok, needle).toBe(false);
      expect(r.error, needle).toContain(needle);
    }
    expect(seen).toHaveLength(0);
  });
});

describe('cr-2019 vars：无 vars 兼容', () => {
  it('不传 vars：程序照常（闭包参数 tools/lib/vars——vars 为空对象）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'await tools.sink({ body: "plain" }); return "ok";', undefined, 'tc-vars-none');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe('ok');
  });
});

describe('cr-2029 vars 作用域对象：vars.<键> ≡ 裸名', () => {
  it('点取 / 按名动态取值 / Object.keys / JSON 序列化——与裸名同源', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const code = [
      'const k = "page";',
      'const r = await tools.sink({ body: vars[k], tag: vars.cfg });',
      'return { got: r.output?.tag, same: page === vars.page, keys: Object.keys(vars), json: JSON.stringify(vars) === JSON.stringify({ page, cfg }), str: String(vars), u: typeof vars.typo };',
    ].join('\n');
    const r = await run(ctx, code, { page: '<p>hi</p>', cfg: '{"a":1}' }, 'tc-vars-scope-1');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ got: '{"a":1}', same: true, keys: ['page', 'cfg'], json: true, str: '[object Object]', u: 'undefined' });
  });

  it('未知键：按 JS 常规得 undefined（不做抛错型 get——JSON.stringify / String 的属性探测不被误伤；拼错键名由子调用参数校验兜底）', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'return { t: typeof vars.typo, has: "typo" in vars };', { page: 'x' }, 'tc-vars-scope-2');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ t: 'undefined', has: false });
  });

  it('写入：只读报错', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'vars.page = "y"; return 1;', { page: 'x' }, 'tc-vars-scope-3');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('只读');
  });

  it('键名 vars：主线程拒绝（与 tools/lib 同槽互斥），不执行程序', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'await tools.sink({ body: "ran" }); return 1;', { vars: 'x' }, 'tc-vars-scope-4');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('vars 键名不安全：vars');
    expect(seen).toHaveLength(0);
  });

  it('无 vars 时取键：undefined（不 ReferenceError），vars 为空对象', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await run(ctx, 'return { t: typeof vars, x: typeof vars.x, n: Object.keys(vars).length };', undefined, 'tc-vars-scope-5');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ t: 'object', x: 'undefined', n: 0 });
  });
});