// ============================================================
// ac-client-ui-monitor/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚）；client 半边经 wire 装载，
// 席位贡献全在 client/。extension 自述保留（extension-catalog 聚合消费）。
// 监控数据面住宿主（ac-host-webui monitor-face 的 monitor/snapshot RPC）——
// 进程观测是宿主 / WebUI 域能力，与 Agent 工具面无关。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ExtensionMeta } from 'ac-extension-core';

export const name = 'ac-client-ui-monitor';

export const extension: ExtensionMeta = {
  name: 'ui-monitor',
  label: '进程监控（前端）',
  description: '进程监控前端行：左活动栏入口 + 主区监控视图（host / supervisor / Agent 壳 / 挂载服务的运行时观测，monitor/snapshot 宿主 RPC）',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
