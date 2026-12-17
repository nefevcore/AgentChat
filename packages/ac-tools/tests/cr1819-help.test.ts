// ============================================================
// ac-tools 测试：cr-1819 按需披露——help 工具 + 执行入口报错即文档
// · help 三形态：目录 / 全文（schema + 契约 help）/ 未知名最近名
// · 可见面 = call.face（不泄露被收窄 / 模式入口工具）；缺席 = 注册面减模式入口
// · execute 入口：缺 required / enum 错值 / 未知键 → ok:false 内联用法全文；
//   before-execute 不进（权限门不弹卡）、after-execute 照 emit（账本不断链）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from '../src/index';

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot() {
  const ctx = new Context();
  const root = ctx.plugin(toolsRow);
  await root;
  booted.push({ ctx, fibers: [root] });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of fibers) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

const ECHO = {
  name: 'echo',
  description: '回显文本。第二句起是用法细节——模型常驻面只留首句，全文经 help 取；fill 决定是否在两侧补空格；多行文本原样返回不做归一；空串合法但不等于缺参；这些细节合起来超过摘要上限，派生摘要应切回首句。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本；多行原样返回' },
      fill: { type: 'boolean', description: '是否补空格' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  help: () => '示例：echo({ text: "hi" })\n踩坑：text 为空串也合法（不等于缺参）。',
  execute: (args: Record<string, unknown>) => ({ ok: true, output: String(args.text ?? '') }),
};

const MODE_ENTRY = {
  name: 'run_code_like',
  description: '模式入口工具',
  discover: () => true,
  execute: () => ({ ok: true }),
};

describe('cr-1819 help 工具', () => {
  it('骨架行自注册：owner = ac-tools，恒在注册面', async () => {
    const ctx = await boot();
    const own = ctx.tools.getWithOwner('help');
    expect(own?.owner).toBe('ac-tools');
    expect(own?.discover).toBeUndefined(); // 不挂 discover：不当模式入口
    expect(ctx.tools.listWithOwner().map((t) => t.name)).toEqual(['help']);
  });

  it('目录态（无参）：无 face = 注册面减模式入口；摘要与模型面同派生口径', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const r = await ctx.tools.execute({ name: 'help', args: {} });
    expect(r.ok).toBe(true);
    const out = r.output as { count: number; tools: Array<{ name: string; summary: string }> };
    expect(out.tools.map((t) => t.name)).toEqual(['echo', 'help']); // 字典序；模式入口排除
    expect(out.tools[0].summary).toBe('回显文本');
    expect(out.tools[1].summary).toMatch(/按需取指定工具/);
  });

  it('全文态（names）：description 全文 + 参数表（★ / 类型 / 描述全文）+ 契约 help()；face 收窄不泄露', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const r = await ctx.tools.execute({ name: 'help', args: { names: ['echo'] }, face: ['echo'] });
    expect(r.ok).toBe(true);
    const docs = (r.output as { docs: string }).docs;
    expect(docs).toContain('## echo');
    expect(docs).toContain('回显文本。第二句起是用法细节');
    expect(docs).toContain('派生摘要应切回首句');
    expect(docs).toContain('- text★: string —— 要回显的文本；多行原样返回');
    expect(docs).toContain('- fill: boolean —— 是否补空格');
    expect(docs).toContain('示例：echo({ text: "hi" })');
    // face 只含 echo：模式入口工具即便注册在面也不可取
    const r2 = await ctx.tools.execute({ name: 'help', args: { names: ['run_code_like'] }, face: ['echo'] });
    expect(r2.ok).toBe(false);
    expect(JSON.stringify(r2.output)).toContain('unknown');
    // 无 face 时注册面减模式入口：同样不给
    const r3 = await ctx.tools.execute({ name: 'help', args: { names: ['run_code_like'] } });
    expect(r3.ok).toBe(false);
  });

  it('未知名：最近名建议（同 validateInvoke 闸）；超量部分 skipped', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    const r = await ctx.tools.execute({ name: 'help', args: { names: ['ecoh'] } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.output)).toContain('最近名：echo');
    const many = Array.from({ length: 10 }, () => 'echo');
    const r2 = await ctx.tools.execute({ name: 'help', args: { names: many } });
    const out = r2.output as { skipped: string[]; docs: string };
    expect(out.skipped).toHaveLength(2);
    expect(out.docs.match(/## echo/g)).toHaveLength(8);
  });
});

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
    expect(before).toEqual([]); // 权限门 waterfall 未进
    expect(after).toEqual([['echo', false]]); // 终值行不断链
    // 工具体未执行（无 ok:true 事件）
    expect(after.every(([, ok]) => ok === false)).toBe(true);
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
    expect((await ctx.tools.execute({ name: 'pick', args: {} })).ok).toBe(true); // enum 非必填：缺省放行
  });

  it('summary 超限只 warn 不抛；注册照常', async () => {
    const ctx = await boot();
    ctx.tools.register({ name: 'longsum', summary: 'x'.repeat(120), execute: () => ({ ok: true }) });
    expect(ctx.tools.has('longsum')).toBe(true);
    expect(ctx.tools.get('longsum')?.summary).toHaveLength(120);
  });
});
