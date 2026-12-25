// ============================================================
// cr1968-executor-roles.test.ts —— 执行者角色库（cr-1968）
//   · define_executor：写 files/<agentId>/executors/<name>.md，同名覆盖，校验拒绝（纯库单点）
//   · forget_executor：删文件 + 剩余清单；不存在 → ok:false 最近名
//   · spawn_subagent executor：角色为底、显式 system / tools / model / name 完全替代；
//     角色 tools 就地求值成 string[] 落快照（⊆ 父面，越权词 filtered 回报）；角色不存在报错先于并发闸；
//     手改目录文件缓存即失效
//   · before-run 目录指纹注入：首 run 注入 <available_executors> + 锚落盘；不变不重注；改描述重注；
//     无角色 / dryRun / 派活工具不在面不注入；锚命中但回放无行（压缩出清）重注
// 轻量桩（cr1963 同形）：tools 按名捕获 / conversation 捕获快照与投递——不起 LLM。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { writeAgentConfig } from 'ac-agents-core';
import { makeSubagentRow } from '../src/service.ts';

const ROOT = path.join('sandbox', 'test-cr1968-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
const SHELL_ROWS = ['fs-tools', 'shell-tools'].map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
const EXEC_DIR = path.join(ROOT, 'files', 'a', 'executors');
const CALL = { agentId: 'a', conversationId: 'c1' } as never;

type ToolLike = { name: string; execute: (args: Record<string, unknown>, call: unknown) => Promise<{ ok: boolean; output?: Record<string, unknown>; error?: string }> };
interface Injected { message: { role: string; content: string }; meta: { injectSource: string; label?: string } }
interface Tree {
  ctx: Context;
  tools: Record<string, ToolLike>;
  snapshots: Array<Record<string, unknown>>;
  delivered: Array<{ agentId: string; message: string }>;
  dispose: () => Promise<void>;
}

const rowToolFace = (): Record<string, string[]> => ({ 'fs-tools': ['read', 'write'], 'shell-tools': ['pwsh'] });

async function boot(input: { records?: () => Promise<Array<{ source?: string; content?: unknown }>>; convModel?: string } = {}): Promise<Tree> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const delivered: Tree['delivered'] = [];
  const snapshots: Tree['snapshots'] = [];
  const tools: Record<string, ToolLike> = {};
  if (input.convModel !== undefined) {
    // 发起会话的模型覆盖（conv-settings effective 面——spawnInProcess 的第三层 model 来源）
    fibers.push(ctx.plugin({ name: 'mock-conv-settings', apply(c: Context) { c.provide('convSettings', { effective: () => ({ model: input.convModel }) }); } } as never, undefined as never));
  }
  fibers.push(ctx.plugin({
    name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: (d: ToolLike) => { tools[d.name] = d; }, list: () => [{ name: 'run_code', modeEntry: 'tc-programmatic' }, { name: 'spawn_subagent' }] }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agents', apply(c: Context) { c.provide('agents', { settingsOf: () => undefined }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: () => () => {} }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-conversation', apply(c: Context) {
      c.provide('conversation', {
        writeSessionSnapshot: (_uuid: string, snap: Record<string, unknown>) => { snapshots.push(snap); },
        deliver: async (agentId: string, message: string) => { delivered.push({ agentId, message }); return {}; },
        interrupt: () => true,
      });
    },
  } as never, undefined as never));
  if (input.records !== undefined) {
    fibers.push(ctx.plugin({ name: 'mock-session', apply(c: Context) { c.provide('session', { records: input.records }); } } as never, undefined as never));
  }
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: CATALOG, shellRows: SHELL_ROWS, rowToolFace })));
  for (const f of fibers) await f;
  return { ctx, tools, snapshots, delivered, dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); } };
}

/** 触发一次 loop/before-run waterfall（只验注入面——不起 run） */
async function runBefore(t: Tree, req: { tools?: string[]; dryRun?: boolean } = {}): Promise<Injected[]> {
  const injected: Injected[] = [];
  const call = {
    request: { agent: 'a', conversationId: 'c1', tools: ['spawn_subagent', 'read'], messages: [], ...req },
    inject: (message: { role: string; content: string }, meta: { injectSource: string; label?: string }) => { injected.push({ message, meta }); return true; },
  };
  await t.ctx.waterfall('loop/before-run', call as never, (async () => ({ finish: 'stop' })) as never);
  return injected;
}

const defineReviewer = (t: Tree, extra: Record<string, unknown> = {}) => t.tools.define_executor!.execute({ name: 'reviewer', description: '代码评审——只读不改', system: '你是只读评审者。', tools: ['fs-tools'], model: 'mock-2', ...extra }, CALL);
const mdFiles = (): string[] => fs.readdirSync(EXEC_DIR).filter((f) => f.endsWith('.md')).sort();

beforeEach(() => {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a'), { recursive: true });
  writeAgentConfig(ROOT, { id: 'a', model: 'mock-1' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('cr-1968 define_executor / forget_executor', () => {
  it('define：写 <name>.md + 返回清单；同名直接覆盖（overwritten）；校验拒绝走纯库单点', async () => {
    const t = await boot();
    try {
      const r1 = await t.tools.define_executor!.execute({ name: 'reviewer', description: '代码评审——只读不改', system: '你是只读评审者。', tools: ['fs-tools'], model: 'glm-5.4' }, CALL);
      expect(r1.ok).toBe(true);
      expect(r1.output).toMatchObject({ name: 'reviewer', overwritten: false, executors: [{ name: 'reviewer', description: '代码评审——只读不改' }] });
      expect(String(r1.output?.path).replace(/\\/g, '/')).toBe(EXEC_DIR.replace(/\\/g, '/') + '/reviewer.md');
      const text = fs.readFileSync(path.join(EXEC_DIR, 'reviewer.md'), 'utf-8');
      expect(text.startsWith('---\nname: reviewer\n')).toBe(true);
      expect(text).toContain('model: glm-5.4');
      expect(text.endsWith('---\n你是只读评审者。\n')).toBe(true);
      const r2 = await t.tools.define_executor!.execute({ name: 'reviewer', description: '改了描述', system: '新正文' }, CALL);
      expect(r2.output).toMatchObject({ overwritten: true, executors: [{ name: 'reviewer', description: '改了描述' }] });
      const bad = await t.tools.define_executor!.execute({ name: 'Bad Name', description: 'd', system: 's' }, CALL);
      expect(bad.ok).toBe(false);
      expect(bad.error).toContain('name 非法');
      const nodesc = await t.tools.define_executor!.execute({ name: 'x', description: '', system: 's' }, CALL);
      expect(nodesc.error).toContain('缺少 description');
      expect(mdFiles()).toEqual(['reviewer.md']);
    } finally { await t.dispose(); }
  });

  it('forget：删文件 + 剩余清单；不存在 → ok:false（最近名 + 当前角色）', async () => {
    const t = await boot();
    try {
      await defineReviewer(t);
      await t.tools.define_executor!.execute({ name: 'runner', description: '跑测试', system: '正文' }, CALL);
      const r = await t.tools.forget_executor!.execute({ name: 'reviewer' }, CALL);
      expect(r.output).toEqual({ name: 'reviewer', deleted: true, executors: [{ name: 'runner', description: '跑测试' }] });
      expect(mdFiles()).toEqual(['runner.md']);
      const typo = await t.tools.forget_executor!.execute({ name: 'runne' }, CALL);
      expect(typo.ok).toBe(false);
      expect(typo.error).toContain('执行者角色 "runne" 不存在（最近名：runner）');
      const none = await t.tools.forget_executor!.execute({ name: 'runne' }, CALL);
      await t.tools.forget_executor!.execute({ name: 'runner' }, CALL);
      const empty = await t.tools.forget_executor!.execute({ name: 'runner' }, CALL);
      expect(none.ok).toBe(false);
      expect(empty.error).toContain('当前无任何角色');
    } finally { await t.dispose(); }
  });
});

describe('cr-1968 spawn_subagent executor：角色为底、显式完全替代', () => {
  it('快照 system / name / model 取角色；角色 tools 就地求值 string[]（越权词 filtered 回报）', async () => {
    const t = await boot();
    try {
      await defineReviewer(t, { tools: ['fs-tools', 'nope'] });
      const r = await t.tools.spawn_subagent!.execute({ task: '审一下', executor: 'reviewer' }, CALL);
      expect(r.ok).toBe(true);
      expect(String(r.output?.subagent_id)).toMatch(/^[0-9a-f-]{36}$/);
      expect(String(r.output?.note)).toContain('nope');
      expect(t.snapshots).toHaveLength(1);
      expect(t.snapshots[0]).toMatchObject({ origin: 'subagent', name: 'reviewer', system: '你是只读评审者。', tools: ['fs-tools'], model: 'mock-2' });
    } finally { await t.dispose(); }
  });

  it('显式 system / tools / name / model 完全替代角色（tools 替代但仍 ⊆ 父面）', async () => {
    const t = await boot();
    try {
      await defineReviewer(t);
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', system: 'B', tools: ['read'], name: 'named', model: 'mock-3' }, CALL);
      expect(t.snapshots[0]).toMatchObject({ name: 'named', system: 'B', tools: ['read'], model: 'mock-3' });
      const r = await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', tools: ['pwsh', 'ghost'] }, CALL);
      expect(t.snapshots[1]).toMatchObject({ name: 'reviewer', system: '你是只读评审者。', tools: ['pwsh'], model: 'mock-2' });
      expect(String(r.output?.note)).toContain('ghost');
      // L6①：显式空数组 = 纯推理子——替代角色 tools（快照 tools 为 []，不是角色的 ['fs-tools']）
      const empty = await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', tools: [] }, CALL);
      expect(empty.ok).toBe(true);
      expect(t.snapshots[2]).toMatchObject({ name: 'reviewer', system: '你是只读评审者。', tools: [], model: 'mock-2' });
    } finally { await t.dispose(); }
  });

  it('cr-2011：子的工具调用模式恒随父——角色 tools / 显式点名清单此前走 Agent 档（程序化会话派出的角色子无 run_code）；空授予固化 tc-none', async () => {
    // 父 Agent 档 tc-programmatic（树里无 convSettings 覆盖——effectiveToolMode 读 Agent 档）
    writeAgentConfig(ROOT, { id: 'a', model: 'mock-1', toolMode: 'tc-programmatic' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
    const t = await boot();
    try {
      await defineReviewer(t);
      await t.tools.spawn_subagent!.execute({ task: '审一下', executor: 'reviewer' }, CALL);
      expect(t.snapshots[0]).toMatchObject({ tools: ['fs-tools'], toolMode: 'tc-programmatic' }); // 角色 tools = 点名清单，模式仍随父
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', tools: ['read'] }, CALL);
      expect(t.snapshots[1]).toMatchObject({ tools: ['read'], toolMode: 'tc-programmatic' }); // 显式点名清单同
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', tools: [] }, CALL);
      expect(t.snapshots[2]).toMatchObject({ tools: [], toolMode: 'tc-none' }); // 纯推理子：零工具承诺在任何父模式下成立
    } finally { await t.dispose(); }
  });

  it('L6②：model 优先级第三层 = 发起会话覆盖——executor 与显式都缺席时快照取 convSettings 的 model；角色 model 在场则角色优先', async () => {
    const t = await boot({ convModel: 'mock-conv' });
    try {
      await defineReviewer(t);
      // 角色无 model（defineReviewer 覆盖为不带 model）→ 会话覆盖生效
      await t.tools.define_executor!.execute({ name: 'nomodel', description: 'd', system: 's' }, CALL);
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'nomodel' }, CALL);
      expect(t.snapshots[0]).toMatchObject({ name: 'nomodel', model: 'mock-conv' });
      // 角色 model 在场 → 角色优先于会话覆盖
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer' }, CALL);
      expect(t.snapshots[1]).toMatchObject({ name: 'reviewer', model: 'mock-2' });
      // 显式 model 最高
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer', model: 'mock-x' }, CALL);
      expect(t.snapshots[2]).toMatchObject({ model: 'mock-x' });
    } finally { await t.dispose(); }
  });

  it('角色不存在 ok:false 最近名（cr-1969 后 schema 无 target——旧提示带它也被忽略，走同壳）', async () => {
    const t = await boot();
    try {
      await defineReviewer(t);
      const ghost = await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'revieeer', target: 'other' }, CALL);
      expect(ghost.ok).toBe(false);
      expect(ghost.error).toContain('执行者角色 "revieeer" 不存在（最近名：reviewer）');
      expect(t.delivered).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('角色文件改 / 删后在飞快照不变；手改目录文件缓存即失效', async () => {
    const t = await boot();
    try {
      await defineReviewer(t);
      await t.tools.spawn_subagent!.execute({ task: 'x', executor: 'reviewer' }, CALL);
      expect(t.snapshots[0]).toMatchObject({ tools: ['fs-tools'], system: '你是只读评审者。' });
      // 覆盖角色后新 spawn 用新定义；首份快照不受影响（就地求值，不存角色引用）
      await defineReviewer(t, { system: '新正文', tools: ['read'] });
      await t.tools.spawn_subagent!.execute({ task: 'y', executor: 'reviewer' }, CALL);
      expect(t.snapshots[1]).toMatchObject({ tools: ['read'], system: '新正文' });
      expect(t.snapshots[0]).toMatchObject({ tools: ['fs-tools'], system: '你是只读评审者。' });
      // 手写文件（不经 define_executor）→ 扫描缓存按 stat 签名失效，立即可派
      fs.writeFileSync(path.join(EXEC_DIR, 'runner.md'), '---\nname: runner\ndescription: 跑测试\n---\n跑起来\n');
      const r = await t.tools.spawn_subagent!.execute({ task: 'z', executor: 'runner' }, CALL);
      expect(r.ok).toBe(true);
      expect(t.snapshots[2]).toMatchObject({ name: 'runner', system: '跑起来' });
      expect(t.snapshots[2]!.tools).not.toHaveLength(0); // 角色未给 tools → 继承派活方面（非空）
      await t.tools.forget_executor!.execute({ name: 'runner' }, CALL);
      const gone = await t.tools.spawn_subagent!.execute({ task: 'z', executor: 'runner' }, CALL);
      expect(gone.ok).toBe(false);
    } finally { await t.dispose(); }
  });
});

describe('cr-1968 before-run 目录指纹注入 <available_executors>', () => {
  it('首 run 注入 + 锚落盘；不变不重注；改描述重注；删光不注入', async () => {
    const t = await boot();
    try {
      expect(await runBefore(t)).toEqual([]); // 无角色不注入
      await defineReviewer(t);
      const first = await runBefore(t);
      expect(first).toHaveLength(1);
      expect(first[0]!.meta).toEqual({ injectSource: 'executor', label: '执行者角色清单' });
      const text = first[0]!.message.content;
      expect(text).toContain('<available_executors>\n- reviewer：代码评审——只读不改\n</available_executors>');
      expect(text).toContain((EXEC_DIR + path.sep + '<name>.md').replace(/\\/g, '/'));
      expect(JSON.parse(fs.readFileSync(path.join(EXEC_DIR, '.anchors.json'), 'utf-8'))).toMatchObject({ c1: expect.stringMatching(/^[0-9a-f]{16}$/) });
      expect(await runBefore(t)).toEqual([]); // 指纹未变（无 session 读面 = 锚-only 口径）
      // L1：指纹 = 被注入物本身——改正文 / 改 description 非首行不重注（清单字节同形）；改首行才重注
      await defineReviewer(t, { system: '改正了正文', description: '代码评审——只读不改\n第二行改了' });
      expect(await runBefore(t)).toEqual([]);
      await defineReviewer(t, { description: '改了描述' });
      const again = await runBefore(t);
      expect(again).toHaveLength(1);
      expect(again[0]!.message.content).toContain('- reviewer：改了描述');
      await t.tools.forget_executor!.execute({ name: 'reviewer' }, CALL);
      expect(await runBefore(t)).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('dryRun / 派活工具不在请求面 → 不注入', async () => {
    const t = await boot();
    try {
      await defineReviewer(t);
      expect(await runBefore(t, { dryRun: true })).toEqual([]);
      expect(await runBefore(t, { tools: ['read'] })).toEqual([]);
      expect(fs.existsSync(path.join(EXEC_DIR, '.anchors.json'))).toBe(false);
    } finally { await t.dispose(); }
  });

  it('锚命中但回放读面无同字节行（压缩出清）→ 重注；回放在场 → 不重注', async () => {
    const records: Array<{ source?: string; content?: unknown }> = [];
    const t = await boot({ records: async () => records });
    try {
      await defineReviewer(t);
      const first = await runBefore(t);
      expect(first).toHaveLength(1);
      expect(await runBefore(t)).toHaveLength(1); // 锚命中但 records 无行 → 重注（cr-1645 同因）
      records.push({ source: 'executor', content: first[0]!.message.content });
      expect(await runBefore(t)).toEqual([]);
    } finally { await t.dispose(); }
  });
});
