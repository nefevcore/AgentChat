// ============================================================
// cr-712 垫片面单测：AgentsShim.has / SessionShim.history / GroupShim
//（send_group 壳内接通——群读面单源 ac-core-utils + 方案 A 广播扇出）。
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import { AgentsShim, SessionShim, GroupShim } from '../src/shims.ts';
import { makeLedgerRow, readLedger, sessionDir } from 'ac-ledger';
import { writeAgentConfig } from 'ac-agents-core';
import type { Envelope } from 'ac-envelope-core';

const ROOT = path.resolve('sandbox/group-shim-test-' + process.pid);
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function seedAgent(id: string): void {
  writeAgentConfig(ROOT, { id, model: 'mock-1' }); // cr-1036 批3：v3 写口
}

function seedGroup(gid: string, members: string[]): void {
  const dir = path.join(ROOT, 'groups', gid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'group.json'), JSON.stringify({ id: gid, name: '群-' + gid, members, createdAt: 1 }), 'utf-8');
}

/** usage 审计流水直写（cr-1731——宿主 usage 行的落盘形态：一行 = 一次 run 的收束计量） */
function seedUsage(lines: Array<Record<string, unknown>>, day = new Date()): void {
  const dir = path.join(ROOT, 'usage');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'usage-' + day.toISOString().slice(0, 10) + '.jsonl'),
    lines.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

/** 流水行（cr-1733）：全未命中输入——计费等效 = tokens；cacheHit / completion 可选出桶 */
const flow = (conversationId: string, agent: string, tokens: number, ts: number, buckets: { cacheHit?: number; completion?: number } = {}) => {
  const cacheHit = buckets.cacheHit ?? 0;
  const completion = buckets.completion ?? 0;
  return {
    timestamp: new Date(ts).toISOString(), agent, model: 'mock', finish: 'completed', conversationId,
    usage: { prompt: 1, completion, promptAccumulated: tokens, totalAccumulated: tokens + completion, cacheHit, cacheMiss: tokens - cacheHit, steps: 1 },
  };
};

/** 假 conversation 服务（捕获 sendEnvelope——群扇出投递面） */
class FakeConversation extends Service {
  sent: Envelope[] = [];
  constructor(c: Context) { super(c, 'conversation'); }
  async sendEnvelope(env: Envelope): Promise<void> { this.sent.push(env); }
}

/** 壳树（shims + ledger + 假 conversation）——history/group 消费链同 boot */
async function bootShell(agentId: string): Promise<{ ctx: Context; fibers: Fiber[]; agents: AgentsShim; session: SessionShim; group: GroupShim; conversation: FakeConversation }> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const ledgerFiber = ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId }));
  fibers.push(ledgerFiber);
  await ledgerFiber;
  const convFiber = ctx.plugin(class extends FakeConversation {
    constructor(c: Context) { super(c); }
  } as never, undefined as never);
  fibers.push(convFiber);
  await convFiber;
  const agents = new AgentsShim(ctx, ROOT);
  const session = new SessionShim(ctx);
  const group = new GroupShim(ctx, ROOT, 'pipe-test');
  return { ctx, fibers, agents, session, group, conversation: ctx.get('conversation', false) as unknown as FakeConversation };
}

async function dispose(fibers: Fiber[]): Promise<void> {
  for (const fiber of [...fibers].reverse()) {
    if (fiber.uid !== null) await fiber.dispose();
  }
}

describe('cr-712 垫片面（has / history / group）', () => {
  it('AgentsShim.has：盘上在场判定 + user 保留端点放行', () => {
    seedAgent('alpha');
    const ctx = new Context();
    const agents = new AgentsShim(ctx, ROOT);
    expect(agents.has('alpha')).toBe(true);
    expect(agents.has('ghost')).toBe(false);
    expect(agents.has('user')).toBe(true); // 虚拟端点（盘上无目录）
  });

  it('SessionShim.history：ledger 读面 + viewer 投影（viewer 的话 assistant）', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { ctx, fibers, session } = await bootShell('alpha');
    try {
      const ledger = ctx.get('ledger') as unknown as {
        deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
      };
      await ledger.deliverRow('alpha~beta', ['alpha', 'beta'], 'agent', { role: 'agent', content: 'alpha 说', agent_id: 'alpha' });
      await ledger.deliverRow('alpha~beta', ['alpha', 'beta'], 'agent', { role: 'agent', content: 'beta 答', agent_id: 'beta' });
      // viewer = beta（委托对回放口径——自己的话 assistant）
      const view = await session.history('alpha~beta', { viewer: 'beta' });
      expect(view).toEqual([
        { role: 'user', content: 'alpha 说' },
        { role: 'assistant', content: 'beta 答' },
      ]);
      // 缺席会话 = 空史（首条委托消息）
      expect(await session.history('none~none')).toEqual([]);
    } finally {
      await dispose(fibers);
    }
  });

  it('GroupShim 读面：get/list/listForAgent/isMember/membersWithUser', () => {
    seedGroup('g1', ['alpha', 'beta']);
    seedGroup('g2', ['beta']);
    const ctx = new Context();
    const group = new GroupShim(ctx, ROOT);
    expect(group.get('g1')).toMatchObject({ id: 'g1', name: '群-g1', members: ['alpha', 'beta'] });
    expect(group.get('ghost')).toBeUndefined();
    expect(group.list().map((g) => g.id)).toEqual(['g1', 'g2']);
    expect(group.listForAgent('beta').map((g) => g.id)).toEqual(['g1', 'g2']);
    expect(group.listForAgent('alpha').map((g) => g.id)).toEqual(['g1']);
    expect(group.isMember('g1', 'alpha')).toBe(true);
    expect(group.isMember('g1', 'gamma')).toBe(false);
    expect(group.membersWithUser('g1')).toEqual(['alpha', 'beta', 'user']);
  });

  it('GroupShim.recentPosts（cr-1650 唤醒面）：viewer 末位发言后的成员帖数及其中 @ 自己（id / 显示名）的数；用户帖不进 wake、置 userWake', async () => {
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock-1', name: '小甲' }); // 显示名——@ 判定按群内称呼约定
    const dir = sessionDir(ROOT, 'user', 'g1');
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const post = (content: string, agentId: string, id: string, ts: number) =>
      ({ role: 'agent', content, agent_id: agentId, message_id: id, timestamp: ts });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: ['user', 'g1'], kind: 'group' },
      post('alpha 两小时前', 'alpha', 'a0', now - 2 * 3_600_000),
      post('风栗说', 'user', 'u1', now - 10 * 60_000), // 用户帖同形 role:agent
      post('alpha 一', 'alpha', 'a1', now - 5 * 60_000), // viewer 末位发言
      post('beta 一', 'beta', 'b1', now - 60_000),
      post('@小甲 显示名点名', 'gamma', 'g1', now - 50_000),
      post('@alpha id 点名', 'gamma', 'g2', now - 40_000),
      post('小甲 不带 @ 不算', 'gamma', 'g3', now - 30_000),
      post('风栗又说', 'user', 'u2', now - 20_000), // 用户帖不进 wake
      { role: 'context', content: '机制行不计', agent_id: 'user', message_id: 'c1', source: 'event', timestamp: now - 10_000 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const { ctx, fibers, group } = await bootShell('alpha'); // AgentsShim 注册进 ctx → 显示名可解析
    try {
      // alpha：末位发言后 4 条成员帖，2 条 @ 自己；其后有用户帖（u2）→ userWake（cr-1678）
      expect(group.recentPosts('g1', 'alpha', now - 3_600_000)).toEqual({ wake: { count: 4, mentioned: 2 }, userWake: true });
      // beta：末位发言 b1 之后 3 条成员帖（g1/g2/g3 都没 @ beta），自己的 b1 不算唤醒面
      expect(group.recentPosts('g1', 'beta', now - 3_600_000)).toEqual({ wake: { count: 3, mentioned: 0 }, userWake: true });
      // delta：从未发言 → 全部 6 条成员帖都是唤醒面
      expect(group.recentPosts('g1', 'delta', now - 3_600_000)).toEqual({ wake: { count: 6, mentioned: 0 }, userWake: true });
      expect(group.recentPosts('g-ghost', 'alpha', now - 3_600_000)).toEqual({ wake: { count: 0, mentioned: 0 }, userWake: false });
      // user 视角：末位发言 u2 之后无成员帖；u2 是自己 → userWake 以各 viewer 末位发言为界
      expect(group.recentPosts('g1', 'user', now - 3_600_000)).toEqual({ wake: { count: 0, mentioned: 0 }, userWake: false });
    } finally {
      await dispose(fibers);
    }
  });

  it('GroupShim.recentSpend（cr-1731 / cr-1733 计费刻度数据面）：usage 流水里会话键落在本群成员流的行按窗累加；他群 / 他会话 / 窗外不计；mineCost 只计 viewer；raw = 不加权总量', async () => {
    seedGroup('g1', ['alpha', 'beta']);
    const now = Date.now();
    const usageDir = path.join(ROOT, 'usage');
    fs.mkdirSync(usageDir, { recursive: true });
    fs.writeFileSync(path.join(usageDir, 'usage-' + new Date(now).toISOString().slice(0, 10) + '.jsonl'), [
      flow('g1~alpha', 'alpha', 3_000_000, now - 50 * 60_000), // 窗内
      flow('g1~beta', 'beta', 5_000_000, now - 30 * 60_000),
      flow('g1~alpha', 'alpha', 4_500_000, now - 5 * 60_000),
      flow('g-other~alpha', 'alpha', 9_000_000, now - 10 * 60_000), // 他群
      flow('alpha~user', 'alpha', 8_000_000, now - 10 * 60_000), // 1v1
      flow('g1~gamma', 'gamma', 7_000_000, now - 70 * 60_000), // 窗外
      JSON.stringify({ timestamp: new Date(now).toISOString(), agent: 'beta', conversationId: 'g1~beta' }), // 无 usage = 0
      '{"timestamp":" torn line', // 撕裂行跳过
    ].map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n', 'utf-8');
    const ctx = new Context();
    const group = new GroupShim(ctx, ROOT);
    // 全未命中输入行：计费等效 = token 总量
    expect(group.recentSpend('g1', 'alpha', now - 3_600_000, now)).toEqual({ cost: 12_500_000, mineCost: 7_500_000, raw: 12_500_000 });
    expect(group.recentSpend('g1', 'beta', now - 3_600_000, now)).toEqual({ cost: 12_500_000, mineCost: 5_000_000, raw: 12_500_000 });
    // 流水缺席（usage 目录不存在）= 零计数
    fs.rmSync(usageDir, { recursive: true, force: true });
    expect(group.recentSpend('g1', 'alpha', now - 3_600_000, now)).toEqual({ cost: 0, mineCost: 0, raw: 0 });
  });

  it('GroupShim.recentSpend 跨 UTC 零点（cr-1731）：统计窗跨日切片时两片都读', async () => {
    seedGroup('g1', ['alpha', 'beta']);
    const midnight = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    // now = 零点后 10 分钟；窗 [now-1h, now] 跨前一日
    const now = midnight + 10 * 60_000;
    seedUsage([flow('g1~beta', 'beta', 2_000_000, midnight - 20 * 60_000)], new Date(midnight - 60_000));
    seedUsage([flow('g1~beta', 'beta', 3_000_000, midnight + 5 * 60_000)], new Date(midnight + 60_000));
    const ctx = new Context();
    const group = new GroupShim(ctx, ROOT);
    expect(group.recentSpend('g1', 'alpha', now - 3_600_000, now)).toEqual({ cost: 5_000_000, mineCost: 0, raw: 5_000_000 });
    // 只在当日片内：前一日那片不计
    expect(group.recentSpend('g1', 'alpha', midnight, now)).toEqual({ cost: 3_000_000, mineCost: 0, raw: 3_000_000 });
  });

  it('GroupShim.recentSpend 计费加权（cr-1733）：命中 × 0.02 + 未命中 × 1 + 输出 × 4——全命中的大上下文便宜、长输出贵；无缓存字段的旧行未命中回落 promptAccumulated（全价）', async () => {
    seedGroup('g1', ['alpha', 'beta']);
    const now = Date.now();
    seedUsage([
      flow('g1~beta', 'beta', 1_000_000, now - 50 * 60_000, { cacheHit: 1_000_000 }), // 全命中：1M 输入只值 2 万
      flow('g1~beta', 'beta', 1_000_000, now - 40 * 60_000), // 全未命中：原价
      flow('g1~beta', 'beta', 1_000_000, now - 30 * 60_000, { cacheHit: 990_000, completion: 100_000 }), // 命中 99 万 + 未命中 1 万 + 输出 10 万
      { // 旧行：无缓存字段——未命中回落 promptAccumulated（1,000），输出 30
        timestamp: new Date(now - 60_000).toISOString(), agent: 'beta', model: 'mock', finish: 'completed', conversationId: 'g1~beta',
        usage: { prompt: 10, completion: 30, promptAccumulated: 1_000, steps: 2 },
      },
    ]);
    const ctx = new Context();
    const group = new GroupShim(ctx, ROOT);
    // 20,000 + 1,000,000 + (1 万 + 99 万 × 0.02 + 10 万 × 4 = 429,800) + 1,120 = 1,450,920
    expect(group.recentSpend('g1', 'alpha', now - 3_600_000, now)).toEqual({ cost: 1_450_920, mineCost: 0, raw: 1_000_000 + 1_000_000 + 1_100_000 + 1_030 });
    expect(group.recentSpend('g1', 'beta', now - 3_600_000, now).mineCost).toBe(1_450_920);
  });

  it('GroupShim.recentSpend 权重可调（cr-1733）：settings.group.rhythmWeights 覆盖缺省（命中 0.02 / 输出 4）', async () => {
    seedGroup('g1', ['alpha', 'beta']);
    const now = Date.now();
    seedUsage([flow('g1~beta', 'beta', 1_000_000, now - 60_000, { cacheHit: 1_000_000 })]); // 缺省权重：2 万
    const ctx = new Context();
    class AgentsStub extends Service {
      constructor(c: Context) { super(c, 'agents'); }
      settingsOf(_id: string, name?: string) { return name === 'group' ? { rhythmWeights: { cacheHit: 0.5 } } : undefined; }
    }
    await ctx.plugin(AgentsStub); // 等服务就绪——settingsOf 才读得到
    const group = new GroupShim(ctx, ROOT);
    expect(group.recentSpend('g1', 'beta', now - 3_600_000, now)).toEqual({ cost: 500_000, mineCost: 500_000, raw: 1_000_000 }); // 命中权重 0.5：输出权重仍取缺省
  });

  it('GroupShim.send（方案 A）：自留言落自己成员流 + 逐成员广播信封（broadcast 标记，不回投）+ 补投 user 端点（cr-1547）', async () => {
    seedAgent('alpha');
    seedGroup('g1', ['alpha', 'beta', 'gamma']);
    const { fibers, group, conversation } = await bootShell('alpha');
    try {
      const out = await group.send('g1', 'alpha', '群公告');
      expect(out.triggered).toEqual(['beta', 'gamma']);
      // 自己成员流：一行自留言（群读面 = 全成员流合并——缺此行自己发言不可见）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'g1~alpha'));
      expect(rows.filter((r) => r.source !== 'segment').map((r) => r.content)).toEqual(['群公告']);
      // 扇出信封：成员流键 + 同 requestId（合并读面去重锚）+ broadcast 标记；
      // cr-1547：另补投 user 端点（uuid = gid——群 IM 账本入站行，user 桩落）
      expect(conversation.sent.map((e) => [e.uuid, e.to])).toEqual([['g1~beta', 'beta'], ['g1~gamma', 'gamma'], ['g1', 'user']]);
      const requestId = conversation.sent[0]!.requestId;
      for (const e of conversation.sent) {
        // cr-1560：投递方式显式 queue（忙成员排队合并消费——不随缺省漂移）
        expect(e).toMatchObject({ sender: 'alpha', kind: 'message', requestId, payload: { text: '群公告', broadcast: true, delivery: 'queue' } });
      }
      // 非成员发言拒绝
      await expect(group.send('g1', 'outsider', 'x')).rejects.toThrow('不在群内');
    } finally {
      await dispose(fibers);
    }
  });

  it('GroupShim.send（cr-1728 / cr-1731 / cr-1733）：发送时刻窗内群计费等效量超 storm 档 → 回执带 cooled，扇出照常（各成员流仍要落账）；线内无 cooled', async () => {
    seedAgent('alpha');
    seedGroup('g1', ['alpha', 'beta', 'gamma']);
    const now = Date.now();
    // 线上 100 万（未超线）→ 无 cooled
    seedUsage([flow('g1~beta', 'beta', 500_000, now - 20 * 60_000), flow('g1~gamma', 'gamma', 500_000, now - 10 * 60_000)]);
    const { fibers, group, conversation } = await bootShell('alpha');
    try {
      const inline = await group.send('g1', 'alpha', '线内发言');
      expect(inline).not.toHaveProperty('cooled');
      expect(inline.triggered).toEqual(['beta', 'gamma']);
      // 入账到 100 万零 1 → storm 档：回执带 cooled，扇出信封照常（两成员 + user 端点）
      seedUsage([flow('g1~beta', 'beta', 1, now - 60_000)]);
      expect(await group.send('g1', 'alpha', '超线发言')).toEqual({ triggered: ['beta', 'gamma'], cooled: true });
      expect(conversation.sent.slice(-3).map((e) => e.to)).toEqual(['beta', 'gamma', 'user']);
    } finally {
      await dispose(fibers);
    }
  });

  it('GroupShim.send 线可调（cr-1731）：settings.group.rhythmTokenThreshold 覆盖失控线', async () => {
    seedAgent('alpha');
    seedGroup('g1', ['alpha', 'beta', 'gamma']);
    const now = Date.now();
    seedUsage([flow('g1~beta', 'beta', 500_000, now - 60_000)]); // 缺省线 100 万：线内（自定义线 20 万才超）
    const { fibers, group } = await bootShell('alpha');
    try {
      expect(await group.send('g1', 'alpha', '缺省线内')).not.toHaveProperty('cooled');
      // settings.group ↔ agents/<id>/group.json（cr-906 插件配置拆分：设置单元独立文件）
      fs.writeFileSync(path.join(ROOT, 'agents', 'alpha', 'group.json'), JSON.stringify({ rhythmTokenThreshold: 200_000 }), 'utf-8');
      expect(await group.send(
'g1', 'alpha', '自定义线超')).toEqual({ triggered: ['beta', 'gamma'], cooled: true });
    } finally {
      await dispose(fibers);
    }
  });
});
