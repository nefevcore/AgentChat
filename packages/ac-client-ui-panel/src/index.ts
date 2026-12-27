// ============================================================
// ac-client-ui-panel/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚）；client 半边经
// wire 装载，席位贡献全在 client/。extension 自述保留（extension-catalog
// 聚合消费——插件目录 label 数据源）。
// ============================================================
import type { Context } from '@agentchat/cordis';

export const name = 'ac-client-ui-panel';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'ui-panel',
  label: '交互式面板（前端）',
  description: 'panel 域前端行：show_form 表单工具卡固化渲染（tool-card:result-view）+ checklist 示例面板组件（panel:view，cr-2120）；与 ac-panel 后端行双向可独立摘除',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
