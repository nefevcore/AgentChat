// ============================================================
// packages/ac-client-ui-panel/tests/panel-row.test.ts —— 前端行测试
//
// · 宿主半边：零功能行（装载 / 卸载零副作用）+ extension 形状；
// · client 半边：出场贡献（tool-card:result-view keyed seat id 'show_form'，
//   def.match = 'show_form'；panel:view keyed seat id 'checklist'，def.match =
//   'checklist' + uses 声明——cr-2120）+ 行卸载级联回收（前端可摘除性证据——
//   def 消失 → 工具卡回落通用 JSON 卡 / PanelDock 回落降级说明卡）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, Service } from '@agentchat/cordis';
import * as uiPanelRow from '../src/index.ts';

async function loadRow(ctx: Context) {
  const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<unknown> & { dispose(): Promise<void> };
  return plug(uiPanelRow, undefined) as Promise<{ dispose(): Promise<void> }>;
}

class StubRpcService extends Service {
  constructor(ctx: Context) { super(ctx, 'rpc'); }
  async call<T>(_method: string, _params?: unknown): Promise<T> { return {} as T; }
  onEvent(): () => void { return () => undefined; }
}

describe('ac-client-ui-panel 宿主半边（零功能行）', () => {
  it('行装载/卸载零副作用 + extension 自述形状', async () => {
    const ctx = new Context();
    const fiber = await loadRow(ctx);
    await fiber.dispose();
    expect(uiPanelRow.extension.name).toBe(uiPanelRow.extension.name.trim());
    expect(uiPanelRow.extension.label.length).toBeGreaterThan(0);
    expect(uiPanelRow.extension.automatic).toBe(true);
  });
});

describe('ac-client-ui-panel client 半边（出场贡献 + 可摘除性）', () => {
  it('插件装载 → tool-card:result-view#show_form def 在场；卸载 → 级联回收', async () => {
    const { createClient } = await import('ac-client-runtime');
    const ctx = await createClient();
    await ctx.plugin(StubRpcService);
    ctx.slots.declare({ key: 'tool-card:result-view', kind: 'list', elect: true });
    ctx.slots.declare({ key: 'panel:view', kind: 'list', elect: true, public: true });
    const { panelClientPlugin } = await import('../client/index.ts');
    const fiber = await ctx.plugin(panelClientPlugin);
    const card = ctx.slots.entries('tool-card:result-view').find((e) => e.id === 'show_form');
    expect(card).toBeDefined();
    const def = card!.meta?.def as { match?: string; label?: string; icon?: string };
    expect(def.match).toBe('show_form');
    expect(def.label).toBe('表单');
    expect(def.icon).toBe('clipboard-list');
    await fiber.dispose();
    expect(ctx.slots.entries('tool-card:result-view').map((e) => e.id)).not.toContain('show_form');
  });

  it('panel:view#checklist 贡献：def.match / label / uses 在场；组件契约 props { interaction, api }；卸载级联回收', async () => {
    const { createClient } = await import('ac-client-runtime');
    const ctx = await createClient();
    await ctx.plugin(StubRpcService);
    ctx.slots.declare({ key: 'tool-card:result-view', kind: 'list', elect: true });
    ctx.slots.declare({ key: 'panel:view', kind: 'list', elect: true, public: true });
    const { panelClientPlugin } = await import('../client/index.ts');
    const fiber = await ctx.plugin(panelClientPlugin);
    const entry = ctx.slots.entries('panel:view').find((e) => e.id === 'checklist');
    expect(entry).toBeDefined();
    const def = entry!.meta?.def as { match?: string; label?: string; icon?: string; uses?: string[]; component?: unknown };
    expect(def.match).toBe('checklist');
    expect(def.label).toBe('清单');
    expect(def.uses).toEqual([]);
    expect(def.component).toBe(entry!.component);
    // 声明缺席（conversation 行未装）时 inject 挂起——不抛、不注册（惰性等声明）
    await fiber.dispose();
    expect(ctx.slots.entries('panel:view').map((e) => e.id)).not.toContain('checklist');
  });

  it('panel:view 声明缺席：贡献经 slots.inject 惰性挂起，声明落地即注册', async () => {
    const { createClient } = await import('ac-client-runtime');
    const ctx = await createClient();
    await ctx.plugin(StubRpcService);
    const { panelClientPlugin } = await import('../client/index.ts');
    const fiber = await ctx.plugin(panelClientPlugin);
    expect(ctx.slots.pendingInjects().get('panel:view')?.size).toBe(1);
    ctx.slots.declare({ key: 'panel:view', kind: 'list', elect: true });
    expect(ctx.slots.entries('panel:view').map((e) => e.id)).toContain('checklist');
    expect(ctx.slots.pendingInjects().has('panel:view')).toBe(false);
    await fiber.dispose();
  });
});
