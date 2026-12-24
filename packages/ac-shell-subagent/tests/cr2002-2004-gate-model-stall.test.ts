// ============================================================
// cr2002-2004-gate-model-stall.test.ts —— 并发闸自排除 / 模型校验 / 进度停滞看门狗 / active 过滤
//   · cr-2002 在飞 = 委派域中子任务会话（快照 origin 'subagent'）∧ per-门活跃：父会话自身（origin 'direct'——定时唤醒
//     信封把会话登记进委派域的形态）/ 只有目录无快照 / 调用会话本身 → 都不占名额；busy 回执 holders 带名称 + 发起会话
//   · cr-2003 spawn_subagent / define_executor 的 model 不在连接池 → ok:false 带 roster（校验错先于容量信号、零投递）；
//     连接最近 AUTH/QUOTA 失败 / name@model 的 model 不在声明清单 → 回执 note 告警；llm 行缺席不校验
//   · cr-2004 sweepProgressStalls：在飞任务账本最近一行 ≥ stallNotifyMs → 向 lead 投一次（origin job + steer），同停滞不重报、
//     恢复步进重新武装、无发起会话计数不投、阈值 0 不扫、无在飞不读设置；subagents({active:true}) 只列在飞
// 轻量桩（cr1963 / cr1970 同形）：快照真落盘（isInProcessTask / originConversationOf 读 session.json）、账本夹具直写。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { writeAgentConfig, writePluginConfigAt } from 'ac-agents-core';
import { makeSubagentRow, type ShellSubagentService } from '../src/service.ts';
import { DEFAULT_STALL_NOTIFY_MS } from '../src/defaults.ts';

const ROOT = path.join('sandbox', 'test-cr2002-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
const SHELL_ROWS = [{ id: 'fs-tools', tree: 'shell' as const, zone: 'capability' as const }];
const SELF = '01a29ddd-0620-72f4-b109-463049695c17';
const TASK_A = '11111111-1111-4111-8111-111111111111';
const TASK_B = '22222222-2222-4222-8222-222222222222';
const CALL = { agentId: 'a', conversationId: SELF } as never;
const MIN = 60_000;

type ToolLike = { name: string; execute: (args: Record<string, unknown>, call: unknown) => Promise<{ ok: boolean; output?: Record<string, unknown>; error?: string }> };
type LlmMock = { resolveProvider(q: { provider?: string; model: string }): string; stats(): Array<{ name: string; models: string[]; lastError?: { kind: string; at: number; message: string } }> };
interface Tree {
  tools: Record<string, ToolLike>;
  delivered: Array<{ agentId: string; message: string; options: Record<string, unknown> | undefined }>;
  settingsCalls: number;
  svc: ShellSubagentService;
  dispose: () => Promise<void>;
}

async function boot(input: { settingsOf?: (id: string, key?: string, cid?: string) => unknown; running?: ReadonlySet<string>; llm?: LlmMock } = {}): Promise<Tree> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const delivered: Tree['delivered'] = [];
  const tools: Record<string, ToolLike> = {};
  let settingsCalls = 0;
  const toolDefs = [{ name: 'run_code', modeEntry: 'tc-programmatic' }, { name: 'spawn_subagent' }, { name: 'read' }];
  fibers.push(ctx.plugin({ name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: (d: ToolLike) => { tools[d.name] = d; }, list: () => toolDefs }); } } as never, undefined as never));
  fibers.push(ctx.plugin({ name: 'mock-agents', apply(c: Context) {
    c.provide('agents', { settingsOf: (id: string, key?: string, cid?: string) => { settingsCalls++; return input.settingsOf?.(id, key, cid); } });
  } } as never, undefined as never));
  fibers.push(ctx.plugin({ name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: () => () => {} }); } } as never, undefined as never));
  fibers.push(ctx.plugin({ name: 'mock-conversation', apply(c: Context) {
    c.provide('conversation', {
      isRunActive: (cid: string) => input.running?.has(cid) === true,
      writeSessionSnapshot: (uuid: string, snap: Record<string, unknown>) => { writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', uuid), 'session', snap); },
      deliver: async (agentId: string, message: string, options?: Record<string, unknown>) => { delivered.push({ agentId, message, options }); return {}; },
      interrupt: () => true,
    });
  } } as never, undefined as never));
  if (input.llm !== undefined) {
    fibers.push(ctx.plugin({ name: 'mock-llm', apply(c: Context) { c.provide('llm', input.llm); } } as never, undefined as never));
  }
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: CATALOG, shellRows: SHELL_ROWS })));
  for (const f of fibers) await f;
  return { tools, delivered, settingsCalls, svc: ctx.get('subagents', false) as unknown as ShellSubagentService,
    dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); } };
}

/** 盘面夹具 = 真 spawn 的形态：委派域目录 + 会话快照（origin / 发起会话 / 名称） */
function seedTask(uuid: string, opts: { origin?: string; reply?: string; name?: string; dirOnly?: boolean } = {}): void {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a', 'delegations', uuid), { recursive: true });
  if (opts.dirOnly === true) return;
  writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', uuid), 'session', {
    origin: opts.origin ?? 'subagent', ...(opts.reply !== undefined ? { replyConversation: opts.reply } : {}), ...(opts.name !== undefined ? { name: opts.name } : {}),
  });
}

let seq = 0;
/** 账本夹具：v2 单文件——header + 步行（deriveProgress 读当前 run 末行 timestamp） */
function seedLedgerStep(uuid: string, at: number): void {
  const dir = path.join(ROOT, 'agents', 'a', 'sessions', uuid);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'messages.jsonl');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ type: 'session-header', version: 2, createdAt: '2026-12-24T00:00:00.000Z', participants: ['a', 'a'], kind: 'agent' }) + '\n', 'utf-8');
  seq += 1;
  fs.appendFileSync(file, JSON.stringify({ type: 'step/tool-call', run: 'r1', step: seq, toolCallId: 't' + seq, name: 'read', arguments: '{}', timestamp: at, seq, usage: { prompt: 100, completion: 5, total: 105 } }) + '\n', 'utf-8');
}
const jobNotices = (t: Tree) => t.delivered.filter((d) => d.options?.origin === 'job');

beforeEach(() => {
  seq = 0;
  fs.mkdirSync(path.join(ROOT, 'agents', 'a'), { recursive: true });
  writeAgentConfig(ROOT, { id: 'a', model: 'mock-1' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('cr-2002 并发闸：只数子任务会话，不计调用会话自身', () => {
  it('父会话自身在委派域且活跃（origin direct——定时唤醒信封形态）+ 两个子在飞，max 3 → 放行（此前 3/3 误报 busy）', async () => {
    seedTask(TASK_A, { reply: SELF }); seedTask(TASK_B, { reply: SELF }); seedTask(SELF, { origin: 'direct' });
    const t = await boot({ running: new Set([TASK_A, TASK_B, SELF]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 3 } : undefined) });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '第三个' }, CALL);
      expect(r.output?.busy).toBeUndefined();
      expect(String(r.output?.subagent_id)).toMatch(/^[0-9a-f-]{36}$/);
    } finally { await t.dispose(); }
  });

  it('满载 → busy 附 holders（id + 名称 + 发起会话），hint 指向 holders', async () => {
    seedTask(TASK_A, { reply: SELF, name: 'audit-1' }); seedTask(TASK_B, { reply: 'other-session' });
    const t = await boot({ running: new Set([TASK_A, TASK_B]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 2 } : undefined) });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '第三个' }, CALL);
      expect(r.output).toMatchObject({ busy: true, active: 2, max: 2 });
      expect(r.output?.holders).toEqual([{ id: TASK_A, name: 'audit-1', origin_session: SELF }, { id: TASK_B, origin_session: 'other-session' }]);
      expect(String(r.output?.hint)).toContain('占位者见 holders');
      expect(t.delivered).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('只有委派目录没有子任务快照（非任务）→ 不占名额；嵌套形态下调用会话自身是子任务会话也排除', async () => {
    seedTask(TASK_A, { dirOnly: true });
    seedTask(SELF, { origin: 'subagent', reply: 'top' });
    const t = await boot({ running: new Set([TASK_A, SELF]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 1 } : undefined) });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: 'x' }, CALL);
      expect(r.output?.busy).toBeUndefined();
    } finally { await t.dispose(); }
  });
});

describe('cr-2003 模型校验：连接池是唯一事实源', () => {
  const rosterErr = () => new Error('model "zz-probe-invalid" 无法路由到任何 provider（deepseek[deepseek-flash] · zai[glm-5.4]）');
  const llmOf = (extra: Array<{ name: string; models: string[]; lastError?: { kind: string; at: number; message: string } }> = []): LlmMock => ({
    resolveProvider: (q) => {
      if (q.provider !== undefined) { if (![...extra.map((s) => s.name), 'deepseek'].includes(q.provider)) throw rosterErr(); return q.provider; }
      if (q.model === 'deepseek-flash') return 'deepseek';
      throw rosterErr();
    },
    stats: () => [{ name: 'deepseek', models: ['deepseek-flash'], ...extra.find((s) => s.name === 'deepseek')?.lastError !== undefined ? { lastError: extra.find((s) => s.name === 'deepseek')!.lastError } : {} }, ...extra.filter((s) => s.name !== 'deepseek')],
  });

  it('model 不在池 → ok:false 带 roster，零投递；满载时仍先报校验错（校验先于容量信号）', async () => {
    seedTask(TASK_A);
    const t = await boot({ running: new Set([TASK_A]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 1 } : undefined), llm: llmOf() });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '探测', model: 'zz-probe-invalid' }, CALL);
      expect(r.ok).toBe(false);
      expect(r.error).toContain('不在连接池');
      expect(r.error).toContain('deepseek-flash');
      expect(r.error).toContain('read_agent_info');
      expect(t.delivered).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('连接最近 AUTH 失败 → 照建但 note 告警；健康连接无告警；name@model 不在声明清单 → note 提示；裸名命中无提示', async () => {
    const t = await boot({ llm: llmOf([{ name: 'deepseek', models: [], lastError: { kind: 'AUTH', at: Date.now(), message: 'Authentication Fails (governor)' } }]) });
    try {
      const bad = await t.tools.spawn_subagent!.execute({ task: 'a', model: 'deepseek@deepseek-flash' }, CALL);
      expect(bad.output?.status).toBe('created');
      expect(String(bad.output?.note)).toContain('AUTH');
      expect(String(bad.output?.note)).toContain('大概率同样失败');
    } finally { await t.dispose(); }
    const t2 = await boot({ llm: llmOf() });
    try {
      const undeclared = await t2.tools.spawn_subagent!.execute({ task: 'b', model: 'deepseek@foo-bar' }, CALL);
      expect(undeclared.output?.status).toBe('created');
      expect(String(undeclared.output?.note)).toContain('声明模型清单里没有 foo-bar');
      const bare = await t2.tools.spawn_subagent!.execute({ task: 'c', model: 'deepseek-flash' }, CALL);
      expect(bare.output?.status).toBe('created');
      expect(String(bare.output?.note)).not.toContain('声明模型清单');
      expect(String(bare.output?.note)).not.toContain('AUTH');
    } finally { await t2.dispose(); }
  });

  it('llm 行缺席 → 不校验（现状：照建）；define_executor 的 model 不在池 → ok:false', async () => {
    const t = await boot({});
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '探测', model: 'zz-probe-invalid' }, CALL);
      expect(r.output?.status).toBe('created');
    } finally { await t.dispose(); }
    const t2 = await boot({ llm: llmOf() });
    try {
      const d = await t2.tools.define_executor!.execute({ name: 'auditor', description: 'd', system: 's', model: 'zz-probe-invalid' }, CALL);
      expect(d.ok).toBe(false);
      expect(d.error).toContain('不在连接池');
    } finally { await t2.dispose(); }
  });
});

describe('cr-2004 进度停滞看门狗', () => {
  it('在飞任务账本 20 分钟无新行 → 向 lead 投一次（origin job + steer + 发起会话）；同停滞不重报；恢复步进后重新武装', async () => {
    const now = Date.now();
    // 夹具在 boot 之后落盘：boot 拍（真实 Date.now）不能先把这次停滞报掉
    const t = await boot({ running: new Set([TASK_A]), settingsOf: (_id, key) => (key === 'subagent' ? { stallNotifyMs: 15 * MIN } : undefined) });
    try {
      seedTask(TASK_A, { reply: SELF, name: 'audit-slow' });
      seedLedgerStep(TASK_A, now - 2 * MIN);
      seedLedgerStep(TASK_A, now - 20 * MIN);
      expect(jobNotices(t)).toHaveLength(0);
      expect(t.svc.sweepProgressStalls(now)).toBe(1);
      const n = jobNotices(t);
      expect(n).toHaveLength(1);
      expect(n[0]!.options).toMatchObject({ origin: 'job', delivery: 'steer', conversationId: SELF });
      expect(n[0]!.message).toContain('[子 Agent audit-slow] 在飞但已 20 分钟无步进');
      expect(n[0]!.message).toContain('疑似停滞');
      expect(n[0]!.message).toContain('subagents({subagent_id:"' + TASK_A + '"})');
      expect(t.svc.sweepProgressStalls(now + MIN)).toBe(0); // 同停滞不重报
      expect(jobNotices(t)).toHaveLength(1);
      seedLedgerStep(TASK_A, now + MIN); // 步进恢复 → 重新武装
      expect(t.svc.sweepProgressStalls(now + 2 * MIN)).toBe(0);
      expect(t.svc.sweepProgressStalls(now + 18 * MIN)).toBe(1); // 距最近步 17 分钟 ≥ 15
      expect(jobNotices(t)).toHaveLength(2);
    } finally { await t.dispose(); }
  });

  it('缺省阈值 = 15 分钟：14 分钟不报；无发起会话（sync 派活形态）→ 计数但不投；不在飞的记账随拍清出', async () => {
    const now = Date.now();
    const t = await boot({ running: new Set([TASK_A, TASK_B]) });
    try {
      seedTask(TASK_A); seedTask(TASK_B, { reply: SELF });
      seedLedgerStep(TASK_A, now - 16 * MIN); seedLedgerStep(TASK_B, now - 14 * MIN);
      expect(DEFAULT_STALL_NOTIFY_MS).toBe(15 * MIN);
      expect(t.svc.sweepProgressStalls(now)).toBe(1); // 只有 A（16 分钟）过阈，且它无 lead：计数不投
      expect(jobNotices(t)).toHaveLength(0);
      expect((t.svc as unknown as { progressStallNotified: Map<string, number> }).progressStallNotified.size).toBe(1);
      expect(t.svc.sweepProgressStalls(now + 2 * MIN)).toBe(1); // B 距最近步 16 分钟过阈 → 投 lead
      expect(jobNotices(t)).toHaveLength(1);
      expect(jobNotices(t)[0]!.options?.conversationId).toBe(SELF);
    } finally { await t.dispose(); }
  });

  it('阈值 0 → 不扫；无在飞 → 本拍无事且不读设置（boot 时表空不碰 settingsOf）', async () => {
    const now = Date.now();
    const t = await boot({ running: new Set([TASK_A]), settingsOf: (_id, key) => (key === 'subagent' ? { stallNotifyMs: 0 } : undefined) });
    try {
      seedTask(TASK_A, { reply: SELF }); seedLedgerStep(TASK_A, now - 60 * MIN);
      expect(t.svc.sweepProgressStalls(now)).toBe(0); expect(jobNotices(t)).toHaveLength(0);
    } finally { await t.dispose(); }
    const t2 = await boot({ running: new Set(), settingsOf: (_id, key) => (key === 'subagent' ? { stallNotifyMs: 1 } : undefined) });
    try {
      const calls = t2.settingsCalls;
      expect(t2.svc.sweepProgressStalls(now)).toBe(0);
      expect(t2.settingsCalls).toBe(calls);
    } finally { await t2.dispose(); }
  });
});

describe('cr-2004 subagents 列清单 active 过滤', () => {
  it('active:true 只列在飞（会话域缺省 + all）；缺省列全部状态', async () => {
    seedTask(TASK_A, { reply: SELF }); seedTask(TASK_B, { reply: SELF }); seedTask('33333333-3333-4333-8333-333333333333', { reply: 'other' });
    const C = '33333333-3333-4333-8333-333333333333';
    const t = await boot({ running: new Set([TASK_A]) });
    try {
      const active = await t.tools.subagents!.execute({ active: true }, CALL);
      expect(active.output).toMatchObject({ action: 'list', total: 1 });
      expect((active.output?.agents as Array<{ childId: string; busy: boolean }>).map((a) => a.childId)).toEqual([TASK_A]);
      const all = await t.tools.subagents!.execute({ active: true, all: true }, CALL);
      expect(all.output?.total).toBe(1);
      const plain = await t.tools.subagents!.execute({}, CALL);
      expect(plain.output?.total).toBe(2); // 会话域：SELF 发起的 A + B
      expect(C).toHaveLength(36);
    } finally { await t.dispose(); }
  });
});