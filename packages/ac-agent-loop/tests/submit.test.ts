// submit.test.ts —— cr-1918 显式提交：工具结果带 submit 键 → run 就此收束
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmMessage, LlmStreamChunk } from 'ac-llm';
import type { ToolResult } from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from '../src/index';
import * as toolsRow from 'ac-tools';
import { attachSubmitHint, SUBMIT_MERGE_MAX } from '../src/contract.ts';

interface Script {
  calls: LlmChatInput[];
  chunks: (input: LlmChatInput) => LlmStreamChunk[];
}

let counter = 0;

function scriptedProvider(scripts: Script[]) {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      const idx = Math.min(scripts.length - 1, counter++);
      scripts[idx].calls.push(input);
      yield* scripts[idx].chunks(input);
    },
  });
}

function textChunks(text: string): LlmStreamChunk[] {
  return [{ delta: text.slice(0, 1) }, { delta: text.slice(1) }, { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } }];
}

/** 一步：旁白 text + 一个工具调用 */
function callWithTextChunks(id: string, name: string, args: string, text = ''): LlmStreamChunk[] {
  return [
    ...(text !== '' ? [{ delta: text }] : []),
    { delta: '', toolCalls: [{ index: 0, id, name }] },
    { delta: '', toolCalls: [{ index: 0, argumentsDelta: args }] },
    { delta: '', stopReason: 'tool_calls' },
  ];
}

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot(scripts: Script[]) {
  counter = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows = [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(scripts), { models: ['mock-1'] });
      },
    },
    loopRow,
  ];
  for (const row of rows) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

const USER = (text: string): LlmMessage[] => [{ role: 'user', content: text }];

/** 模拟 submit 工具行：result 为空 → ok:false 纠错回填；否则带 submit 键 */
function registerSubmit(ctx: Context) {
  ctx.tools.register({
    name: 'submit',
    execute: (args) => {
      const result = String(args.result ?? '').trim();
      if (result === '') return { ok: false, error: '缺少 result' };
      const artifacts = Array.isArray(args.artifacts) ? args.artifacts.filter((x): x is string => typeof x === 'string') : [];
      return { ok: true, submit: { result, status: args.status === 'blocked' ? 'blocked' : 'completed', ...(artifacts.length > 0 ? { artifacts } : {}) } };
    },
  });
}

describe('cr-1918 显式提交', () => {
  it('submit ok → 不进下一模型步；finish completed；text = 提交正文（末步旁白不混入）；submission 携带', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":"答案 42","status":"completed"}', '我来提交') };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('做任务') });
    expect(s2.calls).toHaveLength(0);
    expect(result.steps).toHaveLength(1);
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('答案 42');
    // cr-1931：via = 产出 submit 键的调用名（loop 盖章，载体不设）
    expect(result.submission).toEqual({ result: '答案 42', status: 'completed', via: 'submit' });
    // 无契约的 run：deliverable / carrierAbsent 皆缺席
    expect(result.deliverable).toBeUndefined();
    expect(result.carrierAbsent).toBeUndefined();
  });

  it('submit ok:false（参数纠错回填）→ run 继续，模型下一步修正后再提交才收束', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":""}') };
    const s2: Script = { calls: [], chunks: () => callWithTextChunks('c2', 'submit', '{"result":"补上了","status":"blocked"}') };
    const s3: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2, s3]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('做任务') });
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].toolResults[0]).toMatchObject({ ok: false });
    // 第二步收到了纠错回填（模型看到错误后才修正）
    expect(s2.calls[0].messages.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'c1' });
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('补上了');
    expect(result.submission).toEqual({ result: '补上了', status: 'blocked', via: 'submit' });
    expect(s3.calls).toHaveLength(0);
  });

  it('cr-1940：ok:false 的宿主结果带 submit 键（run_code 程序失败冒泡）→ 仍取提交收束；程序错误如实入步记录', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'run_code', '{}') };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    ctx.tools.register({
      name: 'run_code',
      execute: () => ({ ok: false, error: '程序执行失败', submit: { result: '已提交的总结', status: 'completed', via: 'session_digest' } }),
    });
    const result = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), deliverable: { kind: 'summary', via: 'session_digest', stop: true },
    });
    expect(s2.calls).toHaveLength(0);
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('已提交的总结');
    expect(result.submission).toEqual({ result: '已提交的总结', status: 'completed', via: 'session_digest' });
    expect(result.steps[0].toolResults[0]).toMatchObject({ ok: false, error: '程序执行失败' });
  });

  it('自然收束（无 submit）→ submission 缺席（消费面据此判「未经显式确认」）', async () => {
    const { ctx } = await boot([{ calls: [], chunks: () => textChunks('直接答') }]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(result.finish).toBe('completed');
    expect(result.submission).toBeUndefined();
    expect(result.text).toBe('直接答');
  });

  it('同一步多工具：submit 与普通工具并发 → 全部执行完才收束，submit 结果入步记录', async () => {
    const s1: Script = {
      calls: [],
      chunks: () => [
        { delta: '', toolCalls: [{ index: 0, id: 'a', name: 'echo' }, { index: 1, id: 'b', name: 'submit' }] },
        { delta: '', toolCalls: [{ index: 0, argumentsDelta: '{}' }, { index: 1, argumentsDelta: '{"result":"并发提交"}' }] },
        { delta: '', stopReason: 'tool_calls' },
      ],
    };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    registerSubmit(ctx);
    let echoed = 0;
    ctx.tools.register({ name: 'echo', execute: () => { echoed++; return { ok: true }; } });
    const result = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q') });
    expect(echoed).toBe(1);
    expect(result.steps[0].toolResults).toHaveLength(2);
    expect(result.text).toBe('并发提交');
    expect(s2.calls).toHaveLength(0);
  });

  it('回放步（审批续跑）里带提交 → 模型步循环不起，直接收束', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({
      model: 'mock-1',
      messages: USER('q'),
      replay: [{ name: 'submit', args: { result: '回放提交' }, approvalOf: 'ap-1' }],
    });
    expect(s1.calls).toHaveLength(0);
    expect(result.steps).toHaveLength(1);
    expect(result.finish).toBe('completed');
    expect(result.text).toBe('回放提交');
    expect(result.submission?.result).toBe('回放提交');
    expect(result.submission?.via).toBe('submit');
  });
});

describe('cr-1933 投影压缩前置条件（loop 真面）', () => {
  // 超 SUMMARY_MAX 才走裁切路径（首顶层句读后截）；不超限的描述摘要原样返回
  const LONG = '读文件。' + '细节。'.repeat(60);
  function registerRead(ctx: Context, name: string) {
    ctx.tools.register({ name, description: LONG, execute: () => ({ ok: true }) });
  }
  it('help 不在面 → provider 收到描述原文；help 在面 → 摘要（首句）', async () => {
    const s1: Script = { calls: [], chunks: () => textChunks('答') };
    const s2: Script = { calls: [], chunks: () => textChunks('答') };
    const { ctx } = await boot([s1, s2]);
    registerRead(ctx, 'read'); // help = ac-tools 行自注册的真工具（本树已在注册面）
    await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q'), tools: ['read'] });
    const spec1 = s1.calls[0]!.tools!.find((t) => t.function.name === 'read')!;
    expect(spec1.function.description).toBe(LONG); // 无全文通道 → 全文（fail-safe）
    await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q'), tools: ['read', 'help'] });
    const spec2 = s2.calls[0]!.tools!.find((t) => t.function.name === 'read')!;
    expect(spec2.function.description).toBe('读文件'); // 有 help → 摘要（首顶层句读）
  });
});

describe('cr-1931 投递要求槽（run.deliverable）', () => {
  it('cr-1949 登记型（契约未显式 stop = 缺省）：submit 只登记不收束，工具结果附收束引导（第 N 次）；多次提交合并汇总（改「末次为准」）；终稿 = 合并后交付正文；deliverable 回声', async () => {
    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":"第一份","artifacts":["a.md"]}') };
    const s2: Script = { calls: [], chunks: () => callWithTextChunks('c2', 'submit', '{"result":"第二份","artifacts":["a.md","b.md"],"status":"blocked"}', '再登记一份') };
    const s3: Script = { calls: [], chunks: () => textChunks('没有补充，收束。') };
    const { ctx } = await boot([s1, s2, s3]);
    registerSubmit(ctx);
    const result = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'),
      deliverable: { kind: 'log', via: 'submit' }, // 不带 stop——缺省登记型
    });
    expect(result.steps).toHaveLength(3);
    expect(result.finish).toBe('completed');
    // 合并汇总：result 按序拼接、artifacts 去重并集、status 任一 blocked 即 blocked（cr-1949 改末次覆盖）
    expect(result.submission).toEqual({
      result: '第一份\n\n第二份', status: 'blocked', artifacts: ['a.md', 'b.md'], via: 'submit',
    });
    // 终稿 = 交付正文（末步旁白「没有补充，收束。」是过程叙述，不冒充交付物）
    expect(result.text).toBe('第一份\n\n第二份');
    expect(result.deliverable).toEqual({ kind: 'log', via: 'submit' });
    expect(result.carrierAbsent).toBeUndefined();
    // 引导住在工具结果上（模型在「工具返回」处见到），不进 system；第 N 次如实计数
    const tool1 = s2.calls[0]!.messages.find((m) => m.role === 'tool')!;
    expect(tool1.content).toContain('已登记提交（第 1 次）');
    expect(tool1.content).toContain('合并汇总');
    const tool2 = s3.calls[0]!.messages.filter((m) => m.role === 'tool').at(-1)!;
    expect(tool2.content).toContain('已登记提交（第 2 次）');
    // 步记录里同一份（账本回放与 live 同字节）
    expect(JSON.stringify(result.steps[1].toolResults[0])).toContain('已登记提交（第 2 次）');
  });

  it('cr-1949 登记型防呆：合并到上限（3 次）即强制收束——模型把「可再提交」当成每步必做时不会一路跑到 max-steps；产出合并不丢', async () => {
    const again: Script = { calls: [], chunks: () => callWithTextChunks('c', 'submit', '{"result":"补"}') };
    const { ctx } = await boot([again]); // 每步都提交（script 耗尽后重复最后一个）
    registerSubmit(ctx);
    const r = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q'), deliverable: { kind: 'result', via: 'submit' } });
    expect(r.steps).toHaveLength(SUBMIT_MERGE_MAX); // 第 3 次提交后即停，不是 max-steps
    expect(r.finish).toBe('completed');
    expect(r.submission).toEqual({ result: '补\n\n补\n\n补', status: 'completed', via: 'submit' });
    // 第 2 次（上限前一次）的引导预告下次即收束；第 3 次不附引导（已即停）
    expect(r.steps[1].toolResults[0]?.output).toContain('再调一次提交会立即收束');
    expect(JSON.stringify(r.steps[2].toolResults[0])).not.toContain('已登记提交');
  });

  it('cr-1949 引导按 output 形态落位：缺席 → 引导即输出；字符串 → 追加；对象（run_code 宿主桥）→ note 并入同层不包一层（真机 01a29e00：value/valueVia 曾被埋进 value.value）', () => {
    const bare: ToolResult = { ok: true, submit: { result: 'a', status: 'completed' } };
    attachSubmitHint(bare, 1);
    expect(bare.output).toContain('已登记提交（第 1 次）');
    const str: ToolResult = { ok: true, output: '原输出', submit: { result: 'a', status: 'completed' } };
    attachSubmitHint(str, 1);
    expect(str.output).toBe('原输出\n\n' + bare.output);
    const obj: ToolResult = { ok: true, output: { value: 'v', valueVia: 'return', summary: { calls: 1 } }, submit: { result: 'a', status: 'completed' } };
    attachSubmitHint(obj, 2);
    // count=2 = 上限前一次 → 预告下次即收束
    expect(obj.output).toEqual({ value: 'v', valueVia: 'return', summary: { calls: 1 }, note: expect.stringContaining('第 2 次') });
    expect((obj.output as { note: string }).note).toContain('再调一次提交会立即收束');

    // 奇形（数组 / 标量）兜底包一层，不丢
    const arr: ToolResult = { ok: true, output: [1, 2], submit: { result: 'a', status: 'completed' } };
    attachSubmitHint(arr, 1);
    expect(arr.output).toEqual({ value: [1, 2], note: bare.output });
  });

  it('cr-1949 契约显式 stop:true（机制轮形态）→ 提交即收束，不附引导；无契约 run 保持 cr-1918「工具请求收束即收束」', async () => {


    const s1: Script = { calls: [], chunks: () => callWithTextChunks('c1', 'submit', '{"result":"一报了之"}') };
    const s2: Script = { calls: [], chunks: () => textChunks('不该被调用') };
    const { ctx } = await boot([s1, s2]);
    registerSubmit(ctx);
    const stopped = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'),
      deliverable: { kind: 'summary', via: 'submit', stop: true },
    });
    expect(stopped.steps).toHaveLength(1);
    expect(stopped.submission?.result).toBe('一报了之');
    expect(JSON.stringify(stopped.steps[0].toolResults[0])).not.toContain('已登记提交'); // 即停不引导
    expect(s2.calls).toHaveLength(0);
  });

  it('cr-1939：via 指名 → 同步多载体并发优先认命中 via 的提交（不按调用序碰运气）；无命中回落首个 ok；指名载体不被非指名顶掉、同级末次为准', async () => {
    // 任务会话里跑整理轮的形态：submit（会话身份可见）与 session_digest（run meta 门控）同在面内，模型同步都调了
    const both: Script = { calls: [], chunks: () => [
      { delta: '', toolCalls: [{ index: 0, id: 'a', name: 'submit' }, { index: 1, id: 'b', name: 'session_digest' }] },
      { delta: '', toolCalls: [{ index: 0, argumentsDelta: '{"result":"误用 submit"}' }, { index: 1, argumentsDelta: '{"text":"总结"}' }] },
      { delta: '', stopReason: 'tool_calls' },
    ] };
    const registerCarriers = (ctx: Context) => {
      registerSubmit(ctx);
      ctx.tools.register({ name: 'session_digest', execute: (args) => ({ ok: true, submit: { result: String(args.text ?? ''), status: 'completed' } }) });
    };
    const b1 = await boot([both, { calls: [], chunks: () => textChunks('不该被调用') }]);
    registerCarriers(b1.ctx);
    const r = await b1.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'),
      deliverable: { kind: 'summary', via: 'session_digest', stop: true },
    });
    expect(r.submission).toEqual({ result: '总结', status: 'completed', via: 'session_digest' }); // 命中 via 者胜，不是序号 0 的 submit
    expect(r.text).toBe('总结');
    // via 未指名 → 首个 ok（载体无关的收束语义不变）；显式 stop:true（缺省登记型下 mock 每步都提交会到合并上限）
    const b2 = await boot([both]);
    registerCarriers(b2.ctx);
    const r2 = await b2.ctx.agentLoop.run({ model: 'mock-1', messages: USER('q'), deliverable: { kind: 'result', stop: true } });
    expect(r2.submission).toEqual({ result: '误用 submit', status: 'completed', via: 'submit' });
    // 登记型跨步：指名载体先登记 → 非指名后到不顶掉 → 指名再登记则合并（cr-1949）
    const b3 = await boot([
      { calls: [], chunks: () => callWithTextChunks('c1', 'session_digest', '{"text":"v1"}') },
      { calls: [], chunks: () => callWithTextChunks('c2', 'submit', '{"result":"后到的非指名"}') },
      { calls: [], chunks: () => callWithTextChunks('c3', 'session_digest', '{"text":"v2"}') },
      { calls: [], chunks: () => textChunks('收') },
    ]);
    registerCarriers(b3.ctx);
    const r3 = await b3.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'),
      deliverable: { kind: 'summary', via: 'session_digest', stop: false },
    });
    expect(r3.steps).toHaveLength(4);
    expect(r3.submission).toEqual({ result: 'v1\n\nv2', status: 'completed', via: 'session_digest' });

  });

  it('载体缺席：via 指名却不在请求面 ∧ 无提交 → carrierAbsent；提交在场则不标', async () => {
    const { ctx } = await boot([{ calls: [], chunks: () => textChunks('直接答') }]);
    registerSubmit(ctx);
    const absent = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['read'],
      deliverable: { kind: 'result', via: 'submit', stop: true },
    });
    expect(absent.submission).toBeUndefined();
    expect(absent.carrierAbsent).toBe(true);
    expect(absent.deliverable).toEqual({ kind: 'result', via: 'submit', stop: true });
    // via 未指名 = 任意带 submit 键的调用 → 不判缺席
    const anyVia = await ctx.agentLoop.run({ model: 'mock-1', messages: USER('q'), tools: ['read'], deliverable: { kind: 'result' } });
    expect(anyVia.carrierAbsent).toBeUndefined();
  });

  it('cr-1936：tc-programmatic 下请求面收窄到入口集 ≠ 载体缺席——载体按面上下文发现步可达（SDK 子调用）即不标', async () => {
    const { ctx } = await boot([{ calls: [], chunks: () => textChunks('答') }]);
    // 载体：run meta 门控（同 session_digest 形）；入口 run_code
    ctx.tools.register({ name: 'session_digest', modeEntry: undefined, discover: (f) => (f.meta?.deliverable as { via?: string } | undefined)?.via === 'session_digest', execute: () => ({ ok: true }) });
    ctx.tools.register({ name: 'run_code', modeEntry: 'tc-programmatic', discover: (f) => f.toolMode === 'tc-programmatic', execute: () => ({ ok: true }) });
    // 本树无 agents / convSettings 服务 → 模式回落 tc-base；直接构造「请求面 = 入口集 + meta 契约」形态
    //（modeOf 回落 tc-base 不影响判定路径：request.tools 显式且不含 via → 走发现步）
    const r = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['run_code'],
      deliverable: { kind: 'summary', via: 'session_digest', stop: true },
      meta: { deliverable: { kind: 'summary', via: 'session_digest', stop: true } },
    });
    expect(r.carrierAbsent).toBeUndefined(); // 可经 tools.session_digest 子调用到达——不是缺席
    expect(r.deliverable).toEqual({ kind: 'summary', via: 'session_digest', stop: true });
    // 真缺席：run 门控谓词不发现（meta 不带契约）
    const absent = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['run_code'],
      deliverable: { kind: 'summary', via: 'session_digest', stop: true },
    });
    expect(absent.carrierAbsent).toBe(true);
  });

  it('cr-1939：载体可达按开跑快照判——run 中途才注册的载体不算可达（模型本轮从未见过），缺席照标', async () => {
    const { ctx } = await boot([
      { calls: [], chunks: () => callWithTextChunks('c1', 'run_code', '{}') },
      { calls: [], chunks: () => textChunks('答') },
    ]);
    ctx.tools.register({
      name: 'run_code', modeEntry: 'tc-programmatic', discover: (f) => f.toolMode === 'tc-programmatic',
      execute: () => {
        // run 中途才「装上」载体（插件装卸 / 懒注册形态）——收尾时注册面确有它
        ctx.tools.register({ name: 'session_digest', discover: (f) => (f.meta?.deliverable as { via?: string } | undefined)?.via === 'session_digest', execute: () => ({ ok: true }) });
        return { ok: true };
      },
    });
    const r = await ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['run_code'],
      deliverable: { kind: 'summary', via: 'session_digest', stop: true },
      meta: { deliverable: { kind: 'summary', via: 'session_digest', stop: true } },
    });
    expect(r.steps).toHaveLength(2);
    expect(ctx.tools.list().some((t) => t.name === 'session_digest')).toBe(true);
    expect(r.carrierAbsent).toBe(true); // 开跑时没有——收尾重算会误判可达
  });

  it('cr-1951：延迟面——request.deferred 含载体即可达（不标 carrier-absent）；按名直调延迟面工具不按越面拦截、call.deferred 透传；invoke 冒泡已盖 via 不覆盖；真越面纠错点名延迟面', async () => {
    const seen: Array<{ name: string; deferred?: string[]; face?: string[] }> = [];
    const digestDef = {
      name: 'session_digest',
      discover: (f: { meta?: Record<string, unknown> }) => (f.meta?.deliverable as { via?: string } | undefined)?.via === 'session_digest',
      execute: (_args: Record<string, unknown>, call: { name: string; deferred?: string[]; face?: string[] }): ToolResult => {
        seen.push({ name: call.name, deferred: call.deferred, face: call.face });
        return { ok: true, submit: { result: '总结', status: 'completed' as const } };
      },
    };
    const CONTRACT = { kind: 'summary', via: 'session_digest', stop: true } as const;
    // A：模型照机制指令按名直调载体（宽松 provider）——不在请求面但在延迟面 → 照常执行、提交即停
    const a = await boot([
      { calls: [], chunks: () => callWithTextChunks('c1', 'session_digest', '{"text":"总结"}') },
      { calls: [], chunks: () => textChunks('不该到这') },
    ]);
    a.ctx.tools.register(digestDef as never);
    const ra = await a.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['read', 'invoke'], deferred: ['session_digest'],
      deliverable: CONTRACT, meta: { deliverable: CONTRACT },
    });
    expect(ra.steps).toHaveLength(1);
    expect(ra.submission).toEqual({ result: '总结', status: 'completed', via: 'session_digest' });
    expect(ra.carrierAbsent).toBeUndefined();
    expect(seen[0]).toEqual({ name: 'session_digest', deferred: ['session_digest'], face: ['read', 'invoke'] });
    // B：无提交但延迟面含 via → 可达（缺席 = 「面里根本没有载体」——延迟面里有就不是）
    const b = await boot([{ calls: [], chunks: () => textChunks('直接答') }]);
    b.ctx.tools.register(digestDef as never);
    const rb = await b.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['read', 'invoke'], deferred: ['session_digest'],
      deliverable: CONTRACT, meta: { deliverable: CONTRACT },
    });
    expect(rb.submission).toBeUndefined();
    expect(rb.carrierAbsent).toBeUndefined();
    // C：invoke 宿主冒泡已盖子调用名 → loop 不覆盖（消费方按 deliverable.via 校验对得上）
    const c = await boot([
      { calls: [], chunks: () => callWithTextChunks('c1', 'invoke', '{"name":"session_digest","args":{"text":"总结"}}') },
      { calls: [], chunks: () => textChunks('不该到这') },
    ]);
    c.ctx.tools.register(digestDef as never);
    c.ctx.tools.register({ name: 'invoke', execute: () => ({ ok: true, submit: { result: '总结', status: 'completed', via: 'session_digest' } }) });
    const rc = await c.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['read', 'invoke'], deferred: ['session_digest'],
      deliverable: CONTRACT, meta: { deliverable: CONTRACT },
    });
    expect(rc.steps).toHaveLength(1);
    expect(rc.submission?.via).toBe('session_digest');
    // D：真越面（不在请求面也不在延迟面）照拦，纠错文案点名延迟面（模型据此找到 invoke 路径）
    const d = await boot([
      { calls: [], chunks: () => callWithTextChunks('c1', 'write', '{"file_path":"x"}') },
      { calls: [], chunks: () => textChunks('答') },
    ]);
    let writeRan = false;
    d.ctx.tools.register({ name: 'write', execute: () => { writeRan = true; return { ok: true }; } });
    const rd = await d.ctx.agentLoop.run({
      model: 'mock-1', messages: USER('q'), tools: ['read', 'invoke'], deferred: ['session_digest'],
    });
    expect(writeRan).toBe(false);
    const denied = rd.steps[0]!.toolResults[0]!;
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('工具 write 不在本 run 工具面');
    expect(denied.error).toContain('本轮另可经 invoke 按名调用：session_digest');
  });
});

