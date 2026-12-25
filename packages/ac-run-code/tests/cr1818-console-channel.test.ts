// ============================================================
// ac-run-code 测试：cr-1818 输出通道 log → console（真实 worker 端到端）
// · 根因回归锁：顶层 const log = 子调用结果（账本高频形态）不再遮蔽输出通道
// · 旧写法 log(...) → ReferenceError + 定向提示（hintRuntime）
// · 复合返回协议不变：无 return 值时 console 条目按序合成 value（valueVia='logs'）
// · return 优先、有 return 时 console 条目不回流（带一行丢弃提示 consoleDropped，cr-2018）；失败时末 3 条并入 error
// · console.table 出 Markdown 表；console 可被解构使用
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
      c.tools.register({
        name: 'gitlog', description: '回声', parameters: { type: 'object', properties: {} },
        execute: () => ({ ok: true, output: { output: 'abc123 fix: x\nabc124 feat: y' } }),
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
type R = { ok: boolean; error?: string; output?: { value?: unknown; valueVia?: string; consoleDropped?: string } };
let seq = 0;
const run = (ctx: Context, code: string) =>
  ctx.tools.execute({ name: 'run_code', args: { code }, agentId: 'tester', conversationId: 'conv-1818', toolCallId: `tc-1818-${++seq}` }) as Promise<R>;

describe('cr-1818 输出通道 console', () => {
  it('根因回归：顶层 const log = 子调用结果后 console.log 照常（账本事故形态）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, [
      'const [st, log] = await Promise.all([tools.gitlog({}), tools.gitlog({})]);',
      'console.log("=== status ===");',
      'console.log(st.output?.output);',
      'console.log("=== log ===\\n" + (log.output?.output ?? log.error));',
    ].join('\n'));
    expect(r.ok).toBe(true);
    expect(r.output?.valueVia).toBe('logs');
    expect(r.output?.value).toBe('=== status ===\nabc123 fix: x\nabc124 feat: y\n=== log ===\nabc123 fix: x\nabc124 feat: y');
  });

  it('旧写法 log(...) → ReferenceError 附定向提示；失败时已有 console 条目并入 error', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'console.log("step 1 done");\nlog("old style");');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('log is not defined');
    expect(r.error).toContain('console.log');
    expect(r.error).toContain('cr-1818');
    expect(r.error).toContain('〔程序内 console（末 1 条）〕\nstep 1 done');
  });

  it('return 优先：有 return 值时 console 条目不回流——带一行丢弃提示；无 console 的 return 不带该字段（cr-2018）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'console.log("side channel");\nconsole.log("second");\nreturn { v: 1 };');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ v: 1 });
    expect(r.output?.valueVia).toBe('return');
    expect(r.output?.consoleDropped).toBe('…[return 有值：console 条目 2 条未回流（结论出口二选一——console 只在无 return 值时合成返回）]');
    const r2 = await run(ctx, 'return { v: 2 };');
    expect(r2.ok).toBe(true);
    expect(r2.output).not.toHaveProperty('consoleDropped');
  });

  it('多参 / 占位符 / table Markdown / 解构 console', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, [
      'const { log } = console;',
      'log("a", 1, { b: [1, 2] });',
      'console.log("%s=%d", "k", 3);',
      'console.table([{ id: 1, ok: true }, { id: 2, ok: false }]);',
      'console.warn("careful");',
    ].join('\n'));
    expect(r.ok).toBe(true);
    expect(r.output?.value).toBe([
      'a 1 { b: [ 1, 2 ] }',
      'k=3',
      '| id | ok |\n|---|---|\n| 1 | true |\n| 2 | false |',
      '[warn] careful',
    ].join('\n'));
  });

  it('console 不是闭包参数：typeof log === "undefined"', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'return { logType: typeof log, hasConsole: typeof console.log };');
    expect(r.ok).toBe(true);
    expect(r.output?.value).toEqual({ logType: 'undefined', hasConsole: 'function' });
  });
});

