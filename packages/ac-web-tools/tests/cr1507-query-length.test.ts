// ============================================================
// cr-1507 / ISSUE-37：web_search query 长度前置治理
//
// 现场：DeepSeek 搜索端点限 128 字符，超长 query 原样透传 → 400
// `'query' must be at most 128 characters` 抛给模型，模型不知上限在哪、
// 放弃搜索（11-27 实测 1 例）。修法：按 provider 判定截断到 128 并把
// 截断事实回执进 output（query_truncated + 原长）——模型可改写重搜。
// 只截 DeepSeek（服务端约束）；tavily 等无此限不碰。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as webToolsRow from '../src/index.ts';
import * as agentsRow from 'ac-agents';
import * as convSettingsRow from 'ac-conv-settings';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const tmps: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-webtools-1507-'));
  tmps.push(dir);
  return dir;
}

async function boot(provider: string) {
  const root = tmpRoot();
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [agentsRow, { root }],
    [convSettingsRow, { root }],
    // key 直配绕凭据链；provider 经行配置指定
    [webToolsRow, { provider, apiKeys: { deepseek: 'k', tavily: 'k' } }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts));
  }
  await Promise.all(fibers);
  booted.push({ ctx, fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

/** 打桩 fetch：记录请求体，按 provider 回最小合法响应 */
function stubFetch(): { bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal('fetch', async (_url: string | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return { bodies };
}

describe('cr-1507 / ISSUE-37：web_search query 长度前置治理', () => {
  it('DeepSeek：超 128 字符 → 截断到 128 发出，output 回执 query_truncated', async () => {
    const ctx = await boot('deepseek');
    const { bodies } = stubFetch();
    const long = '关键词'.repeat(100); // 300 字符
    const out = await ctx.tools.execute({ name: 'web_search', args: { query: long } });
    expect(out.ok).toBe(true);
    expect(String(bodies[0]!.query)).toHaveLength(128);
    expect((out.output as Record<string, unknown>).query_truncated).toBe(true);
    expect((out.output as Record<string, unknown>).query_original_length).toBe(300);
  });

  it('DeepSeek：≤128 字符 → 原样发出，无截断回执', async () => {
    const ctx = await boot('deepseek');
    const { bodies } = stubFetch();
    const out = await ctx.tools.execute({ name: 'web_search', args: { query: '短查询' } });
    expect(out.ok).toBe(true);
    expect(bodies[0]!.query).toBe('短查询');
    expect((out.output as Record<string, unknown>).query_truncated).toBeUndefined();
  });

  it('非 DeepSeek provider 不截（tavily 无此服务端约束）', async () => {
    const ctx = await boot('tavily');
    const { bodies } = stubFetch();
    const long = 'k'.repeat(200);
    const out = await ctx.tools.execute({ name: 'web_search', args: { query: long } });
    expect(out.ok).toBe(true);
    expect(String(bodies[0]!.query)).toHaveLength(200);
    expect((out.output as Record<string, unknown>).query_truncated).toBeUndefined();
  });
});
