// 共享面声明：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。生成/维护：本文件是【提供方声明】，可手改；
// sandbox/compile-channel/codemod.mjs 只是首次迁移的脚本。
export * from './activityBarActions.ts';
export * from './auxSidebarViews.ts';
export * from './face.ts';
export * from './mainViews.ts';
export * from './perspectives.ts';
export * from './shellBridge.ts';
export * from './uiStore.ts';
