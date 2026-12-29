// ============================================================
// mobile-face.ts —— 移动端「面」：按端过滤 wire 行（cr-2195）
//
// 为什么在壳侧：wire 是宿主活装配态的全量投影（webui-v3 裁决一 / 六），不带客户端
// 参数；「手机装哪些行」是渲染端决策，与媒体查询同类——壳在物化前按允许表裁行，
// 被裁的行包不取、不执行、不占席位；wire 契约与桌面行为零改动。
// 判定键 = 壳桥在场（Android 壳 addJavascriptInterface 注入 window.AgentChatShell），
// 不用屏宽——桌面窄窗不该丢行；?face=mobile|desktop 供桌面调试显式覆盖。
// 依赖闭包：wire 行已按 inject 拓扑序，依赖被裁的行一并裁（否则物化期 require 落空）。
// 目录正本：reports/mobile-face-plan-draft.md §二（进 / 降级 / 不进，2026-12-29 裁决）。
// ============================================================
import type { Wire } from 'ac-webui-core';

/** 构建期开关：false = 恒等过滤（整段退化为桌面向，一行回退） */
export const MOBILE_FACE_ENABLED: boolean = true;

export type Face = 'mobile' | 'desktop';

/**
 * 移动面允许表 = 目录「进 + 降级」行（降级 = 装载但只保留窄屏形态，归行内媒体查询）。
 * 不进 = 桌面管理面 / 桌面工具富视图（退回 ui-tool 通用卡）/ 首版不装的辅助面板。
 */
export const MOBILE_FACE_ROWS: ReadonlySet<string> = new Set([
  // 进
  'ac-client-ui-conversation', 'ac-client-ui-singles', 'ac-client-ui-agents', 'ac-client-ui-group',
  'ac-client-ui-ask', 'ac-client-ui-panel', 'ac-client-ui-markdown-render', 'ac-client-ui-tool',
  'ac-client-ui-subagent', 'ac-client-ui-runview', 'ac-client-ui-jobs', 'ac-client-ui-system',
  'ac-client-ui-skill', 'ac-client-theme-midnight',
  // 降级
  'ac-client-ui-todo', 'ac-client-ui-goal', 'ac-client-ui-workspace', 'ac-client-ui-settings',
  'ac-client-ui-remote', 'ac-client-ui-fs', 'ac-client-ui-shell', 'ac-client-ui-run-code',
  'ac-client-ui-browser', 'ac-client-ui-web', 'ac-client-ui-quota',
]);

export interface FaceSelection {
  wire: Wire;
  /** 被裁行 id（含闭包连带）——诊断面 */
  dropped: string[];
}

/** 面判定：URL ?face= 显式覆盖 > 壳桥在场 > desktop */
export function detectFace(win: { location: { search: string }; AgentChatShell?: unknown } = window as never): Face {
  const forced = new URLSearchParams(win.location.search).get('face');
  if (forced === 'mobile' || forced === 'desktop') return forced;
  const shell = win.AgentChatShell as { post?: unknown } | undefined;
  return typeof shell?.post === 'function' ? 'mobile' : 'desktop';
}

/** 按面裁行（含 inject 闭包）；desktop 或开关关闭 = 原样返回 */
export function applyFace(wire: Wire, face: Face): FaceSelection {
  if (!MOBILE_FACE_ENABLED || face !== 'mobile') return { wire, dropped: [] };
  const dropped: string[] = [];
  const keep = new Set<string>();
  // 拓扑序单遍：允许表外，或任一依赖已被裁 → 裁
  for (const row of wire.rows) {
    const cut = !MOBILE_FACE_ROWS.has(row.id) || (row.inject ?? []).some((dep) => dropped.includes(dep));
    if (cut) dropped.push(row.id);
    else keep.add(row.id);
  }
  if (dropped.length === 0) return { wire, dropped };
  return { wire: { ...wire, rows: wire.rows.filter((row) => keep.has(row.id)) }, dropped };
}
