// ============================================================
// ac-client-ui-plugin-registry/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚——cr-1117 起
// declareClient 声明注册表随旧链退役）；client 半边经 wire 装载，
// 席位贡献/服务面全在 client/。extension 自述保留（行包统一形态；
// cr-1682 起 extension-catalog RPC 已不在宿主注册面，自述仅作包描述）。
// ============================================================
import type { Context } from '@agentchat/cordis';

export const name = 'ac-client-ui-plugin-registry';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'ui-plugin-registry',
  label: '插件库（前端）',
  description: 'plugin-registry 域前端行（cr-1682）：设置「插件与装配」节——四基座视图 + Agent 基座 + 详情·配置抽屉 + 插件市场三页签 + 暂存人审（settings:section 选举席贡献）',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
