// ============================================================
// subagent-branch.test.ts —— send_agent 子 Agent 两分支（cr-1364 B0）
//
// 「是不是子」归注册面 subagents.get 判定（键形判词 isSubKey 退役——
// 铸造词 sub- 与旧判词 sub_ 本就分裂，两分支此前恒不命中）。锁三案：
//   ① 发信方是本壳子 → 会话归属归一到父（不造子⇄对端幽灵对桶）；
//   ② to 是本壳子 → 直投 subagents.send（不经会话机），await 回执；
//   ③ 非父给子发 → 拒（投递权限按父判定）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

type Tool = { execute: (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<unknown> };

const SID = '018f1e23-4567-7890-abcd-ef0123456789';

/** ctx 桩：subagents 注册面按 id 集合判定（与真实 ownsChild 同语义——不看前缀） */
function bootCtx(children: Record<string, string>, deliverOutcome: Record<string, unknown> = { kind: 'sent' }) {
  const registered = new Map<string, Tool>();
  const deliveries: Array<Record<string, unknown>> = [];
  const childSends: Array<{ id: string; parentId: string; text: string; conversationId?: string }> = [];
  const ctx = {
    tools: { register: (t: never) => { const tool = t as unknown as { name: string } & Tool; registered.set(tool.name, tool); } },
    agents: {
      has: (id: string) => id === 'user' || id === 'alpha' || id === 'beta' || id in children,
      get: (id: string) => (id === 'user' ? { virtual: true, id } : { id }),
      settingsOf: () => undefined,
      list: () => [],
    },
    conversation: { deliver: async (_to: string, _m: string, options: Record<string, unknown>) => { deliveries.push(options); return { ...deliverOutcome }; } },
    get: (name: string) => name === 'subagents' ? {
      get: (id: string) => (id in children ? { id, parentId: children[id] } : undefined),
      send: async (id: string, opts: { parentId: string; text: string; conversationId?: string }) => {
        childSends.push({ id, ...opts });
        return { delivered: 'started', info: { id } };
      },
    } : undefined,
    agentLoop: { registerPromptSection: () => {} },
  };
  collab.apply(ctx as never);
  return { registered, deliveries, childSends };
}

const call = (agentId: string, conversationId: string | undefined) => ({ agentId, conversationId });

describe('send_agent 子 Agent 两分支——注册面判定（cr-1364）', () => {
  it('发信方是本壳子（铸造词 sub- 形）→ 归一到父口径对桶，不造子⇄对端幽灵会话', async () => {
    const { registered, deliveries } = bootCtx({ 'sub-k3x9q2': 'alpha' });
    // 父的 viewer 对桶内（子的任务会话键 parent~sub 不可辨——这里给父口径键）
    await registered.get('send_agent')!.execute({ to: 'user', message: '子向用户汇报' }, call('sub-k3x9q2', 'alpha~user'));
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
    expect(deliveries[0]!.sender).toBe('sub-k3x9q2'); // 事实说话人仍是子
  });

  it('发信方不在注册面（同形串但非本壳子）→ 不归一，按自身身份落桶', async () => {
    const { registered, deliveries } = bootCtx({});
    await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('sub-k3x9q2', 'sub-k3x9q2~user'));
    expect(deliveries[0]!.conversationId).toBe('sub-k3x9q2~user');
  });

  it('to 是本壳子 → 直投 subagents.send（不经会话机），回执 awaited', async () => {
    const { registered, deliveries, childSends } = bootCtx({ 'sub-k3x9q2': 'alpha' });
    const r = await registered.get('send_agent')!.execute({ to: 'sub-k3x9q2', message: '继续查证' }, call('alpha', SID));
    expect(r).toMatchObject({ ok: true, output: { to: 'sub-k3x9q2', subagent: true, delivered: 'started' } });
    expect(childSends).toEqual([{ id: 'sub-k3x9q2', parentId: 'alpha', text: '继续查证', conversationId: SID }]);
    expect(deliveries).toEqual([]);
  });

  it('非父给子发 → 拒（投递权限按父判定）', async () => {
    const { registered, childSends } = bootCtx({ 'sub-k3x9q2': 'alpha' });
    const r = await registered.get('send_agent')!.execute({ to: 'sub-k3x9q2', message: 'x' }, call('beta', 'beta~user'));
    expect(r).toMatchObject({ ok: false });
    expect(String((r as { error?: string }).error)).toContain('只接收其父');
    expect(childSends).toEqual([]);
  });

  it('subagents 行未装 → 子形 to 落常规注册校验（报错口径随事实源）', async () => {
    const { registered, deliveries } = bootCtx({});
    // has() 对 children 外的 id 恒 false → "未注册"
    const r = await registered.get('send_agent')!.execute({ to: 'sub-k3x9q2', message: 'x' }, call('alpha', SID));
    expect(r).toMatchObject({ ok: false });
    expect(deliveries).toEqual([]);
  });
});

// cr-1634 / cr-1636：deliver 回执如实——send_agent 委托分支按 outcome 各自措辞
//（ledgered = 不唤起的落账：此前被报成「对方正忙，消息已入队」）。
describe('send_agent 委托分支回执措辞（outcome 如实）', () => {
  const SID2 = '018f1e23-4567-7890-abcd-ef0123456799';
  it('ledgered → 说明不唤起、不要期待回复（不再报「已入队」）', async () => {
    const { registered } = bootCtx({}, { kind: 'ledgered', handle: 'x' });
    const r = await registered.get('send_agent')!.execute({ to: 'beta', message: '便签' }, call('alpha', 'alpha~user')) as { output: { outcome: string; message: string } };
    expect(r.output.outcome).toBe('ledgered');
    expect(r.output.message).toContain('不唤起');
    expect(r.output.message).not.toContain('已入队');
  });
  it('queued → 已入队；steered → 已注入当前 run', async () => {
    const q = await bootCtx({}, { kind: 'queued', handle: 'x' }).registered.get('send_agent')!.execute({ to: 'beta', message: '问' }, call('alpha', 'alpha~user')) as { output: { message: string } };
    expect(q.output.message).toContain('已入队');
    const s = await bootCtx({}, { kind: 'steered', handle: 'x' }).registered.get('send_agent')!.execute({ to: 'beta', message: '问' }, call('alpha', 'alpha~user')) as { output: { message: string } };
    expect(s.output.message).toContain('已注入其当前 run');
  });
  it('deduped → 幂等命中如实（不报「回复会送达」）', async () => {
    const { registered } = bootCtx({}, { kind: 'deduped', handle: 'x' });
    const r = await registered.get('send_agent')!.execute({ to: 'beta', message: '重发' }, call('alpha', SID2)) as { output: { outcome: string; message: string } };
    expect(r.output.outcome).toBe('deduped');
    expect(r.output.message).toContain('幂等命中');
  });
});
