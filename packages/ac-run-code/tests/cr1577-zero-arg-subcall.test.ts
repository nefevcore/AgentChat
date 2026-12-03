// ============================================================
// cr-1577：零参子调用 `tools.x()` 不得崩壳（回归锁）
//   现场：模型在程序里写 `tools.read_agent_info()`（无参）→ worker 把 args=undefined
//   过桥 → 主线程 validateInvoke 的 Object.entries(undefined) 同步抛错 →
//   `void invoke(...)` 裸调用逃逸成 uncaughtException → 整壳 exit 1、在途 run 全丢
//   （2026-12-03 __creator__ 壳两代同夜崩溃实证）。
//   三道锁：① worker 源头归一 {}；② validateInvoke 非对象 args 按空参面校验；
//   ③ 桥接监听器兜底——前置链任何抛错只失败该次子调用并回程错误结果。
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
async function boot(seen: unknown[]) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) fibers.push(await ctx.plugin(row as any));
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      // 零必填工具（真实形态如 read_agent_info）——不传参是合法写法
      c.tools.register({
        name: 'probe', description: '零必填探针',
        parameters: { type: 'object', properties: { note: { type: 'string' } } },
        execute: (args) => { seen.push(args); return { ok: true }; },
      });
      // 有必填工具——零参调用应得到可修错误，而不是崩
      c.tools.register({
        name: 'needs_arg', description: '必填探针',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: () => ({ ok: true }),
      });
    },
  } as any));
  fibers.push(await ctx.plugin(runCodeRow as any));
  const entry = { ctx, fibers };
  booted.push(entry);
  return entry;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
});

describe('cr-1577：零参子调用不崩壳', () => {
  it('tools.probe() 零参过桥：子调用成功、主线程实收 args={}、程序正常收束', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await ctx.tools.execute({
      name: 'run_code', args: { code: 'await tools.probe(); return { done: true };' },
      agentId: 'tester', conversationId: '01a2222c-0000-7000-8000-0000000015771', toolCallId: 'tc-1577a',
    });
    expect(r.ok).toBe(true); // 修前：桥接层 uncaughtException（进程级）
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({});
  });

  it('tools.needs_arg() 零参：子调用按可修错误收束（缺必填），程序继续执行到 return', { timeout: 15000 }, async () => {
    const seen: unknown[] = [];
    const { ctx } = await boot(seen);
    const r = await ctx.tools.execute({
      name: 'run_code',
      args: { code: 'const a = await tools.needs_arg(); const b = await tools.probe({ note: "after" }); return { failed: a.ok === false, err: a.error, b };' },
      agentId: 'tester', conversationId: '01a2222c-0000-7000-8000-0000000015772', toolCallId: 'tc-1577b',
    });
    expect(r.ok).toBe(true);
    const out = (r.output as { value?: { failed?: boolean; err?: string } }).value;
    expect(out?.failed).toBe(true);
    expect(out?.err).toContain('缺必填参数 path');
    expect(seen).toEqual([{ note: 'after' }]); // 失败子调用之后程序照常推进
  });
});
