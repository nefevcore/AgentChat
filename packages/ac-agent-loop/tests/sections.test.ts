// ============================================================
// ac-agent-loop/tests/sections.test.ts —— PromptSection 段注册制
//
// · SECTION_ORDER 具名分配单源（未知名抛错）
// · assembleSystemPrompt：(order, name) 双键排序、CALLER 前缀、空串不贡献
// · registerPromptSection：同名重复注册抛错、注销精确回收
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import { assembleSystemPrompt, sectionOrder, resolveSectionPlacement, validateSectionName, validateSectionOrder, type RegisteredSection } from '../src/sections.ts';
import * as loopRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

const sec = (name: RegisteredSection['name'], order: number, text: string): RegisteredSection =>
  ({ name, order, text, owner: 'test' });

describe('SECTION_ORDER 核心惯例表（惯例单源，非注册白名单）', () => {
  it('已知名解析出数值（未知 / 动态名由 resolveSectionPlacement + validateSectionName 把关）', () => {
    expect(sectionOrder('PERSONA')).toBe(10);
    expect(sectionOrder('CONVERSATION')).toBe(900); // 会话动态收尾段——DATETIME 910 位空缺，位号不回收
    // 环境域：[工作目录] 200 < [平台环境] 205 < [审批档位] 215 < [模型能力] 220
    //（210 原 [宿主环境] 已并入 GUIDELINES_SHELL——cr-2131）
    expect(sectionOrder('ENV_PLATFORM')).toBe(205);
    expect(sectionOrder('ENV_WORKDIR')).toBeLessThan(sectionOrder('ENV_PLATFORM'));
    expect(sectionOrder('ENV_PLATFORM')).toBeLessThan(sectionOrder('ENV_APPROVAL'));
    expect(sectionOrder('ENV_APPROVAL')).toBe(215);
    expect(sectionOrder('ENV_APPROVAL')).toBeLessThan(sectionOrder('ENV_MODEL'));
    expect(sectionOrder('GUIDELINES_SECURITY')).toBe(331);
    expect(sectionOrder('GUIDELINES_DIGEST')).toBe(393); // cr-2175：目标与待办之后、程序化纪律之前
    expect(sectionOrder('GUIDELINES_TODO')).toBeLessThan(sectionOrder('GUIDELINES_DIGEST'));
    expect(sectionOrder('GUIDELINES_DIGEST')).toBeLessThan(sectionOrder('GUIDELINES_PTC'));
  });

  it('段位语义分层（判据 v2）：身份(0-99) < 词汇聚簇(110-122) < 环境(200-299) < 指引(300-410) < 参考材料(450) < 会话动态(900+)', () => {
    expect(sectionOrder('PERSONA')).toBeLessThan(sectionOrder('REFERENCE_FS'));
    expect(sectionOrder('TERMINOLOGY')).toBeLessThan(sectionOrder('ENV_WORKDIR'));
    expect(sectionOrder('TERMINOLOGY')).toBeGreaterThan(sectionOrder('REFERENCE_SESSION'));
    expect(sectionOrder('PTC_SDK')).toBeGreaterThan(sectionOrder('CONDUCT'));
    expect(sectionOrder('PTC_SDK')).toBeLessThan(sectionOrder('CONVERSATION'));
    expect(sectionOrder('CONDUCT')).toBeLessThan(sectionOrder('CONVERSATION'));
  });

  it('动态校验：非法名/保留名生态注册/越界 order 抛错；动态段名+order 合法', () => {
    expect(() => validateSectionName('bad name', 'x')).not.toThrow(); // 空格在中间合法（仅首尾空白与空串非法）
    expect(() => validateSectionName('  x', 'x')).toThrow();
    expect(() => validateSectionName('CONVERSATION', 'x')).toThrow();
    expect(() => validateSectionName('CONVERSATION', 'ac-shell-conversation')).not.toThrow(); // 壳侧承载
    expect(() => validateSectionName('CONVERSATION', 'ac-conversation')).toThrow();
    expect(() => validateSectionOrder(899)).not.toThrow();
    expect(() => validateSectionOrder(900)).toThrow();
    expect(() => validateSectionOrder(-1)).toThrow();
  });

describe('resolveSectionPlacement 段位解析（本地段 / 宿主注册面 / 壳消费面同一函数）', () => {
  it('显式 order 优先、缺省回落惯例表——惯例名自报 order 亦采信（不静默忽略）', () => {
    expect(resolveSectionPlacement('GUIDELINES_TIMER', undefined)).toBe(360);
    expect(resolveSectionPlacement('GUIDELINES_TIMER', 357)).toBe(357);
    expect(resolveSectionPlacement('X_DYN', 358)).toBe(358);
  });

  it('非惯例名缺 order / 越界 → throw；核心保留名仅 owner 可解析（豁免 900 上界）', () => {
    expect(() => resolveSectionPlacement('X_DYN', undefined)).toThrow(/显式 order/);
    expect(() => resolveSectionPlacement('X_DYN', 900)).toThrow(/越界/);
    expect(() => resolveSectionPlacement('GUIDELINES_TIMER', 900)).toThrow(/越界/);
    expect(() => resolveSectionPlacement('CONVERSATION', undefined)).toThrow(/保留名/);
    expect(resolveSectionPlacement('CONVERSATION', undefined, 'ac-shell-conversation')).toBe(900);
  });
});
});

describe('assembleSystemPrompt 纯函数', () => {
  const req = { model: 'm', messages: [] };

  it('(order, name) 双键排序：注册序无关，order 同值按名排序', () => {
    const out = assembleSystemPrompt(
      [sec('CONVERSATION', 900, 'D'), sec('PERSONA', 10, 'P'), sec('GUIDELINES_TODO', 391, 'T'), sec('GUIDELINES_GOAL', 390, 'G')],
      undefined,
      req as never,
    );
    expect(out).toBe('P\n\nG\n\nT\n\nD');
  });

  it('CALLER 前缀段在最前；空串段不贡献；全空 = undefined', () => {
    const out = assembleSystemPrompt(
      [sec('CONVERSATION', 900, 'D'), sec('PERSONA', 10, ''), sec('CONDUCT', 410, 'C')],
      'BASE',
      req as never,
    );
    expect(out).toBe('BASE\n\nC\n\nD');
    expect(assembleSystemPrompt([sec('PERSONA', 10, '')], undefined, req as never)).toBeUndefined();
  });

  it('provider 形式：per-run 求值（门控住 provider 内）', () => {
    const out = assembleSystemPrompt(
      [{ name: 'CONVERSATION', order: 900, owner: 't', text: (r) => (r.conversationId ? 'CONV' : '') }],
      undefined,
      { ...req, conversationId: 'c1' } as never,
    );
    expect(out).toBe('CONV');
    expect(assembleSystemPrompt(
      [{ name: 'CONVERSATION', order: 900, owner: 't', text: (r) => (r.conversationId ? 'CONV' : '') }],
      undefined,
      req as never,
    )).toBeUndefined();
  });
});

describe('registerPromptSection 注册面', () => {
  // loopRow inject ['llm','tools']——llm 行 + mock provider 缺席则本行 PENDING、
  // ctx.agentLoop 恒 undefined（boot 脚手架同 loop.test.ts）。
  const bootRows = (): Array<unknown> => [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', () => ({ stream: async function* () { yield { delta: 'ok', stopReason: 'stop' as const, usage: { prompt: 1, completion: 1 } }; } }), { models: ['mock-1'] });
      },
    },
    loopRow,
  ];

  it('段贡献经 run() 入口组装进 system（先于 before-run 拦截链）', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of bootRows()) {
      const f = ctx.plugin(row as never, {} as never);
      await f;
      fibers.push(f);
    }
    booted.push({ ctx, fibers });
    ctx.agentLoop.registerPromptSection({ name: 'PERSONA', text: 'P' }, 'test');
    ctx.agentLoop.registerPromptSection({ name: 'test-tail', order: 800, text: 'D' }, 'test');
    let seen: string | undefined;
    ctx.on('loop/before-run', (call, next) => {
      seen = call.request.system;
      return next();
    });
    await ctx.agentLoop.run({ model: 'mock-1', messages: [] });
    // ENV_PLATFORM 静态段随服务构造器恒注册（205 位——PERSONA 10 之后）
    const platform = ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'mock-1', messages: [] });
    const security = ctx.agentLoop.sectionText('GUIDELINES_SECURITY', { model: 'mock-1', messages: [] });
    expect(platform.startsWith('[平台环境] 你在 AgentChat')).toBe(true);
    expect(seen).toBe('P\n\n' + platform + '\n\n' + security + '\n\nD');
  });


  it('sectionsView：注册面 / 快照段同源排序 + owner 明细 + CALLER 前缀 + 空段剔除', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of bootRows()) {
      const f = ctx.plugin(row as never, {} as never);
      await f;
      fibers.push(f);
    }
    booted.push({ ctx, fibers });
    ctx.agentLoop.registerPromptSection({ name: 'PERSONA', text: 'P' }, 'ac-persona');
    ctx.agentLoop.registerPromptSection({ name: 'GUIDELINES_X', order: 300, text: (r) => (r.tools?.includes('x') ? 'G' : '') }, 'ac-x');
    const platformText = ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'm', messages: [] });
    const securityText = ctx.agentLoop.sectionText('GUIDELINES_SECURITY', { model: 'm', messages: [] });
    const view = ctx.agentLoop.sectionsView({ model: 'm', messages: [], system: 'BASE', tools: ['x'] });
    expect(view).toEqual([
      { name: 'CALLER', order: 0, owner: null, text: 'BASE' },
      { name: 'PERSONA', order: 10, owner: 'ac-persona', text: 'P' },
      { name: 'ENV_PLATFORM', order: 205, owner: 'ac-agent-loop', text: platformText }, // 静态平台段
      { name: 'GUIDELINES_X', order: 300, owner: 'ac-x', text: 'G' },
      { name: 'GUIDELINES_SECURITY', order: 331, owner: 'ac-agent-loop', text: securityText }, // 静态安全段
    ]);
    // 门控未命中段不落（与组装面跳过语义一致）；无 CALLER 前缀 = 不出现 CALLER 行
    const gated = ctx.agentLoop.sectionsView({ model: 'm', messages: [] });
    expect(gated.map((s) => s.name)).toEqual(['PERSONA', 'ENV_PLATFORM', 'GUIDELINES_SECURITY']);
    // 快照分支：frozenSections 在场 = 跳过注册面；owner 随物化落盘，
    // 旧快照无 owner 字段 → 回退 null
    const frozen = ctx.agentLoop.sectionsView({ model: 'm', messages: [], frozenSections: [{ name: 'S1', order: 5, text: 'F', owner: 'ac-s1' }, { name: 'S0', order: 4, text: 'L' }] });
    expect(frozen).toEqual([
      { name: 'S0', order: 4, owner: null, text: 'L' },
      { name: 'S1', order: 5, owner: 'ac-s1', text: 'F' },
    ]);
    // 物化带 owner（预览读面与物化面同源）
    const mat = ctx.agentLoop.materializeSections({ model: 'm', messages: [] });
    expect(mat.find((s) => s.name === 'PERSONA')?.owner).toBe('ac-persona');
    // 与 assemblePreview 同源：段拼接 = 组装终值（CALLER 前缀 + 全段）
    const joined = view.map((s) => s.text).join('\n\n');
    expect(joined).toBe(ctx.agentLoop.assemblePreview({ model: 'm', messages: [], system: 'BASE', tools: ['x'] }));
  });

  it('同名重复注册抛错；注销后可重注册；旧注销不误删新条目', async () => {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of bootRows()) {
      const f = ctx.plugin(row as never, {} as never);
      await f;
      fibers.push(f);
    }
    booted.push({ ctx, fibers });
    const dispose = ctx.agentLoop.registerPromptSection({ name: 'PERSONA', text: 'P1' }, 'a');
    expect(() => ctx.agentLoop.registerPromptSection({ name: 'PERSONA', text: 'P2' }, 'b')).toThrow();
    dispose();
    expect(ctx.agentLoop.hasPromptSection('PERSONA')).toBe(false); // 在册判定与注销同步
    const dispose2 = ctx.agentLoop.registerPromptSection({ name: 'PERSONA', text: 'P2' }, 'b');
    dispose(); // 旧注销对新条目无害
    const platform = ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'm', messages: [] });
    const security = ctx.agentLoop.sectionText('GUIDELINES_SECURITY', { model: 'm', messages: [] });
    const out = ctx.agentLoop.assemblePreview({ model: 'm', messages: [] });
    expect(out).toBe('P2\n\n' + platform + '\n\n' + security); // 静态平台段 + 安全段恒在
    dispose2();
    expect(ctx.agentLoop.assemblePreview({ model: 'm', messages: [] })).toBe(platform + '\n\n' + security);
  });
});