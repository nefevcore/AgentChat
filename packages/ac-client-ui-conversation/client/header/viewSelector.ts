// ============================================================
// client/header/viewSelector.ts —— 会话头视图选择器模型（cr-1750）
//
// 「主区在看什么」的单一下拉（kit Select）：选项集 / 当前值 / 值编码全部
// 是纯派生，消费方 = header/ConversationHeader（按会话形态取模型、按值
// 派发到 feed 换档或视角导航）。
//   · 直答 / 独立会话：轨迹 ⇄ IM 两档（值 = feed 分区 viewMode 原词）；
//   · 群：IM（群即 IM——群分区无档）+「成员轨迹」分组（cr-1328 P4a 下钻：
//     选中成员 → openPairView(gid, member) 只读视角）；
//   · 成员下钻的只读头：沿用群选项集、当前项 = 该成员——返回群聊 / 换成员
//     原地可达（此前只读头无返回控件，只能侧栏重选群）。
// 真实 agent 对（矩阵进入的 pair）不属任何群语境——模型由调用方判 null。
// ============================================================

import type { ViewMode } from '../feed-core.ts';

/** kit Select 选项形子集（value/label/group/icon——见 webui-kit Select） */
export interface ViewOption {
  value: string;
  label: string;
  /** 分组名（cr-1722：同组连续项只在组首带名，触发器显示「组 · 项」） */
  group?: string;
  icon?: string;
}

export interface ViewModel {
  options: ViewOption[];
  /** 当前项值（两档 = viewMode 原词；成员项 = member:<id>） */
  current: string;
}

/** 成员项值前缀——与两档词（trace / im）不撞 */
const MEMBER_PREFIX = 'member:';
/** 群选项集第二段的分组名（与 cr-1328 P4a 原生下拉占位文案同词） */
export const MEMBER_GROUP = '成员轨迹';

export function memberView(member: string): string {
  return MEMBER_PREFIX + member;
}
/** 成员项值 → 成员 id；非成员项（两档词 / 未知值）→ null */
export function memberOfView(value: string): string | null {
  return value.startsWith(MEMBER_PREFIX) ? value.slice(MEMBER_PREFIX.length) : null;
}

/** 直答 / 独立会话：轨迹 ⇄ IM（值 = feed viewMode 原词，派发时直接回写分区） */
export function chatViewModel(viewMode: ViewMode): ViewModel {
  return {
    options: [
      { value: 'trace', label: '轨迹视图', icon: 'list' },
      { value: 'im', label: 'IM 视图', icon: 'message-circle' },
    ],
    current: viewMode,
  };
}

/** 群语境（群形态 / 成员下钻只读头同一选项集）：IM + 成员轨迹分组。
 *  member = 当前下钻成员（null = 群形态，当前项 = IM）；nameOf = 成员展示名
 *  （名册缺名的回落由调用方定——与头部其他取名点同口径）。 */
export function groupViewModel(members: readonly string[], nameOf: (id: string) => string, member: string | null): ViewModel {
  return {
    options: [
      { value: 'im', label: 'IM 视图', icon: 'users' },
      ...members.map((m) => ({ value: memberView(m), label: nameOf(m), group: MEMBER_GROUP, icon: 'bot' })),
    ],
    current: member === null ? 'im' : memberView(member),
  };
}
