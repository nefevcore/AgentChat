// ============================================================
// ac-event-source —— 事件源适配器纯库（cr-1607 2026-12-05 任务账 B7）
//
// 设计：docs/design/platform/superagent-tickets-plan.md §四 B7 / §六 B7；
//       inbound-channel-plan.md §3（适配器是数据不是行）/ §4.1（ChannelAdapter）；
//       dispatch-session-contract.md §四（无用户身份的事件源 channel 只给 channelId，如 git）。
//
// 事件源（CI / 代码托管 / 环境事件）与 IM 的形态差异只有一处：**拉取式**。
// 本包实现 ac-inbound-core 的 ChannelAdapter 契约：
//   · provider 按不透明游标拉批（types.ts）——GitHub Actions 是第一个具体实现
//     （github-actions.ts）；
//   · 游标落盘、断点续拉（cursor.ts + adapter.ts 的「先投递后推进」）；
//   · 事件 → InboundMessage（mapping.ts）：无用户身份只给 channelId（如 git），
//     机器作者 → author:'bot' → 行侧强度 Gate → observed 票、不起判定 run。
//
// 纯库零 cordis 依赖、零行依赖：装配经 inbound 行既有 `adapterFactories`
// 注入点挂载，ac-inbound-row 本体零改动（验收：事件接入不需要改行本体）。
// 出向：不实现 send（cr-1908）——行侧据此解析出口 none；转送 IM 由通道 `egress` 配置声明。

// 详见 createEventSourceAdapter 的挂载示例。
// ============================================================
export const name = 'ac-event-source';

export { createEventSourceAdapter } from './adapter.ts';
export type { EventSourceAdapterOptions } from './adapter.ts';

export { authorOfEvent, eventTextOf, toInboundMessage } from './mapping.ts';
export type { EventMappingOptions } from './mapping.ts';

export { createFileCursorStore, createMemoryCursorStore } from './cursor.ts';
export type { MemoryCursorStore } from './cursor.ts';

export { createGithubActionsProvider } from './github-actions.ts';
export type { GithubActionsProviderOptions, GithubActionsRun } from './github-actions.ts';

export type {
  CursorStore,
  EventActor,
  EventAuthorType,
  EventBatch,
  EventSourceProvider,
  SourceEvent,
} from './types.ts';
