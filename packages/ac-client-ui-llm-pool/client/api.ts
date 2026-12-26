// 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是【提供方声明】，可手改。
export { default as PoolEntryForm } from './PoolEntryForm.vue';
export * from './poolApi.ts';
