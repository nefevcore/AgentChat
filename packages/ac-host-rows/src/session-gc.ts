// ============================================================
// session-gc.ts —— 会话 GC 纯函数（零 cordis、零 fs）
//
// 回收判据归产物的主人（docs/design/platform/data-gc.md §一.2）：会话
//（meta/sessions 登记 + agent 域账本 + 账本外副本）的主人是宿主 singles
// 行，收集器由该行注册进 ac-gc 底座（调度 / dryRun / 报告归底座）。本模块
// 只收口可独立单测的判定面：缺省常量（声明面同引）、设置读面
//（settings.sessionGc.*）、超龄判定。
// cr-2232 2026-12-31
// ============================================================

/** 收集器名（gc/ran 报告项 / listCollectors） */
export const SESSION_GC_COLLECTOR = 'sessions';

/**
 * 缺省关闭：会话是第一层真值——清历史是用户的决定，不是平台缺省（有些
 * 用户不喜欢清历史记录）；保留天数缺省取宽（90）——宁可多留。
 */
export const SESSION_GC_DEFAULTS = { enabled: false, maxIdleDays: 90 } as const;

export interface SessionGcSettings {
  enabled: boolean;
  /** 最近活动距今超过本天数 = 超龄 */
  maxIdleDays: number;
}

/**
 * settings.sessionGc 单元读面：非法形状 / 非法值的键回落缺省
 *（enabled 非布尔 = 关；maxIdleDays 非有限正数 = 缺省）。
 */
export function sessionGcSettingsOf(layer: unknown): SessionGcSettings {
  const u = layer !== null && typeof layer === 'object' && !Array.isArray(layer) ? layer as Record<string, unknown> : {};
  const days = u.maxIdleDays;
  const maxIdleDays = typeof days === 'number' && Number.isFinite(days) && days >= 1
    ? Math.floor(days)
    : SESSION_GC_DEFAULTS.maxIdleDays;
  return { enabled: u.enabled === true, maxIdleDays };
}

const DAY_MS = 86_400_000;

/**
 * 超龄判定：最近活动距今超过 maxIdleDays 天。活动时刻未知（缺席 / NaN）
 * = 不超龄（底座纪律：判不出 = 保留）。
 */
export function sessionGcDue(activityMs: number | undefined, now: number, settings: SessionGcSettings): boolean {
  if (activityMs === undefined || !Number.isFinite(activityMs)) return false;
  return now - activityMs > settings.maxIdleDays * DAY_MS;
}
