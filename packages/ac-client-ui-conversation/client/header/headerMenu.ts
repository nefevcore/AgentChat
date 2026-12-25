// ============================================================
// client/header/headerMenu.ts —— 会话头溢出菜单数据席契约（cr-1799）
//
// 窄屏（ui.narrow）下头部工具条的「动作类」控件不再各占一格：视图选择器
// 与各域行动作（Agent 配置 / 删除 Agent / 重命名 / 归档）统一收进头部唯一
// 的「更多」菜单（HeaderOverflowMenu 渲染）；cr-1869 起会话页右键菜单
//（ConversationContextMenu）是同一清单的第二宿主——两处共用 HeaderMenuItems
// 渲染、useHeaderMenuItems 解析。动作归属不变——各行经
// conversation:header-menu 数据席贡献描述子（宿主渲染按钮、贡献只供
// meta.def，与 activity-bar:more-menu cr-301 同构）；def 可以是静态对象，
// 也可以是 owner 上下文的求值函数（与会话头 header-widget 贡献「按 form
// 自取自 gate」同一纪律，null = 本形态不画）。确认弹窗等有态面仍住各行
// 组件——onClick 只发请求，经各域总线转交挂载中的组件执行。
// 状态类控件（任务 chip / Token 占用）不入菜单：运行计数要一眼可见，且
// 其弹层锚在自身触发器上。
// ============================================================

import { computed, type ComputedRef } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { DEFAULT_SLOT_ORDER } from 'ac-client-slots';

/** 席位键（声明方 ui-conversation；贡献方 ui-agents / ui-singles 等注册处写席位键
 *  字面量——seats 对账门静态扫描注册调用的字符串参数） */
export const HEADER_MENU_SLOT = 'conversation:header-menu';

/** 溢出菜单项描述子（宿主按 order 升序渲染；danger = 破坏性操作着 err 墨色档） */
export interface HeaderMenuItemDef {
  id: string;
  label: string;
  /** lucide 图标名（省略时占位与图标项对齐） */
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}

/** 条目 meta.def 形状：静态描述子 | 按会话 owner 上下文求值（null = 本形态不画） */
export type HeaderMenuDef = HeaderMenuItemDef | ((data: unknown) => HeaderMenuItemDef | null);

function isItemDef(v: unknown): v is HeaderMenuItemDef {
  if (v === null || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return typeof d.id === 'string' && typeof d.label === 'string' && typeof d.onClick === 'function';
}

/** 席位条目 → 有序菜单项（宿主消费面）：形态 gate 求值 + 形状校验 + order 升序
 *  （缺省与 SlotEntry 同值）。单条贡献不得拖垮整个菜单：坏形状静默跳过（纯
 *  数据），求值抛错 warn 后跳过（贡献方代码缺陷——cr-1997：本函数跑在响应式
 *  computed 里，异常上抛 = 渲染边界捕获 = perspective-host entry 退位、主区崩） */
export function resolveHeaderMenuItems(
  entries: ReadonlyArray<{ id?: string; order?: number; meta?: Record<string, unknown> }>,
  data: unknown,
): HeaderMenuItemDef[] {
  const pairs: Array<{ order: number; def: HeaderMenuItemDef }> = [];
  for (const e of entries) {
    const raw = e.meta?.def;
    let def: unknown;
    try {
      def = typeof raw === 'function' ? (raw as (d: unknown) => unknown)(data) : raw;
    } catch (error) {
      console.warn('[header-menu] 贡献求值失败（跳过该条）:', e.id, error);
      continue;
    }
    if (!isItemDef(def)) continue;
    pairs.push({ order: e.order ?? DEFAULT_SLOT_ORDER, def });
  }
  return pairs.sort((a, b) => a.order - b.order).map((p) => p.def);
}

/** 席位条目 → 菜单项（宿主消费面，响应式）：version 依赖令注册 / 回收触发重算；
 *  runtime 缺席（pre-boot / 单测）= 空清单。窄屏溢出菜单（HeaderOverflowMenu）
 *  与会话页右键菜单（ConversationContextMenu）共用——清单本体见 HeaderMenuItems。 */
export function useHeaderMenuItems(ownerData: () => unknown): ComputedRef<HeaderMenuItemDef[]> {
  const ctx = useClientContext();
  return computed(() => {
    if (!ctx) return [];
    void ctx.slots.version(HEADER_MENU_SLOT);
    return resolveHeaderMenuItems(ctx.slots.entries(HEADER_MENU_SLOT), ownerData());
  });
}
