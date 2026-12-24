// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1764 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「协作与委派」节（scope=global；节声明由 ac-messaging-tools 出）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup } from 'ac-extension-core';
import { DEFAULT_MAX_CONCURRENT, DEFAULT_MAX_DEPTH, DEFAULT_STALL_NOTIFY_MS, DEFAULT_TICKET_WAITING_TIMEOUT_MS } from './defaults.ts';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'subagent',
    label: '子 Agent 委派',
    section: 'collab',
    fields: [
      { name: 'maxDepth', label: '递归深度上限', type: 'number', min: 1, step: 1, default: DEFAULT_MAX_DEPTH, description: '子 Agent 嵔托链深度上限：深度 = 本会话往上数的子 Agent 会话数（A 派 B、B 再派 C 即 C 的深度 2），达到上限的会话再派子 Agent 会被拒（环由有限深度兜底，不做端点查重）。缺省 1 = 子 Agent 不能再委派。' },
      { name: 'maxConcurrent', label: '并发任务上限', type: 'number', min: 1, step: 1, default: DEFAULT_MAX_CONCURRENT, description: '本 Agent 同时在飞的任务会话数上限（同壳子任务按发起 Agent 计——子孙共享同一上限；run 收束即释放名额，带 wait_time 的同步等待同样占名额）。已达上限再 spawn 不排队、直接返回 busy（active/max/holders 占位者/hint），由模型决定等待或减少并行数；send_subagent 续聊 / 代答（answers）不计入也不受其限——闸只管新派活。缺省 3。' },
      { name: 'ticketWaitingTimeoutMs', label: '等人超时', type: 'number', min: 0, step: 60_000, default: DEFAULT_TICKET_WAITING_TIMEOUT_MS, description: '派出任务的提问（等人）挂起多久算过期：子 Agent 提问后 run 收束等人，票面「等人」状态超过此时长即关闭该提问并出账——<active_tickets> 不再列它，子 Agent 不会自动续跑，此后代答返回 status=closed（要它继续用 send_subagent 发新指示）。单位毫秒；0 = 不超时（一直挂着直到代答 / 整票取消）。缺省 1800000（30 分钟）。' },
      { name: 'stallNotifyMs', label: '停滞通知阈值', type: 'number', min: 0, step: 60_000, default: DEFAULT_STALL_NOTIFY_MS, description: '派出的任务在飞但账本多久没有新行就向你投一次「疑似停滞」通知（按最近步时刻去重，恢复步进后才会再报；只是事实级提示，不自动中止 / 重派——前台长工具调用也会静默，所以阈值取宽）。单位毫秒；0 = 不通知。缺省 900000（15 分钟）。' },
    ],
  },
];
