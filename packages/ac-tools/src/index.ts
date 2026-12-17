// ============================================================
// ac-tools —— 工具注册中心插件行
//
// 本包是工具域契约的 owning package：域类型在 ./src/contract.ts，
// tool/* 事件目录在 ./src/events.ts（谁 emit 谁声明）。
// 各工具域薄行 inject ['tools'] 注册工具；注册随插件卸载自动回收。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { ToolsService } from './service.ts';
import { createHelpTool } from './help.ts';

export const name = 'ac-tools';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明——插件清单 label 数据源）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'tools',
  label: '工具注册中心',
  description: '工具注册中心（ctx.tools）：fiber 归属注册 + waterfall 拦截链 + tool/* 事件',
  automatic: true,
};

export async function apply(ctx: Context) {
  await ctx.plugin(ToolsService);
  // help 工具（cr-1819 按需披露）：骨架行自注册——恒在菜单 ⇒ 恒在面内；
  // 可见面经 call.face 与真 run 同源（不泄露被收窄 / 模式入口工具）。
  // 取服务走 ctx.get（无 inject）：本行即 tools 的提供方，inject 自身成环；
  // 服务就绪须 await 嵌套 fiber（插件 apply 延后一拍）。register 的 fiber
  // 归属取调用方 ctx——行 apply 期调用即归属本行（owner = 'ac-tools'，
  // rowToolFace 的 fiber 名桥可回 'tools' 行 id；在 ToolsService 构造器内
  // 注册会归属嵌套 fiber 'ToolsService'，桥不到行 id）
  const tools = ctx.get('tools', false) as ToolsService | undefined;
  if (tools === undefined) throw new Error('[ac-tools] ToolsService 未就绪——help 工具无法自注册');
  tools.register(createHelpTool(tools));
}

// 契约出口：域类型（contract.ts）+ 事件目录类型增强（events.ts）
export type * from './contract.ts';
export type {} from './events.ts';

export { ToolsService } from './service.ts';
export { createHelpTool, HELP_TOOL_NAME, HELP_MAX_NAMES } from './help.ts';

// agentOf 命名读取器（M25 §3.2：owning 包导出，类型锚定自家 contract）
export { agentOfExecution, agentOfToolTransform, agentOfToolCall } from './readers.ts';
