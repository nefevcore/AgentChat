// ============================================================
// sessionRole.ts —— 会话身份三态（cr-1890 前台会话入口）
//
// 事实源 = singles 注册表 meta.origin（SingleView.origin 透传，cr-1368 B4 登记面）：
//   · 缺席 / 'user'           → user      用户自己开的会话——user 发言行 = 「我」
//   · 'agent:inbound-<key>'   → reception 前台判定会话（ac-inbound-row 登记面契约，
//                                          key = channel 或 channel:openid）——
//                                          user 发言行 = 介入（不经判定）
//   · 其余 'agent:<id>'       → task      任务会话（dispatch / subagent 开立）——
//                                          user 发言行 = 介入（注入任务）
// 架构不变量：人入场不改变「会话为何存在」——身份只在登记时定（首见固化），
// 不从本轮 origin 推断（run-origin-vocabulary-plan cr-1882 §2.1：origin 只回答
// 「本轮为何存在」）。前端据此选气泡形态 / 输入上下文 chip / 判定会话的头部标题
// 与事件过滤（会话头身份徽章 cr-1911 退役——左栏前台树已陈述身份）。
// ============================================================

export type SessionRole = 'user' | 'reception' | 'task';

/** 判定会话登记 origin 前缀（与 ac-inbound-row registerReceptionSession 同词形） */
export const RECEPTION_ORIGIN_PREFIX = 'agent:inbound-';

export function sessionRoleOf(origin: string | undefined | null): SessionRole {
  if (!origin || origin === 'user') return 'user';
  return origin.startsWith(RECEPTION_ORIGIN_PREFIX) ? 'reception' : 'task';
}

/** 介入气泡发送者行标注（判定会话 = 不经判定；任务会话 = 注入任务） */
export function operatorNoteOf(role: SessionRole): string {
  return role === 'reception' ? '不经判定' : '注入任务';
}
