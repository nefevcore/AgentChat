// cr-1642 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是【提供方声明】，手改维护。
export * from './settingsApi.ts';
export * from './types.ts';
export type { UISlotId } from './types.ts'; // 显式 re-export 消歧：slotCatalog 亦导出同名（ac-webui-extensions 迁移面）
export * from './rpcDefault.ts';
export * from './schema.ts';
export * from './slotCatalog.ts';
export * from './extensionTabs.ts';
export * from './useSettings.ts';
export { default as ConfirmDialog } from './components/ConfirmDialog.vue';
export { default as DeclaredConfigField } from './components/DeclaredConfigField.vue';
// 声明单元草稿态渲染器（cr-1803 自 ui-agents 下沉——scope=agent / workspace 两个面板共用一份）
export { default as DeclaredUnitFields } from './components/DeclaredUnitFields.vue';
// 「清单 + 表单」双栏节壳（cr-1803 自 ui-agents AgentSettingsHost 抽出——Agent 设置 / 工作区设置共用一份编排）
export { default as SettingsListFormLayout } from './components/SettingsListFormLayout.vue';
export { default as SettingField } from './components/SettingField.vue';
export * from './configWriter.ts';
export * from './generalModel.ts';
// 声明字段 model 型的选项源插槽（cr-1987）：池域前端行注册、声明渲染件读
export * from './modelRefOptions.ts';
// 声明契约类型经本包公开面转出（消费方不直连 ac-extension-core——通道包 client
// 面跨包只许 <pkg>/client/api，webui-channel-split §3）
export type { AgentConfigEntry, AgentConfigField, GlobalConfigEntry, GlobalConfigField, GlobalConfigGroup } from 'ac-extension-core';
