// ============================================================
// client/activityBarActions.ts —— 活动栏插件动作位解析面
//
// activity-bar:plugin-actions 席位（★sidebar-action 别名；第三方 manifest 词汇经 slotCatalog 归一到本席键）entries →
// def 视图（meta.def 原样携带；注册面 = webui bridge
// registerActivityBarAction / ctx.slots.register——本模块只读解析）。
// ctx 参数化 composable（包内无全局 runtime 单例——版本计数经
// ctx.slots.version(key)，SlotOutlet 同款响应式轴）。
// ============================================================
import { computed, type ComputedRef } from 'vue';
import type { ClientContext } from 'ac-client-runtime';
import { badgeTextOf } from './auxSidebarViews.ts';
import type { ListPanelId } from './uiStore.ts';

/** 活动栏动作 def（label/icon/onClick/order 形状） */
export interface ActivityBarActionDef {
  id: string;
  label: string;
  icon: string;
  order?: number;
  onClick: () => void;
  /** 当前是否处于激活态（主区视图开关型动作高亮；壳安全求值：抛错 = 非激活）。
   *  激活态动作与顶栏三个主面板入口互斥：顶栏入口高亮让位给激活动作；
   *  点顶栏入口时壳先调激活动作 onClick 收起（同面板且主栏可见不再触发同页收起）。 */
  active?: () => boolean;
}

/** 活动栏动作激活态安全求值（抛错 = 非激活，不击穿活动栏） */
export function isActivityBarActionActive(action: ActivityBarActionDef): boolean {
  if (typeof action.active !== 'function') return false;
  try {
    return action.active() === true;
  } catch (err) {
    console.warn(`[ui-ext] 活动栏动作 "${action.id}" 的 active() 抛错——按非激活处理`, err);
    return false;
  }
}

/** 顶栏主面板入口点击委派（三个主面板按钮与激活动作互斥）：
 *  - 有激活态插件视图动作：先经其 onClick 收起（开关型动作的 onClick 即切换）；
 *  - 目标主面板已是当前可见面板：视为「回到该入口」，不再走 openPrimaryPanel 的
 *    同页收起分支（否则监控退出 + 主栏被收起两件事同时发生）；
 *  - 其余情况交给 openPrimaryPanel（切换面板 / 展开主栏）。 */
export function dispatchPrimaryPanelClick(
  panel: ListPanelId,
  state: { primaryPanel: string; primaryVisible: boolean; actions: ReadonlyArray<ActivityBarActionDef> },
  runAction: (action: ActivityBarActionDef) => void,
  openPrimaryPanel: (panel: ListPanelId) => void,
): void {
  const active = state.actions.filter(isActivityBarActionActive);
  for (const action of active) runAction(action);
  if (active.length > 0 && panel === state.primaryPanel && state.primaryVisible) return;
  openPrimaryPanel(panel);
}

/** 席位键（与 webui bridge 注册面同词汇） */
export const SLOT_ACTIVITY_BAR_ACTIONS = 'activity-bar:plugin-actions';

/**
 * 排序后的只读访问器（order 升序稳定——与 bridge 排序面
 * 同语义；runtime 缺席 → 空清单）。
 */
export function useActivityBarActions(ctx: ClientContext | undefined): ComputedRef<Array<ActivityBarActionDef & { order: number }>> {
  return computed(() => {
    if (!ctx) return [];
    void ctx.slots.version(SLOT_ACTIVITY_BAR_ACTIONS); // 依赖锚（key 级细粒度失效轴）
    return ctx.slots.entries(SLOT_ACTIVITY_BAR_ACTIONS)
      .map((e) => ({
        ...(e.meta?.def as ActivityBarActionDef),
        order: e.order ?? (e.meta?.def as { order?: number }).order ?? 100,
      }))
      .filter((d) => typeof d.id === 'string')
      .sort((a, b) => a.order - b.order);
  });
}

/** 主侧边栏域面板条目 meta（primary-sidebar:domain 贡献携带——壳零域知识）：
 *  panel = PrimarySidebarHost 选举键（= ui.primaryPanel 值）；title / icon 供窄屏
 *  「更多」面板入口（缺省回落 panel 词）；badge = 活动栏钮徽章数据源（与 aux
 *  rail.badge 同契约：返回数字或已格式化文本，0/null/'' = 不渲染，
 *  数字 >99 封顶「99+」；壳每渲染帧安全求值，抛错 = 不渲染）；enter = 面板入口
 *  策略：面板被进入（开页首进 / 活动栏切换到该面板）后壳调一次——域行
 *  把主区落到本域缺省上下文（已在本域则不动）。可异步：先 await 自身数据就绪、
 *  就绪后复查「主区此刻是否已在本域」再落；返回值（落点 id）仅域内测试消费，壳不读。
 *  壳保证：在自身启动链之后调用、各轮串行、进面板调前先收主区覆盖层（矩阵 / pair /
 *  subagent 视角让位——域行不必各调 exitOverlays）；抛错 = 本轮不落 + 警告。同面板
 *  重挂载（主栏收起再展开 / 域行重装）同样调——落点重跑即修复刷新挤掉前缀外会话后
 *  的主区空态，但不收覆盖层；无 enter 的面板（如 tracking）进面板不动主区。 */
export interface PrimaryPanelMeta {
  panel: string;
  title?: string;
  icon?: string;
  badge?: () => number | string | null;
  enter?: () => void | Promise<unknown>;
}

/** 席位键（声明住 layout 件 client/index.ts） */
export const SLOT_PRIMARY_DOMAIN = 'primary-sidebar:domain';

function primaryPanelMetas(ctx: ClientContext | undefined): Array<PrimaryPanelMeta & { id: string }> {
  if (!ctx) return [];
  void ctx.slots.version(SLOT_PRIMARY_DOMAIN); // 依赖锚
  const out: Array<PrimaryPanelMeta & { id: string }> = [];
  // 条目 meta 窄化（贡献超类型 / 坏载荷不击穿壳——panel 缺席即非本席条目）
  for (const e of ctx.slots.entries(SLOT_PRIMARY_DOMAIN)) {
    const m = (e.meta ?? {}) as Partial<PrimaryPanelMeta>;
    if (typeof m.panel !== 'string' || m.panel === '') continue;
    out.push({
      id: e.id, panel: m.panel,
      ...(m.title !== undefined ? { title: m.title } : {}),
      ...(m.icon !== undefined ? { icon: m.icon } : {}),
      ...(typeof m.badge === 'function' ? { badge: m.badge } : {}),
      ...(typeof m.enter === 'function' ? { enter: m.enter } : {}),
    });
  }
  return out;
}

/** 域面板 meta 清单（窄屏「更多」面板入口渲染用——MobileMoreSheet） */
export function usePrimaryPanelMetas(ctx: ClientContext | undefined): ComputedRef<Array<PrimaryPanelMeta & { id: string }>> {
  return computed(() => primaryPanelMetas(ctx));
}

/** 入口策略执行器读写的壳状态面（uiStore 实例即满足——pinia 解包后直读写） */
export interface PanelEntryShell {
  /** 最近进入过的面板（执行器写；与本次面板不同 = 进面板〔收覆盖层〕，相同 = 重挂载） */
  primaryEnteredPanel: string;
  /** 收主区覆盖层（矩阵 / pair / subagent 视角）——进面板 = 完整导航意图 */
  exitOverlays(): void;
}

/** 面板入口策略执行器：PrimarySidebarHost 在面板贡献在场时调
 *  `run(panel, meta.enter)`。① 每轮先等壳启动链（after——singles 恢复链跑完再落，
 *  否则被 restoreLastSingle 顶回上次会话；after 不得拒绝，宿主自处理启动链错误）→
 *  enter；② 收主区覆盖层只在「进面板」（开页首进 / 切换到另一面板——ui.primaryEnteredPanel
 *  记最近进入的面板，无 enter 的面板也记：sessions → tracking → sessions 算两次进入）；
 *  同面板重挂载（主栏收起再展开 / 域行重装）只重跑落点不收覆盖层——重挂载伴随的
 *  列表刷新会把前缀外会话挤掉（主区空态），落点重跑即修复；用户在收起期间打开的
 *  矩阵 / 只读视角不该被一次展开关掉；③ 各轮串行：在途轮次落定再跑下一轮——切换
 *  面板时上一面板的异步落点可能迟到，串行保证后进面板的落点终态胜出；④ enter
 *  抛错不断链（警告 + 本轮不落）。 */
export function createPanelEntryRunner(shell: PanelEntryShell, after: () => Promise<void>): (panel: string, enter: unknown) => void {
  let chain: Promise<void> = Promise.resolve();
  return (panel, enter) => {
    const entered = shell.primaryEnteredPanel !== panel;
    shell.primaryEnteredPanel = panel;
    if (typeof enter !== 'function') return;
    const run = enter as () => void | Promise<unknown>;
    chain = chain.then(async () => {
      await after();
      if (entered) shell.exitOverlays();
      try {
        await run();
      } catch (err) {
        console.warn(`[primary-sidebar] 域面板 "${panel}" 的 enter() 入口策略抛错——本轮不落`, err);
      }
    });
  };
}

/** 各主面板的活动栏徽章文案（panel → 文案；空串 = 不渲染）。badge() 在 computed
 *  内求值——域行供数面读到的响应式状态（ref/computed）即依赖锚，帧自动跟随。 */
export function usePrimaryPanelBadges(ctx: ClientContext | undefined): ComputedRef<Record<string, string>> {
  return computed(() => {
    const out: Record<string, string> = {};
    for (const m of primaryPanelMetas(ctx)) {
      if (typeof m.badge !== 'function') continue;
      try {
        const text = badgeTextOf(m.badge());
        if (text !== '') out[m.panel] = text;
      } catch (err) {
        console.warn(`[primary-sidebar] 域面板 "${m.panel}" 的 badge() 徽章源抛错——按不渲染跳过`, err);
      }
    }
    return out;
  });
}
