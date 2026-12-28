// ============================================================
// monitor-row.test.ts —— 前端行席位注册 / 开关 / 宿主半边
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import { createClient } from 'ac-client-runtime';
import * as row from '../src/index.ts';
import { monitorClientPlugin } from '../client/index.ts';
import { closeMonitorView, monitorVisible, openMonitorView, toggleMonitorView } from '../client/monitorState.ts';

beforeEach(() => {
  monitorVisible.value = false;
});

describe('ac-client-ui-monitor 宿主半边（零功能行）', () => {
  it('extension 自述形状', () => {
    expect(row.name).toBe('ac-client-ui-monitor');
    expect(row.extension.name).toBe(row.extension.name.trim());
    expect(row.extension.label.length).toBeGreaterThan(0);
    expect(row.extension.automatic).toBe(true);
    expect(typeof row.apply).toBe('function');
  });
});

describe('client 席位注册（活动栏入口 + 主区视图）', () => {
  it('两席注册；入口点击开关 monitorVisible；main active 谓词跟随', async () => {
    const ctx = await createClient();
    ctx.slots.declare({ key: 'activity-bar:plugin-actions', kind: 'list', data: true });
    ctx.slots.declare({ key: 'main', kind: 'list', elect: true });
    const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<unknown>;
    await plug(monitorClientPlugin, undefined);

    const actions = ctx.slots.entries('activity-bar:plugin-actions');
    expect(actions).toHaveLength(1);
    expect(actions[0].order).toBe(20);
    const actionDef = actions[0].meta?.def as {
      id: string; label: string; icon: string; onClick: () => void; active: () => boolean;
    };
    expect(actionDef).toMatchObject({ id: 'monitor', icon: 'activity' });
    expect(actionDef.label.length).toBeGreaterThan(0);
    expect(actionDef.active()).toBe(false);

    const mains = ctx.slots.entries('main');
    expect(mains).toHaveLength(1);
    expect(mains[0].order).toBe(30);
    const mainDef = mains[0].meta?.def as { id: string; order: number; active: () => boolean; component: unknown };
    expect(mainDef).toMatchObject({ id: 'monitor', order: 30 });
    expect(mainDef.active()).toBe(false);
    expect(mainDef.component).toBeTruthy();

    actionDef.onClick();
    expect(monitorVisible.value).toBe(true);
    expect(actionDef.active()).toBe(true);
    expect(mainDef.active()).toBe(true);

    actionDef.onClick();
    expect(monitorVisible.value).toBe(false);
    expect(mainDef.active()).toBe(false);
  });
});

describe('监控视图与主区显式导航互斥（让位）', () => {
  it('主面板入口 / 矩阵 / pair / subagent 导航（ui.navSeq 递增）→ 关监控；开监控自身不收', async () => {
    const { createPinia, setActivePinia } = await import('pinia');
    const { useUiStore } = await import('ac-client-ui-layout/client/api');
    setActivePinia(createPinia());
    const ctx = await createClient();
    ctx.slots.declare({ key: 'activity-bar:plugin-actions', kind: 'list', data: true });
    ctx.slots.declare({ key: 'main', kind: 'list', elect: true });
    const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<unknown>;
    await plug(monitorClientPlugin, undefined);
    const ui = useUiStore();
    const settle = () => new Promise((r) => setTimeout(r, 0));

    openMonitorView(); // 内部 exitOverlays 不递增 navSeq——不误关自己
    expect(monitorVisible.value).toBe(true);
    await settle();
    expect(monitorVisible.value).toBe(true);

    ui.openPrimaryPanel('agents');
    await settle();
    expect(monitorVisible.value).toBe(false);

    openMonitorView();
    ui.openTrackingView();
    await settle();
    expect(monitorVisible.value).toBe(false);

    openMonitorView();
    ui.openPairView('a', 'b');
    await settle();
    expect(monitorVisible.value).toBe(false);

    openMonitorView();
    ui.openSubagentView('s1');
    await settle();
    expect(monitorVisible.value).toBe(false);
  });
});

describe('monitorState 开关', () => {
  it('open / close / toggle 幂等可逆（pinia 未装配不抛）', () => {
    expect(monitorVisible.value).toBe(false);
    openMonitorView();
    expect(monitorVisible.value).toBe(true);
    openMonitorView();
    expect(monitorVisible.value).toBe(true);
    closeMonitorView();
    expect(monitorVisible.value).toBe(false);
    toggleMonitorView();
    expect(monitorVisible.value).toBe(true);
    toggleMonitorView();
    expect(monitorVisible.value).toBe(false);
  });
});
