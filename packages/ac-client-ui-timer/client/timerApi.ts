// ============================================================
// ac-client-ui-timer/client/timerApi.ts —— 定时任务数据面
//
// 形态：rpc 必传（消费组件/编排侧经 rpc 契约面 + seam 取用）。
// TimerEntry 类型单源 ac-timer-core（不手工镜像——镜像会漂移，缺
// task/conversationId/activeHours/gate 等字段）。
// 条目恒归属 Agent：timer/entries、timer/save 必带 agentId（校验 / 落盘 /
// 重排由宿主 timers 行单源承担；前端不直写配置键——那会绕过宿主行的校验
// 与重排）。RPC 面无「不归属任何 Agent」的全局条目。
// ============================================================
import type { TimerEntry } from 'ac-timer-core';

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

export type { TimerEntry };

/** Agent 定时任务清单（timer/entries） */
export async function getAgentTimers(agentId: string, rpc: Rpc): Promise<{ entries: TimerEntry[] }> {
  const r = await rpc.call<{ entries?: TimerEntry[] }>('timer/entries', { agentId });
  return { entries: r.entries ?? [] };
}

/** 保存 Agent 定时任务（timer/save；回显保存值） */
export async function saveAgentTimers(agentId: string, entries: TimerEntry[], rpc: Rpc): Promise<{ entries: TimerEntry[] }> {
  await rpc.call('timer/save', { agentId, entries });
  return { entries };
}

/** 新条目 id（表内唯一即可——时间戳 + 随机尾） */
export function newTimerId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

