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
  label: '任务账（前端）',
  description: '注意力面板（cr-1605 任务账 B5）：aux-sidebar 选区读 inbound/tickets——按 scope 列票、等人置顶、五态/轮次/不可续投标注；stop / retry 调同一 RPC 控面。无后端行',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
