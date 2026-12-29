// ============================================================
// run_code SDK 投影渐进披露——tools.help 按需取用法全文（真实 worker）
//   · tools.help(name) 同步返回全文（描述 + @param + 签名）：不过桥、不计子调用
//   · 未知名回最近名建议（可修错误）
//   · 报错即文档：缺必填参数的子调用错误自带该工具用法全文
//   · PTC_SDK 段为索引形态：help 声明 + 摘要 + 签名，不带 @param
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as diRow from 'ac-durable-interaction';
import { compactParameters } from 'ac-run-code-core';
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
        name: 'browser', description: '操作浏览器（CDP 直连）。\nopen 打开页面。',
        parameters: {
          type: 'object',
          properties: { action: { type: 'string', enum: ['open', 'read'], description: '动作：open/read' }, url: { type: 'string' } },
          required: ['action'],
        },
        execute: () => ({ ok: true }),
      });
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

type R = { ok: boolean; error?: string; output?: { value?: unknown; summary?: { calls?: number } } };
const run = (ctx: Context, code: string, id: string) => ctx.tools.execute({ name: 'run_code', args: { code }, agentId: 'tester', conversationId: 'conv-1801', toolCallId: id }) as Promise<R>;

describe('tools.help 按需披露', () => {
  it('tools.help(name) 同步返回用法全文（描述 + @param + 签名）；不计子调用', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'const doc = tools.help("browser"); const e = await tools.echo({ text: "x" }); return { doc, echoed: e.output?.echoed };', 'tc-1801a');
    expect(r.ok).toBe(true);
    const v = r.output?.value as { doc?: string; echoed?: string };
    expect(v.doc).toContain('操作浏览器（CDP 直连）。');
    expect(v.doc).toContain('open 打开页面。');
    expect(v.doc).toContain('@param action - 动作：open/read');
    expect(v.doc).toContain('browser(args: { action: "open" | "read"; url?: string; }): Promise<ToolResult>;');
    expect(v.echoed).toBe('x');
    expect(r.output?.summary?.calls).toBe(1); // help 不过桥：子调用只有 echo 一次
  });

  it('tools.help 未知名：可修错误 + 最近名建议；await 一个字符串也无害', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'const a = await tools.help("browsr"); const b = tools.help("nope"); return { a, b };', 'tc-1801b');
    expect(r.ok).toBe(true);
    const v = r.output?.value as { a?: string; b?: string };
    // 未知名文案与注册 help 同形（名（最近名：x））；超阈无建议 = 裸名、不误导
    expect(v.a).toBe('未知工具：browsr（最近名：browser）');
    expect(v.b).toBe('未知工具：nope');
    expect(r.output?.summary?.calls).toBe(0);
  });

  it('tools.help 数组 = 多名同取（空行连接、同上限 8）；超量部分跳过点名', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const many = JSON.stringify(Array.from({ length: 10 }, () => 'browser'));
    const r = await run(ctx, `const one = tools.help(['browser']); const echo = tools.help('echo'); const two = tools.help(['browser', 'echo']); const many = tools.help(${many}); return { one, echo, two, many };`, 'tc-1980a');
    const v = r.output?.value as { one: string; echo: string; two: string; many: string };
    // 多名 = 单名全文按入参序以空行连接（与注册 help 的 docs 字段同拼法）
    expect(v.two).toBe([v.one, v.echo].join('\n\n'));
    expect(v.many.match(/操作浏览器（CDP 直连）。/g)).toHaveLength(8);
    expect(v.many).toContain('一次最多 8 个，已跳过：browser');
  });

  it('报错即文档：缺必填参数的子调用错误自带该工具用法全文', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, 'const a = await tools.browser({ url: "x" }); return { err: a.error };', 'tc-1801c');
    expect(r.ok).toBe(true);
    const err = (r.output?.value as { err?: string }).err ?? '';
    expect(err).toContain('缺必填参数 action');
    expect(err).toContain('browser 用法全文：');
    expect(err).toContain('@param action');
  });

  it('声明式延迟面（cr-2182）：deferred 工具不进 SDK 索引、面包屑列名；tools.help 照常有全文；tools.<name> 直调照常执行（校验面仍含）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    ctx.tools.register({ name: 'computer', deferred: true, description: '操作电脑桌面。', parameters: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }, execute: (args) => ({ ok: true, output: { did: args.action } }) });
    const text = ctx.agentLoop.sectionText('PTC_SDK', { tools: ['run_code'], agent: 'tester', conversationId: 'conv-1801' } as never);
    expect(text).not.toMatch(/^  computer\(/m);
    expect(text).toContain('延迟面（已授权、不在上方索引——按名可达）：computer');
    expect(text).toContain('/** 操作浏览器（CDP 直连）。 open 打开页面。 */'); // 常驻条目照旧
    const r = await run(ctx, 'const doc = tools.help("computer"); const c = await tools.computer({ action: "screenshot" }); return { doc, did: c.output?.did };', 'tc-2182a');
    expect(r.ok).toBe(true);
    const v = r.output?.value as { doc?: string; did?: string };
    expect(v.doc).toContain('操作电脑桌面。');
    expect(v.did).toBe('screenshot');
  });

  it('PTC_SDK 段为索引形态：help 声明 + 摘要 + 签名，不带 @param', async () => {
    const { ctx } = await boot();
    const text = ctx.agentLoop.sectionText('PTC_SDK', { tools: ['run_code'], agent: 'tester', conversationId: 'conv-1801' } as never);
    expect(text).toContain('# run_code 工具 SDK（程序化模式）');
    expect(text).toContain('help(name?: string | string[]): string;');
    // 摘要 = 短描述整体（软换行归一空格）
    expect(text).toContain('/** 操作浏览器（CDP 直连）。 open 打开页面。 */');
    expect(text).toContain('browser(args: { action: "open" | "read"; url?: string; }): Promise<ToolResult>;');
    expect(text).not.toContain('@param');
    // 非程序化请求面（常规工具直调）不注入
    expect(ctx.agentLoop.sectionText('PTC_SDK', { tools: ['run_code', 'echo'], agent: 'tester', conversationId: 'conv-1801' } as never)).toBe('');
    // 代码块内不嵌书写纪律（纪律独立成 GUIDELINES_PTC 段）
    expect(text).not.toContain('程序化纪律：');
    expect(text.endsWith('```')).toBe(true);
  });

  it('GUIDELINES_PTC 段：与 PTC_SDK 同门控（程序化互斥形态才出）、只含 run_code 自有纪律、不含跨工具纪律', async () => {
    const { ctx } = await boot();
    const text = ctx.agentLoop.sectionText('GUIDELINES_PTC', { tools: ['run_code'], agent: 'tester', conversationId: 'conv-1801' } as never);
    expect(text.startsWith('程序化纪律：')).toBe(true);
    // 自有语义：并行/串行、help 披露、return/console、解包、vars、lib
    for (const needle of ['Promise.all 并行', 'tools.help(\'name\')', 'console.log', 'r.output?.xxx', 'vars 是 JSON 对象', 'lib.define', 'status === "injected"', '成功也可以无 output']) expect(text).toContain(needle);    // 跨工具纪律已归各 GUIDELINES_* 段（FS / SHELL / JOBS / SUBAGENT）——不复写
    for (const gone of ['old_string 从 read 输出', '退出码非 0', 'spawn_subagent', '转后台 job 继续执行']) expect(text).not.toContain(gone);
    expect(ctx.agentLoop.sectionText('GUIDELINES_PTC', { tools: ['run_code', 'echo'], agent: 'tester', conversationId: 'conv-1801' } as never)).toBe('');
    expect(ctx.agentLoop.sectionText('GUIDELINES_PTC', { tools: ['echo'], agent: 'tester', conversationId: 'conv-1801' } as never)).toBe('');
  });

  it('run_code 模型面：summary 含 vars 触发；vars 参数描述经 compactParameters 原文不变（首分句不截断，cr-2132）', async () => {
    const { ctx } = await boot();
    const def = ctx.tools.get('run_code')!;
    expect(def.summary).toContain('vars');
    // 模型面参数描述 = 注册面经 compactParameters（首分句 ≤PARAM_DESC_MAX）。锁「投影后逐字
    // 不变」而非长度 ≤80：上限调小时长度断言仍绿而模型面已截（cr-2138）
    const varsDesc = (p: Record<string, unknown>) => (p.properties as Record<string, { description?: string }>).vars.description;
    const projected = varsDesc(compactParameters(def.parameters!));
    expect(projected).toBe(varsDesc(def.parameters!));
    expect(projected).toContain('大段内容');
    expect(projected).toContain('JSON 对象');
  });
});

