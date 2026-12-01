// ============================================================
// cr-1504 / ISSUE-41：run_code 的外层执行超时不得架空内部墙钟
//
// 现场：ac-tools 缺省 120s（cr-1384）先于 run_code 自带的 maxWallMs
//（缺省 720s）到点——长编排 120s 被砍断、context 全额重发（11-29/11-30
// 各 4 例，每例 ~20 万 token）。修法：run_code def 声明 timeoutMs: 0（外层
// 不限，交给自带墙钟）。本测试锁两件事：① def 的 timeoutMs 恒为 0（有人
// 删掉即红——无论换成什么硬编码值，defaultMaxWallMs 调大时都会再次架空）；
// ② 超时文案面向模型可行动——不再指向 ToolDefinition 字段 timeoutMs
//（对调用方不可见不可改的旋钮）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as agentsRow from 'ac-agents';
import * as runCodeRow from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, agentsRow] as unknown[]) {
    fibers.push(await ctx.plugin(row as any));
  }
  ctx.agents.register({ id: 'tester', model: 'm' });
  fibers.push(await ctx.plugin(runCodeRow as any));
  const entry = { ctx, fibers };
  booted.push(entry);
  return entry;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  }
});

describe('cr-1504 / ISSUE-41：外层超时不架空 run_code 墙钟', () => {
  it('run_code 注册 def 的 timeoutMs 恒为 0（外层不限，墙钟由工具自管）', async () => {
    const { ctx } = await boot();
    const def = ctx.tools.get('run_code');
    expect(def).toBeDefined();
    // 判别式：删掉声明 → undefined → 回落 ac-tools 缺省 120s → ISSUE-41 复活
    expect(def!.timeoutMs).toBe(0);
  });

  it('超时文案面向模型可行动：不指向 ToolDefinition 字段 timeoutMs', async () => {
    const { ctx } = await boot();
    ctx.tools.register({
      name: 'hang-1504', timeoutMs: 30,
      async execute() { await new Promise((r) => setTimeout(r, 5_000)); return { ok: true }; },
    });
    const out = await ctx.tools.execute({ name: 'hang-1504' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('超时');
    expect(out.error).toContain('hang-1504');
    // 旧文案「请声明 timeoutMs」把模型引向不存在的旋钮——不得回潮
    expect(out.error).not.toContain('声明 timeoutMs');
  });
});
