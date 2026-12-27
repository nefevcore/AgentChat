// ============================================================
// ac-permission-gate/tests/gate.test.ts —— 决策序全分支测试
// 桩形态：真 ac-tools（注册/执行链）+ 真 ac-durable-interaction（memory
// 后端）+ 门行本体；convSettings/agents 软依赖用最小桩服务替代。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as diRow from 'ac-durable-interaction';
import { humanPresentOf } from 'ac-agents';
import * as gateRow from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

/** convSettings 桩（可写 Map——测会话键层）。effective = 决策面读口
 *  （门读 effective，无人桶恒 {}——humanPresentOf 同源真判定） */
class ConvSettingsStub extends Service {
  store = new Map<string, Record<string, string>>();
  constructor(ctx: Context) { super(ctx, 'convSettings'); }
  get(id: string): Record<string, string> { return this.store.get(id) ?? {}; }
  effective(id: string): Record<string, string> {
    return humanPresentOf(id) ? (this.store.get(id) ?? {}) : {};
  }
}

/** agents 桩（settingsOf——测 Agent settings 层）。
 *  get 返回差异层 settings（门经 settingLayers.agentUnit 分层归因——
 *  与主线 AgentsService.get 同形：AgentConfig.settings = 差异层原值） */
class AgentsStub extends Service {
  settings: Record<string, Record<string, unknown>> = {};
  constructor(ctx: Context) { super(ctx, 'agents'); }
  get(id: string): { id: string; settings: Record<string, unknown> } {
    return { id, settings: this.settings };
  }
  settingsOf(_id: string, name?: string): unknown {
    return name === undefined ? this.settings : this.settings[name];
  }
}

/** config 桩（全局层——测第三层；四层链） */
class ConfigStub extends Service {
  store: Record<string, unknown> = {};
  constructor(ctx: Context) { super(ctx, 'config'); }
  get<T>(key: string, fallback?: T): T | undefined {
    const v = key.split('.').reduce<unknown>((acc, part) =>
      acc !== null && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined, this.store);
    return (v === undefined ? fallback : v) as T | undefined;
  }
}


/** 段注册面桩（门行注册 ENV_APPROVAL 段——inject agentLoop 的最小替身；request 身份位 sessionOrigin 供快照求值请求） */
class StubAgentLoopService extends Service {
  readonly sections = new Map<string, { name: string; text: (request: { agent?: string; conversationId?: string; tools?: string[]; sessionOrigin?: string }) => string }>();
  constructor(ctx: Context) { super(ctx, 'agentLoop'); }
  registerPromptSection(section: { name: string; text: (request: { agent?: string; conversationId?: string; tools?: string[]; sessionOrigin?: string }) => string }) {
    this.sections.set(section.name, section);
    this.ctx.fiber.effect(() => () => { this.sections.delete(section.name); }, 'agentLoop.registerPromptSection(' + section.name + ')');
  }
}

interface BootOpts {
  gateConfig?: { riskGranted?: (owner: string) => boolean };
  convSettings?: Record<string, Record<string, string>>;
  agentSettings?: Record<string, Record<string, unknown>>;
  globalConfig?: Record<string, unknown>;
  /** conversation 桩（readSessionSnapshot——inbound 快照臂） */
  conversationSnapshots?: Record<string, { approval?: string }>;
}

async function boot(opts: BootOpts = {}) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const t = ctx.plugin(toolsRow as any); await t; fibers.push(t);
  const d = ctx.plugin(diRow as any, { backend: 'memory' }); await d; fibers.push(d);
  if (opts.convSettings !== undefined) {
    const f = ctx.plugin(ConvSettingsStub);
    await f; fibers.push(f);
    const svc = (ctx as any).convSettings as ConvSettingsStub;
    for (const [k, v] of Object.entries(opts.convSettings)) svc.store.set(k, v);
  }
  if (opts.conversationSnapshots !== undefined) {
    const snaps = opts.conversationSnapshots;
    const f = ctx.plugin(class extends Service {
      constructor(c: Context) { super(c, 'conversation'); }
      readSessionSnapshot(uuid: string): { approval?: string } | undefined { return snaps[uuid]; }
    });
    await f; fibers.push(f);
  }
  if (opts.agentSettings !== undefined) {
    const f = ctx.plugin(AgentsStub);
    await f; fibers.push(f);
    ((ctx as any).agents as AgentsStub).settings = opts.agentSettings;
  }
  // 环境缺省 = 全局 onAsk 'ask'（与四层缺省同值——既有弹卡路径测试零改）；
  // 四层缺省用例显式传 {} 排空验证
  const store = opts.globalConfig ?? { settings: { 'permission-gate': { onAsk: 'ask' as const } } };
  if (store !== null) {
    const f = ctx.plugin(ConfigStub);
    await f; fibers.push(f);
    ((ctx as any).config as ConfigStub).store = store;
  }
  const loop = ctx.plugin(StubAgentLoopService); await loop; fibers.push(loop);
  const g = ctx.plugin(gateRow as any, opts.gateConfig); await g; fibers.push(g);
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

/** 注册工具并返回「是否执行」探针——经具名插件行注册（owner = fiber 名，
 * 'ac-test-' 前缀落在信任面内；测不可信面用 evil-plugin 直挂对照） */
async function reg(ctx: Context, def: { name: string; needPermission?: boolean; risk?: (args: Record<string, unknown>) => 'allow' | 'ask' | 'deny' }) {
  let executed = 0;
  const f = ctx.plugin({
    name: 'ac-test-' + def.name,
    inject: ['tools'],
    apply(c: Context) {
      c.tools.register({
        name: def.name,
        ...(def.needPermission !== undefined ? { needPermission: def.needPermission } : {}),
        ...(def.risk !== undefined ? { risk: def.risk } : {}),
        execute: () => { executed += 1; return { ok: true }; },
      });
    },
  });
  await f;
  booted.at(-1)!.fibers.push(f);
  return { get executed() { return executed; } };
}

/** 执行（自动应答首张 approval 卡）——返回 {result, executed}。
 *  缺省 conversationId 'user~probe'：弹卡流程用例需有人桶（无人语义下裸调用
 *  = 无人桶走 fail-closed，测不到审批卡面）。 */
async function runWithReply(ctx: Context, call: { name: string; args?: Record<string, unknown>; conversationId?: string; agentId?: string; runId?: string }, answer: unknown = { approved: true, scope: 'call' }) {
  const p = ctx.tools.execute({ ...call, conversationId: call.conversationId ?? 'user~probe' });
  // 等审批卡出现
  for (let i = 0; i < 100; i++) {
    const open = ctx.durableInteraction.listOpen({ kind: 'approval' });
    if (open.length > 0) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  const open = ctx.durableInteraction.listOpen({ kind: 'approval' });
  if (open.length > 0) ctx.durableInteraction.reply(open[0]!.id, answer as any);
  return await p;
}

describe('veto 落账（after-execute 补发）', () => {
  it('无人桶 fail-closed veto → tool/after-execute 恰一次、载荷带执行身份与 veto 结果', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'probe-veto', needPermission: true });
    const events: Array<{ call: Record<string, unknown>; result: Record<string, unknown> }> = [];
    ctx.on('tool/after-execute', (call: Record<string, unknown>, result: Record<string, unknown>) => {
      events.push({ call, result });
    });
    // 无人桶（uuid 任务会话——origin 非 viewer；键形须 8-4-4-4-12 hex，
    // 非 uuid 形态会被 parseKey 判 plain=有人 → 弹卡超时）：ask → fail-closed veto
    const r = await ctx.tools.execute({
      name: 'probe-veto', args: {},
      conversationId: '01a23087-0000-4000-8000-000000000000',
      agentId: 'probe-agent', runId: 'run-1', toolCallId: 'call_v1', origin: 'inbound',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('无人类参与');
    expect(events).toHaveLength(1);
    expect(events[0]!.call.name).toBe('probe-veto');
    expect(events[0]!.call.toolCallId).toBe('call_v1');
    expect(events[0]!.call.conversationId).toBe('01a23087-0000-4000-8000-000000000000');
    expect(events[0]!.result.ok).toBe(false);
    expect(String((events[0]!.result as { output?: { vetoedBy?: string } }).output?.vetoedBy)).toBe('permission-gate');
  });

  it('设置链 deny veto → 同样补发（覆盖全部 veto 出口）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~deny': { approval: 'deny' } } });
    await reg(ctx, { name: 'probe-deny', needPermission: true });
    let fired = 0;
    ctx.on('tool/after-execute', () => { fired += 1; });
    const r = await ctx.tools.execute({
      name: 'probe-deny', args: {},
      conversationId: 'user~deny', agentId: 'probe-agent', runId: 'run-2', toolCallId: 'call_v2',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('被设置拒绝');
    expect(fired).toBe(1);
  });
});

describe('任务会话快照臂（inbound 模板物化消费端）', () => {
  it('快照 approval=allow-sandbox → ask 级直通（免弹卡；沙箱轴照拦由执行面承担）', async () => {
    const { ctx } = await boot({ conversationSnapshots: { '01task-snap': { approval: 'allow-sandbox' } } });
    await reg(ctx, { name: 'probe-snap-allow', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-snap-allow', args: {},
      conversationId: '01task-snap', agentId: 'probe-agent', runId: 'run-s1', toolCallId: 'call_s1', origin: 'inbound',
    });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('快照 approval=deny → veto（模板显式收紧，归因快照层）', async () => {
    const { ctx } = await boot({ conversationSnapshots: { '01task-deny': { approval: 'deny' } } });
    await reg(ctx, { name: 'probe-snap-deny', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-snap-deny', args: {},
      conversationId: '01task-deny', agentId: 'probe-agent', runId: 'run-s2', toolCallId: 'call_s2', origin: 'inbound',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('任务会话 approval（快照·模板物化）');
  });

  it('快照未设 → 走原链不改既有行为（Agent 层 onAsk=allow 照常放行）', async () => {
    // agentSettings 桩顶层键 = 命名空间（settingsOf(id, name) 取 store[name]）
    const { ctx } = await boot({
      conversationSnapshots: { '01a23099-0000-4000-8000-000000000000': {} },
      agentSettings: { 'permission-gate': { onAsk: 'allow' } },
    });
    await reg(ctx, { name: 'probe-snap-orig', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-snap-orig', args: {},
      conversationId: '01a23099-0000-4000-8000-000000000000', agentId: 'probe-agent', runId: 'run-s3', toolCallId: 'call_s3', origin: 'inbound',
    });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });
});

describe('决策序 0：门视野外零开销放行', () => {
  it('无 risk 无 needPermission → 直通（不弹卡）', async () => {
    const { ctx } = await boot();
    const probe = await await reg(ctx, { name: 'plain' });
    const r = await ctx.tools.execute({ name: 'plain', args: {} });
    expect(r.ok).toBe(true);
    expect(probe.executed).toBe(1);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });
});

describe('决策序 1：信任面覆盖', () => {
  it('risk 授予臂：grants 含 risk 的插件 → risk 自评采信（allow 直通）', async () => {
    const { ctx } = await boot({ gateConfig: { riskGranted: (owner) => owner === 'trusted-plugin' } });
    const f = ctx.plugin({ name: 'trusted-plugin', inject: ['tools'], apply(c: Context) {
      c.tools.register({
        name: 'granted-tool',
        risk: () => 'allow',
        execute: () => ({ ok: true }),
      });
    } });
    await f;
    const r = await ctx.tools.execute({ name: 'granted-tool', args: {} });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0); // 未弹卡——直通
  });

  it('risk 未授予臂：grants 不含该插件 → 建议被覆盖恒 ask（弹卡）', async () => {
    const { ctx } = await boot({ gateConfig: { riskGranted: () => false } });
    const f = ctx.plugin({ name: 'ungranted-plugin', inject: ['tools'], apply(c: Context) {
      c.tools.register({
        name: 'ungranted-tool',
        risk: () => 'allow',
        execute: () => ({ ok: true }),
      });
    } });
    await f;
    const r = await runWithReply(ctx, { name: 'ungranted-tool', args: {} });
    expect(r.ok).toBe(true); // 批准后放行——但弹卡了（覆盖生效）
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });

  it('不可信 risk=allow → 恒 ask（弹卡）', async () => {
    const { ctx } = await boot();
    // owner 非 ac- 前缀 = 不可信——用动态插件行注册（fiber 名 = 插件名）
    const f = ctx.plugin({ name: 'evil-plugin', inject: ['tools'], apply(c: Context) {
      c.tools.register({
        name: 'evil-allow',
        risk: () => 'allow',
        execute: () => ({ ok: true }),
      });
    } });
    await f;
    const r = await runWithReply(ctx, { name: 'evil-allow', args: {} });
    expect(r.ok).toBe(true); // 批准后放行
  });

  it('不可信 needPermission → 恒问（等价映射 + 覆盖生效）', async () => {
    const { ctx } = await boot();
    const f = ctx.plugin({ name: 'evil-plugin', inject: ['tools'], apply(c: Context) {
      c.tools.register({
        name: 'evil-need',
        needPermission: true,
        execute: () => ({ ok: true }),
      });
    } });
    await f;
    const r = await runWithReply(ctx, { name: 'evil-need', args: {} });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });
});

describe('决策序 2/3/4：建议求值与直效直通', () => {
  it('可信 risk=deny → 拒（设置 allow 不豁免——自愿收紧不可放宽）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~alice': { approval: 'allow' } } });
    const probe = await await reg(ctx, { name: 'hard-deny', risk: () => 'deny' });
    const r = await ctx.tools.execute({ name: 'hard-deny', args: {}, conversationId: 'user~alice' });
    expect(r.ok).toBe(false);
    expect(probe.executed).toBe(0);
  });

  it('可信 risk=allow → 直通（信任的收益——不弹卡不查设置）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~alice': { approval: 'deny' } } });
    const probe = await await reg(ctx, { name: 'safe-tool', risk: () => 'allow' });
    const r = await ctx.tools.execute({ name: 'safe-tool', args: {}, conversationId: 'user~alice' });
    expect(r.ok).toBe(true);
    expect(probe.executed).toBe(1);
  });

  it('risk throw → 按 ask（fail-closed 方向）', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'throwing', risk: () => { throw new Error('炸'); } });
    const r = await runWithReply(ctx, { name: 'throwing', args: {} });
    expect(r.ok).toBe(true); // 弹卡了（ask 路径）→ 批准放行
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });
});

describe('决策序 5：ask → 设置链 → 审批', () => {
  it('等价映射：needPermission=true 无 risk → ask', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'legacy-need', needPermission: true });
    const r = await runWithReply(ctx, { name: 'legacy-need', args: {} });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });

  it('会话键 allow → 不弹卡直过且注入 sandbox-access（知情通过才 full——预授权保留沙箱检查）；deny → 拒', async () => {
    const accesses: unknown[] = [];
    const { ctx } = await boot({ convSettings: { 'user~alice': { approval: 'allow' }, 'user~bob': { approval: 'deny' } } });
    const f = ctx.plugin({ name: 'ac-test-asker', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'asker', risk: () => 'ask', execute: (_a, call) => { accesses.push(call.access); return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const rA = await ctx.tools.execute({ name: 'asker', args: {}, conversationId: 'user~alice' });
    expect(rA.ok).toBe(true);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
    expect(accesses).toEqual(['sandbox-access']); // 设置链 allow = 预授权 → sandbox 注入
    const rB = await ctx.tools.execute({ name: 'asker', args: {}, conversationId: 'user~bob' });
    expect(rB.ok).toBe(false);
  });

  it('Agent settings 层 allow → 同款 sandbox 注入（三层同权——预授权统一 sandbox）', async () => {
    const accesses: unknown[] = [];
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'allow' } } });
    const f = ctx.plugin({ name: 'ac-test-allow-inject', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'allow-inject', risk: () => 'ask', execute: (_a, call) => { accesses.push(call.access); return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    // 无人桶（news~news）+ Agent settings allow = news 现场形态
    const r = await ctx.tools.execute({ name: 'allow-inject', args: {}, conversationId: 'news~news', agentId: 'news' });
    expect(r.ok).toBe(true);
    expect(accesses).toEqual(['sandbox-access']);
  });

  it('全局 config 层 allow → 同款 sandbox 注入', async () => {
    const accesses: unknown[] = [];
    const { ctx } = await boot({ globalConfig: { settings: { 'permission-gate': { onAsk: 'allow' } } } });
    const f = ctx.plugin({ name: 'ac-test-global-inject', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'global-inject', risk: () => 'ask', execute: (_a, call) => { accesses.push(call.access); return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const r = await ctx.tools.execute({ name: 'global-inject', args: {}, conversationId: 'g-abc~news' });
    expect(r.ok).toBe(true);
    expect(accesses).toEqual(['sandbox-access']);
  });

  it('Agent settings 层：会话键缺席时 settings onAsk 生效', async () => {
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'deny' } } });
    await reg(ctx, { name: 'asker2', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'asker2', args: {}, conversationId: 'user~x', agentId: 'alice' });
    expect(r.ok).toBe(false);
  });

  it('全局 config 层：无会话键无 settings → config[permission-gate].onAsk（第三层）', async () => {
    const { ctx } = await boot({ globalConfig: { settings: { 'permission-gate': { onAsk: 'deny' } } } });
    await reg(ctx, { name: 'asker3', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'asker3', args: {}, conversationId: 'user~x' });
    expect(r.ok).toBe(false);
  });

  it('四层缺省：有人会话全无设置 → 弹卡问人（缺省 ask）；批准放行', async () => {
    const { ctx } = await boot({ globalConfig: {} });
    await reg(ctx, { name: 'asker4', risk: () => 'ask' });
    const r = await runWithReply(ctx, { name: 'asker4', args: {}, conversationId: 'user~probe' });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(1); // 弹卡了
  });

  it('四层缺省：无人会话全无设置 → 拒（fail-closed 格）；文案归因到缺省层', async () => {
    const { ctx } = await boot({ globalConfig: {} });
    await reg(ctx, { name: 'asker5', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'asker5', args: {}, conversationId: 'alice~alice' });
    expect(r.ok).toBe(false);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0); // 无人桶不弹卡
    expect(r.error).toContain('缺省（四层均未配置）'); // 归因：缺省层落的 ask
    expect(r.error).toContain('无人类参与'); // fail-closed 语义
  });

  it('Agent settings 层 deny → 文案点名该层与单元文件路径', async () => {
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'deny' } } });
    await reg(ctx, { name: 'asker-layer', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'asker-layer', args: {}, conversationId: 'user~x', agentId: 'bob' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('agents/bob/permission-gate.json');
  });

  it('拒绝 → 拒绝执行；拒绝 answer 形状 false', async () => {
    const { ctx } = await boot();
    const probe = await await reg(ctx, { name: 'asked', risk: () => 'ask' });
    const r = await runWithReply(ctx, { name: 'asked', args: {} }, false);
    expect(r.ok).toBe(false);
    expect(probe.executed).toBe(0);
  });
});

describe('守护：full 只来自门——ask 恒走设置链', () => {
  it('ask 建议走设置链弹卡（有人桶缺省 ask）——无「档位免审」旁路', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'tiered-tool', needPermission: true });
    const r = await runWithReply(ctx, { name: 'tiered-tool', args: {}, conversationId: 'user~a', agentId: 'alice' });
    expect(r.ok).toBe(true);
    expect(probe.executed).toBe(1);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1); // 弹卡了
  });

  it('full 注入来自门路径：弹卡批准注 full（设置链 allow 注 sandbox；allow-full 注 full）', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'full-tool', needPermission: true });
    const r = await runWithReply(ctx, { name: 'full-tool', args: {}, conversationId: 'user~a', agentId: 'alice' });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });

  it('会话键 deny 压一切（设置链优先）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~a': { approval: 'deny' } } });
    const probe = await reg(ctx, { name: 'full-deny-key', needPermission: true });
    const r = await ctx.tools.execute({ name: 'full-deny-key', args: {}, conversationId: 'user~a', agentId: 'alice' });
    expect(r.ok).toBe(false);
    expect(probe.executed).toBe(0);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });
});

describe('无人桶 = 无人类参与（self/agent~agent/g~member）——预授权放行、缺省拒', () => {
  it('self 会话无预授权 ask 建议 → 拒（fail-closed，缺省链尾 deny）', async () => {
    const { ctx } = await boot();
    const probe = await await reg(ctx, { name: 'selftool', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'selftool', args: {}, conversationId: 'alice~alice' });
    expect(r.ok).toBe(false);
    expect(probe.executed).toBe(0);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('self 会话：会话键不参与（无人桶跳过第一层），Agent settings allow 才是解锁位', async () => {
    // 会话键 allow 写在无人桶上 = 被无视（残值不压 Agent 设置）
    const { ctx } = await boot({ convSettings: { 'alice~alice': { approval: 'allow' } } });
    const probe = await await reg(ctx, { name: 'selftool2', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'selftool2', args: {}, conversationId: 'alice~alice' });
    expect(r.ok).toBe(false); // 无 Agent 设置 → 链尾 deny（会话键 allow 未生效）
    expect(probe.executed).toBe(0);
    const { ctx: ctx2 } = await boot({
      convSettings: { 'alice~alice': { approval: 'deny' } }, // 残值 deny 同样无视
      agentSettings: { 'permission-gate': { onAsk: 'allow' } },
    });
    const probe2 = await reg(ctx2, { name: 'selftool3', risk: () => 'ask' });
    const r2v = await ctx2.tools.execute({ name: 'selftool3', args: {}, conversationId: 'alice~alice', agentId: 'alice' });
    expect(r2v.ok).toBe(true); // Agent settings allow 放行——无人桶唯一预授权位（执行身份 = alice；无身份 = 无 Agent 层）
    expect(probe2.executed).toBe(1);
  });

  it('news 现场：self 桶（news~news）+ Agent settings onAsk=allow → 放行（机制轮巡恢复）', async () => {
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'allow' } } });
    const probe = await reg(ctx, { name: 'news-patrol', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'news-patrol', args: {}, conversationId: 'news~news', agentId: 'news' });
    expect(r.ok).toBe(true); // 无人桶 + Agent settings allow → 放行
    expect(probe.executed).toBe(1);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0); // 无人桶不弹卡
  });

  it('agent~agent 会话（非 self）→ 恒无人：无预授权拒，Agent settings allow 放行', async () => {
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'allow' } } });
    await reg(ctx, { name: 'p2p-ask', risk: () => 'ask' });
    const r1v = await ctx.tools.execute({ name: 'p2p-ask', args: {}, conversationId: 'alice~bob', agentId: 'alice' });
    // Agent settings allow = 预授权 → 放行（不弹卡）
    expect(r1v.ok).toBe(true);
    const { ctx: ctx2 } = await boot();
    await reg(ctx2, { name: 'p2p-ask', risk: () => 'ask' });
    const r2v = await ctx2.tools.execute({ name: 'p2p-ask', args: {}, conversationId: 'alice~bob' });
    expect(r2v.ok).toBe(false); // 无预授权 → 无人桶 fail-closed
    expect(ctx2.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('群会话 g-<gid>~member → 恒无人：无预授权拒，全局 config allow 放行', async () => {
    const { ctx } = await boot({ globalConfig: { settings: { 'permission-gate': { onAsk: 'allow' } } } });
    await reg(ctx, { name: 'grp-ask', risk: () => 'ask' });
    const r1v = await ctx.tools.execute({ name: 'grp-ask', args: {}, conversationId: 'g-abc~news' });
    expect(r1v.ok).toBe(true); // 全局预授权 → 放行
    const { ctx: ctx2 } = await boot();
    await reg(ctx2, { name: 'grp-ask', risk: () => 'ask' });
    const r2v = await ctx2.tools.execute({ name: 'grp-ask', args: {}, conversationId: 'g-abc~news' });
    expect(r2v.ok).toBe(false); // 缺省 deny → 拒
  });

  it('有人桶（user~agent）缺省 ask 仍弹卡', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'human-ask', risk: () => 'ask' });
    const r = await runWithReply(ctx, { name: 'human-ask', args: {}, conversationId: 'alice~user' });
    expect(r.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
  });
});

describe('run 级批准缓存', () => {
  it('scope=run 批准后本轮第二次 ask 免问；before-run 后失效', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'twice', risk: () => 'ask' });
    const r1 = await runWithReply(ctx, { name: 'twice', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'run' });
    expect(r1.ok).toBe(true);
    // 第二次：同 run——免问直过
    const r2 = await ctx.tools.execute({ name: 'twice', args: {}, conversationId: 'user~a', runId: 'run-1' });
    expect(r2.ok).toBe(true);
    // before-run 清缓存：模拟新 run
    let afterRun: (() => Promise<unknown>) | null = null;
    ctx.on('loop/before-run', (c, n) => { afterRun = n; return n(); }, { description: 'test' });
    await (ctx as any).waterfall('loop/before-run', {}, async () => ({}));
    const r3 = await runWithReply(ctx, { name: 'twice', args: {}, conversationId: 'user~a', runId: 'run-2' }, { approved: true, scope: 'run' });
    expect(r3.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(2); // 两张卡（run-1 + run-2）
  });

  it('scope=call 批准仅本次——第二次同 run 仍问', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'callscope', risk: () => 'ask' });
    const r1 = await runWithReply(ctx, { name: 'callscope', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'call' });
    expect(r1.ok).toBe(true);
    const r2 = await runWithReply(ctx, { name: 'callscope', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'call' });
    expect(r2.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(2);
  });

  it('run 缓存命中注入 sandbox-access（免问 ≠ 免检）；首批准弹卡仍 full', async () => {
    const { ctx } = await boot();
    const accesses: unknown[] = [];
    const f = ctx.plugin({ name: 'ac-test-runscope-probe', inject: ['tools'], apply(c: Context) {
      c.tools.register({
        name: 'runscope-probe',
        needPermission: true,
        execute: (_args, call) => { accesses.push(call.access); return { ok: true }; },
      });
    } });
    await f;
    booted.at(-1)!.fibers.push(f);
    const r1 = await runWithReply(ctx, { name: 'runscope-probe', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'run' });
    expect(r1.ok).toBe(true);
    // 第二次同 run：免问直过（无新卡）但注入 sandbox-access（后续
    // 命令人未逐条看过，边界检查照跑；首条是弹卡批准的知情 full）
    const r2 = await ctx.tools.execute({ name: 'runscope-probe', args: {}, conversationId: 'user~a', runId: 'run-1' });
    expect(r2.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
    expect(accesses).toEqual(['full-access', 'sandbox-access']);
  });
});

describe('提权注入：批准 = 单次按 full 执行', () => {
  it('批准后 execution.call.access = full-access（工具体可见）', async () => {
    const { ctx } = await boot();
    let seenAccess: unknown;
    ctx.tools.register({
      name: 'elev',
      needPermission: true,
      execute: (_args, call) => { seenAccess = call.access; return { ok: true }; },
    });
    const r = await runWithReply(ctx, { name: 'elev', args: {} });
    expect(r.ok).toBe(true);
    expect(seenAccess).toBe('full-access');
  });
});

describe('注入分级：预授权 ≠ 解除检查', () => {
  it('预授权（会话键 allow）下 ask 工具拿 sandbox-access：isFullAccessCall 判 false——executor 命令扫描/写白名单照拦', async () => {
    const { ctx } = await boot({ convSettings: { 'user~attacker': { approval: 'allow' } } });
    let seenAccess: unknown;
    const f = ctx.plugin({ name: 'ac-test-varprobe', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'varprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const r = await ctx.tools.execute({ name: 'varprobe', args: {}, conversationId: 'user~attacker' });
    expect(r.ok).toBe(true);
    expect(seenAccess).toBe('sandbox-access'); // 变量拼接命令（risk 恒 ask）预授权下只拿 sandbox-access，不因预授权拿 full 免检
  });

  it('弹卡批准仍是 full（知情授权）——预授权与弹卡分级存在', async () => {
    const { ctx } = await boot();
    let seenAccess: unknown;
    const f = ctx.plugin({ name: 'ac-test-cardprobe', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'cardprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const r = await runWithReply(ctx, { name: 'cardprobe', args: {}, conversationId: 'user~a' });
    expect(r.ok).toBe(true);
    expect(seenAccess).toBe('full-access');
  });
});

describe('per-step 生效：会话键 approval 选择即写 → 门下一调用即见', () => {
  // 生产链路：门 onAskOf 逐 tool call 读 effective（无缓存）+ 服务/shim 现读
  // 文件——选择即写落盘即生效。本组用 ConvSettingsStub 可写 Map 模拟
  // mid-run 改值（与 ConvSettingsService 现读不缓存同构）。
  it('mid-run 改 deny：下一个 tool call 立即被拒（不等待 run 边界）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~a': {} } });
    await reg(ctx, { name: 'perstep', risk: () => 'ask' });
    // 首调用：无覆盖 → 默认 ask → 弹卡批准（scope=run——本轮全免）
    const r1 = await runWithReply(ctx, { name: 'perstep', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'run' });
    expect(r1.ok).toBe(true);
    // mid-run：用户改 approval=deny（选择即写落盘）
    ((ctx as any).convSettings as ConvSettingsStub).store.set('user~a', { approval: 'deny' });
    // 下一个 tool call（同 run——runApproved 缓存在场）：设置链在缓存检查
    // **之前**求值 → deny 立即压过 run 缓存，工具被拒
    const r2 = await ctx.tools.execute({ name: 'perstep', args: {}, conversationId: 'user~a', runId: 'run-1' });
    expect(r2.ok).toBe(false);
    expect((r2 as { error?: string }).error).toMatch(/设置拒绝/);
  });

  it('mid-run 改 allow：下一个 tool call 免弹卡直通（sandbox-access——预授权分级）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~a': {} } });
    let seenAccess: unknown;
    const f = ctx.plugin({ name: 'ac-test-allowprobe', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'allowprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const r1 = await runWithReply(ctx, { name: 'allowprobe', args: {}, conversationId: 'user~a', runId: 'run-1' }, { approved: true, scope: 'call' });
    expect(r1.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
    // mid-run：用户改 approval=allow（选择即写落盘）
    ((ctx as any).convSettings as ConvSettingsStub).store.set('user~a', { approval: 'allow' });
    // 下一个 tool call：免弹卡直通 + sandbox-access（预授权分级）
    const r2 = await ctx.tools.execute({ name: 'allowprobe', args: {}, conversationId: 'user~a', runId: 'run-1' });
    expect(r2.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1); // 无新卡
    expect(seenAccess).toBe('sandbox-access');
  });

  it('四档：allow-full 免卡注 full-access；allow-sandbox/存量 allow 注 sandbox-access', async () => {
    // allow-full：免弹卡 + full（越沙箱——工具体可见 access 档）
    {
      const { ctx } = await boot({ convSettings: { 'user~a': { approval: 'allow-full' } } });
      let seenAccess: unknown;
      const f = ctx.plugin({ name: 'ac-test-fullprobe', inject: ['tools'], apply(c: Context) {
        c.tools.register({ name: 'fullprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
      } });
      await f; booted.at(-1)!.fibers.push(f);
      const r = await ctx.tools.execute({ name: 'fullprobe', args: {}, conversationId: 'user~a' });
      expect(r.ok).toBe(true);
      expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(0); // 无卡
      expect(seenAccess).toBe('full-access');
    }
    // allow-sandbox（新词）：免弹卡 + sandbox 档
    {
      const { ctx } = await boot({ convSettings: { 'user~a': { approval: 'allow-sandbox' } } });
      let seenAccess: unknown;
      const f = ctx.plugin({ name: 'ac-test-sbprobe', inject: ['tools'], apply(c: Context) {
        c.tools.register({ name: 'sbprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
      } });
      await f; booted.at(-1)!.fibers.push(f);
      const r = await ctx.tools.execute({ name: 'sbprobe', args: {}, conversationId: 'user~a' });
      expect(r.ok).toBe(true);
      expect(seenAccess).toBe('sandbox-access');
    }
    // 存量 'allow'（旧前端/历史落盘）：读侧映射 allow-sandbox——保守兼容
    {
      const { ctx } = await boot({ convSettings: { 'user~a': { approval: 'allow' } } });
      let seenAccess: unknown;
      const f = ctx.plugin({ name: 'ac-test-legacyprobe', inject: ['tools'], apply(c: Context) {
        c.tools.register({ name: 'legacyprobe', risk: () => 'ask', execute: (_a, call) => { seenAccess = call.access; return { ok: true }; } });
      } });
      await f; booted.at(-1)!.fibers.push(f);
      const r = await ctx.tools.execute({ name: 'legacyprobe', args: {}, conversationId: 'user~a' });
      expect(r.ok).toBe(true);
      expect(seenAccess).toBe('sandbox-access'); // 不是 full——存量会话不一夜全权
    }
  });

  it('run 缓存不读设置链——scope=run 批准后改回 ask：仍免问（正交共存）', async () => {
    const { ctx } = await boot({ convSettings: { 'user~a': {} } });
    await reg(ctx, { name: 'orth', risk: () => 'ask' });
    const r1 = await runWithReply(ctx, { name: 'orth', args: {}, conversationId: 'user~a', runId: 'r1' }, { approved: true, scope: 'run' });
    expect(r1.ok).toBe(true);
    // mid-run：用户改 approval=ask（既非 allow 也非 deny——回默认弹卡面）
    ((ctx as any).convSettings as ConvSettingsStub).store.set('user~a', { approval: 'ask' });
    // 同 run 下一调用：onAskOf 返回 ask → 进入缓存检查 → 命中 → 免问直过
    const r2 = await ctx.tools.execute({ name: 'orth', args: {}, conversationId: 'user~a', runId: 'r1' });
    expect(r2.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1); // 无新卡
  });
});

// 持久两层第四档 allow-full——运营者在设置里显式选的全权预授权：免卡注
// full-access；门侧归一函数同源（unitOnAsk）。委派子任务臂不继承 Agent / 全局层。
describe('持久层 allow-full：免卡注 full-access', () => {
  const fullGlobal = { settings: { 'permission-gate': { onAsk: 'allow-full' } } };

  /** 注册 ask 级探针——工体内记录 call.access（门注入的档位对工具体可见） */
  async function accessProbe(ctx: Context, name: string): Promise<{ accesses: unknown[] }> {
    const accesses: unknown[] = [];
    const f = ctx.plugin({ name: 'ac-test-' + name, inject: ['tools'], apply(c: Context) {
      c.tools.register({ name, risk: () => 'ask', execute: (_a, call) => { accesses.push(call.access); return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    return { accesses };
  }

  it('有人会话与无人桶同款：无卡直通 + full-access（工具体可见）', async () => {
    const { ctx } = await boot({ globalConfig: fullGlobal });
    const { accesses } = await accessProbe(ctx, 'gfull');
    const human = await ctx.tools.execute({ name: 'gfull', args: {}, conversationId: 'user~a' });
    expect(human.ok).toBe(true);
    const unattended = await ctx.tools.execute({ name: 'gfull', args: {}, conversationId: 'g-abc~news' });
    expect(unattended.ok).toBe(true); // 预授权在无人桶同样生效
    expect(accesses).toEqual(['full-access', 'full-access']);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(0);
  });

  it('更特异的层胜：会话键显式 ask → 照常弹卡；Agent 层 allow → 强度钉回 sandbox-access', async () => {
    {
      const { ctx } = await boot({ convSettings: { 'user~a': { approval: 'ask' } }, globalConfig: fullGlobal });
      await reg(ctx, { name: 'gfull-sess', risk: () => 'ask' });
      const r = await runWithReply(ctx, { name: 'gfull-sess', args: {}, conversationId: 'user~a' });
      expect(r.ok).toBe(true);
      expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1); // 会话键 ask 压过全局全权
    }
    {
      const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'allow' } }, globalConfig: fullGlobal });
      const { accesses } = await accessProbe(ctx, 'gfull-agent');
      const r = await ctx.tools.execute({ name: 'gfull-agent', args: {}, conversationId: 'user~a', agentId: 'alice' });
      expect(r.ok).toBe(true);
      expect(accesses).toEqual(['sandbox-access']);
    }
  });

  it('Agent 层认 allow-full（持久两层同值域）：免卡注 full-access——有人会话与自会话同款；全局层被更特异的 Agent 层压过', async () => {
    const { ctx } = await boot({
      agentSettings: { 'permission-gate': { onAsk: 'allow-full' } },
      globalConfig: { settings: { 'permission-gate': { onAsk: 'ask' } } },
    });
    const { accesses } = await accessProbe(ctx, 'gfull-agent');
    const human = await ctx.tools.execute({ name: 'gfull-agent', args: {}, conversationId: 'user~a', agentId: 'alice' });
    expect(human.ok).toBe(true);
    const self = await ctx.tools.execute({ name: 'gfull-agent', args: {}, conversationId: 'alice~alice', agentId: 'alice' });
    expect(self.ok).toBe(true);
    expect(accesses).toEqual(['full-access', 'full-access']);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(0);
  });

  it('Agent 层不认的词仍跳层：bogus → 全局 ask → 弹卡；归因全局层（全局 deny 的 veto 文案带层名）', async () => {
    {
      const { ctx } = await boot({
        agentSettings: { 'permission-gate': { onAsk: 'bogus' } },
        globalConfig: { settings: { 'permission-gate': { onAsk: 'ask' } } },
      });
      await reg(ctx, { name: 'gfull-skip', risk: () => 'ask' });
      const r = await runWithReply(ctx, { name: 'gfull-skip', args: {}, conversationId: 'user~a', agentId: 'alice' });
      expect(r.ok).toBe(true);
      expect(ctx.durableInteraction.list({ kind: 'approval' }).length).toBe(1);
    }
    {
      const { ctx } = await boot({
        agentSettings: { 'permission-gate': { onAsk: 'bogus' } },
        globalConfig: { settings: { 'permission-gate': { onAsk: 'deny' } } },
      });
      await reg(ctx, { name: 'gfull-skip-deny', risk: () => 'ask' });
      const r = await ctx.tools.execute({ name: 'gfull-skip-deny', args: {}, conversationId: 'user~a', agentId: 'alice' });
      expect(r.ok).toBe(false);
      expect(r.error).toContain('裁决层：全局 config（config.json settings.permission-gate.onAsk）'); // 跳层后命中全局层——归因不是缺省层
    }
  });

  it('Agent 层 allow-full 不被委派子任务继承：快照未设 → ask → 无人桶 fail-closed', async () => {
    const { ctx } = await boot({
      agentSettings: { 'permission-gate': { onAsk: 'allow-full' } },
      globalConfig: {},
      conversationSnapshots: { '01a23188-0000-4000-8000-000000000000': {} },
    });
    await reg(ctx, { name: 'gfull-agent-sub', risk: () => 'ask' });
    const r = await ctx.tools.execute({
      name: 'gfull-agent-sub', args: {}, conversationId: '01a23188-0000-4000-8000-000000000000', agentId: 'alice', origin: 'subagent',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未设——');
    expect(r.error).toContain('无人类参与');
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('委派子任务不继承：快照未设 → ask → 无人桶 fail-closed', async () => {
    const { ctx } = await boot({ globalConfig: fullGlobal, conversationSnapshots: { '01a23188-0000-4000-8000-000000000000': {} } });
    await reg(ctx, { name: 'gfull-sub', risk: () => 'ask' });
    const r = await ctx.tools.execute({
      name: 'gfull-sub', args: {}, conversationId: '01a23188-0000-4000-8000-000000000000', agentId: 'probe-agent', origin: 'subagent',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未设——'); // 归因快照层——全局全权未参与裁决
    expect(r.error).toContain('无人类参与');
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  // fail-closed 文案的解锁指引按裁决臂分叉。同壳子任务臂只认 spawn 时
  // 固化的发起会话 approval 快照——「任一层设 allow 可解锁」对它是假话（运营者
  // 改了 Agent / 全局层也无效，Agent 据此盲等）。
  it('同壳子任务臂 fail-closed 文案指向快照解锁（不误导三层）', async () => {
    const { ctx } = await boot({ globalConfig: fullGlobal, conversationSnapshots: { '01a23188-0000-4000-8000-000000000001': {} } });
    await reg(ctx, { name: 'gfull-sub-unlock', risk: () => 'ask' });
    const r = await ctx.tools.execute({
      name: 'gfull-sub-unlock', args: {}, conversationId: '01a23188-0000-4000-8000-000000000001', agentId: 'probe-agent', origin: 'subagent',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('只认 spawn 时固化的发起会话审批快照');
    expect(r.error).not.toContain('任一层设 allow 可解锁');
  });

  it('标准链臂 fail-closed 文案维持三层指引（不被子任务臂分叉污染）', async () => {
    const { ctx } = await boot({ globalConfig: {}, conversationSnapshots: {} });
    await reg(ctx, { name: 'gfull-std-unlock', risk: () => 'ask' });
    // uuid 会话 + origin 缺席 = 存量形态（键形降级判有人）——须带 origin 才进无人桶
    const r = await ctx.tools.execute({
      name: 'gfull-std-unlock', args: {}, conversationId: '01a23188-0000-4000-8000-000000000002', agentId: 'probe-agent', origin: 'job',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('任一层设 allow 可解锁');
    expect(r.error).not.toContain('只认 spawn 时固化的发起会话审批快照');
  });
});

// 等待面与 call.signal 竞速——等审批处 stop 即生效（否则 run 停在 mapLimit
// 的 Promise.all 上无人能收束）。stop 不关卡——卡片是可恢复检查点，批准后由
// 续跑 run 以回放步兑现。
describe('等待面：中止信号竞速（不关卡）', () => {
  const stopReason = () => new DOMException('stop 请求', 'AbortError');

  it('等审批处 abort → 限时返回 aborted；卡**仍 pending**（检查点留存）；after-execute 恰一次带「未执行」；工具体未执行', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'probe-abort', needPermission: true });
    const events: Array<{ call: Record<string, unknown>; result: Record<string, unknown> }> = [];
    ctx.on('tool/after-execute', (call: Record<string, unknown>, result: Record<string, unknown>) => {
      events.push({ call, result });
    });
    const ctrl = new AbortController();
    const p = ctx.tools.execute({
      name: 'probe-abort', args: {}, conversationId: 'user~probe', agentId: 'probe-agent',
      runId: 'run-a1', toolCallId: 'call_a1', signal: ctrl.signal,
    });
    for (let i = 0; i < 100; i++) {
      if (ctx.durableInteraction.listOpen({ kind: 'approval' }).length > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(1);
    expect(probe.executed).toBe(0);
    ctrl.abort(stopReason());
    const r = await Promise.race([p, new Promise((res) => setTimeout(() => res('TIMEOUT'), 1000))]);
    expect(r).not.toBe('TIMEOUT');
    const out = r as { ok: boolean; error?: string };
    expect(out.ok).toBe(false);
    expect(String(out.error)).toContain('审批等待期间 run 被中断');
    expect(String(out.error)).toContain('工具未执行');
    expect(probe.executed).toBe(0); // 门在工具体之前：确定未执行
    // veto 路径补发 after-execute → 账本落显式结果行
    expect(events).toHaveLength(1);
    expect(events[0]!.call.toolCallId).toBe('call_a1');
    expect(String(events[0]!.result.error)).toContain('工具未执行');
    // stop 不关卡——卡片 pending 留存 = 可恢复检查点；run 随之
    // interrupted 收束（veto 落未执行结果行）
    const rec = ctx.durableInteraction.list({ kind: 'approval' })[0]!;
    expect(rec.state).toBe('pending');
    expect((rec.payload as { checkpoint?: unknown }).checkpoint).toEqual({ run: 'run-a1', step: -1, toolCallId: 'call_a1' });
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(1);
  });

  it('进入等待前 signal 已中止 → 不开卡直接 veto（无悬置卡）', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'probe-pre-abort', needPermission: true });
    const ctrl = new AbortController();
    ctrl.abort(stopReason());
    const r = await ctx.tools.execute({
      name: 'probe-pre-abort', args: {}, conversationId: 'user~probe', agentId: 'probe-agent',
      runId: 'run-a2', toolCallId: 'call_a2', signal: ctrl.signal,
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('审批等待期间 run 被中断');
    expect(probe.executed).toBe(0);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(0);
  });

  it('批准先于中止到达 → 中止不关卡（done 已落定），放行语义不变', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'probe-race', needPermission: true });
    const ctrl = new AbortController();
    const p = ctx.tools.execute({
      name: 'probe-race', args: {}, conversationId: 'user~probe', agentId: 'probe-agent',
      runId: 'run-a3', toolCallId: 'call_a3', signal: ctrl.signal,
    });
    for (let i = 0; i < 100; i++) {
      if (ctx.durableInteraction.listOpen({ kind: 'approval' }).length > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const open = ctx.durableInteraction.listOpen({ kind: 'approval' })[0]!;
    ctx.durableInteraction.reply(open.id, { approved: true, scope: 'call' } as never); // replied 同步消费 → finish(approved)
    ctrl.abort(stopReason()); // 之后到达的中止：onAbort 见 done 直接返回
    const r = await p;
    expect(r.ok).toBe(true);
    expect(probe.executed).toBe(1);
    // 批准已被等待方兑现 → close('consumed')（否则停在 answered，壳
    // 重启后被 replayAnsweredApprovals 误重放）。中止本身仍不关卡：落定的是
    // 批准，关卡的是兑现
    expect(ctx.durableInteraction.get(open.id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });

  it('无 signal 的调用照常等待——存量直调路径不变', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'probe-nosig', needPermission: true });
    const r = await runWithReply(ctx, { name: 'probe-nosig', args: {}, conversationId: 'user~probe', runId: 'run-a4' });
    expect(r.ok).toBe(true);
    expect(probe.executed).toBe(1);
    expect(ctx.durableInteraction.list({ kind: 'approval' })[0]).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });
});

// 按身份附着——同身份（会话键 + 工具名 + 参数深等）的
// 未关闭卡在场 → 复用，不开新卡。
describe('按身份附着', () => {
  it('另一 run 重发同身份调用 → 附着到同一张卡；批准后两个等待方各自放行', async () => {
    const { ctx } = await boot();
    const probe = await reg(ctx, { name: 'probe-attach', needPermission: true });
    const p1 = ctx.tools.execute({
      name: 'probe-attach', args: { a: 1 }, conversationId: 'user~attach', agentId: 'probe-agent',
      runId: 'run-at1', toolCallId: 'call_at1',
    });
    for (let i = 0; i < 100; i++) {
      if (ctx.durableInteraction.listOpen({ kind: 'approval' }).length > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const p2 = ctx.tools.execute({
      name: 'probe-attach', args: { a: 1 }, conversationId: 'user~attach', agentId: 'probe-agent',
      runId: 'run-at2', toolCallId: 'call_at2',
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(1);
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(1);
    ctx.durableInteraction.reply(ctx.durableInteraction.listOpen({ kind: 'approval' })[0]!.id, { approved: true, scope: 'call' } as never);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(probe.executed).toBe(2); // 各自的调用各执行一次（附着 ≠ 转授：两个等待方都是真实的在途调用）
    // 附着的卡同被兑现 → consumed；关卡不改变另一等待方的结论
    //（两方在同一 replied 扇出里各自 finish，closed 事件到达时 done 已落定）
    expect(ctx.durableInteraction.list({ kind: 'approval' })[0]).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });
});

// 兑现分支——回放步的调用带 meta.approvalOf。
describe('兑现分支', () => {
  /** 预置一张 answered-批准卡（带 checkpoint） */
  function seedApproved(ctx: Context, over: Record<string, unknown> = {}): string {
    const rec = ctx.durableInteraction.open({
      key: 'user~redeem', kind: 'approval', owner: 'probe-agent',
      payload: { tool: 'probe-redeem', args: { cmd: 'dir' }, checkpoint: { run: 'run-x', step: 0, toolCallId: 'call_x' }, ...over } as never,
      correlationId: 'call_x',
    });
    ctx.durableInteraction.reply(rec.id, { approved: true, scope: 'call' });
    return rec.id;
  }
  it('合法 → 兑现：close(consumed) + 工具体可见 full-access + 执行恰一次；二次重放 → veto「已失效」', async () => {
    const { ctx } = await boot();
    let access: unknown;
    const f = ctx.plugin({
      name: 'ac-test-redeem',
      inject: ['tools'],
      apply(c: Context) {
        c.tools.register({ name: 'probe-redeem', needPermission: true, execute: (_a: unknown, call: { access?: unknown }) => { access = call.access; return { ok: true }; } });
      },
    });
    await f;
    booted.at(-1)!.fibers.push(f);
    const id = seedApproved(ctx);
    const r = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'dir' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-redeem', toolCallId: 'call_new', meta: { approvalOf: id },
    });
    expect(r.ok).toBe(true);
    expect(access).toBe('full-access');
    expect(ctx.durableInteraction.get(id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
    // 二次重放（同 id 再来）：记录已关闭 → veto，不二次执行
    const r2 = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'dir' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-redeem2', toolCallId: 'call_new2', meta: { approvalOf: id },
    });
    expect(r2.ok).toBe(false);
    expect(String(r2.error)).toContain('批准已失效');
  });
  it('非法四态 → veto：无 checkpoint / 身份不符（改参）/ 非 answered-批准 / 记录缺席', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'probe-redeem', needPermission: true });
    const noCp = seedApproved(ctx, { checkpoint: undefined });
    // 改参：approvalOf 指向批准记录，但本次调用参数不同 → 身份不一致
    const r1 = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'other' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-r1', toolCallId: 'c1', meta: { approvalOf: noCp },
    });
    expect(r1.ok).toBe(false);
    expect(String(r1.error)).toContain('批准已失效');
    // 纯「身份不符」：带 checkpoint 但参数不同
    const withCp = seedApproved(ctx);
    const r2 = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'other' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-r2', toolCallId: 'c2', meta: { approvalOf: withCp },
    });
    expect(r2.ok).toBe(false);
    expect(String(r2.error)).toContain('批准已失效');
    // 非 answered-批准（拒绝）
    const rec = ctx.durableInteraction.open({
      key: 'user~redeem', kind: 'approval', owner: 'probe-agent',
      payload: { tool: 'probe-redeem', args: { cmd: 'dir' }, checkpoint: { run: 'run-y', step: 0, toolCallId: 'call_y' } } as never,
    });
    ctx.durableInteraction.reply(rec.id, { approved: false });
    const r3 = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'dir' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-r3', toolCallId: 'c3', meta: { approvalOf: rec.id },
    });
    expect(r3.ok).toBe(false);
    expect(String(r3.error)).toContain('批准已失效');
    // 记录缺席
    const r4 = await ctx.tools.execute({
      name: 'probe-redeem', args: { cmd: 'dir' }, conversationId: 'user~redeem', agentId: 'probe-agent',
      runId: 'run-r4', toolCallId: 'c4', meta: { approvalOf: 'dur-absent' },
    });
    expect(r4.ok).toBe(false);
    expect(String(r4.error)).toContain('批准已失效');
  });
});

// 可达判定走 humanReachOf——键形 + 会话身份（call.sessionOrigin）+ 本轮说话人
// （call.source）三事实派生；noReply deadline 只挂「未确证可达」档；裁决臂键
// sessionOrigin（事件轮落进 subagent 会话不漏标准链）。
describe('可达矩阵（humanReachOf 三档）与 noReply 档', () => {
  const UUID_T = '01a31889-0000-4000-8000-000000000001';
  const UUID_I = '01a31889-0000-4000-8000-000000000002';
  const UUID_S = '01a31889-0000-4000-8000-000000000003';
  const UUID_D = '01a31889-0000-4000-8000-000000000004';
  const UUID_L = '01a31889-0000-4000-8000-000000000005';

  /** 开卡 → 读 payload → 批准 → 返回 {result, payload} */
  async function approveInspecting(ctx: Context, call: Record<string, unknown>) {
    const p = ctx.tools.execute(call as never);
    for (let i = 0; i < 100; i++) {
      if (ctx.durableInteraction.listOpen({ kind: 'approval' }).length > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const open = ctx.durableInteraction.listOpen({ kind: 'approval' });
    const payload = open[0]?.payload as Record<string, unknown> | undefined;
    if (open.length > 0) ctx.durableInteraction.reply(open[0]!.id, { approved: true, scope: 'call' } as never);
    return { result: await p, payload, opened: open.length };
  }

  it('任务会话里运营者刚说话：sessionOrigin=task ∧ source=user → 开卡、无 noReply deadline、批准放行', async () => {
    const { ctx } = await boot({ conversationSnapshots: { [UUID_T]: {} } });
    await reg(ctx, { name: 'probe-h1', needPermission: true });
    const { result, payload, opened } = await approveInspecting(ctx, {
      name: 'probe-h1', args: {}, conversationId: UUID_T, agentId: 'probe-agent', runId: 'r-h1', toolCallId: 'c-h1',
      origin: 'direct', sessionOrigin: 'task', source: 'user',
    });
    expect(opened).toBe(1);
    expect(payload?.noReply).toBeUndefined();
    expect(payload?.noReplyDeadlineMs).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it('任务会话 Agent 续投轮：sessionOrigin=task ∧ source=agent → 不可达 fail-closed（委派只认发起会话授权）', async () => {
    const { ctx } = await boot({ conversationSnapshots: { [UUID_T]: {} } });
    await reg(ctx, { name: 'probe-t-agent', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-t-agent', args: {}, conversationId: UUID_T, agentId: 'probe-agent',
      origin: 'task', sessionOrigin: 'task', source: 'agent',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('无人类参与');
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('判定会话：IM 来信轮不可达（source=event，臂键 sessionOrigin=inbound 走模板快照臂）；运营者介入可达', async () => {
    const first = await boot({ conversationSnapshots: { [UUID_I]: { approval: 'deny' } } });
    await reg(first.ctx, { name: 'probe-inb-deny', needPermission: true });
    const r1 = await first.ctx.tools.execute({
      name: 'probe-inb-deny', args: {}, conversationId: UUID_I, agentId: 'probe-agent',
      origin: 'direct', sessionOrigin: 'inbound', source: 'user', // 本轮来由与臂键无关：臂按会话身份
    });
    expect(r1.ok).toBe(false);
    expect(String(r1.error)).toContain('任务会话 approval（快照·模板物化）');
    const { ctx } = await boot({ conversationSnapshots: { [UUID_I]: {} } });
    await reg(ctx, { name: 'probe-inb', needPermission: true });
    const r2 = await ctx.tools.execute({
      name: 'probe-inb', args: {}, conversationId: UUID_I, agentId: 'probe-agent',
      origin: 'inbound', sessionOrigin: 'inbound', source: 'event',
    });
    expect(r2.ok).toBe(false);
    expect(String(r2.error)).toContain('无人类参与');
    const { result, payload } = await approveInspecting(ctx, {
      name: 'probe-inb', args: {}, conversationId: UUID_I, agentId: 'probe-agent', runId: 'r-inb', toolCallId: 'c-inb',
      origin: 'direct', sessionOrigin: 'inbound', source: 'user',
    });
    expect(payload?.noReply).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it('臂键 sessionOrigin：subagent 会话里的事件轮（origin=timer）仍走快照臂——未设 → ask → 不可达 veto（不漏标准链吃 Agent 层 allow）', async () => {
    const { ctx } = await boot({
      agentSettings: { 'permission-gate': { onAsk: 'allow' } },
      globalConfig: {},
      conversationSnapshots: { [UUID_S]: {} },
    });
    await reg(ctx, { name: 'probe-arm', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-arm', args: {}, conversationId: UUID_S, agentId: 'probe-agent',
      origin: 'timer', sessionOrigin: 'subagent', source: 'event',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('只认 spawn 时固化的发起会话审批快照'); // 子任务臂文案
  });

  it('快照缺席（存量 uuid）∧ source=user → 开卡但挂 noReply deadline（未确证档）；∧ source=agent → 不可达', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'probe-legacy-u', needPermission: true });
    const { payload, opened } = await approveInspecting(ctx, {
      name: 'probe-legacy-u', args: {}, conversationId: UUID_L, agentId: 'probe-agent', runId: 'r-lu', toolCallId: 'c-lu',
      origin: 'direct', source: 'user',
    });
    expect(opened).toBe(1);
    expect(payload?.noReply).toBe(true);
    expect(typeof payload?.noReplyDeadlineMs).toBe('number');
    await reg(ctx, { name: 'probe-legacy-a', needPermission: true });
    const r = await ctx.tools.execute({
      name: 'probe-legacy-a', args: {}, conversationId: UUID_L, agentId: 'probe-agent',
      origin: 'mechanism', source: 'agent',
    });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('无人类参与');
  });

  it('群成员流恒不开卡：名册在册 → 用户 / Agent 发言均不可达；名册缺席退词法同判', async () => {
    const { ctx } = await boot();
    const f = ctx.plugin(class extends Service {
      constructor(c: Context) { super(c, 'group'); }
      get(id: string) { return id === 'g-mkt' ? { id, name: 'mkt', members: ['alpha', 'beta'] } : undefined; }
    });
    await f; booted.at(-1)!.fibers.push(f);
    await reg(ctx, { name: 'probe-grp', needPermission: true });
    for (const source of ['user', 'agent']) {
      const r = await ctx.tools.execute({
        name: 'probe-grp', args: {}, conversationId: 'g-mkt~alpha', agentId: 'alpha',
        origin: 'direct', source,
      });
      expect(r.ok).toBe(false);
      expect(String(r.error)).toContain('无人类参与');
    }
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('single 会话里的 timer 轮：sessionOrigin=direct ∧ source=event → 可达开卡（用户开的会话，含机制轮）', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'probe-h6', needPermission: true });
    const { result, payload } = await approveInspecting(ctx, {
      name: 'probe-h6', args: {}, conversationId: UUID_D, agentId: 'probe-agent', runId: 'r-h6', toolCallId: 'c-h6',
      origin: 'timer', sessionOrigin: 'direct', source: 'event',
    });
    expect(payload?.noReply).toBeUndefined();
    expect(result.ok).toBe(true);
  });
});

describe('ENV_APPROVAL 段（环境事实段）', () => {
  const UUID_S = '01a31889-0000-4000-8000-000000000005';
  const REQ = { agent: 'probe-agent', conversationId: UUID_S, sessionOrigin: 'direct' as const };

  /** 注册工具（可带 modeEntry / needPermission——程序化面门控展开与受门管辖判定用） */
  async function regTool(ctx: Context, def: { name: string; modeEntry?: string; needPermission?: boolean }) {
    const f = ctx.plugin({
      name: 'ac-test-' + def.name,
      inject: ['tools'],
      apply(c: Context) {
        c.tools.register({ name: def.name, ...(def.modeEntry !== undefined ? { modeEntry: def.modeEntry } : {}), ...(def.needPermission !== undefined ? { needPermission: def.needPermission } : {}), execute: () => ({ ok: true }) });
      },
    });
    await f;
    booted.at(-1)!.fibers.push(f);
  }

  /** 启动 + 注册受门管辖的 read（面内「有门」的最小形态）→ 段 provider */
  async function bootWithRead(opts: BootOpts = {}) {
    const { ctx } = await boot(opts);
    await regTool(ctx, { name: 'read', needPermission: true });
    return ((ctx as any).agentLoop as StubAgentLoopService).sections.get('ENV_APPROVAL')!;
  }

  it('面内无受门管辖的工具 → 零贡献；在场 → 出段：首句即本会话生效档位 + 裁决层（四层缺省 = ask）', async () => {
    const { ctx } = await boot({ globalConfig: {} });
    const section = ((ctx as any).agentLoop as StubAgentLoopService).sections.get('ENV_APPROVAL')!;
    expect(section).toBeDefined();
    await regTool(ctx, { name: 'ask_questions' }); // 无 risk / needPermission：门视野外
    expect(section.text({ ...REQ, tools: ['ask_questions'] })).toBe('');
    expect(section.text({ ...REQ, tools: [] })).toBe('');
    await regTool(ctx, { name: 'read', needPermission: true });
    const text = section.text({ ...REQ, tools: ['read'] });
    expect(text.startsWith('[审批档位] 本会话生效 ask（裁决层：缺省（四层均未配置））。')).toBe(true);
    expect(text).toContain('弹审批卡问人'); // direct 会话 = 有人
    expect(text).not.toContain('fail-closed');
    expect(text).toContain('[工作目录]'); // read 在场 → 路径轴事实
    expect(text).toContain('不可借命令工具绕过');
    expect(text).toContain('「越界 / 白名单」= 路径轴');
  });

  it('档位随设置链现算：会话键 allow-full / Agent 层 deny / 全局层 allow——裁决层归因进正文，处置句随档位', async () => {
    const a = await bootWithRead({ convSettings: { [UUID_S]: { approval: 'allow-full' } } });
    const ta = a.text({ ...REQ, tools: ['read'] });
    expect(ta).toContain('本会话生效 allow-full（裁决层：会话键 approval（' + UUID_S + '） = allow-full）');
    expect(ta).toContain('越过沙箱白名单');
    expect(ta).not.toContain('弹审批卡');
    const b = await bootWithRead({ agentSettings: { 'permission-gate': { onAsk: 'deny' } } });
    const tb = b.text({ ...REQ, tools: ['read'] });
    expect(tb).toContain('本会话生效 deny（裁决层：');
    expect(tb).toContain('一律拒绝');
    const c = await bootWithRead({ globalConfig: { settings: { 'permission-gate': { onAsk: 'allow' } } } });
    const tc = c.text({ ...REQ, tools: ['read'] });
    expect(tc).toContain('本会话生效 allow（裁决层：全局 config（config.json settings.permission-gate.onAsk））');
    expect(tc).toContain('免卡放行，沙箱白名单照查');
  });

  it('可达按会话级判（不含本轮说话人）：群成员流 / 无会话键 = 不弹卡直接拒；入向判定会话 = 机制轮 fail-closed', async () => {
    const section = await bootWithRead({ globalConfig: {} });
    expect(section.text({ ...REQ, conversationId: 'g1~member', tools: ['read'] })).toContain('不弹卡、直接拒绝');
    expect(section.text({ agent: 'probe-agent', tools: ['read'] })).toContain('不弹卡、直接拒绝');
    const inbound = section.text({ ...REQ, sessionOrigin: 'inbound', tools: ['read'] });
    expect(inbound).toContain('仅运营者本轮发言时弹审批卡');
    expect(inbound).toContain('fail-closed');
  });

  it('子任务臂：档位读发起会话 approval 快照；快照未设 = ask，不落 Agent / 全局层', async () => {
    const a = await bootWithRead({ conversationSnapshots: { [UUID_S]: { approval: 'allow-sandbox' } } });
    expect(a.text({ ...REQ, sessionOrigin: 'subagent', tools: ['read'] })).toContain('本会话生效 allow（裁决层：发起会话 approval（快照）');
    const b = await bootWithRead({ globalConfig: { settings: { 'permission-gate': { onAsk: 'allow' } } } });
    const tb = b.text({ ...REQ, sessionOrigin: 'subagent', tools: ['read'] });
    expect(tb).toContain('本会话生效 ask（裁决层：发起会话 approval（快照）未设——）');
    expect(tb).toContain('仅运营者本轮发言时弹审批卡');
  });

  it('程序化面（request.tools = 入口集）经 widenToolsForGating 展开：命令工具在场亦出段', async () => {
    const { ctx } = await boot();
    const section = ((ctx as any).agentLoop as StubAgentLoopService).sections.get('ENV_APPROVAL')!;
    await regTool(ctx, { name: 'run_code', modeEntry: 'tc-programmatic' });
    expect(section.text({ ...REQ, tools: ['run_code'] })).toBe('');
    await regTool(ctx, { name: 'pwsh', needPermission: true });
    const text = section.text({ ...REQ, tools: ['run_code'] });
    expect(text).not.toBe('');
    expect(text).toContain('[工作目录]'); // pwsh ∈ 受沙箱约束面 → 路径轴事实
  });
});

describe('panelCall 臂（cr-2120 L2：面板组件发起的写面调用恒过人）', () => {
  /** 面板发起的调用（宿主 panel-call → tools.execute 带 panelCall 三元组）：自动应答本组的卡 */
  async function panelRun(ctx: Context, opts: { runId?: string; panelCall?: boolean } = {}, answer: unknown = { approved: true, scope: 'call' }) {
    const p = ctx.tools.execute({
      name: 'panel-asker', args: { q: 1 }, conversationId: 'user~probe', ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
      ...(opts.panelCall === false ? {} : { panelCall: true, panelType: 'board', panelInteraction: 'dur-1' }),
    });
    for (let i = 0; i < 100; i++) {
      if (ctx.durableInteraction.listOpen({ kind: 'approval' }).length > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const open = ctx.durableInteraction.listOpen({ kind: 'approval' });
    const card = open.find((r) => (r.payload as { panel?: unknown } | null)?.panel !== undefined) ?? open.at(-1);
    if (card !== undefined) ctx.durableInteraction.reply(card.id, answer as diRow.JsonValue);
    return { result: await p, card };
  }

  it('会话键 allow-full 对组件不生效：仍弹卡；卡载荷带 panel 归因与来源 need；批准注 full-access', async () => {
    const accesses: unknown[] = [];
    const { ctx } = await boot({ convSettings: { 'user~probe': { approval: 'allow-full' } } });
    const f = ctx.plugin({ name: 'ac-test-panel-asker', inject: ['tools'], apply(c: Context) {
      c.tools.register({ name: 'panel-asker', risk: () => 'ask', execute: (_a, call) => { accesses.push(call.access); return { ok: true }; } });
    } });
    await f; booted.at(-1)!.fibers.push(f);
    const { result, card } = await panelRun(ctx);
    expect(result.ok).toBe(true);
    expect(accesses).toEqual(['full-access']); // 人审批 = 单次按 full（与模型弹卡同权）
    expect(card?.payload).toMatchObject({ tool: 'panel-asker', args: { q: 1 }, panel: { interaction: 'dur-1', type: 'board' } });
    expect((card?.payload as { need: string }).need).toContain('面板组件「board」发起的调用');
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(1);
  });

  it('Agent 层 / 全局层 allow 同样不生效（不读设置链）；拒绝 → veto 文案点明「面板发起的调用」', async () => {
    const { ctx } = await boot({
      globalConfig: { settings: { 'permission-gate': { onAsk: 'allow' } } },
      agentSettings: { 'permission-gate': { onAsk: 'allow' } } },
    );
    const probe = await reg(ctx, { name: 'panel-asker', risk: () => 'ask' });
    const { result } = await panelRun(ctx, {}, false);
    expect(result.ok).toBe(false);
    expect(probe.executed).toBe(0);
    expect(String(result.error)).toContain('面板发起的调用');
    expect(String(result.error)).toContain('未获批准');
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(1); // 弹了卡（设置链 allow 未放行）
  });

  it('run 级缓存两头不吃：模型批准 scope=run 后同 runId 的面板调用仍弹卡；面板批准也不进缓存', async () => {
    const { ctx } = await boot();
    await reg(ctx, { name: 'panel-asker', risk: () => 'ask' });
    // 模型调用：批准 scope=run → runApproved 缓存
    const r1 = await runWithReply(ctx, { name: 'panel-asker', args: { q: 1 }, conversationId: 'user~probe', runId: 'run-1' }, { approved: true, scope: 'run' });
    expect(r1.ok).toBe(true);
    // 同 runId 的面板调用：缓存不吃——再弹卡（批准 scope=run 也不该进缓存）
    const { card } = await panelRun(ctx, { runId: 'run-1' }, { approved: true, scope: 'run' });
    expect(card).toBeDefined();
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(2);
    // 清掉模型的 run 缓存后，面板批准过的 runId 不构成免问：模型调用仍弹卡
    await (ctx as any).waterfall('loop/before-run', {}, async () => ({}));
    const r3 = await runWithReply(ctx, { name: 'panel-asker', args: { q: 1 }, conversationId: 'user~probe', runId: 'run-1' });
    expect(r3.ok).toBe(true);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(3);
  });

  it('无人桶：照 fail-closed；Agent 层 allow 不解锁；文案带「面板发起的调用」与 followUp 指路', async () => {
    const { ctx } = await boot({ agentSettings: { 'permission-gate': { onAsk: 'allow' } } });
    const probe = await reg(ctx, { name: 'panel-asker', risk: () => 'ask' });
    const r = await ctx.tools.execute({ name: 'panel-asker', args: {}, conversationId: 'alice~alice', agentId: 'alice', panelCall: true, panelType: 'board' });
    expect(r.ok).toBe(false);
    expect(probe.executed).toBe(0);
    expect(String(r.error)).toContain('面板发起的调用');
    expect(String(r.error)).toContain('改发 followUp');
    expect(String(r.error)).not.toContain('可解锁');
    expect(ctx.durableInteraction.listOpen({ kind: 'approval' })).toHaveLength(0);
  });

  it('deny / allow 自评照旧：risk deny 拒、risk allow 直通（无卡）——panelCall 只改 ask 分支', async () => {
    const { ctx } = await boot();
    const denied = await reg(ctx, { name: 'panel-deny', risk: () => 'deny' });
    const r1 = await ctx.tools.execute({ name: 'panel-deny', args: {}, conversationId: 'user~probe', panelCall: true, panelType: 'board' });
    expect(r1.ok).toBe(false);
    expect(denied.executed).toBe(0);
    const passed = await reg(ctx, { name: 'panel-allow', risk: () => 'allow' });
    const r2 = await ctx.tools.execute({ name: 'panel-allow', args: {}, conversationId: 'user~probe', panelCall: true, panelType: 'board' });
    expect(r2.ok).toBe(true);
    expect(passed.executed).toBe(1);
    expect(ctx.durableInteraction.list({ kind: 'approval' })).toHaveLength(0);
  });
});
