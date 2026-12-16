// ============================================================
// ac-client-ui-singles/client/headerActionsBus.ts —— 头部溢出菜单 → 动作组件
// 的请求通道（cr-1799）
//
// conversation:header-menu 是数据席：菜单项 onClick 跑在插件作用域，没有
// 组件态；重命名 / 归档确认弹窗住 SingleHeaderActions（挂载中才有）。经
// 模块级回调注册解耦（ui-agents headerActionsBus 同姿势）。宽屏不经此通道。
// ============================================================

import { onBeforeUnmount } from 'vue';

export type SingleHeaderAction = 'rename' | 'archive';
type Listener = (action: SingleHeaderAction) => void;

const listeners = new Set<Listener>();

/** 请求执行头部动作（溢出菜单项调用） */
export function requestSingleHeaderAction(action: SingleHeaderAction): void {
  for (const fn of listeners) fn(action);
}

/** 组合式包装：挂载期注册 + 卸载期注销（SingleHeaderActions 消费） */
export function useSingleHeaderActionsBus(handler: Listener): void {
  listeners.add(handler);
  onBeforeUnmount(() => { listeners.delete(handler); });
}
