// ============================================================
// ac-agents：resolveToolNames / filterLlmParams / reassign
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as agentsRow from '../src/index.ts';
import { resolveToolNames, filterLlmParams, effectiveToolMode, discoverTools, narrowToolsByMode, INVOKE_NAME, splitDeferredFace, declaredDeferredNames, isModeToolFace, widenToolsForGating, humanPresentOf, humanReachOf, humanReachable, sessionOriginOf } from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot() {
  const ctx = new Context();
  const fiber = ctx.plugin(agentsRow as any);
  await fiber;
  booted.push({ ctx, fibers: [fiber] });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of fibers) if (fiber.uid !== null) await fiber.dispose();
  }
});

describe('工具调用模式单源（effectiveToolMode / narrowToolsByMode——router 与估算面共用）', () => {
  const convSettings = {
    effective: (conversationId: string) =>
      conversationId === 'user~coder' ? { toolMode: 'tc-base' as const } : {},
  };

  it('effectiveToolMode：会话覆盖 ?? toolModeOf(agent)', () => {
    const coder = { id: 'coder', model: 'm', toolMode: 'tc-programmatic' as const };
    // 覆盖压回（tc-programmatic → tc-base）
    expect(effectiveToolMode(coder, 'user~coder', { convSettings })).toBe('tc-base');
    // 无键会话 = 跟随 config
    expect(effectiveToolMode(coder, 'other~coder', { convSettings })).toBe('tc-programmatic');
    // 无 conversationId / 无 convSettings = 跟随 config
    expect(effectiveToolMode(coder, undefined, { convSettings })).toBe('tc-programmatic');
    expect(effectiveToolMode(coder, 'user~coder')).toBe('tc-programmatic');
    // 无 toolMode = tc-base（toolModeOf 语义）
    expect(effectiveToolMode({ id: 'x', model: 'm' }, undefined)).toBe('tc-base');
    expect(effectiveToolMode({ id: 'x', model: 'm', toolMode: 'tc-none' }, undefined)).toBe('tc-none');
  });

  it('两步投影：扩展档 → discovered 中 modeEntry 声明者；入口集空 = 回退 baseFace；tc-none → 空；tc-base → baseFace', () => {
    const defs = [
      { name: 'read' },
      { name: 'bash' },
      { name: 'run_code', modeEntry: 'tc-programmatic', discover: () => true },
      // 条件门控但非模式入口：挂 discover 不算入口
      { name: 'submit', discover: () => true },
    ];
    // 扩展档：入口集 = discovered 中 modeEntry 命中者（条件门控的 submit 不进）；baseFace 被替换
    expect(narrowToolsByMode(['read', 'bash'], ['read', 'bash', 'run_code', 'submit'], defs, 'tc-programmatic')).toEqual(['run_code']);
    // 入口工具 discover 为 false（发现步已滤掉）= 入口集空 = 回退 baseFace
    //（静默零工具执行危害大于「悄悄变常规档」——可用性优先 + 调用方 warn 留痕）
    expect(narrowToolsByMode(['read', 'bash'], ['read', 'bash'], [{ name: 'run_code', modeEntry: 'tc-programmatic' }], 'tc-programmatic')).toEqual(['read', 'bash']);
    // 入口属于别的模式 → 同样回退
    expect(narrowToolsByMode(['read', 'bash'], ['read', 'bash', 'run_code'], defs, 'tc-other')).toEqual(['read', 'bash']);
    expect(narrowToolsByMode(['read', 'bash'], ['read', 'bash'], [], 'tc-programmatic')).toEqual(['read', 'bash']);
    expect(narrowToolsByMode(['read', 'run_code'], ['read', 'run_code'], defs, 'tc-none')).toEqual([]);
    expect(narrowToolsByMode(['read', 'bash'], ['read', 'bash', 'run_code'], defs, 'tc-base')).toEqual(['read', 'bash']);
  });

  it('discoverTools（发现步）：缺省 true；谓词按投影上下文求值；throw 按 false（fail-closed）', () => {
    const defs = [
      { name: 'read' },
      { name: 'run_code', discover: (face: { toolMode: string }) => face.toolMode === 'tc-programmatic' },
      { name: 'boom', discover: () => { throw new Error('x'); } },
    ];
    expect(discoverTools(defs, { toolMode: 'tc-base' })).toEqual(['read']);
    expect(discoverTools(defs, { toolMode: 'tc-programmatic' })).toEqual(['read', 'run_code']);
  });
});

describe('splitDeferredFace（渐进暴露轴——run 事实进面的工具经 invoke 路由）', () => {
  it('invoke ∈ 面：只因 run meta 发现的工具拆进延迟面，投影面保序；invoke ∉ 面 → 不拆（照旧投影，fail-safe）', () => {
    // 整理轮形态：基线发现 [read, help, invoke]，run meta（deliverable.via）又发现 session_digest
    const base = ['read', 'help', 'invoke'];
    expect(splitDeferredFace(['read', 'help', 'invoke', 'session_digest'], base))
      .toEqual({ tools: ['read', 'help', 'invoke'], deferred: ['session_digest'] });
    // invoke 行未装 / 受限面没收窄到：载体照旧进投影面（前缀失效一次，不丢功能）
    expect(splitDeferredFace(['read', 'help', 'session_digest'], ['read', 'help']))
      .toEqual({ tools: ['read', 'help', 'session_digest'], deferred: [] });
    // 无 run 事实进面：延迟面空、投影面原样（新数组，不是入参引用）
    const face = ['read', 'invoke'];
    const r = splitDeferredFace(face, face);
    expect(r).toEqual({ tools: ['read', 'invoke'], deferred: [] });
    expect(r.tools).not.toBe(face);
    // 程序化面（入口集）无 invoke → 不拆；空面亦然
    expect(splitDeferredFace(['run_code'], ['run_code'])).toEqual({ tools: ['run_code'], deferred: [] });
    expect(splitDeferredFace([], [])).toEqual({ tools: [], deferred: [] });
  });
  it('INVOKE_NAME = 路由入口注册名（ac-invoke 据此注册，拆分与注册同源）', () => {
    expect(INVOKE_NAME).toBe('invoke');
  });
});

describe('PTC 门控面单源（isModeToolFace / widenToolsForGating）', () => {
  it('isModeToolFace：请求面恰等于 mode 工具集（互为子集且非空、无重复）才成立', () => {
    expect(isModeToolFace(['run_code'], ['run_code'])).toBe(true);
    // 请求面含常规工具（并存形态）→ 非程序化 run
    expect(isModeToolFace(['run_code', 'read'], ['run_code'])).toBe(false);
    // 注册面有多个 mode 工具时须全对齐
    expect(isModeToolFace(['run_code'], ['run_code', 'other_mode'])).toBe(false);
    expect(isModeToolFace(['run_code', 'other_mode'], ['run_code', 'other_mode'])).toBe(true);
    // 空/缺省/重复 → 不成立
    expect(isModeToolFace(undefined, ['run_code'])).toBe(false);
    expect(isModeToolFace([], ['run_code'])).toBe(false);
    expect(isModeToolFace(['run_code', 'run_code'], ['run_code'])).toBe(false);
    expect(isModeToolFace(['run_code'], [])).toBe(false);
  });

  it('widenToolsForGating：PTC run 按注册面展开（行装载单闸 + requiresInteraction 终滤）；常规面原样', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'prog', model: 'm' });
    // 最小桩：ac-agents 不硬依赖 tools 服务，手造 list 面 + agents 转发
    const fakeTools = {
      list: () => [
        { name: 'read' },
        { name: 'write' },
        { name: 'ask_questions', requiresInteraction: true },
        { name: 'run_code', modeEntry: 'tc-programmatic' },
        // 条件门控非入口：挂 discover 仍是门控面一员
        { name: 'submit', discover: () => true },
      ],
    };
    const faceOf = (conversationId: string) => ({ get: (key: string) => (key === 'tools' ? fakeTools : key === 'agents' ? { get: (id: string) => ctx.agents.get(id) } : undefined) } as never);
    // PTC run：注册面展开（行装载单闸，无标签门禁）；mode 工具与交互终滤各就位
    const widened = widenToolsForGating(faceOf('user~prog'), 'prog', 'user~prog', ['run_code']);
    expect(widened).toContain('read');
    expect(widened).toContain('write');
    expect(widened).not.toContain('run_code'); // mode 工具自身不进门控面
    expect(widened).toContain('submit'); // 条件门控非入口：进门控面
    expect(widened).toContain('ask_questions'); // 非自会话不裁剪
    // 未注册 Agent → 能力面同样直取（注册面与身份无关——行装载单闸）
    const anon = widenToolsForGating(faceOf('user~anon'), 'anon', 'user~anon', ['run_code']);
    expect(anon).toEqual(['read', 'write', 'ask_questions', 'submit']);
    // requiresInteraction 终滤：self 会话（机制 run）裁剪
    const selfFace = widenToolsForGating(faceOf('prog~prog'), 'prog', 'prog~prog', ['run_code']);
    expect(selfFace).not.toContain('ask_questions');
    // 交互轴只裁 self 桶——agent~agent / 群会话里用户可能在看着
    // （ask_questions 可回答），不随权限门「无人桶」语义一同收紧
    const p2pFace = widenToolsForGating(faceOf('prog~peer'), 'prog', 'prog~peer', ['run_code']);
    expect(p2pFace).toContain('ask_questions');
    const grpFace = widenToolsForGating(faceOf('g-abc~prog'), 'prog', 'g-abc~prog', ['run_code']);
    expect(grpFace).toContain('ask_questions');
    // 常规面：request.tools 原样返回（含 run_code 混排的并存形态）
    const normal = widenToolsForGating(faceOf('user~prog'), 'prog', 'user~prog', ['read', 'run_code']);
    expect(normal).toEqual(['read', 'run_code']);
    // 常规面并入延迟面（cr-2182）：声明式延迟 / run 事实进面的工具按能力仍在场——指引段照出
    const withDeferred = widenToolsForGating(faceOf('user~prog'), 'prog', 'user~prog', ['read'], ['browser', 'computer']);
    expect(withDeferred).toEqual(['read', 'browser', 'computer']);
    expect(widenToolsForGating(faceOf('user~prog'), 'prog', 'user~prog', ['read'], [])).toEqual(['read']);
  });

  it('declaredDeferredNames：只收 deferred:true（声明式延迟面名集——llmToolFace 基线剔除它）', () => {
    expect([...declaredDeferredNames([{ name: 'browser', deferred: true }, { name: 'read' }, { name: 'x', deferred: false }])]).toEqual(['browser']);
    expect(declaredDeferredNames([]).size).toBe(0);
  });
});

const UUID = '0198b2c1-7a2e-7d1e-9f0a-112233445566';

describe('humanPresentOf（无人语义单源——纯词法，零 ctx 状态）', () => {
  it('有人：a~user 对桶（两向）与 singles sid', () => {
    expect(humanPresentOf('news~user')).toBe(true);
    expect(humanPresentOf('user~news')).toBe(true);
    expect(humanPresentOf('018f-uuid-sid')).toBe(true); // singles：无 ~ 即用户独立会话
  });
  it('无人：self / agent~agent / 群成员桶 / undefined', () => {
    expect(humanPresentOf('news~news')).toBe(false);
    expect(humanPresentOf('designer~news')).toBe(false);
    expect(humanPresentOf('g-mthfaf3e~news')).toBe(false);
    expect(humanPresentOf(undefined)).toBe(false);
  });
  it('humanPresentOf 是 humanReachable 的无 run 上下文薄包装（只走键形与「身份缺席」档）', () => {
    for (const k of [UUID, 'a~user', 'a~b', 'a~a', 'g-mkt~m', 'g-mkt', 'alpha', undefined]) {
      expect(humanPresentOf(k)).toBe(humanReachable(k));
      expect(humanReachOf(k)).toBe(humanReachable(k) ? 'confirmed' : 'none'); // 无上下文读面无「未确证」档
    }
  });
});

describe('sessionOriginOf（会话来由归一——读侧兼容存量 viewer，写侧只写 direct）', () => {
  it('白名单词原样；存量 viewer → direct；非会话来由 / 缺席 = undefined', () => {
    expect(sessionOriginOf('direct')).toBe('direct');
    expect(sessionOriginOf('task')).toBe('task');
    expect(sessionOriginOf('subagent')).toBe('subagent');
    expect(sessionOriginOf('inbound')).toBe('inbound');
    expect(sessionOriginOf('viewer')).toBe('direct');
    expect(sessionOriginOf('timer')).toBeUndefined();
    expect(sessionOriginOf('archive')).toBeUndefined();
    expect(sessionOriginOf(undefined)).toBeUndefined();
  });
});

// humanReachOf 三档表（设计 run-origin-vocabulary-plan §2.5）：键形 + 会话身份 +
// 本轮说话人三事实派生。
describe('humanReachOf（此刻人可达吗——三事实派生谓词）', () => {
  const roster = { get: (id: string) => (id === 'g-mkt' ? { members: ['alpha', 'beta'] } : undefined) };

  it('pair 形走键形词法——会话身份 / 说话人不参与；含 user 即确证可达', () => {
    expect(humanReachOf('a~user', { sessionOrigin: 'task', source: 'event' })).toBe('confirmed');
    expect(humanReachOf('user~news', {})).toBe('confirmed');
    expect(humanReachOf('a~b', { sessionOrigin: 'direct', source: 'user' })).toBe('none');
    expect(humanReachOf('a~a', { source: 'user' })).toBe('none');
  });
  it('群成员流恒不可达（群是广播面，不设审批应答面）——名册判定，用户 / Agent 发言同判', () => {
    expect(humanReachOf('g-mkt~alpha', { source: 'user', group: roster })).toBe('none');
    expect(humanReachOf('g-mkt~alpha', { source: 'agent', group: roster })).toBe('none');
    expect(humanReachOf('g-mkt~user', { source: 'user', group: roster })).toBe('confirmed'); // 群成员含 user 时仍是对桶一端
    // 名册缺席（无 run 上下文的读面）：成员流退词法——不含 user 段，同判不可达
    expect(humanReachOf('g-mkt~alpha', { source: 'user' })).toBe('none');
    // 左段非在册群 → 普通 pair 词法
    expect(humanReachOf('nogrp~user', { source: 'user', group: roster })).toBe('confirmed');
  });
  it('uuid ∧ 会话身份 direct（含存量 viewer）→ 确证可达，含其中 timer / interaction 轮', () => {
    expect(humanReachOf(UUID, { sessionOrigin: 'direct', source: 'user' })).toBe('confirmed');
    expect(humanReachOf(UUID, { sessionOrigin: 'direct', source: 'event' })).toBe('confirmed');
    expect(humanReachOf(UUID, { sessionOrigin: 'viewer', source: 'event' })).toBe('confirmed');
  });
  it('uuid ∧ task / subagent / inbound ∧ source=user → 确证可达（运营者刚在本轮说话）', () => {
    for (const so of ['task', 'subagent', 'inbound']) {
      expect(humanReachOf(UUID, { sessionOrigin: so, source: 'user' })).toBe('confirmed');
    }
  });
  it('uuid ∧ task / subagent / inbound ∧ source=agent/event → 不可达（委派只认发起会话授权；来信者在通道另一端）', () => {
    for (const so of ['task', 'subagent', 'inbound']) {
      expect(humanReachOf(UUID, { sessionOrigin: so, source: 'agent' })).toBe('none');
      expect(humanReachOf(UUID, { sessionOrigin: so, source: 'event' })).toBe('none');
    }
  });
  it('uuid ∧ 身份缺席（存量 / 毒化词）∧ source=user → 未确证可达（挂 noReply deadline）', () => {
    expect(humanReachOf(UUID, { source: 'user' })).toBe('unconfirmed');
    expect(humanReachOf(UUID, { sessionOrigin: 'archive', source: 'user' })).toBe('unconfirmed'); // 存量毒化词
    expect(humanReachable(UUID, { source: 'user' })).toBe(true);
  });
  it('uuid ∧ 身份缺席 ∧ source=agent/event → 不可达', () => {
    expect(humanReachOf(UUID, { source: 'agent' })).toBe('none');
    expect(humanReachOf(UUID, { source: 'event' })).toBe('none');
  });
  it('uuid ∧ 无 run 上下文（source 缺席）→ 确证可达（键形降级：单段历来视为用户独立会话）', () => {
    expect(humanReachOf(UUID)).toBe('confirmed');
    expect(humanReachOf(UUID, { sessionOrigin: 'task' })).toBe('confirmed');
  });
  it('group / plain（裸 agent id 直连 run）= 用户直答面确证可达；undefined = 不可达', () => {
    expect(humanReachOf('g-mkt', { source: 'event' })).toBe('confirmed');
    expect(humanReachOf('alpha', { source: 'agent' })).toBe('confirmed');
    expect(humanReachOf(undefined, { sessionOrigin: 'direct', source: 'user' })).toBe('none');
  });
});

// 会话授权由消费方直读 effective（web-tools browser 门禁 tier = max(Agent
// levels, effective().browserTier)）；继承语义用例见 web-tools 门禁与
// shell-subagent convInheritOf。

describe('resolveToolNames（rows 词形归一——单参语义，行集展开在垫片/行集层）', () => {
  it('undefined → undefined（全部）；string[] → 清单原样', () => {
    expect(resolveToolNames(undefined)).toBeUndefined();
    expect(resolveToolNames(['read', 'bash'])).toEqual(['read', 'bash']);
  });

  it('include / exclude / 组合', () => {
    expect(resolveToolNames({ include: ['read'] })).toEqual(['read']);
    expect(resolveToolNames({ exclude: ['bash'] })).toBeUndefined(); // 全集减法由调用方持全集
    expect(resolveToolNames({ include: ['read', 'write', 'bash'], exclude: ['bash'] })).toEqual([
      'read',
      'write',
    ]);
    // 空 include = 显式全停
    expect(resolveToolNames({ include: [] })).toEqual([]);
  });
});

describe('filterLlmParams（采样白名单）', () => {
  it('白名单键保留、保留键与未知键剔除', () => {
    expect(
      filterLlmParams({
        temperature: 0.3,
        max_tokens: 1024,
        model: 'evil', // 保留键——不可覆盖
        messages: [], // 保留键
        tools: [], // 保留键
        custom_injection: 1, // 未知键
      }),
    ).toEqual({ temperature: 0.3, max_tokens: 1024 });
    expect(filterLlmParams(undefined)).toEqual({});
  });

  it("null/'' 值剔除（deepMerge 删除语义与旧自由文本空串不进协议体）", () => {
    expect(filterLlmParams({ reasoning_effort: null, thinking: null, stop: '', temperature: 0.3 }))
      .toEqual({ temperature: 0.3 });
    expect(filterLlmParams({ reasoning_effort: '' })).toEqual({});
  });

  it("reasoning_effort 'none' → thinking disabled（'none' 不是合法档位，翻译成开关形）", () => {
    expect(filterLlmParams({ reasoning_effort: 'none' }))
      .toEqual({ thinking: { type: 'disabled' } });
    // 与既有 thinking 对象并存时档位胜出（互斥键——UI 单选维护）
    expect(filterLlmParams({ reasoning_effort: 'none', thinking: { type: 'enabled' } }))
      .toEqual({ thinking: { type: 'disabled' } });
    // 合法档位原样透传
    expect(filterLlmParams({ reasoning_effort: 'low', thinking: null }))
      .toEqual({ reasoning_effort: 'low' });
  });

  it('legacy 布尔 thinking → 结构化开关（旧「思考输出」勾选存量归一）', () => {
    expect(filterLlmParams({ thinking: true })).toEqual({ thinking: { type: 'enabled' } });
    expect(filterLlmParams({ thinking: false })).toEqual({ thinking: { type: 'disabled' } });
    // 结构化对象原样透传
    expect(filterLlmParams({ thinking: { type: 'disabled' } })).toEqual({ thinking: { type: 'disabled' } });
  });
});

describe('AgentsService.reassign（数据驱动覆盖注册）', () => {
  it('覆盖后条目立即可见且不挂调用方 effect（卸载覆盖行不删除条目）', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'x', model: 'm' }); // 初始注册（归属测试行 fiber）

    // 模拟另一行（工具行）上的覆盖：在子 fiber 里 reassign
    const coverFiber = ctx.plugin({
      name: 'cover-row',
      apply(c: Context) {
        // 子 fiber 未 inject agents——经 ctx.get（root-traced 无限制解析）
        c.get('agents')!.reassign({ id: 'x', model: 'm2', system: '改过了' });
      },
    });
    await coverFiber;
    expect(ctx.agents.get('x')).toMatchObject({ model: 'm2', system: '改过了' });

    // 覆盖行卸载：条目存活（reassign 无 effect——数据驱动语义）
    await coverFiber.dispose();
    expect(ctx.agents.has('x')).toBe(true);
    expect(ctx.agents.get('x')?.model).toBe('m2');
  });
});
