// ============================================================
// cr-1381 B：spawnOp 同壳改道 → cr-1396 E2 单形态（铸子路径退役）——短任务 = 本壳内 uuid 会话
// 真树：tools/llm/mock-provider/agent-loop/ledger/durable-interaction/
//       conversation/subagent（spawnOp 需要 conv.deliver + ledger.openDelegation）
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { makeLedgerRow, readLedger } from 'ac-ledger';
import { makeEnvelope } from 'ac-envelope-core';
import * as durableInteractionRow from 'ac-durable-interaction';
import { makeConversationRow } from 'ac-shell-conversation';
import { writeAgentConfig } from 'ac-agents-core';
import { makeSubagentRow } from '../src/service.ts';
import * as permissionGateRow from 'ac-permission-gate';
import * as askQuestionsRow from 'ac-ask-questions';
import * as convSettingsRow from 'ac-conv-settings';
import * as runCodeRow from 'ac-run-code';

const ROOT = path.join('sandbox', 'test-inprocess-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
const SHELL_ROWS = ['fs-tools', 'fs-search', 'shell-tools', 'subagent', 'run-code', 'math', 'ask-probe-row', 'ask-questions']
  .map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
/** submit 能力行（cr-2012 投递载体补授予用例：缺省树不装——既有用例的快照清单断言不含它） */
const SUBMIT_ROW = { id: 'submit', tree: 'shell' as const, zone: 'capability' as const };

function seedAgent(agentId: string, extra: Record<string, unknown> = {}): void {
  writeAgentConfig(ROOT, { id: agentId, model: 'mock-1', ...extra } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
}

const childrenDir = (id = 'papa') => path.join(ROOT, 'agents', id, 'children');
const sessionsDir = (id = 'papa') => path.join(ROOT, 'agents', id, 'sessions');
const delegationsDir = (id = 'papa') => path.join(ROOT, 'agents', id, 'delegations');

interface Tree { ctx: Context; fibers: Fiber[]; sub: any; conv: any; gateResolve: () => void }

async function bootTree(agentId = 'papa', gate?: Promise<void>, withGate = false, withSubmitRow = false): Promise<Tree> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow] as Array<unknown>) fibers.push(ctx.plugin(row as never, undefined as never));
  // conv-settings 行（cr-1393：spawnInProcess 经 effective() 读发起会话 approval）
  fibers.push(ctx.plugin(convSettingsRow as never, { root: ROOT } as never));
  if (withGate) {
    // F1 端到端：权限门 + run_code（子调用桥接）
    fibers.push(ctx.plugin(permissionGateRow as never, undefined as never));
    fibers.push(ctx.plugin(runCodeRow as never, undefined as never));
    fibers.push(ctx.plugin(askQuestionsRow as never, undefined as never));
  }
  fibers.push(ctx.plugin({
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      c.llm.register('mock', () => ({
        stream: async function* (input: { messages: Array<{ role: string; content: string }>; tools?: Array<{ function?: { name?: string } }> }) {
          // 同壳任务里父自己发的任务经 viewer 投影是 assistant（自己=assistant）——
          // 取最后一条不管 role，才拿得到任务文本
          const last = input.messages.at(-1);
          if (gate !== undefined) await gate; // 慢 mock：首流挂起（制造「在跑」窗口——cr-1390 F3 测试）
          // F1 工具驱动模式（withGate 树）：上一条不是 tool 结果 → 发 ask_probe 调用；是 → 终稿
          const wantAsk = withGate && typeof last?.content === 'string' && last.content.includes('F6 代答');
          if (wantAsk && last?.role !== 'tool') {
            yield { delta: '', toolCalls: [{ index: 0, id: 'tc-ask', name: 'ask_questions', argumentsDelta: JSON.stringify({ questions: [{ question: 'F6 选一个', options: ['A', 'B'] }] }) }] } as never;
            yield { delta: '', stopReason: 'tool_calls', usage: { prompt: 1, completion: 1 } } as never;
            return;
          }
          if (withGate && last?.role !== 'tool') {
            const viaRunCode = (input.tools ?? []).some((x) => (x as { function?: { name?: string } }).function?.name === 'run_code');
            yield { delta: '', toolCalls: viaRunCode
              ? [{ index: 0, id: 'tc-rc', name: 'run_code', argumentsDelta: JSON.stringify({ code: "const r = await tools.ask_probe({}); return { r: r.ok };" }) }]
              : [{ index: 0, id: 'tc-probe', name: 'ask_probe', argumentsDelta: '{}' }] } as never;
            yield { delta: '', stopReason: 'tool_calls', usage: { prompt: 1, completion: 1 } } as never;
            return;
          }
          // 回显任务首行（cr-1963 起首信正文 = 任务书块 / 提示块 + task + 回传约定，多行——只认首行）
          yield { delta: '[子执行 ' + String(last?.content ?? '').split('\n')[0] + ']' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-1'] });
    },
  } as never, undefined as never));
  fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId })));
  fibers.push(ctx.plugin(durableInteractionRow as never, { root: path.join(ROOT, 'agents', agentId) } as never));
  if (withGate) {
    // 需审批的探针工具（risk 恒 ask——模拟 write 绝对路径 / pwsh）
    fibers.push(ctx.plugin({
      name: 'ask-probe-row', inject: ['tools'],
      apply(c: Context) {
        c.tools.register({
          name: 'ask_probe', needPermission: true, description: '需审批探针',
          parameters: { type: 'object', properties: {} },
          async execute() { return { ok: true, output: { executed: true } }; },
        });
      },
    } as never, undefined as never));
  }
  if (withSubmitRow) {
    // cr-2012：submit 载体（可见性与 ac-submit 同源：读会话身份）——真面断言（toolDefs）需要注册面有它
    fibers.push(ctx.plugin({
      name: 'submit-row', inject: ['tools'],
      apply(c: Context) {
        c.tools.register({
          name: 'submit', discover: (f) => f.sessionOrigin === 'task' || f.sessionOrigin === 'subagent', description: '显式提交',
          parameters: { type: 'object', properties: { result: { type: 'string' } } },
          execute: (args) => ({ ok: true, submit: { result: String(args.result ?? ''), status: 'completed' } }),
        });
      },
    } as never, undefined as never));
  }
  // 行 id → 工具名词汇（cr-1965：conversation 与 subagent 两行同一回调——spawn tools 工具名词形的父面判据同源）
  const rowToolFace = (): Record<string, string[]> => ({ 'fs-tools': ['read', 'write'], 'shell-tools': ['pwsh'], math: ['math'], 'ask-probe-row': ['ask_probe'], 'ask-questions': ['ask_questions'], 'run-code': ['run_code'], subagent: ['spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent'], ...(withSubmitRow ? { submit: ['submit'] } : {}) });
  fibers.push(ctx.plugin(makeConversationRow({
    dataRoot: ROOT, agentId,
    rowToolFace,
  })));
  fibers.push(ctx.plugin(makeSubagentRow({
    dataRoot: ROOT, agentId, catalogFile: CATALOG, shellRows: withSubmitRow ? [...SHELL_ROWS, SUBMIT_ROW] : SHELL_ROWS, rowToolFace,
  })));
  for (const f of fibers) await f;
  let gateResolve: () => void = () => {};
  if (gate === undefined) {
    // 无闸门：gateResolve 空操作（dispose 时调用无害）
  }
  return { ctx, fibers, sub: ctx.get('subagents', false), conv: ctx.get('conversation', false), gateResolve: () => gateResolve() };
}

/** 慢 mock 树：首流挂起直到 gateResolve()（F3「在跑」窗口） */
async function bootTreeWithGate(): Promise<Tree & { gateResolve: () => void }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const t = await bootTree('papa', gate);
  t.gateResolve = release;
  return t as Tree & { gateResolve: () => void };
}

async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
}

async function dispose(t: Tree): Promise<void> {
  for (const f of [...t.fibers].reverse()) { if (f.uid !== null) await f.dispose(); }
}

beforeEach(() => { fs.mkdirSync(path.join(ROOT, 'agents', 'papa'), { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('cr-1381 B spawnOp 同壳改道', () => {
  it('flag on：uuid 会话跑完、无 children/、无子进程；快照与委派账本齐备', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '读三个文件并总结', name: '子任务A' });
      const id = out.childId as string;
      expect(id).toMatch(/^[0-9a-f-]{36}$/); // uuid 形态（不铸 sub- 身份）
      // 无 children 域（不起身份、不起进程）
      expect(fs.existsSync(childrenDir())).toBe(false);
      // 快照：origin=subagent + name
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), id, 'session.json'), 'utf-8'));
      expect(snap.origin).toBe('subagent');
      expect(snap.name).toBe('子任务A');
      // 委派方账本：我发出了这个任务
      const deleg = readLedger(path.join(delegationsDir(), id)).rows;
      expect(deleg.map((r) => r.requestId)).toEqual(['deleg-' + id]);
      // 被委派方账本：run 真跑了（入站 + 终稿）——async spawn 立即返回，等收束行落盘
      const hasFinal = (): boolean => readLedger(path.join(sessionsDir(), id)).rows
        .some((r) => typeof r.run === 'string' && typeof r.content === 'string' && r.content.includes('[子执行'));
      await waitFor(hasFinal);
      const run = readLedger(path.join(sessionsDir(), id)).rows;
      expect(run.some((r) => typeof r.content === 'string' && r.content.includes('读三个文件并总结'))).toBe(true);
      expect(hasFinal()).toBe(true);
      // 两域 seq 各自从 1 起、独立
      expect(deleg.map((r) => r.seq)).toEqual([1]);
      expect(run[0]!.seq).toBe(1);
    } finally { await dispose(t); }
  }, 30_000);

  it('flag on + waitMs：同步拿终稿（await 面经同壳会话路径）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '同步任务', waitMs: 20_000 });
      expect(out.reply?.text).toContain('[子执行 同步任务]');
    } finally { await dispose(t); }
  }, 40_000);

  it('flag on：工具面经 filterSpawnTools 过滤（run-code 恒拒、父无权亦拒；subagent 行可派——cr-1969 递归归闸）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: 'x', tools: ['fs-tools', 'subagent', 'run-code', 'nope-row'] });
      expect(out.filtered).toEqual(expect.arrayContaining(['run-code', 'nope-row']));
      expect(out.filtered).not.toContain('subagent');
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      expect(snap.tools).toContain('fs-tools');
      expect(snap.tools).toContain('subagent');
      expect(snap.tools).not.toContain('run-code');
    } finally { await dispose(t); }
  }, 30_000);
});

describe('cr-1382 C 工具面对齐 uuid', () => {
  it('send 四模式 + await + status：async 立返 / sync 拿终稿 / status 有 settled_runs', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '初始任务' });
      const id = out.childId as string;
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.some((r) => typeof r.run === 'string'));
      const baseline = readLedger(path.join(sessionsDir(), id)).rows.filter((r) => typeof r.run === 'string').length;
      // async：立返
      const a = await t.sub.sendOp(id, '再来一轮', 'async');
      expect(a.delivered).toBe(true);
      expect(a.reply).toBeUndefined();
      // sync：拿到本轮终稿
      const s = await t.sub.sendOp(id, '同步一轮', 'sync', 20_000);
      expect(s.delivered).toBe(true);
      expect(s.reply?.text).toBeTruthy();
      // 终稿数增长（baseline → 至少 +1）
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.filter((r) => typeof r.run === 'string').length > baseline);
      const status = await t.sub.awaitOp(id, 0);
      expect(t.sub.ownsChild(id)).toBe(true);
      expect(status === null || 'text' in status).toBe(true);
    } finally { await dispose(t); }
  }, 60_000);

  it('steer / next-run 映射 lane：投递不抛、账本有记录', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '底任务' });
      const id = out.childId as string;
      const st = await t.sub.sendOp(id, '插一句', 'steer');
      expect(st.delivered).toBe(true);
      const nr = await t.sub.sendOp(id, '下一轮', 'next-run');
      expect(nr.delivered).toBe(true);
      // steer：活跃 run 的下一步注入（底任务若已收束则落空转投 — 两种都算投递成功）
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.length > 0, 8000);
      // next-run：排队到下一轮（lane='next-turn'）——投递成功即达语义，不要求本轮被消费
      expect(nr.delivered).toBe(true);
    } finally { await dispose(t); }
  }, 60_000);

  it('stop：conv.interrupt(uuid) 只停本任务（父的 1v1 会话不受影响）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '会被打断的任务' });
      const id = out.childId as string;
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.length > 0);
      const r = await t.sub.stopOp(id);
      expect(r.stopped).toBe(true); // interrupt 对该门有活跃 run 或有门即 true
    } finally { await dispose(t); }
  }, 40_000);

  it('delete：两域都写 archived.json，清单隐去，ownsChild 维持（迟到回信防线）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '会被收割的任务' });
      const id = out.childId as string;
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.length > 0);
      expect(t.sub.listOp().some((e: { childId: string }) => e.childId === id)).toBe(true);
      const d = await t.sub.deleteOp(id);
      expect(d.deleted).toBe(true);
      expect(fs.existsSync(path.join(delegationsDir(), id, 'archived.json'))).toBe(true);
      expect(fs.existsSync(path.join(sessionsDir(), id, 'archived.json'))).toBe(true);
      expect(t.sub.listOp().some((e: { childId: string }) => e.childId === id)).toBe(false);
      expect(t.sub.listSessions().some((e: { id: string }) => e.id === id)).toBe(false);
      expect(t.sub.ownsChild(id)).toBe(true);
    } finally { await dispose(t); }
  }, 40_000);

  it('listOp origin 负结果缓存（cr-1772）：存量铸子无 origin 不重复盘读；origin.json 出现后下一次 list 反映', async () => {
    seedAgent('papa');
    // 存量铸子（cr-1396 E2 前的 sub- 词形）：物化域在场、无 origin.json——listOp 全量面
    // 每次都对其回落三级盘读（子域全部单元文件 + config.json + inbox 扫）
    const legacyId = 'sub-legacy1';
    const legacyDir = path.join(childrenDir(), legacyId);
    fs.mkdirSync(legacyDir, { recursive: true });
    const t = await bootTree();
    try {
      const pick = () => t.sub.listOp().find((e: { childId: string }) => e.childId === legacyId);
      expect(pick()).toMatchObject({ childId: legacyId, status: 'exited' });
      expect(pick()?.originConversation).toBeUndefined();
      // 懒回填形态（noteOrigin 写 origin.json）：指纹变 → 负缓存失效、下一次 list 带发起会话键
      const originFile = path.join(legacyDir, 'origin.json');
      fs.writeFileSync(originFile, JSON.stringify({ originConversation: 'papa~user' }), 'utf-8');
      fs.utimesSync(originFile, new Date(), new Date(Date.now() + 2000)); // 显式拨 mtime：同毫秒撞指纹的防线
      expect(pick()).toMatchObject({ childId: legacyId, originConversation: 'papa~user' });
    } finally { await dispose(t); }
  }, 40_000);

  it('listSessions：委派域即「我发起的」（cr-1969 单向——served 分向随 target 退役），task 文本取委派首行', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '清单可见性任务' });
      const id = out.childId as string;
      await waitFor(() => fs.existsSync(path.join(delegationsDir(), id, 'messages.jsonl')));
      const hit = t.sub.listSessions().find((e: { id: string }) => e.id === id);
      expect(hit).toMatchObject({ kind: 'task', direction: 'initiated' });
      expect(hit.task).toContain('清单可见性任务');
    } finally { await dispose(t); }
  }, 40_000);
});
describe('cr-1387 E1 / cr-1396 E2：单形态（铸子退役后唯一路径）', () => {
  it('缺省即同壳（E1 切默认）：无 settings 无 env → 不起子进程', async () => {
    seedAgent('papa');
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '缺省路径' });
      expect(fs.existsSync(childrenDir())).toBe(false);
      expect(fs.existsSync(path.join(sessionsDir(), out.childId as string, 'session.json'))).toBe(true);
    } finally { await dispose(t); }
  }, 30_000);
});

describe('cr-1390 F2：spawn 过滤后空集 = 纯推理子 Agent（不得回落全部工具）', () => {
  it('tools 全被过滤 → 子 run 的工具面为空，不是父的全集', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      // 不存在的行 id 全被拒（cr-1969 后 subagent 行可派，不能再当恒拒词用）
      const out = await t.sub.spawnOp({ task: '纯推理任务', tools: ['nope-row', 'run-code'] });
      expect(out.filtered).toEqual(expect.arrayContaining(['nope-row', 'run-code']));
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      expect(snap.tools).toEqual([]); // 盘面：空数组落盘（不是缺席）
      await waitFor(() => readLedger(path.join(sessionsDir(), out.childId as string)).rows.some((r) => typeof r.run === 'string'), 8000);
      // 纯推理 run：journal 无 tool-call（步级行经 readJournal 读——messages.jsonl 只物化发言/判别行）
      const { readJournal } = await import('ac-ledger');
      const journal = readJournal(path.join(sessionsDir(), out.childId as string)) as Array<{ type?: string }>;
      expect(journal.some((l) => l.type === 'tool-call')).toBe(false);
    } finally { await dispose(t); }
  }, 30_000);
});

describe('cr-1390 F3：同壳任务状态快照', () => {
  it('收束后 status = idle（不是 exited）、settled_runs ≥ 1、进度非零', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '状态观测任务', waitMs: 20_000 });
      expect(out.reply).toBeDefined();
      const brief = t.sub.childBriefOf(out.childId as string) as { state: string; settled_runs: number; progress?: { steps: number; total_tokens: number } };
      expect(brief.state).toBe('idle');
      expect(brief.settled_runs).toBeGreaterThanOrEqual(1);
      expect(brief.progress?.steps ?? 0).toBeGreaterThanOrEqual(1);
      expect(brief.progress?.total_tokens ?? 0).toBeGreaterThan(0);
    } finally { await dispose(t); }
  }, 40_000);

  it('在跑时 status = running（收束前观测）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTreeWithGate();
    try {
      const out = await t.sub.spawnOp({ task: '慢任务' });
      await waitFor(() => { try { return t.sub.childBriefOf(out.childId as string).state === 'running'; } catch { return false; } }, 5000);
      const brief = t.sub.childBriefOf(out.childId as string) as { state: string; hint: string };
      expect(brief.state).toBe('running');
      expect(brief.hint).not.toContain('重拉子壳'); // 同壳任务无子壳——引导不得指向错误操作
    } finally { t.gateResolve(); await dispose(t); }
  }, 40_000);
});

describe('cr-1390 F1：无人子任务里需审批工具 fail-closed', () => {
  it('同壳子任务（origin=subagent）的 ask 工具调用 → permission-gate veto「无人类参与」，不执行', async () => {
    seedAgent('papa', { rows: ['ask-probe-row'], settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true);
    try {
      const out = await t.sub.spawnOp({ task: '调 ask_probe', waitMs: 20_000 });
      expect(out.reply).toBeDefined();
      const rows = readLedger(path.join(sessionsDir(), out.childId as string)).rows as unknown as Array<Record<string, unknown>>;
      // v2 账本：工具结果内联在 step/tool-call 行（subcall 结果补行另算）
      const all = JSON.stringify(rows);
      expect(rows.some((r) => r.type === 'step/tool-call')).toBe(true); // 确实调了
      expect(all).toContain('无人类参与');
      expect(all).toContain('fail-closed');
      expect(all).not.toContain('executed'); // 工具体未执行
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1390 F1（tc-programmatic 路径）：run_code 子调用同样 fail-closed', () => {
  it('mock 发 run_code 调用 → 子调用 ask_probe → 门 veto（origin 经桥接透传）', async () => {
    seedAgent('papa', { rows: ['run-code', 'ask-probe-row'], 'tool-mode': 'tc-programmatic', settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true);
    try {
      const out = await t.sub.spawnOp({ task: '经 run_code 调 ask_probe', waitMs: 20_000 });
      expect(out.reply).toBeDefined();
      const rows = readLedger(path.join(sessionsDir(), out.childId as string)).rows as unknown as Array<Record<string, unknown>>;
      const all = JSON.stringify(rows);
      // run_code 子调用的 veto 文案进 run_code 结果（denied 清单）
      expect(all).toContain('无人类参与');
      expect(all).not.toContain('"executed":true');
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1391 F5/F6：同壳任务的 await 查询语义与代答', () => {
  it('F5：已收束任务 await(0) 直接返回最新终稿（不再 pending）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: 'F5 查询语义', waitMs: 20_000 });
      const first = out.reply?.text;
      expect(first).toBeTruthy();
      // 再次 await(0)：应返回同一终稿，而非 pending
      const r = await t.sub.awaitOp(out.childId as string, 0);
      expect(r).not.toBeNull();
      expect((r as { text?: string }).text).toBe(first);
    } finally { await dispose(t); }
  }, 40_000);

  it('F6：子任务 ask_questions → run 收束（state=idle 带待答提问载荷），父 answer 后唤起新 run 续跑', async () => {
    seedAgent('papa', { rows: ['ask-questions'], settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true); // withGate 树才发 tool_calls
    try {
      const out = await t.sub.spawnOp({ task: 'F6 代答' });
      const id = out.childId as string;
      const agentRows = (): number => readLedger(path.join(sessionsDir(), id)).rows.filter((r) => typeof r.run === 'string' && r.role === 'agent').length;
      // 子提问后 run 即收束（cr-1610：无 asking 态）——idle + 待答提问载荷
      await waitFor(() => { try { return (t.sub.childBriefOf(id) as { interaction_id?: string }).interaction_id !== undefined; } catch { return false; } }, 8000);
      const brief = t.sub.childBriefOf(id) as { state: string; interaction_id?: string; questions?: Array<{ question: string; options: string[] }> };
      expect(brief.state).toBe('idle');
      expect(brief.interaction_id).toBeTruthy();
      const before = agentRows();
      expect(before).toBeGreaterThan(0); // 首 run 终稿已落（收束，非挂起）
      const ans = await t.sub.answerOp(id, brief.questions!.map((q) => q.options[0] ?? ''), brief.interaction_id);
      expect(ans.status).toBe('answered');
      // 回答到达 → late-reply 唤醒新 run → 续跑收束（终稿数增长）
      await waitFor(() => agentRows() > before, 10000);
    } finally { await dispose(t); }
  }, 60_000);
});

describe('cr-1393 审批继承：子任务对齐发起会话', () => {
  it('快照落 approval（发起会话 ask → 子快照 ask）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    // 发起会话的 conv-settings 预置 approval=deny
    fs.mkdirSync(path.join(ROOT, 'meta', 'conv-settings'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'conv-settings', 'user~papa.json'), JSON.stringify({ approval: 'deny' }));
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '审批继承', replyConversation: 'user~papa' });
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      expect(snap.approval).toBe('deny');
      // cr-1846：发起会话键随快照落盘（此前只在内存 originCache——壳换代 / 宿主盘读拿不到），
      // listOp 会话域过滤跨重启可用
      expect(snap.replyConversation).toBe('user~papa');
      expect(t.sub.listOp('user~papa').map((e: { childId: string }) => e.childId)).toContain(out.childId);
      expect(t.sub.listOp('user~other')).toEqual([]);
    } finally { await dispose(t); }
  }, 30_000);

  // cr-1846：同壳任务 run 起 / 收束 → subagents/updated 帧（started / settled）——
  // 此前只有 spawn / stop / delete 发帧，收束后前端投影的 running 徽章滞留到
  // 下一次无关刷新（会话头 chip 的运行 / 终态拆分、运行跟踪面板同受影响）
  it('同壳任务 run 起收束发 subagents/updated（spawned → started → settled）；用户会话的 run 不发', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const actions: Array<[string, string, string]> = []; // [id, action, displayStatus]
      t.ctx.on('subagents/updated', (info: { id: string; displayStatus: string }, action: string) => {
        actions.push([info.id, action, info.displayStatus]);
      });
      const out = await t.sub.spawnOp({ task: '跑完即收束', replyConversation: 'user~papa', waitMs: 20_000 });
      const id = out.childId as string;
      expect(out.reply).toBeDefined();
      await waitFor(() => actions.some(([i, a]) => i === id && a === 'settled'));
      const mine = actions.filter(([i]) => i === id);
      expect(mine.map(([, a]) => a)).toEqual(['spawned', 'started', 'settled']);
      expect(mine.at(-1)![2]).toBe('done');
      expect(actions.filter(([i]) => i !== id)).toEqual([]); // 发起会话自身的 run（若有）不发
    } finally { await dispose(t); }
  }, 30_000);

  it('发起会话未设 approval → 快照无 approval 字段（按 Agent 层裁决）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '无审批设置' });
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      expect(snap.approval).toBeUndefined();
    } finally { await dispose(t); }
  }, 30_000);
});

describe('cr-1393 gate 消费快照：发起会话 deny 压过 Agent 层 allow', () => {
  it('Agent 层 onAsk=allow + 发起会话 approval=deny → 子任务 ask 工具被 veto', async () => {
    seedAgent('papa', { rows: ['ask-probe-row'], settings: { subagent: { inProcess: true } } });
    // Agent 层预授权 allow（运营者「有人会话免弹卡」的本意）
    const aDir = path.join(ROOT, 'agents', 'papa');
    fs.mkdirSync(aDir, { recursive: true });
    fs.writeFileSync(path.join(aDir, 'permission-gate.json'), JSON.stringify({ onAsk: 'allow' }));
    // 发起会话 deny
    fs.mkdirSync(path.join(ROOT, 'meta', 'conv-settings'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'conv-settings', 'user~papa.json'), JSON.stringify({ approval: 'deny' }));
    const t = await bootTree('papa', undefined, true);
    // agents.settingsOf 替身：返回 Agent 层 allow
    t.ctx.provide('agents', { settingsOf: (_id: string, name?: string) => name === 'permission-gate' ? { onAsk: 'allow' } : undefined });
    try {
      const out = await t.sub.spawnOp({ task: '调 ask_probe', replyConversation: 'user~papa', waitMs: 20_000 });
      expect(out.reply).toBeDefined();
      const rows = readLedger(path.join(sessionsDir(), out.childId as string)).rows as unknown as Array<Record<string, unknown>>;
      const all = JSON.stringify(rows);
      expect(all).toContain('审批请求被设置拒绝——裁决层：发起会话 approval（快照）'); // 快照层 veto，压过 Agent 层 allow
      expect(all).not.toContain('executed');
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1394 审批继承收紧：未设 = fail-closed', () => {
  it('Agent 层 allow + 发起会话未设 approval → 子任务 ask 工具 veto（不再继承 Agent 层预授权）', async () => {
    seedAgent('papa', { rows: ['ask-probe-row'], settings: { subagent: { inProcess: true } } });
    const aDir = path.join(ROOT, 'agents', 'papa');
    fs.mkdirSync(aDir, { recursive: true });
    fs.writeFileSync(path.join(aDir, 'permission-gate.json'), JSON.stringify({ onAsk: 'allow' }));
    // 发起会话**不设** approval
    const t = await bootTree('papa', undefined, true);
    t.ctx.provide('agents', { settingsOf: (_id: string, name?: string) => name === 'permission-gate' ? { onAsk: 'allow' } : undefined });
    try {
      const out = await t.sub.spawnOp({ task: '调 ask_probe', replyConversation: 'user~papa', waitMs: 20_000 });
      expect(out.reply).toBeDefined();
      const all = JSON.stringify(readLedger(path.join(sessionsDir(), out.childId as string)).rows);
      expect(all).toContain('无人类参与'); // 无人桶 D7 fail-closed
      expect(all).not.toContain('executed');
    } finally { await dispose(t); }
  }, 40_000);

  it('发起会话显式 allow → 子任务继承放行（正路径不变）', async () => {
    seedAgent('papa', { rows: ['ask-probe-row'], settings: { subagent: { inProcess: true } } });
    fs.mkdirSync(path.join(ROOT, 'meta', 'conv-settings'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'conv-settings', 'user~papa.json'), JSON.stringify({ approval: 'allow' }));
    const t = await bootTree('papa', undefined, true);
    try {
      const out = await t.sub.spawnOp({ task: '调 ask_probe', replyConversation: 'user~papa', waitMs: 20_000 });
      const all = JSON.stringify(readLedger(path.join(sessionsDir(), out.childId as string)).rows);
      expect(all).toContain('executed'); // 显式 allow → 放行
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1918/cr-1932 显式提交：任务会话按会话身份派生投递契约 + 回执带提交态', () => {
  it('spawn 快照只写会话身份 origin=subagent（cr-1932：投递契约由 driveRun 按身份派生，快照不再携带 submit flag）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '快照声明', waitMs: 20_000 });
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      expect(snap).not.toHaveProperty('submit');
      expect(snap).not.toHaveProperty('deliverable'); // 身份可派生的会话不需要会话级契约键
      expect(snap.origin).toBe('subagent');
    } finally { await dispose(t); }
  }, 40_000);

  it('自然收束（测试树无 submit 工具）→ 回执 submitted=false + delivery=carrier-absent（cr-1945：载体缺席如实说，不读成「未调 submit」）；await 面同款', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '未提交收束', waitMs: 20_000 });
      expect(out.reply?.text).toContain('[子执行 未提交收束]');
      expect(out.reply?.submitted).toBe(false);
      expect(out.reply?.delivery).toBe('carrier-absent'); // 子会话按身份派生契约、面里无载体——loop 标缺席
      const again = await t.sub.awaitOp(out.childId as string, 0);
      expect(again).toMatchObject({ submitted: false, delivery: 'carrier-absent', text: out.reply?.text });
    } finally { await dispose(t); }
  }, 40_000);

  it('run-end 行带 submission → 回执 submitted=true + status/artifacts 随行（盘读：跨重启同源）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '提交收束', waitMs: 20_000 });
      const id = out.childId as string;
      // 追加一轮「已提交」收束：终稿行 + run-end 行（submission + deliverable 回声）——与 writer.settle 同形
      //（真身链：有提交必有契约回声，cr-1931；五态判读契约缺席 = none）
      const dir = path.join(sessionsDir(), id);
      const seq = Math.max(...readLedger(dir).rows.map((r) => Number(r.seq ?? 0))) + 1;
      const run = 'run-submit-' + Date.now();
      fs.appendFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'message', role: 'agent', content: '受阻：缺凭据', agent_id: 'papa', requestId: 'reply-x', uuid: id, run, timestamp: Date.now(), seq }),
        JSON.stringify({ type: 'run-end', run, finish: 'completed', deliverable: { kind: 'result', via: 'submit' }, submission: { result: '受阻：缺凭据', status: 'blocked', artifacts: ['sandbox/out.md'] }, timestamp: Date.now(), seq: seq + 1 }),
      ].join('\n') + '\n');
      const r = await t.sub.awaitOp(id, 0);
      expect(r).toMatchObject({ submitted: true, delivery: 'blocked', status: 'blocked', artifacts: ['sandbox/out.md'], text: '受阻：缺凭据' });
      // 非法 submission（脏值）当缺席——不猜
      fs.appendFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ type: 'run-end', run: 'run-dirty', finish: 'completed', submission: 'garbage', timestamp: Date.now(), seq: seq + 2 }) + '\n');
      const r2 = await t.sub.awaitOp(id, 0);
      expect(r2?.submitted).toBe(true); // 终稿行未变，仍是上一轮已提交的
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1920 继承路径：工具面物化 + 工具模式随父 + 错位参数纠错', () => {
  it('不传 tools：快照 tools = 父能力行集原样（run-code 保留；subagent 保留——cr-1969 递归归闸）、toolMode 固化为父生效模式（tc-base）', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '继承面', waitMs: 20_000 });
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), out.childId as string, 'session.json'), 'utf-8'));
      const rows = snap.tools as string[];
      expect(rows).toContain('run-code');
      expect(rows).toContain('fs-tools');
      expect(rows).toContain('subagent'); // cr-1969：子面可见 spawn_subagent，递归由 maxDepth 闸治理
      expect(snap.toolMode).toBe('tc-base'); // 父未设 → 缺省档
      expect(out.reply).toMatchObject({ submitted: false, delivery: 'carrier-absent' }); // 测试树无 submit 工具——退回隐式终稿，如实标载体缺席
      // 子 run 投影源：subagent 行工具进子的 LLM 面（到底即拒——闸在 spawn 入口）
      const childFace = t.conv.toolFaceOf(out.childId as string)!;
      expect(childFace).toEqual(expect.arrayContaining(['spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent']));
      expect(rows.every((id) => !['logger-console', 'config', 'ledger'].includes(id))).toBe(true); // 骨架行不进快照
    } finally { await dispose(t); }
  }, 40_000);

  it('父 tc-programmatic（Agent 档）→ 子 tc-programmatic：快照固化父模式；run_code 进子请求面且 SDK 投影按继承清单收窄', async () => {
    // withGate 树装了 run-code 行（无 gate 树不装——入口集空会回退常规面）
    seedAgent('papa', { toolMode: 'tc-programmatic', settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true);
    try {
      // 真路径：spawn 不传 tools → 快照 toolMode 随父（effectiveToolMode 口径）
      const spawned = await t.sub.spawnOp({ task: '继承模式', waitMs: 20_000 });
      const ssnap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), spawned.childId as string, 'session.json'), 'utf-8'));
      expect(ssnap.toolMode).toBe('tc-programmatic');
      expect(ssnap.tools).toContain('run-code');
      expect(ssnap.tools).toContain('subagent'); // cr-1969：继承面含 subagent 行（SDK 投影按继承清单收窄到子调用面）
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a192000000001';
      // 直接验合成面：会话快照 + effectiveConfigOf → LLM 面与 run_code 投影源
      t.conv.writeSessionSnapshot(TASK, { origin: 'subagent', tools: ['fs-tools', 'run-code', 'shell-tools'], toolMode: 'tc-programmatic' });
      // 合成面：快照 → effectiveConfigOf → 工具面。本树不装真 run-code 行（注册面无 run_code），
      // 模式收窄（入口集 → 只留 run_code）由 ac-agents narrowToolsByMode 单测覆盖；此处验
      // 它的两项输入：生效 toolMode 与 SDK 投影源 toolFaceOf（run_code 子调用按它收窄——
      // 本树快照手写不含 subagent 行，面自然无它）
      const cfg = t.conv.effectiveConfigOf({ id: 'papa', model: 'mock-1' } as never, TASK);
      expect(cfg.toolMode).toBe('tc-programmatic');
      expect(cfg.rows).toContain('run-code');
      expect(cfg.rows).not.toContain('submit'); // cr-1932：快照 flag 并入 rows 的隐式拼法退役
      const face = t.conv.toolFaceOf(TASK)!;
      expect(face).toEqual(expect.arrayContaining(['read', 'write', 'run_code', 'pwsh']));
      expect(face).not.toContain('subagent');
    } finally { await dispose(t); }
  }, 20_000);

  it('cr-1965 拆分后 spawn_subagent 面无 mode / timeout_s（错位参数在结构上消失——不再需要回执纠错）；注册面四件', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const names = t.ctx.tools.list().map((x) => x.name);
      expect(names).toEqual(expect.arrayContaining(['spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent']));
      expect(names).not.toContain('subagent');
      const tool = t.ctx.tools.list().find((x) => x.name === 'spawn_subagent')!;
      const props = Object.keys((tool.parameters?.properties ?? {}) as Record<string, unknown>);
      expect(props).not.toContain('mode');
      expect(props).not.toContain('timeout_s');
      expect(props).not.toContain('action');
    } finally { await dispose(t); }
  }, 40_000);
});

describe('cr-1965 spawn tools 词形升级：行 id ∨ 工具名并列、{exclude} 减法就地求值（快照保持 string[]）', () => {
  const snapOf = (id: string) => JSON.parse(fs.readFileSync(path.join(sessionsDir(), id, 'session.json'), 'utf-8')) as { tools?: string[]; toolMode?: string };

  it('工具名 include：read ∈ 父面 → 原样落快照；spawn_subagent 工具名可派（cr-1969 后 subagent 行不在恒拒面）；幻觉词过滤回报', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: 'x', tools: { include: ['read', 'math', 'spawn_subagent', 'ghost'] } });
      expect(out.filtered).toEqual(['ghost']);
      const snap = snapOf(out.childId as string);
      expect(snap.tools).toEqual(['read', 'math', 'spawn_subagent']);
      expect(snap.toolMode).toBe('tc-base'); // cr-2011：点名清单也继承父模式（父未设 → 缺省档）——模式是父的形态属性，与 tools 怎么给无关
      const face = t.conv.toolFaceOf(out.childId as string)!;
      expect(face).toEqual(['read', 'math', 'spawn_subagent']);
    } finally { await dispose(t); }
  }, 40_000);

  it('{exclude} 单独出现 = 继承面减法：被触及行展开为剩余工具名、未触及行保留行 id；toolMode 随父继承（同继承路径）', async () => {
    seedAgent('papa', { toolMode: 'tc-base', settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: 'x', tools: { exclude: ['read', 'run_code'] } });
      expect(out.filtered).toBeUndefined();
      const snap = snapOf(out.childId as string);
      // fs-tools 被触及 → 展开为 write；run-code 被触及 → []（整行减光）；其余行保留行 id（含无工具词汇的 fs-search 透传；subagent 行保留——cr-1969）
      expect(snap.tools).toHaveLength(7);
      expect(snap.tools).toEqual(expect.arrayContaining(['write', 'fs-search', 'shell-tools', 'math', 'subagent', 'ask-probe-row', 'ask-questions']));
      expect(snap.toolMode).toBe('tc-base'); // 减法形态 = 继承路径——模式随父
      const face = t.conv.toolFaceOf(out.childId as string)!;
      expect(face).toEqual(expect.arrayContaining(['write', 'pwsh', 'math']));
      expect(face).not.toContain('read');
      expect(face).not.toContain('run_code');
    } finally { await dispose(t); }
  }, 40_000);

  it('{include, exclude}：点名清单减 exclude；exclude 行 id = 整行工具都减；exclude 幻觉词回报不影响结果', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: 'x', tools: { include: ['fs-tools', 'math', 'shell-tools'], exclude: ['write', 'math', 'ghost'] } });
      expect(out.filtered).toEqual(['ghost']);
      const snap = snapOf(out.childId as string);
      expect(snap.tools).toEqual(['read', 'shell-tools']); // math 整行减光；shell-tools 未触及保留行 id
      expect(t.conv.toolFaceOf(out.childId as string)).toEqual(['read', 'pwsh']);
    } finally { await dispose(t); }
  }, 40_000);

  it('cr-2011：点名清单也继承父模式——父 tc-programmatic + 显式 include → 快照 toolMode 固化 tc-programmatic、SDK 投影源 = 清单展开', async () => {
    seedAgent('papa', { toolMode: 'tc-programmatic', settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true);
    try {
      const out = await t.sub.spawnOp({ task: '角色子', tools: ['fs-tools'] });
      expect(out.filtered).toBeUndefined();
      const snap = snapOf(out.childId as string);
      expect(snap.tools).toEqual(['fs-tools']); // run-code 行恒不可派（点名侧）——入口由模式合成，不靠清单
      expect(snap.toolMode).toBe('tc-programmatic');
      expect(t.conv.toolFaceOf(out.childId as string)).toEqual(['read', 'write']); // SDK 投影按授予清单收窄
    } finally { await dispose(t); }
  }, 40_000);

  it('cr-2011：空授予（纯推理子）固化 tc-none——父是程序化模式也不合成 run_code 入口', async () => {
    seedAgent('papa', { toolMode: 'tc-programmatic', settings: { subagent: { inProcess: true } } });
    const t = await bootTree('papa', undefined, true);
    try {
      const out = await t.sub.spawnOp({ task: '只想一下', tools: [] });
      const snap = snapOf(out.childId as string);
      expect(snap.tools).toEqual([]);
      expect(snap.toolMode).toBe('tc-none');
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a201100000001';
      t.conv.writeSessionSnapshot(TASK, { origin: 'subagent', tools: [], toolMode: snap.toolMode });
      expect(t.conv.toolDefs(TASK).names).toEqual([]); // 估算面与真 run 同口径：无工具
    } finally { await dispose(t); }
  }, 40_000);

  it('cr-2012：投递载体 submit 不吃点名清单——父装 submit 行时 include 路径自动补授予（快照 tools 末尾）；显式 exclude 可减；空授予不补', async () => {
    // 缺省树不装 submit 行（上一用例的点名清单无 submit = 「父未装行不补」）；本例装行
    writeAgentConfig(ROOT, { id: 'papa', model: 'mock-1', settings: { subagent: { inProcess: true } } } as never,
      { shellRows: [...SHELL_ROWS, SUBMIT_ROW].map((r) => ({ ...r, path: undefined })) });
    const t = await bootTree('papa', undefined, false, true);
    try {
      const a = await t.sub.spawnOp({ task: '评审', tools: ['fs-tools'] });
      expect(a.filtered).toBeUndefined(); // 补授予不是异常，不进 filtered 回报
      expect(snapOf(a.childId as string).tools).toEqual(['fs-tools', 'submit']);
      expect(t.conv.toolFaceOf(a.childId as string)).toEqual(['read', 'write', 'submit']); // SDK 投影源含载体
      expect(t.conv.toolDefs(a.childId as string).names).toContain('submit'); // 子的 LLM 面：任务会话 discover 可见 ∧ 行集含它
      const b = await t.sub.spawnOp({ task: '评审', tools: { include: ['read'], exclude: ['submit'] } });
      expect(snapOf(b.childId as string).tools).toEqual(['read']); // exclude submit = 明确不要
      const c = await t.sub.spawnOp({ task: '只想', tools: [] });
      expect(snapOf(c.childId as string).tools).toEqual([]); // 纯推理子不补（零工具承诺）
    } finally { await dispose(t); }
  }, 40_000);
});
describe('cr-1963 任务书机制化（真链：conversation.deliver → run；任务数并发上限 cr-2008 退役，用例随之删）', () => {
  it('spawn 带 brief：首信正文（子会话账本首行）= 【任务书】块 + task + 【回传约定】；快照不携带 brief', async () => {
    seedAgent('papa', { settings: { subagent: { inProcess: true } } });
    const t = await bootTree();
    try {
      const out = await t.sub.spawnOp({ task: '整理三文件', brief: { objective: '整理', done_when: '三条要点' } });
      const id = out.childId as string;
      await waitFor(() => readLedger(path.join(sessionsDir(), id)).rows.length > 0);
      const first = readLedger(path.join(sessionsDir(), id)).rows.find((r) => typeof r.content === 'string' && r.content.includes('整理三文件'));
      expect(first?.content.startsWith('【任务书】\n- 目标：整理\n')).toBe(true);
      expect(first?.content).toContain('- 完成判据：三条要点');
      expect(first?.content).toContain('派活方未指定');
      expect(first?.content.endsWith('【回传约定】经 submit 显式交付；长产出写入工作区文件并以 artifacts 带路径，result 只给摘要与要点（长回复会被截断）。')).toBe(true);
      const snap = JSON.parse(fs.readFileSync(path.join(sessionsDir(), id, 'session.json'), 'utf-8'));
      expect(snap).not.toHaveProperty('brief'); // history 层——不进快照 / system
      // 不变量：委派账本首行 = 原始 task（任务书块只进首信正文，清单面 task 文本不被拼装块污染）
      const delegFirst = readLedger(path.join(delegationsDir(), id)).rows.find((r) => typeof r.content === 'string');
      expect(delegFirst?.content).toBe('整理三文件');
    } finally { await dispose(t); }
  }, 40_000);
});
