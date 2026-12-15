// ============================================================
// ac-client-ui-agents/tests/use-agent-settings.test.ts —— Agent 设置节编排（cr-1687）
//
// 锁随面板重写收口的行为：
//   ① 装配通道（agents/assembly）只在第三方插件页签在场时走——此前无条件
//      加载，开一次编辑器可能为算装配拉起该 Agent 的壳；
//   ② 动作回执：loadAgent 失败回 false（宿主留列表）、保存失败回 false + 错误文案；
//   ③ 装配热刷新不吞未保存的档案编辑（基线只同步 tools / settings 两键）
//      + 装载窗口不残留上一位的定时任务；
//   ④ cr-1700 撤销：草稿回到保存基线（配置 / 双文档 / 定时任务 / 装配差异）。
// runtime 经 setClientRuntime 注入 rpc / slots 桩（defaultRpc 与页签解析面的
// 读取口）。node 环境。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { nextTick } from 'vue';
import { resetClientRuntime, setClientRuntime } from 'ac-client-runtime';
import { initSettingsTabs } from 'ac-client-ui-settings/client/api';
import { useAgentSettings, type AgentTimerFace } from '../client/useAgentSettings.ts';

type Handler = (type: string, args: unknown[]) => void;

/** runtime 桩：rpc 按 method 路由到预置载荷（函数形态接 params），slots 供页签解析 */
function installRuntime(opts: { routes: Record<string, unknown>; tabs?: unknown[] }) {
  const log: Array<{ method: string; params: unknown }> = [];
  const handlers: Handler[] = [];
  const rpc = {
    call: async (method: string, params?: Record<string, unknown>) => {
      log.push({ method, params });
      const hit = opts.routes[method];
      if (hit === undefined) throw new Error('unexpected rpc: ' + method);
      if (hit instanceof Error) throw hit;
      return typeof hit === 'function' ? (hit as (p: Record<string, unknown>) => unknown)(params ?? {}) : hit;
    },
    onEvent: (h: Handler) => { handlers.push(h); return () => undefined; },
    onOpen: () => () => undefined,
    onClose: () => () => undefined,
    onEpoch: () => () => undefined,
  };
  const slots = {
    entries: (key: string) => (key === 'agent-pane:tab' ? opts.tabs ?? [] : []),
    version: () => 0,
  };
  // 页签解析面（extensionTabs）的缓存失效轴 = slots/changed 版本计数——与应用内
  // 「注册页签 → 发 slots/changed」同路径：每个用例安装后 bump 一次，computed 重读桩
  const slotHandlers: ((key: string) => void)[] = [];
  const ctx = { rpc, slots, on: (_event: 'slots/changed', cb: (key: string) => void) => { slotHandlers.push(cb); return () => undefined; } };
  setClientRuntime(ctx as never);
  initSettingsTabs(ctx as never);
  for (const h of slotHandlers) h('agent-pane:tab');
  return {
    log,
    get calls(): string[] { return log.map((l) => l.method); },
    emit: (type: string, ...args: unknown[]) => { for (const h of handlers) h(type, args); },
  };
}

/** 定时任务面桩：按 Agent 给条目；failIds 读取即抛 */
function timerFace(entriesByAgent: Record<string, unknown[]> = {}, failIds: string[] = []): AgentTimerFace {
  return {
    getAgentTimers: async (agentId: string) => {
      if (failIds.includes(agentId)) throw new Error('timers down');
      return { entries: (entriesByAgent[agentId] ?? []) as never };
    },
    saveAgentTimers: async (_agentId: string, entries: never) => ({ entries }),
  };
}

function configOf(id: string, extra: Record<string, unknown> = {}): unknown {
  return { config: { id, name: '名-' + id, rows: { include: ['logger-console', 'browser'] }, ...extra } };
}

const PLUGIN_TAB = [{ meta: { def: { id: 'x', label: 'X', component: {} } } }];

function routesOf(): Record<string, unknown> {
  return {
    'agents/read-doc': {},
    'agents/get-config': (p: { agentId: string }) => {
      if (p.agentId === 'a') return configOf('a');
      if (p.agentId === 'b') return configOf('b');
      throw new Error('unknown agent: ' + p.agentId);
    },
    'config/get': { config: { llmProviders: {} } },
    'config/schema': { groups: [], sections: [], units: [{ unit: 'permission-gate', label: '权限审批', fields: [{ name: 'onAsk', label: '工具审批', type: 'string' }] }] },
    'agents/assembly': {
      assembly: {
        agentId: 'a',
        settings: { enabled: [], configs: { foo: { a: 1 } } },
        tools: { include: ['browser'], exclude: [], enabled: [], catalog: [] },
      },
    },
    'agents/assembly/update': {},
    'agents/update-config': {},
    'agents/save-doc': {},
    'agents/delete': {},
    'agents/list': { agents: [] },
    'conversation/stats': { running: [] },
    'session/roster': { rows: [] },
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 20));

afterEach(() => { resetClientRuntime(); });

describe('cr-1687 · 装配通道按插件页签门控', () => {
  it('无插件页签：loadAgent 不触 agents/assembly（不为算装配拉壳）；菜单行透出', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    expect(await s.loadAgent('a')).toBe(true);
    expect(rt.calls).not.toContain('agents/assembly');
    expect(s.agentRows.value).toEqual(['logger-console', 'browser']);
    expect(s.agentRaw.value.tools).toBeUndefined();
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });

  it('插件页签在场：装配视图并入 raw.tools / raw.settings（页签组件的读写面）', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: PLUGIN_TAB });
    const s = useAgentSettings(timerFace());
    expect(await s.loadAgent('a')).toBe(true);
    expect(rt.calls.filter((c) => c === 'agents/assembly')).toHaveLength(1);
    expect(s.agentRaw.value.tools.include).toEqual(['browser']);
    expect(s.agentRaw.value.settings).toEqual({ foo: { a: 1 } });
    s.disposeWs();
  });

  it('装配热刷新不吞未保存的档案编辑（基线只同步 tools / settings 两键）', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: PLUGIN_TAB });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, name: '改名未保存' };
    await nextTick();
    expect(s.agentDirty.value).toBe(true);
    rt.emit('agents/updated', { id: 'a' });
    await flush();
    expect(rt.calls.filter((c) => c === 'agents/assembly')).toHaveLength(2); // 刷新发生
    expect(s.agentDirty.value).toBe(true); // 档案编辑仍在
    expect(s.agentAssemblyDirty.value).toBe(false);
    s.disposeWs();
  });

  it('无插件页签：agents/updated / plugin 事件零装配请求', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    rt.emit('agents/updated', { id: 'a' });
    rt.emit('plugin/updated');
    await flush();
    expect(rt.calls).not.toContain('agents/assembly');
    s.disposeWs();
  });
});

describe('cr-1687 · 动作回执', () => {
  it('loadAgent 失败回 false + 错误文案；编辑态清空', async () => {
    installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    expect(await s.loadAgent('ghost')).toBe(false);
    expect(s.error.value).toContain('加载 Agent 配置失败');
    expect(s.agentId.value).toBe('');
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });

  it('保存：装配通道未启用时只走 agents/update-config（name 补丁）', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, name: '新名' };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(rt.calls).not.toContain('agents/assembly/update');
    const upd = rt.log.filter((l) => l.method === 'agents/update-config');
    expect(upd).toHaveLength(1);
    expect(upd[0]!.params).toMatchObject({ agentId: 'a', patch: { name: '新名' } });
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });

  it('保存失败回 false + 错误文案（宿主就地呈现），脏态保留', async () => {
    installRuntime({ routes: { ...routesOf(), 'agents/update-config': new Error('boom') }, tabs: [] });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, name: '新名' };
    await nextTick();
    expect(await s.saveAgent()).toBe(false);
    expect(s.error.value).toContain('保存失败: boom');
    expect(s.agentDirty.value).toBe(true);
    s.disposeWs();
  });

  it('插件页签改 raw.settings → 保存走 agents/assembly/update（settings 单元补丁）', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: PLUGIN_TAB });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, settings: { foo: { a: 2 } } };
    await nextTick();
    expect(s.agentAssemblyDirty.value).toBe(true);
    expect(await s.saveAgent()).toBe(true);
    const asm = rt.log.filter((l) => l.method === 'agents/assembly/update');
    expect(asm).toHaveLength(1);
    expect(asm[0]!.params).toMatchObject({ agentId: 'a', patch: { settings: { foo: { a: 2 } } } });
    // 装配字段不重复写：update-config 的补丁只含档案键（无 settings）
    const upd = rt.log.find((l) => l.method === 'agents/update-config')!;
    expect((upd.params as { patch: Record<string, unknown> }).patch.settings).toBeUndefined();
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });
});

describe('cr-1687 · 清单重拉', () => {
  it('loadAgents：保存后重拉清单（名称 / 档位徽章即时反映落盘结果）；失败保留旧数据', async () => {
    installRuntime({
      routes: { ...routesOf(), 'agents/list': { agents: [{ id: 'a', name: '改名后', toolMode: 'tc-none' }] } },
      tabs: [],
    });
    const s = useAgentSettings(timerFace());
    await s.loadAgents();
    expect(s.agents.value.map((a) => [a.name, a.toolMode])).toEqual([['改名后', 'tc-none']]);
    installRuntime({ routes: { ...routesOf(), 'agents/list': new Error('list down') }, tabs: [] });
    await s.loadAgents();
    expect(s.agents.value[0]!.name).toBe('改名后'); // 失败不清空
    s.disposeWs();
  });
});

describe('cr-1687 · 装载窗口不串台', () => {
  it('上一位的定时任务不残留：下一位读取失败 → 空清单（不是上一位的条目）', async () => {
    installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace({ a: [{ id: 't1', label: 'A 的任务' }] }, ['b']));
    await s.loadAgent('a');
    expect(s.agentTimers.value).toHaveLength(1);
    expect(await s.loadAgent('b')).toBe(true);
    expect(s.agentId.value).toBe('b');
    expect(s.agentTimers.value).toEqual([]);
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });
});

describe('cr-1700 · 撤销（revertAgent——页头常驻「撤销更改」）', () => {
  it('草稿回到保存基线：配置 / 双文档 / 定时任务全部还原，脏态清除', async () => {
    installRuntime({ routes: routesOf(), tabs: [] });
    const timer = { id: 't1', label: 'A 的任务', enabled: true, when: [], action: { text: 'x' } };
    const s = useAgentSettings(timerFace({ a: [timer] }));
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, name: '改名未保存' };
    s.agentEnabled.value = true;
    s.agentContent.value = '# 人格';
    s.agentTimers.value = [];
    await nextTick();
    expect(s.agentDirty.value).toBe(true);
    s.revertAgent();
    await nextTick();
    expect(s.agentRaw.value.name).toBe('名-a');
    expect(s.agentEnabled.value).toBe(false);
    expect(s.agentContent.value).toBe('');
    expect(s.agentTimers.value).toEqual([timer]);
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });

  it('插件页签在场：装配差异的未保存编辑随撤销回位（基线键序同步，不误报脏）', async () => {
    installRuntime({ routes: routesOf(), tabs: PLUGIN_TAB });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, settings: { foo: { a: 2 } } };
    await nextTick();
    expect(s.agentAssemblyDirty.value).toBe(true);
    s.revertAgent();
    await nextTick();
    expect(s.agentRaw.value.settings).toEqual({ foo: { a: 1 } });
    expect(s.agentAssemblyDirty.value).toBe(false);
    expect(s.agentDirty.value).toBe(false);
    s.disposeWs();
  });

  it('未装载（无基线）：撤销零动作', () => {
    installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    s.revertAgent();
    expect(s.agentRaw.value).toEqual({});
    expect(s.agentId.value).toBe('');
    s.disposeWs();
  });
});

/** 末次 agents/update-config 的补丁（单元映射断言共用） */
const lastPatch = (rt: ReturnType<typeof installRuntime>) =>
  (rt.log.filter((l) => l.method === 'agents/update-config').at(-1)!.params as { patch: Record<string, unknown> }).patch;

describe('cr-1730 / cr-1760 · 声明单元（审批走通用 raw.units 通道）读写映射', () => {
  /** loadMeta 取 schema.units → loadAgent 按单元名清单物化 */
  async function loaded(rt: ReturnType<typeof installRuntime>) {
    const s = useAgentSettings(timerFace());
    await s.loadMeta();
    expect(s.schemaUnits.value.map((u) => u.unit)).toEqual(['permission-gate']);
    expect(await s.loadAgent('a')).toBe(true);
    return s;
  }

  it('读：agents/get-config 的声明单元 settings[unit] → raw.units[unit]（原样）；未设置 / 非对象不落键；非声明单元不物化；原始快照进 unitsSaved', async () => {
    const rt = installRuntime({ routes: {
      ...routesOf(),
      'agents/get-config': (p: { agentId: string }) => configOf(p.agentId, p.agentId === 'a'
        ? { settings: { 'permission-gate': { onAsk: 'allow' }, other: { k: 1 } } }
        : {}),
    }, tabs: [] });
    const s = await loaded(rt);
    expect(s.agentRaw.value.units).toEqual({ 'permission-gate': { onAsk: 'allow' } });
    expect(s.agentUnitsSaved.value).toEqual({ 'permission-gate': { onAsk: 'allow' } });
    expect(s.agentRaw.value.settings).toBeUndefined(); // 装配通道未启用：其余单元不进 raw
    expect(await s.loadAgent('b')).toBe(true);
    expect('units' in s.agentRaw.value).toBe(false);
    expect(s.agentUnitsSaved.value).toEqual({});
    s.disposeWs();
  });

  it('写：草稿 diff → patch.settings[unit]（字段级 null = 删键）；恢复继承（整单元删空）→ 单元级 null（服务端删单元）；未编辑不触碰 settings', async () => {
    const rt = installRuntime({ routes: {
      ...routesOf(),
      'agents/get-config': (p: { agentId: string }) => configOf(p.agentId, p.agentId === 'a'
        ? { settings: { 'permission-gate': { onAsk: 'allow', other: 1 } } }
        : {}),
    }, tabs: [] });
    const s = await loaded(rt);
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toBeUndefined(); // 未编辑：不触碰 settings
    s.agentRaw.value = { ...s.agentRaw.value, units: { 'permission-gate': { onAsk: 'deny', other: 1 } } };
    await nextTick();
    expect(s.agentDirty.value).toBe(true);
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': { onAsk: 'deny' } }); // 只写动过的键
    s.agentRaw.value = { ...s.agentRaw.value, units: {} };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': null }); // 整单元删空 = 删单元
    s.disposeWs();
  });

  it('保存后 diff 基线随已发补丁刷新（评审 H1）：删键保存 → 加回原值再保存 → 第二次也发补丁（陈旧基线会判未改动而静默丢失）', async () => {
    const rt = installRuntime({ routes: {
      ...routesOf(),
      'agents/get-config': (p: { agentId: string }) => configOf(p.agentId, p.agentId === 'a'
        ? { settings: { 'permission-gate': { onAsk: 'allow' } } }
        : {}),
    }, tabs: [] });
    const s = await loaded(rt);
    // ① 恢复继承：草稿删单元 → patch { 'permission-gate': null }
    s.agentRaw.value = { ...s.agentRaw.value, units: {} };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': null });
    expect(s.agentUnitsSaved.value).toEqual({}); // 基线已随补丁刷新
    // ② 加回原值 allow：若基线陈旧会判「与快照相等」→ 不发 settings；基线正确则整单元写入
    s.agentRaw.value = { ...s.agentRaw.value, units: { 'permission-gate': { onAsk: 'allow' } } };
    await nextTick();
    expect(s.agentDirty.value).toBe(true);
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': { onAsk: 'allow' } });
    expect(s.agentUnitsSaved.value).toEqual({ 'permission-gate': { onAsk: 'allow' } });
    // ③ 改一键 → 只写该键；基线只动该键
    s.agentRaw.value = { ...s.agentRaw.value, units: { 'permission-gate': { onAsk: 'deny' } } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': { onAsk: 'deny' } });
    expect(s.agentUnitsSaved.value).toEqual({ 'permission-gate': { onAsk: 'deny' } });
    s.disposeWs();
  });

  it('继承态首次覆盖：快照无该单元 → 草稿整单元写入', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = await loaded(rt);
    s.agentRaw.value = { ...s.agentRaw.value, units: { 'permission-gate': { onAsk: 'ask' } } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': { onAsk: 'ask' } });
    s.disposeWs();
  });
});
describe('cr-1732 · 沙箱允许路径（Agent 层安全单元）读写映射', () => {
  it('读：agents/get-config 的 settings.security → raw.security（原单元，含其余键）；缺席 / 空对象不落键；其余单元不物化', async () => {
    const rt = installRuntime({ routes: {
      ...routesOf(),
      'agents/get-config': (p: { agentId: string }) => configOf(p.agentId, p.agentId === 'a'
        ? { settings: { security: { allowedPaths: ['/a'], workdir: '/w' }, other: { k: 1 } } }
        : { settings: { security: {} } }),
    }, tabs: [] });
    const s = useAgentSettings(timerFace());
    expect(await s.loadAgent('a')).toBe(true);
    expect(s.agentRaw.value.security).toEqual({ allowedPaths: ['/a'], workdir: '/w' });
    expect(s.agentRaw.value.settings).toBeUndefined();
    expect(await s.loadAgent('b')).toBe(true);
    expect('security' in s.agentRaw.value).toBe(false);
    s.disposeWs();
  });

  it('写：只写 allowedPaths（空条目不落盘）；清空——单元内无其余键 = 单元级 null，有 = 键级 null；未携带不动 settings', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toBeUndefined();
    s.agentRaw.value = { ...s.agentRaw.value, security: { allowedPaths: ['/a', ''] } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ security: { allowedPaths: ['/a'] } });
    s.agentRaw.value = { ...s.agentRaw.value, security: { allowedPaths: [] } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ security: null });
    s.agentRaw.value = { ...s.agentRaw.value, security: { allowedPaths: [], workdir: '/w' } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ security: { allowedPaths: null } });
    s.disposeWs();
  });

  it('审批与沙箱同时编辑：两个单元聚拢在同一个 patch.settings', async () => {
    const rt = installRuntime({ routes: routesOf(), tabs: [] });
    const s = useAgentSettings(timerFace());
    await s.loadAgent('a');
    s.agentRaw.value = { ...s.agentRaw.value, units: { 'permission-gate': { onAsk: 'deny' } }, security: { allowedPaths: ['/a'] } };
    await nextTick();
    expect(await s.saveAgent()).toBe(true);
    expect(lastPatch(rt).settings).toEqual({ 'permission-gate': { onAsk: 'deny' }, security: { allowedPaths: ['/a'] } });
    s.disposeWs();
  });
});
