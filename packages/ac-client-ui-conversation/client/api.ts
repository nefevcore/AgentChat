// cr-1642 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。生成/维护：本文件是【提供方声明】，可手改；
// sandbox/compile-channel/codemod.mjs 只是首次迁移的脚本。
export { default as ConversationView } from './ConversationView.vue';
export { default as TranscriptList } from './TranscriptList.vue';
export * from './chatStore.ts';
export * from './composeOptions.ts';
export * from './sessionDefaults.ts';
export * from './draftParking.ts';
export * from './feed.ts';
export * from './feedStore.ts';
export * from './header/headerMenu.ts';
export type { HeaderWidgetOwnerData, ComposerHintOwnerData } from './useConversationIdentity.ts';
export * from './historyApi.ts';
export * from './injectCardViews.ts';
export * from './sessionRole.ts';
export * from './messageViews.ts';
export { isImageRef, filePreviewUrl } from './media.ts'; // cr-1890：注入卡图片面（域行专用卡与 ContextInjectCard 同款缩略图 / 直链）
export * from './switchTrace.ts';
export * from './types.ts';
export { fmtTokenCount } from './tokens.ts'; // cr-1855：token 数 K/M 约化（runview 矩阵上下文 tooltip 复用）
export * from './useTurnDisplayItems.ts';
export * from './viewer.ts';
