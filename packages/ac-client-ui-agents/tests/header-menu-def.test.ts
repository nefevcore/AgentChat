// ============================================================
// header-menu-def.test.ts —— header-menu 贡献 def 的 inject 纪律（cr-1997）
//
// 回归锁：ui-agents 的 client 插件 fiber 只 inject rpc / slots，def 里曾直接
// 访问 ctx.roster——cordis inject 检查抛 "cannot get property without inject"。
// direct 形态（Agent 会话）一开溢出菜单（cr-1799 起窄屏）/ 一右键（cr-1869 起
// 宽屏）即主区崩：resolveHeaderMenuItems 跑在响应式 computed 里，异常上抛 =
// 渲染边界捕获 = perspective-host entry 退位。single 形态因条件短路不读 roster
// 而幸免——所以此前只在 Agent 会话复现。本件用真 cordis Context 复现同一检查面：
// 装载插件 → 取席位条目 → direct 形态求值不抛，预设 / 非预设两分支各归。
// ============================================================
import { describe, it, expect } from 'vitest';
import { createClient } from 'ac-client-runtime';
import { rosterClientPlugin } from '../client/index.ts';

type Def = (data: unknown) => { id: string } | null;

async function boot() {
  const ctx = await createClient();
  await ctx.plugin({ name: 'test-rpc-stub', apply(c) { c.provide('rpc', { call: async () => ({}) }); } });
  // 席位声明方（ui-conversation）不在场：只声明本用例消费的席位，其余 inject 效应挂起
  ctx.slots.declare({ key: 'conversation:header-menu', kind: 'list', data: true, public: true });
  await ctx.plugin(rosterClientPlugin);
  const defOf = (id: string): Def => ctx.slots.entries('conversation:header-menu').find((e) => e.id === id)!.meta!.def as Def;
  return { ctx, defOf };
}

describe('ui-agents · conversation:header-menu def 求值（cr-1997）', () => {
  it('direct 形态（Agent 会话）：非预设 Agent → 配置项在场；删除项在场；求值不撞 inject 检查', async () => {
    const { defOf } = await boot();
    expect(defOf('agent-settings')({ form: 'direct', agentId: 'quant' })?.id).toBe('agent-settings');
    expect(defOf('agent-delete')({ form: 'direct', agentId: 'quant' })?.id).toBe('agent-delete');
  });

  it('预设 Agent 无实体配置 → 配置项不供；非 direct 形态 → 两项都不画', async () => {
    const { ctx, defOf } = await boot();
    ctx.roster.presets.value = [{ id: '__standard__', name: '标准' } as never];
    expect(defOf('agent-settings')({ form: 'direct', agentId: '__standard__' })).toBeNull();
    expect(defOf('agent-settings')({ form: 'single', single: {} })).toBeNull();
    expect(defOf('agent-delete')({ form: 'group' })).toBeNull();
  });
});
