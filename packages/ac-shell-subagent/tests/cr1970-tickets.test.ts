// ============================================================
// cr1970-tickets.test.ts —— 通用任务账第一步：壳内票表 + 工具面增量 + lineage + updates（cr-1970）
//   · spawn_subagent ticket:'new' 铸票 + 文件落盘（agents/<lead>/tickets/<id>.json）+ 首信任务书「所属票」行
//     + meta.ticketId / requestId 定形随信；续票追加派活（同轮扇出）；不存在 / 已撤回 / 缺判定摘要 → ok:false
//   · run 帧 → 账（run-started 绑 run / after-run 结算落 outcome + finish + usage）
//   · 登记型 submit 中途写票（tool/after-execute）：kind 推导 / 上限 / stop:true 不写 / 无票不写
//   · lead 通知：首条即投 + 同票 5s 窗口 digest；blocked 直投；子开孙上溯到顶层 lead；无发起地不投
//   · stop_subagent ticket：整票 cancelled + 在飞子 interrupt / 未起 removeQueued；幂等
//   · lineage：parent 自动取 call.meta.ticketId（本账的票 → agent，否则 external——cr-1973 起；原词 inbound）
//   · boot 扫描装表（坏文件跳过）；<active_tickets> 注入（lead 有在飞票才注、块变才重注、子会话不注）
//   · subagents ticket 查询投影；续聊投递随信带 ticketId
// 验收跟进（同 CR）：完成通知归一到票（记账 / after-run 收束态 / 读面消费即清 / 扫旧）、末段多义文案、
//   ticket·delete 互斥、interrupt 落空不计、表级坏空表、续聊 run 不绑账
// 第二步第一批（cr-1973）：对账补结（已绑按 runId / 未绑按驱动信封 id 补绑 / boot 即扫 / 坏账本跳过 / 不投通知）、
//   等人事实接账（opened 记 / replied·closed 出 / <active_tickets> 列等人票）、lineage 词 external
// 第二批 B（cr-1976）：TicketStore.onChange 落盘单点回调 → 壳 emit tasks/updated（每种写方法恰一次；写失败 /
//   无落盘零回调；对账补结与超时出账等账面修正同样上报）——帧只做触发器，票体由宿主 RPC 盘直读
// 第二批 A（cr-1978）：等人沿链可见（childrenOf / descendantsOf / downstreamBlockersOf 读侧派生、active() 置顶扩下游等人、
//   <active_tickets>「↑ 票」/「下游等人 N」/「最近结局 failed」尾注、subagents({ticket}) lineage）、等人对账
//   reconcileInteractions（盘上 pending 补开 / 关事件丢失去陈 / 行缺席不判 / 不投通知）、停滞判定（会话级事实判据 +
//   连续两拍 → settle failed recoverable + 直投顶层 lead；六防线：inbox 标记在场 / 42 形态 / 慢思考 / 等人 / 读面缺席 / 两拍）
// 轻量桩（cr1963 / cr1968 同形）：tools 按名捕获 / conversation 记录投递与快照——不起 LLM 与账本。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { writeAgentConfig, writePluginConfigAt } from 'ac-agents-core';
import { TICKET_UPDATES_CAP } from 'ac-ticket-core';
import * as durableInteractionRow from 'ac-durable-interaction';
import type { DurableInteractionStore } from 'ac-durable-interaction';
import { makeSubagentRow, type ShellSubagentService } from '../src/service.ts';
import { renderTaskBrief } from '../src/brief.ts';
import { firstRunEndOf, renderActiveTickets, TicketStore } from '../src/tickets.ts';

const ROOT = path.join('sandbox', 'test-cr1970-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
const SHELL_ROWS = [{ id: 'fs-tools', tree: 'shell' as const, zone: 'capability' as const }];
const LEAD = 'c1';
const RUNNING = '11111111-1111-4111-8111-111111111111';
const CALL = { agentId: 'a', conversationId: LEAD } as never;
const TICKETS_DIR = path.join(ROOT, 'agents', 'a', 'tickets');

type ToolLike = { name: string; execute: (args: Record<string, unknown>, call: unknown) => Promise<{ ok: boolean; output?: Record<string, unknown>; error?: string }> };
type Deliver = { agentId: string; message: string; options: Record<string, unknown> | undefined };
type Injected = { message: { role: string; content: string }; meta: { injectSource: string; label?: string } };
interface Tree {
  ctx: Context;
  tools: Record<string, ToolLike>;
  delivered: Deliver[];
  interrupted: string[];
  removed: string[];
  svc: ShellSubagentService;
  dispose: () => Promise<void>;
}

async function boot(input: {
  running?: ReadonlySet<string>; records?: () => Promise<Array<{ source?: string; content?: unknown }>>; settingsOf?: (id?: string, key?: string, cid?: string) => unknown;
  interruptResult?: boolean; durable?: boolean;
  /** ledger 桩（cr-1978 停滞判定的 inbox 标记读面；缺席 = 读面缺席 → 不判） */
  ledger?: { inboxList(cid: string): Array<{ requestId: string }> };
  /** conversation 桩不提供 isRunActive（读面缺席形态，cr-1978 防线） */
  noRunActive?: boolean;
  /** 子 Agent 行装配前的钩子（订阅 boot 期就要收的事件——tasks/updated 等） */
  beforeRow?: (c: Context) => void;
} = {}): Promise<Tree> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const delivered: Deliver[] = [];
  const interrupted: string[] = [];
  const removed: string[] = [];
  const tools: Record<string, ToolLike> = {};
  const toolDefs = [{ name: 'run_code', modeEntry: 'tc-programmatic' }, { name: 'spawn_subagent' }, { name: 'read' }];
  fibers.push(ctx.plugin({
    name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: (d: ToolLike) => { tools[d.name] = d; }, list: () => toolDefs }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agents', apply(c: Context) { c.provide('agents', { settingsOf: input.settingsOf ?? (() => undefined) }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: () => () => {} }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-conversation', apply(c: Context) {
      c.provide('conversation', {
        ...(input.noRunActive === true ? {} : { isRunActive: (cid: string) => input.running?.has(cid) === true }),
        // 快照真落盘：isInProcessTask / originConversationOf 的盘面判据要读 session.json
        writeSessionSnapshot: (uuid: string, snap: Record<string, unknown>) => { writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', uuid), 'session', snap); },
        deliver: async (agentId: string, message: string, options?: Record<string, unknown>) => { delivered.push({ agentId, message, options }); return {}; },
        interrupt: (cid: string) => { interrupted.push(cid); return input.interruptResult ?? true; },
        removeQueued: (id: string) => { removed.push(id); return true; },
      });
    },
  } as never, undefined as never));
  if (input.records !== undefined) {
    fibers.push(ctx.plugin({ name: 'mock-session', apply(c: Context) { c.provide('session', { records: input.records }); } } as never, undefined as never));
  }
  // 真 durable-interaction 行（jsonl 落 agents/<a>/interactions.jsonl——与壳装配同形；cr-1974 等人超时扫经它 close）
  if (input.durable === true) {
    fibers.push(ctx.plugin(durableInteractionRow as never, { root: path.join(ROOT, 'agents', 'a') } as never));
  }
  // ledger 桩（cr-1978）：只给 inboxList——停滞判定的「恢复面会续跑」读面
  if (input.ledger !== undefined) {
    fibers.push(ctx.plugin({ name: 'mock-ledger', apply(c: Context) { c.provide('ledger', input.ledger); } } as never, undefined as never));
  }
  input.beforeRow?.(ctx);
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: CATALOG, shellRows: SHELL_ROWS })));
  for (const f of fibers) await f;
  return {
    ctx, tools, delivered, interrupted, removed,
    svc: ctx.get('subagents', false) as unknown as ShellSubagentService,
    dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); },
  };
}

const storeOf = (t: Tree) => (t.svc as unknown as { tickets: TicketStore }).tickets;
/** 委派域占位：delegations/<uuid>/ + 会话快照 origin 'subagent'（cr-2002：在飞只数子任务会话——快照是盘面判据的一半） */
const seedDelegation = (uuid: string) => {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a', 'delegations', uuid), { recursive: true });
  writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', uuid), 'session', { origin: 'subagent' });
};
const ticketFile = (id: string) => path.join(TICKETS_DIR, id + '.json');
const readTicket = (id: string) => JSON.parse(fs.readFileSync(ticketFile(id), 'utf-8')) as { status: string; decision: string; round: number; dispatches: Array<Record<string, unknown>>; parent?: unknown; updates?: Array<Record<string, unknown>>; blockers: Array<Record<string, unknown>> };
/** 子会话账本夹具（v2 单文件：session-header + 给定行；对账补结经 readDomainFacts 读它的 runs.end——cr-1973） */
const seedRunEnd = (uuid: string, rows: Array<Record<string, unknown>>) => {
  const dir = path.join(ROOT, 'agents', 'a', 'sessions', uuid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
    JSON.stringify({ type: 'session-header', version: 2, createdAt: '2026-12-23T00:00:00.000Z', participants: ['a', 'user'], kind: 'user' }),
    ...rows.map((r) => JSON.stringify(r)),
  ].join('\n') + '\n', 'utf-8');
};
const runEndRow = (run: string, finish: string, extra: Record<string, unknown> = {}) => ({ type: 'run-end', run, finish, ...extra });
/** run 帧（载荷按需最小形状——账只读这三键） */
const emitStarted = (t: Tree, conversationId: string, runId: string, ticketId: string) => t.ctx.emit('loop/run-started', { conversationId, runId, meta: { ticketId } } as never);
const emitAfterRun = (t: Tree, conversationId: string, runId: string, result: Record<string, unknown>) => t.ctx.emit('loop/after-run', { conversationId, runId } as never, result as never);
const spawn = (t: Tree, args: Record<string, unknown>, call: unknown = CALL) => t.tools.spawn_subagent!.execute({ task: '整理清单', ...args }, call);
const notices = (t: Tree) => t.delivered.filter((d) => d.options?.origin === 'job');
/** 订阅 tasks/updated 收 kinds 序列（cr-1976 落盘单点的观察面——cr-1978 新写路径须经它） */
const listenTasks = (t: Tree) => { const seen: string[] = []; t.ctx.on('tasks/updated', (c: { kind: string }) => { seen.push(c.kind); }); return seen; };
/** 绕过行的事件发射直写 store（cr-1978）：模拟硬杀落在 store.append 与 ctx.emit 之间——盘上有记录、票无事件 */
const rawStore = (t: Tree) => (t.ctx.durableInteraction as unknown as { store: DurableInteractionStore }).store;
const submit = (t: Tree, conversationId: string, ticketId: string, body: Record<string, unknown>, meta: Record<string, unknown> = {}, runId?: string) =>
  t.ctx.emit('tool/after-execute', { name: 'submit', conversationId, ...(runId !== undefined ? { runId } : {}), meta: { ticketId, ...meta } } as never, { ok: true, submit: { result: '进展', status: 'completed', ...body } } as never);

/** 触发一次 loop/before-run waterfall（只验 <active_tickets> 注入面） */
async function runBefore(t: Tree, conversationId = LEAD): Promise<Injected[]> {
  const injected: Injected[] = [];
  const call = {
    request: { agent: 'a', conversationId, tools: ['spawn_subagent', 'read'], messages: [] },
    inject: (message: { role: string; content: string }, meta: { injectSource: string; label?: string }) => { injected.push({ message, meta }); return true; },
  };
  await t.ctx.waterfall('loop/before-run', call as never, (async () => ({ finish: 'stop' })) as never);
  return injected;
}

beforeEach(() => {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a'), { recursive: true });
  writeAgentConfig(ROOT, { id: 'a', model: 'mock-1' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
});
afterEach(() => { vi.useRealTimers(); fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('cr-1970 spawn_subagent ticket：铸票 / 续票 / 拒派', () => {
  it('ticket:"new" → 铸新票落盘（working / round 1 / decision = brief.objective）+ 返回 ticketId + 首信带「所属票」行与 meta.ticketId + requestId 定形', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '重构登录模块' } });
      expect(r.ok).toBe(true);
      const id = String(r.output?.ticketId);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(String(r.output?.note)).toContain('已挂票 ' + id);
      const uuid = String(r.output?.subagent_id);
      const ticket = readTicket(id);
      expect(ticket.status).toBe('working');
      expect(ticket.round).toBe(1);
      expect(ticket.decision).toBe('重构登录模块');
      expect(ticket.dispatches).toEqual([{ requestId: 'spawn-' + uuid, conversationId: uuid, delivery: 'queue', round: 1 }]);
      expect(ticket.parent).toBeUndefined();
      expect(ticket.updates).toBeUndefined();
      expect(t.delivered).toHaveLength(1);
      expect(t.delivered[0]!.message).toBe(renderTaskBrief('整理清单', { objective: '重构登录模块' }, id));
      expect(t.delivered[0]!.message).toContain('- 所属票：' + id + '（');
      expect(t.delivered[0]!.options).toMatchObject({ conversationId: uuid, requestId: 'spawn-' + uuid, meta: { origin: 'subagent', ticketId: id } });
    } finally { await t.dispose(); }
  });

  it('decision 缺省 = task 首行（无 brief.objective）；不带 ticket → 不入账、返回无 ticketId、首信无所属票行', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', task: '第一行任务\n第二行细节' });
      const id = String(r.output?.ticketId);
      expect(readTicket(id).decision).toBe('第一行任务');
      const plain = await spawn(t, {});
      expect(plain.output?.ticketId).toBeUndefined();
      expect(t.delivered[1]!.message).not.toContain('所属票');
      expect((t.delivered[1]!.options?.meta as Record<string, unknown>).ticketId).toBeUndefined();
      expect(fs.readdirSync(TICKETS_DIR).filter((f) => f.endsWith('.json'))).toHaveLength(1);
    } finally { await t.dispose(); }
  });

  it('续票（给已有 id，可只给末段）追加派活：同票、同轮扇出、两张派活条目；票面 decision 不被覆写', async () => {
    const t = await boot();
    try {
      const first = await spawn(t, { ticket: 'new', brief: { objective: '总目标' } });
      const id = String(first.output?.ticketId);
      const second = await spawn(t, { ticket: id.slice(-8), task: '第二路' });
      expect(second.ok).toBe(true);
      expect(second.output?.ticketId).toBe(id);
      const ticket = readTicket(id);
      expect(ticket.decision).toBe('总目标');
      expect(ticket.round).toBe(1);
      expect(ticket.dispatches.map((d) => d.conversationId)).toEqual([String(first.output?.subagent_id), String(second.output?.subagent_id)]);
      expect(t.delivered[1]!.message).toContain('- 所属票：' + id);
    } finally { await t.dispose(); }
  });

  it('续票不存在 → ok:false 带最近名（零投递）；铸新缺判定摘要 → ok:false；票参数校验先于并发闸', async () => {
    const t = await boot();
    try {
      const near = await spawn(t, { ticket: 'nonexist' });
      expect(near.ok).toBe(false);
      expect(near.error).toContain('票不存在');
      expect(near.error).toContain('spawn_subagent({ticket:"new"})');
      const noDecision = await spawn(t, { ticket: 'new', task: '   ' });
      expect(noDecision.ok).toBe(false);
      expect(noDecision.error).toContain('铸新票缺判定摘要');
      expect(t.delivered).toEqual([]);
      // 校验错先于容量信号（cr-1965 位序）：满载时坏票参数报的是校验错不是 busy；票参数合法才是 busy
      seedDelegation(RUNNING);
      const busy = await boot({ running: new Set([RUNNING]), settingsOf: () => ({ maxConcurrent: 1 }) });
      try {
        const r = await spawn(busy, { ticket: 'nonexist' });
        expect(r.ok).toBe(false);
        expect(r.error).toContain('票不存在');
        const b = await spawn(busy, { ticket: 'new', brief: { objective: '合法票参数' } });
        expect(b.output).toMatchObject({ busy: true, active: 1, max: 1 });
      } finally { await busy.dispose(); }
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 run 帧 → 账：run-started 绑 run / after-run 结算', () => {
  it('run-started 带 meta.ticketId 绑 runId 落盘；after-run 按索引结算：outcome ok + finish + usage，票面 done；非本账的 run 不动', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '帧链' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, 'other', 'run-0', id);
      expect(readTicket(id).dispatches[0]!.runId).toBeUndefined();
      emitStarted(t, uuid, 'run-1', id);
      expect(readTicket(id).dispatches[0]!.runId).toBe('run-1');
      emitAfterRun(t, uuid, 'run-x', { finish: 'completed', usage: { promptAccumulated: 1, completion: 1, steps: 1 } });
      expect(readTicket(id).status).toBe('working');
      emitAfterRun(t, uuid, 'run-1', { finish: 'max-steps', usage: { promptAccumulated: 30, completion: 5, steps: 3 } });
      const ticket = readTicket(id);
      expect(ticket.status).toBe('recoverable');
      expect(ticket.dispatches[0]).toMatchObject({ runId: 'run-1', outcome: 'failed', finish: 'max-steps', usage: { promptAccumulated: 30, completion: 5, steps: 3 } });
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 updates：登记型 submit 中途写票 + lead 通知', () => {
  it('kind 由 submit 推导（blocked / 带 artifacts = milestone / 否则 note）；无票 / stop:true / ok:false 不写；快照副本', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '时间线' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      submit(t, uuid, 'nope', {});
      submit(t, uuid, id, {}, { deliverable: { kind: 'result', via: 'submit', stop: true } });
      t.ctx.emit('tool/after-execute', { name: 'submit', conversationId: uuid, meta: { ticketId: id } } as never, { ok: false, submit: { result: 'x', status: 'completed' } } as never);
      expect(readTicket(id).updates).toBeUndefined();
      submit(t, uuid, id, { result: '已完成阶段一', artifacts: ['out/a.md'] });
      submit(t, uuid, id, { result: '卡在权限', status: 'blocked' });
      submit(t, uuid, id, { result: '继续推进' });
      const ticket = readTicket(id);
      expect(ticket.updates!.map((u) => (u as { kind: string }).kind)).toEqual(['milestone', 'blocked', 'note']);
      expect(ticket.updates![0]).toMatchObject({ from: uuid, summary: '已完成阶段一', artifacts: ['out/a.md'] });
      expect(ticket.updates![0]!.at).toBeTypeOf('number');
      // 摘要截断
      submit(t, uuid, id, { result: 'x'.repeat(500) });
      expect((ticket.updates!.length)).toBe(3);
      expect((readTicket(id).updates![3] as { summary: string }).summary).toHaveLength(400);
    } finally { await t.dispose(); }
  });

  it('run_code 冒泡去重：子调用 <id>#1 与外层 <id> 同族只写一次（运行时探针实锤 2026-12-23：tc-programmatic 子经 run_code 调 submit 写票两次）', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '去重' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      const emit = (toolCallId: string) => t.ctx.emit('tool/after-execute', { name: 'submit', conversationId: uuid, runId: 'run-1', toolCallId, meta: { ticketId: id } } as never, { ok: true, submit: { result: '阶段产出', status: 'completed', artifacts: ['a.md'] } } as never);
      emit('call_x#1'); // 子调用
      emit('call_x');   // 外层 run_code 冒泡同一 submit 键
      expect(readTicket(id).updates).toHaveLength(1);
      expect(notices(t).filter((n) => String(n.message).includes('milestone'))).toHaveLength(1);
      // 不同 toolCallId 族 = 另一次提交，照常写
      emit('call_y#1');
      expect(readTicket(id).updates).toHaveLength(2);
      // 链跑已尽 → 族键清账，同 id 再用（新 run）不被误去重
      t.ctx.emit('conversation/run-settled', { conversationId: uuid } as never);
      emit('call_y#1');
      expect(readTicket(id).updates).toHaveLength(3);
    } finally { await t.dispose(); }
  });

  it('上限 20：到顶丢最旧 note，milestone / blocked 不丢', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '上限' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      submit(t, uuid, id, { result: '里程碑', artifacts: ['m.md'] });
      for (let i = 0; i < TICKET_UPDATES_CAP + 2; i++) submit(t, uuid, id, { result: 'n' + i });
      const updates = readTicket(id).updates! as Array<{ kind: string; summary: string }>;
      expect(updates).toHaveLength(TICKET_UPDATES_CAP);
      expect(updates[0]).toMatchObject({ kind: 'milestone', summary: '里程碑' });
      expect(updates[1]!.summary).toBe('n3');
    } finally { await t.dispose(); }
  });

  it('lead 通知：首条即投 + 同票 5s 窗口内暂存、窗口收束合并一条 digest（origin job + steer 投发起会话）', async () => {
    vi.useFakeTimers();
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '通知' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      submit(t, uuid, id, { result: '第一条' });
      submit(t, uuid, id, { result: '第二条' });
      submit(t, uuid, id, { result: '第三条', artifacts: ['a.md'] });
      expect(notices(t)).toHaveLength(1);
      expect(notices(t)[0]!.message).toBe('[票 ' + id.slice(-8) + '] note：第一条（subagents({ticket:"' + id.slice(-8) + '"}) 查同票全貌）');
      expect(notices(t)[0]!.options).toMatchObject({ origin: 'job', conversationId: LEAD, delivery: 'steer' });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(notices(t)).toHaveLength(2);
      expect(notices(t)[1]!.message).toBe('[票 ' + id.slice(-8) + '] 窗口内另有 2 条进展：\n- [票 ' + id.slice(-8) + '] note：第二条（subagents({ticket:"' + id.slice(-8) + '"}) 查同票全貌）\n- [票 ' + id.slice(-8) + '] milestone：第三条 artifacts：a.md（subagents({ticket:"' + id.slice(-8) + '"}) 查同票全貌）');
      // 窗口关闭后的下一条又是首条即投
      submit(t, uuid, id, { result: '第四条' });
      expect(notices(t)).toHaveLength(3);
    } finally { await t.dispose(); }
  });

  it('blocked 绕过 digest 直投（窗口开着也立即投）', async () => {
    vi.useFakeTimers();
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '受阻直投' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      submit(t, uuid, id, { result: '第一条' });
      submit(t, uuid, id, { result: '中间条' });
      submit(t, uuid, id, { result: '卡住', status: 'blocked' });
      expect(notices(t)).toHaveLength(2);
      expect(notices(t)[1]!.message).toContain('blocked：卡住');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(notices(t)).toHaveLength(3);
      expect(notices(t)[2]!.message).toContain('中间条');
    } finally { await t.dispose(); }
  });

  it('子开孙：孙的票 parent 指向子的票（kind agent），孙的更新通知上溯到顶层 lead；无发起地的更新不投', async () => {
    // maxDepth 2：子可再派一层（缺省 1 时递归闸拒孙——cr-1969）
    const t = await boot({ settingsOf: () => ({ maxDepth: 2 }) });
    try {
      const child = await spawn(t, { ticket: 'new', brief: { objective: '父票' } });
      const childTicket = String(child.output?.ticketId);
      const childId = String(child.output?.subagent_id);
      const grand = await spawn(t, { ticket: 'new', brief: { objective: '孙票' } }, { agentId: 'a', conversationId: childId, meta: { ticketId: childTicket } });
      const grandTicket = String(grand.output?.ticketId);
      const grandId = String(grand.output?.subagent_id);
      expect(readTicket(grandTicket).parent).toEqual({ ticketId: childTicket, kind: 'agent' });
      // lead 面：子票的 lead = c1，孙票的 lead 上溯子 → c1（子会话不通知）
      submit(t, grandId, grandTicket, { result: '孙的进展' });
      expect(notices(t)).toHaveLength(1);
      expect(notices(t)[0]!.options).toMatchObject({ conversationId: LEAD });
      expect(notices(t)[0]!.message).toContain('孙的进展');
      // 无发起地（会话不在本壳任务域）→ 不投
      submit(t, 'stranger', grandTicket, { result: '无家可归' });
      expect(notices(t)).toHaveLength(1);
      // 续聊投递随信带 ticketId（续聊后的 run 里 submit 仍写回票）
      await t.tools.send_subagent!.execute({ subagent_id: grandId, message: '继续' }, CALL);
      const last = t.delivered.at(-1)!;
      expect(last.options).toMatchObject({ conversationId: grandId, meta: { origin: 'subagent', ticketId: grandTicket } });
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 lineage：parent 自动取 call.meta.ticketId', () => {
  it('run meta 带的票不在本账 → kind external（cr-1973：不谎称 inbound——上游票可能是 inbound 票 / 他 Agent 票 / 已裁剪票）；不带 → 无 parent', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '来处' } }, { agentId: 'a', conversationId: LEAD, meta: { ticketId: 'inbound-ticket-1' } });
      expect(readTicket(String(r.output?.ticketId)).parent).toEqual({ ticketId: 'inbound-ticket-1', kind: 'external' });
      const plain = await spawn(t, { ticket: 'new', brief: { objective: '无来处' } });
      expect(readTicket(String(plain.output?.ticketId)).parent).toBeUndefined();
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 stop_subagent ticket：整票取消', () => {
  it('账 cancelled + 在飞子逐个停（已绑 run → interrupt；未起 → removeQueued）；再派拒；再撤幂等；与 subagent_id 互斥', async () => {
    const t = await boot();
    try {
      const a = await spawn(t, { ticket: 'new', brief: { objective: '整票' } });
      const id = String(a.output?.ticketId);
      const b = await spawn(t, { ticket: id });
      const uuidA = String(a.output?.subagent_id);
      const uuidB = String(b.output?.subagent_id);
      emitStarted(t, uuidA, 'run-a', id);
      const both = await t.tools.stop_subagent!.execute({ ticket: id.slice(-8), subagent_id: uuidA }, CALL);
      expect(both.ok).toBe(false);
      expect(both.error).toContain('互斥');
      const out = await t.tools.stop_subagent!.execute({ ticket: id.slice(-8) }, CALL);
      expect(out.output).toMatchObject({ action: 'ticket', ticketId: id, cancelled: true, stopped: 1, removed: 1 });
      expect(t.interrupted).toEqual([uuidA]);
      expect(t.removed).toEqual(['spawn-' + uuidB]);
      const ticket = readTicket(id);
      expect(ticket.status).toBe('cancelled');
      expect(ticket.dispatches.map((d) => d.outcome)).toEqual(['cancelled', 'cancelled']);
      const again = await spawn(t, { ticket: id });
      expect(again.ok).toBe(false);
      expect(again.error).toContain('票已撤回');
      const twice = await t.tools.stop_subagent!.execute({ ticket: id }, CALL);
      expect(twice.output).toMatchObject({ cancelled: false });
      expect(t.interrupted).toEqual([uuidA]);
      // 未知票 / 两者皆缺 → fail-loud（与缺 subagent_id 的既有形态一致：工具体抛错，运行时收敛为 ok:false）
      await expect(t.tools.stop_subagent!.execute({ ticket: 'zzz' }, CALL)).rejects.toThrow('票不存在');
      await expect(t.tools.stop_subagent!.execute({}, CALL)).rejects.toThrow('缺少 subagent_id');
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 boot 扫描装表 + subagents ticket 查询 + <active_tickets> 注入', () => {
  it('重启后目录扫描装表（坏文件跳过不炸）；subagents({ticket}) 投影：票头 / 派活 / 时间线 / 等人', async () => {
    const t = await boot();
    let id = '';
    let uuid = '';
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '跨重启' } });
      id = String(r.output?.ticketId);
      uuid = String(r.output?.subagent_id);
      submit(t, uuid, id, { result: '阶段', artifacts: ['x.md'] });
    } finally { await t.dispose(); }
    fs.writeFileSync(path.join(TICKETS_DIR, 'broken.json'), '{', 'utf-8');
    fs.writeFileSync(path.join(TICKETS_DIR, '.anchors.json'), '{"c1":"x"}', 'utf-8');
    const t2 = await boot();
    try {
      expect(storeOf(t2).ids()).toEqual([id]);
      const q = await t2.tools.subagents!.execute({ ticket: id.slice(-8) }, CALL);
      expect(q.ok).toBe(true);
      expect(q.output).toMatchObject({
        action: 'ticket',
        ticket: {
          ticketId: id, status: 'working', round: 1, decision: '跨重启', dispatches: [{ subagent_id: uuid, round: 1, displayStatus: 'idle' }],
          updates: [{ from: uuid, kind: 'milestone', summary: '阶段', artifacts: ['x.md'] }], blockers: [],
        },
      });
      expect((q.output!.ticket as { parent?: unknown }).parent).toBeUndefined();
      const miss = await t2.tools.subagents!.execute({ ticket: 'nope' }, CALL);
      expect(miss.ok).toBe(false);
    } finally { await t2.dispose(); }
  });

  it('<active_tickets>：lead 有在飞票才注（每票一行）；块不变且回放在场不重注、块变重注；子会话不注；无在飞票不注', async () => {
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records });
    try {
      expect(await runBefore(t)).toHaveLength(0);
      const a = await spawn(t, { ticket: 'new', brief: { objective: '在飞一\n第二行' } });
      const id = String(a.output?.ticketId);
      const first = await runBefore(t);
      expect(first).toHaveLength(1);
      expect(first[0]!.meta).toEqual({ injectSource: 'ticket', label: '在飞票' });
      expect(first[0]!.message.content).toBe(renderActiveTickets(storeOf(t).active()));
      expect(first[0]!.message.content).toContain('票 ' + id.slice(-8) + ' · working · 在飞一 · 在飞 1 / 等人 0');
      expect(first[0]!.message.content.startsWith('<active_tickets>\n')).toBe(true);
      // 锚命中但回放无行 → 重注（cr-1645 同因）
      expect(await runBefore(t)).toHaveLength(1);
      records.push({ source: 'ticket', content: first[0]!.message.content });
      expect(await runBefore(t)).toHaveLength(0);
      // 块变（多一张票）→ 重注
      await spawn(t, { ticket: 'new', brief: { objective: '在飞二' } });
      const changed = await runBefore(t);
      expect(changed).toHaveLength(1);
      expect(changed[0]!.message.content).toContain('在飞二');
      // 子会话不注（即便有在飞票）
      expect(await runBefore(t, String(a.output?.subagent_id))).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('renderActiveTickets 纯函数：recoverable 票计入；在飞数按无结局派活计；decision 首行截 80', () => {
    const base = { scope: { channel: 'agent', openid: 'a' }, round: 1, origin: [], dispatches: [], blockers: [], interventions: [], createdAt: 1 };
    const ticket = { ...base, ticketId: 't-1', status: 'recoverable' as const, decision: 'x'.repeat(100), dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1, outcome: 'failed' as const }] };
    const out = renderActiveTickets([ticket as never]);
    expect(out).toContain('票 t-1 · recoverable · ' + 'x'.repeat(80) + ' · 在飞 0 / 等人 0');
    expect(renderActiveTickets([])).toBe('');
  });
});

describe('cr-1970 验收跟进 M1：挂票子的完成通知归一到票', () => {
  it('有 update 的 run：after-run 投收束态（结局 / 步数 / 用量，不带终稿）+ 读面消费即清；无 update 的 run 不投、读面 false', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '归一' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      submit(t, uuid, id, { result: '中途' }, {}, 'run-1');
      expect(notices(t)).toHaveLength(1); // update 通知（首条即投）
      emitAfterRun(t, uuid, 'run-1', { finish: 'completed', usage: { promptAccumulated: 30, completion: 5, steps: 3 } });
      expect(notices(t)).toHaveLength(2);
      expect(notices(t)[1]!.message).toBe('[票 ' + id.slice(-8) + '] 子 ' + uuid + ' 收束：ok（3 步 / 35 tokens）——终稿全文 subagents({subagent_id}) 收取，票面 subagents({ticket:"' + id.slice(-8) + '"})');
      expect(notices(t)[1]!.options).toMatchObject({ origin: 'job', conversationId: LEAD, delivery: 'steer' });
      // 读面：消费即清（conversation 行 notifyCompletion 据此跳过带终稿回执；再问 = false）
      expect(t.svc.ticketUpdateNotified(uuid, 'run-1')).toBe(true);
      expect(t.svc.ticketUpdateNotified(uuid, 'run-1')).toBe(false);
      // 无 update 的 run（同票第二路）：收束照常结算、不投收束态、读面 false → conversation 行照投带终稿回执
      const b = await spawn(t, { ticket: id });
      const uuidB = String(b.output?.subagent_id);
      emitStarted(t, uuidB, 'run-b', id);
      emitAfterRun(t, uuidB, 'run-b', { finish: 'error' });
      expect(readTicket(id).dispatches[1]!.outcome).toBe('failed');
      expect(notices(t)).toHaveLength(2);
      expect(t.svc.ticketUpdateNotified(uuidB, 'run-b')).toBe(false);
      // 未绑派活的 run（run-started 丢帧形态）：记账在 → 仍投收束态，结局位写明未绑 + finish、用量未知
      submit(t, uuid, id, { result: '后续' }, {}, 'run-u');
      emitAfterRun(t, uuid, 'run-u', { finish: 'interrupted' });
      expect(notices(t).at(-1)!.message).toContain('收束：未绑派活（finish=interrupted）（用量未知）');
    } finally { await t.dispose(); }
  });

  it('没人消费的记账在 conversation/run-settled（链跑已尽）按会话扫掉；无发起地可回 → 撤记账不投', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '扫旧' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      submit(t, uuid, id, { result: 'sync 形态' }, {}, 'run-s');
      emitAfterRun(t, uuid, 'run-s', { finish: 'completed' });
      t.ctx.emit('conversation/run-settled', { agentId: 'a', conversationId: uuid, run: 'run-s' } as never);
      expect(t.svc.ticketUpdateNotified(uuid, 'run-s')).toBe(false);
      // 其他会话的扫旧不动本会话的记账
      submit(t, uuid, id, { result: '另一 run' }, {}, 'run-o');
      t.ctx.emit('conversation/run-settled', { agentId: 'a', conversationId: 'other', run: 'run-x' } as never);
      expect(t.svc.ticketUpdateNotified(uuid, 'run-o')).toBe(true);
      // 无发起地（会话不在本壳任务域）：记账撤、不投
      submit(t, 'stranger', id, { result: 'y' }, {}, 'run-z');
      emitAfterRun(t, 'stranger', 'run-z', { finish: 'completed' });
      expect(t.svc.ticketUpdateNotified('stranger', 'run-z')).toBe(false);
      expect(notices(t).filter((n) => n.message.includes(' 收束：'))).toHaveLength(1);
    } finally { await t.dispose(); }
  });
});

describe('cr-1970 验收跟进：末段多义 / ticket·delete 互斥 / interrupt 落空 / 表级坏空表 / 续聊不绑账', () => {
  it('L3 末段多义：查票 / 续票 / 整票取消都报「匹配多张票：<ids>——给全 id」；全 id 精确命中照常', async () => {
    const base = { scope: { channel: 'agent', openid: 'a' }, status: 'working', round: 1, origin: [], decision: '多义', dispatches: [], blockers: [], interventions: [], createdAt: 1 };
    fs.mkdirSync(TICKETS_DIR, { recursive: true });
    fs.writeFileSync(ticketFile('tk-aaaaaaaa-deadbeef'), JSON.stringify({ ...base, ticketId: 'tk-aaaaaaaa-deadbeef' }), 'utf-8');
    fs.writeFileSync(ticketFile('tk-bbbbbbbb-deadbeef'), JSON.stringify({ ...base, ticketId: 'tk-bbbbbbbb-deadbeef' }), 'utf-8');
    const t = await boot();
    try {
      const want = '末段 deadbeef 匹配多张票：tk-aaaaaaaa-deadbeef、tk-bbbbbbbb-deadbeef——给全 id';
      expect(await t.tools.subagents!.execute({ ticket: 'deadbeef' }, CALL)).toEqual({ ok: false, error: want });
      const s = await spawn(t, { ticket: 'deadbeef' });
      expect(s.ok).toBe(false);
      expect(s.error).toBe(want);
      await expect(t.tools.stop_subagent!.execute({ ticket: 'deadbeef' }, CALL)).rejects.toThrow(want);
      expect(t.interrupted).toEqual([]);
      const full = await t.tools.subagents!.execute({ ticket: 'tk-aaaaaaaa-deadbeef' }, CALL);
      expect(full.output).toMatchObject({ action: 'ticket', ticket: { ticketId: 'tk-aaaaaaaa-deadbeef' } });
    } finally { await t.dispose(); }
  });

  it('L5 stop_subagent({ticket, delete:true}) → ok:false 互斥（票取消无收割语义），账不动', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '互斥' } });
      const id = String(r.output?.ticketId);
      const out = await t.tools.stop_subagent!.execute({ ticket: id.slice(-8), delete: true }, CALL);
      expect(out.ok).toBe(false);
      expect(out.error).toContain('ticket 与 delete 互斥');
      expect(readTicket(id).status).toBe('working');
      expect(t.interrupted).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('整票取消：interrupt 落空的在飞派活不计 stopped、不发 stopped 帧（只在真中断成功时计）', async () => {
    const t = await boot({ interruptResult: false });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '落空' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      const actions: string[] = [];
      t.ctx.on('subagents/updated', (_info: unknown, action: string) => { actions.push(action); });
      const out = await t.tools.stop_subagent!.execute({ ticket: id }, CALL);
      expect(out.output).toMatchObject({ cancelled: true, stopped: 0, removed: 0 });
      expect(t.interrupted).toEqual([uuid]); // 调了 interrupt，但落空
      expect(actions).not.toContain('stopped');
    } finally { await t.dispose(); }
  });

  it('表级坏（重复主键文件）→ 空表起步 + 告警；单文件坏跳过不影响其余', () => {
    const base = { scope: { channel: 'agent', openid: 'a' }, status: 'working', round: 1, origin: [], decision: 'x', dispatches: [], blockers: [], interventions: [], createdAt: 1 };
    fs.mkdirSync(TICKETS_DIR, { recursive: true });
    fs.writeFileSync(ticketFile('tk-dup'), JSON.stringify({ ...base, ticketId: 'tk-dup' }), 'utf-8');
    fs.writeFileSync(ticketFile('tk-dup-copy'), JSON.stringify({ ...base, ticketId: 'tk-dup' }), 'utf-8');
    const warns: string[] = [];
    expect(new TicketStore(ROOT, 'a', (m) => warns.push(m)).ids()).toEqual([]);
    expect(warns.some((w) => w.includes('票表装载失败'))).toBe(true);
    fs.rmSync(ticketFile('tk-dup-copy'));
    fs.writeFileSync(ticketFile('broken'), '{', 'utf-8');
    const warns2: string[] = [];
    expect(new TicketStore(ROOT, 'a', (m) => warns2.push(m)).ids()).toEqual(['tk-dup']);
    expect(warns2.some((w) => w.includes('票文件跳过'))).toBe(true);
  });

  it('续聊 run 不绑账：首 run 结算后，同会话带票新 run 的 run-started 不改绑、after-run 不改写结局', async () => {
    const t = await boot();
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '续聊' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      emitAfterRun(t, uuid, 'run-1', { finish: 'completed' });
      expect(readTicket(id).status).toBe('done');
      await t.tools.send_subagent!.execute({ subagent_id: uuid, message: '继续' }, CALL);
      expect(t.delivered.at(-1)!.options?.meta).toMatchObject({ ticketId: id });
      emitStarted(t, uuid, 'run-2', id);
      expect(readTicket(id).dispatches[0]!.runId).toBe('run-1');
      emitAfterRun(t, uuid, 'run-2', { finish: 'error' });
      expect(readTicket(id).dispatches[0]).toMatchObject({ outcome: 'ok', finish: 'completed' });
    } finally { await t.dispose(); }
  });
});

describe('cr-1973 对账补结：壳重启窗口丢帧的收束按子会话账本 run-end 补（账面修正，不投通知）', () => {
  it('已绑 run 的在飞派活：账本有该 run 的 run-end → done / recoverable + usage 落条目；无 run-end 仍 working；不投 lead 通知；再扫幂等', async () => {
    const t = await boot();
    try {
      const a = await spawn(t, { ticket: 'new', brief: { objective: '对账' } });
      const id = String(a.output?.ticketId);
      const uuidA = String(a.output?.subagent_id);
      const b = await spawn(t, { ticket: id });
      const uuidB = String(b.output?.subagent_id);
      emitStarted(t, uuidA, 'run-a', id);
      emitStarted(t, uuidB, 'run-b', id);
      // A：账本有 run-a 的收束（驱动信封 id = 派活 requestId，usage 在场）；B：账本只有别的 run（续聊形态）
      seedRunEnd(uuidA, [runEndRow('run-a', 'completed', { usage: { promptAccumulated: 30, completion: 5, steps: 3 }, envelopeId: 'spawn-' + uuidA, timestamp: Date.now(), seq: 2 })]);
      seedRunEnd(uuidB, [runEndRow('run-other', 'error', { timestamp: Date.now(), seq: 2 })]);
      const deliveredBefore = t.delivered.length;
      expect(t.svc.reconcileTickets()).toBe(1);
      const ticket = readTicket(id);
      expect(ticket.dispatches[0]).toMatchObject({ runId: 'run-a', outcome: 'ok', finish: 'completed', usage: { promptAccumulated: 30, completion: 5, steps: 3 } });
      expect(ticket.dispatches[1]!.outcome).toBeUndefined(); // 已绑 runId 只认该 run 的收束
      expect(ticket.status).toBe('working');
      expect(t.delivered).toHaveLength(deliveredBefore); // 账面修正不是事件：不投 lead 通知
      expect(t.svc.reconcileTickets()).toBe(0);           // 已收口不再计
      // 该 run 的收束落账后下一拍补上 → recoverable（interrupted 记 failed）
      seedRunEnd(uuidB, [runEndRow('run-b', 'interrupted', { timestamp: Date.now(), seq: 2 })]);
      expect(t.svc.reconcileTickets()).toBe(1);
      expect(readTicket(id)).toMatchObject({ status: 'recoverable' });
      expect(readTicket(id).dispatches[1]).toMatchObject({ runId: 'run-b', outcome: 'failed', finish: 'interrupted' });
    } finally { await t.dispose(); }
  });

  it('未绑 runId 的派活（run-started 也丢）：按驱动信封 id 结构命中补绑；行缺该键取派活后最早一条；票面随结局收口', async () => {
    const t = await boot();
    try {
      const T = Date.now();
      const a = await spawn(t, { ticket: 'new', brief: { objective: '补绑' } });
      const id = String(a.output?.ticketId);
      const uuidA = String(a.output?.subagent_id);
      const b = await spawn(t, { ticket: id });
      const uuidB = String(b.output?.subagent_id);
      // A：结构键命中 run-first（另一条无键的更早——不被认）
      seedRunEnd(uuidA, [runEndRow('run-x', 'error', { timestamp: T + 500, seq: 2 }), runEndRow('run-first', 'completed', { envelopeId: 'spawn-' + uuidA, timestamp: T + 1000, seq: 4 })]);
      // B：行缺 envelopeId → 派活时刻起最早（T - 1000 早于派活不认）
      seedRunEnd(uuidB, [runEndRow('run-old', 'error', { timestamp: T - 1000, seq: 2 }), runEndRow('run-b2', 'error', { timestamp: T + 9000, seq: 6 }), runEndRow('run-b1', 'completed', { timestamp: T + 3000, seq: 4 })]);
      expect(t.svc.reconcileTickets()).toBe(2);
      const ticket = readTicket(id);
      expect(ticket.dispatches[0]).toMatchObject({ runId: 'run-first', outcome: 'ok', finish: 'completed' });
      expect(ticket.dispatches[1]).toMatchObject({ runId: 'run-b1', outcome: 'ok', finish: 'completed' });
      expect(ticket.status).toBe('done');
      expect(notices(t)).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('firstRunEndOf 纯函数：结构键优先于更早的无键行；无结构键取派活后最早；只有派活前的 → 无', () => {
    const T = 1_000;
    // b 带结构键但更晚；a 更早无键；c 早于派活时刻
    const ends = [{ run: 'a', finish: 'completed', timestamp: T + 500 }, { run: 'b', finish: 'error', timestamp: T + 800, envelopeId: 'spawn-x' }, { run: 'c', finish: 'completed', timestamp: T - 1 }];
    expect(firstRunEndOf(ends, 'spawn-x', T)?.run).toBe('b');
    expect(firstRunEndOf(ends, 'spawn-y', T)?.run).toBe('a');
    expect(firstRunEndOf([ends[2]!], 'spawn-y', T)).toBeUndefined();
    expect(firstRunEndOf([], 'spawn-y', T)).toBeUndefined();
  });

  it('boot 装表后立即扫（壳重启形态：票面 working 已绑 run + 账本 run-end → 装表即 done，<active_tickets> 不再注）；坏账本（撕裂行）跳过仍 working', async () => {
    const t = await boot();
    let id = '';
    let uuid = '';
    let id2 = '';
    let uuid2 = '';
    try {
      const a = await spawn(t, { ticket: 'new', brief: { objective: '重启前' } });
      id = String(a.output?.ticketId);
      uuid = String(a.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      const b = await spawn(t, { ticket: 'new', brief: { objective: '坏账本' } });
      id2 = String(b.output?.ticketId);
      uuid2 = String(b.output?.subagent_id);
      emitStarted(t, uuid2, 'run-2', id2);
    } finally { await t.dispose(); }
    seedRunEnd(uuid, [runEndRow('run-1', 'completed', { timestamp: Date.now(), seq: 2 })]);
    const dir = path.join(ROOT, 'agents', 'a', 'sessions', uuid2);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), '{"type":"session-header"\nnot json at all\n' + JSON.stringify({ type: 'run-end', run: 7, finish: 'completed', timestamp: 'x' }) + '\n', 'utf-8');
    const t2 = await boot();
    try {
      expect(readTicket(id)).toMatchObject({ status: 'done' });
      expect(readTicket(id).dispatches[0]).toMatchObject({ runId: 'run-1', outcome: 'ok', finish: 'completed' });
      expect(readTicket(id2).status).toBe('working'); // 坏账本读不出本 run 的收束 → 不动
      const injected = await runBefore(t2);            // 只剩坏账本那张在飞票
      expect(injected).toHaveLength(1);
      expect(injected[0]!.message.content).toContain('坏账本');
      expect(injected[0]!.message.content).not.toContain('重启前');
    } finally { await t2.dispose(); }
  });
});

describe('cr-1973 等人事实接账：durable-interaction 开 / 关 → 票 blockers（cr-1613 同形）', () => {
  it('opened 按子会话键记 blocker（落盘 + subagents({ticket}) 可见 + <active_tickets> 行带等人）；replied / closed 出账；lead 自己的提问不动账；不投通知', async () => {
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '等人' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      const ask = { kind: 'ask_questions', state: 'pending' as const, payload: { questions: [{ question: '继续？', options: ['是', '否'] }] }, createdAt: 1, updatedAt: 1 };
      t.ctx.emit('durable-interaction/opened', { ...ask, id: 'ask-1', key: uuid });
      expect(readTicket(id).blockers).toEqual([{ interactionId: 'ask-1', requestId: 'spawn-' + uuid }]);
      const q = await t.tools.subagents!.execute({ ticket: id }, CALL);
      expect((q.output!.ticket as { blockers: unknown[] }).blockers).toEqual([{ interactionId: 'ask-1', requestId: 'spawn-' + uuid }]);
      // 子提问即收束：run 收束票 done，等人仍在（run 收束不出账）→ <active_tickets> 仍列该票、行带「等人 1」
      emitStarted(t, uuid, 'run-1', id);
      emitAfterRun(t, uuid, 'run-1', { finish: 'completed' });
      expect(readTicket(id)).toMatchObject({ status: 'done', blockers: [{ interactionId: 'ask-1', requestId: 'spawn-' + uuid }] });
      const injected = await runBefore(t);
      expect(injected).toHaveLength(1);
      expect(injected[0]!.message.content).toContain('票 ' + id.slice(-8) + ' · done · 等人 · 在飞 0 / 等人 1');
      expect(injected[0]!.message.content).toContain('send_subagent（answers）代答');
      // 代答（replied）即出账——审批卡消费方答复后不 close，只认 closed 会让人批准后等人仍挂
      t.ctx.emit('durable-interaction/replied', { ...ask, id: 'ask-1', key: uuid, state: 'answered' });
      expect(readTicket(id).blockers).toEqual([]);
      expect(await runBefore(t)).toHaveLength(0); // 无在飞无等人 → 不注
      // 再开再关（超时 / aborted）→ 出账
      t.ctx.emit('durable-interaction/opened', { ...ask, id: 'ask-2', key: uuid });
      expect(readTicket(id).blockers).toHaveLength(1);
      t.ctx.emit('durable-interaction/closed', { ...ask, id: 'ask-2', key: uuid, state: 'closed' });
      expect(readTicket(id).blockers).toEqual([]);
      // lead 自己会话的提问：key 非本账派活会话 → 账面无归属不动
      t.ctx.emit('durable-interaction/opened', { ...ask, id: 'ask-3', key: LEAD });
      expect(readTicket(id).blockers).toEqual([]);
      expect(notices(t)).toHaveLength(0); // 等人是状态不是事件：不投 lead 通知
    } finally { await t.dispose(); }
  });

  it('等人票在 <active_tickets> 置顶（done+等人 先于 working）', async () => {
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records });
    try {
      const w = await spawn(t, { ticket: 'new', brief: { objective: '在飞票' } });
      const a = await spawn(t, { ticket: 'new', brief: { objective: '等人票' } });
      const idA = String(a.output?.ticketId);
      emitStarted(t, String(a.output?.subagent_id), 'run-a', idA);
      emitAfterRun(t, String(a.output?.subagent_id), 'run-a', { finish: 'completed' });
      t.ctx.emit('durable-interaction/opened', { id: 'ask-9', key: String(a.output?.subagent_id), kind: 'ask_questions', state: 'pending', payload: {}, createdAt: 1, updatedAt: 1 });
      const injected = await runBefore(t);
      expect(injected[0]!.message.content.indexOf('等人票')).toBeLessThan(injected[0]!.message.content.indexOf('在飞票'));
      expect(storeOf(t).active().map((x) => x.ticketId)).toEqual([idA, String(w.output?.ticketId)]);
    } finally { await t.dispose(); }
  });
});

// cr-1974 残余收口（cr-1973 验收 L1）：done 票因 blockers 恒注入、无超时——票扫按 durable-interaction
// 现况 close 超龄 pending（closed 事件经既有订阅出账）；TTL = settings.subagent.ticketWaitingTimeoutMs。
describe('cr-1974 等人超时出账：票扫 close 超龄 pending（closed 事件经既有订阅出账）', () => {
  // store 的 createdAt 是进程内单调钟（同毫秒 +1）——用例间各取一天为基线，防前例的高水位把后例的 open 顶到未来
  const T0 = new Date('2026-12-23T12:00:00.000Z').getTime();
  const DAY = 24 * 3600 * 1000;
  /** 开一条子会话上的 pending 提问（行内 emit opened → 票记 blocker） */
  const openAsk = (t: Tree, uuid: string) => t.ctx.durableInteraction.open({ key: uuid, kind: 'ask_questions', payload: { questions: [] } });

  it('pending 超 TTL → close(timeout) 出账：blockers 移除、<active_tickets> 不再注；未超的不动；再扫幂等；不投通知', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records, durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '等人超时' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      const old = openAsk(t, uuid);
      vi.setSystemTime(T0 + 800);
      const fresh = openAsk(t, uuid);
      expect(readTicket(id).blockers.map((b) => b.interactionId)).toEqual([old.id, fresh.id]);
      // 子提问即收束 → 票 done 仍等人 → <active_tickets> 列该票
      emitStarted(t, uuid, 'run-1', id);
      emitAfterRun(t, uuid, 'run-1', { finish: 'completed' });
      expect((await runBefore(t))[0]!.message.content).toContain('等人 2');
      vi.setSystemTime(T0 + 1_001); // old 超 TTL，fresh 才 201ms
      expect(t.svc.expireWaitingTickets()).toBe(1);
      expect(t.ctx.durableInteraction.get(old.id)).toMatchObject({ state: 'closed', closedReason: 'timeout' });
      expect(t.ctx.durableInteraction.get(fresh.id)?.state).toBe('pending');
      expect(readTicket(id).blockers).toEqual([{ interactionId: fresh.id, requestId: 'spawn-' + uuid }]);
      expect(t.svc.expireWaitingTickets()).toBe(0); // 已关闭不再计
      expect(notices(t)).toHaveLength(0);           // 出账不是事件：不投 lead 通知
      vi.setSystemTime(T0 + 2_001); // fresh 也超龄 → 票无在飞无等人 → 不注
      expect(t.svc.expireWaitingTickets()).toBe(1);
      expect(readTicket(id).blockers).toEqual([]);
      expect(await runBefore(t)).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('TTL null / 0 = 不超时；durable-interaction 行缺席 = 不扫；answered 记录不碰', async () => {
    vi.useFakeTimers();
    const T1 = T0 + DAY;
    vi.setSystemTime(T1);
    for (const ttl of [null, 0]) {
      const t = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: ttl }) });
      try {
        const r = await spawn(t, { ticket: 'new', brief: { objective: '不超时' } });
        const ask = openAsk(t, String(r.output?.subagent_id));
        vi.setSystemTime(T1 + 2 * 3600 * 1000);
        expect(t.svc.expireWaitingTickets()).toBe(0);
        expect(t.ctx.durableInteraction.get(ask.id)?.state).toBe('pending');
        expect(readTicket(String(r.output?.ticketId)).blockers).toHaveLength(1);
      } finally { await t.dispose(); }
    }
    // 行缺席：软取 miss = 不扫（下一拍再看）
    const bare = await boot();
    try {
      const r = await spawn(bare, { ticket: 'new', brief: { objective: '无行' } });
      bare.ctx.emit('durable-interaction/opened', { id: 'ask-x', key: String(r.output?.subagent_id), state: 'pending' } as never);
      expect(readTicket(String(r.output?.ticketId)).blockers).toHaveLength(1);
      expect(bare.svc.expireWaitingTickets()).toBe(0);
    } finally { await bare.dispose(); }
    // 已答（replied 事件已出账）的记录：不在候选集，不碰
    vi.setSystemTime(T1 + 3 * 3600 * 1000);
    const t2 = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1 }) });
    try {
      const r = await spawn(t2, { ticket: 'new', brief: { objective: '已答' } });
      const id = String(r.output?.ticketId);
      const ask = openAsk(t2, String(r.output?.subagent_id));
      t2.ctx.durableInteraction.reply(ask.id, { answers: ['是'] });
      expect(readTicket(id).blockers).toEqual([]);
      vi.setSystemTime(T1 + 3 * 3600 * 1000 + 10_000);
      expect(t2.svc.expireWaitingTickets()).toBe(0);
      expect(t2.ctx.durableInteraction.get(ask.id)?.state).toBe('answered');
    } finally { await t2.dispose(); }
  });

  it('超时出账后代答：工具路径报无待答提问（文案指路超时）；服务面带显式 interactionId 如实回 closed（不再报 answered）', async () => {
    vi.useFakeTimers();
    const T2 = T0 + 2 * DAY;
    vi.setSystemTime(T2);
    const t = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '过期代答' } });
      const uuid = String(r.output?.subagent_id);
      const ask = openAsk(t, uuid);
      vi.setSystemTime(T2 + 1_001);
      expect(t.svc.expireWaitingTickets()).toBe(1);
      // 子快照：已无待答提问 → idle（不带 questions）
      const snap = await t.tools.subagents!.execute({ subagent_id: uuid }, CALL);
      expect(snap.output).toMatchObject({ state: 'idle' });
      expect(snap.output?.questions).toBeUndefined();
      // 工具路径（不带 interactionId）：pendingAskOf 只认 pending → fail-loud
      await expect(t.tools.send_subagent!.execute({ subagent_id: uuid, answers: ['是'] }, CALL)).rejects.toThrow('已超时关闭的提问不可代答');
      // 服务面显式 id：store 判 closed → 如实回 status
      expect(await t.svc.answerOp(uuid, ['是'], ask.id)).toEqual({ interactionId: ask.id, status: 'closed' });
      expect(readTicket(String(r.output?.ticketId)).blockers).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('壳重启形态（验收 M1）：盘上超龄 pending 在 boot 扫被 close——订阅先于扫注册，closed 事件有人听 → blocker 出账', async () => {
    vi.useFakeTimers();
    const T3 = T0 + 3 * DAY;
    vi.setSystemTime(T3);
    // 第一代壳：派活 + 子提问落盘（jsonl write-ahead）→ 壳退出
    const first = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    let id = '';
    let askId = '';
    try {
      const r = await spawn(first, { ticket: 'new', brief: { objective: '重启前等人' } });
      id = String(r.output?.ticketId);
      askId = openAsk(first, String(r.output?.subagent_id)).id;
      expect(readTicket(id).blockers.map((b) => b.interactionId)).toEqual([askId]);
    } finally { await first.dispose(); }
    // 时钟越过 TTL → 第二代壳 boot：boot 扫 close 超龄提问，closed 事件须被本代订阅收到 → 票面出账
    vi.setSystemTime(T3 + 2 * 3600 * 1000);
    const second = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    try {
      expect(second.ctx.durableInteraction.get(askId)).toMatchObject({ state: 'closed', closedReason: 'timeout' });
      expect(readTicket(id).blockers).toEqual([]); // 修复前：closed 落空 → blocker 永久残留
      // 票仍 working（子 run 未收束——票本身不动）→ 仍注，但行不带「等人」
      const injected = await runBefore(second);
      expect(injected).toHaveLength(1);
      expect(injected[0]!.message.content).toContain('在飞 1 / 等人 0');
      expect(second.svc.expireWaitingTickets()).toBe(0); // 已关闭不再计
    } finally { await second.dispose(); }
  });

  it('超时扫只认提问卡：审批卡（kind 非 ask_questions）超 TTL 不关（卡期限归 permission-gate）', async () => {
    vi.useFakeTimers();
    const T4 = T0 + 4 * DAY;
    vi.setSystemTime(T4);
    const t = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '审批卡不超时' } });
      const uuid = String(r.output?.subagent_id);
      const approval = t.ctx.durableInteraction.open({ key: uuid, kind: 'approval', payload: {} }); // open 自带 emit opened → 票记 blocker
      vi.setSystemTime(T4 + 60_000);
      expect(t.svc.expireWaitingTickets()).toBe(0);
      expect(t.ctx.durableInteraction.get(approval.id)?.state).toBe('pending');
    } finally { await t.dispose(); }
  });

  it('TTL 读侧：缺席 / 非数 / 非正 = 缺省；正数取 floor；Agent 级扫不按会话键取工作区层', async () => {
    const t = await boot({ settingsOf: (_id?: string, key?: string, cid?: string) => (key === 'subagent' ? { ticketWaitingTimeoutMs: cid === undefined ? 2500.7 : 1 } : undefined) });
    try {
      const ttlOf = (svc: ShellSubagentService) => (svc as unknown as { ticketWaitingTimeoutMs(): number | null }).ticketWaitingTimeoutMs();
      await spawn(t, { ticket: 'new', brief: { objective: '有会话键' } }); // 工具调用后 currentConversationId = LEAD
      expect(ttlOf(t.svc)).toBe(2500); // 扫仍按 Agent 级取（不按会话键）→ 不取到工作区层的 1
      const cases: Array<[unknown, number | null]> = [[undefined, 1_800_000], ['x', 1_800_000], [-5, 1_800_000], [Number.NaN, 1_800_000], [Infinity, 1_800_000], [null, null], [0, null]];
      for (const [v, want] of cases) {
        const tt = await boot({ settingsOf: () => ({ ticketWaitingTimeoutMs: v }) });
        try { expect(ttlOf(tt.svc), String(v)).toBe(want); } finally { await tt.dispose(); }
      }
    } finally { await t.dispose(); }
  });
});

describe('cr-1976 tasks/updated：TicketStore.onChange 单点回调 → 壳 emit（帧只做触发器，票体由宿主 RPC 盘直读）', () => {
  /** 订阅在 boot 之后——只收订阅后的落盘（boot 期 reconcile 的 emit 发生在 uplink 建立前，帧丢无害） */
  const listen = (t: Tree) => {
    const seen: Array<{ leadId: string; ticketId: string; kind: string }> = [];
    t.ctx.on('tasks/updated', (c: { leadId: string; ticketId: string; kind: string }) => { seen.push({ ...c }); });
    return seen;
  };

  it('每种写方法落盘后恰一次 emit { leadId, ticketId, kind }：registered / run-started / update / interaction / settled / cancelled；无落盘的调用零 emit', async () => {
    const t = await boot();
    try {
      const seen = listen(t);
      const a = await spawn(t, { ticket: 'new', brief: { objective: '帧' } });
      const id = String(a.output?.ticketId);
      const uuid = String(a.output?.subagent_id);
      emitStarted(t, uuid, 'run-a', id);
      submit(t, uuid, id, { result: '中途进展' }, {}, 'run-a');
      t.ctx.emit('durable-interaction/opened', { id: 'dur-1', key: uuid } as never);
      t.ctx.emit('durable-interaction/replied', { id: 'dur-1' } as never);
      emitAfterRun(t, uuid, 'run-a', { finish: 'completed' });
      expect(seen).toEqual([
        { leadId: 'a', ticketId: id, kind: 'registered' },
        { leadId: 'a', ticketId: id, kind: 'run-started' },
        { leadId: 'a', ticketId: id, kind: 'update' },
        { leadId: 'a', ticketId: id, kind: 'interaction' },
        { leadId: 'a', ticketId: id, kind: 'interaction' },
        { leadId: 'a', ticketId: id, kind: 'settled' },
      ]);
      // 无落盘零回调：续聊 run 不绑账 / 已结算的帧重放 / 非派活会话 / lead 自己的提问（无派活归属）
      emitStarted(t, uuid, 'run-a2', id);
      emitAfterRun(t, uuid, 'run-a', { finish: 'completed' });
      emitStarted(t, 'other-conv', 'run-z', id);
      t.ctx.emit('durable-interaction/opened', { id: 'dur-2', key: LEAD } as never);
      expect(seen).toHaveLength(6);
      // 整票取消 → cancelled；再撤幂等零回调
      await t.tools.stop_subagent!.execute({ ticket: id }, CALL);
      expect(seen[6]).toEqual({ leadId: 'a', ticketId: id, kind: 'cancelled' });
      await t.tools.stop_subagent!.execute({ ticket: id }, CALL);
      expect(seen).toHaveLength(7);
    } finally { await t.dispose(); }
  });

  it('TicketStore 直构：写失败（票目录被普通文件占位 → mkdir 失败）零回调 + 告警；未传 onChange 的三参形态照常；onInteraction 跨票出账持票各一次', () => {
    const warns: string[] = [];
    const changes: string[] = [];
    fs.writeFileSync(TICKETS_DIR, 'not a dir'); // 装表 readdir 抛 → 空表；落盘 mkdir 撞文件 → 失败
    const store = new TicketStore(ROOT, 'a', (m) => warns.push(m), (c) => changes.push(c.kind + ':' + c.ticketId));
    const failed = store.register({ requestId: 'r-1', conversationId: 'c-1', delivery: 'queue', decision: 'x' }); // 账面照记（账是增强不是依赖）
    expect(warns.join('\n')).toContain('票落盘失败（' + failed.ticketId + '）');
    expect(changes).toEqual([]);
    expect(fs.readFileSync(TICKETS_DIR, 'utf-8')).toBe('not a dir');
    fs.rmSync(TICKETS_DIR);
    // 同一 interaction 先后由两张票持有：开 → 票一；再按票二的会话开同 id → 持票前后并集都落盘（票一重写一次）；
    // 关 → 两票各落盘一次——每次落盘各一次回调
    const t1 = store.register({ requestId: 'r-2', conversationId: 'c-2', delivery: 'queue', decision: 'x' });
    const t2 = store.register({ requestId: 'r-3', conversationId: 'c-3', delivery: 'queue', decision: 'x' });
    changes.length = 0;
    expect(store.onInteraction({ phase: 'opened', interactionId: 'dur-x', key: 'c-2' })).toBe(true);
    expect(store.onInteraction({ phase: 'opened', interactionId: 'dur-x', key: 'c-3' })).toBe(true);
    expect(store.onInteraction({ phase: 'closed', interactionId: 'dur-x' })).toBe(true);
    expect(changes).toEqual(['interaction:' + t1.ticketId, 'interaction:' + t1.ticketId, 'interaction:' + t2.ticketId, 'interaction:' + t1.ticketId, 'interaction:' + t2.ticketId]);
    // 既有调用形态（三参）照常
    const bare = new TicketStore(ROOT, 'a', () => { throw new Error('不该告警'); });
    expect(bare.register({ requestId: 'r-4', conversationId: 'c-4', delivery: 'queue', decision: 'x' }).ticketId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('账面修正同样上报：对账补结 → settled；等人超时 close(timeout) 经 closed 事件出账 → interaction；再扫幂等零回调', async () => {
    vi.useFakeTimers();
    // durable store 的 createdAt 是进程内单调钟（cr-1974 用例基线到 T0 + 4 天）——本例取 T0 + 5 天，防前例高水位把 open 顶到未来
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z').getTime());
    const t = await boot({ durable: true, settingsOf: () => ({ ticketWaitingTimeoutMs: 1_000 }) });
    try {
      const a = await spawn(t, { ticket: 'new', brief: { objective: '补结' } });
      const id = String(a.output?.ticketId);
      const uuid = String(a.output?.subagent_id);
      emitStarted(t, uuid, 'run-a', id);
      const seen = listen(t);
      seedRunEnd(uuid, [runEndRow('run-a', 'completed', { timestamp: Date.now(), seq: 2 })]);
      expect(t.svc.reconcileTickets()).toBe(1);
      expect(seen).toEqual([{ leadId: 'a', ticketId: id, kind: 'settled' }]);
      expect(t.svc.reconcileTickets()).toBe(0); // 已收口不再计、不再报
      expect(seen).toHaveLength(1);
      // 等人入账（opened）→ 超 TTL → close(timeout) → closed 事件走既有订阅出账
      const ask = t.ctx.durableInteraction.open({ key: uuid, kind: 'ask_questions', payload: { questions: [] } });
      expect(seen[1]).toEqual({ leadId: 'a', ticketId: id, kind: 'interaction' });
      vi.setSystemTime(Date.now() + 1_001);
      expect(t.svc.expireWaitingTickets()).toBe(1);
      expect(t.ctx.durableInteraction.get(ask.id)).toMatchObject({ state: 'closed', closedReason: 'timeout' });
      expect(seen.slice(2)).toEqual([{ leadId: 'a', ticketId: id, kind: 'interaction' }]);
      expect(t.svc.expireWaitingTickets()).toBe(0);
      expect(seen).toHaveLength(3);
    } finally { await t.dispose(); }
  });
});

// cr-1978 第二批 A：等人沿链可见——blocker 只住在等待边所在的票上（孙票），祖先视图是读侧派生的投影，不复写派生事实
describe('cr-1978 等人沿链可见：childrenOf / descendantsOf / downstreamBlockersOf + active() 置顶扩下游等人 + <active_tickets> 尾注 + lineage 投影', () => {
  it('lead 票 → 子票 → 孙票：孙会话 opened 只落孙票（子 / lead 票 blockers 恒空）；active() 三票皆列、等人（含下游）置顶新→旧；行尾「↑ 票」/「下游等人 N」；subagents({ticket}) lineage；cancelled 祖先不复活', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z').getTime());
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records, settingsOf: () => ({ maxDepth: 3 }) });
    try {
      const child = await spawn(t, { ticket: 'new', brief: { objective: 'lead 票' } });
      const leadTicket = String(child.output?.ticketId);
      const childId = String(child.output?.subagent_id);
      vi.setSystemTime(Date.now() + 1000);
      const grand = await spawn(t, { ticket: 'new', brief: { objective: '子票' } }, { agentId: 'a', conversationId: childId, meta: { ticketId: leadTicket } });
      const subTicket = String(grand.output?.ticketId);
      const grandId = String(grand.output?.subagent_id);
      vi.setSystemTime(Date.now() + 1000);
      const great = await spawn(t, { ticket: 'new', brief: { objective: '孙票' } }, { agentId: 'a', conversationId: grandId, meta: { ticketId: subTicket } });
      const grandTicket = String(great.output?.ticketId);
      const greatId = String(great.output?.subagent_id);
      vi.setSystemTime(Date.now() + 1000);
      const unrelated = await spawn(t, { ticket: 'new', brief: { objective: '无关在飞票' } });
      const otherTicket = String(unrelated.output?.ticketId);
      const store = storeOf(t);
      expect(store.childrenOf(leadTicket).map((x) => x.ticketId)).toEqual([subTicket]);
      expect(store.descendantsOf(leadTicket).map((x) => x.ticketId)).toEqual([subTicket, grandTicket]);
      expect(store.descendantsOf(subTicket).map((x) => x.ticketId)).toEqual([grandTicket]);
      expect(store.downstreamBlockersOf(leadTicket)).toEqual([]);
      // 孙会话等人 → blocker 只落孙票（账面：子票 / lead 票 blockers 恒空——不在开卡时复写祖先票）
      t.ctx.emit('durable-interaction/opened', { id: 'ask-great', key: greatId, kind: 'ask_questions', state: 'pending', payload: {}, createdAt: 1, updatedAt: 1 } as never);
      expect(readTicket(grandTicket).blockers).toEqual([{ interactionId: 'ask-great', requestId: 'spawn-' + greatId }]);
      expect(readTicket(subTicket).blockers).toEqual([]);
      expect(readTicket(leadTicket).blockers).toEqual([]);
      expect(store.downstreamBlockersOf(leadTicket)).toEqual([{ interactionId: 'ask-great', requestId: 'spawn-' + greatId, ticketId: grandTicket }]);
      expect(store.downstreamBlockersOf(subTicket)).toEqual([{ interactionId: 'ask-great', requestId: 'spawn-' + greatId, ticketId: grandTicket }]);
      expect(store.downstreamBlockersOf(otherTicket)).toEqual([]);
      // 置顶：三票皆「等人（含下游）」→ 新→旧（孙票、子票、lead 票），无关在飞票其后
      expect(store.active().map((x) => x.ticketId)).toEqual([grandTicket, subTicket, leadTicket, otherTicket]);
      const injected = await runBefore(t);
      const block = injected[0]!.message.content;
      expect(block).toContain('票 ' + grandTicket.slice(-8) + ' · working · 孙票 · 在飞 1 / 等人 1 · ↑ 票 ' + subTicket.slice(-8) + '\n');
      expect(block).toContain('票 ' + subTicket.slice(-8) + ' · working · 子票 · 在飞 1 / 等人 0 · ↑ 票 ' + leadTicket.slice(-8) + ' · 下游等人 1（子票 ' + grandTicket.slice(-8) + '）\n');
      expect(block).toContain('票 ' + leadTicket.slice(-8) + ' · working · lead 票 · 在飞 1 / 等人 0 · 下游等人 1（子票 ' + grandTicket.slice(-8) + '）\n');
      expect(block).toContain('票 ' + otherTicket.slice(-8) + ' · working · 无关在飞票 · 在飞 1 / 等人 0\n</active_tickets>');
      expect(block).toContain('沿 ↑ 找到发起提问的子会话用 send_subagent({subagent_id, answers}) 代答');
      // lineage 投影：全 id（parent 仍是票面顶层字段，不重复进 lineage）
      const q = await t.tools.subagents!.execute({ ticket: leadTicket.slice(-8) }, CALL);
      const view = q.output!.ticket as { parent?: unknown; lineage: unknown };
      expect(view.parent).toBeUndefined();
      expect(view.lineage).toEqual({ children: [subTicket], waiting_downstream: [{ interactionId: 'ask-great', requestId: 'spawn-' + greatId, ticketId: grandTicket }] });
      const q2 = await t.tools.subagents!.execute({ ticket: subTicket }, CALL);
      expect((q2.output!.ticket as { parent: unknown; lineage: unknown })).toMatchObject({ parent: { ticketId: leadTicket, kind: 'agent' }, lineage: { children: [grandTicket] } });
      const q3 = await t.tools.subagents!.execute({ ticket: grandTicket }, CALL);
      expect((q3.output!.ticket as { lineage: unknown }).lineage).toEqual({ children: [], waiting_downstream: [] });
      // cancelled 祖先不因下游等人复活进 <active_tickets>（cancel 只清自己的 blockers；子孙票各自仍列）
      await t.tools.stop_subagent!.execute({ ticket: leadTicket }, CALL);
      expect(storeOf(t).active().map((x) => x.ticketId)).toEqual([grandTicket, subTicket, otherTicket]);
    } finally { await t.dispose(); }
  });

  it('环（parent 互指 / 自指）不死循环：descendantsOf 按 visited 去重 + 深度 guard；renderActiveTickets 纯函数尾注（↑ 票 / 下游等人去重 / 最近结局 reason ?? finish / 无 resolver 不派生）', () => {
    const base = { scope: { channel: 'agent', openid: 'a' }, status: 'working' as const, round: 1, origin: [], decision: 'x', dispatches: [], blockers: [], interventions: [], createdAt: 1 };
    fs.mkdirSync(TICKETS_DIR, { recursive: true });
    fs.writeFileSync(ticketFile('tk-ring-a'), JSON.stringify({ ...base, ticketId: 'tk-ring-a', parent: { kind: 'agent', ticketId: 'tk-ring-b' }, blockers: [{ interactionId: 'ask-1', requestId: 'r-1' }] }), 'utf-8');
    fs.writeFileSync(ticketFile('tk-ring-b'), JSON.stringify({ ...base, ticketId: 'tk-ring-b', parent: { kind: 'agent', ticketId: 'tk-ring-a' } }), 'utf-8');
    fs.writeFileSync(ticketFile('tk-self'), JSON.stringify({ ...base, ticketId: 'tk-self', parent: { kind: 'agent', ticketId: 'tk-self' } }), 'utf-8');
    const store = new TicketStore(ROOT, 'a', () => { throw new Error('不该告警'); });
    expect(store.descendantsOf('tk-ring-a').map((x) => x.ticketId)).toEqual(['tk-ring-b']);
    expect(store.descendantsOf('tk-ring-b').map((x) => x.ticketId)).toEqual(['tk-ring-a']);
    expect(store.descendantsOf('tk-self')).toEqual([]);
    expect(store.downstreamBlockersOf('tk-ring-b')).toEqual([{ interactionId: 'ask-1', requestId: 'r-1', ticketId: 'tk-ring-a' }]);
    // a 自身等人、b 下游等人 → 两者置顶（同刻保持铸账序），self 不等人在其后
    expect(store.active().map((x) => x.ticketId)).toEqual(['tk-ring-a', 'tk-ring-b', 'tk-self']);
    const dispatch = [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1 }];
    const child = { ...base, ticketId: 'tk-aaaaaaaa-00000001', parent: { kind: 'agent' as const, ticketId: 'tk-bbbbbbbb-00000002' }, dispatches: dispatch };
    const parent = { ...base, ticketId: 'tk-bbbbbbbb-00000002', dispatches: dispatch };
    const down = [{ interactionId: 'a1', requestId: 'r1', ticketId: 'tk-aaaaaaaa-00000001' }, { interactionId: 'a2', requestId: 'r1', ticketId: 'tk-aaaaaaaa-00000001' }, { interactionId: 'a3', requestId: 'r2', ticketId: 'tk-cccccccc-00000003' }];
    const out = renderActiveTickets([parent, child], (id) => (id === parent.ticketId ? down : []));
    expect(out).toContain('票 00000002 · working · x · 在飞 1 / 等人 0 · 下游等人 3（子票 00000001、00000003）\n');
    expect(out).toContain('票 00000001 · working · x · 在飞 1 / 等人 0 · ↑ 票 00000002\n');
    expect(renderActiveTickets([child])).toContain('· 在飞 1 / 等人 0 · ↑ 票 00000002\n</active_tickets>'); // 无 resolver：不派生下游
    const failed = { ...base, ticketId: 'tk-dddddddd-00000004', status: 'recoverable' as const, dispatches: [{ ...dispatch[0]!, outcome: 'failed' as const, reason: '停滞：run x 未闭合且不可续跑（会话不在飞、无恢复标记、无待人）' }] };
    expect(renderActiveTickets([failed])).toContain('· recoverable · x · 在飞 0 / 等人 0 · 最近结局 failed（停滞：run x 未闭合且不可续跑（会话不在飞、无恢复标记、无待人））\n');
    const byFinish = { ...failed, dispatches: [{ ...dispatch[0]!, outcome: 'failed' as const, finish: 'error' as const }] };
    expect(renderActiveTickets([byFinish])).toContain('最近结局 failed（error）');
    const noWhy = { ...failed, dispatches: [{ ...dispatch[0]!, outcome: 'failed' as const }] };
    expect(renderActiveTickets([noWhy])).not.toContain('最近结局');
  });
});

// cr-1978 第二批 A：等人对账——帧是通知不是账本，interactions.jsonl 才是等人的账本（硬杀落在 append 与 emit 之间 / 存量票 / 关事件丢失的自愈）
describe('cr-1978 等人对账 reconcileInteractions：盘上 pending 补开 / 关事件丢失去陈（账面修正，不投通知）', () => {
  // durable store 的 createdAt 是模块级单调钟（cr-1974 / cr-1976 用例基线到 12-28）——本组取更晚基线，防高水位把 open 顶到未来
  const T0 = new Date('2026-12-30T12:00:00.000Z').getTime();
  const openAskRaw = (t: Tree, uuid: string) => rawStore(t).open({ key: uuid, kind: 'ask_questions', payload: { questions: [] } });

  it('加缺：盘上 pending 而票无 blocker（事件丢失）→ 一拍补开（onInteraction 同函数归属）落盘 + tasks/updated interaction + <active_tickets> 等人 1；零通知；再扫幂等', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ durable: true, records: async () => records });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '补开' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      const ask = openAskRaw(t, uuid);
      expect(t.ctx.durableInteraction.get(ask.id)?.state).toBe('pending');
      expect(readTicket(id).blockers).toEqual([]); // 事件丢失：盘上 pending、票无 blocker
      const seen = listenTasks(t);
      expect(t.svc.reconcileTicketInteractions()).toBe(1);
      expect(readTicket(id).blockers).toEqual([{ interactionId: ask.id, requestId: 'spawn-' + uuid }]);
      expect(seen).toEqual(['interaction']);
      expect(notices(t)).toHaveLength(0);
      expect((await runBefore(t))[0]!.message.content).toContain('在飞 1 / 等人 1');
      expect(t.svc.reconcileTicketInteractions()).toBe(0); // 再扫幂等（记录仍 pending → 不动，TTL 归 cr-1974）
      expect(seen).toEqual(['interaction']);
    } finally { await t.dispose(); }
  });

  it('去陈：票 blocker 指向的记录已非 pending（关事件丢失——cr-1974 扫只处理 pending，永不自愈）→ 一拍出账；记录缺席同；仍 pending 不动', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 3_600_000);
    const t = await boot({ durable: true });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '去陈' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      // ① 开卡走行（票记 blocker）→ 关卡绕过事件直写 store（closed 落盘、票 blocker 残留）
      const ask = t.ctx.durableInteraction.open({ key: uuid, kind: 'ask_questions', payload: {} });
      expect(readTicket(id).blockers).toHaveLength(1);
      expect(rawStore(t).close(ask.id, 'aborted')).toBe(true);
      expect(readTicket(id).blockers).toHaveLength(1);
      const seen = listenTasks(t);
      expect(t.svc.reconcileTicketInteractions()).toBe(1);
      expect(readTicket(id).blockers).toEqual([]);
      expect(seen).toEqual(['interaction']);
      // ② 记录缺席（durable sweep 7 天后连记录都删）：事件路径记下的 blocker 无对应记录 → 出账
      t.ctx.emit('durable-interaction/opened', { id: 'ask-ghost', key: uuid } as never);
      expect(readTicket(id).blockers).toHaveLength(1);
      seen.length = 0; // 事件路径自己的落盘不计
      expect(t.svc.reconcileTicketInteractions()).toBe(1);
      expect(readTicket(id).blockers).toEqual([]);
      expect(seen).toEqual(['interaction']);
      // ③ 仍 pending：不动
      const pending = t.ctx.durableInteraction.open({ key: uuid, kind: 'ask_questions', payload: {} });
      seen.length = 0;
      expect(t.svc.reconcileTicketInteractions()).toBe(0);
      expect(readTicket(id).blockers).toEqual([{ interactionId: pending.id, requestId: 'spawn-' + uuid }]);
      expect(seen).toEqual([]);
      expect(notices(t)).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('边界：durable 行缺席 → 不判不动不抛；lead 自身会话 pending 无归属不记；审批卡同记（不按 kind 过滤）；cancelled 票不扫', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 2 * 3_600_000);
    const bare = await boot();
    try {
      const r = await spawn(bare, { ticket: 'new', brief: { objective: '无行' } });
      const id = String(r.output?.ticketId);
      bare.ctx.emit('durable-interaction/opened', { id: 'ask-x', key: String(r.output?.subagent_id) } as never);
      expect(readTicket(id).blockers).toHaveLength(1);
      expect(bare.svc.reconcileTicketInteractions()).toBe(0);
      expect(readTicket(id).blockers).toHaveLength(1);
    } finally { await bare.dispose(); }
    const t = await boot({ durable: true });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '边界' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      // lead 自己会话的 pending：无派活归属 → 账不动
      t.ctx.durableInteraction.open({ key: LEAD, kind: 'ask_questions', payload: {} });
      expect(t.svc.reconcileTicketInteractions()).toBe(0);
      expect(readTicket(id).blockers).toEqual([]);
      // 审批卡同记（裁决 3：与订阅口径一致，不按 kind 过滤）
      const approval = rawStore(t).open({ key: uuid, kind: 'approval', payload: {} });
      expect(t.svc.reconcileTicketInteractions()).toBe(1);
      expect(readTicket(id).blockers).toEqual([{ interactionId: approval.id, requestId: 'spawn-' + uuid }]);
      // cancelled 票不扫：整票取消清 blockers，其后该会话再开卡不补
      await t.tools.stop_subagent!.execute({ ticket: id }, CALL);
      expect(readTicket(id).blockers).toEqual([]);
      rawStore(t).open({ key: uuid, kind: 'ask_questions', payload: {} });
      expect(t.svc.reconcileTicketInteractions()).toBe(0);
      expect(readTicket(id).blockers).toEqual([]);
      expect(notices(t)).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('boot 装表即对账（壳重启形态：盘上 pending + 票文件无 blocker → 装表后 blocker 回来，tasks/updated interaction 在 boot 期发出）；TTL 内不被超时扫碰', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 3 * 3_600_000);
    const first = await boot({ durable: true });
    let id = '';
    let uuid = '';
    let askId = '';
    try {
      const r = await spawn(first, { ticket: 'new', brief: { objective: '重启前' } });
      id = String(r.output?.ticketId);
      uuid = String(r.output?.subagent_id);
      askId = openAskRaw(first, uuid).id; // 事件丢失：盘上 pending、票无 blocker → 壳退出
      expect(readTicket(id).blockers).toEqual([]);
    } finally { await first.dispose(); }
    const bootKinds: string[] = [];
    vi.setSystemTime(T0 + 3 * 3_600_000 + 60_000);
    const second = await boot({ durable: true, beforeRow: (c) => { c.on('tasks/updated', (x: { kind: string }) => { bootKinds.push(x.kind); }); } });
    try {
      expect(bootKinds).toEqual(['interaction']);
      expect(readTicket(id).blockers).toEqual([{ interactionId: askId, requestId: 'spawn-' + uuid }]);
      expect(second.ctx.durableInteraction.get(askId)?.state).toBe('pending');
      expect(second.svc.reconcileTicketInteractions()).toBe(0);
    } finally { await second.dispose(); }
  });
});

// cr-1978 第二批 A：停滞判定——会话级事实判据（在飞 ∧ 账本无该 run 的 run-end ∧ 该派活无 blocker ∧ inbox 无恢复标记 ∧ 不在飞 ∧ 票龄 > 60s ∧ 连续两拍）
describe('cr-1978 停滞判定 sweepStalls：两拍确认 → settle failed（recoverable）+ 直投顶层 lead；六防线', () => {
  const T0 = new Date('2026-12-31T12:00:00.000Z').getTime();
  /** 越过票龄下界（TICKET_STALL_MIN_AGE_MS = 60s） */
  const MIN_AGE = 61_000;
  /** ledger 桩：inbox 在途标记集（ids 为空 = 无恢复标记） */
  const inbox = (...ids: string[]) => ({ inboxList: () => ids.map((requestId) => ({ requestId })) });
  const stallNotices = (t: Tree) => notices(t).filter((n) => String(n.message).includes('停滞：'));
  const stallSeenOf = (t: Tree) => (t.svc as unknown as { stallSeen: Set<string> }).stallSeen;

  it('真停滞·已绑 run：run-started 后壳硬杀（无 after-run、账本无 run-end）→ 首拍只记账、次拍 settle failed + reason「停滞：run …」→ recoverable 落盘 + tasks/updated settled + lead 收一条直投（origin job / steer）+ <active_tickets> 仍注带「最近结局 failed」；第三拍不再计', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ ledger: inbox(), records: async () => records });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '硬杀' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      const seen = listenTasks(t);
      vi.setSystemTime(T0 + MIN_AGE);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(readTicket(id).status).toBe('working');
      expect(stallSeenOf(t).has('spawn-' + uuid)).toBe(true);
      expect(stallNotices(t)).toHaveLength(0);
      expect(t.svc.sweepStalls()).toBe(1);
      const reason = '停滞：run run-1 未闭合且不可续跑（会话不在飞、无恢复标记、无待人）';
      const ticket = readTicket(id);
      expect(ticket.status).toBe('recoverable');
      expect(ticket.dispatches[0]).toMatchObject({ runId: 'run-1', outcome: 'failed', reason });
      expect(seen.at(-1)).toBe('settled');
      const tail = id.slice(-8);
      expect(stallNotices(t)).toHaveLength(1);
      expect(stallNotices(t)[0]!.message).toBe('[票 ' + tail + '] 子 ' + uuid + ' ' + reason + '——续投 spawn_subagent({ticket:"' + tail + '"}) / 续聊 send_subagent({subagent_id}) / 收口 stop_subagent({ticket:"' + tail + '"})');
      expect(stallNotices(t)[0]!.options).toMatchObject({ origin: 'job', conversationId: LEAD, delivery: 'steer' });
      expect(stallSeenOf(t).size).toBe(0);
      // recoverable 票仍在 <active_tickets>，行尾带最近结局（通用尾注，不按 reason 前缀特判）
      const block = (await runBefore(t))[0]!.message.content;
      expect(block).toContain('票 ' + tail + ' · recoverable · 硬杀 · 在飞 0 / 等人 0 · 最近结局 failed（' + reason + '）');
      expect(t.svc.sweepStalls()).toBe(0); // 已收口不再计
      expect(stallNotices(t)).toHaveLength(1);
    } finally { await t.dispose(); }
  });

  it('真停滞·未绑 run（派活登记后无 run、无标记、不在飞）→ 两拍后同上，reason 为「未起 run」形态', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 3_600_000);
    const t = await boot({ ledger: inbox() });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '未起 run' } });
      const id = String(r.output?.ticketId);
      vi.setSystemTime(T0 + 3_600_000 + MIN_AGE);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(readTicket(id).status).toBe('working');
      expect(t.svc.sweepStalls()).toBe(1);
      expect(readTicket(id)).toMatchObject({ status: 'recoverable', dispatches: [{ outcome: 'failed', reason: '停滞：派活未起 run 且信封不在恢复面（会话不在飞、无恢复标记）' }] });
      expect(stallNotices(t)).toHaveLength(1);
      expect(stallNotices(t)[0]!.message).toContain('停滞：派活未起 run 且信封不在恢复面（会话不在飞、无恢复标记）');
    } finally { await t.dispose(); }
  });

  it('防线·恢复面：inbox 标记在场（恢复面串行未轮到）→ 连续多拍不判、连首见都不记；标记消失且仍不在飞 → 两拍后判', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 2 * 3_600_000);
    const marked: string[] = [];
    const t = await boot({ ledger: { inboxList: () => marked.map((requestId) => ({ requestId })) } });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '恢复面' } });
      const id = String(r.output?.ticketId);
      marked.push('spawn-' + String(r.output?.subagent_id));
      vi.setSystemTime(T0 + 2 * 3_600_000 + MIN_AGE);
      for (let i = 0; i < 3; i++) expect(t.svc.sweepStalls()).toBe(0);
      expect(readTicket(id).status).toBe('working');
      expect(stallSeenOf(t).size).toBe(0);
      marked.length = 0;
      expect(t.svc.sweepStalls()).toBe(0); // 首见
      expect(t.svc.sweepStalls()).toBe(1); // 次拍结算
      expect(readTicket(id).status).toBe('recoverable');
    } finally { await t.dispose(); }
  });

  it('防线·42 形态：run 正常 after-run（completed）→ 帧路径结算 done，stall 不触发；慢思考：会话在飞（isRunActive true——长 run 无步 / 长工具 / 首步前同形）→ 永不判，收束后正常结算', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 3 * 3_600_000);
    const running = new Set<string>();
    const t = await boot({ running, ledger: inbox() });
    try {
      const a = await spawn(t, { ticket: 'new', brief: { objective: '四十二' } });
      const idA = String(a.output?.ticketId);
      const uuidA = String(a.output?.subagent_id);
      emitStarted(t, uuidA, 'run-a', idA);
      emitAfterRun(t, uuidA, 'run-a', { finish: 'completed' });
      const b = await spawn(t, { ticket: 'new', brief: { objective: '慢思考' } });
      const idB = String(b.output?.ticketId);
      const uuidB = String(b.output?.subagent_id);
      emitStarted(t, uuidB, 'run-b', idB);
      running.add(uuidB);
      // 账本只有 30 分钟前别的 run 的收束（首相位行很旧、无新步）——只看会话是否在飞，不看步龄
      seedRunEnd(uuidB, [runEndRow('run-other', 'error', { timestamp: T0 + 3 * 3_600_000 - 30 * 60_000, seq: 2 })]);
      vi.setSystemTime(T0 + 3 * 3_600_000 + 30 * 60_000);
      for (let i = 0; i < 3; i++) expect(t.svc.sweepStalls()).toBe(0);
      expect(readTicket(idA).status).toBe('done');
      expect(readTicket(idB).status).toBe('working');
      emitAfterRun(t, uuidB, 'run-b', { finish: 'completed' });
      expect(readTicket(idB)).toMatchObject({ status: 'done' });
      expect(stallNotices(t)).toHaveLength(0);
    } finally { await t.dispose(); }
  });

  it('防线·等人：派活有 blocker（卡 pending，run 挂在门上 / heldAtApproval 后 run 死）→ 不判；blocker 出账后仍不在飞且无标记 → 两拍后判', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 4 * 3_600_000);
    const t = await boot({ ledger: inbox() });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '等人非停滞' } });
      const id = String(r.output?.ticketId);
      const uuid = String(r.output?.subagent_id);
      emitStarted(t, uuid, 'run-1', id);
      const ask = { kind: 'ask_questions', state: 'pending' as const, payload: {}, createdAt: 1, updatedAt: 1 };
      t.ctx.emit('durable-interaction/opened', { ...ask, id: 'ask-1', key: uuid });
      vi.setSystemTime(T0 + 4 * 3_600_000 + MIN_AGE);
      for (let i = 0; i < 3; i++) expect(t.svc.sweepStalls()).toBe(0);
      expect(stallSeenOf(t).size).toBe(0);
      t.ctx.emit('durable-interaction/replied', { ...ask, id: 'ask-1', key: uuid, state: 'answered' });
      expect(t.svc.sweepStalls()).toBe(0);
      expect(t.svc.sweepStalls()).toBe(1);
      expect(readTicket(id).dispatches[0]).toMatchObject({ outcome: 'failed', reason: '停滞：run run-1 未闭合且不可续跑（会话不在飞、无恢复标记、无待人）' });
    } finally { await t.dispose(); }
  });

  it('防线·读面缺席：ledger 行缺席（inbox 标记读面缺席）/ conversation 桩无 isRunActive → 不判不抛；直构 TicketStore：账本读抛错 / 非本壳任务 / 任一读面 undefined 不入候选，同票另一派活的 blocker 不保护本派活，run-end 命中不入候选', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 5 * 3_600_000);
    for (const input of [{}, { noRunActive: true, ledger: inbox() }] as Array<{ noRunActive?: boolean; ledger?: { inboxList(cid: string): Array<{ requestId: string }> } }>) {
      const t = await boot(input);
      try {
        const r = await spawn(t, { ticket: 'new', brief: { objective: '读面缺席' } });
        vi.setSystemTime(Date.now() + MIN_AGE);
        expect(t.svc.sweepStalls()).toBe(0);
        expect(t.svc.sweepStalls()).toBe(0);
        expect(readTicket(String(r.output?.ticketId)).status).toBe('working');
        expect(stallSeenOf(t).size).toBe(0);
      } finally { await t.dispose(); }
    }
    const store = new TicketStore(path.join(ROOT, 'direct'), 'a', () => { throw new Error('不该告警'); });
    const t1 = store.register({ requestId: 'r-1', conversationId: 'c-1', delivery: 'queue', decision: 'x' });
    store.register({ requestId: 'r-2', conversationId: 'c-2', delivery: 'queue', ticketId: t1.ticketId });
    store.onInteraction({ phase: 'opened', interactionId: 'ask-other', key: 'c-2' });
    const now = Date.now() + MIN_AGE;
    const base = { isInProcessTask: (_cid: string) => true, isRunActive: (_cid: string) => false as boolean | undefined, inboxMarkedOf: (_cid: string, _r: string) => false as boolean | undefined, runEndsOf: (_cid: string) => [] as Array<{ run: string; finish: string; timestamp: number }> };
    expect(store.stallCandidates({ ...base, runEndsOf: () => { throw new Error('账本坏了'); } }, now)).toEqual([]);
    expect(store.stallCandidates({ ...base, isInProcessTask: () => false }, now)).toEqual([]);
    expect(store.stallCandidates({ ...base, isRunActive: () => undefined }, now)).toEqual([]);
    expect(store.stallCandidates({ ...base, inboxMarkedOf: () => undefined }, now)).toEqual([]);
    expect(store.stallCandidates({ ...base, runEndsOf: () => [{ run: 'run-9', finish: 'completed', timestamp: 0, envelopeId: 'r-1' }] }, now)).toEqual([]); // 账本有 run-end → reconcile 的事
    expect(store.stallCandidates(base, now).map((c) => c.dispatch.requestId)).toEqual(['r-1']); // c-2 的 blocker 只保护 r-2
    expect(store.stallCandidates(base, Date.now())).toEqual([]); // 票龄未过下界
    expect(store.settleStalled('r-1', '停滞：x')?.outcome).toBe('failed');
    expect(store.settleStalled('r-1', '再来')).toBeNull(); // 已收口不重落盘
    expect(store.stallCandidates(base, now).map((c) => c.dispatch.requestId)).toEqual([]);
  });

  it('防线·deliver 异步段：票龄 ≤ 60s 不计首见；61s 后首见、再下一拍结算', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 6 * 3_600_000);
    const t = await boot({ ledger: inbox() });
    try {
      const r = await spawn(t, { ticket: 'new', brief: { objective: '异步段' } });
      const id = String(r.output?.ticketId);
      vi.setSystemTime(T0 + 6 * 3_600_000 + 30_000);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(stallSeenOf(t).size).toBe(0);
      vi.setSystemTime(T0 + 6 * 3_600_000 + MIN_AGE);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(stallSeenOf(t).size).toBe(1);
      expect(t.svc.sweepStalls()).toBe(1);
      expect(readTicket(id).status).toBe('recoverable');
    } finally { await t.dispose(); }
  });

  it('通知：无发起地（同壳任务快照无 replyConversation）→ 结算照常、不投不抛；两拍确认表随 fiber 释放清理', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 7 * 3_600_000);
    const t = await boot({ ledger: inbox() });
    try {
      const orphan = '22222222-2222-4222-8222-222222222222';
      writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', orphan), 'session', { origin: 'subagent' }); // 本壳任务但无发起会话
      const registered = storeOf(t).register({ requestId: 'spawn-' + orphan, conversationId: orphan, delivery: 'queue', decision: '无发起地' });
      const seen = listenTasks(t);
      vi.setSystemTime(T0 + 7 * 3_600_000 + MIN_AGE);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(t.svc.sweepStalls()).toBe(1);
      expect(readTicket(registered.ticketId).status).toBe('recoverable');
      expect(seen).toEqual(['settled']);
      expect(stallNotices(t)).toHaveLength(0);
      const orphan2 = '33333333-3333-4333-8333-333333333333';
      writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', orphan2), 'session', { origin: 'subagent' });
      storeOf(t).register({ requestId: 'spawn-' + orphan2, conversationId: orphan2, delivery: 'queue', decision: '待首见' });
      vi.setSystemTime(Date.now() + MIN_AGE);
      expect(t.svc.sweepStalls()).toBe(0);
      expect(stallSeenOf(t).size).toBe(1);
    } finally { await t.dispose(); }
    expect(stallSeenOf(t).size).toBe(0);
  });
});
