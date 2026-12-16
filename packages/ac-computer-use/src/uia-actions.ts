// ============================================================
// ac-computer-use/src/uia-actions.ts —— ui_* 动作的纯函数层（参数校验 / 坐标折算 / 输出格式化）
//
// cr-1797 2026-12-17：UIA BoundingRectangle 是物理像素（2560×1440），screenshot
// 经 robotjs 非 DPI 感知进程是虚拟化像素（1707×960）——两套坐标差一个缩放比。
// 本模块是折算单源：所有回给模型的矩形都折算到「截图坐标系」，与 left_click
// coordinate 完全互通（ui_read 看到的点可直接喂给 left_click）。
// ============================================================
import type { Size } from './actions.ts';

export class UiaError extends Error {}

export interface Rect { x: number; y: number; w: number; h: number }

/** 宿主 read 返回的单节点（与 uia-host.ps1 Describe 同形） */
export interface UiaNode {
  i: number;
  type: string;
  name: string;
  rect: Rect | null;
  off: boolean;
  en: boolean;
  auto: string;
  patterns: string[];
}

export interface UiaWindow {
  hwnd: number;
  name: string;
  class: string;
  rect: Rect | null;
}

export interface UiaReadResult {
  window: UiaWindow;
  nodes: UiaNode[];
  total: number;
  truncated: boolean;
  elapsedMs: number;
}

/** 坐标系换算参数：物理屏幕（UIA / dpi）与截图（模型坐标系） */
export interface CoordinateFrame {
  /** 物理屏幕尺寸（dpi 动作） */
  physical: Size;
  /** 截图尺寸（最近一次注入截图；未截过屏 = robotjs 虚拟化屏幕尺寸） */
  image: Size;
}

/** 物理矩形 → 截图坐标（按轴比例；空矩形原样 null；不裁剪——离屏部分留给模型判断） */
export function toImageRect(r: Rect | null, frame: CoordinateFrame): Rect | null {
  if (r === null) return null;
  const sx = frame.image.width / frame.physical.width;
  const sy = frame.image.height / frame.physical.height;
  return {
    x: Math.round(r.x * sx),
    y: Math.round(r.y * sy),
    w: Math.max(1, Math.round(r.w * sx)),
    h: Math.max(1, Math.round(r.h * sy)),
  };
}

/** 矩形中心点（截图坐标）——点动作的目标 */
export function centerOf(r: Rect): { x: number; y: number } {
  return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) };
}

export const UIA_READ_DEFAULT_MAX_NODES = 200;
export const UIA_READ_MAX_NODES = 800;
export const UIA_READ_MAX_DEPTH = 60;
export const UIA_MAX_VALUE_CHARS = 10_000;

/** ui_read 参数校验 → 宿主参数（纯函数；非法抛 UiaError） */
export function normalizeReadArgs(args: Record<string, unknown>): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (args.hwnd !== undefined) {
    const n = Number(args.hwnd);
    if (!Number.isInteger(n) || n <= 0) throw new UiaError('hwnd 须为正整数（ui_read 回执 window.hwnd）');
    p.hwnd = n;
  }
  const maxNodes = args.maxNodes === undefined ? UIA_READ_DEFAULT_MAX_NODES : Math.floor(Number(args.maxNodes));
  if (!Number.isFinite(maxNodes) || maxNodes < 1 || maxNodes > UIA_READ_MAX_NODES) {
    throw new UiaError('maxNodes 须为 1-' + UIA_READ_MAX_NODES + ' 的整数');
  }
  p.maxNodes = maxNodes;
  if (args.maxDepth !== undefined) {
    const d = Math.floor(Number(args.maxDepth));
    if (!Number.isFinite(d) || d < 1 || d > UIA_READ_MAX_DEPTH) throw new UiaError('maxDepth 须为 1-' + UIA_READ_MAX_DEPTH + ' 的整数');
    p.maxDepth = d;
  }
  if (args.types !== undefined) {
    const arr = Array.isArray(args.types) ? args.types : String(args.types).split(',');
    const types = arr.map((t) => String(t).trim()).filter((t) => t.length > 0);
    if (types.length === 0) throw new UiaError('types 须为非空数组（UIA ControlType，如 Button / Edit / Hyperlink / TreeItem）');
    p.types = types;
  }
  if (args.childrenOnly === true) p.childrenOnly = true;
  if (args.includeOffscreen === true) p.includeOffscreen = true;
  return p;
}

/** ui_invoke / ui_set_value / ui_expand 共用的定位参数校验 */
export function normalizeFindArgs(args: Record<string, unknown>): Record<string, unknown> {
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name) throw new UiaError('缺少 name（要操作的元素名——取 ui_read 输出的 name；精确匹配优先，其次前缀 / 包含）');
  const p: Record<string, unknown> = { name };
  if (args.hwnd !== undefined) {
    const n = Number(args.hwnd);
    if (!Number.isInteger(n) || n <= 0) throw new UiaError('hwnd 须为正整数');
    p.hwnd = n;
  }
  if (args.types !== undefined) {
    const arr = Array.isArray(args.types) ? args.types : String(args.types).split(',');
    const types = arr.map((t) => String(t).trim()).filter((t) => t.length > 0);
    if (types.length === 0) throw new UiaError('types 须为非空数组（UIA ControlType）');
    p.types = types;
  }
  if (args.includeOffscreen === true) p.visibleOnly = false;
  return p;
}

/** ui_set_value 参数：value 必填字符串、长度上限 */
export function normalizeSetValueArgs(args: Record<string, unknown>): Record<string, unknown> {
  const p = normalizeFindArgs(args);
  if (typeof args.value !== 'string') throw new UiaError('ui_set_value 需要 value（要写入的文本）');
  if (args.value.length > UIA_MAX_VALUE_CHARS) throw new UiaError('value 过长（上限 ' + UIA_MAX_VALUE_CHARS + ' 字符）');
  p.value = args.value;
  return p;
}

/** ui_expand 参数：mode ∈ expand（缺省）/ collapse */
export function normalizeExpandArgs(args: Record<string, unknown>): Record<string, unknown> {
  const p = normalizeFindArgs(args);
  const mode = args.mode === undefined ? 'expand' : String(args.mode);
  if (mode !== 'expand' && mode !== 'collapse') throw new UiaError('mode 须为 expand / collapse');
  p.mode = mode;
  return p;
}

/** 可操作 pattern → 建议的 ui_* 动作（提示模型该节点怎么用） */
const ACTION_HINT: Readonly<Record<string, string>> = {
  Invoke: 'ui_invoke',
  SelectionItem: 'ui_invoke',
  ExpandCollapse: 'ui_expand',
  Toggle: 'ui_invoke',
  Value: 'ui_set_value',
};

/** 单节点 → 模型可读一行（截图坐标矩形 + 可用动作提示） */
export function formatNode(n: UiaNode, frame: CoordinateFrame, idx: number): string {
  const r = toImageRect(n.rect, frame);
  const rect = r === null ? '-' : '(' + r.x + ',' + r.y + ' ' + r.w + '×' + r.h + ')';
  const hints = [...new Set(n.patterns.filter((p) => ACTION_HINT[p]).map((p) => ACTION_HINT[p]!))];
  const parts = [String(idx).padStart(2, ' '), n.type, JSON.stringify(n.name)];
  if (n.auto) parts.push('#' + n.auto);
  parts.push(rect);
  if (n.off) parts.push('offscreen');
  if (!n.en) parts.push('disabled');
  if (hints.length > 0) parts.push('→' + hints.join('/'));
  return parts.filter((s) => s.length > 0).join(' ');
}

/** read 结果 → 模型可读文本（头行 + 节点行；坐标全部为截图坐标系） */
export function formatReadResult(res: UiaReadResult, frame: CoordinateFrame): string {
  const head = [
    'window: ' + JSON.stringify(res.window.name) + ' [class=' + res.window.class + ' hwnd=' + res.window.hwnd + ']',
    'rect(image): ' + (toImageRect(res.window.rect, frame) === null ? '-' : JSON.stringify(toImageRect(res.window.rect, frame))),
    'nodes: ' + res.nodes.length + (res.truncated ? ' (truncated from ' + res.total + ' visited — narrow with types / maxDepth / maxNodes)' : '') + ' · ' + res.elapsedMs + 'ms',
    'coords: 截图像素坐标系，可直接用于 left_click coordinate / scroll',
  ].join('\n');
  const lines = res.nodes.map((n, i) => formatNode(n, frame, i));
  return head + '\n' + lines.join('\n');
}

/** 回执里带的 target 节点 → 精简描述（name / type / 截图坐标中心点） */
export function formatTarget(t: unknown, frame: CoordinateFrame): Record<string, unknown> {
  const n = t as Partial<UiaNode> | undefined;
  if (!n || typeof n !== 'object') return {};
  const r = typeof n.rect === 'object' && n.rect !== null ? toImageRect(n.rect as Rect, frame) : null;
  return {
    type: n.type,
    name: n.name,
    ...(r !== null ? { rect: r, center: centerOf(r) } : {}),
  };
}
