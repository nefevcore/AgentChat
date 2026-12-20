// ============================================================
// ac-goal goal-round 驱动（cr-1050）：轮次记账 meta 贯通 + 等待态门；
// 补位点（cr-1695）：job/settled 补位在会话有在途 run 时挂到门收口点。
// 编排：真 cordis 树（tools/agent-loop/agentStore/jobs/goal）× 假
// conversation（记录投递）——驱动面收束即验，不跑真 LLM。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as jobsRow from 'ac-jobs';
import * as goalRow from '../src/index.ts';

const booted: { ctx: Context; fibers: Fiber[] }[] = [];
let delivered: Array<{ agent: string; message: string; options: Record<string, unknown> }> = [];

/** 假 conversation 实例登记（取用绕开 ctx.get 的服务代理形态） */
const fakes: FakeConversationService[] = [];

/** 假 conversation：记录 goal-round 投递（deliver 形状——主线/壳两方言叶同构）。
 *  active = 该会话有在途 run（isRunActive 面——cr-1695 补位点选择；置 undefined = 无该面的旧方言叶） */
class FakeConversationService extends Service {
  active = false;
  isRunActive: (() => boolean) | undefined = () => this.active;
  queued = new Set<string>();
  removed: string[] = [];
  constructor(ctx: Context) {
    super(ctx, 'conversation');
    fakes.push(this);
  }
  removeQueued(id: string): boolean {
    if (!this.queued.has(id)) return false;
    this.queued.delete(id);
    this.removed.push(id);
    return true;
  }
  deliver(agent: string, message: string, options: Record<string, unknown> = {}) {
    delivered.push({ agent, message, options });
    if (typeof options.requestId === 'string' && options.meta !== undefined) this.queued.add(options.requestId);
    return Promise.resolve({ kind: 'queued' });
  }
}

/** 假 agentStore：内存 entry 读写（goal 持久化面） */
class FakeAgentStoreService extends Service {
  private entries = new Map<string, unknown>();
  constructor(ctx: Context) {
    super(ctx, 'agentStore');
  }
  readEntry<T>(agentId: string, key: string): T | undefined {
    return this.entries.get(agentId + "///" + key) as T | undefined;
  }
  saveEntry(agentId: string, key: string, value: unknown): void {
    this.entries.set(agentId + "///" + key, value);
  }
}

async function boot(opts: { withJobs?: boolean } = {}) {
  delivered = [];
  fakes.length = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<unknown> = [toolsRow, llmRow, loopRow, FakeAgentStoreService, FakeConversationService];
  if (opts.withJobs !== false) rows.push(jobsRow);
  rows.push(goalRow);
  for (const row of rows) {
    const fiber = ctx.plugin(row as never, undefined as never);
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

/** 假 conversation 取用（isRunActive 面驱动） */
function conversationOf(): FakeConversationService {
  return fakes[0]!;
}

const tick = () => new Promise((r) => setTimeout(r, 20));

/** 会话门收口（conversation/run-settled emit——driveRun 收束尾、链跑已尽） */
function gateEmpties(ctx: Context) {
  ctx.emit('conversation/run-settled', { agentId: 'a', conversationId: 'user~a', run: 'run-x' });
}

/** owner 自杀一次：登记手动收束 job → jobs.kill（记 killedBy='owner'）→ 兑现 killed */
function ownerKills(ctx: Context, ownerAgentId: string, conversationId?: string) {
  const job = manualJob(ctx, ownerAgentId, conversationId, { status: 'killed', detail: 'signal: SIGKILL' });
  ctx.jobs.kill(ctx.jobs.list(ownerAgentId).at(-1)!.id, ownerAgentId);
  job.settle();
}

/** 模拟一次 run 收束（loop/after-run emit——驱动面唯一入口） */
function runSettles(
  ctx: Context,
  finish: 'completed' | 'max-steps' | 'error' | 'interrupted' = 'completed',
  meta?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) {
  ctx.emit('loop/after-run',
    { agent: 'a', conversationId: 'user~a', ...(meta ? { meta } : {}), ...(extra ?? {}) } as never,
    { steps: [], text: '', finish, usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 1 } } as never,
  );
}

/** 手动收束 job（settle 控制器；outcome 可定制——owner 自杀形态用） */
function manualJob(
  ctx: Context,
  ownerAgentId: string,
  conversationId?: string,
  outcome?: { status: 'completed' | 'killed'; detail?: string },
): { settle(): void } {
  let settle!: () => void;
  const done = new Promise<{ status: 'completed' | 'killed'; detail?: string }>((resolve) => {
    settle = () => resolve(outcome ?? { status: 'completed', detail: 'exit code: 0' });
  });
  ctx.jobs.start({
    kind: 'bash',
    label: 'manual',
    ownerAgentId,
    ...(conversationId ? { conversationId } : {}),
    run: () => ({ cancel: () => {}, done }),
  });
  return { settle };
}

describe('ac-goal goal-round 驱动（cr-1050）', () => {
  it('goal-round run 收束 → roundsDone+1 且续投下一轮（meta 轮号贯通）', async () => {
    const { ctx } = await boot();
    const goal = ctx.goals.create('a', 'user~a', '完成目标');
    expect(goal.roundsDone ?? 0).toBe(0);
    runSettles(ctx, 'completed', { 'goal-round': 1 });
    await new Promise((r) => setTimeout(r, 20));
    // 轮次记账 +1（壳侧 meta 贯通后 LoopRunRequest.meta 到达此处）
    expect(ctx.goals.currentOf('a', 'user~a')!.roundsDone).toBe(1);
    // 续投下一轮：Round 2/20（roundsDone+1）
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.message).toContain('Round: 2/20');
    expect(delivered[0]!.options.meta).toEqual({ 'goal-round': 2 }); // 轮次记账键
    expect(delivered[0]!.options).toMatchObject({ origin: 'goal' }); // cr-1520 C6：成因由事件信封 origin 承载（不再经 meta）
  });

  it('非 goal-round run 收束不记账，但 active 目标照常开轮（Round 1）', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    runSettles(ctx);
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.goals.currentOf('a', 'user~a')!.roundsDone ?? 0).toBe(0);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.message).toContain('Round: 1/20');
  });

  it('等待门：本 Agent 活跃 job 在途 → 暂缓；job settle → 续投下一轮', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    // owner 自杀形态（killedBy='owner'）：wakeup 不投完成通知，本面补位
    const job = manualJob(ctx, 'a', 'user~a', { status: 'killed', detail: 'signal: SIGKILL' });
    // kill 请求走 jobs.kill（记 killedBy='owner'），settle 再兑现 outcome
    const jobList = ctx.jobs.list('a');
    ctx.jobs.kill(jobList[0]!.id, 'a');
    void job;
    runSettles(ctx);
    await new Promise((r) => setTimeout(r, 20));
    // 等待门拦截：job 在途（stopping）不催轮
    expect(delivered).toHaveLength(0);
    job.settle();
    await new Promise((r) => setTimeout(r, 20));
    // job/settled 补位再评估：门开即投
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.message).toContain('Round: 1/20');
  });

  it('等待门只看本 Agent：他 Agent 的 job 不拦本会话开轮', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    manualJob(ctx, 'b', 'user~b'); // 他 Agent 在途
    runSettles(ctx);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toHaveLength(1);
  });

  it('jobs 行缺席（未装载）→ 无等待态照常投递（软依赖降级）', async () => {
    const { ctx } = await boot({ withJobs: false });
    ctx.goals.create('a', 'user~a', '完成目标');
    runSettles(ctx);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toHaveLength(1);
  });

  it('异常收束 → 自动暂停（回归：finish=error 不投轮）', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    runSettles(ctx, 'error');
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toHaveLength(0);
    const goal = ctx.goals.currentOf('a', 'user~a')!;
    expect(goal.status).toBe('paused');
    expect(goal.autoPausedReason).toContain('异常收束');
  });

  it('轮次上限 → 自动暂停（回归：maxRounds 达到不投轮）', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标', undefined, 1);
    runSettles(ctx, 'completed', { 'goal-round': 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toHaveLength(0);
    expect(ctx.goals.currentOf('a', 'user~a')!.status).toBe('paused');
  });

  it('paused/blocked 目标不驱动（回归）', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    ctx.goals.update('a', 'user~a', { status: 'paused' });
    runSettles(ctx);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toHaveLength(0);
  });

  it('cr-1695：在途 run 内 owner 自杀 → 补位不投（不排在它后面）；该 run 收束后由 after-run 主路径恰投一轮', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    const conversation = conversationOf();
    conversation.active = true; // 杀任务的 run 在途
    for (let i = 0; i < 3; i++) {
      ownerKills(ctx, 'a', 'user~a');
      await tick(); // 现场形态：逐次 kill（上一个 job 已收束再杀下一个）
    }
    // 回归：此前每 kill 一次即投一轮——3 条同号轮信排进该 run 的 next-turn 队列
    expect(delivered).toHaveLength(0);
    // run 收束：after-run 主路径评估等待门（job 已终态）→ 恰投一轮
    conversation.active = false;
    runSettles(ctx);
    await tick();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.message).toContain('Round: 1/20');
    // 轮信入队被链跑消费、链跑至目标收口 → 门收口：挂起的再评估不重复投
    ctx.goals.update('a', 'user~a', { status: 'completed' });
    gateEmpties(ctx);
    await tick();
    expect(delivered).toHaveLength(1);
  });

  it('cr-1695：after-run 已评估过门（job 在途 → 暂缓）、job 才收束 → 门收口补位恰投一轮（缺口唤醒不丢）', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    const conversation = conversationOf();
    conversation.active = true;
    const job = manualJob(ctx, 'a', 'user~a', { status: 'killed', detail: 'signal: SIGKILL' });
    ctx.jobs.kill(ctx.jobs.list('a')[0]!.id, 'a'); // stopping——job 在途
    runSettles(ctx); // after-run：等待门拦截（job 在途）不催轮
    await tick();
    expect(delivered).toHaveLength(0);
    job.settle(); // after-run 已过、run 收束尾仍在途 → 挂起不投
    await tick();
    expect(delivered).toHaveLength(0);
    conversation.active = false;
    gateEmpties(ctx); // 门收口 → 兑现再评估：门开即投
    await tick();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.message).toContain('Round: 1/20');
    gateEmpties(ctx); // 挂起一次性：兑现即摘
    await tick();
    expect(delivered).toHaveLength(1);
  });

  it('cr-1695：conversation 无 isRunActive 面（旧方言叶）→ 即时补位，行为不变', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    conversationOf().isRunActive = undefined;
    ownerKills(ctx, 'a', 'user~a');
    await tick();
    expect(delivered).toHaveLength(1);
  });

  it('cr-1903：归档整理 run（origin=archive / archive-review-request）收束不触发 goal-round', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    runSettles(ctx, 'completed', { origin: 'archive', 'archive-review-request': true }, { origin: 'archive' });
    await tick();
    expect(delivered).toHaveLength(0);
  });

  it('cr-1903：暂停/完成/删除目标撤销排队中的 goal-round；before-run 否决过期 goal-round run', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标');
    runSettles(ctx);
    await tick();
    expect(delivered).toHaveLength(1);
    const requestId = delivered[0]!.options.requestId;
    expect(typeof requestId).toBe('string');
    const conversation = conversationOf();
    expect(conversation.queued.has(requestId as string)).toBe(true);
    ctx.goals.update('a', 'user~a', { status: 'paused' });
    expect(conversation.removed).toEqual([requestId]);
    expect(conversation.queued.size).toBe(0);

    const call = { request: { agent: 'a', conversationId: 'user~a', meta: { 'goal-round': 2 } } };
    const vetoed = await (ctx as never as { waterfall(n: string, c: unknown, start: () => Promise<unknown>): Promise<{ finish: string }> })
      .waterfall('loop/before-run', call, async () => ({ finish: 'completed' }));
    expect(vetoed.finish).toBe('veto');

    ctx.goals.update('a', 'user~a', { status: 'active' });
    const allowed = await (ctx as never as { waterfall(n: string, c: unknown, start: () => Promise<unknown>): Promise<{ finish: string }> })
      .waterfall('loop/before-run', call, async () => ({ finish: 'completed' }));
    expect(allowed.finish).toBe('completed');
  });

  it('cr-1903：completed/delete 同样撤销排队中的 goal-round', async () => {
    const { ctx } = await boot();
    ctx.goals.create('a', 'user~a', '完成目标 1');
    runSettles(ctx);
    await tick();
    const first = delivered[0]!.options.requestId;
    ctx.goals.update('a', 'user~a', { status: 'completed' });
    expect(conversationOf().removed).toContain(first);

    ctx.goals.create('a', 'user~a', '完成目标 2');
    runSettles(ctx);
    await tick();
    const second = delivered[1]!.options.requestId;
    ctx.goals.remove('a', 'user~a');
    expect(conversationOf().removed).toContain(second);
  });
});

