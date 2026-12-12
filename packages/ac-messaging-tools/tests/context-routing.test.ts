// ============================================================
// context-routing.test.ts —— send_agent(user) 语境路由 + send_group
// group_id 缺省化判定（cr-1339 语境路由完成体）
//
// 路由判据（call.conversationId 键形）：
//   uuid 形 → single 桶直投；viewer 对桶 → user 对桶；群语境（g- 形或
// gid~self 且群登记在册）→ fail-loud 引导 send_group；agent~agent 委托
// 桶 → fail-loud 拒绝（用户裁决：中途向用户冒话语义未定义）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

type Tool = { execute: (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<unknown> };

/** ctx 桩工厂：捕获工具注册面；group 面/投递捕获可配置 */
function bootCtx(opts: { groups?: Record<string, string>; member?: boolean; sendResult?: unknown } = {}) {
  const registered = new Map<string, Tool>();
  const deliveries: Array<Record<string, unknown>> = [];
  const groupSends: Array<{ gid: string; message: string }> = [];
  const ctx = {
    tools: { register: (t: never) => { const tool = t as unknown as { name: string } & Tool; registered.set(tool.name, tool); } },
    agents: { has: () => true, get: (id: string) => (id === 'user' ? { virtual: true, id } : { id }), settingsOf: () => undefined, list: () => [] },
    conversation: { deliver: async (_to: string, _m: string, options: Record<string, unknown>) => { deliveries.push(options); return { kind: 'sent' }; } },
    get: (name: string) => name === 'group' ? {
      get: (gid: string) => (opts.groups !== undefined && opts.groups[gid] !== undefined ? { id: gid, name: opts.groups[gid] } : undefined),
      list: () => Object.entries(opts.groups ?? {}).map(([id, name]) => ({ id, name })),
      isMember: (gid: string) => opts.member !== false && opts.groups?.[gid] !== undefined,
      send: async (gid: string, _from: string, message: string) => { groupSends.push({ gid, message }); return opts.sendResult ?? { triggered: [] }; },
    } : undefined,
    agentLoop: { registerPromptSection: () => {} },
  };
  collab.apply(ctx as never);
  return { registered, deliveries, groupSends };
}

const call = (agentId: string, conversationId: string | undefined) => ({ agentId, conversationId });

const GID = 'g-test01';
const SID = '018f1e23-4567-7890-abcd-ef0123456789';

describe('send_agent(user) 语境路由（cr-1339）', () => {
  it('uuid 形（single 会话）→ 直投当前 single 桶（conversationId = 原键）', async () => {
    const { registered, deliveries } = bootCtx();
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: '进度通报' }, call('alpha', SID));
    expect(r).toMatchObject({ ok: true });
    expect(deliveries[0]!.conversationId).toBe(SID);
  });

  it('viewer 对桶（alpha~user）→ user 对桶（pairKey 归一）', async () => {
    const { registered, deliveries } = bootCtx();
    await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', 'alpha~user'));
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
  });

  it('无会话键（直连 run）→ user 对桶（M19 缺省语义）', async () => {
    const { registered, deliveries } = bootCtx();
    await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', undefined));
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
  });

  it('群成员流键（gid~self，群在册）→ fail-loud 引导 send_group', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', GID + '~alpha'));
    expect(r).toMatchObject({ ok: false });
    expect(String((r as { error?: string }).error)).toContain('send_group');
  });

  it('群本体键（g- 形）→ fail-loud 引导 send_group', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', GID));
    expect(r).toMatchObject({ ok: false });
    expect(String((r as { error?: string }).error)).toContain('send_group');
  });

  // cr-1554（推翻 cr-1339）：委托会话里 send_agent(user) = 主动私信用户——
  // 落 user 对桶 pairKey(from,user)，与 self~self 自会话同语义；终稿仍回发起方
  it('agent~agent 委托桶 → user 对桶（私信用户，不落委托桶）', async () => {
    const { registered, deliveries } = bootCtx();
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: '进度通报' }, call('alpha', 'alpha~beta'));
    expect(r).toMatchObject({ ok: true });
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
    expect(deliveries[0]!.sender).toBe('alpha');
  });

  it('a~b 键序无关：beta 视角的 beta~alpha → beta~user', async () => {
    const { registered, deliveries } = bootCtx();
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('beta', 'alpha~beta'));
    expect(r).toMatchObject({ ok: true });
    expect(deliveries[0]!.conversationId).toBe('beta~user');
  });

  it('群服务缺席的 gid~self 同形键 → 按委托桶同路落 user 对桶（键面不可辨，群登记消歧）', async () => {
    const { registered, deliveries } = bootCtx({});
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', GID + '~alpha'));
    expect(r).toMatchObject({ ok: true });
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
  });

  it('本壳自会话 → user 对桶（既有缺省面不变）', async () => {
    const { registered, deliveries } = bootCtx();
    const r = await registered.get('send_agent')!.execute({ to: 'user', message: 'hi' }, call('alpha', 'alpha~alpha'));
    expect(r).toMatchObject({ ok: true });
    expect(deliveries[0]!.conversationId).toBe('alpha~user');
  });
});

describe('send_group group_id 缺省化（cr-1339）', () => {
  it('群会话内缺省 group_id → 发到当前群（成员流键 gid~self）', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ message: '大家好' }, call('alpha', GID + '~alpha'));
    expect(r).toMatchObject({ ok: true });
    expect(groupSends[0]!.gid).toBe(GID);
  });

  it('群本体键（g- 形）缺省 → 当前群', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ message: '大家好' }, call('alpha', GID));
    expect(r).toMatchObject({ ok: true });
    expect(groupSends[0]!.gid).toBe(GID);
  });

  it('非群语境缺省 group_id → 报错引导（先 list_groups）', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ message: '大家好' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: false });
    expect(String((r as { error?: string }).error)).toContain('list_groups');
  });

  it('显式 group_id 照旧（不受缺省化影响）', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: 'x', g_other9: 'y' } });
    const r = await registered.get('send_group')!.execute({ group_id: 'g_other9', message: '大家好' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: true });
    expect(groupSends[0]!.gid).toBe('g_other9');
  });
});

describe('send_group silent 显式沉默标记（cr-1559）', () => {
  it('群会话内 silent=true → 不扇出、不触发成员，回执确认沉默', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ message: '', silent: true }, call('alpha', GID + '~alpha')) as { ok: boolean; output?: { silent?: boolean; triggered?: string[] } };
    expect(r.ok).toBe(true);
    expect(r.output?.silent).toBe(true);
    expect(r.output?.triggered).toEqual([]);
    expect(groupSends).toHaveLength(0); // 群 send 面零调用——沉默不是投递事实
  });

  it('silent=true 显式 group_id 照常解析；非群语境（无 group_id）→ 报错引导', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    const r1 = await registered.get('send_group')!.execute({ group_id: GID, message: 'x', silent: true }, call('alpha', 'alpha~user')) as { ok: boolean };
    expect(r1.ok).toBe(true);
    const r2 = await registered.get('send_group')!.execute({ message: '', silent: true }, call('alpha', 'alpha~user')) as { ok: boolean; error?: string };
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('群会话内');
    expect(groupSends).toHaveLength(0);
  });

  it('silent=false / 缺省 → 正常发言（不受影响）', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    await registered.get('send_group')!.execute({ message: '大家好', silent: false }, call('alpha', GID + '~alpha'));
    expect(groupSends).toHaveLength(1);
    expect(groupSends[0]!.message).toBe('大家好');
  });
});
describe('send_group 冷却回执（cr-1728 / cr-1731 token 刻度）', () => {
  it('群垫片回执带 cooled（storm 档）→ 如实：不触发成员、说明只入群账本；扇出调用照常（各成员流仍要落账）', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' }, sendResult: { triggered: ['beta', 'gamma'], cooled: true } });
    const r = await registered.get('send_group')!.execute({ message: '继续讨论' }, call('alpha', GID + '~alpha')) as { ok: boolean; output: { triggered: string[]; cooled?: boolean; message: string } };
    expect(r.ok).toBe(true);
    expect(r.output.triggered).toEqual([]); // 如实：没有参与者会被本帖唤起
    expect(r.output.cooled).toBe(true);
    expect(r.output.message).toContain('群聊冷却中');
    expect(r.output.message).toContain('计费 token 消耗超失控线');
    expect(r.output.message).toContain('下次被唤醒时读到'); // 轨迹不丢——回执如实
    expect(r.output.message).not.toContain('触发'); // 不再写「触发 N 个参与者」
    expect(groupSends).toHaveLength(1); // 扇出照常——各成员流仍要落账
  });

  it('线内（回执无 cooled）→ 原回执不变', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ message: '大家好' }, call('alpha', GID + '~alpha')) as { ok: boolean; output: { cooled?: boolean; message: string } };
    expect(r.output.cooled).toBeUndefined();
    expect(r.output.message).toContain('触发 0 个参与者');
  });
});

describe('send_group 群 id 诊断分流（cr-1514 / ISSUE-35）', () => {
  it('群名当 id 传入 → 点名正确 group_id，不再误诊「非成员」', async () => {
    const { registered, groupSends } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ group_id: '测试群', message: '大家好' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: false });
    const e = String((r as { error?: string }).error);
    expect(e).toContain('群名而非群 id');
    expect(e).toContain(GID);
    expect(e).not.toContain('成员');
    expect(groupSends).toHaveLength(0);
  });

  it('群不存在（非群名）→ 引导 list_groups，不说「非成员」', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' } });
    const r = await registered.get('send_group')!.execute({ group_id: 'g_nope99', message: '大家好' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: false });
    const e = String((r as { error?: string }).error);
    expect(e).toContain('不存在');
    expect(e).toContain('list_groups');
    expect(e).not.toContain('成员');
  });

  it('群在册但本 Agent 非成员 → 「非成员」文案（唯一该说成员资格的分支）', async () => {
    const { registered } = bootCtx({ groups: { [GID]: '测试群' }, member: false });
    const r = await registered.get('send_group')!.execute({ group_id: GID, message: '大家好' }, call('alpha', 'alpha~user'));
    expect(r).toMatchObject({ ok: false });
    expect(String((r as { error?: string }).error)).toContain('不是群');
    expect(String((r as { error?: string }).error)).toContain('list_groups');
  });
});
