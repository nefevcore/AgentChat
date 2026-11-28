// ============================================================
// cr-1384：工具执行面 per-call timeout（同壳化 D 批）
// ——超时 race 不依赖工具体自查 signal；挂起交互类恒豁免
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from '../src/index.ts';
import { TOOL_TIMEOUT_DEFAULT_MS } from '../src/service.ts';

let fibers: Fiber[] = [];
afterEach(async () => { for (const f of [...fibers].reverse()) { if (f.uid !== null) await f.dispose(); } fibers = []; });

async function boot(): Promise<Context> {
  const ctx = new Context();
  fibers.push(ctx.plugin(toolsRow as never, undefined as never));
  await fibers.at(-1);
  return ctx;
}

describe('cr-1384 工具执行超时', () => {
  it('超时：不检查 signal 的挂起工具被打断，返回失败而非卡死', async () => {
    const ctx = await boot();
    ctx.tools.register({
      name: 'hang', timeoutMs: 50,
      async execute() { await new Promise((r) => setTimeout(r, 10_000)); return { ok: true }; },
    });
    const started = Date.now();
    const out = await ctx.tools.execute({ name: 'hang' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('超时');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('取消：超时 abort 内部 signal，尊重 signal 的工具优雅中止', async () => {
    const ctx = await boot();
    let sawAbort = false;
    ctx.tools.register({
      name: 'abortable', timeoutMs: 50,
      async execute(_args, call) {
        await new Promise<void>((resolve) => {
          call.signal?.addEventListener('abort', () => { sawAbort = true; resolve(); }, { once: true });
        });
        return { ok: false, error: 'aborted' };
      },
    });
    const out = await ctx.tools.execute({ name: 'abortable' });
    expect(sawAbort).toBe(true);
    expect(out.ok).toBe(false);
  });

  it('timeoutMs: 0 = 不限（长时工具自管）', async () => {
    const ctx = await boot();
    ctx.tools.register({
      name: 'slow', timeoutMs: 0,
      async execute() { await new Promise((r) => setTimeout(r, 300)); return { ok: true, output: 'done' }; },
    });
    const out = await ctx.tools.execute({ name: 'slow' });
    expect(out.ok).toBe(true);
    expect(out.output).toBe('done');
  });

  it('挂起交互类恒豁免：requiresInteraction 工具不受超时管', async () => {
    const ctx = await boot();
    ctx.tools.register({
      name: 'ask', requiresInteraction: true, timeoutMs: 50,
      async execute() { await new Promise((r) => setTimeout(r, 300)); return { ok: true, output: 'answered' }; },
    });
    const out = await ctx.tools.execute({ name: 'ask' });
    expect(out.ok).toBe(true);
    expect(out.output).toBe('answered');
  });

  it('调用方 signal 中止同样传导到工具体（loop abort 路径不回归）', async () => {
    const ctx = await boot();
    let sawAbort = false;
    ctx.tools.register({
      name: 'outer', timeoutMs: 0,
      async execute(_args, call) {
        await new Promise<void>((resolve) => {
          call.signal?.addEventListener('abort', () => { sawAbort = true; resolve(); }, { once: true });
          setTimeout(resolve, 2000); // 兜底防挂
        });
        return { ok: false, error: 'aborted' };
      },
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error('outer')), 30);
    const out = await ctx.tools.execute({ name: 'outer', signal: ac.signal });
    expect(sawAbort).toBe(true);
    expect(out.ok).toBe(false);
  });

  it('缺省上限是 120s（常量导出面）', () => {
    expect(TOOL_TIMEOUT_DEFAULT_MS).toBe(120_000);
  });
});
