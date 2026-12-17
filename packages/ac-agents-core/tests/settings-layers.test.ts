// ============================================================
// ac-agents-core/tests/settings-layers.test.ts —— 设置分层解析单源（cr-1561）
//   · pickLayered：首见合法值 / 非法跳层 / 缺省归因 / falsy 合法值
//   · settingLayers：五层读面 + 服务缺席降级 + chain 层名同形 + 宿主面形态（仅 get，cr-1586）
//   · 工作区层（cr-1803）：会话 → 工作区 → Agent → 全局——挂载有值命中 / 未挂载层空同形
// ============================================================
import { describe, it, expect } from 'vitest';
import { pickLayered, settingLayers, recordOf, DEFAULT_LAYER, type SettingEnv } from '../src/settings-layers.ts';

describe('pickLayered', () => {
  const acceptTz = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

  it('首见合法值 + 命中层归因；非法值跳层继续向下', () => {
    const hit = pickLayered([{ layer: 'A', value: 42 }, { layer: 'B', value: 'Asia/Tokyo' }, { layer: 'C', value: 'UTC' }], acceptTz, 'Asia/Shanghai');
    expect(hit).toEqual({ value: 'Asia/Tokyo', layer: 'B' });
  });

  it('全不命中回落缺省，layer = DEFAULT_LAYER', () => {
    expect(pickLayered([{ layer: 'A', value: undefined }, { layer: 'B', value: '' }], acceptTz, 'Asia/Shanghai'))
      .toEqual({ value: 'Asia/Shanghai', layer: DEFAULT_LAYER });
    expect(pickLayered([], acceptTz, 'x')).toEqual({ value: 'x', layer: DEFAULT_LAYER });
  });

  it('accept 缺省：非 undefined 即合法——0 / false 不按 falsy 判', () => {
    expect(pickLayered([{ layer: 'A', value: undefined }, { layer: 'B', value: 0 }], undefined, 99)).toEqual({ value: 0, layer: 'B' });
    expect(pickLayered([{ layer: 'A', value: false }], undefined, true)).toEqual({ value: false, layer: 'A' });
  });

  it('各层值域不同：归一放候选构造处（accept 恒等）——以审批键为例：会话层多认存量 allow-sandbox，持久两层同值域（cr-1759）', () => {
    type OnAsk = { onAsk: 'allow' | 'ask' | 'deny'; strength?: 'full' };
    const fromPersistent = (v: unknown): OnAsk | undefined =>
      v === 'allow-full' ? { onAsk: 'allow', strength: 'full' }
        : v === 'allow' || v === 'ask' || v === 'deny' ? { onAsk: v } : undefined;
    const fromSession = (v: string | undefined): OnAsk | undefined =>
      v === 'allow-sandbox' ? { onAsk: 'allow' } : fromPersistent(v);
    const hit = pickLayered<OnAsk>([
      { layer: '会话', value: fromSession('allow-sandbox') },
      { layer: 'Agent', value: fromPersistent('deny') },
    ], undefined, { onAsk: 'ask' });
    expect(hit).toEqual({ value: { onAsk: 'allow' }, layer: '会话' });
    expect(pickLayered<OnAsk>([{ layer: 'Agent', value: fromPersistent('bogus') }], undefined, { onAsk: 'ask' }).layer)
      .toBe(DEFAULT_LAYER); // 不认的词 = 跳层，回落缺省
  });
});

describe('settingLayers', () => {
  /** env 桩：按名挂服务（缺席 = undefined） */
  function envOf(services: Record<string, unknown>): SettingEnv {
    return { get: (name: string) => services[name] };
  }
  /** 宿主 AgentsEditService / 壳 AgentsShim 的同形交集：只有 get（cr-1586） */
  const agents = {
    get: (id: string) => (id === 'a' ? { id, settings: { timers: { timezone: 'Agent TZ' }, persona: 'text-shape' } } : undefined),
  };
  const config = { get: (key: string) => (key === 'settings' ? { timers: { timezone: 'Global TZ', holidays: ['1-1'] } } : key === 'settings.timers.timezone' ? 'Global TZ' : undefined) };
  const conv = { effective: (cid: string) => (cid === 'u~a' ? { approval: 'deny' } : {}) };

  it('四层读面：session / agentUnit / globalUnit / globalPath / unit', () => {
    const r = settingLayers(envOf({ agents, config, convSettings: conv }), { agentId: 'a', conversationId: 'u~a' });
    expect(r.session()).toEqual({ approval: 'deny' });
    expect(r.agentUnit('timers')).toEqual({ timezone: 'Agent TZ' });
    expect(r.globalUnit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
    expect(r.globalPath('timers.timezone')).toBe('Global TZ');
    expect(r.unit('timers')).toEqual({ timezone: 'Agent TZ', holidays: ['1-1'] }); // 全局打底 + Agent 覆盖
  });

  it('unit：非对象单元值（旧 string 形状 persona）→ undefined（对象守卫内置）；recordOf 词汇', () => {
    const r = settingLayers(envOf({ agents }), { agentId: 'a' });
    expect(r.unit('persona')).toBeUndefined();
    expect(recordOf({ a: 1 })).toEqual({ a: 1 });
    expect(recordOf([1])).toBeUndefined();
    expect(recordOf(null)).toBeUndefined();
    expect(recordOf('x')).toBeUndefined();
  });

  it('全不命中层名可自述缺省来源（defaultLayer 第四参）', () => {
    expect(pickLayered([], undefined, 1, '行缺省')).toEqual({ value: 1, layer: '行缺省' });
  });

  it('服务缺席 / 作用域缺省 = 对应层空（不抛）', () => {
    const r = settingLayers(envOf({}), {});
    expect(r.session()).toEqual({});
    expect(r.agentUnit('x')).toBeUndefined();
    expect(r.globalUnit('x')).toBeUndefined();
    expect(r.globalPath('x.y')).toBeUndefined();
    expect(r.unit('x')).toBeUndefined();
    expect(r.chain('timers', 'timezone').map((c) => c.layer)).toEqual(['工作区设置（? 挂载工作区 settings.timers.timezone）', 'Agent 设置（agents/?/timers.json）', '全局 config（config.json settings.timers.timezone）']);
    expect(r.workspaceUnit('timers')).toBeUndefined();
  });

  it('无 agentId 时无 Agent 层（宿主直调面：无身份 = 不读 agents 面）；unit 按在场层合成（cr-1803 起不再恒 undefined）', () => {
    const r = settingLayers(envOf({ agents, config }), { conversationId: 'u~a' });
    expect(r.unit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
    expect(r.agentUnit('timers')).toBeUndefined();
    expect(r.globalUnit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
  });

  it('cr-1586 宿主面形态（仅 get、无 settingsOf）：Agent 层读面不抛；合成按在场层——仅全局 / 仅 Agent / 两层皆空 → undefined', () => {
    expect(settingLayers(envOf({ config }), { agentId: 'a' }).unit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
    expect(settingLayers(envOf({ agents }), { agentId: 'a' }).unit('timers')).toEqual({ timezone: 'Agent TZ' });
    expect(settingLayers(envOf({}), { agentId: 'a' }).unit('timers')).toBeUndefined();
    expect(settingLayers(envOf({ agents }), { agentId: 'ghost' }).unit('timers')).toBeUndefined(); // 未知 id = 无 Agent 层
    expect(settingLayers(envOf({ agents }), { agentId: 'a' }).chain('timers', 'timezone')[1]).toEqual({ layer: 'Agent 设置（agents/a/timers.json）', value: 'Agent TZ' });
  });

  it('chain：会话层仅 sessionKey 给定且有会话键时出现；层名同形', () => {
    const r = settingLayers(envOf({ agents, config, convSettings: conv }), { agentId: 'a', conversationId: 'u~a' });
    expect(r.chain('permission-gate', 'onAsk', { sessionKey: 'approval' })).toEqual([
      { layer: '会话键 approval（u~a）', value: 'deny' },
      { layer: '工作区设置（u~a 挂载工作区 settings.permission-gate.onAsk）', value: undefined },
      { layer: 'Agent 设置（agents/a/permission-gate.json）', value: undefined },
      { layer: '全局 config（config.json settings.permission-gate.onAsk）', value: undefined },
    ]);
    expect(r.chain('timers', 'timezone')).toEqual([
      { layer: '工作区设置（u~a 挂载工作区 settings.timers.timezone）', value: undefined },
      { layer: 'Agent 设置（agents/a/timers.json）', value: 'Agent TZ' },
      { layer: '全局 config（config.json settings.timers.timezone）', value: 'Global TZ' },
    ]);
  });

  it('chain normalize（cr-1688；cr-1759 收成单函数）：同一归一对链上每个候选同款应用——不认的值 → undefined（跳层）', () => {
    const config = { get: (key: string) => (key === 'settings' ? { 'permission-gate': { onAsk: 'allow-full' } } : undefined) };
    const r = settingLayers(envOf({
      agents: { get: () => ({ id: 'a', settings: { 'permission-gate': { onAsk: 'bogus' } } }) }, config, convSettings: conv,
    }), { agentId: 'a', conversationId: 'u~a' });
    const words = (v: unknown) => (v === 'allow' || v === 'allow-full' || v === 'ask' || v === 'deny' ? v : undefined);
    expect(r.chain('permission-gate', 'onAsk', { sessionKey: 'approval', normalize: words }).map((c) => [c.layer, c.value])).toEqual([
      ['会话键 approval（u~a）', 'deny'],
      ['工作区设置（u~a 挂载工作区 settings.permission-gate.onAsk）', undefined],
      ['Agent 设置（agents/a/permission-gate.json）', undefined], // 不认的词 → 跳层
      ['全局 config（config.json settings.permission-gate.onAsk）', 'allow-full'],
    ]);
  });

  it('非对象单元值（旧 string 形状 persona）不拆字符——chain 取键 undefined', () => {
    const r = settingLayers(envOf({ agents }), { agentId: 'a' });
    expect(r.agentUnit('persona')).toBe('text-shape');
    expect(r.chain('persona', 'text')[0].value).toBeUndefined();
  });
  // cr-1803 工作区层：会话 → 工作区 → Agent → 全局。W 层经 ctx.workspace.
  // conversationSettings(cid) 软取（壳 WorkspaceShim / 宿主 workspace 薄面同形）。
  describe('工作区层（cr-1803）', () => {
    /** 挂载工作区条目 settings（仅 u~a 会话挂载；其余会话 = 未挂载） */
    const workspace = {
      conversationSettings: (cid: string) => (cid === 'u~a'
        ? { 'shell-tools': { defaultTimeout: 5000, outputMaxLen: 100 } }
        : undefined),
    };

    it('chain 序：会话 → 工作区 → Agent → 全局——W 有值键命中 W，W 无值键落到 Agent / 全局', () => {
      const r = settingLayers(envOf({ agents, config, workspace }), { agentId: 'a', conversationId: 'u~a' });
      expect(r.workspaceUnit('shell-tools')).toEqual({ defaultTimeout: 5000, outputMaxLen: 100 });
      const chain = r.chain('shell-tools', 'defaultTimeout');
      expect(chain.map((c) => c.layer)).toEqual([
        '工作区设置（u~a 挂载工作区 settings.shell-tools.defaultTimeout）',
        'Agent 设置（agents/a/shell-tools.json）',
        '全局 config（config.json settings.shell-tools.defaultTimeout）',
      ]);
      expect(pickLayered(chain, undefined, 0)).toEqual({ value: 5000, layer: chain[0].layer });
      // W 无该键 → Agent 层命中；Agent 也无 → 全局层
      expect(pickLayered(r.chain('timers', 'holidays'), undefined, []).value).toEqual(['1-1']);
      expect(pickLayered(r.chain('timers', 'timezone'), undefined, '').layer).toBe('Agent 设置（agents/a/timers.json）');
    });

    it('unit 三层合成：全局打底 → 工作区覆盖 → Agent 覆盖（同名键后者胜，异名键并存）', () => {
      const cfg = { get: (key: string) => (key === 'settings'
        ? { 'shell-tools': { defaultTimeout: 1000, maxTimeout: 90000, outputMaxLen: 200 } }
        : undefined) };
      const ag = { get: () => ({ id: 'a', settings: { 'shell-tools': { maxTimeout: 60000 } } }) };
      const r = settingLayers(envOf({ agents: ag, config: cfg, workspace }), { agentId: 'a', conversationId: 'u~a' });
      expect(r.unit('shell-tools')).toEqual({ defaultTimeout: 5000, maxTimeout: 60000, outputMaxLen: 100 });
      // 仅工作区 + 全局（无 agentId）：W 覆盖全局
      expect(settingLayers(envOf({ config: cfg, workspace }), { conversationId: 'u~a' }).unit('shell-tools'))
        .toEqual({ defaultTimeout: 5000, maxTimeout: 90000, outputMaxLen: 100 });
    });

    it('未挂载 / 无 conversationId / 服务缺席 / 面无该方法 = W 层空，链与 unit 同形不断', () => {
      const full = envOf({ agents, config, workspace });
      expect(settingLayers(full, { agentId: 'a', conversationId: 'other' }).workspaceUnit('shell-tools')).toBeUndefined();
      expect(settingLayers(full, { agentId: 'a' }).workspaceUnit('shell-tools')).toBeUndefined();
      expect(settingLayers(envOf({ agents, config }), { agentId: 'a', conversationId: 'u~a' }).workspaceUnit('shell-tools')).toBeUndefined();
      // 旧壳垫片（无 conversationSettings）：可选方法软取不抛
      const r = settingLayers(envOf({ agents, config, workspace: {} }), { agentId: 'a', conversationId: 'u~a' });
      expect(r.workspaceUnit('shell-tools')).toBeUndefined();
      expect(r.unit('timers')).toEqual({ timezone: 'Agent TZ', holidays: ['1-1'] });
    });

    it('非对象条目 settings / 非对象单元值 → 层空 / 单元 undefined（对象守卫内置）', () => {
      const r = settingLayers(envOf({ workspace: { conversationSettings: () => 'garbage' } }), { conversationId: 'u~a' });
      expect(r.workspaceUnit('x')).toBeUndefined();
      const r2 = settingLayers(envOf({ workspace: { conversationSettings: () => ({ persona: 'text-shape' }) } }), { conversationId: 'u~a' });
      expect(r2.workspaceUnit('persona')).toBe('text-shape');
      expect(r2.unit('persona')).toBeUndefined();
    });
  });


  it('config.settings 非对象（损坏文件）→ 全局层空而非抛', () => {
    const r = settingLayers(envOf({ config: { get: () => 'garbage' } }), {});
    expect(r.globalUnit('x')).toBeUndefined();
    expect(r.globalPath('x')).toBeUndefined();
  });
});
