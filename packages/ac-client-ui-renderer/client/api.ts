// 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是提供方声明，可手改。
export { default as CodeCard } from './CodeCard.vue';
export { default as DiffView } from './DiffView.vue';
export { default as MarkdownCard } from './MarkdownCard.vue';
export { default as ScrollableViewport } from './ScrollableViewport.vue';
export { default as SlotOutlet } from './SlotOutlet.vue';
export * from './codeFence.ts';
export * from './diffView.ts';
export * from './highlightLines.ts';
export * from './diffView.ts';
export * from './hljs-languages.ts';
export * from './logger.ts';
export * from './markdownMath.ts';
export * from './useMarkdown.ts';
