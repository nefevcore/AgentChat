// ============================================================
// ac-gc —— 数据根垃圾回收底座（宿主行）
//
// 行形态装配：apply → ctx.plugin(GcService)。宿主 boot 经 host.yml 装配
//（id: gc，name: link:packages/ac-gc；options 由 ac-host-rows rowOptionsFor
// 注入：dataRoot）。服务键 ctx.gc：register 收集器 / runAll 手动轮 /
// report 读面。内置媒体收集器按账本引用回收 files/*/_tmp 与 exports/inbound
// 孤儿（refs.ts / media.ts）；行摘除 = 不回收（fail-soft）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import { GcService } from './service.ts';
import type { GcRowOptions } from './contract.ts';

export const name = 'ac-gc';

export { GcService } from './service.ts';
export { DEFAULT_GC_GRACE_MS, MEDIA_EXTENSIONS, mediaCollector, mediaStoreDirs, sweepMedia } from './media.ts';
export { collectAttachmentRefs, ledgerFilesOf, normalizeRef } from './refs.ts';
export type { GcCollector, GcCollectorReport, GcRowOptions, GcRunReport, GcSweepContext, GcSweepResult } from './contract.ts';
export * from './events.ts'; // 事件目录声明合并（gc/ran——ac-alerts 同形）

/** 插件入口（loader 形态——仅 dataRoot 缺省；生产装配走 makeGcHostRow） */
export function apply(ctx: Context, options: GcRowOptions = { dataRoot: process.env.AGENTCHAT_DATA_ROOT ?? './data' }): void {
  ctx.plugin(GcService, options);
}

/** 宿主行工厂（boot rowOptionsFor 装配） */
export function makeGcHostRow(options: GcRowOptions): Plugin {
  return {
    name: 'ac-gc',
    inject: [],
    apply(c: Context) { c.plugin(GcService, options); },
  };
}
