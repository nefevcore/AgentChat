// ============================================================
// ac-alerts/src/config.ts —— settings.alerts 解析（方案 B）
//
// 配置住全局默认层 config.json settings.alerts（经 ac.globalConfig 声明进设置
// 面板）；本模块只做形状归一与缺省兜底，缺省值即实现兜底常量本体
//（声明模块 global-config.ts 直接引用，防两处漂移）。judge 路由的判定者恒为入向
// 判定者（inbound.reception——告警经入向通道入站，由它分派），本单元无判定 Agent 键。
// ============================================================
import type { AlertExit, AlertKind, AlertRules, AlertsConfig, ProviderOverride } from './contract.ts';

/** settings 单元名（config.json settings.alerts） */
export const ALERTS_SETTINGS_UNIT = 'alerts';

/** 告警类全集（路由覆盖键集；顺序 = 面板 / 文案序） */
export const ALERT_KINDS: readonly AlertKind[] = ['quota', 'auth', 'rate-limit', 'run-error', 'shell-crash', 'timer-health'];

/** 告警类人读词（判定信正文单源） */
export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  quota: '额度耗尽',
  auth: '凭据失效',
  'rate-limit': '限流',
  'run-error': 'run 异常中止',
  'shell-crash': 'Agent 壳崩溃',
  'timer-health': '定时面断档',
};

/** 出口人读词（判定信 / 日志） */
export const ALERT_EXIT_LABELS: Record<AlertExit, string> = {
  silent: '仅记账',
  'judge-digest': '聚合摘要→判定',
  operator: '告知运营者',
  escalate: '升级需人介入',
};

/** 冷却阶梯 ms：5m / 15m / 1h / 6h（非 upstream 类按已处置次数进位，末位封顶） */
export const DEFAULT_COOLDOWNS_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

/** 全局闸缺省：每小时非 silent 判定信上限（防告警风暴把判定者的额度烧在告警上） */
export const DEFAULT_MAX_PER_HOUR = 6;

/** 阈值与窗口缺省（30min 聚合窗 / 3 次摘要 / 10 次升级 / 10min 平台安静窗 / 30min reopen 窗） */
export const DEFAULT_RULES: AlertRules = {
  upstreamWindowMs: 30 * 60_000,
  digestThreshold: 3,
  escalateThreshold: 10,
  platformQuietMs: 10 * 60_000,
  reopenWindowMs: 30 * 60_000,
};

/** provider 级覆盖缺省：zai-coding-cn 的瞬时常态噪声全程 silent（只记账计数，不叫判定/不打扰人） */
export const DEFAULT_PROVIDER_OVERRIDES: Readonly<Record<string, ProviderOverride>> = {
  'zai-coding-cn': { silentTransient: true },
};

/** 路由显式覆盖缺省：空（按 origin/sig 规则裁断——upstream 默认 silent + 阈值，platform 摘要，account 告知运营者） */
export const DEFAULT_ROUTES: Partial<Record<AlertKind, AlertExit>> = {};

const recOf = (v: unknown): Record<string, unknown> | undefined =>
  (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

const EXITS: ReadonlySet<string> = new Set<AlertExit>(['silent', 'judge-digest', 'operator', 'escalate']);
/** 旧配置值词映射：judge→judge-digest；notify-only→silent（向后兼容既有 config.json） */
const LEGACY_EXIT: Record<string, AlertExit> = { judge: 'judge-digest', 'notify-only': 'silent' };

const positive = (v: unknown): number | undefined =>
  (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** settings.alerts 原值 → 规范配置（非法值一律回落缺省，不 fail-loud——告警是尽力面） */
export function resolveAlertsConfig(raw: unknown): AlertsConfig {
  const r = recOf(raw) ?? {};
  const routes: Partial<Record<AlertKind, AlertExit>> = {};
  const routesRaw = recOf(r.routes);
  if (routesRaw !== undefined) {
    for (const kind of ALERT_KINDS) {
      const v = routesRaw[kind];
      if (typeof v !== 'string') continue;
      const mapped: AlertExit | undefined = EXITS.has(v)
        ? (v as AlertExit)
        : (Object.prototype.hasOwnProperty.call(LEGACY_EXIT, v) ? LEGACY_EXIT[v] : undefined);
      if (mapped !== undefined) routes[kind] = mapped;
    }
  }
  const cooldowns = Array.isArray(r.cooldowns) && r.cooldowns.length > 0
    && r.cooldowns.every((x) => typeof x === 'number' && x > 0)
    ? (r.cooldowns as number[])
    : [...DEFAULT_COOLDOWNS_MS];

  const rulesRaw = recOf(r.rules) ?? {};
  const digestThreshold = positive(rulesRaw.digestThreshold);
  const escalateThreshold = positive(rulesRaw.escalateThreshold);
  const rules: AlertRules = {
    upstreamWindowMs: positive(rulesRaw.upstreamWindowMs) ?? DEFAULT_RULES.upstreamWindowMs,
    digestThreshold: digestThreshold ?? DEFAULT_RULES.digestThreshold,
    escalateThreshold: Math.max(escalateThreshold ?? DEFAULT_RULES.escalateThreshold, digestThreshold ?? DEFAULT_RULES.digestThreshold),
    platformQuietMs: positive(rulesRaw.platformQuietMs) ?? DEFAULT_RULES.platformQuietMs,
    reopenWindowMs: positive(rulesRaw.reopenWindowMs) ?? DEFAULT_RULES.reopenWindowMs,
  };

  // provider 覆盖：缺省（zai-coding-cn silent）垫底，显式配置逐 provider 合并（显式 false 可关闭缺省 silent）
  const providerOverrides: Record<string, ProviderOverride> = {};
  for (const [p, o] of Object.entries(DEFAULT_PROVIDER_OVERRIDES)) providerOverrides[p] = { ...o };
  const overridesRaw = recOf(r.providerOverrides);
  if (overridesRaw !== undefined) {
    for (const [provider, v] of Object.entries(overridesRaw)) {
      const o = recOf(v);
      if (o === undefined) continue;
      const cur = providerOverrides[provider] ?? {};
      providerOverrides[provider] = {
        ...cur,
        ...(typeof o.silentTransient === 'boolean' ? { silentTransient: o.silentTransient } : {}),
        ...(positive(o.digestThreshold) !== undefined ? { digestThreshold: positive(o.digestThreshold) } : {}),
        ...(positive(o.escalateThreshold) !== undefined ? { escalateThreshold: positive(o.escalateThreshold) } : {}),
        ...(positive(o.upstreamWindowMs) !== undefined ? { upstreamWindowMs: positive(o.upstreamWindowMs) } : {}),
      };
    }
  }

  return {
    enabled: r.enabled !== false,
    routes,
    cooldowns,
    maxPerHour: positive(r.maxPerHour) ?? DEFAULT_MAX_PER_HOUR,
    rules,
    providerOverrides,
  };
}
