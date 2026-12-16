// ============================================================
// ac-client-ui-agents/client/headerActionsBus.ts —— 头部溢出菜单 → 动作组件
// 的请求通道（cr-1799）
//
// conversation:header-menu 是数据席：菜单项 onClick 跑在插件作用域，没有
// 组件态；Agent 配置的打开与删除确认弹窗住 AgentHeaderActions（挂载中才有）。
// 经模块级回调注册解耦（ui-onboarding onboardingBus 同姿势——无 pinia 依赖，
// 通道是本域内部词汇）。宽屏不经此通道（按钮直调）。
// ============================================================

import { onBeforeUnmount } from 'vue';

export type AgentHeaderAction = 'settings' | 'delete';
type Listener = (action: AgentHeaderAction) => void;

const listeners = new Set<Listener>();

/** 请求执行头部动作（溢出菜单项调用） */
export function requestAgentHeaderAction(action: AgentHeaderAction): void {
  for (const fn of listeners) fn(action);
}

/** 组合式包装：挂载期注册 + 卸载期注销（AgentHeaderActions 消费） */
export function useAgentHeaderActionsBus(handler: Listener): void {
  listeners.add(handler);
  onBeforeUnmount(() => { listeners.delete(handler); });
}

