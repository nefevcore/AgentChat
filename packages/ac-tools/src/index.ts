// ============================================================
// ac-tools —— 工具注册中心插件行
//
// 本包是工具域契约的 owning package：域类型在 ./src/contract.ts，
// tool/* 事件目录在 ./src/events.ts（谁 emit 谁声明）。
// 各工具域薄行 inject ['tools'] 注册工具；注册随插件卸载自动回收。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { ToolsService } from './service.ts';

export const name = 'ac-tools';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'tools',
  label: '工具注册中心',
  description: '工具注册中心（ctx.tools）：fiber 归属注册 + waterfall 拦截链 + tool/* 事件',
  automatic: true,
};

export function apply(ctx: Context) {
  // 本行零工具面（cr-1934；menu-assembly §2.1 全文禁令）：help 自注册退役——归位能力行
  // ac-help（投影轴的槽）。ac-tools 回归纯注册中心：注册 / 拦截链 / 事件，不提供工具。
  // 此前的自注册三件机制（apply 内 ctx.get 自取〔inject 自身成环〕+ await 嵌套 fiber 等
  // 服务就绪 + fiber 名桥回行 id）随之删除。
  void ctx.plugin(ToolsService);
}

// 契约出口：域类型（contract.ts）+ 事件目录类型增强（events.ts）
export type * from './contract.ts';
export type {} from './events.ts';

export { ToolsService } from './service.ts';

// agentOf 命名读取器（M25 §3.2：owning 包导出，类型锚定自家 contract）
export { agentOfExecution, agentOfToolTransform, agentOfToolCall } from './readers.ts';
