// ============================================================
// ac-client-ui-quota/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚）；client 半边经 wire 装载，
// 席位贡献全在 client/。extension 自述保留（extension-catalog 聚合消费）。
// 额度查询本体住宿主（ac-host-webui face-ops 的 quota/check RPC → ac-quota 纯库）——
// 额度是宿主 / WebUI 域能力，与 Agent 工具面无关（cr-1959）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ExtensionMeta } from 'ac-extension-core';

export const name = 'ac-client-ui-quota';

export const extension: ExtensionMeta = {
  name: 'ui-quota',
  label: '额度（前端）',
  description: '模型额度 / 余额前端行：aux 侧边栏选区面板（连接余额 + 订阅窗口剩余 / 重置时间，三态呈现）；经 quota/check RPC 与宿主契约耦合，双向可独立摘除',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
