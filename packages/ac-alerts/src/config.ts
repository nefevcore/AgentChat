// ============================================================
// ac-alerts/src/config.ts —— settings.alerts 解析（cr-1984）
//
// 配置住全局默认层 config.json settings.alerts（经 ac.globalConfig 声明进设置
// 面板——cr-1760）；本模块只做形状归一与缺省兜底，缺省值即实现兜底常量本体
//（声明模块 global-config.ts 直接引用，防两处漂移）。判定者缺省 = 入向判定者
//（inbound.reception.agentId，裁决 ①）；settings.alerts.judgeAgentId 显式覆盖。
// ============================================================
import type { AlertKind, AlertRoute, AlertsConfig } from './contract.ts';

/** settings 单元名（config.json settings.alerts） */
export const ALERTS_SETTINGS_UNIT = 'alerts';

/** 告警类全集（路由表键集；顺序 = 面板 / 文案序） */
export const ALERT_KINDS: readonly AlertKind[] = ['quota', 'auth', 'rate-limit', 'run-error', 'shell-crash'];

/** 告警类人读词（信正文 / system-events summary 单源） */
export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  quota: '额度耗尽',
  auth: '凭据失效',
  'rate-limit': '限流',
  'run-error': 'run 异常中止',
  'shell-crash': 'Agent 壳崩溃',
};

/** 冷却阶梯 ms：5m / 15m / 1h / 6h（裁决：按已处置次数进位，末位封顶） */
export const DEFAULT_COOLDOWNS_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

/** 全局闸缺省：每小时判定信上限（防告警风暴把额度烧在判定上） */
export const DEFAULT_MAX_PER_HOUR = 6;

/** 零 LLM 广播面缺省：system-events 注入 + alert/raised 帧 */
export const DEFAULT_NOTIFY_VIA: ReadonlyArray<'system-events' | 'frame'> = ['system-events', 'frame'];

/** 路由缺省（裁决 ②）：额度类三词 notify-only（零 LLM——provider 挂了判定 run 同样会挂）；
 *  异常中止 / 壳崩溃 judge */
export const DEFAULT_ROUTES: Readonly<Record<AlertKind, AlertRoute>> = {
  quota: 'notify-only',
  auth: 'notify-only',
  'rate-limit': 'notify-only',
  'run-error': 'judge',
  'shell-crash': 'judge',
};

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const recOf = (v: unknown): Record<string, unknown> | undefined =>
  (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

const ROUTES: ReadonlySet<string> = new Set<AlertRoute>(['judge', 'notify-only']);

/** settings.alerts 原值 → 规范配置（非法值一律回落缺省，不 fail-loud——告警是尽力面） */
export function resolveAlertsConfig(raw: unknown, inboundJudgeAgentId: string | undefined): AlertsConfig {
  const r = recOf(raw) ?? {};
  const routes: Record<AlertKind, AlertRoute> = { ...DEFAULT_ROUTES };
  const routesRaw = recOf(r.routes);
  if (routesRaw !== undefined) {
    for (const kind of ALERT_KINDS) {
      const v = routesRaw[kind];
      if (typeof v === 'string' && ROUTES.has(v)) routes[kind] = v as AlertRoute;
    }
  }
  const cooldowns = Array.isArray(r.cooldowns) && r.cooldowns.length > 0
    && r.cooldowns.every((x) => typeof x === 'number' && x > 0)
    ? (r.cooldowns as number[])
    : [...DEFAULT_COOLDOWNS_MS];
  const notifyVia = Array.isArray(r.notifyVia)
    ? (r.notifyVia.filter((x): x is 'system-events' | 'frame' => x === 'system-events' || x === 'frame'))
    : [...DEFAULT_NOTIFY_VIA];
  const judge = str(r.judgeAgentId) ?? inboundJudgeAgentId;
  return {
    enabled: r.enabled !== false,
    ...(judge !== undefined ? { judgeAgentId: judge } : {}),
    routes,
    cooldowns,
    maxPerHour: typeof r.maxPerHour === 'number' && r.maxPerHour > 0 ? r.maxPerHour : DEFAULT_MAX_PER_HOUR,
    notifyVia,
  };
}
