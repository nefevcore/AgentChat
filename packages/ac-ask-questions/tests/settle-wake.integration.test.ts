// ============================================================
// ac-ask-questions/tests/settle-wake.integration.test.ts —— 收束-唤醒全链路
//
// loop + durable-interaction + ask-questions 同装配（mock provider）。
// cr-1610（run-state-conversation-buckets）：run 无等人态——
//   · ask 步 → 模型自然停 → run 正常收束；此后作答 → late-reply deliver 唤醒
//   · run 仍在跑时作答 → steer 步边界注入（同 run 续走，不回投）
//   · 收束后无人作答 → 交互保持 pending，不设期限
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as diRow from 'ac-durable-interaction';
import * as askRow from '../src/index.ts';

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

function toolCallChunks(id: string, name: string, args: string): LlmStreamChunk[] {
  return [
    { delta: '', toolCalls: [{ index: 0, id, name }] },
    { delta: '', toolCalls: [{ index: 0, argumentsDelta: args }] },
    { delta: '', stopReason: 'tool_calls' },
  ];
}

const ASK_ARGS = JSON.stringify({ questions: [{ question: '选哪个？', options: ['A', 'B'] }] });

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

type Delivery = { agentId: string; message: string; options: Record<string, unknown> | undefined };
type ContextRow = { conversationId: string; agentId: string; content: string; source: string; payload?: unknown };

/** 行 boot：tools + llm + mock-provider + loop + di(memory) + ask（+ 可选 conversation / session 桩） */
async function boot(scripts: Script[], extra?: { deliveries?: Delivery[]; contexts?: ContextRow[] }) {
  counter = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [{ name: 'mock-provider', inject: ['llm'], apply(c: Context) { c.llm.register('mock', scriptedProvider(scripts), { models: ['mock-1'] }); } }, undefined],
    [loopRow, undefined],
    [diRow, { backend: 'memory' }],
    [askRow, undefined],
  ];
  if (extra?.deliveries) {
    const deliveries = extra.deliveries;
    const { Service } = await import('@agentchat/cordis');
    class ConvStub extends (Service as any) {
      constructor(c: any) { super(c, 'conversation'); }
      listRunning() { return []; }
      deliver(agentId: string, message: string, options?: Record<string, unknown>) { deliveries.push({ agentId, message, options }); return Promise.resolve({}); }
    }
    rows.push([ConvStub, undefined]);
  }
  if (extra?.contexts) {
    const contexts = extra.contexts;
    const { Service } = await import('@agentchat/cordis');
    class SessionStub extends (Service as any) {
      constructor(c: any) {
        super(c, 'session');
        // cr-1251：消费点桥——steer 注入行经 loop/inject-consumed 落账（模拟 ledger）；
        // 提问行仍走 recordContext（ask 发起体）
        c.on('loop/inject-consumed', (agent: string, conversationId: string, _runId: string, consumed: Array<{ message: { content?: unknown }; meta: { injectSource: string; payload?: unknown } }>) => {
          for (const it of consumed) contexts.push({ conversationId, agentId: agent ?? '', content: String(it.message.content ?? ''), source: it.meta.injectSource, payload: it.meta.payload });
        });
      }
      recordContext(conversationId: string, agentId: string, content: string, extra2: { source: string; payload?: unknown }) {
        contexts.push({ conversationId, agentId, content, source: extra2.source, payload: extra2.payload });
        return 'msg-x';
      }
    }
    rows.push([SessionStub, undefined]);
  }
  for (const [row, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(row as any) : ctx.plugin(row as any, config);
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

describe('ask_questions 收束-唤醒全链路', () => {
  it('ask 步 → 自然停收束（finish=stop，无挂起态）→ 此后作答 → late-reply deliver 唤醒', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'ask_questions', ASK_ARGS) };
    const s2: Script = { calls: [], chunks: () => textChunks('等你回复') };
    const deliveries: Delivery[] = [];
    const contexts: ContextRow[] = [];
    const { ctx } = await boot([s1, s2], { deliveries, contexts });
    const result = await ctx.agentLoop.run({
      model: 'mock-1',
      agent: 'bot',
      conversationId: 'conv1',
      messages: [{ role: 'user', content: '帮我选' }],
    });
    // run 正常收束：ask 步 + 收尾步两步即止——不存在「挂起中」的 run
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(2);
    expect(result.text).toBe('等你回复');
    const open = ctx.durableInteraction.listOpen({ key: 'conv1' })[0];
    expect(open).toMatchObject({ kind: 'ask_questions', owner: 'bot', state: 'pending' });
    expect(deliveries).toHaveLength(0);

    // 收束后作答：无活跃 run（steer 落空）→ late-reply deliver 回投一次
    ctx.durableInteraction.reply(open.id, { answers: ['A'] });
    await new Promise((r) => setTimeout(r, 80));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.agentId).toBe('bot');
    // cr-1520 C11：回投 = 事件（origin:'interaction'——机器重开 run 闭环）
    expect(deliveries[0]!.options).toMatchObject({ origin: 'interaction', conversationId: 'conv1' });
    expect(deliveries[0]!.message).toContain('已收到用户回答');
    expect(deliveries[0]!.message).toContain('「选哪个？」');
    // cr-1737：作答行展示数据面随投递（卡片 kind + 文案 + 问答载荷含关联键）——
    // 此前 late-reply 只带正文 → 前端把模型视角全文当机制事件行直出
    expect(deliveries[0]!.options).toMatchObject({
      display: {
        injectSource: 'durable-interaction', label: '已收到用户回答',
        payload: { interactionId: open.id, outcome: 'answered', answers: ['A'] },
      },
    });
    // 回投成功即消费对账（closed——boot 重放面不再重投）
    expect(ctx.durableInteraction.get(open.id)?.state).toBe('closed');
    // 提问行经 recordContext 落 context；答案行不经本面（由 deliver 入账）
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.content).toContain('[用户提问]');
    // 提问行载荷带关联键（与作答行同 interactionId——前端并卡依据）
    expect(contexts[0]!.payload).toMatchObject({ interactionId: open.id });
  });

  it('run 仍在跑时作答 → steer 步边界注入（同 run 续走，无 deliver 回投）', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'ask_questions', ASK_ARGS) };
    // s2 = 不依赖答案的长工具步（run 忙）；答案在其执行期间到达
    const s2: Script = { calls: [], chunks: () => toolCallChunks('c2', 'slow_probe', '{}') };
    const s3: Script = { calls: [], chunks: () => textChunks('收到答案，继续') };
    const deliveries: Delivery[] = [];
    const contexts: ContextRow[] = [];
    const { ctx } = await boot([s1, s2, s3], { deliveries, contexts });
    let probeStarted!: () => void;
    const started = new Promise<void>((r) => { probeStarted = r; });
    ctx.tools.register({
      name: 'slow_probe',
      description: '慢探针（制造忙步窗口）',
      parameters: { type: 'object', properties: {} },
      async execute() {
        probeStarted();
        await new Promise((r) => setTimeout(r, 300));
        return { ok: true, output: { done: true } };
      },
    });
    const running = ctx.agentLoop.run({
      model: 'mock-1',
      agent: 'bot',
      conversationId: 'conv-busy',
      messages: [{ role: 'user', content: '帮我选' }],
    });
    await started;
    const open = ctx.durableInteraction.listOpen({ key: 'conv-busy' })[0];
    expect(open).toBeTruthy();
    ctx.durableInteraction.reply(open.id, { answers: ['A'] });
    const result = await running;
    // 同 run 收束（无回投）：终文本来自答案注入后的续走步
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(3);
    expect(result.text).toBe('收到答案，继续');
    expect(deliveries).toHaveLength(0);
    // 答案进了下一步模型输入（steer 注入——步边界可见）
    const seen = s3.calls[0].messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    expect(seen).toContain('已收到用户回答');
    // 注入成功即消费对账；答案行由 loop 消费点落账（inject-consumed）
    expect(ctx.durableInteraction.get(open.id)?.state).toBe('closed');
    const answerRow = contexts.find((c) => c.content.includes('已收到用户回答'));
    expect(answerRow).toMatchObject({ conversationId: 'conv-busy', agentId: 'bot', source: 'durable-interaction' });
    // cr-1737：steer 与 late-reply 两路的作答展示数据面同一份
    expect(answerRow!.payload).toMatchObject({ interactionId: open.id, outcome: 'answered', answers: ['A'] });
  });

  it('收束后无人作答：交互保持 pending，不设期限（payload 无 noReply / noReplyDeadlineMs）', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'ask_questions', ASK_ARGS) };
    const s2: Script = { calls: [], chunks: () => textChunks('等你回复') };
    const { ctx } = await boot([s1, s2]);
    await ctx.agentLoop.run({
      model: 'mock-1',
      agent: 'bot',
      conversationId: 'conv-wait',
      messages: [{ role: 'user', content: '选' }],
    });
    const open = ctx.durableInteraction.listOpen({ key: 'conv-wait' })[0];
    expect(open).toBeTruthy();
    expect(open.deadline).toBeUndefined();
    const payload = open!.payload as Record<string, unknown>;
    expect(payload.noReply).toBeUndefined();
    expect(payload.noReplyDeadlineMs).toBeUndefined();
  });

  it('会话行未装（组合可选）：收束后作答只落记录（answered 悬置——boot 重放面接管），不回投', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'ask_questions', ASK_ARGS) };
    const s2: Script = { calls: [], chunks: () => textChunks('等你回复') };
    const { ctx } = await boot([s1, s2]);
    await ctx.agentLoop.run({ model: 'mock-1', agent: 'bot', conversationId: 'conv-norow', messages: [{ role: 'user', content: '选' }] });
    const open = ctx.durableInteraction.listOpen({ key: 'conv-norow' })[0];
    ctx.durableInteraction.reply(open!.id, { answers: ['A'] });
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.durableInteraction.get(open!.id)?.state).toBe('answered');
  });

  it('session 缺席：ask 步照常（context 行降级），run 自然收束', async () => {
    const s1: Script = { calls: [], chunks: () => toolCallChunks('c1', 'ask_questions', ASK_ARGS) };
    const s2: Script = { calls: [], chunks: () => textChunks('等你回复') };
    const { ctx } = await boot([s1, s2]);
    const result = await ctx.agentLoop.run({ model: 'mock-1', agent: 'bot', conversationId: 'conv-nosess', messages: [{ role: 'user', content: '选' }] });
    expect(result.finish).toBe('completed');
    expect(result.steps).toHaveLength(2);
    expect(ctx.durableInteraction.listOpen({ key: 'conv-nosess' })[0]).toBeTruthy();
  });
});
