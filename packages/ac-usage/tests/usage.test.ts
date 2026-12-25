// ============================================================
// ac-usage：after-run 记账（双轨聚合）+ 审计流水 + 卸载回收
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import { ARCHIVE_REVIEW_META, ARCHIVE_RUN_ORIGIN, DEFAULT_TZ, zonedDayKey, zonedHour } from 'ac-core-utils';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as agentsRow from 'ac-agents';
import * as usageRow from '../src/index.ts';
import type { UsageReportedEvent } from '../src/index.ts';

const tmps: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-usage-'));
  tmps.push(dir);
  return dir;
}

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot(root: string, tz?: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows = [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register(
          'mock',
          () => ({
            stream: async function* (_input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
              yield { delta: '好' };
              yield {
                delta: '',
                stopReason: 'stop', // 步级停因（cr-1619：原误写成 run 级词 completed）
                usage: { prompt: 10, completion: 3, total: 13, cacheHit: 6, cacheMiss: 4 },
              };
            },
          }),
          { models: ['mock-1'] },
        );
      },
    },
    loopRow,
    usageRow,
  ];
  for (const row of rows) {
    const fiber = row === usageRow ? ctx.plugin(row as any, { root, ...(tz !== undefined ? { tz } : {}) }) : ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  for (let i = 0; i < 1000; i++) {
    if ((ctx as any).usage) break;
    await new Promise((r) => setTimeout(r, 1));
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
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ac-usage 双轨记账', () => {
  it('after-run 记账：byAgent/byModel 聚合（累加轨 + 覆盖轨）+ 审计流水落盘', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }] });
    await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q2' }] });

    const a = ctx.usage.byAgent()['a'];
    expect(a.runs).toBe(2);
    expect(a.steps).toBe(2);
    expect(a.prompt).toBe(20); // 累加轨
    expect(a.completion).toBe(6);
    expect(a.total).toBe(26);
    expect(a.lastContextPrompt).toBe(10); // 覆盖轨（末 run 当次上下文）
    expect(a.cacheHit).toBe(12);
    expect(a.cacheMiss).toBe(8);
    expect(a.lastCacheHit).toBe(6); // 覆盖轨（末 run 缓存命中——不随 run 累加）
    expect(a.lastCacheMiss).toBe(4);
    expect(a.elapsedMs).toBeGreaterThanOrEqual(0); // API 计时累加轨（速率分母）

    const m = ctx.usage.byModel()['mock-1'];
    expect(m.runs).toBe(2);

    // 日期 × 模型交叉聚合（「按模型」堆叠图数据源）：同日两 run 同模型合并
    const dm = ctx.usage.byDayModel();
    expect(dm).toHaveLength(1);
    expect(dm[0]).toMatchObject({ model: 'mock-1', runs: 2, prompt: 20 });
    expect(dm[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // 日 × 小时交叉聚合（负载热力图，cr-1570）：同日同小时两 run 合并；ΣbyDayHour = byDay
    const dh = ctx.usage.byDayHour();
    expect(dh).toHaveLength(1);
    expect(dh[0]).toMatchObject({ runs: 2, prompt: 20, total: 26 });
    expect(dh[0].hour).toBe(zonedHour(new Date(), DEFAULT_TZ));
    expect(dh[0].date).toBe(zonedDayKey(new Date(), DEFAULT_TZ));
    const dayTotal = ctx.usage.byDay().reduce((s, d) => s + d.total, 0);
    expect(dh.reduce((s, h) => s + h.total, 0)).toBe(dayTotal);

    const totals = ctx.usage.totals();
    expect(totals.runs).toBe(2);
    expect(totals.prompt).toBe(20);
    expect(totals.elapsedMs).toBeGreaterThanOrEqual(0);

    // 审计流水：<root>/usage/usage-<date>.jsonl，两行
    const files = fs.readdirSync(path.join(root, 'usage')).filter((f) => f.endsWith('.jsonl'));
    expect(files).toHaveLength(1);
    const lines = fs
      .readFileSync(path.join(root, 'usage', files[0]), 'utf-8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ agent: 'a', model: 'mock-1', finish: 'completed' });
  });

  it('无 agent 的 run 记入 (anonymous) 桶', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    await ctx.agentLoop.run({ model: 'mock-1', messages: [{ role: 'user', content: 'q' }] });
    expect(ctx.usage.byAgent()['(anonymous)'].runs).toBe(1);
  });

  it('不落盘（M20）：meta[archive-review] 标记的整理 run 不记账不入流水', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 普通 run 1 次 + 归档整理 run（带标记）1 次 → 只有普通 run 入账
    await ctx.agentLoop.run({
      agent: 'a',
      model: 'mock-1',
      conversationId: 'a~user',
      messages: [{ role: 'user', content: 'q' }],
    });
    await ctx.agentLoop.run({
      agent: 'a',
      model: 'mock-1',
      conversationId: 'a~user',
      sender: 'a',
      source: 'event',
      meta: { [ARCHIVE_REVIEW_META]: true },
      messages: [{ role: 'user', content: '[归档整理] ……' }],
    });
    const a = ctx.usage.byAgent()['a'];
    expect(a.runs).toBe(1); // 整理 run 未记账
    expect(ctx.usage.byConversation()['a~user'].runs).toBe(1); // 桶 lastContextPrompt 未被整理上下文顶掉
    expect(ctx.usage.totals().runs).toBe(1);
    const files = fs.readdirSync(path.join(root, 'usage')).filter((f) => f.endsWith('.jsonl'));
    const lines = fs.readFileSync(path.join(root, 'usage', files[0]), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(1); // 审计流水无整理行
    expect(lines[0]).not.toContain('归档整理');
  });

  it('订阅即归属：卸载 usage 行 → 记账停止', async () => {
    const root = tmpRoot();
    const { ctx, fibers } = await boot(root);
    const usageFiber = fibers.at(-1)!;
    await usageFiber.dispose();
    await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }] });
    expect((ctx as any).usage).toBeUndefined();
    expect(fs.existsSync(path.join(root, 'usage'))).toBe(false);
  });
});

describe('ac-usage byPair（端点对分类）', () => {
  it('user⇄agent（conv=agent）/ agent⇄agent 对键（conv=a~b）/ 迁移行（conv=对方 agent）→ 端点对；群与未知名不进', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // agents 名册（byPair 分类判别用；usage 行不 inject，经 ctx.get 可选解析）
    const agentsFiber = ctx.plugin(agentsRow as any);
    await agentsFiber;
    booted[booted.length - 1].fibers.push(agentsFiber);
    ctx.agents.register({ id: 'alpha', model: 'mock-1' });
    ctx.agents.register({ id: 'beta', model: 'mock-1' });

    // ① user⇄alpha：conversationId 缺省 = agent
    await ctx.agentLoop.run({ agent: 'alpha', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'alpha' });
    // ② alpha⇄beta 委托（send_agent 对键形态）
    await ctx.agentLoop.run({ agent: 'beta', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'alpha~beta' });
    // ③ 迁移行：conv = 对方 agent（counterpart 落在 conversationId）
    await ctx.agentLoop.run({ agent: 'beta', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'alpha' });
    // ④ 群 gid / 未知名（singles sid）：不进端点对
    await ctx.agentLoop.run({ agent: 'alpha', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'g-111' });
    await ctx.agentLoop.run({ agent: 'alpha', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'sid-uuid' });
    // ⑤ 8.9 D4 端点轴：UUID 记账键——viewer 投影在场 = user 是会话一端
    //    （直答/独立会话）→ user⇄承载 agent；无投影（子 Agent 内部）不进
    const sid = '01a17121-9d98-7f58-9d0a-0c5f7381fdf9';
    fs.mkdirSync(path.join(root, 'viewer', 'sessions', sid), { recursive: true });
    await ctx.agentLoop.run({ agent: 'alpha', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: sid });
    await ctx.agentLoop.run({ agent: 'alpha', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: '0f0f0f0f-1111-2222-3333-444444444444' });

    const pairs = ctx.usage.byPair();
    // 端点对规范序 a ≤ b（classifyPair 单源；'alpha' < 'user'）
    const userPair = pairs.find((p) => p.a === 'alpha' && p.b === 'user');
    expect(userPair).toBeDefined();
    expect(userPair!.runs).toBe(2); // ① + ⑤投影在场（无投影 UUID 不并入）
    const ab = pairs.find((p) => (p.a === 'alpha' && p.b === 'beta'));
    expect(ab).toBeDefined();
    expect(ab!.runs).toBe(2); // ②（对键）+ ③（迁移行）合并同一端点对
    // ④ 群/未知名/无投影 UUID 无端点对（⑤投影 UUID 并入 user⇄alpha——总对数不变）
    expect(pairs.some((p) => p.a === 'g-111' || p.b === 'g-111')).toBe(false);
    expect(pairs.some((p) => p.a === 'sid-uuid' || p.b === 'sid-uuid')).toBe(false);
    expect(pairs.length).toBe(2);
  });

  it('byDayPair：日 × 端点对交叉维（分类口径同 byPair；群/sid 不进；回读重建）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 同日两 run 同端点对（合并）；群 gid 不进；对键分类
    await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'x~y' });
    await ctx.agentLoop.run({ agent: 'y', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'x~y' });
    await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'g-1' });
    const rows = ctx.usage.byDayPair();
    expect(rows).toHaveLength(1); // 群行不进，x~y 同日合并
    expect(rows[0]).toMatchObject({ a: 'x', b: 'y', runs: 2, prompt: 20 });
    expect(rows[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // 全量口径对账：ΣbyDayPair = byPair 同端点对 total
    expect(ctx.usage.byPair().find((p) => p.a === 'x' && p.b === 'y')?.runs).toBe(2);
  });

  it('回放重建 byPair（重启后端点对聚合不丢）', async () => {
    const root = tmpRoot();
    {
      const { ctx } = await boot(root);
      await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'x~y' });
      await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'x' });
      for (const { fibers } of booted.splice(0)) {
        for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
      }
    }
    const { ctx } = await boot(root);
    const pairs = ctx.usage.byPair();
    expect(pairs.find((p) => p.a === 'user' && p.b === 'x')?.runs).toBe(1);
    // 无 agents 名册（本 boot 未装）：对键仍可分类（不依赖名册）
    expect(pairs.find((p) => (p.a === 'x' && p.b === 'y'))?.runs).toBe(1);
  });
  it('端点 id 含 | 不串桶（\u0000 分隔防撞键——id 词法校验无 | 禁令）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 对 (p, q|x) 与 (p|q, x)：| 作分隔符时同键 p|q|x 串桶——\u0000 分隔不撞
    await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'p~q|x' });
    await ctx.agentLoop.run({ agent: 'x', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'p|q~x' });
    const pairs = ctx.usage.byPair();
    expect(pairs).toHaveLength(2);
    expect(pairs.find((pr) => pr.a === 'p' && pr.b === 'q|x')?.runs).toBe(1);
    expect(pairs.find((pr) => pr.a === 'p|q' && pr.b === 'x')?.runs).toBe(1);
    // byDayPair 同键制（日 × 端点对交叉维同场景不串桶）
    expect(ctx.usage.byDayPair()).toHaveLength(2);
  });
});

describe('ac-usage conversationTimeline（KV 缓存走势数据源，cr-231/232）', () => {
  it('步级缓存序列：每 run 单步各成点 + limit 取尾 + 快照拷贝', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    for (let i = 0; i < 3; i++) {
      await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'a~user' });
    }
    const tl = ctx.usage.conversationTimeline('a~user');
    expect(tl).toHaveLength(3); // 每 run 1 步（mock usage: hit 6 / miss 4）
    expect(tl[0]).toMatchObject({ hit: 6, miss: 4 });
    expect(tl[0].ts).toBeGreaterThan(0); // 步收束 ts
    expect(tl.map((p) => p.run)).toEqual([0, 1, 2]); // cr-1991：run 序号按记账轮次递增
    // 升序（追加序即时间序）
    expect(tl[1].ts >= tl[0].ts).toBe(true);
    expect(tl[2].ts >= tl[1].ts).toBe(true);
    // 全量返回（cr-236：limit 裁剪退役——快照拷贝断言换全量口径）
    expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(3);
    // 快照拷贝：外部改返回行不影响内部留存
    tl[0].hit = 999;
    expect(ctx.usage.conversationTimeline('a~user')[0].hit).toBe(6);
  });

  it('cr-1838：usage/reported 入账通知——步级带 prompt 才发、收束普通 run 发、整理轮 / 回填不发；conversationOf 单键直取', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const seen: Array<Record<string, unknown>> = [];
    ctx.on('usage/reported', (p: UsageReportedEvent) => { seen.push(p as unknown as Record<string, unknown>); });
    ctx.usage.reportStepPending('b~user', { ts: 100, hit: 60, miss: 40 }); // 无 prompt → 不发
    ctx.usage.reportStepPending('b~user', { ts: 200, hit: 70, miss: 30, prompt: 51_000 });
    expect(seen).toEqual([{ subject: 'usage-step', conversationId: 'b~user', prompt: 51_000, ts: 200 }]);
    ctx.usage.reportMeter({ agent: 'b', model: 'mock-1', finish: 'completed', conversationId: 'b~user', usage: { prompt: 1, completion: 1, promptAccumulated: 1, steps: 2 } });
    expect(seen[1]).toMatchObject({ subject: 'usage-run', conversationId: 'b~user', agent: 'b', prompt: 1 });
    // 整理轮（覆盖轨不变）与对账回填（历史补录）不发
    ctx.usage.reportMeter({ agent: 'b', model: 'mock-1', finish: 'completed', conversationId: 'b~user', origin: ARCHIVE_RUN_ORIGIN, usage: { prompt: 9, completion: 1, promptAccumulated: 9, steps: 1 } });
    ctx.usage.reportMeter({ agent: 'b', model: 'mock-1', finish: 'completed', conversationId: 'b~user', timestamp: '2026-01-01T00:00:00.000Z', usage: { prompt: 9, completion: 1, promptAccumulated: 9, steps: 1 } });
    expect(seen).toHaveLength(2);
    // 单键直取：返回快照（改返回值不穿透内部）
    const bucket = ctx.usage.conversationOf('b~user')!;
    expect(bucket.runs).toBe(3);
    expect(bucket.lastContextPrompt).toBe(9); // 整理轮不顶覆盖轨；回填是普通 run 照记（只是不发帧）
    bucket.runs = 999;
    expect(ctx.usage.conversationOf('b~user')!.runs).toBe(3);
    expect(ctx.usage.conversationOf('ghost')).toBeUndefined();
  });

  it('cr-2021 入账口按 runId 幂等（ISSUE-51）：同 run 二次到达（对账回填 × 在途帧）拒重——不进聚合 / 不写流水 / 不发帧；回放同 runId 重复行只取首行', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const seen: Array<Record<string, unknown>> = [];
    ctx.on('usage/reported', (p: UsageReportedEvent) => { seen.push(p as unknown as Record<string, unknown>); });
    const meter = (extra: Record<string, unknown>) => ({ agent: 'b', model: 'mock-1', finish: 'completed', conversationId: 'b~user', usage: { prompt: 1, completion: 1, promptAccumulated: 1, steps: 2 }, ...extra });
    expect(ctx.usage.reportMeter(meter({ runId: 'run-x' }))).toBe(true);
    // 对账回填形态（历史时间戳）与帧重发形态（带 stepCache）同 run 再到 → 拒重
    expect(ctx.usage.reportMeter(meter({ runId: 'run-x', timestamp: '2026-12-21T14:36:11.805Z' }))).toBe(false);
    expect(ctx.usage.reportMeter(meter({ runId: 'run-x', stepCache: [{ ts: 1, hit: 1, miss: 1 }] }))).toBe(false);
    expect(ctx.usage.conversationOf('b~user')!.runs).toBe(1);
    expect(seen).toHaveLength(1);
    // 群扇出：同 runId 不同 agent（各成员壳共享 run-g-*）各自计量——不互斥
    expect(ctx.usage.reportMeter({ ...meter({ runId: 'run-g-fan' }), agent: 'c', conversationId: 'g~c' })).toBe(true);
    expect(ctx.usage.reportMeter({ ...meter({ runId: 'run-g-fan' }), agent: 'd', conversationId: 'g~d' })).toBe(true);
    expect(ctx.usage.conversationOf('g~c')!.runs).toBe(1);
    expect(ctx.usage.conversationOf('g~d')!.runs).toBe(1);
    // 无 runId 的行不持证（主线 after-run / 存量形态）照常入账
    expect(ctx.usage.reportMeter(meter({}))).toBe(true);
    expect(ctx.usage.conversationOf('b~user')!.runs).toBe(2);
    const auditFile = path.join(root, 'usage', fs.readdirSync(path.join(root, 'usage'))[0]);
    expect(fs.readFileSync(auditFile, 'utf-8').trim().split('\n')).toHaveLength(4);
    // 回放去重：追加同 runId 的存量重复行（ISSUE-51 形态——回填行 + 帧行）→ 二次 boot 聚合只计首行
    fs.appendFileSync(auditFile, JSON.stringify(meter({ runId: 'run-x', timestamp: '2026-12-21T14:36:22.305Z' })) + '\n');
    const again = await boot(root);
    expect(again.ctx.usage.conversationOf('b~user')!.runs).toBe(2);
    expect(again.ctx.usage.conversationOf('b~user')!.prompt).toBe(2);
    // 群扇出两成员回放各自在账（身份含 agent——纯 runId 去重会把 d 当 c 的重复）
    expect(again.ctx.usage.conversationOf('g~c')!.runs).toBe(1);
    expect(again.ctx.usage.conversationOf('g~d')!.runs).toBe(1);
  });

  it('reportStepPending：事件信形态的运行中步流入账（cr-760 宿主面）+ reportMeter 接管清理', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 宿主进程无 loop 事件源——壳步级信经 usage-row 调 reportStepPending
    ctx.usage.reportStepPending('b~user', { ts: 100, hit: 60, miss: 40, prompt: 50_000 });
    ctx.usage.reportStepPending('b~user', { ts: 200, hit: 70, miss: 30, prompt: 51_000 });
    let tl = ctx.usage.conversationTimeline('b~user');
    expect(tl).toHaveLength(2);
    expect(tl[1]).toMatchObject({ ts: 200, hit: 70, prompt: 51_000 });
    // 收束信到达（reportMeter 入正式账）→ pending 接管清理（不重复）
    ctx.usage.reportMeter({
      agent: 'b', model: 'mock-1', finish: 'completed', conversationId: 'b~user',
      usage: { prompt: 1, completion: 1, promptAccumulated: 1, steps: 2, cacheHit: 130, cacheMiss: 70 },
      stepCache: [{ ts: 100, hit: 60, miss: 40 }, { ts: 200, hit: 70, miss: 30 }],
    });
    tl = ctx.usage.conversationTimeline('b~user');
    expect(tl).toHaveLength(2); // 正式记账后仍 2 点（pending 未双计）
  });

  it('运行中 run 实时可见（cr-251）：after-step 写 pending，after-run 记账后接管不重复', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // run 进行中：两步已收束、run 未收束（不 emit after-run）
    const ts1 = Date.now() - 10_000;
    const ts2 = Date.now() - 5_000;
    ctx.emit('loop/after-step', 'a', { text: '', toolCalls: [], toolResults: [], usage: { prompt: 100, completion: 1, cacheHit: 90, cacheMiss: 10 }, ts: ts1 } as never, { conversationId: 'a~user' } as never);
    ctx.emit('loop/after-step', 'a', { text: '', toolCalls: [], toolResults: [], usage: { prompt: 110, completion: 1, cacheHit: 100, cacheMiss: 10 }, ts: ts2 } as never, { conversationId: 'a~user' } as never);
    let tl = ctx.usage.conversationTimeline('a~user');
    expect(tl).toHaveLength(2); // 不等 run 收束即可见
    expect(tl[0]).toMatchObject({ ts: ts1, hit: 90, miss: 10 });
    // run 收束：after-run 正式记账（含同两步的 stepCache）+ pending 清理
    ctx.emit('loop/after-run', { agent: 'a', model: 'mock-1', conversationId: 'a~user', messages: [] } as never, {
      steps: [
        { text: '', toolCalls: [], toolResults: [], usage: { prompt: 100, completion: 1, cacheHit: 90, cacheMiss: 10 }, ts: ts1 },
        { text: '', toolCalls: [], toolResults: [], usage: { prompt: 110, completion: 1, cacheHit: 100, cacheMiss: 10 }, ts: ts2 },
      ],
      text: '', finish: 'completed',
      usage: { prompt: 210, completion: 2, promptAccumulated: 210, cacheHit: 190, cacheMiss: 20, steps: 2 },
    } as never);
    tl = ctx.usage.conversationTimeline('a~user');
    expect(tl).toHaveLength(2); // 接管后无重复（pending 已清）
    expect(tl[1]).toMatchObject({ ts: ts2, hit: 100, miss: 10 });
  });

  it('归档整理 run 的 pending 步也清（避免残留重复段）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    ctx.emit('loop/after-step', 'a', { text: '', toolCalls: [], toolResults: [], usage: { prompt: 100, completion: 1, cacheHit: 50, cacheMiss: 50 }, ts: Date.now() } as never, { conversationId: 'a~user' } as never);
    expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(1);
    // 整理 run 收束（带标记）：不记账但清 pending
    ctx.emit('loop/after-run', { agent: 'a', model: 'mock-1', conversationId: 'a~user', sender: 'a', source: 'event', meta: { [ARCHIVE_REVIEW_META]: true }, messages: [] } as never, {
      steps: [], text: '', finish: 'completed', usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
    } as never);
    expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(0);
  });

  it('cr-1751：V3 整理轮（meta.origin=archive）累加轨入账、覆盖轨 / KV 轨不记、pending 出清；流水带 origin 且回放同口径', async () => {
    const root = tmpRoot();
    {
      const { ctx } = await boot(root);
      // 普通 run 先锚定覆盖轨（mock 步 usage：prompt 10 / hit 6 / miss 4）
      await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', conversationId: 'a~user', messages: [{ role: 'user', content: 'q' }] });
      // 整理轮步级实时段进 pending，收束时带 meta.origin=archive（cr-1189 V3 走普通 deliver）
      ctx.emit('loop/after-step', 'a', { text: '', toolCalls: [], toolResults: [], usage: { prompt: 720_000, completion: 1, cacheHit: 700_000, cacheMiss: 20_000 }, ts: Date.now() } as never, { conversationId: 'a~user' } as never);
      ctx.emit('loop/after-run', { agent: 'a', model: 'mock-1', conversationId: 'a~user', sender: 'a', source: 'event', meta: { origin: 'archive' }, messages: [] } as never, {
        steps: [], text: '总结已提交', finish: 'completed', usage: { prompt: 720_000, completion: 1, promptAccumulated: 1_436_000, steps: 2 },
      } as never);
      // 累加轨计入（真实计费事实）；覆盖轨停在普通 run 的 prompt 10（cr-1398 守卫语义收窄到此）
      expect(ctx.usage.byConversation()['a~user']).toMatchObject({ runs: 2, prompt: 1_436_010, completion: 4, archiveRuns: 1, archiveTokens: 1_436_001, lastContextPrompt: 10 });
      expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(1); // 整理轮步不进 KV 轨、pending 已清
      expect(ctx.usage.byDay()[0]).toMatchObject({ runs: 2, archiveRuns: 1, archiveTokens: 1_436_001 });
      expect(ctx.usage.byAgent()['a']).toMatchObject({ archiveRuns: 1 });
      expect(ctx.usage.totals()).toMatchObject({ runs: 2, archiveRuns: 1 });
      const files = fs.readdirSync(path.join(root, 'usage')).filter((f) => f.endsWith('.jsonl'));
      const lines = fs.readFileSync(path.join(root, 'usage', files[0]), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toHaveLength(2);
      expect(lines[0].origin).toBeUndefined();
      expect(lines[1]).toMatchObject({ agent: 'a', origin: 'archive' });
      for (const { fibers } of booted.splice(0)) {
        for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
      }
    }
    // 回放重建同口径：origin 随行落盘 → 覆盖轨分流不依赖进程内状态
    const { ctx } = await boot(root);
    expect(ctx.usage.byConversation()['a~user']).toMatchObject({ runs: 2, archiveRuns: 1, archiveTokens: 1_436_001, lastContextPrompt: 10 });
    expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(1);
  });

  it('cr-1751：日 / 小时桶按展示时区墙钟切分（UTC 16:30 = 北京次日 00:30）；流水文件名仍 UTC 日', async () => {
    const root = tmpRoot();
    {
      const { ctx } = await boot(root, 'Asia/Shanghai');
      ctx.usage.reportMeter({ agent: 'a', model: 'm', finish: 'completed', conversationId: 'a~user', timestamp: '2026-12-13T16:30:00.000Z', usage: { prompt: 1, completion: 1, promptAccumulated: 1, steps: 1 } });
      expect(ctx.usage.byDay().map((d) => d.date)).toEqual(['2026-12-14']);
      expect(ctx.usage.byDayHour()[0]).toMatchObject({ date: '2026-12-14', hour: 0 }); // 日与小时同 tz（此前小时走进程本地）
      expect(ctx.usage.byDayModel()[0].date).toBe('2026-12-14');
      expect(ctx.usage.byDayPair()[0].date).toBe('2026-12-14');
      // 存储口径不变：文件名 = UTC 日切片
      expect(fs.readdirSync(path.join(root, 'usage'))).toEqual(['usage-2026-12-13.jsonl']);
      for (const { fibers } of booted.splice(0)) {
        for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
      }
    }
    const { ctx } = await boot(root, 'Asia/Shanghai');
    expect(ctx.usage.byDay().map((d) => d.date)).toEqual(['2026-12-14']); // 回放同口径
    expect(ctx.usage.byDayHour()[0].hour).toBe(0);
  });

  it('旧流水行（无 stepCache）回退 run 合计单点（cr-232 兼容）', async () => {
    const root = tmpRoot();
    // 手写旧形态流水：usage 带 cacheHit/miss、无 stepCache 键
    fs.mkdirSync(path.join(root, 'usage'), { recursive: true });
    fs.writeFileSync(path.join(root, 'usage', 'usage-2026-10-05.jsonl'), [
      JSON.stringify({ timestamp: '2026-10-05T10:00:00.000Z', agent: 'a', model: 'm', finish: 'completed', usage: { prompt: 1000, completion: 5, promptAccumulated: 1000, cacheHit: 800, cacheMiss: 200, steps: 1 }, conversationId: 'a~user' }),
      '',
    ].join('\n'));
    const { ctx } = await boot(root);
    const tl = ctx.usage.conversationTimeline('a~user');
    expect(tl).toHaveLength(1); // run 合计单点
    expect(tl[0]).toMatchObject({ hit: 800, miss: 200 });
    expect(tl[0].ts).toBe(Date.parse('2026-10-05T10:00:00.000Z')); // ts 用 run 时间戳
  });

  it('归档整理 run 不入 timeline（M20 同款）+ 无数据会话空数组 + 回放重建', async () => {
    const root = tmpRoot();
    {
      const { ctx } = await boot(root);
      await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'a~user' });
      await ctx.agentLoop.run({
        agent: 'a', model: 'mock-1', conversationId: 'a~user', sender: 'a', source: 'event',
        meta: { [ARCHIVE_REVIEW_META]: true },
        messages: [{ role: 'user', content: '[归档整理] ……' }],
      });
      expect(ctx.usage.conversationTimeline('a~user')).toHaveLength(1); // 整理 run 不入
      expect(ctx.usage.conversationTimeline('no-such')).toEqual([]);
      for (const { fibers } of booted.splice(0)) {
        for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
      }
    }
    // 重启回放：timeline 由流水重建（stepCache 随行透传 → 步粒度不丢）
    const { ctx } = await boot(root);
    const tl = ctx.usage.conversationTimeline('a~user');
    expect(tl).toHaveLength(1);
    expect(tl[0]).toMatchObject({ hit: 6, miss: 4 });
    expect(tl[0].ts).toBeGreaterThan(0);
  });
});

describe('ac-usage bySelfSession（自会话成本观测，P5）', () => {
  it('对角线桶聚合 + 占比：非对角线对桶计入分母不进分子；群/sid 不计', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 自会话 a~a × 3 run（prompt 10/run）
    for (let i = 0; i < 3; i++) {
      await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'a~a' });
    }
    // 用户直答 a~user × 1
    await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'a~user' });
    // 群（不计入对桶分母）
    await ctx.agentLoop.run({ agent: 'a', model: 'mock-1', messages: [{ role: 'user', content: 'q' }], conversationId: 'g-1' });

    const s = ctx.usage.bySelfSession();
    expect(s.byAgent['a']).toMatchObject({ runs: 3, prompt: 30 });
    expect(s.byAgent['user']).toBeUndefined(); // a~user 不是自会话
    // 分母 = a~a (30) + a~user (10)；群 g-1 不计
    expect(s.pairPromptTotal).toBe(40);
    expect(s.shareOfPairs).toBeCloseTo(0.75);
  });

  it('无自会话数据 → 空表零占比（不 NaN）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const s = ctx.usage.bySelfSession();
    expect(s.byAgent).toEqual({});
    expect(s.pairPromptTotal).toBe(0);
    expect(s.shareOfPairs).toBe(0);
  });
});
