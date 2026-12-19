// ============================================================
// cr-1390 F1：run_code 子调用透传 origin（P1 安全回归锁）
//   子调用此前丢 origin → permission-gate respondersOf(uuid, undefined)
//   走存量降级「判有人」→ 无人子任务里需审批工具放行。
//   锁：宿主 call.origin 原样到达子调用的 ToolCall。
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
async function boot(capture: Array<Record<string, unknown>>) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) fibers.push(await ctx.plugin(row as any));
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      c.tools.register({
        name: 'probe', description: '捕获 call 身份字段',
        parameters: { type: 'object', properties: {} },
        execute: (_args, call) => {
          capture.push({ agentId: call.agentId, conversationId: call.conversationId, runId: call.runId, step: call.step, origin: call.origin, runCodeSubcall: call.runCodeSubcall });
          return { ok: true };
        },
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

describe('cr-1390 F1：run_code 子调用透传 origin', () => {
  it('宿主 call.origin 原样到达子调用 ToolCall（permission-gate 应答者判定依据）', { timeout: 15000 }, async () => {
    const capture: Array<Record<string, unknown>> = [];
    const { ctx } = await boot(capture);
    const r = await ctx.tools.execute({
      name: 'run_code', args: { code: 'await tools.probe({}); return { done: true };' },
      agentId: 'tester', conversationId: '01a2222c-0000-7000-8000-000000000001', toolCallId: 'tc-f1',
      runId: 'run-f1', origin: 'subagent', // 模拟同壳子任务里的宿主调用
    });
    expect(r.ok).toBe(true);
    expect(capture).toHaveLength(1);
    expect(capture[0]!.origin).toBe('subagent'); // 修前：undefined
    expect(capture[0]!.runCodeSubcall).toBe(true);
    expect(capture[0]!.runId).toBe('run-f1');
    expect(capture[0]!.agentId).toBe('tester');
  });

  // cr-1644：子调用透传宿主的模型步序——权限门开卡 checkpoint.step 的归组键。
  // 修前漏传 → checkpoint.step 恒 -1（活体 01a250f7 / 01a25102 实测），同一步
  // 多个子调用各自卡审批时被当成不同组，cr-1643 D7 步级续跑失准。
  it('cr-1644：宿主 call.step 原样到达子调用 ToolCall（审批卡 checkpoint.step 归组键）', { timeout: 15000 }, async () => {
    const capture: Array<Record<string, unknown>> = [];
    const { ctx } = await boot(capture);
    const r = await ctx.tools.execute({
      name: 'run_code', args: { code: 'await tools.probe({}); await tools.probe({}); return { done: true };' },
      agentId: 'tester', conversationId: '01a2222c-0000-7000-8000-000000000002', toolCallId: 'tc-step',
      runId: 'run-step', step: 3, origin: 'direct', sessionOrigin: 'direct', source: 'user',
    });
    expect(r.ok).toBe(true);
    expect(capture).toHaveLength(2);
    expect(capture[0]!.step).toBe(3); // 修前：undefined → 门开卡 checkpoint.step 记 -1
    expect(capture[1]!.step).toBe(3); // 同一宿主步的多个子调用同组
  });
});
