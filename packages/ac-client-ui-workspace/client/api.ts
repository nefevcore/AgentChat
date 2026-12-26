// 共享面声明（正本：webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是【提供方声明】，可手改；
// sandbox/compile-channel/codemod.mjs 只是迁移脚本，不是维护入口。
export { default as EntryPickerModal } from './EntryPickerModal.vue';
export { default as OpenWithButton } from './OpenWithButton.vue';
export * from './fileApi.ts';
export * from './filePreviewContent.ts';
export * from './openWithMenu.ts';
export * from './workspaceFile.ts';
