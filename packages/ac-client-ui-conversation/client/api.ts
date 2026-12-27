// 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是提供方声明，可手改。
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
export * from './panelViews.ts'; // panel:view 席位键 / PanelViewDef / resolvePanelView（面板域行贡献 def 的类型源）
export type { PanelApi, PanelToolResult, PanelUiState } from './chatOps.ts'; // 面板组件契约 props { interaction, api } 的类型面（cr-2120）
export * from './sessionRole.ts';
export * from './messageViews.ts';
export { isImageRef, filePreviewUrl } from './media.ts'; // 注入卡图片面（域行专用卡与 ContextInjectCard 同款缩略图 / 直链）
export * from './switchTrace.ts';
export * from './types.ts';
export { fmtTokenCount } from './tokens.ts'; // token 数 K/M 约化（runview 矩阵上下文 tooltip 复用）
export * from './useTurnDisplayItems.ts';
export * from './viewer.ts';
