// ============================================================
// ac-client-ui-schedule/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚，不靠声明注册表）；
// client 半边经 wire 装载，席位贡献全在 client/。extension 自述保留
//（extension-catalog 聚合消费——插件目录 label 数据源）。
// ============================================================
import type { Context } from '@agentchat/cordis';

export const name = 'ac-client-ui-schedule';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'ui-schedule',
  label: '日程（前端）',
  description: 'schedule 域前端行：用户日程月历 aux 聚合面板（已记事项 + 门禁效果；只读——写口仍是 schedule 工具）',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
