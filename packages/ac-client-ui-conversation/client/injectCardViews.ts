// ============================================================
// ac-client-ui-conversation/client/injectCardViews.ts —— 注入卡视图
// 解析面（cr-765 #4/§1.8：inject-card:view keyed 席位）
//
// 注入卡（context 行）按 kind 走注册表：conversation 出厂一张通用卡
//（ContextInjectCard）兜底，域行可注册专用卡（问答卡第一例——
// ac-client-ui-ask 注册 kind: durable-interaction）。匹配链与
// toolResultViews 同构：精确 kind → 未命中 null（调用方回落通用卡）。
// ============================================================

import { ref, type Component } from 'vue';
import type { SlotEntry } from 'ac-client-slots';
import { clientRuntime, type ClientContext } from 'ac-client-runtime';

/** 注入卡视图 def（精确 kind + 优先级——选举语义） */
export interface InjectCardViewDef {
  /** 注入卡 kind（= 存储 source 决策词：durable-interaction / skill / …） */
  match: string;
  component: Component;
  /** 同命中时优先级，默认 0（越大越优先） */
  priority?: number;
  /**
   * 挂位（cr-1890）：'turn'（缺省）= 挂进 agent 轮（run 归口 / 锚定 / 链头链尾——
   * 给模型看的材料随轮走）；'timeline' = 时间线独立位（不挂任何轮——「用户侧
   * 事实」一类：入站消息卡按自身时刻占一行，buildTurns 以 system 空轮承载，
   * useTurnDisplayItems 降级位逐卡直出）。
   */
  placement?: 'turn' | 'timeline';
}

/** kind → 挂位（未注册 / 未声明 = 'turn'） */
export function injectPlacementOf(kind?: string): 'turn' | 'timeline' {
  if (!kind) return 'turn';
  for (const v of defs()) {
    if (v.match === kind && v.placement === 'timeline') return 'timeline';
  }
  return 'turn';
}

/** 席位键 */
export const INJECT_VIEW_SLOT = 'inject-card:view';

const version = ref(0);
let bound = false;

/** 装配序列调用（conversation client apply 内）：订阅注册表变更 */
export function bindInjectCardViews(): void {
  if (bound) return;
  bound = true;
  const ctx = clientRuntime();
  ctx?.on('slots/changed', (key) => {
    if (key === INJECT_VIEW_SLOT) version.value++;
  });
}

const legacyViews: InjectCardViewDef[] = [];

function defs(): InjectCardViewDef[] {
  void version.value;
  const ctx = clientRuntime();
  if (!ctx) return legacyViews;
  return ctx.slots.entries(INJECT_VIEW_SLOT).map((e) => e.meta?.def as InjectCardViewDef).filter(Boolean);
}

type InjectCardViewOpts = { priority?: number; placement?: 'turn' | 'timeline' };

/**
 * 注册注入卡专用视图（域行贡献面；幂等：同 match 替换）。**生产行一律传
 * 贡献方 ctx**：贡献经调用方 fiber 落位——注册即归属（行卸载即回收），且
 * register 的 effect 在调用方 fiber 的活跃期内执行。cr-1890 实锤：经根
 * runtime（clientRuntime()）注册时 effect 挂在根 fiber 上、无人 flush——
 * 注册静默不发生（通道行 registerInjectCardView 后 InjectCardHost 仍回落
 * 通用卡；ask 行 cr-801 起改直调 ctx.slots.register 正是绕开了它）。
 * 无 ctx 形态只剩 runtime 未装配的测试面（legacyViews 数组）。
 */
export function registerInjectCardView(ctx: ClientContext, match: string, component: Component, opts?: InjectCardViewOpts): () => void;
export function registerInjectCardView(match: string, component: Component, opts?: InjectCardViewOpts): () => void;
export function registerInjectCardView(
  a: ClientContext | string,
  b: string | Component,
  c?: Component | InjectCardViewOpts,
  d?: InjectCardViewOpts,
): () => void {
  const ctx = typeof a === 'object' ? a : undefined;
  const match = typeof a === 'string' ? a : b as string;
  const component = (typeof a === 'string' ? b : c) as Component;
  const opts = (typeof a === 'string' ? c : d) as InjectCardViewOpts | undefined;
  const def: InjectCardViewDef = { match, component, priority: opts?.priority ?? 0, ...(opts?.placement !== undefined ? { placement: opts.placement } : {}) };
  const rt = ctx ?? clientRuntime();
  if (rt && rt.slots.declOf(INJECT_VIEW_SLOT)) {
    const off = rt.slots.register(INJECT_VIEW_SLOT, {
      id: match,
      component,
      priority: def.priority,
      meta: { def },
    } satisfies SlotEntry);
    return () => void off();
  }
  const idx = legacyViews.findIndex(v => v.match === match);
  if (idx >= 0) legacyViews.splice(idx, 1, def);
  else legacyViews.push(def);
  return () => {
    const i = legacyViews.indexOf(def);
    if (i >= 0) legacyViews.splice(i, 1);
  };
}

/** 通道判定（cr-1109 渲染契约）：词是否已注册专用卡——渲染声明优先于
 * 兜底启发式（前端注册表 = owning 插件的通道声明,方案 A） */
export function hasInjectCardView(kind?: string): boolean {
  return resolveInjectCardView(kind) !== null;
}

/** 解析注入卡 kind → 专用视图（未命中 null——调用方回落通用卡） */
export function resolveInjectCardView(kind?: string): Component | null {
  const views = defs();
  if (!kind) return null;
  let best: InjectCardViewDef | null = null;
  for (const v of views) {
    if (v.match === kind) {
      if (!best || (v.priority ?? 0) > (best.priority ?? 0)) best = v;
    }
  }
  return best?.component ?? null;
}
