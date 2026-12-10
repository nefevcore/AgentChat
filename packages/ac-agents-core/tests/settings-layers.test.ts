// ============================================================
// ac-agents-core/tests/settings-layers.test.ts —— 设置分层解析单源（cr-1561）
//   · pickLayered：首见合法值 / 非法跳层 / 缺省归因 / falsy 合法值
//   · settingLayers：四层读面 + 服务缺席降级 + chain 层名同形 + 宿主面形态（仅 get，cr-1586）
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

  it('各层值域不同：归一放候选构造处（accept 恒等）', () => {
    type OnAsk = { onAsk: 'allow' | 'ask' | 'deny'; strength?: 'full' };
    const fromSession = (v: string | undefined): OnAsk | undefined =>
      v === 'allow-full' ? { onAsk: 'allow', strength: 'full' }
        : v === 'allow' || v === 'allow-sandbox' ? { onAsk: 'allow' }
          : v === 'ask' || v === 'deny' ? { onAsk: v } : undefined;
    const fromPersistent = (v: unknown): OnAsk | undefined =>
      v === 'allow' || v === 'ask' || v === 'deny' ? { onAsk: v } : undefined; // Agent 层无 full 档（全局层自 cr-1688 认——见 settingLayers 的 chain normalize 用例）
    const hit = pickLayered<OnAsk>([
      { layer: '会话', value: fromSession('allow-full') },
      { layer: 'Agent', value: fromPersistent('deny') },
    ], undefined, { onAsk: 'ask' });
    expect(hit).toEqual({ value: { onAsk: 'allow', strength: 'full' }, layer: '会话' });
    expect(pickLayered<OnAsk>([{ layer: 'Agent', value: fromPersistent('allow-full') }], undefined, { onAsk: 'ask' }).layer)
      .toBe(DEFAULT_LAYER); // Agent 层出现 full 词 = 不认，回落缺省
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
    expect(r.chain('timers', 'timezone').map((c) => c.layer)).toEqual(['Agent 设置（agents/?/timers.json）', '全局 config（config.json settings.timers.timezone）']);
  });

  it('无 agentId 时无 Agent 层（宿主直调面：无身份 = 不读 agents 面）', () => {
    const r = settingLayers(envOf({ agents, config }), { conversationId: 'u~a' });
    expect(r.unit('timers')).toBeUndefined();
    expect(r.agentUnit('timers')).toBeUndefined();
    expect(r.globalUnit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
  });

  it('cr-1586 宿主面形态（仅 get、无 settingsOf）：Agent 层读面不抛；合成按在场层——仅全局 / 仅 Agent / 两层皆空 → undefined', () => {
    expect(settingLayers(envOf({ config }), { agentId: 'a' }).unit('timers')).toEqual({ timezone: 'Global TZ', holidays: ['1-1'] });
    expect(settingLayers(envOf({ agents }), { agentId: 'a' }).unit('timers')).toEqual({ timezone: 'Agent TZ' });
    expect(settingLayers(envOf({}), { agentId: 'a' }).unit('timers')).toBeUndefined();
    expect(settingLayers(envOf({ agents }), { agentId: 'ghost' }).unit('timers')).toBeUndefined(); // 未知 id = 无 Agent 层
    expect(settingLayers(envOf({ agents }), { agentId: 'a' }).chain('timers', 'timezone')[0]).toEqual({ layer: 'Agent 设置（agents/a/timers.json）', value: 'Agent TZ' });
  });

  it('chain：会话层仅 sessionKey 给定且有会话键时出现；层名同形', () => {
    const r = settingLayers(envOf({ agents, config, convSettings: conv }), { agentId: 'a', conversationId: 'u~a' });
    expect(r.chain('permission-gate', 'onAsk', { sessionKey: 'approval' })).toEqual([
      { layer: '会话键 approval（u~a）', value: 'deny' },
      { layer: 'Agent 设置（agents/a/permission-gate.json）', value: undefined },
      { layer: '全局 config（config.json settings.permission-gate.onAsk）', value: undefined },
    ]);
    expect(r.chain('timers', 'timezone')).toEqual([
      { layer: 'Agent 设置（agents/a/timers.json）', value: 'Agent TZ' },
      { layer: '全局 config（config.json settings.timers.timezone）', value: 'Global TZ' },
    ]);
  });

  it('chain normalize（cr-1688）：逐层归一——不认的值 → undefined（跳层）；未给的层原值透传', () => {
    const unit = { 'permission-gate': { onAsk: 'allow-full' } };
    const config = { get: (key: string) => (key === 'settings' ? unit : undefined) };
    const r = settingLayers(envOf({
      agents: { get: () => ({ id: 'a', settings: { 'permission-gate': { onAsk: 'allow-full' } } }) }, config, convSettings: conv,
    }), { agentId: 'a', conversationId: 'u~a' });
    const three = (v: unknown) => (v === 'allow' || v === 'ask' || v === 'deny' ? v : undefined); // Agent 层：三值
    const four = (v: unknown) => (v === 'allow-full' ? 'full' : three(v)); // 全局层：四档
    expect(r.chain('permission-gate', 'onAsk', { sessionKey: 'approval', normalize: { agent: three, global: four } }).map((c) => [c.layer, c.value])).toEqual([
      ['会话键 approval（u~a）', 'deny'], // 未给 session 归一 → 原值透传
      ['Agent 设置（agents/a/permission-gate.json）', undefined], // Agent 层不认 full 词
      ['全局 config（config.json settings.permission-gate.onAsk）', 'full'],
    ]);
  });

  it('非对象单元值（旧 string 形状 persona）不拆字符——chain 取键 undefined', () => {
    const r = settingLayers(envOf({ agents }), { agentId: 'a' });
    expect(r.agentUnit('persona')).toBe('text-shape');
    expect(r.chain('persona', 'text')[0].value).toBeUndefined();
  });

  it('config.settings 非对象（损坏文件）→ 全局层空而非抛', () => {
    const r = settingLayers(envOf({ config: { get: () => 'garbage' } }), {});
    expect(r.globalUnit('x')).toBeUndefined();
    expect(r.globalPath('x')).toBeUndefined();
  });
});
