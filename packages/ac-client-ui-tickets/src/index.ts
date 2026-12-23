// ============================================================
// ac-client-ui-tickets/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚）；client 半边经
// wire 装载，席位贡献全在 client/。extension 自述保留（extension-catalog
// 聚合消费——插件目录 label 数据源）。
// ============================================================
import type { Context } from '@agentchat/cordis';

export const name = 'ac-client-ui-tickets';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'ui-tickets',
  label: '前台 · 任务账（前端）',
  description: '前台会话入口（cr-1605 任务账 B5 → cr-1890 reception-web-entry B2 → cr-1979 lead 票根）：主侧边栏前台树（置顶判定会话 + 通道根 → 票叶 + 「Agent 任务」根 → 按 Agent 分组的 lead 票〔只读〕，票行钻会话）+ 入站消息气泡 + 输入上下文 chip；读 inbound/tickets + tasks/list 常驻（事件触发重拉 + 兜底轮询），stop / retry 调 inbound 同一 RPC 控面。无后端行',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
