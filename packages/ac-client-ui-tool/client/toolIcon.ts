// ============================================================
// 工具图标映射（utils/toolIcon.ts）
//
// 工具卡头部图标：按工具名 → lucide 图标名（经 ui/Icon 渲染，
// 与 toolResultViews 同源词汇）。图标需先在 ui/icons.ts 注册；
// 未收录的工具回落 wrench（工具通用象形）。
//
// 设计口径：
//   · 文件读写编辑 → 文件系图标（text / pen / diff / search）
//   · 命令执行 / 任务 → 终端系（terminal / square-terminal）
//   · 搜索 / 浏览 / 计算 → 各自象形（globe / monitor / calculator）
//   · Agent / 群组协作 → 人形与会话气泡系
//   · 追踪类 → target / clipboard / timer 等已有品牌意象
// 与 toolLabel.ts 的 TOOL_FRIENDLY_NAMES 口径保持一致。M28 P3/T9：
// 卡行携带 icon 词条（meta.def.icon）优先——本表为无卡行装载时的回落词汇。
// ============================================================

import { resolveToolDisplayMeta } from './toolResultViews.ts';

/** 工具名 → lucide 图标名（精确匹配优先） */
const TOOL_ICONS: Record<string, string> = {
  // ── 文件 ──
  read: 'file-text',
  write: 'file-pen',
  edit: 'file-diff',
  str_replace_editor: 'file-diff',
  glob: 'folder-search',
  grep: 'file-search',
  // ── 命令 / 任务 ──
  bash: 'terminal',
  pwsh: 'terminal',
  job: 'square-terminal',
  // ── 网络 / 搜索 / 浏览器 ──
  web_search: 'globe',
  browser: 'monitor', // 浏览器卡住 ui-browser 行；无行装载时本表回落
  computer: 'mouse-pointer-click', // cr-2053：电脑操作（无专属卡行，本表即唯一词条）
  // ── 计算 / 技能 ──
  math: 'calculator',
  skill: 'book-open',
  load_skill: 'book-open',
  // ── Agent / 协作 ──
  // cr-1965 工具拆四（旧名 subagent 留作存量消息回落）
  subagent: 'bot',
  spawn_subagent: 'bot',
  send_subagent: 'bot',
  subagents: 'bot',
  stop_subagent: 'bot',
  run_code: 'braces',
  send_agent: 'send',
  send_group: 'messages-square',
  ask_questions: 'help-circle',
  list_agents: 'users',
  list_groups: 'users-round',
  read_agent_info: 'id-card',
  update_agent_profile: 'user-cog',
  list_models: 'cpu', // cr-2005：连接池可用模型清单
  // ── 任务追踪 ──
  todo: 'clipboard-list',
  goal: 'target',
  timer: 'timer',
  // ── 会话 / 历史 ──
  read_history: 'history', // 工具已退役（cr-2031）——存量账本行仍要渲染图标
  grep_history: 'history',
  // ── 链路 ──
  hello: 'activity',
  list_tools: 'wrench', // 工具已退役（cr-1934）——存量账本行仍要渲染图标
};


/** 未收录工具的兜底（工具通用象形） */
export const FALLBACK_TOOL_ICON = 'wrench';

/** 工具名 → 图标名（多工具聚合 / 未知工具回落 wrench） */
export function toolIconName(name: string | undefined | null): string {
  if (!name) return FALLBACK_TOOL_ICON;
  // T9：卡行图标词条（meta.def.icon）优先——注册表 election 先于静态表
  const meta = resolveToolDisplayMeta(name);
  if (meta?.icon) return meta.icon;
  const exact = TOOL_ICONS[name];
  if (exact) return exact;
  return FALLBACK_TOOL_ICON;
}
