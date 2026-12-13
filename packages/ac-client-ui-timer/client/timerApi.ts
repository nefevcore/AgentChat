// ============================================================
// ac-client-ui-timer/client/timerApi.ts —— 定时任务数据面
//（M29 P1-3c 自 settings/api.ts 归域迁入——T3「数据面跟域走」：
// 视图已随行（TimerPane/GlobalTimerHost），数据面随视图归位）
//
// 形态：rpc 必传（消费组件/编排侧经 rpc 契约面 + seam 取用）。
// TimerEntry 类型单源 ac-timer-core（cr-463：ui-settings 手工镜像已
// 漂移缺 task/conversationId/activeHours/gate，删除归一）。
// 全局定时任务 = 宿主 timers 行的全局 owner：timer/entries、timer/save 不带
// agentId 即全局条目（持久落 config timer.tasks v3——校验 / 落盘 / 重排由
// 宿主行单源承担。cr-1736：此前借 settings 的共享配置状态，那套状态随
// store 退役后读写双双断链；前端不直写配置键——那会绕过宿主行的校验与重排）。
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

/** 全局定时任务条目（timer/entries 不带 agentId = 全局 owner；回显已校验的 v3 条目） */
export async function getGlobalTimers(rpc: Rpc): Promise<{ entries: TimerEntry[] }> {
  const r = await rpc.call<{ entries?: TimerEntry[] }>('timer/entries', {});
  return { entries: r.entries ?? [] };
}

/** 保存全局定时任务整表（timer/save 不带 agentId——宿主 timers 行校验 + 落盘 + 即时重排） */
export async function saveGlobalTimers(entries: TimerEntry[], rpc: Rpc): Promise<void> {
  await rpc.call('timer/save', { entries });
}
