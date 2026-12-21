// ============================================================
// ac-run-code：显式提交冒泡（cr-1920）——端到端锁定
//   · 真机探针 01a29938 实证：程序化任务会话里 tools.submit(...) 的 submit 键
//     落在桥接层之外，run 照常续步、run-end 无 submission。
//   · S1 子调用 submit ok → 外层 ToolResult.submit 冒泡，程序不中断（后续子调用照常）
//   · S2 ok:false 的 submit（参数纠错）不冒泡
//   · S3 多个 ok submit → 首个为准
//   · S4 程序本身失败（throw）→ 不冒泡（失败程序的 submit 不算交付）
//   · S5 loop 端到端：run_code 外层结果带 submit → run 收束、text = 提交正文
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as diRow from 'ac-durable-interaction';
import * as runCodeRow from '../src/index.ts';
import * as submitRow from 'ac-submit';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow, diRow] as unknown[]) {
    fibers.push(await ctx.plugin(row as any));
  }
  ctx.agents.register({ id: 'tester', model: 'm', toolMode: 'tc-programmatic' });
  fibers.push(await ctx.plugin({ // 用 ac-submit 真工具体（normalizeSubmit 契约单源）
    name: 'submit-row', inject: ['tools'], apply(c: Context) { void submitRow; c.tools.register(submitTool()); },
  } as any));
  fibers.push(await ctx.plugin({
    name: 'probe-row', inject: ['tools'],
    apply(c: Context) {
      c.tools.register({ name: 'echo', description: '回声探针', parameters: { type: 'object', properties: {} },
        execute: () => ({ ok: true, output: { echoed: true } }) });
    },
  } as any));
  fibers.push(await ctx.plugin(runCodeRow as any));
  const entry = { ctx, fibers };
  booted.push(entry);
  return entry;
}

/** 与 ac-submit 注册同形的工具体（不装 agentLoop 段——本测试只要 execute） */
function submitTool() {
  return {
    name: 'submit',
    description: '显式提交',
    parameters: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] },
    execute: (args: Record<string, unknown>) => submitRow.normalizeSubmit(args),
  };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

function run(ctx: Context, code: string) {
  return ctx.tools.execute({ name: 'run_code', args: { code }, agentId: 'tester', conversationId: 'conv-submit', toolCallId: 'tc-submit' });
}

describe('ac-run-code：显式提交冒泡（cr-1920）', () => {
  it('S1 子调用 submit ok → 外层 ToolResult.submit 冒泡；程序不中断（后续子调用照常）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, "const s = await tools.submit({ result: '答案 42' });\nconst e = await tools.echo({});\nreturn { sOk: s.ok, eOk: e.ok };");
    expect(r.ok).toBe(true);
    expect(r.submit).toEqual({ result: '答案 42', status: 'completed' });
    const value = (r.output as { value: { sOk: boolean; eOk: boolean } }).value;
    expect(value).toEqual({ sOk: true, eOk: true });
  });

  it('S2 ok:false 的 submit（参数纠错）不冒泡；S3 多个 ok submit → 首个为准', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const bad = await run(ctx, "const s = await tools.submit({ result: '   ' });\nreturn s.ok;");
    expect(bad.submit).toBeUndefined();
    const two = await run(ctx, "await tools.submit({ result: '第一份', status: 'blocked' });\nawait tools.submit({ result: '第二份' });\nreturn 'ok';");
    expect(two.submit).toEqual({ result: '第一份', status: 'blocked' });
  });

  it('S4 程序本身失败（submit 后 throw）→ 不冒泡', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, "await tools.submit({ result: '半成品' });\nthrow new Error('后续炸了');");
    expect(r.ok).toBe(false);
    expect(r.submit).toBeUndefined();
  });

  it('S5 loop 端到端：run_code 外层结果带 submit → run 收束、text = 提交正文、submission 携带', { timeout: 20000 }, async () => {
    const { ctx } = await boot();
    let calls = 0;
    ctx.llm.register('mock', () => ({
      stream: async function* () {
        calls++;
        yield { delta: '', toolCalls: [{ index: 0, id: 'c1', name: 'run_code', argumentsDelta: JSON.stringify({ code: "await tools.submit({ result: '端到端交付' });" }) }] };
        yield { delta: '', stopReason: 'tool_calls', usage: { prompt: 1, completion: 1 } };
      },
    }), { models: ['m'] });
    const result = await ctx.agentLoop.run({ model: 'm', agent: 'tester', messages: [{ role: 'user', content: '做任务' }], tools: ['run_code'], conversationId: 'conv-submit' });
    expect(calls).toBe(1); // 提交即终止：无第二模型步
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('端到端交付');
    expect(result.submission).toEqual({ result: '端到端交付', status: 'completed' });
  });
});
