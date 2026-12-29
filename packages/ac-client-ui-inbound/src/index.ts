// ============================================================
// ac-client-ui-inbound/src/index.ts —— 前端行宿主半边（webui-v3 零功能形态）
//
// 图成员资格 = 行存在性（webui 基座文档 link: 装载锚）；client 半边经 wire 装载，
// 席位贡献全在 client/（settings:section 选举席——「入向通道」节）。后端对应行 =
// ac-inbound-row（宿主行：inbound/channels 读面），双向可独立摘除：本行缺席时
// 节叶回落 ac-inbound-row 的节声明、只剩声明组（总开关 + 判定职位），通道清单
// 退回手改 config.json；后端行缺席时本节只剩编辑器（运行态不可用）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ExtensionMeta } from 'ac-extension-core';

export const name = 'ac-client-ui-inbound';

export const extension: ExtensionMeta = {
  name: 'ui-inbound',
  label: '入向通道（前端）',
  description: '入向通道设置节前端行：通道清单编辑器（settings:section 选举席贡献 inbound 节）；后端读面 = ac-inbound-row inbound/channels',
  automatic: true,
};

export function apply(_ctx: Context) {
  // 零功能行：装载即图成员（wire +1 行），无宿主面副作用
}
