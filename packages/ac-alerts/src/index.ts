// ============================================================
// ac-alerts —— 内部告警枢轴宿主行（cr-1984）
//
// 行形态装配：apply → ctx.plugin(AlertsService)。宿主 boot 经 host.yml 装配
//（id: alerts / alerts-face，name: link:packages/ac-alerts；options 由 ac-host-rows
// rowOptionsFor 注入：dataRoot / postOffice / desk）。无判定 Agent（settings.alerts.
// judgeAgentId ∨ inbound.reception.agentId 均缺席）= 全部 notify-only；settings.alerts.
// enabled=false = 行在场但不记账不投递（运营者可关——R0b 独立装载决策）。
// 摘除 = 不告警 fail-soft：无消费方依赖本行激活。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import { AlertsService, type AlertsRowOptions } from './service.ts';
import { makeAlertsFaceRow, ALERT_RESOLVE_TOOL } from './face.ts';
import { ALERT_KINDS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
import { readAlertsFile } from './backoff.ts';

export const name = 'ac-alerts';

export { AlertsService } from './service.ts';
export type { AlertsRowOptions, PostOfficeLike, DeskLike } from './service.ts';
export { makeAlertsFaceRow, ALERT_RESOLVE_TOOL } from './face.ts';
export { readAlertsFile } from './backoff.ts';
export { ALERT_KINDS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
export type { AlertsConfig, AlertKind, AlertRecord } from './contract.ts';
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
