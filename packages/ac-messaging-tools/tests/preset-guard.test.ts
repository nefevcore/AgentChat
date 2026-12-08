// ============================================================
// preset-guard.test.ts —— 预设 Agent 协作守卫（cr-1669 2026-12-08；锁 cr-880）
//
// 预设 = 保留字词形 __<key>__（isPresetId 单源）：单会话路由目标，不是协作
// 对象。cr-812 剥 preset 字段后旧守卫曾静默失效、cr-880 改词形判定断根——
// 此前无回归锁。锁三案：
//   ① send_agent 给预设 → 拒，且不落委托 pair 桶（防无主幽灵会话）；
//   ② 同模板物化到用户 id 的普通身份（词形不命中）→ 照常委托投递；
//   ③ list_agents → 预设不进协作清单。
// （预设可经 subagent(target=…) 派任务——ac-shell-subagent 的面，不在此锁。）
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

type Tool = { execute: (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<unknown> };

const SID = '018f1e23-4567-7890-abcd-ef0123456789';

/** 名册桩：预设经宿主物化进 agents 目录（注册面在场、非 virtual）；user 为虚拟端点 */
const ROSTER = [
  { id: 'alpha' },
  { id: 'standard' }, // 同一模板物化到用户 id = 普通身份（cr-880：类属由 id 词形承载）
  { id: '__standard__' },
  { id: '__creator__' },
  { id: '__dsh_minimal__' }, // 历史冻结下划线键
  { id: 'user', virtual: true },
];

function bootCtx() {
  const registered = new Map<string, Tool>();
  const deliveries: Array<Record<string, unknown>> = [];
  const byId = new Map(ROSTER.map((a) => [a.id, a]));
  const ctx = {
    tools: { register: (t: never) => { const tool = t as unknown as { name: string } & Tool; registered.set(tool.name, tool); } },
    agents: { has: (id: string) => byId.has(id), get: (id: string) => byId.get(id), settingsOf: () => undefined, list: () => [...ROSTER] },
    conversation: { deliver: async (_to: string, _m: string, options: Record<string, unknown>) => { deliveries.push(options); return { kind: 'sent', handle: 'h' }; } },
    get: () => undefined,
    agentLoop: { registerPromptSection: () => {} },
  };
  collab.apply(ctx as never);
  return { registered, deliveries };
}

const call = (agentId: string, conversationId: string | undefined) => ({ agentId, conversationId });

describe('预设 Agent 协作守卫（词形判定单源 isPresetId——cr-880 回归锁）', () => {
  it('send_agent 给预设（当前模板键 + 历史冻结下划线键）→ 拒，且不落委托 pair 桶', async () => {
    for (const to of ['__standard__', '__creator__', '__dsh_minimal__']) {
      const { registered, deliveries } = bootCtx();
      const r = await registered.get('send_agent')!.execute({ to, message: '在吗' }, call('alpha', 'alpha~user'));
      expect(r).toMatchObject({ ok: false });
      // 文案须是预设拒绝——不是上游的「未注册」（注册面在场才算守卫命中）
      expect(String((r as { error?: string }).error)).toContain('预设 Agent');
      expect(deliveries).toEqual([]);
    }
  });

  it('同模板物化到用户 id 的普通身份（词形不命中）→ 照常委托投递，不误伤', async () => {
    const { registered, deliveries } = bootCtx();
    const r = await registered.get('send_agent')!.execute({ to: 'standard', message: '便签' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: true, output: { to: 'standard', outcome: 'sent' } });
    // 委托对桶 = pairKey 排序连接（ac-conv-keys 键词法）
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ conversationId: 'alpha~standard', sender: 'alpha', source: 'agent' });
  });

  it('list_agents → 预设不进协作清单（普通身份与虚拟端点照常列出）', async () => {
    const { registered } = bootCtx();
    const r = await registered.get('list_agents')!.execute({}, call('alpha', SID));
    expect(r).toMatchObject({
      ok: true,
      output: { count: 3, agents: [{ id: 'alpha' }, { id: 'standard' }, { id: 'user', virtual: true }] },
    });
  });
});
