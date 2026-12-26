// ============================================================
// ac-envelope-core —— 信封协议纯库（协议规格 A/B2）
//
// 职责（host-shell-row-manifest.md 纯库表）：信封 schema（uuid/requestId/
// sender/to/kind + 投递方式 delivery：steer/queue/silent）+ requestId 幂等准入
// + 确认状态机（落账即确认）+ ipc 长度前缀帧（B2——帧层在 frame.ts）。
// 零 cordis 依赖。
// ============================================================

export const name = 'ac-envelope-core';

export * from './envelope.ts';
export * from './issue.ts';
export * from './usage-report.ts';
export * from './grant.ts';
export * from './plugin-request.ts';
export * from './title-request.ts';
export * from './admission.ts';
export * from './confirm.ts';
export * from './frame.ts';
export * from './stream.ts';
export * from './manage.ts';
export * from './socket.ts';
export * from './ipc.ts';
export * from './service-frame.ts';
export * from './deliver.ts';
export * from './lock.ts';
export * from './boot-progress.ts';
export * from './rolling-log.ts';
