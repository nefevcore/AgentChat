// ============================================================
// defaults.ts —— 子 Agent 行缺省常量（cr-1764 2026-12-15）
// 纯数据模块：实现侧（service.maxDepth 兜底）与声明侧（global-config.ts）同源——
// 声明模块被构建期 gen 链 import，不得引入口模块，缺省常量须下沉至此。
// ============================================================

/** 任务会话递归深度缺省（settings['subagent'].maxDepth 缺席时的兜底；1 = 不允许子 Agent 再委派） */
export const DEFAULT_MAX_DEPTH = 1;

/** 在飞任务并发上限缺省（settings['subagent'].maxConcurrent 缺席时的兜底）：本 Agent 发起、尚未收束的任务会话数
 *  达此值即 spawn 报 busy（不排队——harness-bridge-plan D4 同款裁决），缺省 3 与广度调研 3–5 并行的指引下沿对齐 */
export const DEFAULT_MAX_CONCURRENT = 3;

/** 等人超时 TTL 缺省（settings['subagent'].ticketWaitingTimeoutMs 缺席时的兜底）：票面 blocker 指向的交互 pending 超此龄即
 *  close('timeout') 出账（cr-1974；null / 0 = 不超时）。缺省 30 分钟——比审批卡自身 noReply 超时（10 分钟，fail-closed）长，
 *  只兜 ask_questions（cr-1610 起提问后 run 收束、等人无期限）留下的挂起 */
export const DEFAULT_TICKET_WAITING_TIMEOUT_MS = 30 * 60 * 1000;

/** 进度停滞通知阈值缺省（settings['subagent'].stallNotifyMs 缺席时的兜底，cr-2004）：在飞任务账本最近一行距今超此龄即向 lead 投一次
 *  「疑似停滞」通知。缺省 15 分钟——比 LLM 侧 180s 无进展超时 + 瞬时重试长得多，只兜「run 活着但再也不动」的形态；前台长工具
 *  （测试 / 构建）也会静默，通知只是事实级提示、不处置，阈值取宽避免误报噪声（null / 0 = 关闭） */
export const DEFAULT_STALL_NOTIFY_MS = 15 * 60 * 1000;
