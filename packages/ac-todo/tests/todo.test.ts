// ============================================================
// packages/ac-todo/tests/todo.test.ts —— todo 工具测试
//
// 后端行全链路（UI 行装配面见 ac-client-ui-todo/tests）：
// · write 整表全量重写 / read 查看（经 ctx.tools.execute 真注册面）
// · action 缺省推定（带 todos = write——程序化直传漏 action 高频）
// · 桶隔离（conversationId ?? agentId——桶互不串扰）
// · 域校验（非数组 / 空条目 / 非法 status / 上限 / 缺身份）
// · agentStore 落盘形状；卸载级联回收工具
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as todoRow from '../src/index.ts';

/** 内存 agentStore 桩（接口对齐 ac-retired-types 墓碑面） */
class MemoryAgentStore extends Service {
  private data = new Map<string, unknown>();
  constructor(ctx: Context) { super(ctx, 'agentStore'); }
  readEntry<T>(id: string, key: string): T | undefined {
    return this.data.get(id + '::' + key) as T | undefined;
  }
  saveEntry(id: string, key: string, value: unknown): void {
    this.data.set(id + '::' + key, value);
  }
}

interface TodoOut { count?: number; todos?: Array<{ content: string; status: string }>; summary?: string; adjusted?: string[] }
interface ExecRes extends ToolResult { output?: TodoOut }

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot(): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow, MemoryAgentStore, todoRow]) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

function exec(ctx: Context, args: Record<string, unknown>, call: Record<string, unknown> = {}) {
  return ctx.tools.execute({ name: 'todo', args, ...call } as never) as Promise<ExecRes>;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('todo 工具 · write/read 全链路', () => {
  it('write 返回计数摘要（无整表回显）→ read 回读全量一致', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [
      { content: '写测试', status: 'in_progress' },
      { content: '跑测试', status: 'pending' },
    ] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.count).toBe(2);
    expect(w.output?.summary).toBe('0/2 已完成，1 进行中');
    expect(w.output?.todos).toBeUndefined(); // write 不回显整表——read 才是读通道

    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.ok).toBe(true);
    expect(r.output?.count).toBe(2);
    expect(r.output?.todos?.[0]).toEqual({ content: '写测试', status: 'in_progress' });
    expect(r.output?.todos?.[1]).toEqual({ content: '跑测试', status: 'pending' });
  });

  it('status 缺省 pending；content trim 归一', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [{ content: '  任务  ' }] }, { agentId: 'a1' });
    expect(w.ok).toBe(true);
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1' });
    expect(r.output?.todos?.[0]).toEqual({ content: '任务', status: 'pending' });
  });

  it('空数组 = 清空清单（read 回到 0 条）', async () => {
    const ctx = await boot();
    await exec(ctx, { action: 'write', todos: [{ content: 'x' }] }, { agentId: 'a1', conversationId: 'c1' });
    const w = await exec(ctx, { action: 'write', todos: [] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.summary).toBe('清单已清空');
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.count).toBe(0);
  });

  it('action 缺省推定：带 todos = write，不带 = read', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { todos: [{ content: '缺省 action' }] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.count).toBe(1);
    const r = await exec(ctx, {}, { agentId: 'a1', conversationId: 'c1' });
    expect(r.ok).toBe(true);
    expect(r.output?.count).toBe(1);
  });

  it('write 无 todos 参数 → ok:false（域规则违反收敛为错误结果）', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'write' }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('todos');
  });

  it('未知 action → 报错（回显非法值）', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'clear' }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('clear');
  });
});

describe('todo 工具 · 桶隔离（conversationId ?? agentId）', () => {
  it('同 Agent 不同会话桶互不串扰；无会话键回落 agentId 桶', async () => {
    const ctx = await boot();
    await exec(ctx, { action: 'write', todos: [{ content: '会话一任务' }] }, { agentId: 'a1', conversationId: 'c1' });
    await exec(ctx, { action: 'write', todos: [{ content: '会话二任务' }, { content: '另一条' }] }, { agentId: 'a1', conversationId: 'c2' });
    const r1 = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    const r2 = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c2' });
    expect(r1.output?.todos?.map((t) => t.content)).toEqual(['会话一任务']);
    expect(r2.output?.count).toBe(2);
    // 无 conversationId → 回落 agentId 桶（独立于任一会话桶）
    const r3 = await exec(ctx, { action: 'read' }, { agentId: 'a1' });
    expect(r3.output?.count).toBe(0);
  });

  it('不同 Agent 同名会话键不串扰（桶按 agentId × key 归属）', async () => {
    const ctx = await boot();
    await exec(ctx, { action: 'write', todos: [{ content: '甲的任务' }] }, { agentId: 'a1', conversationId: 'shared' });
    await exec(ctx, { action: 'write', todos: [{ content: '乙的任务' }] }, { agentId: 'a2', conversationId: 'shared' });
    const r1 = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'shared' });
    const r2 = await exec(ctx, { action: 'read' }, { agentId: 'a2', conversationId: 'shared' });
    expect(r1.output?.todos?.[0]?.content).toBe('甲的任务');
    expect(r2.output?.todos?.[0]?.content).toBe('乙的任务');
  });
});

describe('todo 工具 · 域校验与边界', () => {
  it('todos 非数组 → 报错', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'write', todos: '不是数组' }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('数组');
  });

  it('content 空 / 非字符串 → 报错', async () => {
    const ctx = await boot();
    const r1 = await exec(ctx, { action: 'write', todos: [{ content: '   ' }] }, { agentId: 'a1' });
    expect(r1.ok).toBe(false);
    const r2 = await exec(ctx, { action: 'write', todos: [{ content: 123 }] }, { agentId: 'a1' });
    expect(r2.ok).toBe(false);
  });

  it('非法 status → 报错（含非法值回显；done 已是 completed 别名，用 finished）', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'write', todos: [{ content: 'x', status: 'finished' }] }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('finished');
  });

  it('cancelled 第四态：写入/回读/摘要计数（不再相关 ≠ completed ≠ 删除）', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [
      { content: '做完的', status: 'completed' },
      { content: '不再做', status: 'cancelled' },
      { content: '继续的' },
    ] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.summary).toBe('1/3 已完成，1 已取消');
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.todos?.[1]).toEqual({ content: '不再做', status: 'cancelled' });
  });

  it('多项 in_progress 并行 → 接受（无 at-most-one 限制）', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'write', todos: [
      { content: '甲', status: 'in_progress' },
      { content: '乙', status: 'in_progress' },
    ] }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.ok).toBe(true);
    const back = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(back.output?.todos?.filter((t) => t.status === 'in_progress').length).toBe(2);
  });

  it('超 50 条上限 → 报错', async () => {
    const ctx = await boot();
    const many = Array.from({ length: 51 }, (_, i) => ({ content: 't' + i }));
    const r = await exec(ctx, { action: 'write', todos: many }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('50');
  });

  it('缺 agentId（宿主直调）→ 拒绝执行', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { action: 'read' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('agentId');
  });
});

describe('todo 工具 · 条目键名/状态别名归一（cr-2230，Claude Code 键名修复先例）', () => {
  it('正文别名 title/description/step/subject → content；adjusted 回报；回读为规范形态', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [
      { title: '用 title 写的', status: 'pending' },
      { description: 'Gemini 式 description' },
      { step: 'Codex 式 step' },
      { subject: 'Claude Task 式 subject' },
    ] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.adjusted).toEqual([
      'todos[0].title→content',
      'todos[1].description→content',
      'todos[2].step→content',
      'todos[3].subject→content',
    ]);
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.todos).toEqual([
      { content: '用 title 写的', status: 'pending' },
      { content: 'Gemini 式 description', status: 'pending' },
      { content: 'Codex 式 step', status: 'pending' },
      { content: 'Claude Task 式 subject', status: 'pending' },
    ]);
  });

  it('状态别名 done/deleted/canceled/in-progress/inProgress → 四态；adjusted 回报', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [
      { content: 'a', status: 'done' },
      { content: 'b', status: 'deleted' },
      { content: 'c', status: 'canceled' },
      { content: 'd', status: 'in-progress' },
      { content: 'e', status: 'inProgress' },
    ] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.summary).toBe('1/5 已完成，2 进行中，2 已取消');
    expect(w.output?.adjusted).toEqual([
      'todos[0].status done→completed',
      'todos[1].status deleted→cancelled',
      'todos[2].status canceled→cancelled',
      'todos[3].status in-progress→in_progress',
      'todos[4].status inProgress→in_progress',
    ]);
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.todos?.map((t) => t.status)).toEqual(['completed', 'cancelled', 'cancelled', 'in_progress', 'in_progress']);
  });

  it('规范键优先：content 非空时不看别名且无 adjusted；content 空白回落 title 并报 adjusted', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [{ content: '规范的', title: '不该用' }] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.adjusted).toBeUndefined();
    const w2 = await exec(ctx, { action: 'write', todos: [{ content: '  ', title: '回落的' }] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w2.ok).toBe(true);
    expect(w2.output?.adjusted).toEqual(['todos[0].title→content']);
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.todos?.[0]).toEqual({ content: '回落的', status: 'pending' });
  });

  it('多别名并存按声明序首见非空者胜（title 先于 description）', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: [{ title: '', description: 'd', step: 's' }] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.adjusted).toEqual(['todos[0].description→content']);
  });

  it('字符串条目（Goose 式纯文本）→ content，报 todos[i]: string→content', async () => {
    const ctx = await boot();
    const w = await exec(ctx, { action: 'write', todos: ['纯文本任务'] }, { agentId: 'a1', conversationId: 'c1' });
    expect(w.ok).toBe(true);
    expect(w.output?.adjusted).toEqual(['todos[0]: string→content']);
    const r = await exec(ctx, { action: 'read' }, { agentId: 'a1', conversationId: 'c1' });
    expect(r.output?.todos?.[0]).toEqual({ content: '纯文本任务', status: 'pending' });
  });

  it('别名全缺 / 非对象非字符串 / 枚举外的 blocked → 仍报错', async () => {
    const ctx = await boot();
    const r1 = await exec(ctx, { action: 'write', todos: [{ note: '没有正文键' }] }, { agentId: 'a1' });
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain('content');
    const r2 = await exec(ctx, { action: 'write', todos: [42] }, { agentId: 'a1' });
    expect(r2.ok).toBe(false);
    // blocked 是 Gemini/Copilot 的真实状态而非别名——本仓未采纳（档 3 候选），仍拒
    const r3 = await exec(ctx, { action: 'write', todos: [{ content: 'x', status: 'blocked' }] }, { agentId: 'a1' });
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('blocked');
  });
});

describe('todo 工具 · 持久化与卸载', () => {
  it('清单经 agentStore 落盘（entry key todo，桶含 updatedAt）', async () => {
    const ctx = await boot();
    await exec(ctx, { action: 'write', todos: [{ content: '落盘验证' }] }, { agentId: 'a1', conversationId: 'c1' });
    const stored = ctx.agentStore.readEntry<{ version: 1; buckets: Record<string, { items: unknown[]; updatedAt: string }> }>('a1', 'todo');
    expect(stored).toBeDefined();
    expect(stored!.version).toBe(1);
    expect(Object.keys(stored!.buckets)).toContain('c1');
    expect(stored!.buckets['c1']!.items[0]).toEqual({ content: '落盘验证', status: 'pending' });
  });

  it('卸载级联：dispose todo 行 → 工具从注册面消失', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of [toolsRow, llmRow, loopRow, MemoryAgentStore, todoRow]) {
      const fiber = ctx.plugin(row as any);
      await fiber;
      fibers.push(fiber);
    }
    expect(ctx.tools.has('todo')).toBe(true);
    await fibers[4].dispose(); // 摘 todo 行
    expect(ctx.tools.has('todo')).toBe(false);
    await fibers[0].dispose();
    await fibers[1].dispose();
  });
});
