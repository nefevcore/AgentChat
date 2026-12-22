// ============================================================
// ac-tools 测试：cr-1819 执行入口报错即文档（help 工具本体 cr-1934 迁 ac-help）
// · execute 入口：缺 required / enum 错值 / 未知键 → ok:false 内联用法全文；
//   before-execute 不进（权限门不弹卡）、after-execute 照 emit（账本不断链）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from '../src/index';

const booted: { fibers: Fiber[] }[] = [];
async function boot() {
  const ctx = new Context();
  const root = ctx.plugin(toolsRow);
  await root;
  booted.push({ fibers: [root] });
  return ctx;
}
afterEach(async () => {
  for (const { fibers } of booted.splice(0)) for (const f of fibers) if (f.uid !== null) await f.dispose();
});

const ECHO = {
  name: 'echo',
  description: '回显文本。',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: '要回显的文本' }, fill: { type: 'boolean', description: '是否补空格' } },
    required: ['text'],
    additionalProperties: false,
  },
  execute: (args: Record<string, unknown>) => ({ ok: true, output: String(args.text ?? '') }),
};

describe('cr-1819 执行入口报错即文档', () => {
  it('缺 required → ok:false 内联用法全文；before-execute 不进、after-execute 照 emit', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    const before: string[] = [];
    const after: Array<[string, boolean]> = [];
    ctx.on('tool/before-execute', (e, next) => { before.push(e.call.name); return next(); });
    ctx.on('tool/after-execute', (call, result) => after.push([call.name, result.ok]));
    const r = await ctx.tools.execute({ name: 'echo', args: { fill: true } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('工具 "echo" 缺必填参数 text');
    expect(r.error).toContain('echo 用法全文：');
    expect(r.error).toContain('## echo');
    expect(r.error).toContain('- text★: string');
    expect(before).toEqual([]);
    expect(after).toEqual([['echo', false]]);
  });
  it('enum 错值 / additionalProperties:false 未知键 → 内联全文；合法调用与开放 schema 不受影响', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register({ name: 'wild', parameters: { type: 'object', properties: { x: { type: 'string' } } }, execute: (a: Record<string, unknown>) => ({ ok: true, output: a }) });
    ctx.tools.register({ name: 'pick', parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['a', 'b'] } } }, execute: () => ({ ok: true }) });
    const bad = await ctx.tools.execute({ name: 'echo', args: { text: 'x', junk: 1 } });
    expect(bad.error).toContain('无参数 junk');
    expect(bad.error).toContain('用法全文');
    const enumBad = await ctx.tools.execute({ name: 'pick', args: { mode: 'c' } });
    expect(enumBad.error).toContain('mode="c"');
    expect(enumBad.error).toContain('"a" | "b"');
    expect((await ctx.tools.execute({ name: 'echo', args: { text: 'ok' } })).output).toBe('ok');
    expect((await ctx.tools.execute({ name: 'wild', args: { x: 'x', extra: 1 } })).ok).toBe(true);
    expect((await ctx.tools.execute({ name: 'pick', args: {} })).ok).toBe(true);
  });
  it('summary 超限只 warn 不抛；注册照常；骨架零工具面（cr-1934：help 不再自注册）', async () => {
    const ctx = await boot();
    ctx.tools.register({ name: 'longsum', summary: 'x'.repeat(120), execute: () => ({ ok: true }) });
    expect(ctx.tools.has('longsum')).toBe(true);
    expect(ctx.tools.get('longsum')?.summary).toHaveLength(120);
    expect(ctx.tools.has('help')).toBe(false);
  });
});
