// ============================================================
// ac-client-ui-conversation/client/panelViews.ts —— 自定义面板视图
// 解析面（panel:view keyed 席位，cr-2120 P3）
//
// 面板类型 → 贡献组件：域行（ac-client-ui-panel 等）按 show_panel 的 type 注册
// { match, component, priority?, label?, icon?, uses? }；PanelDock 按 panelType
// 选举（同命中高 priority 胜），未命中回落降级说明卡。与 inject-card:view /
// tool-card:result-view 同构：entries() 轴由宿主解析面选举、SlotOutlet 恒空。
// 在场回报（panel/presence）的 types 也从本账本派生：注册即在场——域行卸载
// → types 收缩 → 宿主 show_panel 的 discover 对该 type 关门（可摘除性保持）。
// ============================================================
import { ref, type Component } from 'vue';
import { clientRuntime } from 'ac-client-runtime';

/** 席位键（keyed by panel type；声明方 = conversation 行，贡献方 = 面板域行） */
export const PANEL_VIEW_SLOT = 'panel:view';

/** 面板视图 def（meta.def；精确 type + 优先级——选举语义） */
export interface PanelViewDef {
  /** 面板类型（= durable kind 'panel:<type>' 切片 / payload.type） */
  match: string;
  /** 贡献组件：props { interaction: PanelUiState, api: PanelApi }（cr-2120 组件契约） */
  component: Component;
  /** 同命中时优先级，默认 0（越大越优先） */
  priority?: number;
  /** 类型名（dock 头部 / 在场诊断面） */
  label?: string;
  /** 图标名（kit icons 注册表；dock 头部缺省位） */
  icon?: string;
  /** 反向调工具声明面：本组件会调的 L1 读面工具名（随在场 types 上报——宿主按三级门控放行） */
  uses?: string[];
}

const version = ref(0);
let bound = false;

/** 装配序列调用（conversation client apply 内）：订阅注册表变更（渲染面 / 在场面失效轴） */
export function bindPanelViews(): void {
  if (bound) return;
  bound = true;
  clientRuntime()?.on('slots/changed', (key: string) => {
    if (key === PANEL_VIEW_SLOT) version.value++;
  });
}

function defs(): PanelViewDef[] {
  void version.value;
  const ctx = clientRuntime();
  if (!ctx) return [];
  return ctx.slots.entries(PANEL_VIEW_SLOT).map((e) => e.meta?.def as PanelViewDef).filter(Boolean);
}

/** 面板类型 → 视图 def（未命中 null——调用方回落降级说明卡） */
export function resolvePanelView(type?: string): PanelViewDef | null {
  if (!type) return null;
  let best: PanelViewDef | null = null;
  for (const v of defs()) {
    if (v.match !== type) continue;
    if (!best || (v.priority ?? 0) > (best.priority ?? 0)) best = v;
  }
  return best;
}

/** 在场类型清单（panel/presence 的 types 载荷）：账本按 type 去重，取各 type 最高优先级贡献的 uses */
export function panelViewTypes(): Array<{ type: string; uses?: string[] }> {
  const byType = new Map<string, PanelViewDef>();
  for (const v of defs()) {
    const cur = byType.get(v.match);
    if (!cur || (v.priority ?? 0) > (cur.priority ?? 0)) byType.set(v.match, v);
  }
  return [...byType.values()].map((v) => ({ type: v.match, ...(Array.isArray(v.uses) ? { uses: v.uses } : {}) }));
}
