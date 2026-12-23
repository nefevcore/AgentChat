// ============================================================
// ac-client-ui-tool/client/toolResultViews.ts —— 工具结果视图解析面
//（★扩展点；M27.2-2 conversation 视图半边随件迁）
//
// 后端新增工具时，前端只需注册一个渲染组件：
//   registerToolResultView('my_tool', MyToolResult.vue)
// 匹配链：精确名 / 正则族 → 优先级覆盖 → 未命中返回 null（调用方按文本渲染）。
//
// M27 D9 收编（S2）：数据面经 SlotRegistry（tool-card:result-view
// keyed presentation seat——席位声明住本包 client/index.ts；卡片
// def 全部由域行贡献——M28 P2 后本包零卡）。本模块 = 【解析面】：
//   · register → ctx.slots.register（meta 携带 def；match/priority
//     语义原样进选举）；runtime 未装配（pre-boot/单测）→ 旧数组；
//   · resolveToolResultView ← ctx.slots.entries 的 meta.def（版本计数
//     响应式；无 runtime 回落旧数组——既有测试零改动）。
// SLOT_KEY/def 类型在
// index.ts 与本模块间单源住本模块（index re-export）——node 测试链
// 引入本模块不触 .vue 组件。
// ============================================================

import { ref, type Component } from 'vue';
import type { SlotEntry } from 'ac-client-slots';
import { clientRuntime } from 'ac-client-runtime';

/** 工具结果视图 def（精确工具名/正则族 + 优先级——选举语义） */
export interface ToolResultViewDef {
  match: string | RegExp;
  component: Component;
  /** 同命中时优先级，默认 0（越大越优先，用于覆盖内置） */
  priority?: number;
  /** 卡片友好名词条（M28 P3/T9：卡片行自带 label meta——toolLabel 解析
   *  面先查注册表，未装载行回落静态表词条） */
  label?: string;
  /** 卡片图标名（M28 P3/T9：同 label——lucide 名，toolIcon 解析面先查） */
  icon?: string;
  /** Label 点击直达动作（M28 P3 后补；2026-09-21 R7 相位整改）：返回 true =
   *  拦截默认展开（动作已消化）。域行动作住域行 def（如 web_search 直达
   *  搜索侧边栏），base 消费面只调钩子不 import 域行——行卸载 → def
   *  消失 → 回落默认展开（可摘除性保持）。 */
  onLabelClick?: (data: Record<string, unknown>) => boolean;
  /** 错误态仍渲染本卡（cr-1967）：卡的 error 分支自带信息（终端输出 / 已成功 steps /
   *  程序错误摘要 / 候选 id 指路），不该被「失败即隐藏专用卡」吞掉。此前该语义靠
   *  ToolMessage 枚举工具名实现——每次新增专用卡都要手补白名单；现由卡自述。 */
  renderOnError?: boolean;
}

/** election 单源（component / displayMeta / labelAction / renderOnError 四解析面共用）：
 *  精确名优先于正则族；同层取最高优先级 */
function electToolResultDef(toolName: string): ToolResultViewDef | null {
  const views = defs();
  let best: ToolResultViewDef | null = null;
  for (const v of views) {
    if (typeof v.match === 'string' && v.match === toolName) {
      if (!best || (v.priority ?? 0) > (best.priority ?? 0)) best = v;
    }
  }
  if (best) return best;
  for (const v of views) {
    if (typeof v.match !== 'string' && v.match.test(toolName)) {
      if (!best || (v.priority ?? 0) > (best.priority ?? 0)) best = v;
    }
  }
  return best;
}

/** 席位键（与 webui 解析面同词汇；席位声明住 client/index.ts） */
export const SLOT_KEY = 'tool-card:result-view';

// ── 响应式：'slots/changed'（相关键）→ 版本计数 → resolve 重解析 ──
const version = ref(0);

/** 装配序列调用：订阅注册表变更（main.ts，紧跟 createClient） */
export function bindToolResultViews(): void {
  const ctx = clientRuntime();
  ctx?.on('slots/changed', (key) => {
    if (key === SLOT_KEY) version.value++;
  });
}

/** 旧数组（runtime 未装配时的回落面——pre-boot/单测） */
const legacyViews: ToolResultViewDef[] = [];

/** 当前生效 def 集（slot 注册表优先；无 runtime 回落旧数组） */
function defs(): ToolResultViewDef[] {
  void version.value; // 依赖锚
  const ctx = clientRuntime();
  if (!ctx) return legacyViews;
  return ctx.slots.entries(SLOT_KEY).map((e) => e.meta?.def as ToolResultViewDef).filter(Boolean);
}

/** 注册工具结果视图（可由插件/外部模块追加或覆盖内置）。
 *  幂等：同 match 的既有条目被替换（与 perspectives/messageViews 一致）——
 *  重复注册此前是纯 push，解析取先注册者 → 插件更新组件时静默不生效且旧条目永不清理。 */
export function registerToolResultView(match: string | RegExp, component: Component, opts?: { priority?: number; renderOnError?: boolean }): () => void {
  const def: ToolResultViewDef = { match, component, priority: opts?.priority ?? 0, ...(opts?.renderOnError ? { renderOnError: true } : {}) };
  const rt = clientRuntime();
  if (rt && rt.slots.declOf(SLOT_KEY)) {
    const off = rt.slots.register(SLOT_KEY, {
      id: String(match),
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

/** 解析工具名 → 渲染组件（election 见 electToolResultDef；无匹配 null） */
export function resolveToolResultView(toolName?: string): Component | null {
  return toolName ? electToolResultDef(toolName)?.component ?? null : null;
}

/** 解析工具名 → 错误态是否仍渲染专用卡（cr-1967：卡自述 renderOnError；未声明 / 无卡 = false） */
export function resolveToolResultRenderOnError(toolName?: string): boolean {
  return toolName ? electToolResultDef(toolName)?.renderOnError === true : false;
}

/**
 * 解析工具名 → Label 点击直达动作（onLabelClick；2026-09-21 R7 相位整改）。
 * 匹配链与 resolveToolDisplayMeta 同源（精确名 → 正则族 → 未命中 null
 * ——调用方回落默认展开）。响应式同读 version 依赖锚。
 */
export function resolveToolLabelAction(toolName?: string): ((data: Record<string, unknown>) => boolean) | null {
  return toolName ? electToolResultDef(toolName)?.onLabelClick ?? null : null;
}

/**
 * 解析工具名 → 展示词条（label/icon；M28 P3/T9——卡片行自带 meta，
 * 解析面只做 election）。匹配链与 resolveToolResultView 同源
 * （精确名 → 正则族 → 未命中 null——调用方回落静态表/裸名）。
 * 响应式：读 version 依赖锚，行装卸后消费 computed 自动重解析。
 */
export function resolveToolDisplayMeta(toolName?: string): { label?: string; icon?: string } | null {
  const best = toolName ? electToolResultDef(toolName) : null;
  if (!best) return null;
  return best.label !== undefined || best.icon !== undefined
    ? { label: best.label, icon: best.icon }
    : null;
}
