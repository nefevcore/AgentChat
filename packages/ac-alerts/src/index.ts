// ============================================================
// ac-alerts —— 内部告警枢轴宿主行（方案 B：分级 / 聚合 / 四出口）
//
// 行形态装配：apply → ctx.plugin(AlertsService)。宿主 boot 经 host.yml 装配
// （id: alerts / alerts-face，name: link:packages/ac-alerts；options 由 ac-host-rows
// rowOptionsFor 注入：dataRoot）。四出口中非 silent 的判定信 = 经入向通道入站
// （use-time 软取 ctx.inbound：行缺席或 system 通道未配置 = 全退化为 silent）；
// settings.alerts.enabled=false = 行在场但不记账不投递（运营者可关）。
// 摘除 = 不告警 fail-soft：无消费方依赖本行激活。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import { AlertsService, type AlertsRowOptions } from './service.ts';
import { makeAlertsFaceRow, ALERT_RESOLVE_TOOL } from './face.ts';
import { ALERT_KINDS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
import { readAlertsFile } from './backoff.ts';

export const name = 'ac-alerts';

export { AlertsService } from './service.ts';
export type { AlertsRowOptions, InboundLike } from './service.ts';
export { makeAlertsFaceRow, ALERT_RESOLVE_TOOL } from './face.ts';
export { readAlertsFile } from './backoff.ts';
export { buildAlertStats } from './stats.ts';
export type { AlertCounts, AlertDailyBucket, AlertOpenItem, AlertStats } from './stats.ts';
export { ALERT_KINDS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
export type {
  AlertExit, AlertOrigin, AlertRecord, AlertRoute, AlertSeverity, AlertSignal, AlertRules,
  AlertsConfig, ProviderOverride,
} from './contract.ts';
export * from './events.ts'; // 事件目录声明合并（alert/raised——ac-post-office 同形）

/** 插件入口（loader 形态——仅 dataRoot 缺省；生产装配走 makeAlertsHostRow） */
export function apply(ctx: Context, options: AlertsRowOptions = { dataRoot: process.env.AGENTCHAT_DATA_ROOT ?? './data' }): void {
  ctx.plugin(AlertsService, options);
}

/** 宿主行工厂（boot rowOptionsFor 装配） */
export function makeAlertsHostRow(options: AlertsRowOptions): Plugin {
  return {
    name: 'ac-alerts',
    inject: [],
    apply(c: Context) { c.plugin(AlertsService, options); },
  };
}

/** 能力面贡献行工厂（需 host-face 在集：inject hostFaceRegistry——行缺席即不装，不悬空） */
export function makeAlertsFaceHostRow(): Plugin {
  return makeAlertsFaceRow();
}
