// ============================================================
// 系统状态自查行单测：只注册 system_status（不提供 grep_history / read_history）
// 覆盖：runtime 版本戳 / assembly 注册面 + 行装载 + run_face / sessions 规模 /
// context 回放口径估算（v2 步伪行计入 / 压缩代边界 shadow）与 fail-loud / host 开卷告警
// 折叠 + 定时器 + 服务缺席省略。
// 数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import { makeSystemStatusRow } from '../src/system-status.ts';

const ROOT = path.join('sandbox', 'test-system-status-' + process.pid);
/** 本 agent 域（agents/<id>/） */
const AGENT_DIR = path.join(ROOT, 'agents', 'alpha');
const SELF = 'alpha';
const PEER = 'beta';
const CONV = 'alpha~beta';

interface ToolCall {
  conversationId?: string;
  agentId?: string;
  face?: string[];
}

interface ToolHandler {
  name: string;
  execute(args: Record<string, unknown>, call: ToolCall): Promise<unknown>;
}

/** tools 基座桩：只承载本行用到的 register 契约面 */
class StubTools extends Service {
  readonly tools = new Map<string, ToolHandler>();
  constructor(ctx: Context) {
    super(ctx, 'tools');
  }
  register(tool: ToolHandler) {
    if (this.tools.has(tool.name)) throw new Error('工具已注册: ' + tool.name);
    this.tools.set(tool.name, tool);
    return this.ctx.fiber.effect(() => {
      this.tools.set(tool.name, tool);
      return () => { this.tools.delete(tool.name); };
    }, 'tools.register(' + tool.name + ')');
  }
  list(): ToolHandler[] {
    return [...this.tools.values()];
  }
  async call(name: string, args: Record<string, unknown>, call: ToolCall) {
    const tool = this.tools.get(name);
    if (tool === undefined) throw new Error('工具未注册: ' + name);
    return tool.execute(args, call);
  }
}

/** 写一份会话账本（header + 行 + 可选概要） */
function writeConversation(
  dataRoot: string,
  agentId: string,
  conversationId: string,
  rows: Array<{ role: 'agent' | 'context'; agent_id: string; content: string }>,
  summary?: string,
): string {
  const dir = path.join(dataRoot, 'agents', agentId, 'sessions', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  const lines: string[] = [JSON.stringify({
    type: 'session-header', version: 1, createdAt: '2026-10-19T00:00:00.000Z',
    participants: conversationId.split('~'), kind: 'agent-pair',
  })];
  rows.forEach((row, i) => {
    lines.push(JSON.stringify({
      role: row.role, content: row.content, message_id: 'm' + (i + 1),
      timestamp: Date.parse('2026-10-19T00:00:0') + i + '.000Z', agent_id: row.agent_id, seq: i + 1,
    }));
  });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), lines.join('\n') + '\n', 'utf-8');
  if (summary !== undefined) fs.writeFileSync(path.join(dir, 'summary.md'), summary + '\n', 'utf-8');
  return dir;
}

/** 写一份 v2 会话账本（头行 version 2 + 事件行按落盘序编 seq） */
function writeV2Conversation(dataRoot: string, agentId: string, conversationId: string, rows: unknown[]): string {
  const dir = path.join(dataRoot, 'agents', agentId, 'sessions', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({
    type: 'session-header', version: 2, createdAt: '2026-12-29T10:00:00.000Z',
    participants: conversationId.split('~'), kind: 'agent-pair',
  })];
  let seq = 0;
  for (const row of rows) lines.push(JSON.stringify({ seq: ++seq, ...(row as Record<string, unknown>) }));
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), lines.join('\n') + '\n', 'utf-8');
  return dir;
}

let fibers: Fiber[] = [];
beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  writeConversation(ROOT, SELF, CONV, [
    { role: 'agent', agent_id: PEER, content: '请帮我查一下构建日志' },
    { role: 'context', agent_id: SELF, content: '机制材料：定时唤醒' },
    { role: 'agent', agent_id: SELF, content: '构建日志里有一条 timeout 错误，其余正常' },
  ], '# 概要\n本会话讨论了构建日志。');
  // 其他 agent 的账本（只读本域：本行不得读取）
  writeConversation(ROOT, PEER, 'beta~gamma', [
    { role: 'agent', agent_id: PEER, content: '这是别的 agent 的会话内容' },
  ]);
});
afterEach(async () => {
  for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
  fibers = [];
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function boot() {
  const ctx = new Context();
  const toolsFiber = ctx.plugin(class extends StubTools { constructor(c: Context) { super(c); } });
  await toolsFiber;
  const rowFiber = ctx.plugin(makeSystemStatusRow({ agentDir: AGENT_DIR, agentId: SELF, dataRoot: ROOT }));
  await rowFiber;
  fibers.push(toolsFiber, rowFiber);
  return { tools: (ctx as unknown as { tools: StubTools }).tools };
}

describe('system-status 行', () => {
  it('只注册 system_status（不含 grep_history / read_history）', async () => {
    const h = await boot();
    expect([...h.tools.tools.keys()]).toEqual(['system_status']);
  });

  it('all：runtime / assembly / sessions / context / host 五分区齐备；服务缺席项为 undefined', async () => {
    const h = await boot();
    const r = await h.tools.call('system_status', {}, { conversationId: CONV, agentId: SELF, face: ['system_status', 'read'] }) as {
      ok: boolean; output: {
        runtime: { pid: number; data_root: string; base_version: { shell: number | undefined; host: number | undefined }; memory: Record<string, number> };
        assembly: { tool_count: number; tools: string[]; rows: { count: number; loaded: string[] }; run_face: { count: number; tools: string[] } };
        count: number;
        context: { ledger_rows: number; estimated_tokens: { active: number; total: number } };
        host: { alerts: { open: number; items: unknown[] }; timers: { count: number }; mcp_servers: unknown; jobs: unknown };
      };
    };
    expect(r.ok).toBe(true);
    expect(r.output.runtime.pid).toBeGreaterThan(0);
    expect(r.output.runtime.memory.rss_mb).toBeGreaterThan(0);
    expect(r.output.runtime.data_root).toBe(path.resolve(ROOT));
    expect(r.output.runtime.base_version).toEqual({ shell: undefined, host: undefined }); // 无 profile = 戳缺席，不报错
    expect(r.output.assembly.tool_count).toBe(1);
    expect(r.output.assembly.tools).toEqual(['system_status']);
    expect(r.output.assembly.rows.loaded).toEqual([]); // 无 boot-graph 文件 = 空清单
    expect(r.output.assembly.run_face).toMatchObject({ count: 2, tools: ['system_status', 'read'] });
    expect(r.output.count).toBe(1); // 本 agent 只有 CONV 一个会话
    expect(r.output.context.ledger_rows).toBe(3);
    expect(r.output.context.estimated_tokens.active).toBeGreaterThan(0);
    expect(r.output.host.alerts).toEqual({ open: 0, by_severity: {}, by_origin: {}, recent_24h: { events: 0, by_origin: {}, by_provider: {} }, items: [] });
    expect(r.output.host.timers.count).toBe(0);
    expect(r.output.host.mcp_servers).toBeUndefined(); // mcp 行未装
    expect(r.output.host.jobs).toBeUndefined(); // jobs 行未装
  });

  it('runtime 分区：基座版本戳读 profile 首行；assembly 分区：boot-graph 行清单 + 装载失败透传 + 无 face 标注', async () => {
    fs.mkdirSync(path.join(ROOT, 'profile'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'profile', 'shell.yml'), '# ac-base-version: 17\nrows: []\n');
    fs.mkdirSync(path.join(ROOT, 'agents', SELF), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', SELF, 'boot-graph.json'), JSON.stringify({ at: '2026-12-26T00:00:00.000Z', rows: ['tools', 'system-status'] }));
    fs.writeFileSync(path.join(ROOT, 'agents', SELF, 'boot-progress.json'), JSON.stringify({ writtenAt: '2026-12-26T00:00:01.000Z', rows: 2, pluginLoadFailures: [{ id: 'x', error: 'boom' }] }));
    const h = await boot();
    const rt = await h.tools.call('system_status', { section: 'runtime' }, {}) as { output: { runtime: { base_version: { shell: number | undefined; host: number | undefined } } } };
    expect(rt.output.runtime.base_version.shell).toBe(17);
    expect(rt.output.runtime.base_version.host).toBeUndefined();
    const a = await h.tools.call('system_status', { section: 'assembly' }, {}) as {
      output: { assembly: { rows: { count: number; loaded: string[]; load_failures: unknown[]; boot_at: string }; run_face: { note: string } } };
    };
    expect(a.output.assembly.rows).toMatchObject({
      count: 2, loaded: ['tools', 'system-status'],
      load_failures: [{ id: 'x', error: 'boom' }],
      boot_at: '2026-12-26T00:00:01.000Z',
    });
    expect(a.output.assembly.run_face.note).toContain('call.face 缺席');
  });

  it('host 分区：告警账尾部折叠（resolved 闭卷 / repeat 不重复计 / 文案截断）+ 定时器整表统计', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    const rec = (event: string, alertId: string, extra: Record<string, unknown> = {}) => JSON.stringify({
      seq: 1, ts: 1, event, alertId, kind: 'run-error', subject: SELF, count: 1, firstAt: 1, lastAt: 1, level: 0, route: 'notify-only', ...extra,
    });
    fs.writeFileSync(path.join(ROOT, 'meta', 'alerts.jsonl'), [
      rec('raised', 'al-1', { origin: 'upstream', sig: 'ETIMEDOUT', severity: 'info', provider: 'deepseek', ts: Date.now() }),
      rec('repeat', 'al-1', { count: 2, lastAt: 1798257909895 }),
      rec('resolved', 'al-1', { reason: 'healthy' }),
      rec('raised', 'al-2', { detail: 'x'.repeat(300), origin: 'platform', sig: 'UNKNOWN', severity: 'warn', ts: Date.now() }),
      'not-json-line',
    ].join('\n') + '\n');
    fs.mkdirSync(path.join(ROOT, 'agents', SELF, 'entries'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', SELF, 'entries', 'timer.json'), JSON.stringify({
      version: 3,
      entries: [{ id: 't1', enabled: true, label: '每日巡检' }, { id: 't2', enabled: false, label: '停用项' }],
    }));
    const h = await boot();
    const r = await h.tools.call('system_status', { section: 'host' }, {}) as {
      output: { host: { alerts: { open: number; by_severity: Record<string, number>; by_origin: Record<string, number>; recent_24h: { events: number; by_origin: Record<string, number>; by_provider: Record<string, number> }; items: Array<Record<string, unknown>> }; timers: { count: number; enabled: number; items: Array<Record<string, unknown>> } } };
    };
    expect(r.output.host.alerts.open).toBe(1); // al-1 已闭卷，al-2 在卷
    expect(r.output.host.alerts.by_severity).toEqual({ warn: 1 });
    expect(r.output.host.alerts.by_origin).toEqual({ platform: 1 });
    expect(r.output.host.alerts.recent_24h.events).toBeGreaterThanOrEqual(2); // 今日 ts 的两条 raised/repeat
    expect(r.output.host.alerts.items).toHaveLength(1);
    expect(r.output.host.alerts.items[0]).toMatchObject({ kind: 'run-error', subject: SELF, severity: 'warn', origin: 'platform', sig: 'UNKNOWN' });
    expect(String(r.output.host.alerts.items[0].detail)).toHaveLength(160);
    expect(r.output.host.timers).toMatchObject({ count: 2, enabled: 1 });
    expect(r.output.host.timers.items[1]).toMatchObject({ id: 't2', enabled: false });
  });

  it('sessions 分区：会话规模（行数/字节/时间）；context 分区：估算与近似标注', async () => {
    const h = await boot();
    const s = await h.tools.call('system_status', { section: 'sessions' }, {}) as {
      output: { count: number; sessions: Array<{ conversation_id: string; ledger_lines: number; bytes: number }> };
    };
    expect(s.output.count).toBe(1);
    expect(s.output.sessions[0]).toMatchObject({ conversation_id: CONV, ledger_lines: 4 }); // header + 3 行
    expect(s.output.sessions[0].bytes).toBeGreaterThan(0);
    const c = await h.tools.call('system_status', { section: 'context' }, { conversationId: CONV, agentId: SELF }) as {
      output: { ledger_rows: number; estimated_tokens: { active: number; total: number; note: string } };
    };
    expect(c.output.ledger_rows).toBe(3);
    expect(c.output.estimated_tokens.active).toBe(c.output.estimated_tokens.total); // 无压缩代 = 全账本活跃
    expect(c.output.estimated_tokens.note).toContain('近似');
  });

  it('context 口径与归档触发同源：v2 步事件（含 tool-call-result）计入 active；压缩代边界前的行只进 total', async () => {
    const t0 = Date.parse('2026-12-29T10:00:00.000Z');
    const run = (id: string, base: number, fill: string, size: number): unknown[] => [
      { type: 'step/content', run: id, step: 0, text: '查', timestamp: base },
      { type: 'step/tool-call', run: id, step: 0, toolCallId: 'tc-' + id, name: 'read', arguments: '{}', timestamp: base },
      { type: 'step/tool-call-result', run: id, toolCallId: 'tc-' + id, result: { ok: true, output: fill.repeat(size) }, timestamp: base + 100 },
      { type: 'run-end', run: id, finish: 'completed', timestamp: base + 200 },
      { type: 'message', role: 'agent', content: '答', agent_id: SELF, message_id: 'm-' + id, timestamp: base + 200 },
    ];
    writeV2Conversation(ROOT, SELF, CONV, [
      ...run('r-old', t0 + 1000, 'x', 10000), // 旧代：大体积工具结果
      { type: 'compaction', run: 'c1', boundarySeq: 5, timestamp: t0 + 2000 }, // 边界盖过旧代 5 行
      ...run('r-new', t0 + 3000, 'y', 20000), // 新代：大体积工具结果
    ]);
    const h = await boot();
    const c = await h.tools.call('system_status', { section: 'context' }, { conversationId: CONV, agentId: SELF }) as {
      ok: boolean; output: { ledger_rows: number; estimated_tokens: { active: number; total: number } };
    };
    expect(c.ok).toBe(true);
    expect(c.output.ledger_rows).toBe(11);
    // 新代工具结果计入 active——只数发言的话这里只有几个 token
    expect(c.output.estimated_tokens.active).toBeGreaterThan(5000);
    // 旧代被边界 shadow：total − active ≈ 旧工具结果体量（'x'×10000 ≈ 3000）
    expect(c.output.estimated_tokens.total - c.output.estimated_tokens.active).toBeGreaterThan(2500);
    expect(c.output.estimated_tokens.active).toBeLessThan(c.output.estimated_tokens.total);
  });

  it('context 无会话上下文 / 越域键 → fail-loud（不静默）', async () => {
    const h = await boot();
    const none = await h.tools.call('system_status', { section: 'context' }, {}) as { ok: boolean; error: string };
    expect(none.ok).toBe(false);
    expect(none.error).toMatch(/缺少会话上下文/);
    const escape = await h.tools.call('system_status', { section: 'context', conversation_id: '../../beta' }, { agentId: SELF }) as { ok: boolean; error: string };
    expect(escape.ok).toBe(false);
    expect(escape.error).toMatch(/会话键非法/);
    const foreign = await h.tools.call('system_status', { section: 'context', conversation_id: 'beta~gamma' }, { agentId: SELF }) as { ok: boolean; error: string };
    expect(foreign.ok).toBe(false); // 别的 agent 的会话不在本域账本
    expect(foreign.error).toMatch(/本 agent 账本无该会话/);
  });
});
