// ============================================================
// cr1963-spawn-brief-concurrency.test.ts —— 任务书机制化拼装 + 并发上限（cr-1963）
//   · renderTaskBrief / briefOf 纯函数：两形态 + 缺省槽标注 + 空 task 不拼提示
//   · settings['subagent'].maxConcurrent 读取：缺省 / 正整数 / 非法回落（与 maxDepth 同路径）
//   · 并发闸：在飞（同壳 per-门活跃）达上限 → ok 结果 busy、零投递；未达 → 放行
//   · 同壳投递路径（spawnInProcess）首信正文走 renderTaskBrief
// cr-1969：spawn target 形态退役（用例随之删）；GUIDELINES_SUBAGENT 深度感知（per-run provider）
//   · GUIDELINES_SUBAGENT：两形态同一正文（调用形态词按模式拼，cr-1992——SDK 版 DEFAULT_GUIDANCE 复写与去重特判退役）
// cr-1965 工具拆分：注册面 = spawn_subagent / send_subagent / subagents / stop_subagent 四件（旧名 subagent 不留）；
// 参数归一路由（subagents 无 id 列清单 / 有 id 查单个；send_subagent answers 代答）；闸位序（校验错先于 busy）。
// 轻量桩（max-depth.test 同形）：tools 按名捕获注册 / agents settingsOf / agentLoop 捕获段 /
// conversation 记录投递——不起 LLM 与账本，只验服务面的拼装与闸门（真 run 链见 cr1381）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { writeAgentConfig, writePluginConfigAt } from 'ac-agents-core';
import { makeSubagentRow, type ShellSubagentService } from '../src/service.ts';
import { briefOf, renderTaskBrief } from '../src/brief.ts';
import { DEFAULT_MAX_CONCURRENT } from '../src/defaults.ts';
import { subagentGuidanceText, SUBAGENT_DISPATCH_GUIDANCE } from '../src/inherit.ts';

const ROOT = path.join('sandbox', 'test-cr1963-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
const SHELL_ROWS = [{ id: 'fs-tools', tree: 'shell' as const, zone: 'capability' as const }];
const RUNNING_A = '11111111-1111-4111-8111-111111111111';
const RUNNING_B = '22222222-2222-4222-8222-222222222222';
const CALL = { agentId: 'a', conversationId: 'c1' } as never;
const PACT = '【回传约定】经 submit 显式交付；长产出写入工作区文件并以 artifacts 带路径，result 只给摘要与要点（长回复会被截断）。';
const UNSPECIFIED = '派活方未指定——按任务正文最合理解释，并在产出中注明所做假设';

type ToolLike = { name: string; execute: (args: Record<string, unknown>, call: unknown) => Promise<{ ok: boolean; output?: Record<string, unknown>; error?: string }> };
/** 注册段按名捕获（cr-1968：GUIDELINES_SUBAGENT 之外还注册 EXECUTORS 空段——只捕获最后一个会把段读错） */
type SectionLike = { text: (request: { agent?: string; conversationId?: string; tools?: string[] }) => string };
interface Tree {
  tools: Record<string, ToolLike>;
  sections: Record<string, SectionLike>;
  delivered: Array<{ agentId: string; message: string }>;
  svc: ShellSubagentService;
  dispose: () => Promise<void>;
}

async function boot(input: {
  settingsOf?: (id: string, key?: string, cid?: string) => unknown;
  running?: ReadonlySet<string>;
} = {}): Promise<Tree> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const delivered: Array<{ agentId: string; message: string }> = [];
  const tools: Record<string, ToolLike> = {};
  const sections: Record<string, SectionLike> = {};
  // 注册面：run_code 为模式入口（程序化形态去重判据）、spawn_subagent 在场（段门控）
  const toolDefs = [{ name: 'run_code', modeEntry: 'tc-programmatic' }, { name: 'spawn_subagent' }, { name: 'read' }];
  fibers.push(ctx.plugin({
    name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: (d: ToolLike) => { tools[d.name] = d; }, list: () => toolDefs }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agents', apply(c: Context) {
      c.provide('agents', { settingsOf: input.settingsOf ?? (() => undefined) });
    },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: (s: unknown) => { const d = s as { name: string } & SectionLike; sections[d.name] = d; } }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-conversation', apply(c: Context) {
      c.provide('conversation', {
        isRunActive: (cid: string) => input.running?.has(cid) === true,
        writeSessionSnapshot: () => {},
        deliver: async (agentId: string, message: string) => { delivered.push({ agentId, message }); return {}; },
        interrupt: () => true,
      });
    },
  } as never, undefined as never));
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: CATALOG, shellRows: SHELL_ROWS })));
  for (const f of fibers) await f;
  return {
    tools, sections, delivered,
    svc: ctx.get('subagents', false) as unknown as ShellSubagentService,
    dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); },
  };
}

/** 委派域占位：delegations/<uuid>/ + 会话快照 origin 'subagent'（cr-2002：在飞只数子任务会话——快照是盘面判据的一半，定时唤醒
 *  信封登记进委派域的父会话〔origin 'direct'〕不算） */
function seedDelegation(uuid: string): void {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a', 'delegations', uuid), { recursive: true });
  writePluginConfigAt(path.join(ROOT, 'agents', 'a', 'sessions', uuid), 'session', { origin: 'subagent' });
}

const capOf = (svc: ShellSubagentService) => (svc as unknown as { maxConcurrent(): number }).maxConcurrent();

beforeEach(() => {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a'), { recursive: true });
  writeAgentConfig(ROOT, { id: 'a', model: 'mock-1' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('cr-1963 renderTaskBrief：首信正文拼装（history 层）', () => {
  it('brief 在场：【任务书】块在 task 之前，四槽逐条，未给槽标注缺省；末尾固定【回传约定】', () => {
    const out = renderTaskBrief('读 a.ts 并总结', briefOf({ objective: '总结 a.ts', done_when: '给出 3 条要点' }));
    expect(out).toBe([
      '【任务书】', '- 目标：总结 a.ts', '- 输出格式：' + UNSPECIFIED, '- 边界：' + UNSPECIFIED, '- 完成判据：给出 3 条要点',
      '', '读 a.ts 并总结', '', PACT,
    ].join('\n'));
  });

  it('brief 缺席：task 之后一段提示块（告知无结构化任务书、要求注明假设）+ 固定【回传约定】', () => {
    const out = renderTaskBrief('读 a.ts', undefined);
    expect(out).toBe('读 a.ts\n\n【说明】派活方未提供结构化任务书（目标 / 输出格式 / 边界 / 完成判据四要素）——请按任务正文推断，并在产出中注明所做假设。\n\n' + PACT);
  });

  it('task 与 brief 皆空 → 原样空串（「省略 task 仅创建不启动」不被提示块点着）；brief 在场 task 空 → 任务书即任务', () => {
    expect(renderTaskBrief('', undefined)).toBe('');
    expect(renderTaskBrief('', { objective: '只看任务书' })).toBe('【任务书】\n- 目标：只看任务书\n- 输出格式：' + UNSPECIFIED + '\n- 边界：' + UNSPECIFIED + '\n- 完成判据：' + UNSPECIFIED + '\n\n\n\n' + PACT);
  });

  it('cr-1965：纯空白 task 且无 brief → 空串（判定走 trim——不被提示块点成一轮 run）', () => {
    expect(renderTaskBrief('   \n', undefined)).toBe('');
  });

  it('briefOf：非对象 → 缺席；空对象 = 在场（四槽全缺省）；空白串 / 非字符串槽丢弃', () => {
    expect(briefOf('x')).toBeUndefined();
    expect(briefOf(null)).toBeUndefined();
    expect(briefOf({})).toEqual({});
    expect(briefOf({ objective: ' ', boundaries: 7, output_format: 'md' })).toEqual({ output_format: 'md' });
  });
});

describe('cr-1963 settings.subagent.maxConcurrent 读取（与 maxDepth 同一 settingsOf 路径）', () => {
  it('settingsOf 缺席 → DEFAULT_MAX_CONCURRENT（声明缺省与实现兜底同源）', async () => {
    expect(DEFAULT_MAX_CONCURRENT).toBe(3);
    const t = await boot();
    try { expect(capOf(t.svc)).toBe(3); } finally { await t.dispose(); }
  });

  it('合成值给正整数 → floor 生效；<1 / 字符串 / 非对象 → 回落缺省', async () => {
    const answers: unknown[] = [{ maxConcurrent: 2 }, { maxConcurrent: 4.9 }, { maxConcurrent: 0 }, { maxConcurrent: '3' }, null];
    let i = 0;
    const t = await boot({ settingsOf: (_id: string, key?: string) => (key === 'subagent' ? answers[i++ % answers.length] : undefined) });
    try {
      expect(capOf(t.svc)).toBe(2);
      expect(capOf(t.svc)).toBe(4);
      expect(capOf(t.svc)).toBe(3);
      expect(capOf(t.svc)).toBe(3);
      expect(capOf(t.svc)).toBe(3);
    } finally { await t.dispose(); }
  });
});

describe('cr-1963 spawn 并发闸：达上限 ok 结果报忙不排队，未达放行', () => {
  it('同壳在飞（委派域 ∪ per-门活跃）2/2 → busy{active,max,hint}，零投递', async () => {
    seedDelegation(RUNNING_A);
    seedDelegation(RUNNING_B);
    const t = await boot({ running: new Set([RUNNING_A, RUNNING_B]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 2 } : undefined) });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '第三个任务' }, CALL);
      expect(r.ok).toBe(true);
      expect(r.output).toMatchObject({ action: 'spawn', busy: true, active: 2, max: 2 });
      expect(String(r.output?.hint)).toContain('等某个子 Agent 收束后再派');
      expect(t.delivered).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('委派域有目录但 run 已收束（per-门不活跃）→ 不占名额：1/2 放行', async () => {
    seedDelegation(RUNNING_A);
    seedDelegation(RUNNING_B);
    const t = await boot({ running: new Set([RUNNING_A]), settingsOf: (_id, key) => (key === 'subagent' ? { maxConcurrent: 2 } : undefined) });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: '第二个任务' }, CALL);
      expect(r.output?.busy).toBeUndefined();
      expect(String(r.output?.subagent_id)).toMatch(/^[0-9a-f-]{36}$/);
      expect(t.delivered).toHaveLength(1);
    } finally { await t.dispose(); }
  });

});

describe('cr-1963 两条投递路径的首信正文都走 renderTaskBrief', () => {
  it('同壳 spawnInProcess：投递正文 = 任务书块 + task + 回传约定（brief 透传）', async () => {
    const t = await boot();
    try {
      await t.tools.spawn_subagent!.execute({ task: '整理清单', brief: { objective: '整理', boundaries: '只读不改' } }, CALL);
      expect(t.delivered).toHaveLength(1);
      expect(t.delivered[0]!.message).toBe(renderTaskBrief('整理清单', { objective: '整理', boundaries: '只读不改' }));
      expect(t.delivered[0]!.message.startsWith('【任务书】\n- 目标：整理\n')).toBe(true);
      expect(t.delivered[0]!.message.endsWith(PACT)).toBe(true);
    } finally { await t.dispose(); }
  });

  it('task 与 brief 皆省略 → 仍投空正文（不因提示块把「仅创建」点成一轮任务）', async () => {
    const t = await boot();
    try {
      await t.tools.spawn_subagent!.execute({}, CALL);
      expect(t.delivered).toHaveLength(1);
      expect(t.delivered[0]!.message).toBe('');
    } finally { await t.dispose(); }
  });
});

describe('cr-1963 / cr-1992 GUIDELINES_SUBAGENT：两形态同一正文，调用形态词按模式拼', () => {
  /** 常规面正文 = 占位符替换为裸工具名 */
  const baseText = SUBAGENT_DISPATCH_GUIDANCE.replace(/\{(\w+)\}/g, '$1');

  it('常规面：spawn_subagent 在场 → 委派纪律全文（裸工具名、正向触发优先）；不在场 → 空段', async () => {
    const t = await boot();
    try {
      const text = t.sections['GUIDELINES_SUBAGENT']!.text({ agent: 'a', conversationId: 'c1', tools: ['spawn_subagent', 'read'] });
      expect(text).toBe(subagentGuidanceText(0, 1));
      expect(text.startsWith('子 Agent 委派：spawn_subagent 派出独立子任务')).toBe(true);
      expect(text).toContain('就该派'); // cr-1993：先说何时该派
      expect(text).not.toContain('tools.spawn_subagent');
      expect(text).not.toContain('{spawn_subagent}'); // 占位符全部替换
      expect(text).not.toContain('action=');
      expect(t.sections['GUIDELINES_SUBAGENT']!.text({ agent: 'a', conversationId: 'c1', tools: ['read'] })).toBe('');
    } finally { await t.dispose(); }
  });

  it('cr-1969 深度感知：子会话未到底 → 全文 + 层数提示；到底 → 替换为「不可再派」；顶层 maxDepth≥2 → 加「子可再委派」；坏链 guard 不挂死', async () => {
    // 盘面：c1 是顶层会话；s1 是 c1 派出的子（origin=subagent，replyConversation=c1）；s2 是 s1 派出的孙
    const dir = (id: string) => path.join(ROOT, 'agents', 'a', 'sessions', id);
    const snap = (id: string, reply: string) => {
      fs.mkdirSync(dir(id), { recursive: true });
      fs.writeFileSync(path.join(dir(id), 'session.json'), JSON.stringify({ origin: 'subagent', replyConversation: reply }));
    };
    snap('s1', 'c1');
    snap('s2', 's1');
    snap('s3', 's3'); // 环：guard 16 止
    const t = await boot({ settingsOf: (_id, key) => (key === 'subagent' ? { maxDepth: 2 } : undefined) });
    try {
      const textAt = (cid: string) => t.sections['GUIDELINES_SUBAGENT']!.text({ agent: 'a', conversationId: cid, tools: ['spawn_subagent'] });
      expect(textAt('c1')).toBe(subagentGuidanceText(0, 2));
      expect(textAt('c1')).toContain('子 Agent 可再委派（深度上限 2）');
      expect(textAt('s1')).toBe(subagentGuidanceText(1, 2));
      expect(textAt('s1')).toContain('你处于委托链第 1 层，可再委派至第 2 层');
      expect(textAt('s1')).toContain(baseText);
      expect(textAt('s2')).toBe(subagentGuidanceText(2, 2));
      expect(textAt('s2')).toContain('不可再派子 Agent');
      expect(textAt('s2')).not.toContain(baseText);
      expect(textAt('s3').startsWith('你处于委托链第 16 层')).toBe(true);
      // 纯函数边界：顶层缺省 maxDepth 1 = 正文逐字节
      expect(subagentGuidanceText(0, 1)).toBe(baseText);
    } finally { await t.dispose(); }
  });

  it('程序化互斥面（请求面 = 入口集）：同一正文、调用形态词带 tools. 前缀（cr-1992：SDK 版复写与去重特判退役）', async () => {
    const t = await boot();
    try {
      const text = t.sections['GUIDELINES_SUBAGENT']!.text({ agent: 'a', conversationId: 'c1', tools: ['run_code'] });
      expect(text).toBe(subagentGuidanceText(0, 1, true));
      expect(text).toContain('tools.spawn_subagent 派出独立子任务');
      expect(text).toContain('tools.subagents 用小 timeout_s');
      expect(text).not.toContain('tools.tools.');
      // cr-1968：EXECUTORS 段恒空（清单走 before-run 注入，不进 system）
      expect(t.sections['EXECUTORS']!.text({ agent: 'a', conversationId: 'c1', tools: ['spawn_subagent'] })).toBe('');
    } finally { await t.dispose(); }
  });

  it('正文单源锁：不写死并发上限数字；两形态正文除调用形态词外逐字节相同', () => {
    expect(SUBAGENT_DISPATCH_GUIDANCE).not.toMatch(/\d+ 个并行.*上限 3/); // KV 纪律：上限是行配置
    expect(SUBAGENT_DISPATCH_GUIDANCE).toContain('上限以行配置为准');
    expect(subagentGuidanceText(0, 1, true).replaceAll('tools.', '')).toBe(baseText);
  });
});

describe('cr-1965 工具拆分：注册面 + 参数归一路由 + 闸位序', () => {
  it('注册面 = spawn_subagent / send_subagent / subagents / stop_subagent（旧名 subagent 不留）；参数归属单一工具，无 action / 错位参数', async () => {
    const t = await boot();
    try {
      // cr-1968：执行者角色库增 define_executor / forget_executor
      expect(Object.keys(t.tools).sort()).toEqual(['define_executor', 'forget_executor', 'send_subagent', 'spawn_subagent', 'stop_subagent', 'subagents']);
      const propsOf = (name: string) => Object.keys((t.tools[name] as unknown as { parameters: { properties: Record<string, unknown> } }).parameters.properties);
      // cr-1970：票参数增量——spawn 铸票 / 续票、subagents 查票、stop 整票取消（不新增工具）；cr-2004：subagents 加 active（只列在飞）
      expect(propsOf('spawn_subagent')).toEqual(['task', 'brief', 'executor', 'name', 'tools', 'system', 'model', 'wait_time', 'ticket']);
      expect(propsOf('subagents')).toEqual(['subagent_id', 'timeout_s', 'query', 'all', 'active', 'sessions', 'ticket']);
      expect(propsOf('define_executor')).toEqual(['name', 'description', 'system', 'tools', 'model']);
      expect(propsOf('forget_executor')).toEqual(['name']);
      expect(propsOf('send_subagent')).toEqual(['subagent_id', 'message', 'mode', 'answers']);
      expect(propsOf('stop_subagent')).toEqual(['subagent_id', 'delete', 'ticket']);
      // tools 词形 = 数组 ∨ {include, exclude}（与 rows 同词法；SDK 投影经 anyOf 展开为联合类型）
      const tools = (t.tools.spawn_subagent as unknown as { parameters: { properties: { tools: { anyOf: unknown[] } } } }).parameters.properties.tools;
      expect(tools.anyOf).toHaveLength(2);
      // 参数描述不再带 [spawn]/[send]/[await] 前缀（参数已归属单一工具）
      for (const name of Object.keys(t.tools)) {
        for (const [k, v] of Object.entries((t.tools[name] as unknown as { parameters: { properties: Record<string, { description?: string }> } }).parameters.properties)) {
          expect(v.description === undefined || !/^\[(spawn|send|await|answer|status|list|stop|delete)\]/.test(v.description), name + '.' + k).toBe(true);
        }
      }
    } finally { await t.dispose(); }
  });

  it('闸位序（cr-1969）：并发闸在工具 execute，递归闸在 spawnInProcess 入口——满载时到底的子会话派活先报 busy；有空位时报递归深度错（ok:false，零投递）', async () => {
    seedDelegation(RUNNING_A);
    seedDelegation(RUNNING_B);
    // 本会话 c1 是子（父 = 顶层 c0），maxDepth 1 → 到底
    fs.mkdirSync(path.join(ROOT, 'agents', 'a', 'sessions', 'c1'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', 'a', 'sessions', 'c1', 'session.json'), JSON.stringify({ origin: 'subagent', replyConversation: 'c0' }));
    const settingsOf = (_id: string, key?: string) => (key === 'subagent' ? { maxConcurrent: 2 } : undefined);
    const full = await boot({ running: new Set([RUNNING_A, RUNNING_B]), settingsOf });
    try {
      // 满载：并发闸（工具 execute）先报 busy——递归闸在 spawnInProcess 入口，还没走到
      const busy = await full.tools.spawn_subagent!.execute({ task: 'x' }, { agentId: 'a', conversationId: 'c1' } as never);
      expect(busy.output).toMatchObject({ busy: true, active: 2, max: 2 });
    } finally { await full.dispose(); }
    // 有空位：走到 spawnInProcess 入口的递归闸——到底的子会话派活 ok:false，零投递
    const t = await boot({ running: new Set([RUNNING_A]), settingsOf });
    try {
      const r = await t.tools.spawn_subagent!.execute({ task: 'x' }, { agentId: 'a', conversationId: 'c1' } as never);
      expect(r.ok).toBe(false);
      expect(r.error).toContain('子 Agent 递归深度超限（本会话已是第 1 层，上限 1）');
      expect(r.output?.busy).toBeUndefined();
      expect(t.delivered).toEqual([]);
    } finally { await t.dispose(); }
  });

  it('subagents 路由：无 subagent_id → 列清单（会话域 / direction 分向）；有 id 零等待 → 管理面校验', async () => {
    const t = await boot();
    try {
      const r = await t.tools.subagents!.execute({}, CALL);
      expect(r.output).toMatchObject({ action: 'list', total: 0, agents: [] });
      const d = await t.tools.subagents!.execute({ sessions: true }, CALL);
      expect(d.output).toMatchObject({ action: 'list', direction: 'initiated', total: 0, sessions: [] });
      // 有 id 零等待 → 快照（childOf 的 noteOrigin 懒回填会把未知 id 物化成存量铸子 → ownsChild 成立、按旧铸子 exited 态投影——既有语义）
      const s = await t.tools.subagents!.execute({ subagent_id: 'sub-legacy' }, CALL);
      expect(s.output).toMatchObject({ action: 'status', subagent_id: 'sub-legacy', state: 'exited' });
      // 缺 id 的 send / stop：fail-loud
      await expect(t.tools.send_subagent!.execute({ message: 'hi' }, CALL)).rejects.toThrow('缺少 subagent_id');
      await expect(t.tools.stop_subagent!.execute({}, CALL)).rejects.toThrow('缺少 subagent_id');
    } finally { await t.dispose(); }
  });

  it('send_subagent 路由：message 缺席且无 answers → ok:false 指路；answers 在场 → 代答面（无待答提问即报）', async () => {
    const t = await boot();
    try {
      const r = await t.tools.send_subagent!.execute({ subagent_id: 'nope' }, CALL);
      expect(r.ok).toBe(false);
      expect(r.error).toContain('send_subagent 缺少 message');
      await expect(t.tools.send_subagent!.execute({ subagent_id: 'nope', answers: ['A'] }, CALL)).rejects.toThrow('子 Agent 无待答提问');
    } finally { await t.dispose(); }
  });

  it('stop_subagent：缺省仅 stop（存量子无运行面 → stopped:false）；delete=true 走收割面（children 域归档标识落盘）', async () => {
    const t = await boot();
    try {
      const r = await t.tools.stop_subagent!.execute({ subagent_id: 'sub-legacy' }, CALL);
      expect(r.output).toMatchObject({ action: 'stop', stopped: false });
      const d = await t.tools.stop_subagent!.execute({ subagent_id: 'sub-legacy', delete: true }, CALL);
      expect(d.output).toEqual({ action: 'delete', deleted: true });
      expect(fs.existsSync(path.join(ROOT, 'agents', 'a', 'children', 'sub-legacy', 'archived.json'))).toBe(true);
    } finally { await t.dispose(); }
  });
});
