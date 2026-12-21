// submit.test.ts —— cr-1918 submit 工具行：参数归一 + 提交载荷 + 指引段门控
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as submitRow from '../src/index';

const booted: { fibers: Fiber[] }[] = [];

async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  // agent-loop inject [llm, tools]——依赖行先装，否则服务不激活（ctx.agentLoop 缺席）
  for (const row of [toolsRow, llmRow, loopRow, submitRow]) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('cr-1918 submit 工具行', () => {
  it('注册名 submit；最小提交 = { result, status: completed }', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit');
    expect(tool).toBeDefined();
    const r = await tool!.execute({ result: '  答案  ' }, {} as any);
    expect(r).toEqual({ ok: true, submit: { result: '答案', status: 'completed' } });
  });

  it('blocked + artifacts（空串滤除、非字符串滤除；无产出物不带键）', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit')!;
    const r = await tool!.execute({ result: '卡在鉴权', status: 'blocked', artifacts: ['out.md', '', 7, 'https://x'] }, {} as any);
    expect(r).toEqual({ ok: true, submit: { result: '卡在鉴权', status: 'blocked', artifacts: ['out.md', 'https://x'] } });
    const noArt = await tool!.execute({ result: 'ok', artifacts: [] }, {} as any);
    expect((noArt as any).submit).toEqual({ result: 'ok', status: 'completed' });
  });

  it('result 为空 → ok:false 纠错回填（无 submit 键，run 继续）', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit')!;
    const r = await tool!.execute({ result: '   ' }, {} as any);
    expect(r.ok).toBe(false);
    expect((r as any).submit).toBeUndefined();
  });

  it('GUIDELINES_SUBMIT 段：submit 在请求面才注入，否则空串', async () => {
    const ctx = await boot();
    const section = (ctx.agentLoop as any).promptSections.get('GUIDELINES_SUBMIT');
    expect(section).toBeDefined();
    const text = section.text as (req: any) => string;
    expect(text({ agent: 'a', tools: ['read', 'submit'] })).toContain('显式提交');
    expect(text({ agent: 'a', tools: ['read'] })).toBe('');
  });
});
