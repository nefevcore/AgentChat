// ============================================================
// ac-memory/tests/memory.test.ts —— 记忆时间线
//
// · 存储：files/<agentId>/memory/timeline.md 单文件（条目 = 宿主铸造头
//   + 正文；seq 位置派生）；persist=false 纯内存后端同语义
// · 注入：checkpoint/delta 协议（loop/before-run seam；水位归时间线私有
//   .anchors.json per-(Agent×会话)：H>S delta / H=S 稳态 / 无锚或 H<S 快照重定基线；
//   账本注入行 = 纯回放材料）
// · system 侧：恒定静态指引（memory-guide）
// · 工具：memory_write / memory_grep（memory 标签门禁）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { wrapSystemReminder } from 'ac-core-utils';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as agentsRow from 'ac-agents';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as memoryRow from '../src/index';
import { deriveThreads } from 'ac-memory-core';
import * as toolsRow from 'ac-tools';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const captured: LlmChatInput[] = [];
const tmps: string[] = [];

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ac-memory-'));
  tmps.push(dir);
  return dir;
}

function scriptedProvider() {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      captured.push(input);
      yield { delta: 'ok' };
      yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
    },
  });
}

/** 假 session（注入协议测试）：落账面 = 订阅 loop/inject-consumed 收集注入行
 *  （模拟 ac-ledger 落账）——memory 不直接调 recordContext，rows 即断言面。 */
class FakeSession extends Service {
  rows = new Map<string, Array<{ role: string; source?: string; content: string; agent_id?: string; payload?: unknown }>>();
  constructor(ctx: Context) {
    super(ctx, 'session');
    ctx.on('loop/inject-consumed', (agent, conversationId, _runId, consumed) => {
      if (conversationId === undefined) return;
      const list = this.rows.get(conversationId) ?? [];
      for (const c of consumed) list.push({ role: 'context', source: c.meta.injectSource, content: String(c.message.content), agent_id: agent ?? '' });
      this.rows.set(conversationId, list);
    });
  }

  /** 回放读面：账本最小面——rows 即回放口径投影（压缩出清 =
   *  用例直接改写 rows） */
  async records(conversationId: string) {
    return this.rows.get(conversationId) ?? [];
  }
}

/** 假 workspace 面（工作区层）：conversationSettings 读口 = 会话 → 登记条目 settings；agentWorkdir 供时间线路径 */
class FakeWorkspaceSettings extends Service {
  private table: Record<string, Record<string, unknown>>;
  private root: string;
  constructor(ctx: Context, table: Record<string, Record<string, unknown>>, root: string) {
    super(ctx, 'workspace');
    this.table = table;
    this.root = root;
  }
  conversationSettings(conversationId: string): Record<string, unknown> | undefined {
    return this.table[conversationId];
  }
  agentWorkdir(agentId?: string): string {
    return join(this.root, 'files', agentId ?? '_');
  }
}

interface BootOpts {
  memoryConfig?: Record<string, unknown>;
  withAgents?: boolean;
  /** 传 true 挂假 session（注入协议测试） */
  fakeSession?: boolean;
  /** 会话 → 工作区设置层整表（挂假 workspace 面 conversationSettings） */
  workspaceSettings?: Record<string, Record<string, unknown>>;
}

async function boot(opts: BootOpts = {}) {
  captured.length = 0;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: unknown[] = [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] });
      },
    },
    ...(opts.withAgents ? [agentsRow] : []),
    loopRow,
  ];
  for (const row of rows) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  if (opts.fakeSession) {
    const fiber = ctx.plugin(FakeSession as any);
    await fiber;
    fibers.push(fiber);
  }
  const wsTable = opts.workspaceSettings;
  if (wsTable !== undefined) {
    const table = wsTable;
    const fiber = ctx.plugin(class extends FakeWorkspaceSettings {
      constructor(c: Context) { super(c, table, tmpRoot()); }
    });
    await fiber;
    fibers.push(fiber);
  }
  const fiber = ctx.plugin(memoryRow, opts.memoryConfig ?? { persist: false, migrate: false });
  await fiber;
  fibers.push(fiber);
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const USER = [{ role: 'user' as const, content: 'hi' }];

/** 首次模型调用的 system 内容（messages[0]） */
function systemOf(i = 0): string {
  const m = captured[i]?.messages?.[0];
  return m && m.role === 'system' ? String(m.content) : '';
}

describe('ac-memory 服务面（write/entries/grep 三口）', () => {
  it('write 铸造条目（宿主 origin/at/date），entries 位置派生 seq；标签走正文前缀', async () => {
    const { ctx } = await boot();
    ctx.memory.write('a1', { content: '[约定] 周五同步', origin: 'alice~a1' });
    ctx.memory.write('a1', { content: '[偏好] 偏好简洁', peers: ['alice'] });
    ctx.memory.write('a1', { content: '[档案] 历史事实', date: '2026-08-16' }); // date 回填
    const entries = ctx.memory.entries('a1');
    expect(entries).toHaveLength(3);
    expect(entries[0].origin).toBe('alice~a1');
    expect(entries[0].seq).toBe(1);
    expect(entries[1].peers).toEqual(['alice']);
    // 标签从正文前缀提取为轴
    expect(entries[0].tags).toEqual(['约定']);
    expect(entries[1].tags).toEqual(['偏好']);
    // date 回填：**本地日历日** = 参数值（时刻取当下）。
    // 断言不能看 at 字符串前缀——at 是 UTC 串，东八区 05:00 前的条目其 UTC 日
    // 比本地日早一天（本地日直接拼进 UTC 串会产出整体偏移一天的错误时刻）。
    // 正确断言 = at 转本地后日期为参数值，且正文前缀同源。
    const localDayOf = (iso: string): string => {
      const d = new Date(iso);
      const pad = (n: number): string => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    expect(localDayOf(entries[2].at!)).toBe('2026-08-16');
    expect(localDayOf(entries[0].at!)).not.toBe('2026-08-16');
    // 正文前缀与 at 同源（用户可见的日期段必须等于回填日）
    expect(entries[2].content.startsWith('[2026-08-16]')).toBe(true);
  });

  it('date 回填的时区正确性：at 必须是该本地日的真实瞬间（不整体偏移一天）', async () => {
    // 时区陷阱：本地日期与 UTC 时分混拼（`${date}T${UTC时分}`）按 UTC 解析后
    // 整体前移一天（东八区本地 11-23 05:35 → 11-23T21:35Z → 本地 11-24）。
    // 此用例在非 UTC 时区（如 Asia/Shanghai）能直接抓出该缺陷；UTC 时区下退化为一致性检查。
    const { ctx } = await boot();
    ctx.memory.write('a1', { content: '[档案] 回填测试', date: '2026-03-05' });
    const e = ctx.memory.entries('a1')[0];
    const d = new Date(e.at!);
    const pad = (n: number): string => String(n).padStart(2, '0');
    const localDay = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    expect(localDay).toBe('2026-03-05');
    // 时分秒应取「当下」（date 只替换日期）——校验时分秒而非与 now 的绝对差
    // （date 可能是历史日）。
    const now = new Date();
    expect(d.getHours()).toBe(now.getHours());
    expect(d.getMinutes()).toBe(now.getMinutes());
    // 正文前缀同样必须是回填日（不能是 UTC 日）
    expect(e.content.startsWith('[2026-03-05]')).toBe(true);
  });

  it('grep 过滤轴（pattern/tag/peer）——tag 轴来自正文前缀', async () => {
    const { ctx } = await boot();
    ctx.memory.write('a1', { content: '[运维] 部署窗口周三' });
    ctx.memory.write('a1', { content: '[偏好] 用户喜欢简洁', peers: ['alice'] });
    expect(ctx.memory.grep('a1', { pattern: '部署' })).toContain('部署窗口周三');
    expect(ctx.memory.grep('a1', { tag: '偏好' })).toContain('简洁');
    expect(ctx.memory.grep('a1', { peer: 'alice' })).toContain('简洁');
  });

  it('persist 模式：文件落盘 + 外写（fs）即时可见', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.write('a1', { content: '条目一' });
    const file = ctx.memory.timelineFileOf('a1');
    expect(existsSync(file)).toBe(true);
    // fs 外写追加（容错降级路径）
    const { appendFileSync } = await import('node:fs');
    appendFileSync(file, '<!-- 坏头没有时间戳 -->\n裸行内容\n', 'utf-8');
    const entries = ctx.memory.entries('a1');
    expect(entries).toHaveLength(2);
    expect(entries[1].degraded).toBe(true);
  });
});

describe('ac-memory 注入协议（loop/before-run seam + 私有水位 .anchors）', () => {
  /** 经真实 seam 触发（agentLoop.run → loop/before-run waterfall） */
  async function runOnce(ctx: Context, agent: string, conversationId: string) {
    await ctx.agentLoop.run({ agent, model: 'mock-1', system: 'BASE', messages: USER, conversationId });
  }
  /** 尾部 user 消息内容（live 注入对齐：工作数组 = 落账行的包裹形） */
  function tailUser(i = 0): string {
    const m = captured[i]?.messages?.at(-1);
    return m && m.role === 'user' ? String(m.content) : '';
  }

  async function bootSession() {
    const { ctx } = await boot({ fakeSession: true, withAgents: true });
    for (const id of ['a1', 'news', 'user']) ctx.agents.register({ id, model: 'mock@mock-1' });
    return ctx;
  }

  it('无锚（新会话）→ 快照注入：context 行落账 + 同字节 user 消息进工作数组（双写同源）', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '记忆一' });
    ctx.memory.write('a1', { content: '记忆二' });
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('memory-snapshot');
    expect(rows[0].content).toContain('记忆：2 条'); // index 布局统计行（cr-2172）
    expect(rows[0].content).toContain('记忆二');
    expect(rows[0].payload).toBeUndefined(); // 注入行纯回放材料，水位不寄生 payload
    expect(tailUser()).toBe(wrapSystemReminder(rows[0].content!)); // 落账裸文，工作数组包裹 = 回放投影同字节
  });

  it('dryRun（previewSystemPrompt 干跑）→ 不落账不推水位，真实 run 照常快照', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '记忆一' });
    // 干跑（预览形态）：不得快照注入、不得推水位
    await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', system: 'BASE', messages: [], conversationId: 'alice~a1', dryRun: true });
    expect(session.rows.get('alice~a1')).toBeUndefined();
    // 真实 run：无锚 → 快照照常（干跑没吃掉首注）
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('memory-snapshot');
  });

  it('H = S（稳态）→ 不注入（工作数组不加行）', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '记忆一' });
    await runOnce(ctx, 'a1', 'alice~a1');
    captured.length = 0;
    await runOnce(ctx, 'a1', 'alice~a1'); // 第二次：H=S
    expect(session.rows.get('alice~a1')).toHaveLength(1);
    expect(tailUser()).toBe('hi'); // 只有触发消息，无注入体
  });

  it('H > S（他源新写入）→ delta 注入（本会话 origin 过滤）', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '基线条目' });
    await runOnce(ctx, 'a1', 'alice~a1');
    // 本会话写入（origin = alice~a1）：不进 delta（tool-call 历史已有副本）
    ctx.memory.write('a1', { content: '本会话写的', origin: 'alice~a1' });
    // 他源写入（origin = bob~a1）
    ctx.memory.write('a1', { content: '他源写的', origin: 'bob~a1' });
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows).toHaveLength(2);
    expect(rows[1].source).toBe('memory-delta');
    expect(rows[1].content).toContain('他源写的');
    expect(rows[1].content).not.toContain('本会话写的');
    expect(rows[1].payload).toBeUndefined(); // 纯回放材料
  });

  it('delta 接预算（行配置 maxTokens）——超预算只注最近条 + 注记，锚推进到 H 后稳态不补注', async () => {
    const { ctx } = await boot({ fakeSession: true, withAgents: true, memoryConfig: { persist: false, migrate: false, maxTokens: 400 } });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '基线' });
    await runOnce(ctx, 'a1', 'alice~a1');
    // 他源 6 条大条目（每条 ≈130 token，合计远超 400）——修前全量注入
    for (let i = 1; i <= 6; i++) ctx.memory.write('a1', { content: `他源${i} ${'x'.repeat(400)}`, origin: 'bob~a1' });
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows).toHaveLength(2);
    expect(rows[1].source).toBe('memory-delta');
    expect(rows[1].content).toContain('新增记忆 6 条'); // 头行计区间全量
    expect(rows[1].content).toContain('他源6'); // 最近的注入
    expect(rows[1].content).not.toContain('他源1'); // 预算外不注入
    expect(rows[1].content).toMatch(/另有 [1-5] 条更早新增记忆未注入，memory_grep 可查/);
    // 锚推进到 H：预算外条目不追赶——再 run 稳态不注入
    await runOnce(ctx, 'a1', 'alice~a1');
    expect(session.rows.get('alice~a1')!).toHaveLength(2);
  });

  // maxTokens 取自 settingsOf(agent, 'memory', cid)——会话挂载工作区的
  // settings.memory 经 before-run 的 request.conversationId 进链（W 层只在挂载会话生效）
  it('maxTokens 工作区层——挂载会话按 W 层预算截断 delta，同 Agent 未挂载会话走行基线', async () => {
    const { ctx } = await boot({
      fakeSession: true, withAgents: true,
      memoryConfig: { persist: false, migrate: false, maxTokens: 50_000 },
      workspaceSettings: { 'alice~a1': { memory: { maxTokens: 400 } } },
    });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    ctx.agents.register({ id: 'a2', model: 'mock@mock-1' });
    const session = ctx.get('session') as unknown as FakeSession;
    for (const [agent, conv] of [['a1', 'alice~a1'], ['a2', 'carol~a2']] as const) {
      ctx.memory.write(agent, { content: '基线' });
      await runOnce(ctx, agent, conv);
      for (let i = 1; i <= 6; i++) ctx.memory.write(agent, { content: `他源${i} ${'x'.repeat(400)}`, origin: `bob~${agent}` });
      await runOnce(ctx, agent, conv);
    }
    const wRows = session.rows.get('alice~a1')!;
    expect(wRows[1].source).toBe('memory-delta');
    expect(wRows[1].content).not.toContain('他源1'); // W 层 maxTokens=400 → 预算外不注入
    expect(wRows[1].content).toMatch(/另有 [1-5] 条更早新增记忆未注入/);
    const baseRows = session.rows.get('carol~a2')!;
    expect(baseRows[1].source).toBe('memory-delta');
    expect(baseRows[1].content).toContain('他源1'); // 行基线 50000 → 全量注入
  });

  it('水位私有化：脏账本（乱序/无 seq/重复 memory 行在场）不影响判定——锚恒私有', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    // 模拟事故形态的脏账本：v1 无 seq 行 + 重复 delta + 乱序混排——
    // 这些行对判定零影响（水位不在账本上）
    session.rows.set('alice~a1', [
      { role: 'context', source: 'memory-delta', content: '旧 delta\n记忆基线 seq=1', agent_id: 'a1' },
      { role: 'context', source: 'memory-delta', content: '旧 delta\n记忆基线 seq=1', agent_id: 'a1' },
      { role: 'context', source: 'memory-delta', content: '僵尸 v1 行（无 seq 假装最新）', agent_id: 'a1' },
    ]);
    for (let i = 1; i <= 5; i++) ctx.memory.write('a1', { content: i < 5 ? `第${i}条` : '第五条', origin: 'bob~a1' });
    await runOnce(ctx, 'a1', 'alice~a1'); // 无锚 → 快照重定基线（脏行零影响）
    await runOnce(ctx, 'a1', 'alice~a1'); // 稳态
    ctx.memory.write('a1', { content: '第六条', origin: 'bob~a1' });
    await runOnce(ctx, 'a1', 'alice~a1'); // delta
    const rows = session.rows.get('alice~a1')!;
    // 按内容标记断言（预置脏行 source 也是 memory-delta，不能按 source 计数）：
    // 快照注入恰 1 次、delta 注入恰 1 次且只含第六条——脏账本不产生任何额外注入
    expect(rows.filter((r) => r.content.includes('第六条'))).toHaveLength(1);
    const injected = rows.filter((r) => r.content.includes('第六条'))[0];
    expect(injected.source).toBe('memory-delta');
    expect(rows.filter((r) => r.source === 'memory-snapshot' && !r.content.includes('旧'))).toHaveLength(1);
    expect(injected.content).not.toContain('第五条');
  });

  it('H < S（文件被人工缩短）→ 全量重定基线（快照自愈）', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '一' });
    ctx.memory.write('a1', { content: '二' });
    await runOnce(ctx, 'a1', 'alice~a1');
    // 模拟锚在 seq=5 但盘上只剩 1 条（人工删行）——锚行保留、时间线缩短
    const rows = session.rows.get('alice~a1')!;
    rows.length = 0;
    rows.push({ role: 'context', source: 'memory-snapshot', content: 'x\n记忆基线 seq=5', agent_id: 'a1' });
    const secondCtx = await bootSession();
    const s2 = secondCtx.get('session') as unknown as FakeSession;
    s2.rows.set('alice~a1', [{ role: 'context', source: 'memory-snapshot', content: 'x\n记忆基线 seq=5', agent_id: 'a1' }]);
    secondCtx.memory.write('a1', { content: '仅存一条' });
    await runOnce(secondCtx, 'a1', 'alice~a1');
    const r2 = s2.rows.get('alice~a1')!;
    expect(r2).toHaveLength(2);
    expect(r2[1].source).toBe('memory-snapshot'); // H<S → 快照重定基线
  });

  it('双人格共桶：水位 per-Agent 私有——共桶对方水位天然隔离', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    // news 人格：4 条，已注入（锚在 news 自己的 .anchors 里）
    for (let i = 0; i < 4; i++) ctx.memory.write('news', { content: `news 记忆 ${i + 1}` });
    await runOnce(ctx, 'news', 'news~user');
    // user 人格：1 条——共桶内 news 的注入行在场，但 user 的水位在自己的锚文件（零串台可能）
    ctx.memory.write('user', { content: 'user 记忆' });
    await runOnce(ctx, 'user', 'news~user');
    const rows = session.rows.get('news~user')!;
    expect(rows).toHaveLength(2);
    expect(rows[1].agent_id).toBe('user');
    // news 侧稳态复跑（user 的注入行在场——news 水位不受影响，稳态不注入）
    await runOnce(ctx, 'news', 'news~user');
    expect(rows).toHaveLength(2); // H=S=4 稳态不注入
  });

  it('锚持久化（persist 模式）：跨 Context 重启水位存活——重启后稳态不重注', async () => {
    const root = tmpRoot();
    const first = await boot({ memoryConfig: { root, migrate: false }, fakeSession: true });
    for (let i = 1; i <= 3; i++) first.ctx.memory.write('a1', { content: `条目${i}` });
    const s1 = first.ctx.get('session') as unknown as FakeSession;
    const run1 = async () => first.ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', system: 'BASE', messages: USER, conversationId: 'alice~a1' });
    await run1(); // 快照 + 锚落盘
    await run1(); // 稳态
    expect(s1.rows.get('alice~a1')).toHaveLength(1);
    // 新 Context（新 MemoryService 实例读同一数据根）：锚从盘上恢复
    const ctx2 = new Context();
    const fibers2: Fiber[] = [];
    for (const row of [toolsRow, llmRow, {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) { c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] }); },
    }, loopRow] as any[]) {
      const fiber = ctx2.plugin(row);
      await fiber;
      fibers2.push(fiber);
    }
    const fiber = ctx2.plugin(FakeSession as any);
    await fiber;
    fibers2.push(fiber);
    const fiber2 = ctx2.plugin(memoryRow, { root, migrate: false });
    await fiber2;
    fibers2.push(fiber2);
    booted.push({ ctx: ctx2, fibers: fibers2 });
    const s2 = ctx2.get('session') as unknown as FakeSession;
    // 账本随数据根持久（FakeSession 是内存替身）：搬运注入行 = 重启后回放在场
    //（稳态判定同时看锚与回放——只搬锚不搬行 = 压缩出清形态）
    s2.rows.set('alice~a1', s1.rows.get('alice~a1') ?? []);
    await ctx2.agentLoop.run({ agent: 'a1', model: 'mock-1', system: 'BASE', messages: USER, conversationId: 'alice~a1' });
    expect(s2.rows.get('alice~a1')).toHaveLength(1); // 锚存活且回放在场 → H=S 稳态，不注入
    // 锚文件确实在盘上
    expect(existsSync(join(root, 'files', 'a1', 'memory', '.anchors.json'))).toBe(true);
  });

  it('空时间线不注入', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    await runOnce(ctx, 'a1', 'alice~a1');
    expect(session.rows.get('alice~a1')).toBeUndefined();
  });

  it('压缩出清记忆行（回放读面无本 Agent 记忆行，锚仍 S=H）→ 视为无锚 → 快照重定基线；他 Agent 的记忆行不算在场', async () => {
    const ctx = await bootSession();
    const session = ctx.get('session') as unknown as FakeSession;
    ctx.memory.write('a1', { content: '记忆一' });
    await runOnce(ctx, 'a1', 'alice~a1'); // 快照 + 锚
    await runOnce(ctx, 'a1', 'alice~a1'); // 稳态
    expect(session.rows.get('alice~a1')).toHaveLength(1);
    // 压缩：记忆行被边界 shadow，读面不投影；共桶里只剩他 Agent 的记忆行
    session.rows.set('alice~a1', [{ role: 'context', source: 'memory-snapshot', content: '他 Agent 的快照', agent_id: 'someone-else' }]);
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows).toHaveLength(2);
    expect(rows[1].source).toBe('memory-snapshot'); // 无锚语义 → 快照重定基线（非 delta）
    expect(rows[1].agent_id).toBe('a1');
    expect(rows[1].content).toContain('记忆一');
    await runOnce(ctx, 'a1', 'alice~a1'); // 重注行回放在场 → 回到稳态
    expect(session.rows.get('alice~a1')).toHaveLength(2);
  });

  it('快照 index 布局进注入（cr-2172）：规则一链一行进问题簿、记录进最近段', async () => {
    const ctx = await bootSession();
    ctx.memory.write('a1', { content: '[教训] 规则甲', kind: 'rule', summary: '甲规则' });
    ctx.memory.write('a1', { content: '[事实] 记录乙', origin: 'bob~a1' });
    await runOnce(ctx, 'a1', 'alice~a1');
    const session = ctx.get('session') as unknown as FakeSession;
    const snap = session.rows.get('alice~a1')![0].content;
    expect(snap).toContain('【问题簿】');
    expect(snap).toContain('#1 甲规则');
    expect(snap).toContain('【最近】');
    expect(snap).toContain('记录乙');
  });
});

describe('锚健壮性（脏输入自愈）', () => {
  const runOnce = (ctx: Context, agent: string, conversationId: string) =>
    ctx.agentLoop.run({ agent, model: 'mock-1', system: 'BASE', messages: USER, conversationId });

  it('锚文件损坏/缺席 → fail-soft：按无锚处理，快照自愈一次后恢复稳态', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false }, fakeSession: true });
    ctx.memory.write('a1', { content: '条目一' });
    await runOnce(ctx, 'a1', 'alice~a1'); // 快照 + 锚落盘
    // 损坏锚文件（半写 JSON）
    writeFileSync(join(root, 'files', 'a1', 'memory', '.anchors.json'), '{"alice~a1": 1', 'utf-8');
    const session = ctx.get('session') as unknown as FakeSession;
    const before = (session.rows.get('alice~a1') ?? []).length;
    await runOnce(ctx, 'a1', 'alice~a1'); // 按无锚 → 再注一次快照（幂等自愈，非震荡）
    const rows = session.rows.get('alice~a1')!;
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)!.source).toBe('memory-snapshot');
    await runOnce(ctx, 'a1', 'alice~a1'); // 锚已重写 → 稳态
    expect(session.rows.get('alice~a1')!.length).toBe(before + 1);
  });

  it('时间线被人工缩短（H<S）→ 快照重定基线 + 锚回落到 H（单调不降只对合法推进）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false }, fakeSession: true });
    for (let i = 1; i <= 3; i++) ctx.memory.write('a1', { content: `条目${i}` });
    await runOnce(ctx, 'a1', 'alice~a1'); // S=3
    // 人工删行：直接重写 timeline 只留 1 条
    const file = ctx.memory.timelineFileOf('a1');
    const first = ctx.memory.entries('a1')[0];
    writeFileSync(file, `<!-- at:${first.at} | origin:${first.origin ?? 'a1'} -->\n[2026-11-18] [事实] 条目1\n`, 'utf-8');
    const session = ctx.get('session') as unknown as FakeSession;
    await runOnce(ctx, 'a1', 'alice~a1');
    const rows = session.rows.get('alice~a1')!;
    expect(rows.at(-1)!.source).toBe('memory-snapshot'); // H<S → 快照重定基线
    // 且锚回落（否则永久卡在 H<S 循环快照）——再跑一次应稳态
    await runOnce(ctx, 'a1', 'alice~a1');
    expect(session.rows.get('alice~a1')!.length).toBe(rows.length);
  });
});

describe('system 静态指引（字节恒定）', () => {
  it('注入 memory-guide 块（不含记忆内容）', async () => {
    const { ctx } = await boot({ withAgents: true });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    ctx.memory.write('a1', { content: '秘密内容不应进 system' });
    await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', system: 'BASE', messages: USER });
    const sys = systemOf();
    expect(sys).toContain('memory-guide');
    expect(sys).not.toContain('秘密内容');
    // 字节恒定：写新条目后 system 不变
    ctx.memory.write('a1', { content: '新条目' });
    captured.length = 0;
    await ctx.agentLoop.run({ agent: 'a1', model: 'mock-1', system: 'BASE', messages: USER });
    expect(systemOf()).toBe(sys);
  });
});

describe('工具面（memory_write / memory_grep）', () => {
  it('memory_write 写入 + 返回 seq；执行身份铸造 origin', async () => {
    const { ctx } = await boot({ withAgents: true });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    const defs = ctx.tools.list();
    expect(defs.map((d) => d.name)).toContain('memory_write');
    expect(defs.map((d) => d.name)).toContain('memory_grep');
    const write = defs.find((d) => d.name === 'memory_write')!;
    const r = await write.execute({ content: '工具写入的条目' }, { name: 'memory_write', agentId: 'a1', conversationId: 'alice~a1' });
    expect(r.ok).toBe(true);
    expect(ctx.memory.entries('a1')).toHaveLength(1);
    expect(ctx.memory.entries('a1')[0].origin).toBe('alice~a1'); // 执行身份铸造 origin
  });

  it('memory_grep 输出条目级分组', async () => {
    const { ctx } = await boot({ withAgents: true });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    ctx.memory.write('a1', { content: '查找我' });
    const grep = ctx.tools.list().find((d) => d.name === 'memory_grep')!;
    const r = await grep.execute({ pattern: '查找' }, { name: 'memory_grep', agentId: 'a1' });
    expect(r.ok).toBe(true);
    expect(String((r as { output?: unknown }).output)).toContain('#1');
  });
});

describe('v3 四型与问题链（cr-2172）', () => {
  it('state 未写 until → 缺省有效期 = 今天 + stateTtlDays；写 YYYY-MM-DD → 该本地日终', async () => {
    const { ctx } = await boot();
    ctx.memory.write('a1', { content: '[待办] 补核', kind: 'state' });
    ctx.memory.write('a1', { content: '[待办] 限时', kind: 'state', until: '2027-01-31' });
    const [a, b] = ctx.memory.entries('a1');
    const days = (Date.parse(a!.until!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13);
    expect(days).toBeLessThan(15);
    expect(new Date(b!.until!).getDate()).toBe(31);
    expect(new Date(b!.until!).getHours()).toBe(23);
  });

  it('requireKind：开 → 不带 kind 拒绝并指路；关 → 按标签推导并在回执提示', async () => {
    const strict = await boot({ withAgents: true, workspaceSettings: { 'alice~a1': { memory: { requireKind: true } } } });
    strict.ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    const write = strict.ctx.tools.list().find((d) => d.name === 'memory_write')!;
    const denied = await write.execute({ content: '[教训] 无型' }, { name: 'memory_write', agentId: 'a1', conversationId: 'alice~a1' });
    expect(denied.ok).toBe(false);
    expect(String(denied.error)).toContain('kind');
    expect(strict.ctx.memory.entries('a1')).toHaveLength(0);
    const ok = await write.execute({ content: '[教训] 有型', kind: 'rule' }, { name: 'memory_write', agentId: 'a1', conversationId: 'alice~a1' });
    expect(ok.ok).toBe(true);

    const lax = await boot({ withAgents: true });
    lax.ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    const w2 = lax.ctx.tools.list().find((d) => d.name === 'memory_write')!;
    const r = await w2.execute({ content: '[教训] 软引导' }, { name: 'memory_write', agentId: 'a1' });
    expect(r.ok).toBe(true);
    expect(String((r as { output?: unknown }).output)).toContain('按标签推导为 rule');
  });

  it('工具写链字段（thread/observe/expect/summary/links）落头注释；memory_grep thread 列全链', async () => {
    const { ctx } = await boot({ withAgents: true });
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    const w = ctx.tools.list().find((d) => d.name === 'memory_write')!;
    const call = { name: 'memory_write', agentId: 'a1', conversationId: 'a1~a1' };
    await w.execute({ content: '[教训] 原始', kind: 'rule', expect: '预期' }, call);
    await w.execute({ content: '[教训] 复发', kind: 'rule', thread: '1', observe: { target: '#1', outcome: 'miss' }, summary: '根因→规则' }, call);
    await w.execute({ content: '[教训] 研究第 1 轮' }, call);
    await w.execute({ content: '[记录] 研究线收口', kind: 'record', thread: 'cr-7', links: [3] }, call);
    const entries = ctx.memory.entries('a1');
    expect(entries[1]).toMatchObject({ thread: '#1', observe: { target: '#1', outcome: 'miss' }, summary: '根因→规则' });
    expect(entries[3]).toMatchObject({ thread: 'cr-7', links: [3] });
    const grep = ctx.tools.list().find((d) => d.name === 'memory_grep')!;
    const r = await grep.execute({ thread: '1' }, { name: 'memory_grep', agentId: 'a1' });
    const out = String((r as { output?: unknown }).output);
    expect(out).toContain('#1 ');
    expect(out).toContain('#2 ');
    expect(out).not.toContain('#3 ');
    // links 收编：被标成「教训」的研究轮次按收编条改型为 record，并归外部链 cr-7
    expect(deriveThreads(entries).kindOf.get(3)).toBe('record');
    const r2 = await grep.execute({ thread: 'cr-7', kind: 'record' }, { name: 'memory_grep', agentId: 'a1' });
    expect(String((r2 as { output?: unknown }).output)).toContain('#3 ');
  });

  it('带链字段的条目可 forget（头行重建含链字段——否则静默拒删）', async () => {
    const { ctx } = await boot();
    ctx.memory.write('a1', { content: '[教训] 带链', kind: 'rule', thread: '#9', expect: 'e', summary: 's', observe: { target: '#9', outcome: 'hit' }, env: 'm@f', links: [3] });
    expect(ctx.memory.forget('a1', 1).ok).toBe(true);
    expect(ctx.memory.entries('a1')).toHaveLength(0);
  });

});

describe('物化 seq + memory_forget（回收站语义）', () => {
  it('write 物化单调 seq；连续写入 seq 递增且头注释携带', async () => {
    const { ctx } = await boot();
    const s1 = ctx.memory.write('a1', { content: '一' });
    const s2 = ctx.memory.write('a1', { content: '二' });
    expect(s1).toBe(1);
    expect(s2).toBe(2);
    const entries = ctx.memory.entries('a1');
    expect(entries[1].seq).toBe(2);
  });

  it('forget 尾部后新写不撞号（forget 文件守护高水位）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.write('a1', { content: '一' });
    ctx.memory.write('a1', { content: '二' });
    ctx.memory.write('a1', { content: '三' });
    expect(ctx.memory.forget('a1', 3).ok).toBe(true);
    // 尾部删除后主文件 maxSeq 回落到 2，但 forget 文件记录 seq:3——新铸 seq=4
    const s4 = ctx.memory.write('a1', { content: '四' });
    expect(s4).toBe(4);
    const entries = ctx.memory.entries('a1');
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 4]);
    // forget 归档文件存在且含副本
    const forgetFile = ctx.memory.forgetFileOf('a1');
    expect(existsSync(forgetFile)).toBe(true);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(forgetFile, 'utf-8')).toContain('seq:3');
  });

  it('forget 中间条目：主文件剔除、其余 seq 不变、幂等续删', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    for (const c of ['一', '二', '三', '四']) ctx.memory.write('a1', { content: c });
    const r = ctx.memory.forget('a1', 2, '冗余');
    expect(r.ok).toBe(true);
    expect(ctx.memory.entries('a1').map((e) => e.seq)).toEqual([1, 3, 4]);
    expect(ctx.memory.grep('a1', {})).not.toContain('二');
    // 幂等：重复 forget 同一 seq —— 已不在主文件，ok:false 语义清晰
    const again = ctx.memory.forget('a1', 2);
    expect(again.ok).toBe(false);
    expect(String(again.error)).toContain('不存在');
  });

  it('降级行不可 forget（无稳定句柄守卫）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.write('a1', { content: '正常条' });
    const { appendFileSync } = await import('node:fs');
    // 坏头注释构造降级行（无 at 无字段 → parse 降级；裸行会并入前条正文不独立成条）
    appendFileSync(ctx.memory.timelineFileOf('a1'), '<!-- 坏头 -->\n降级正文\n', 'utf-8');
    const entries = ctx.memory.entries('a1');
    const degraded = entries.find((e) => e.degraded === true);
    expect(degraded).toBeDefined();
    const r = ctx.memory.forget('a1', degraded!.seq);
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('降级');
  });

  it('撞号防线：无 seq 写入方写入的条目不与新铸 seq 冲突（条目数作下界）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.write('a1', { content: '一' });
    ctx.memory.write('a1', { content: '二' });
    // 模拟不铸 seq 的写入方（mintEntry 不铸 seq）：头注释无 seq 字段
    const { appendFileSync, readFileSync } = await import('node:fs');
    appendFileSync(
      ctx.memory.timelineFileOf('a1'),
      '<!-- at:2026-11-22T15:45:43.423Z | origin:old-shell -->\n[2026-11-22] 旧壳写入\n',
      'utf-8',
    );
    // 该条 parse 位置派生 seq=3；新铸必须跨过它（=4），不能是 3
    expect(ctx.memory.write('a1', { content: '三' })).toBe(4);
    const seqs = ctx.memory.entries('a1').map((e) => e.seq);
    expect(seqs).toEqual([1, 2, 3, 4]);
    expect(new Set(seqs).size).toBe(4); // 零撞号
    void readFileSync;
  });

  it('混合顺编：已物化条目保号（跨会话引用不失效），无 seq 条目接续', async () => {
    const root = tmpRoot();
    const dir = join(root, 'files', 'a1', 'memory');
    mkdirSync(dir, { recursive: true });
    // 混合形态：物化 seq 1/2/4（3 被 forget 过，留空号）+ 一条无 seq 条目
    writeFileSync(join(dir, 'timeline.md'), [
      '<!-- at:2026-10-01T00:00:00.000Z | origin:old | seq:1 -->',
      '[2026-10-01] 一',
      '<!-- at:2026-10-02T00:00:00.000Z | origin:old | seq:2 -->',
      '[2026-10-02] 二',
      '<!-- at:2026-10-04T00:00:00.000Z | origin:old | seq:4 -->',
      '[2026-10-04] 四',
      '<!-- at:2026-10-05T00:00:00.000Z | origin:old-shell -->',
      '[2026-10-05] 旧壳无seq',
    ].join('\n') + '\n', 'utf-8');
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.materializeSeq('a1');
    const seqs = ctx.memory.entries('a1').map((e) => e.seq);
    // 1/2/4 保号，无 seq 条目取 max+1=5（空号 3 不复用）
    expect(seqs).toEqual([1, 2, 4, 5]);
  });
  it('materializeSeq 顺编：存量文件获得物化 seq（幂等）', async () => {
    const root = tmpRoot();
    // 手工铺存量格式（无 seq 头注释）
    const dir = join(root, 'files', 'a1', 'memory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'timeline.md'), [
      '<!-- at:2026-10-01T00:00:00.000Z | origin:old -->',
      '[2026-10-01] 旧条目一',
      '<!-- at:2026-10-02T00:00:00.000Z | origin:old -->',
      '[2026-10-02] 旧条目二',
    ].join('\n') + '\n', 'utf-8');
    const { ctx } = await boot({ memoryConfig: { root, migrate: false } });
    ctx.memory.materializeSeq('a1');
    const entries = ctx.memory.entries('a1');
    expect(entries.map((e) => e.seq)).toEqual([1, 2]);
    // 再跑一次幂等（seq 不变），新写接着 3
    ctx.memory.materializeSeq('a1');
    expect(ctx.memory.write('a1', { content: '新条' })).toBe(3);
  });
});

describe('记忆整理轮（dream）', () => {
  /** 起一个带 conversation stub 的 Context（deliver 只记录，不真跑 run） */
  async function bootDream(opts: { root: string; delivered: Array<Record<string, unknown>>; dream?: Record<string, unknown> }) {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    class FakeConversation extends Service {
      constructor(c: Context) { super(c, 'conversation'); }
      async deliver(agentId: string, inbound: string, options: Record<string, unknown> = {}) {
        opts.delivered.push({ agentId, inbound, ...options });
        return { kind: 'run' };
      }
    }
    for (const row of [toolsRow, llmRow, loopRow, agentsRow, FakeConversation]) {
      const fiber = ctx.plugin(row as any);
      await fiber;
      fibers.push(fiber);
    }
    const fiber = ctx.plugin(memoryRow, { root: opts.root, migrate: false, ...(opts.dream ? { dream: opts.dream } : {}) });
    await fiber;
    fibers.push(fiber);
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    booted.push({ ctx, fibers });
    return ctx;
  }

  /** 直接调用触发检测（不依赖真 run——after-run 事件在生产由 loop 发） */
  async function trigger(ctx: Context): Promise<void> {
    const ctl = (ctx.memory as any).dreamController ?? null;
    void ctl;
    // 触发面经挂载的 loop/after-run 监听；测试直接 emit 等价载荷
    (ctx as any).emit('loop/after-run', { agent: 'a1', runId: 'run-other', conversationId: 'a1~a1' }, { ok: true });
    await new Promise((r) => setTimeout(r, 30));
  }

  it('新增够多 → 唤醒整理 run（自会话 + 事件成因 dream + 三件套指令）', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 2 } });
    ctx.memory.write('a1', { content: '[约定] 一' });
    ctx.memory.write('a1', { content: '[教训] 二' });
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].conversationId).toBe('a1~a1');
    expect(delivered[0].origin).toBe('dream'); // 成因由事件信封 origin 承载
    expect(delivered[0].mechanism).toBeUndefined();
    expect(String(delivered[0].requestId)).toMatch(/^dream-run-/);
    const prompt = String(delivered[0].inbound);
    expect(prompt).toContain('记忆整理');
    expect(prompt).toContain('memory_forget');
    expect(prompt).toContain('2 条'); // 统计行
  });

  it('新增不足 / 无记忆 → 不唤醒', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 10 } });
    await trigger(ctx); // 空时间线
    expect(delivered).toHaveLength(0);
    ctx.memory.write('a1', { content: '一' });
    await trigger(ctx); // 1 条 < 10
    expect(delivered).toHaveLength(0);
  });

  it('条目超硬阈值可绕开新增门槛（膨胀治理）', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 999, maxEntries: 2 } });
    ctx.memory.write('a1', { content: '一' });
    ctx.memory.write('a1', { content: '二' });
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
  });

  it('未链规则 ≥N（新增不足也唤醒）→ 指令含四型盘点与归链动作（cr-2172）', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 999, minUnlinked: 3 } });
    for (const c of ['[教训] 甲', '[教训] 乙', '[教训] 丙']) ctx.memory.write('a1', { content: c, kind: 'rule' });
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
    const prompt = String(delivered[0].inbound);
    expect(prompt).toContain('规则 3 链');
    expect(prompt).toContain('未链（孤立条目）3');
    expect(prompt).toContain('1. 归链');
    expect(prompt).toContain('原件不 forget');
  });

  it('验证欠账 ≥M（有 expect 无 observe）→ 唤醒', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 999, minDebts: 2 } });
    ctx.memory.write('a1', { content: '[教训] 甲', kind: 'rule', expect: '甲预期' });
    await trigger(ctx);
    expect(delivered).toHaveLength(0); // 欠账 1 < 2
    ctx.memory.write('a1', { content: '[教训] 乙', kind: 'rule', expect: '乙预期' });
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
    expect(String(delivered[0].inbound)).toContain('验证欠账（有预期无观察）2');
  });

  it('整理轮自身收束 → 记水位且不重复触发（防自激）', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 1 } });
    ctx.memory.write('a1', { content: '一' });
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
    const requestId = String(delivered[0].requestId);
    // 模拟整理轮收束（runId = 'run-' + requestId）
    (ctx as any).emit('loop/after-run', { agent: 'a1', runId: 'run-' + requestId, conversationId: 'a1~a1' }, { ok: true });
    await new Promise((r) => setTimeout(r, 30));
    expect(delivered).toHaveLength(1); // 自身收束不投递
    // 水位落盘（冷却生效：紧接着再检测也不投递）
    const stateFile = join(root, 'files', 'a1', 'memory', '.dream.json');
    const { readFileSync } = await import('node:fs');
    const state = JSON.parse(readFileSync(stateFile, 'utf-8')) as { lastDreamAt?: number; lastEntryCount?: number };
    expect(typeof state.lastDreamAt).toBe('number');
    expect(state.lastEntryCount).toBe(1);
    await trigger(ctx);
    expect(delivered).toHaveLength(1); // 冷却期内不唤醒
  });

  it('重试下界：上次尝试未满 1h → 不投递（状态文件回读完整）', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    // 预置状态：刚尝试过（pending 因进程重启丢失，只剩落盘水位）
    const dir = join(root, 'files', 'a1', 'memory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.dream.json'), JSON.stringify({ lastAttemptAt: Date.now() }), 'utf-8');
    const ctx = await bootDream({ root, delivered, dream: { minNewEntries: 1 } });
    ctx.memory.write('a1', { content: '一' });
    await trigger(ctx);
    expect(delivered).toHaveLength(0); // 1h 重试下界内不投
    // 投递成功后应把尝试时刻落盘（下次进程重启仍受约束）
    writeFileSync(join(dir, '.dream.json'), JSON.stringify({ lastAttemptAt: Date.now() - 2 * 3600_000 }), 'utf-8');
    await trigger(ctx);
    expect(delivered).toHaveLength(1);
    const { readFileSync: readSync } = await import('node:fs');
    const state = JSON.parse(readSync(join(dir, '.dream.json'), 'utf-8')) as { lastAttemptAt?: number };
    expect(typeof state.lastAttemptAt).toBe('number');
  });
  it('settings 关闭 → 不唤醒', async () => {
    const root = tmpRoot();
    const delivered: Array<Record<string, unknown>> = [];
    const ctx = await bootDream({ root, delivered, dream: { enabled: false, minNewEntries: 1 } });
    ctx.memory.write('a1', { content: '一' });
    await trigger(ctx);
    expect(delivered).toHaveLength(0);
  });

  it('conversation 行缺席 → 静默降级（不抛错）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot({ memoryConfig: { root, migrate: false, dream: { minNewEntries: 1 } } });
    ctx.memory.write('a1', { content: '一' });
    (ctx as any).emit('loop/after-run', { agent: 'a1', runId: 'run-x', conversationId: 'a1~a1' }, { ok: true });
    await new Promise((r) => setTimeout(r, 30)); // 不抛错即通过
  });
});
describe('存量迁移（幂等 marker）', () => {
  it('旧桶 + memory tag + conversation 在装 → 迁移投递（内嵌内容零路径）+ marker 落盘；二次构造跳过', async () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'files', 'a1', 'memory'), { recursive: true });
    writeFileSync(join(root, 'files', 'a1', 'memory', 'alice~a1.md'), '旧记忆内容', 'utf-8');
    const delivered: Array<{ agentId: string; prompt: string }> = [];
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const mk = async () => {
      const fiber = ctx.plugin(memoryRow, { root });
      await fiber;
      fibers.push(fiber);
      await ctx.memory.migrateLegacyBuckets(); // 显式触发（boot 路径为延迟一拍的自动触发）
    };
    class FakeConversation extends Service {
      constructor(c: Context) {
        super(c, 'conversation');
      }
      async deliver(agentId: string, inbound: string) {
        delivered.push({ agentId, prompt: inbound });
        return { kind: 'run' };
      }
    }
    for (const row of [toolsRow, llmRow, loopRow, agentsRow, FakeConversation]) {
      const fiber = ctx.plugin(row as any);
      await fiber;
      fibers.push(fiber);
    }
    ctx.agents.register({ id: 'a1', model: 'mock@mock-1' });
    booted.push({ ctx, fibers });
    await mk(); // 第一次：投递 + marker
    expect(delivered).toHaveLength(1);
    // 指路形态（不内嵌旧桶内容）：指向 ./memory + 两种写入方式
    expect(delivered[0].prompt).toContain('./memory');
    expect(delivered[0].prompt).toContain('memory_write');
    expect(delivered[0].prompt).toContain('timeline.md');
    expect(delivered[0].prompt).not.toContain('旧记忆内容'); // 不内嵌
    expect(existsSync(join(root, 'files', 'a1', 'memory', '.migrated'))).toBe(true);
    // 第二次（新 Context，marker 已落盘）：幂等跳过
    const ctx2 = new Context();
    const fibers2: Fiber[] = [];
    const delivered2: Array<unknown> = [];
    const Conversation2 = class extends FakeConversation {
      delivered2Ref = delivered2;
      async deliver(agentId: string, inbound: string) {
        this.delivered2Ref.push({ agentId, inbound });
        return { kind: 'run' };
      }
    };
    void delivered;
    for (const row of [toolsRow, llmRow, loopRow, agentsRow, Conversation2, memoryRow]) {
      const fiber = ctx2.plugin(row as any, row === memoryRow ? { root } : undefined);
      await fiber;
      fibers2.push(fiber);
    }
    ctx2.agents.register({ id: 'a1', model: 'mock@mock-1' });
    booted.push({ ctx: ctx2, fibers: fibers2 });
    await new Promise((r) => setTimeout(r, 250));
    expect(delivered2).toHaveLength(0);
  });

  it('行装载单闸：有存量桶的普通 Agent 全迁（无标签门）；预设不迁', async () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'files', 'ia', 'memory'), { recursive: true });
    writeFileSync(join(root, 'files', 'ia', 'memory', 'u~ia.md'), 'infra Agent 的旧记忆', 'utf-8');
    const delivered: Array<{ agentId: string; prompt: string }> = [];
    const ctx = new Context();
    const fibers: Fiber[] = [];
    class FakeConversation extends Service {
      constructor(c: Context) { super(c, 'conversation'); }
      async deliver(agentId: string, inbound: string) {
        delivered.push({ agentId, prompt: inbound });
        return { kind: 'run' };
      }
    }
    // 假 agentStore：捕获 saveAgent
    const saved: Array<Record<string, unknown>> = [];
    class FakeAgentStore extends Service {
      constructor(c: Context) { super(c, 'agentStore'); }
      saveAgent(config: Record<string, unknown>) { saved.push(config); }
    }
    for (const row of [toolsRow, llmRow, loopRow, agentsRow, FakeConversation, FakeAgentStore, memoryRow]) {
      const fiber = ctx.plugin(row as any, row === memoryRow ? { root } : undefined);
      await fiber;
      fibers.push(fiber);
    }
    ctx.agents.register({ id: 'ia', model: 'mock@mock-1' });
    ctx.agents.register({ id: '__preset__', model: 'mock@mock-1' });
    booted.push({ ctx, fibers });
    await ctx.memory.migrateLegacyBuckets();
    // 普通 Agent：投递迁移（无标签门——行装载单闸）
    expect(delivered).toHaveLength(1);
    expect(delivered[0].agentId).toBe('ia');
    expect(saved).toHaveLength(0); // 无补标签通路（行装载单闸，无标签门）
    // 预设（词形判定）不迁移
    expect(existsSync(join(root, 'files', 'ia', 'memory', '.migrated'))).toBe(true);
  });

  it('投递失败不落 marker（重试语义：投递成功才 writeMarker）', async () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'files', 'a2', 'memory'), { recursive: true });
    writeFileSync(join(root, 'files', 'a2', 'memory', 'b~a2.md'), '内容', 'utf-8');
    const delivered: Array<unknown> = [];
    const ctx = new Context();
    const fibers: Fiber[] = [];
    class FakeConversation extends Service {
      constructor(c: Context) {
        super(c, 'conversation');
      }
      async deliver(agentId: string, inbound: string) {
        delivered.push({ agentId, inbound });
        throw new Error('deliver 失败');
      }
    }
    for (const row of [toolsRow, llmRow, loopRow, agentsRow, FakeConversation, memoryRow]) {
      const fiber = ctx.plugin(row as any, row === memoryRow ? { root } : undefined);
      await fiber;
      fibers.push(fiber);
    }
    ctx.agents.register({ id: 'a2', model: 'mock@mock-1' });
    booted.push({ ctx, fibers });
    await ctx.memory.migrateLegacyBuckets().catch(() => {});
    expect(delivered).toHaveLength(1);
    expect(existsSync(join(root, 'files', 'a2', 'memory', '.migrated'))).toBe(false);
  });
});