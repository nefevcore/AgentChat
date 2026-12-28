// ============================================================
// ac-host-face-client/tests/client-row.test.ts —— 壳侧能力面行
//
// 不起真宿主：起最小 ipc echo 服务端按需回契约帧——验 client 行的
// boot 静态面（契约缓存驱动注册）、execute 惰性连接、对账重建、
// 宿主缺席可读报错、缓存缺席盲窗如实。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, Logger, type Exporter, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { listenIpcConns, socketPathFor, type IpcServer } from 'ac-envelope-core';
import type { HostFaceContract, HostFaceFrame, HostFaceToolSpec } from 'ac-host-face-core';
import { makeHostFaceClientRow, makeHostFaceToolsRow, readContractCache } from '../src/index.ts';

const tmps: string[] = [];
const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const servers: IpcServer[] = [];

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const s of servers.splice(0)) await s.close();
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-facec-'));
  tmps.push(dir);
  return dir;
}

/** 最小宿主替身：discover 回给定契约；execute 回固定结果；record = 记录到达的帧；
 *  holdSlots = slot-acquire 不回帧（宿主侧排队形态，中止用例用） */
async function fakeHost(dataRoot: string, contract: HostFaceContract, record?: HostFaceFrame[], holdSlots = false): Promise<void> {
  const { server } = await listenIpcConns(socketPathFor(dataRoot, 'host-face'), (payload) => {
    const f = payload as HostFaceFrame;
    record?.push(f);
    if (f.kind === 'discover') return { kind: 'contract', corrId: f.corrId, contract };
    if (f.kind === 'ping') return { kind: 'pong', corrId: f.corrId };
    if (f.kind === 'execute') return { kind: 'exec-result', corrId: f.corrId, ok: true, result: { via: 'host', tool: f.tool } };
    if (f.kind === 'slot-acquire') return holdSlots ? new Promise(() => {}) : { kind: 'slot-result', corrId: f.corrId, leaseId: 'lease-' + f.waiterId };
    return undefined;
  });
  servers.push(server);
}

/** 契约缓存直投（真宿主由 host-face 行 discover 处理器写） */
function seedCache(dataRoot: string, contract: HostFaceContract): void {
  fs.mkdirSync(path.join(dataRoot, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'meta', 'host-face-contract.json'), JSON.stringify(contract), 'utf-8');
}

/** 宿主聚合契约同款（timer-face + profile-face 贡献并集——对账恒等用例的基准面） */
const HOST_CONTRACT: HostFaceContract = {
  version: 1,
  tools: [{
    name: 'timer',
    description:
      '管理定时任务（探测循环：定时器 = 探测循环 + 判定脚本，Agent 自管理）：set 安排一条探测任务（code = 判定脚本，双参谓词 (a, u) => ({ action?, next?, state?, active? })，落盘前自动干跑自检）；test 干跑看 verdict（不落盘不触发）；list 查看条目（排程态诊断）；cancel 按 id 取消。会话维度：在哪个会话设置就回哪个会话。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set', 'list', 'cancel', 'test'], description: '操作' },
        code: { type: 'string', description: '[set/test] 判定脚本源码（双参谓词 (a, u) => { … }；限可擦除 TS，禁 import）' },
        label: { type: 'string', description: '[set] 人读标签（list 展示）' },
        entry_id: { type: 'string', description: '[cancel] 条目 id（list 可见）' },
      },
      required: ['action'],
    },
  }, {
    name: 'update_agent_profile',
    description:
      '更新 Agent 档案（name/description/system/persona/tools/maxSteps/settings）。默认改自己，具备 admin 能力可改他人；name 是显示名称（名册/群聊展示），description 是一句话简介（不影响显示名）；persona 写入 Agent 目录 AGENTS.md。',
    parameters: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: '目标 Agent（默认自己；仅 admin 可改他人）' },
        fields: {
          type: 'object',
          description: '要更新的字段',
          properties: {
            name: { type: 'string', description: '显示名称（名册/群聊展示；空串 = 清除，回落简介/id）' },
            description: { type: 'string', description: '一句话简介（其他 Agent 与用户可见；不是显示名）' },
            system: { type: 'string', description: '基础系统提示词' },
            persona: { type: 'string', description: '人物设定（写入 Agent 目录 AGENTS.md 并挂载 persona 装载）' },
            tools: { type: 'array', items: { type: 'string' }, description: '工具白名单（空数组/缺省 = 全部）' },
            maxSteps: { type: 'number', description: '步数预算（0 = 不限）' },
            settings: { type: 'object', description: '具名扩展设置（settings[具名]——已装插件在该 Agent 的行为）' },
          },
        },
      },
      required: ['fields'],
    },
  }],
  sections: [{
    name: 'GUIDELINES_TIMER',
    text: '主动安排：值得持续跟进或适时提醒的事项，主动用 timer(action="set") 安排，不必等用户指令。定时器 = 探测循环 + 判定脚本：宿主按脚本 next 周期探测，action 有值才唤醒你（静默轮零 token）——写脚本即设计自己的巡检/提醒节奏（可读状态、真随机、自适应间隔），并用 test 干跑验证、timer list 查健康度（lastError/triggeredCount）。',
    promise: true,
    gate: { toolsAny: ['timer'] },
  }],
  facts: ['singles', 'group'],
};

/** withTools=false：只装管道行（骨架零工具面断言面）；缺省装配套能力行 host-face-tools；agentId = 本壳身份（契约 gate.agents 据此过滤） */
async function bootClient(dataRoot: string, withTools = true, agentId?: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow]) {
    const f = ctx.plugin(row as any, undefined);
    await f;
    fibers.push(f);
  }
  const f = ctx.plugin(makeHostFaceClientRow({ dataRoot, ...(agentId !== undefined ? { agentId } : {}) }) as any, undefined);
  await f;
  fibers.push(f);
  if (withTools) {
    const t = ctx.plugin(makeHostFaceToolsRow() as any, undefined);
    await t;
    fibers.push(t);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

/** 触发 prepare 对账（真实链路 = run() 入口第一拍；测试直接跑一轮 run） */
async function runOnce(ctx: Context): Promise<void> {
  await ctx.agentLoop.run({ runId: 'probe-' + Math.random().toString(36).slice(2, 6), agent: 'a', model: 'mock', tools: [], messages: [] });
}

describe('宿主能力面壳侧行（缓存驱动 boot 面）', () => {
  it('骨架零工具面：管道行单独装配 → 无代理工具（段 / Shim 照常）；工具归属能力行 host-face-tools', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const pipeOnly = await bootClient(root, false);
    expect(pipeOnly.tools.has('timer')).toBe(false);
    expect(pipeOnly.tools.has('update_agent_profile')).toBe(false);
    const prompt = pipeOnly.agentLoop.assemblePreview({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(prompt).toContain('主动用 timer(action=\"set\")'); // 远程段归管道（宿主贡献行，非工具面）
    const full = await bootClient(root);
    expect(full.tools.getWithOwner('timer')?.owner).toBe('shell-host-face-tools-row'); // fiber 名（boot fiberNames 桥回行 id）
    expect(full.tools.getWithOwner('update_agent_profile')?.owner).toBe('shell-host-face-tools-row');
  });

  it('能力行晚于管道装配：按当前契约（缓存）注册；冷启动则等首 run 对账', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const ctx = await bootClient(root, false);
    expect(ctx.tools.has('timer')).toBe(false);
    const t = ctx.plugin(makeHostFaceToolsRow() as any, undefined);
    await t;
    booted[booted.length - 1]!.fibers.push(t);
    expect(ctx.tools.has('timer')).toBe(true); // 管道契约已在 → 立即注册
  });

  it('boot 静态面：契约缓存在场 → 代理工具 + promise 段 boot 即在册（零 ipc，无需首 run）', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    expect(ctx.tools.has('timer')).toBe(true);
    expect(ctx.tools.has('update_agent_profile')).toBe(true);
    const prompt = ctx.agentLoop.assemblePreview({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(prompt).toContain('主动用 timer(action=\"set\")'); // promise 段静态文本
  });

  it('allowWhen：needPermission 工具按参数值分流 risk（命中 allow / 其余与缺参 ask）；未声明 = 无 risk 走等价映射；声明漂移触发重建', async () => {
    const root = tmpRoot();
    const base = HOST_CONTRACT.tools[0]!;
    const spec = (allowWhen?: { arg: string; values: string[] }): HostFaceToolSpec =>
      ({ ...base, needPermission: true, ...(allowWhen !== undefined ? { allowWhen } : {}) });
    seedCache(root, { ...HOST_CONTRACT, tools: [spec({ arg: 'action', values: ['list'] }), { ...base, name: 'legacy', needPermission: true }] });
    const ctx = await bootClient(root);
    const gated = ctx.tools.get('timer') as { needPermission?: boolean; risk?: (a: Record<string, unknown>) => string };
    expect(gated.needPermission).toBe(true);
    expect(gated.risk!({ action: 'list' })).toBe('allow');
    expect(gated.risk!({ action: 'set' })).toBe('ask');
    expect(gated.risk!({})).toBe('ask'); // 缺参 fail-closed
    const legacy = ctx.tools.get('legacy') as { needPermission?: boolean; risk?: unknown };
    expect(legacy.needPermission).toBe(true);
    expect(legacy.risk).toBeUndefined(); // 未声明 = 等价映射（permission-gate 侧 ask）
    // 声明漂移（values 变）→ 名集不变也重建，risk 随新声明
    await fakeHost(root, { ...HOST_CONTRACT, tools: [spec({ arg: 'action', values: ['list', 'test'] }), { ...base, name: 'legacy', needPermission: true }] });
    await runOnce(ctx);
    expect((ctx.tools.get('timer') as { risk: (a: Record<string, unknown>) => string }).risk({ action: 'test' })).toBe('allow');
  });

  it('缓存缺席：boot 静态面空（冷启动盲窗如实），prepare 对账后收敛', async () => {
    const root = tmpRoot(); // 不种缓存、不起 fakeHost——首次 run 触发首连对账
    await fakeHost(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    expect(ctx.tools.has('timer')).toBe(false); // 盲窗如实
    await runOnce(ctx);
    expect(ctx.tools.has('timer')).toBe(true); // discover 对账收敛
    expect(readContractCache(root) === null).toBe(true); // 壳侧不写缓存（宿主单写）
  });

  it('宿主缺席：静态面照缓存、execute 报可读错误（boot 不阻塞——软降级语义保持）', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    const r = await ctx.tools.execute({ name: 'timer', args: { action: 'list' }, agentId: 'a1' } as never);
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('宿主能力面不可达');
  });

  it('execute 惰性连接：宿主在场 → 经宿主执行（boot 零连接，首调用建连）', async () => {
    const root = tmpRoot();
    await fakeHost(root, HOST_CONTRACT);
    seedCache(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    const r = await ctx.tools.execute({ name: 'timer', args: { action: 'list' }, agentId: 'a1' } as never);
    expect(r.ok).toBe(true);
    expect((r.output as { via: string }).via).toBe('host');
    // Shim：singles 判定经数据根（注册表住 meta/sessions/）
    fs.mkdirSync(path.join(root, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'meta', 'sessions', '.singles-registry.json'),
      JSON.stringify({ version: 2, entries: { 's-1': { id: 's-1' } } }), 'utf-8');
    const singles = ctx.get('singles') as unknown as { get(id: string): unknown };
    expect(singles.get('s-1')).toBeDefined();
    expect(singles.get('other')).toBeUndefined();
  });

  it('prepare 对账：契约与静态面漂移 → 重建 + emit tools/source-changed（与 MCP 对账同构）', async () => {
    const root = tmpRoot();
    // 缓存只种 timer（update_agent_profile 缺席）+ 段文本异——宿主契约全量 = 漂移源
    seedCache(root, { ...HOST_CONTRACT, tools: [HOST_CONTRACT.tools[0]!] });
    await fakeHost(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    const diffs: Array<{ source: string; added: string[]; removed: string[]; changed: string[] }> = [];
    ctx.on('tools/source-changed', (d) => diffs.push(d as never));
    expect(ctx.tools.has('update_agent_profile')).toBe(false); // 缓存静态面
    await runOnce(ctx); // run() 入口 prepare → discover → 对账重建
    expect((ctx.tools.get('timer') as { description: string }).description).toContain('管理定时任务');
    expect(ctx.tools.has('update_agent_profile')).toBe(true); // 契约补齐
    // 事件面：与 MCP 对账同构（source 词区分，载荷结构相同）
    expect(diffs.length).toBe(1);
    expect(diffs[0]!.source).toBe('host-face');
    expect(diffs[0]!.added).toContain('update_agent_profile');
    // 基准面不累积：再跑一轮（恒等）零事件零重建
    await runOnce(ctx);
    expect(diffs.length).toBe(1);
  });

  it('对账：工具 spec 漂移（名集不变）→ 能力行按新契约重注册 + emit changed；恒等零操作', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const drifted: HostFaceContract = {
      ...HOST_CONTRACT,
      tools: [{ ...HOST_CONTRACT.tools[0]!, description: '管理定时任务（v2 文案）' }, HOST_CONTRACT.tools[1]!],
    };
    await fakeHost(root, drifted);
    const ctx = await bootClient(root);
    const diffs: Array<{ source: string; added: string[]; removed: string[]; changed: string[] }> = [];
    ctx.on('tools/source-changed', (d) => diffs.push(d as never));
    expect((ctx.tools.get('timer') as { description: string }).description).toContain('管理定时任务');
    await runOnce(ctx);
    // 名集未变但 description 漂移也要重建——只比名会让能力行拿不到新 spec
    expect((ctx.tools.get('timer') as { description: string }).description).toBe('管理定时任务（v2 文案）');
    expect(ctx.tools.getWithOwner('timer')?.owner).toBe('shell-host-face-tools-row');
    expect(diffs).toHaveLength(1);
    expect(diffs[0]!.changed).toEqual(['timer']);
    expect(diffs[0]!.added).toEqual([]);
    expect(diffs[0]!.removed).toEqual([]);
    await runOnce(ctx);
    expect(diffs).toHaveLength(1);
  });

  it('对账：gate.agents 漂移（判定者热切换）→ 能力行按新 gate 重注册', async () => {
    const root = tmpRoot();
    const gated = (agents: string[]): HostFaceContract => ({ ...HOST_CONTRACT, tools: HOST_CONTRACT.tools.map((t) => ({ ...t, gate: { agents } })) });
    seedCache(root, gated(['judge-old']));
    await fakeHost(root, gated(['judge-new']));
    const ctx = await bootClient(root, true, 'judge-new');
    const diffs: Array<{ changed: string[] }> = [];
    ctx.on('tools/source-changed', (d) => diffs.push(d as never));
    expect(ctx.tools.has('timer')).toBe(false); // 缓存 gate 不含本壳 → 不注册
    await runOnce(ctx);
    expect(ctx.tools.has('timer')).toBe(true); // 新契约 gate 含本壳 → 重建后注册
    expect(ctx.tools.has('update_agent_profile')).toBe(true);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]!.changed.sort()).toEqual(['timer', 'update_agent_profile']);
  });

  it('prepare 对账：契约与静态面恒等 → 零操作（在册 spec 不变）', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT); // 缓存 = 宿主聚合契约同款
    await fakeHost(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    const before = ctx.tools.listWithOwner().map((t) => t.name).sort().join(',');
    await runOnce(ctx);
    expect(ctx.tools.listWithOwner().map((t) => t.name).sort().join(',')).toBe(before);
    expect(ctx.tools.has('update_agent_profile')).toBe(true); // 静态面全量保持
  });

  it('段位占用：boot 静态段占位后 owner 同名注册抛错（位唯一性）', async () => {
    const root = tmpRoot();
    seedCache(root, HOST_CONTRACT);
    const ctx = await bootClient(root);
    // boot 即占位（缓存驱动，无需等 discover）
    expect(() => ctx.agentLoop.registerPromptSection({ name: 'GUIDELINES_TIMER', text: '[本地段]' }, 'test')).toThrow();
    const prompt = ctx.agentLoop.assemblePreview({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(prompt).toContain('主动用 timer'); // 静态面保持
  });

  it('段位解析：非惯例名显式 order → 在册；缺 order / 越界 → warn 拒装，不饿死同批其它段', async () => {
    const root = tmpRoot();
    await fakeHost(root, {
      ...HOST_CONTRACT,
      sections: [
        { name: 'GUIDELINES_DYN_OK', order: 358, text: 'DYN-OK' },
        { name: 'GUIDELINES_DYN_NO_ORDER', text: 'DYN-NO-ORDER' }, // 非惯例名缺 order
        { name: 'GUIDELINES_DYN_OOB', order: 900, text: 'DYN-OOB' },
        ...HOST_CONTRACT.sections,
      ],
    });
    const ctx = await bootClient(root, false);
    const warns: string[] = [];
    const exporter: Exporter = {
      colors: false,
      maxLength: 2000,
      levels: { default: 3 },
      export: (m) => { if (m.type === 'warn') warns.push(Logger.format(exporter, m)); },
    };
    ctx.logger.exporter(exporter);
    await runOnce(ctx); // 首连对账 → 全批段经 registerSection
    const prompt = ctx.agentLoop.assemblePreview({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(prompt).toContain('DYN-OK');
    expect(prompt).not.toContain('DYN-NO-ORDER');
    expect(prompt).not.toContain('DYN-OOB');
    expect(prompt).toContain('主动用 timer'); // 同批惯例段照常在册
    expect(warns.filter((w) => w.includes('拒装')).length).toBe(2);
    expect(warns.some((w) => w.includes('GUIDELINES_DYN_NO_ORDER'))).toBe(true);
    expect(warns.some((w) => w.includes('GUIDELINES_DYN_OOB'))).toBe(true);
  });

  it('段名词形非法 / 核心保留名 → warn 拒装（不静默吞掉）', async () => {
    const root = tmpRoot();
    await fakeHost(root, {
      ...HOST_CONTRACT,
      sections: [
        { name: ' X ', order: 300, text: 'X-BAD-NAME' },
        { name: 'CONVERSATION', text: 'X-RESERVED' },
        ...HOST_CONTRACT.sections,
      ],
    });
    const ctx = await bootClient(root, false);
    const warns: string[] = [];
    const exporter: Exporter = {
      colors: false,
      maxLength: 2000,
      levels: { default: 3 },
      export: (m) => { if (m.type === 'warn') warns.push(Logger.format(exporter, m)); },
    };
    ctx.logger.exporter(exporter);
    await runOnce(ctx);
    const prompt = ctx.agentLoop.assemblePreview({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(prompt).not.toContain('X-BAD-NAME');
    expect(prompt).not.toContain('X-RESERVED');
    expect(prompt).toContain('主动用 timer'); // 同批惯例段照常在册
    expect(warns.filter((w) => w.includes('拒装')).length).toBe(2);
  });

  it('惯例名显式 order 采信（与本地段 registerPromptSection 同序：显式优先、缺省回落表值）', async () => {
    const root = tmpRoot();
    await fakeHost(root, {
      ...HOST_CONTRACT,
      sections: [
        { name: 'GUIDELINES_TIMER', order: 357, text: 'T-EXPLICIT-357' },
        { name: 'GUIDELINES_DYN_AFTER', order: 358, text: 'DYN-358' },
      ],
    });
    const ctx = await bootClient(root, false);
    await runOnce(ctx);
    const view = ctx.agentLoop.sectionsView({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(view.find((v) => v.name === 'GUIDELINES_TIMER')?.order).toBe(357);
    const names = view.map((v) => v.name);
    expect(names.indexOf('GUIDELINES_TIMER')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('GUIDELINES_TIMER')).toBeLessThan(names.indexOf('GUIDELINES_DYN_AFTER')); // 357 < 358
  });

  it('契约内段重名（旧宿主代 / 手改缓存形态）→ 后者 warn 拒装', async () => {
    const root = tmpRoot();
    await fakeHost(root, {
      ...HOST_CONTRACT,
      sections: [{ name: 'X_DUP', order: 300, text: 'DUP-A' }, { name: 'X_DUP', order: 301, text: 'DUP-B' }],
    });
    const ctx = await bootClient(root, false);
    const warns: string[] = [];
    const exporter: Exporter = {
      colors: false,
      maxLength: 2000,
      levels: { default: 3 },
      export: (m) => { if (m.type === 'warn') warns.push(Logger.format(exporter, m)); },
    };
    ctx.logger.exporter(exporter);
    await runOnce(ctx);
    expect(warns.some((w) => w.includes('契约段重名') && w.includes('X_DUP'))).toBe(true);
    const view = ctx.agentLoop.sectionsView({ model: 'm', tools: ['timer'], conversationId: 'c1', messages: [] });
    expect(view.filter((v) => v.name === 'X_DUP').map((v) => v.text)).toEqual(['DUP-A']);
  });
});
describe('LLM 连接名额仲裁器接线：管道行注册进 ctx.llm', () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 30));
  const register = (ctx: Context, maxConcurrent: number) => ctx.llm.register('glm', () => ({
    stream: async function* () { yield { delta: 'ok', stopReason: 'stop' }; },
  }), { models: ['glm-5'], maxConcurrent });

  it('宿主在场：chat 先向宿主取名额（slot-acquire 带连接与额度）、流结束归还；replaceMeta → slot-limit', async () => {
    const root = tmpRoot();
    const frames: HostFaceFrame[] = [];
    await fakeHost(root, HOST_CONTRACT, frames);
    const ctx = await bootClient(root, false);
    register(ctx, 5);
    const r = await ctx.llm.chat({ provider: 'glm', model: 'glm-5', messages: [] });
    expect(r.text).toBe('ok');
    await tick(); // slot-release 为单向写——等一拍到对端
    const slots = frames.filter((f) => f.kind.startsWith('slot'));
    expect(slots.map((f) => f.kind)).toEqual(['slot-acquire', 'slot-release']);
    expect(slots[0]).toMatchObject({ connection: 'glm', max: 5 });
    expect(slots[1]).toMatchObject({ leaseId: 'lease-' + (slots[0] as { waiterId: string }).waiterId });
    ctx.llm.replaceMeta('glm', { models: ['glm-5'], maxConcurrent: 7 });
    await tick();
    expect(frames.at(-1)).toMatchObject({ kind: 'slot-limit', connection: 'glm', max: 7 });
  });

  it('宿主侧排队中被中止：撤销宿主等待（slot-cancel）、以中止原因拒绝、不进 provider', async () => {
    const root = tmpRoot();
    const frames: HostFaceFrame[] = [];
    await fakeHost(root, HOST_CONTRACT, frames, true);
    const ctx = await bootClient(root, false);
    let entered = 0;
    ctx.llm.register('glm', () => ({
      stream: async function* () { entered++; yield { delta: 'ok', stopReason: 'stop' }; },
    }), { models: ['glm-5'], maxConcurrent: 1 });
    const ac = new AbortController();
    const p = ctx.llm.chat({ provider: 'glm', model: 'glm-5', messages: [], signal: ac.signal });
    await tick();
    expect(frames.some((f) => f.kind === 'slot-acquire')).toBe(true);
    expect(entered).toBe(0);
    ac.abort(new Error('user stop'));
    await expect(p).rejects.toThrow('user stop');
    await tick();
    const acquire = frames.find((f) => f.kind === 'slot-acquire') as { waiterId: string };
    expect(frames).toContainEqual({ kind: 'slot-cancel', waiterId: acquire.waiterId });
  });

  it('宿主缺席：fail-open——只持本地名额照常放行（宿主不该成为模型调用的单点）', async () => {
    const ctx = await bootClient(tmpRoot(), false);
    register(ctx, 1);
    const r = await ctx.llm.chat({ provider: 'glm', model: 'glm-5', messages: [] });
    expect(r.text).toBe('ok');
    expect(ctx.llm.stats().find((s) => s.name === 'glm')?.concurrency).toEqual({ max: 1, inflight: 0, queued: 0 });
  });
});


