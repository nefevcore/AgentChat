// ============================================================
// ac-inbound-row —— 入向通道宿主行（cr-1404 P2）
//
// 行形态装配：apply → ctx.plugin(InboundService)。宿主 boot 经 host.yml
// 装配（id: inbound，name: link:packages/ac-inbound-row）。
// 无配置（settings/config 无 inbound.channels）= 零通道零定时器，
// 行在场但不做任何事——装配安全，通道启用是配置决策；全局块 inbound.reception
// 在场而零通道时判定会话仍铸造并登记（运营者可从 WebUI 进去说话，cr-1899）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import { InboundService, type InboundRowOptions } from './service.ts';

export const name = 'ac-inbound-row';

export { InboundService } from './service.ts';
export type { InboundRowOptions, PostOfficeLike, AdapterFactory } from './service.ts';
import { makeInboundFaceRows } from './face.ts';

export { makeInboundFaceRows, conversationsView } from './face.ts';
export type { InboundFaceOptions } from './face.ts';
export { credentialsOf, parseInboundConfig } from './config.ts';
export { judgeGate, receptionAgentsOf, type FaceRegistryLike } from './judge-gate.ts'; // 判定者门控 + 热切换 resync（cr-2035：alerts-face 同形并源）
export type { InboundChannelConfig, InboundConfig, ReceptionConfig, RouteTemplate } from './config.ts';
export type { CustodyBucket } from './custody.ts'; // 看护读的会话活动桶子集（宿主行装配接镜像端口用，cr-1613）

/** 插件入口（loader 形态） */
export function apply(ctx: Context, options: InboundRowOptions = { dataRoot: process.env.AGENTCHAT_DATA_ROOT ?? './data' }): void {
  ctx.plugin(InboundService, options);
}

/** 宿主行工厂（boot rowOptionsFor 装配；facade：服务行 + 能力面贡献行可分开装） */
export function makeInboundHostRow(options: InboundRowOptions): Plugin {
  return {
    name: 'ac-inbound-row',
    inject: [],
    apply(c: Context) { c.plugin(InboundService, options); },
  };
}

/** 能力面贡献行工厂（需 host-face 在集：inject hostFaceRegistry——行缺席即不装，不悬空） */
export function makeInboundFaceHostRow(options: { dataRoot: string }): Plugin {
  return makeInboundFaceRows(options);
}
