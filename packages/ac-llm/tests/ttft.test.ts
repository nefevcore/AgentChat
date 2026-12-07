import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import { LlmHttpError } from 'ac-error-core';
import type { LlmChatInput, LlmProvider, LlmStreamChunk } from 'ac-llm';
import { LlmService, TTFT_WINDOW } from '../src/service';

// ---- 首字延迟（TTFT）遥测（cr-1631）----
// 背景：provider 健康面（cr-99）只有 lastError，首字延迟零遥测——elapsedMs
// 是整段流时间（被输出长度主导），llm/delta-start 是调用起点而非首字。
// 本测试锁定：计时起点 = 本次尝试的请求发起；终点 = 首个有效载荷片
// （非空正文/推理/工具分片——usage/收尾片不算）；按 provider 入滚动窗口，
// stats 透出 lastMs/p50Ms/p95Ms。时钟可控（Date.now 桩）：provider 在产出
// 片前推进时钟 = 模拟该片到达延迟，样本确定、断言精确。

let now = 1_000_000;

/** 时钟推进（毫秒）——scripted provider 产出片前调用 = 该片到达延迟 */
function advance(ms: number): void {
  now += ms;
}

interface ScriptPiece {
  chunk: LlmStreamChunk;
  /** 产出本片前推进时钟（毫秒）——模拟该片到达延迟 */
  afterMs?: number;
}

function scriptedProvider(script: ScriptPiece[]): LlmProvider {
  return {
    stream: async function* (): AsyncIterable<LlmStreamChunk> {
      for (const piece of script) {
        if (piece.afterMs) advance(piece.afterMs);
        yield piece.chunk;
      }
    },
  };
}

/** undici 网络层瞬时失败的标准形状（router.test 同款） */
function undiciError(): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect ECONNRESET 1.2.3.4:443'), { code: 'ECONNRESET' }),
  });
}

function providerRow(name: string, provider: LlmProvider) {
  return {
    name: `mock-${name}`,
    inject: ['llm'],
    apply(ctx: Context) {
      ctx.llm.register(name, () => provider, { models: [name] });
    },
  };
}

const USER = [{ role: 'user' as const, content: 'hi' }];
const booted: { fibers: Fiber[] }[] = [];

/** 直挂 LlmService（短退避：重试用例零等待） */
async function boot(rows: unknown[]) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const router = ctx.plugin(LlmService, { transientRetry: { retries: 1, backoffMs: [0] } });
  await router;
  fibers.push(router);
  for (const row of rows) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ fibers });
  return ctx;
}

function ttftOf(ctx: Context, name: string) {
  return ctx.llm.stats().find((s) => s.name === name)?.ttft;
}

beforeEach(() => {
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of fibers) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('provider 首字延迟遥测（cr-1631：dispatch 首个有效载荷片 → 滚动窗口 → stats）', () => {
  it('首字 = 首个有效载荷片：usage 片不算，计时到首个 reasoning 片', async () => {
    const ctx = await boot([providerRow('thinker', scriptedProvider([
      { chunk: { delta: '', usage: { prompt: 3, completion: 0 } } }, // Anthropic message_start 形态
      { chunk: { delta: '', reasoning: '想' }, afterMs: 400 },
      { chunk: { delta: '答' }, afterMs: 100 },
    ]))]);
    await ctx.llm.chat({ provider: 'thinker', model: 'thinker', messages: USER });
    expect(ttftOf(ctx, 'thinker')).toEqual({ samples: 1, lastMs: 400, p50Ms: 400, p95Ms: 400, at: 1_000_400 });
  });

  it('工具分片可作首字；只出收尾片的空响应流无样本（键缺席）', async () => {
    const ctx = await boot([
      providerRow('tooler', scriptedProvider([{ chunk: { delta: '', toolCalls: [{ index: 0, id: 'tc', name: 'read' }] }, afterMs: 250 }])),
      providerRow('empty', scriptedProvider([{ chunk: { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 0 } }, afterMs: 300 }])),
    ]);
    await ctx.llm.chat({ provider: 'tooler', model: 'tooler', messages: USER });
    await ctx.llm.chat({ provider: 'empty', model: 'empty', messages: USER });
    expect(ttftOf(ctx, 'tooler')?.lastMs).toBe(250);
    expect(ttftOf(ctx, 'empty')).toBeUndefined();
  });

  it('stream() 路径同计（不经 chat 聚合）', async () => {
    const ctx = await boot([providerRow('streamer', scriptedProvider([{ chunk: { delta: '直答' }, afterMs: 120 }]))]);
    const chunks: LlmStreamChunk[] = [];
    for await (const chunk of ctx.llm.stream({ provider: 'streamer', model: 'streamer', messages: USER })) chunks.push(chunk);
    expect(chunks).toHaveLength(1);
    expect(ttftOf(ctx, 'streamer')?.lastMs).toBe(120);
  });

  it('重试：样本只计成功尝试（请求发起 → 首字），失败尝试与退避不计入', async () => {
    const calls = { attempts: 0 };
    const ctx = await boot([providerRow('flaky', {
      stream: async function* (): AsyncIterable<LlmStreamChunk> {
        calls.attempts += 1;
        if (calls.attempts === 1) {
          advance(700);
          throw undiciError();
        }
        advance(250);
        yield { delta: 'ok' };
        yield { delta: '', stopReason: 'stop' };
      },
    })]);
    const result = await ctx.llm.chat({ model: 'flaky', messages: USER });
    expect(result.text).toBe('ok');
    expect(calls.attempts).toBe(2);
    expect(ttftOf(ctx, 'flaky')).toMatchObject({ samples: 1, lastMs: 250 });
  });

  it('首字前失败无样本（lastError 照记）；首字后断流样本仍入窗', async () => {
    const ctx = await boot([
      providerRow('authfail', {
        stream: async function* (): AsyncIterable<LlmStreamChunk> {
          advance(90);
          throw new LlmHttpError(401, 'LLM HTTP 401: bad key');
        },
      }),
      providerRow('midstream', {
        stream: async function* (): AsyncIterable<LlmStreamChunk> {
          advance(120);
          yield { delta: '半' };
          advance(500);
          throw undiciError();
        },
      }),
    ]);
    await expect(ctx.llm.chat({ model: 'authfail', messages: USER })).rejects.toThrow('LLM HTTP 401');
    const result = await ctx.llm.chat({ model: 'midstream', messages: USER });
    expect(result.streamError).toContain('fetch failed');
    expect(ttftOf(ctx, 'authfail')).toBeUndefined();
    expect(ttftOf(ctx, 'midstream')).toMatchObject({ samples: 1, lastMs: 120 });
  });

  it('滚动窗口：超窗逐最旧；lastMs = 最近一次，p50/p95 = 最近秩', async () => {
    // 窗口口径 = 64（变则同步更新下方期望）
    expect(TTFT_WINDOW).toBe(64);
    let call = 0;
    const ctx = await boot([providerRow('steady', {
      stream: async function* (): AsyncIterable<LlmStreamChunk> {
        call += 1;
        advance(call * 10); // 第 i 次调用的首字延迟 = 10i ms
        yield { delta: 'x' };
      },
    })]);
    const calls = TTFT_WINDOW + 6;
    for (let i = 0; i < calls; i++) await ctx.llm.chat({ model: 'steady', messages: USER });
    // 保留第 7..70 次 → 延迟 70..700（步长 10）：p50 = 第 32 位 380，p95 = 第 61 位 670
    expect(ttftOf(ctx, 'steady')).toMatchObject({ samples: TTFT_WINDOW, lastMs: 700, p50Ms: 380, p95Ms: 670 });
  });
});
