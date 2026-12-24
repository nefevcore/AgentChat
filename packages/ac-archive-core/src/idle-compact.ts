// ============================================================
// idle-compact.ts —— 空闲压缩（cr-1989 2026-12-24）
//
// 动机：供应商隐式前缀缓存（z.ai 实测）空闲保留 51–78 分钟；大会话（活跃估算
// 200K–370K）空闲超过保留窗后，下一次用户 run 要付一次全文未命中。在缓存仍热
// 时发起整理轮（整理轮的全文读取走缓存价），边界落后下一 run 从小前缀起步
//（实测：缓存仍热时压缩，下一 run 只 miss 新前缀 29–48K）。
//
// 本模块 = 判定纯函数 + 缺省参数（零 cordis / fs 依赖）：候选发现、活动锚、
// 定时器与续命探针都住消费方（ac-shell-rows archive.ts）。红线：
//   · 不扫会话目录找候选——只对本进程内存里见过的会话求值（cr-1888：批量面
//     阈值变 → 全量重评 → 集中整理轮 → 31 并发 429 全灭）；
//   · 窗口有界：空闲 ∈ [afterMin, afterMin + windowMin) 才触发，出窗永不触发
//    （陈旧会话天然排除——缓存早已过期，整理轮全文读取不再省）。
// ============================================================

/** 空闲压缩参数（settings.archive.idleCompact*；缺省 = 45 分钟起、6 分钟窗〔[45, 51)——按实测保留下界 51 分倒推，cr-1990〕、200K 门槛） */
export interface IdleCompactSettings {
  enabled: boolean;
  /** 空闲多少分钟起触发（缓存保留实测 51–78 分；缺省 45 起探、窗 6 止于 51——贴着下界收口，cr-1990 自 54 调低） */
  afterMin: number;
  /** 触发窗宽度（分钟）：窗口 [afterMin, afterMin + windowMin)；每 tick 60s，窗内至多几次机会 */
  windowMin: number;
  /** 活跃估算门槛（token）：小于本值的会话不值得为它跑整理轮 */
  minTokens: number;
}

export const DEFAULT_IDLE_COMPACT: Readonly<IdleCompactSettings> = {
  enabled: true,
  afterMin: 45,
  windowMin: 6,
  minTokens: 200_000,
};

/** 原值 → 有限非负数（非法 / 缺席 = undefined，由取值链回落下一层） */
export function idleCompactNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** 原值 → 布尔（非布尔 = undefined，回落下一层——0 / '' 不按 falsy 判） */
export function idleCompactBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

/** idleCompactDue 入参：活动锚 + 参数 + 编排态（pending / 冷却锚由消费方传入——纯函数不读服务） */
export interface IdleCompactDueInput {
  now: number;
  /** 最近活动时刻（每轮收束点；压缩收束同样重锚） */
  lastActivityAt: number;
  /** 活动时刻的活跃估算 token（收束点估算缓存量——定时器不重读账本） */
  activeTokens: number;
  settings: IdleCompactSettings;
  /** 本会话有在途编排（整理轮 / 压缩在跑）——不重复发起 */
  pending: boolean;
  /** 上次压缩收束时刻（冷却锚——与收束点触发同一锚，10 分钟；缺席 = 本壳代未压缩过） */
  lastCompactionAt?: number;
  /** 冷却窗（ms；消费方传入以免纯库依赖编排常量） */
  cooldownMs: number;
}

export interface IdleCompactDueResult { due: boolean; reason?: string }

/**
 * 空闲压缩判定（cr-1989）：enabled ∧ 活跃估算 ≥ minTokens ∧ 空闲 ∈ [afterMin,
 * afterMin + windowMin) 分 ∧ 无在途编排 ∧ 冷却已过。窗口上界是红线：出窗永不
 * 触发。reason 供诊断面区分「未到期 / 已出窗 / 冷却中 / 编排在途 / 会话太小」。
 */
export function idleCompactDue(input: IdleCompactDueInput): IdleCompactDueResult {
  const { now, lastActivityAt, activeTokens, settings, pending, lastCompactionAt, cooldownMs } = input;
  if (!settings.enabled) return { due: false, reason: 'disabled' };
  if (activeTokens < settings.minTokens) return { due: false, reason: 'small' };
  if (pending) return { due: false, reason: 'pending' };
  const idleMin = (now - lastActivityAt) / 60_000;
  if (idleMin < settings.afterMin) return { due: false, reason: 'not-yet' };
  if (idleMin >= settings.afterMin + settings.windowMin) return { due: false, reason: 'expired' };
  if (lastCompactionAt !== undefined && now - lastCompactionAt < cooldownMs) return { due: false, reason: 'cooldown' };
  return { due: true };
}

/**
 * 是否「待空闲压缩」（壳 idle-exit 探针第 ⑤ 条续命面）：enabled ∧ 活跃估算 ≥
 * minTokens ∧ 窗口未关闭（now − lastActivityAt < afterMin + windowMin 分——含尚未
 * 到 afterMin 的，它将会触发）。出窗 = 缓存已过期，整理不再省，不阻止收割。
 */
export function idleCompactWaiting(input: { now: number; lastActivityAt: number; activeTokens: number; settings: IdleCompactSettings }): boolean {
  const { now, lastActivityAt, activeTokens, settings } = input;
  if (!settings.enabled || activeTokens < settings.minTokens) return false;
  return now - lastActivityAt < (settings.afterMin + settings.windowMin) * 60_000;
}
