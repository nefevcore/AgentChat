// ============================================================
// ac-run-code 测试：cr-1651 归一化误伤根治 + 错误带位置
// · 词法失步形态（正则含 * / 除法）合法程序零破坏（真实 worker 跑通）
// · 键名尾随引号笔误归一救活
// · 擦除失败 / 运行时错误附「程序第 N 行〔第 M 列〕」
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
async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) fibers.push(await ctx.plugin(row as any));
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      c.tools.register({ name: 'echo', description: '回声', parameters: { type: 'object', properties: { text: { type: 'string' } } }, execute: (args) => ({ ok: true, output: { echoed: String(args.text ?? '') } }) });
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
const run = (ctx: Context, code: string, id: string) => ctx.tools.execute({ name: 'run_code', args: { code }, agentId: 'tester', conversationId: 'conv-1651', toolCallId: id }) as Promise<R>;

describe('cr-1651 词法失步形态：合法程序零破坏', () => {
  it('同行正则 + 含 / 字符串 + 除法（账本事故形态）跑通', async () => {
    const { ctx } = await boot();
    const code = [
      'const p = (x) => x.replace(/ab.*$/, "").replace(/cd/, "e/f") + " :: " + x.name;',
      'const pts = [{ c: 3, s: 4 }, { c: 1, s: 2 }];',
      'const ratios = pts.map((pt) => (pt.c / pt.s).toFixed(2)).join(" / ");',
      'const e = await tools.echo({ text: ratios });',
      "return { p: p('n'), echoed: e.output?.echoed, q: \"u/v\" };",
    ].join('\n');
    const r = await run(ctx, code, 'tc-ok');
    expect(r.ok).toBe(true);
    expect((r.output?.value as { echoed?: string }).echoed).toBe('0.75 / 0.50');
  });
});

describe('cr-1651 键名尾随引号归一', () => {
  it('{ offset": 1 } 笔误救活', async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'const a = { offset": 1, limit: 2 };\nreturn a;', 'tc-keyq');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ offset: 1, limit: 2 });
  });
});

describe('cr-1651 错误带位置', () => {
  it('擦除失败（第 3 行模板串内嵌反引号）附「程序第 3 行」+ 定向提示', async () => {
    const { ctx } = await boot();
    const bad = 'const a = 1;\nconst b = 2;\nconst c = `line with ` inner tick`;';
    const r = await run(ctx, bad, 'tc-strip');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('类型擦除失败');
    expect(r.error).toMatch(/〔位置：程序第 3 行〕/);
    expect(r.error).toContain('模板串内嵌反引号');
  });
  it('V8 编译错（擦除能过、V8 拒绝：重复声明）附位置', async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'const a = 1;\nconst a = 2;\nreturn a;', 'tc-v8');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already been declared/);
    // V8 的重复声明帧指向首次声明处（第 1 行）
    expect(r.error).toMatch(/〔位置：程序第 1 行 第 \d+ 列〕const a = 1;/);
  });
  it('运行时 TypeError 附「程序第 N 行 第 M 列」', async () => {
    const { ctx } = await boot();
    const code = 'const [a, b, c] = [1, 2];\nconst o = c.output;\nreturn o;';
    const r = await run(ctx, code, 'tc-rt');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Cannot read properties of undefined/);
    expect(r.error).toMatch(/〔位置：程序第 2 行 第 \d+ 列〕const o = c\.output;/);
  });
  it('Windows 路径反斜杠未双写（转义序列错误）附定向提示 + 行列', async () => {
    const { ctx } = await boot();
    // \x / \u 后非 hex 才炸（\U \f 等是合法非转义/转义，不炸）——两种炸法都给定向提示
    for (const [id, code] of [['tc-esc1', 'const root = "C:\\Users\\x";'], ['tc-esc2', 'const root = "C:\\utils";']] as const) {
      const r = await run(ctx, code, id);
      expect(r.ok).toBe(false);
      expect(r.error).toContain('Windows 路径');
      expect(r.error).toMatch(/〔位置：程序第 1 行 第 \d+ 列〕/);
    }
  });
});
