// ============================================================
// ac-shell-conversation —— 壳侧会话状态机行（包名避让已固化）
//
// 串行化门 + 投递方式 delivery 三值（steer/queue/silent，信封携带）+ user
// 端点桩。纯状态机——cordis 服务装配随壳行接线；service.ts = 行装配面
//（ctx.conversation——信封入站 → ledger 落账 → ConversationMachine 决策 →
// ctx.agentLoop.run 全量真身）。
// ============================================================

export const name = 'ac-shell-conversation';

export * from './state.ts';
export * from './service.ts';
export * from './group-rhythm.ts';
