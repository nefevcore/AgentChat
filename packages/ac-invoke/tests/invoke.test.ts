
// ============================================================
// ac-invoke 测试：cr-1951 渐进暴露轴——invoke 工具行
// · owner = ac-invoke；注册名 = ac-agents INVOKE_NAME（拆分与注册同源）；discover tc-base only
// · 可达集 = call.deferred：常驻面工具拒绝并指路直接调；未知名最近名建议；空延迟面如实告知
// · 身份 / 契约 meta / 面上下文原样继承宿主调用（载体守卫读 call.meta 可达）；submit 冒泡并先盖子调用名
// · 内层按宿主桥接子调用落账（runCodeSubcall 标记 + <宿主id>#1）；参数形状错误报错即文档
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as invokeRow from '../src/index';
import { INVOKE_NAME } from 'ac-agents';
import type { ToolCall, ToolResult } from 'ac-tools';

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, invokeRow]) {
    const f = ctx.plugin(row as never, undefined as never);
    await f;
    fibers.push(f);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

afterEach(async () => {
  seen.length = 0;
  for (const { fibers } of booted.splice(0)) {
    for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  }
});

const seen: ToolCall[] = [];
const DIGEST = {
  name: 'session_digest',
  discover: (f: { meta?: Record<string, unknown> }) => (f.meta?.deliverable as { via?: string } | undefined)?.via === 'session_digest',
  description: '归档整理轮提交载体。text = 总结全文；超长拒收并要求重写；这些细节模型常驻面不写、全文经 help 取。',
  parameters: { type: 'object', properties: { text: { type: 'string', description: '总结全文' } }, required: ['text'], additionalProperties: false },
  execute: (args: Record<string, unknown>, call: ToolCall): ToolResult => {
    seen.push(call);
    if ((call.meta?.deliverable as { via?: string } | undefined)?.via !== 'session_digest') return { ok: false, error: 'session_digest 仅在归档整理轮可用' };
    return { ok: true, submit: { result: String(args.text), status: 'completed' } };
  },
};
const ECHO = {
  name: 'echo',
  description: '回显文本',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  execute: (args: Record<string, unknown>) => ({ ok: true, output: String(args.text ?? '') }),
};
const REVIEW_META = { origin: 'archive', deliverable: { kind: 'summary', via: 'session_digest', stop: true } };
const FACE = ['echo', 'help', 'invoke'];

describe('cr-1951 invoke 工具行', () => {
  it('能力行：owner = ac-invoke；注册名 = INVOKE_NAME；discover tc-base only（tc-programmatic 由 SDK 桥覆盖）', async () => {
    const ctx = await boot();
    const own = ctx.tools.getWithOwner(INVOKE_NAME);
    expect(own?.owner).toBe('ac-invoke');
    expect(own?.name).toBe('invoke');
    expect(own!.discover!({ toolMode: 'tc-base' })).toBe(true);
    expect(own!.discover!({ toolMode: 'tc-programmatic' })).toBe(false);
    expect(own!.discover!({ toolMode: 'tc-none' })).toBe(false);
    expect(own?.modeEntry).toBeUndefined(); // 是延迟面的通道不是模式入口
    expect(own?.timeoutMs).toBe(0); // 内层按被调工具自身 timeoutMs 计
  });

  it('按名调用延迟面工具：身份 / 因果链 / 契约 meta / 面上下文原样继承（载体守卫读 call.meta 可达）；submit 冒泡并盖子调用名 via', async () => {
    const ctx = await boot();
    ctx.tools.register(DIGEST);
    const r = await ctx.tools.execute({
      name: 'invoke',
      args: { name: 'session_digest', args: { text: '总结全文' } },
      agentId: 'alpha', conversationId: 'sid-1', runId: 'run-1', toolCallId: 'call_a', step: 2,
      origin: 'archive', source: 'event', sessionOrigin: 'direct',
      meta: REVIEW_META, face: FACE, deferred: ['session_digest'],
    });
    expect(r.ok).toBe(true);
    // submit 冒泡 + 先盖子调用名（loop 见 via 已在不覆盖；消费方按 deliverable.via 校验）
    expect(r.submit).toEqual({ result: '总结全文', status: 'completed', via: 'session_digest' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      name: 'session_digest', args: { text: '总结全文' },
      agentId: 'alpha', conversationId: 'sid-1', runId: 'run-1', toolCallId: 'call_a#1', step: 2,
      origin: 'archive', source: 'event', sessionOrigin: 'direct',
      meta: REVIEW_META, face: FACE, deferred: ['session_digest'],
      runCodeSubcall: true,
    });
  });

  it('可达集 = call.deferred：常驻面工具拒绝并指路直接调；非可达集未知名给最近名；空延迟面 / 缺名如实告知', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(DIGEST);
    const r1 = await ctx.tools.execute({ name: 'invoke', args: { name: 'echo', args: { text: 'x' } }, face: FACE, deferred: ['session_digest'] });
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain('在常驻工具列表里——直接调用');
    const r2 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digst' }, face: FACE, deferred: ['session_digest'] });
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('不在本轮可调用集（最近名：session_digest）');
    const r3 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digest', args: { text: 'x' } }, face: FACE });
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('本轮经 invoke 可调用的工具：无');
    expect(seen).toHaveLength(0); // 三次都没到载体
    // 缺 name：invoke 自身的参数形状错误在执行入口被拒（报错即文档——内联 invoke 用法全文，不到 execute）
    const r4 = await ctx.tools.execute({ name: 'invoke', args: {}, face: FACE, deferred: ['session_digest'] });
    expect(r4.ok).toBe(false);
    expect(r4.error).toContain('缺必填参数 name');
    expect(r4.error).toContain('invoke 用法全文：');
    // name 非字符串（schema 不校类型）：execute 守卫如实告知
    const r5 = await ctx.tools.execute({ name: 'invoke', args: { name: 42 }, face: FACE, deferred: ['session_digest'] });
    expect(r5.ok).toBe(false);
    expect(r5.error).toContain('缺少 name');
  });

  it('参数形状错误报错即文档（内层执行入口校验，内联载体用法全文）；延迟面工具 run 期间卸载如实告知；载体拒绝照原样透传', async () => {
    const ctx = await boot();
    const disposer = ctx.tools.register(DIGEST);
    // 缺 required text → 内层 ctx.tools.execute 入口校验拒绝并内联全文（零额外轮次）
    const r1 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digest', args: {} }, meta: REVIEW_META, face: FACE, deferred: ['session_digest'] });
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain('session_digest 用法全文：');
    expect(r1.error).toContain('- text★: string —— 总结全文');
    // 载体守卫拒绝（非整理轮）→ ok:false 原样透传、不带 submit
    const r2 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digest', args: { text: 'x' } }, face: FACE, deferred: ['session_digest'] });
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('仅在归档整理轮可用');
    expect(r2.submit).toBeUndefined();
    // args 非对象按空参面校验（cr-1577 同款：不抛、按缺参报错即文档）
    const r3 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digest', args: 'oops' }, face: FACE, deferred: ['session_digest'] });
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('缺必填参数 text');
    // run 期间卸载：延迟面仍列名、注册面已无 → 如实告知
    disposer();
    const r4 = await ctx.tools.execute({ name: 'invoke', args: { name: 'session_digest', args: { text: 'x' } }, face: FACE, deferred: ['session_digest'] });
    expect(r4.ok).toBe(false);
    expect(r4.error).toContain('已不在注册面');
  });
});
