// submit.test.ts —— cr-1918 submit 工具行：参数归一 + 提交载荷 + 指引段门控
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as submitRow from '../src/index';

const booted: { fibers: Fiber[] }[] = [];
/** 任务会话 run 的调用身份（cr-1931：driveRun 把派生的投递契约透传进 call.meta） */
const TASK_CALL = { meta: { deliverable: { kind: 'result', via: 'submit', stop: true } } } as any;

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
    const r = await tool!.execute({ result: '  答案  ' }, TASK_CALL);
    expect(r).toEqual({ ok: true, submit: { result: '答案', status: 'completed' } });
  });

  it('cr-1931 / cr-1939 授权守卫与可见性同一谓词：无契约且非任务会话 → ok:false 拒；契约指名别的载体 → 拒（与 discover 同判）；任务会话身份在场、无 meta.deliverable → 受理', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit')!;
    const r = await tool!.execute({ result: '答案' }, {} as any);
    expect(r.ok).toBe(false);
    expect((r as any).submit).toBeUndefined();
    expect(String((r as any).error)).toContain('投递契约');
    // 契约指名别的载体 → 拒并指路（此前受理——一份机制会按 via 丢弃的提交，只会让模型误以为已交付）
    const other = await tool!.execute({ result: '答案' }, { meta: { deliverable: { kind: 'summary', via: 'session_digest' } } } as any);
    expect(other.ok).toBe(false);
    expect(String((other as any).error)).toContain('其他载体');
    // 任务会话身份在场、无 meta.deliverable（宿主直调 / 存量缺派生）→ 受理：看得见即调得到
    const byIdentity = await tool!.execute({ result: '答案' }, { sessionOrigin: 'task' } as any);
    expect(byIdentity.ok).toBe(true);
    expect((await tool!.execute({ result: '答案' }, { sessionOrigin: 'subagent' } as any)).ok).toBe(true);
    // discover 同一函数：四组上下文与守卫逐一同判
    expect(tool!.discover!({ toolMode: 'tc-base', sessionOrigin: 'task' })).toBe(true);
    expect(tool!.discover!({ toolMode: 'tc-base', meta: { deliverable: { kind: 'summary', via: 'session_digest' } } })).toBe(false);
    expect(tool!.discover!({ toolMode: 'tc-base', meta: { deliverable: { kind: 'result', via: 'submit' } } })).toBe(true);
    expect(tool!.discover!({ toolMode: 'tc-base', meta: { deliverable: { kind: 'result' } } })).toBe(false);
    // 词形归一并源（cr-1939 deliverableOf）：脏值当缺席——空 kind / 非对象不算契约
    expect(tool!.discover!({ toolMode: 'tc-base', meta: { deliverable: { kind: '', via: 'submit' } } })).toBe(false);
    expect(tool!.discover!({ toolMode: 'tc-base', meta: { deliverable: 'submit' } })).toBe(false);
  });


  it('blocked + artifacts（空串滤除、非字符串滤除；无产出物不带键）', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit')!;
    const r = await tool!.execute({ result: '卡在鉴权', status: 'blocked', artifacts: ['out.md', '', 7, 'https://x'] }, TASK_CALL);
    expect(r).toEqual({ ok: true, submit: { result: '卡在鉴权', status: 'blocked', artifacts: ['out.md', 'https://x'] } });
    const noArt = await tool!.execute({ result: 'ok', artifacts: [] }, TASK_CALL);
    expect((noArt as any).submit).toEqual({ result: 'ok', status: 'completed' });
  });

  it('result 为空 → ok:false 纠错回填（无 submit 键，run 继续）', async () => {
    const ctx = await boot();
    const tool = ctx.tools.list().find((t) => t.name === 'submit')!;
    const r = await tool!.execute({ result: '   ' }, TASK_CALL);
    expect(r.ok).toBe(false);
    expect((r as any).submit).toBeUndefined();
  });

  it('GUIDELINES_SUBMIT 段（cr-1931）：门控 = run 带投递契约 ∧ via 命中/未指名 ∧ submit 能力在场；任一缺席空串', async () => {
    const ctx = await boot();
    const section = (ctx.agentLoop as any).promptSections.get('GUIDELINES_SUBMIT');
    expect(section).toBeDefined();
    const text = section.text as (req: any) => string;
    const d = { kind: 'result', via: 'submit', stop: true };
    expect(text({ agent: 'a', tools: ['read', 'submit'], deliverable: d })).toContain('显式提交');
    expect(text({ agent: 'a', tools: ['read', 'submit'], deliverable: { kind: 'result' } })).toContain('显式提交'); // via 未指名
    // 工具名在请求面但无契约（工具名不是机制标记）→ 不注入
    expect(text({ agent: 'a', tools: ['read', 'submit'] })).toBe('');
    // 契约指名别的载体 → 不注入
    expect(text({ agent: 'a', tools: ['read', 'submit'], deliverable: { kind: 'summary', via: 'session_digest' } })).toBe('');
    // 契约在但载体能力不在场（行未装）→ 不教一个调不到的工具
    expect(text({ agent: 'a', tools: ['read'], deliverable: d })).toBe('');
  });
});
