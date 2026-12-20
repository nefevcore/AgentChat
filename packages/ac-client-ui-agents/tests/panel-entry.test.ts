// ============================================================
// ac-client-ui-agents/tests/panel-entry.test.ts —— Agent 列表面板入口策略（cr-1896）
//
// RosterCore.enterDefaultAgent（落点三级：上次 Agent 可恢复 → 名册首位 → 空名册不动）
// + panelEntry.enterAgentsPanel（本域判据「Agent 或群选中 ∧ 不在独立会话」/ 互斥
// 清残留选中 / 名册刷新落定后再落）。桩 = RosterCore 直实例化（零 cordis；无 rpc
// 时 requestAgents 立即落定）+ 结构子集 groups / singles 桩。
// ============================================================
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { ref, type Ref } from 'vue';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
}
const storage = new MemoryStorage();

type Core = import('../client/index.ts').RosterCore;
let RosterCore: typeof import('../client/index.ts').RosterCore;
let enterAgentsPanel: typeof import('../client/panelEntry.ts').enterAgentsPanel;
let saveLastContext: typeof import('ac-client-runtime').saveLastContext;

beforeAll(async () => {
  // lastContext 小件在模块加载期捕获 localStorage——垫片须先于 runtime 导入
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  RosterCore = (await import('../client/index.ts')).RosterCore;
  enterAgentsPanel = (await import('../client/panelEntry.ts')).enterAgentsPanel;
  saveLastContext = (await import('ac-client-runtime')).saveLastContext;
});
beforeEach(() => { storage.clear(); });

function coreWith(ids: string[]): Core {
  const core = new RosterCore();
  core.setAgents(ids.map((id) => ({ id })) as never);
  return core;
}

function rig(core: Core, opts: { single?: string; group?: string; gate?: Promise<void> } = {}) {
  const activeSingleId = ref(opts.single ?? '');
  const activeGroupId = ref(opts.group ?? '');
  const calls: string[] = [];
  const deps = {
    roster: {
      requestAgents: async () => { calls.push('requestAgents'); if (opts.gate) await opts.gate; },
      activeAgentId: core.activeAgentId,
      clearSelection: () => { calls.push('clearSelection'); core.clearSelection(); },
      enterDefaultAgent: () => core.enterDefaultAgent(),
    },
    groups: { activeGroupId },
    singles: { activeSingleId, deselectSingle: () => { calls.push('deselectSingle'); activeSingleId.value = ''; } },
  };
  return { deps, calls, activeSingleId, activeGroupId };
}

describe('cr-1896 · RosterCore.enterDefaultAgent：落点三级', () => {
  it('lastContext=agent 且在名册 → 恢复该 Agent（不取名册首位）；不在名册 → 名册首位', () => {
    saveLastContext({ kind: 'agent', id: 'beta' });
    const core = coreWith(['alpha', 'beta', 'gamma']);
    expect(core.enterDefaultAgent()).toBe('beta');
    expect(core.activeAgentId.value).toBe('beta');
    saveLastContext({ kind: 'agent', id: 'ghost' });
    const fresh = coreWith(['alpha', 'beta']);
    expect(fresh.enterDefaultAgent()).toBe('alpha'); // 名册首位 = 最近活跃（列表同序）
  });

  it('无 lastContext（上次在独立会话 / 群）→ 名册首位；名册空 → null 不动；lastContext=single 不被改写成 agent 之外的值', () => {
    saveLastContext({ kind: 'single', id: 's1' });
    const core = coreWith(['alpha']);
    expect(core.enterDefaultAgent()).toBe('alpha');
    expect(core.activeAgentId.value).toBe('alpha');
    expect(JSON.parse(storage.getItem('agentchat.lastContext')!)).toEqual({ kind: 'agent', id: 'alpha' }); // 落点写回——迟到的 single 恢复链不抢位
    const empty = coreWith([]);
    expect(empty.enterDefaultAgent()).toBeNull();
    expect(empty.activeAgentId.value).toBe('');
  });
});

describe('cr-1896 · enterAgentsPanel：进 Agent 列表面板的主区落点', () => {
  it('已在本域（Agent 选中 / 群选中，且不在独立会话）→ 不动，不碰互斥', async () => {
    const agent = rig(coreWith(['alpha', 'beta']));
    agent.deps.roster.activeAgentId.value = 'beta';
    expect(await enterAgentsPanel(agent.deps)).toBeNull();
    expect(agent.calls).toEqual(['requestAgents']);
    const group = rig(coreWith(['alpha']), { group: 'g1' });
    expect(await enterAgentsPanel(group.deps)).toBeNull();
    expect(group.calls).toEqual(['requestAgents']);
  });

  it('主区在独立会话 → 清会话选中 + 清残留 Agent 选中（防 toggle 反选）→ 落上次 Agent / 名册首位', async () => {
    saveLastContext({ kind: 'agent', id: 'beta' });
    const core = coreWith(['alpha', 'beta']);
    const r = rig(core, { single: 's1' });
    core.activeAgentId.value = 'beta'; // 残留：主区在 single 时 talk 视角不激活
    expect(await enterAgentsPanel(r.deps)).toBe('beta');
    expect(r.activeSingleId.value).toBe('');
    expect(core.activeAgentId.value).toBe('beta');
    expect(r.calls).toEqual(['requestAgents', 'deselectSingle', 'clearSelection']);
  });

  it('主区空（Agent 列表页从未选过）→ 名册首位；名册空 → 落点 null；roster 行缺席 → 不动', async () => {
    const r = rig(coreWith(['alpha', 'beta']));
    expect(await enterAgentsPanel(r.deps)).toBe('alpha');
    const none = rig(coreWith([]));
    expect(await enterAgentsPanel(none.deps)).toBeNull();
    expect(none.calls).toEqual(['requestAgents', 'deselectSingle', 'clearSelection']);
    expect(await enterAgentsPanel({ groups: null, singles: null })).toBeNull();
  });

  it('等名册刷新落定再落（与 chat-core 启动链同一趟航班）', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const r = rig(coreWith(['alpha']), { gate });
    const p = enterAgentsPanel(r.deps);
    await Promise.resolve();
    expect(r.deps.roster.activeAgentId.value).toBe('');
    release();
    expect(await p).toBe('alpha');
  });
});
