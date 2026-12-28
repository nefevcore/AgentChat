// ============================================================
// ac-client-ui-schedule/client/scheduleApi.ts —— 用户日程数据面
//
// 形态：rpc 必传。ScheduleView 类型单源 ac-schedule-core（status 工具 / WebUI
// 同一投影——不手工镜像）。读面只读：声明 / 撤销的写口是 schedule 工具（Agent
// 代劳），WebUI 直改是后续增量。
// ============================================================
import type { ScheduleView } from 'ac-schedule-core';

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

export type { ScheduleView };

/** schedule/list 回形：available=false = 宿主行集无 schedule 行（纯机器域 / 未装） */
export interface ScheduleListResult {
  available: boolean;
  view?: ScheduleView;
}

/** 用户日程快照 + 此刻门禁效果（schedule/list） */
export async function getSchedule(rpc: Rpc): Promise<ScheduleListResult> {
  return rpc.call<ScheduleListResult>('schedule/list');
}
