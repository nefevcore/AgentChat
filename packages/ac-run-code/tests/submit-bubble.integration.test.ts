// ============================================================
// ac-run-code：显式提交冒泡（cr-1920）——端到端锁定
//   · 真机探针 01a29938 实证：程序化任务会话里 tools.submit(...) 的 submit 键
//     落在桥接层之外，run 照常续步、run-end 无 submission。
//   · S1 子调用 submit ok → 外层 ToolResult.submit 冒泡，程序不中断（后续子调用照常）
//   · S2 ok:false 的 submit（参数纠错）不冒泡
//   · S3 多个 ok submit → 同级末次为准（cr-1939 改首个为准，与 loop takeSubmission 同规则）；
//     契约指名 via → 命中者胜（程序先误调 submit 再调指名载体，冒泡的是机制要的那份）
//   · S4 程序本身失败（submit 后 throw）→ 仍冒泡（cr-1940：submit 键 = 子调用提交事实，与程序收束
//     形态解耦；真机 01a29c9c 实证丢提交）+ ok:false 保留程序错误；提交前失败不冒泡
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
      // 整理轮载体同形 mock（与 session-digest 同形：只返 submit 键）
      c.tools.register({ name: 'session_digest', description: '整理轮载体', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        execute: (args: Record<string, unknown>) => ({ ok: true, submit: { result: String(args.text ?? ''), status: 'completed' } }) });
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

function run(ctx: Context, code: string, meta?: Record<string, unknown>) {
  return ctx.tools.execute({ name: 'run_code', args: { code }, agentId: 'tester', conversationId: 'conv-submit', toolCallId: 'tc-submit', ...(meta !== undefined ? { meta } : {}) });
}

describe('ac-run-code：显式提交冒泡（cr-1920）', () => {
  it('S1 子调用 submit ok → 外层 ToolResult.submit 冒泡；程序不中断（后续子调用照常）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, "const s = await tools.submit({ result: '答案 42' });\nconst e = await tools.echo({});\nreturn { sOk: s.ok, eOk: e.ok };");
    expect(r.ok).toBe(true);
    expect(r.submit).toEqual({ result: '答案 42', status: 'completed', via: 'submit' }); // cr-1931：宿主冒泡时盖子调用名
    const value = (r.output as { value: { sOk: boolean; eOk: boolean } }).value;
    expect(value).toEqual({ sOk: true, eOk: true });
  });

  it('S2 ok:false 的 submit（参数纠错）不冒泡；S3 多个 ok submit → 同级末次为准；契约指名 via → 命中者胜（cr-1939，与 loop 同规则）', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const bad = await run(ctx, "const s = await tools.submit({ result: '   ' });\nreturn s.ok;");
    expect(bad.submit).toBeUndefined();
    const two = await run(ctx, "await tools.submit({ result: '第一份', status: 'blocked' });\nawait tools.submit({ result: '第二份' });\nreturn 'ok';");
    expect(two.submit).toEqual({ result: '第二份', status: 'completed', via: 'submit' }); // 末次为准
    // 整理轮契约（via=session_digest）下程序先误调 submit 再调指名载体 → 冒泡指名载体那份（此前按子调用序冒泡 submit，机制按 via 丢弃）
    const DIGEST = { deliverable: { kind: 'summary', via: 'session_digest', stop: true } };
    const mixed = await run(ctx, "await tools.submit({ result: '误用' });\nawait tools.session_digest({ text: '总结' });\nreturn 'ok';", DIGEST);
    expect(mixed.submit).toEqual({ result: '总结', status: 'completed', via: 'session_digest' });
    // 反序：指名载体先、误用后 → 指名者不被顶掉
    const rev = await run(ctx, "await tools.session_digest({ text: '总结2' });\nawait tools.submit({ result: '误用2' });\nreturn 'ok';", DIGEST);
    expect(rev.submit).toEqual({ result: '总结2', status: 'completed', via: 'session_digest' });
    // 无契约（via 未指名）→ 末次为准
    const plain = await run(ctx, "await tools.session_digest({ text: 'a' });\nawait tools.submit({ result: 'b' });\nreturn 'ok';");
    expect(plain.submit).toEqual({ result: 'b', status: 'completed', via: 'submit' });
  });


  it('S4 程序本身失败（submit 后 throw）→ 仍冒泡（cr-1940：提交事实已发生）+ ok:false 保留程序错误；提交前失败不冒泡', { timeout: 15000 }, async () => {
    const { ctx } = await boot();
    const r = await run(ctx, "await tools.submit({ result: '已交付' });\nthrow new Error('后续炸了');");
    expect(r.ok).toBe(false);
    expect(r.error).toContain('后续炸了');
    expect(r.submit).toEqual({ result: '已交付', status: 'completed', via: 'submit' });
    // 真机 01a29c9c 同形：session_digest 提交后在打印处对 undefined 调 .slice（载体无 output 键）
    const DIGEST = { deliverable: { kind: 'summary', via: 'session_digest', stop: true } };
    const digest = await run(ctx, "const t = await tools.session_digest({ text: '总结' });\nconsole.log(JSON.stringify(t.output).slice(0, 10));", DIGEST);
    expect(digest.ok).toBe(false);
    expect(digest.submit).toEqual({ result: '总结', status: 'completed', via: 'session_digest' });
    const before = await run(ctx, "throw new Error('先炸');\nawait tools.submit({ result: '到不了' });");
    expect(before.ok).toBe(false);
    expect(before.submit).toBeUndefined();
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
    expect(result.submission).toEqual({ result: '端到端交付', status: 'completed', via: 'submit' }); // cr-1931：via = 产出键的子调用名（宿主冒泡时盖，不被 run_code 外层名覆盖）
  });

  it('S6 loop 端到端（cr-1940）：程序提交后抛错 → run 仍以提交收束、text = 提交正文、submission.via = 载体名；程序错误如实入步记录', { timeout: 20000 }, async () => {
    const { ctx } = await boot();
    let calls = 0;
    ctx.llm.register('mock', () => ({
      stream: async function* () {
        calls++;
        yield { delta: '', toolCalls: [{ index: 0, id: 'c1', name: 'run_code', argumentsDelta: JSON.stringify({ code: "await tools.session_digest({ text: '交接快照' });\nthrow new Error('打印处炸了');" }) }] };
        yield { delta: '', stopReason: 'tool_calls', usage: { prompt: 1, completion: 1 } };
      },
    }), { models: ['m'] });
    const DIGEST = { kind: 'summary', via: 'session_digest', stop: true };
    const result = await ctx.agentLoop.run({
      model: 'm', agent: 'tester', messages: [{ role: 'user', content: '归档整理' }], tools: ['run_code'], conversationId: 'conv-submit',
      deliverable: DIGEST, meta: { deliverable: DIGEST },
    });
    expect(calls).toBe(1); // 提交即终止：无第二模型步
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('交接快照');
    expect(result.submission).toEqual({ result: '交接快照', status: 'completed', via: 'session_digest' });
    expect(result.steps[0].toolResults[0]).toMatchObject({ ok: false }); // 宿主程序的失败如实入步记录（审计面）
  });
});
