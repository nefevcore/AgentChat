// ============================================================
// roster-rpc.test.ts —— 名册 session/roster 投影（cr-1185）
//
// fetchAgents（agents 域）：session/roster pair 行 → lastActivity/
// lastMessage（发言口径）；agent⇄agent 对桶不入名册（现语义）。
// fetchGroups（group 域）：群行（成员流折叠）→ lastActivity。
// ============================================================
import { describe, it, expect } from 'vitest';
import { fetchAgents, fetchAgentPresets, RosterCore } from '../client/index.ts';
import { fetchGroups } from 'ac-client-ui-group/client/api';

type Rpc = Parameters<typeof fetchAgents>[0];

/** RPC 桩：按 method 路由到预置载荷（session/roster 失败降级 = 抛错分支） */
function rpcOf(routes: Record<string, unknown>, opts: { failRoster?: boolean } = {}): Rpc {
  return {
    call: async <T>(method: string): Promise<T> => {
      if (method === 'session/roster' && opts.failRoster === true) throw new Error('不可用');
      const hit = routes[method];
      if (hit === undefined) throw new Error('意外 RPC：' + method);
      return hit as T;
    },
  } as Rpc;
}

describe('cr-1185 · fetchAgents ← session/roster', () => {
  it('pair 行 → lastActivity/lastMessage（发言口径 + viewer 归一）；agent⇄agent 不入册；非 pair kind 忽略', async () => {
    const { agents } = await fetchAgents(rpcOf({
      'agents/list': { agents: [{ id: 'alpha', description: '甲' }, { id: 'beta', description: '乙' }] },
      'conversation/stats': { running: [] },
      'session/roster': {
        rows: [
          { key: 'alpha~user', kind: 'pair', lastSpeechAt: '2026-11-10T01:00:05.000Z', lastAgent: 'alpha', lastRole: 'agent', lastText: '在的', lastAt: '2026-11-10T01:00:06.000Z', speech: 2, total: 3 },
          { key: 'user~beta', kind: 'pair', lastSpeechAt: '2026-11-10T02:00:00.000Z', lastAgent: 'user', lastRole: 'agent', lastText: '收到', lastAt: '2026-11-10T02:00:01.000Z', speech: 2, total: 2 },
          // agent⇄agent 对桶：现语义不入名册（矩阵视角承载）——但键不含
          // viewer 时 toAgentList 自然不映射，此处行本身仍会被传换面过滤
          { key: 'alpha~beta', kind: 'pair', lastSpeechAt: '2026-11-10T03:00:00.000Z', lastAgent: 'beta', lastRole: 'agent', lastText: '对桶', lastAt: null, speech: 1, total: 1 },
          { key: '3f2b8c1a-9d4e-4f7a-b2c6-1e8a5d0f9b31', kind: 'single', lastSpeechAt: '2026-11-10T04:00:00.000Z', lastAgent: 'alpha', lastRole: 'agent', lastText: '独立', lastAt: null, speech: 1, total: 1 },
        ],
        warm: 'warm',
      },
    }));
    const alpha = agents.find((a) => a.id === 'alpha')!;
    expect(alpha.lastActivity).toBe(Date.parse('2026-11-10T01:00:05.000Z'));
    expect(alpha.lastMessage).toMatchObject({ role: 'agent', agent_id: 'alpha', content: '在的', timestamp: '2026-11-10T01:00:05.000Z' });
    const beta = agents.find((a) => a.id === 'beta')!;
    // viewer 归一：lastAgent 'user' → role 'user'、agent_id 'user'
    expect(beta.lastMessage).toMatchObject({ role: 'user', agent_id: 'user', content: '收到' });
  });

  it('session/roster 失败 → 静默降级（无活动面，名册仍可建）', async () => {
    const { agents } = await fetchAgents(rpcOf({
      'agents/list': { agents: [{ id: 'alpha', description: '甲' }] },
      'conversation/stats': { running: [] },
    }, { failRoster: true }));
    expect(agents).toHaveLength(1);
    expect(agents[0]!.lastActivity).toBeUndefined();
    expect(agents[0]!.lastMessage).toBeUndefined();
  });
});

describe('cr-1185 · fetchGroups ← session/roster', () => {
  it('group 行（成员流折叠）→ lastActivity；缺席 = 无字段；失败降级', async () => {
    const routes: Record<string, unknown> = {
      'group/list': { groups: [{ id: 'g-g1x', name: '群一', members: ['alpha', 'beta'] }, { id: 'g-g2x', name: '群二', members: ['alpha'] }] },
      'session/roster': {
        rows: [
          { key: 'g-g1x', kind: 'group', lastSpeechAt: '2026-11-10T05:00:00.000Z', lastAgent: 'beta', lastRole: 'agent', lastText: 'B', lastAt: '2026-11-10T05:00:01.000Z', speech: 4, total: 6 },
        ],
      },
    };
    const { groups } = await fetchGroups(rpcOf(routes) as never);
    const g1 = groups.find((g) => g.group_id === 'g-g1x')!;
    expect(g1.lastActivity).toBe(Date.parse('2026-11-10T05:00:00.000Z'));
    // 无 roster 行的群：无 lastActivity 字段（旧形态兼容）
    const g2 = groups.find((g) => g.group_id === 'g-g2x')!;
    expect(g2.lastActivity).toBeUndefined();
    // 失败降级
    const { groups: degraded } = await fetchGroups(rpcOf({ 'group/list': routes['group/list'] }, { failRoster: true }) as never);
    expect(degraded).toHaveLength(2);
    expect(degraded[0]!.lastActivity).toBeUndefined();
  });
});

describe('cr-1739 · fetchAgentPresets ← agents/presets + getAgentAvatar 预设回落', () => {
  it('hasAvatar=true → 版本化 URL；false / 旧宿主无字段 → null（不盲打 404）；RosterCore.getAgentAvatar 名册未命中回落预设目录', async () => {
    const { presets } = await fetchAgentPresets(rpcOf({ 'agents/presets': { presets: [
      { id: '__standard__', name: '标准模式', label: '标准模式', description: '', default: true, hasAvatar: true, avatarVersion: '12:34' },
      { id: '__creator__', name: '创造模式', label: '创造模式', description: '', default: false, hasAvatar: false },
      { id: '__abap_dev__', name: 'ABAP开发模式', label: 'ABAP开发模式', description: '', default: false },
    ] } }));
    expect(presets[0]).toMatchObject({ id: '__standard__', avatar: '/api/agents/__standard__/avatar?v=12%3A34' });
    expect(presets[1]!.avatar).toBeNull();
    expect(presets[2]!.avatar).toBeNull();
    // 名册命中优先 → 预设目录回落 → null
    const core = new RosterCore();
    core.agents.value = [{ id: 'alpha', name: '甲', description: '', avatar: '/api/agents/alpha/avatar?v=1:2' }];
    core.presets.value = presets;
    expect(core.getAgentAvatar('alpha')).toBe('/api/agents/alpha/avatar?v=1:2');
    expect(core.getAgentAvatar('__standard__')).toBe('/api/agents/__standard__/avatar?v=12%3A34');
    expect(core.getAgentAvatar('__creator__')).toBeNull();
    expect(core.getAgentAvatar('nobody')).toBeNull();
  });
});

describe('cr-1776 · requestAgents / fetchPresets 在途共享', () => {
  /** 记录调用 + 航班悬停的桩（interaction 落定前才看得出共享：release 放闸） */
  function gatedRpc(routes: Record<string, unknown>) {
    const calls: Array<{ method: string }> = [];
    let release: () => void = () => {};
    let gate = new Promise<void>((r) => { release = r; });
    const rpc = {
      call: async <T>(method: string): Promise<T> => {
        calls.push({ method });
        await gate;
        const hit = routes[method];
        if (hit === undefined) throw new Error('意外 RPC：' + method);
        return hit as T;
      },
    } as Rpc;
    return { rpc, calls, release: () => release() };
  }
  const routes = {
    'agents/list': { agents: [{ id: 'alpha', description: '甲' }] },
    'conversation/stats': { running: [] },
    'session/roster': { rows: [] },
    'agents/presets': { presets: [{ id: '__standard__', name: '标准', label: '标准', description: '', default: true }] },
  };
  const count = (calls: Array<{ method: string }>, m: string) => calls.filter((c) => c.method === m).length;

  it('并发 requestAgents 只发一趟三帧 + 一趟 agents/presets；onLoaded 逐调用方都触发；落定后再发新航班', async () => {
    const { rpc, calls, release } = gatedRpc(routes);
    const core = new RosterCore();
    core.bindRpc(rpc);
    const loaded: number[] = [];
    const p1 = core.requestAgents((list) => loaded.push(list.length));
    const p2 = core.requestAgents((list) => loaded.push(list.length));
    void core.requestAgents();
    expect(count(calls, 'agents/list')).toBe(1);
    expect(count(calls, 'conversation/stats')).toBe(1);
    expect(count(calls, 'session/roster')).toBe(1);
    expect(count(calls, 'agents/presets')).toBe(1);
    expect(loaded).toEqual([]); // 航班未落定
    release();
    await Promise.all([p1, p2]);
    expect(loaded).toEqual([1, 1]); // 每个带回调的调用方各自收口
    expect(core.agents.value.map((a) => a.id)).toEqual(['alpha']);
    expect(core.presets.value.map((p) => p.id)).toEqual(['__standard__']);
    // 航班落定即释放：下一拍正常新发（不是结果缓存）
    const p3 = core.requestAgents();
    expect(count(calls, 'agents/list')).toBe(2);
    expect(count(calls, 'agents/presets')).toBe(2);
    release();
    await p3;
  });

  it('航班失败静默：onLoaded 不触发、调用方 Promise 照常落定、航班释放', async () => {
    const { rpc, calls, release } = gatedRpc({ ...routes, 'agents/list': undefined });
    const core = new RosterCore();
    core.bindRpc(rpc);
    let loaded = 0;
    const p = core.requestAgents(() => { loaded++; });
    release();
    await p;
    expect(loaded).toBe(0);
    expect(core.agents.value).toEqual([]);
    // 预设航班独立成功（名册失败不连带预设）
    expect(core.presets.value.map((p) => p.id)).toEqual(['__standard__']);
    // 失败也释放航班：修正后可重发
    const fixed = gatedRpc(routes);
    core.bindRpc(fixed.rpc);
    fixed.release();
    await core.requestAgents();
    expect(core.agents.value.map((a) => a.id)).toEqual(['alpha']);
    expect(count(calls, 'agents/list')).toBe(1);
  });
});
