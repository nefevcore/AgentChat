// ============================================================
// ac-computer-use/src/actions.ts —— computer 工具动作词表与参数归一（纯函数）
//
// 动作词表对齐 Anthropic computer-use 的 computer_20250124（screenshot /
// cursor_position / mouse_move / left_click / right_click / middle_click /
// double_click / triple_click / left_click_drag / left_mouse_down /
// left_mouse_up / scroll / key / hold_key / type / wait）——GUI 微调模型
// （Claude computer-use / UI-TARS 系）原样可发。按键用 xdotool 风格组合
// （ctrl+s / alt+Tab / Return / super），在此归一为执行器键名。坐标以截图
// 像素为模型坐标系，经 frame.ts 换算到执行器输入坐标（截图被缩小时非恒等；
// 执行器非 DPI 感知时再按比例虚拟化），边界校验先于换算。
// ============================================================
import { imageToInput, type Frame, type Point } from './frame.ts';
import type { ImageBudget } from './image.ts';

export const COMPUTER_ACTIONS = [
  'screenshot', 'cursor_position', 'mouse_move',
  'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click',
  'left_click_drag', 'left_mouse_down', 'left_mouse_up',
  'scroll', 'key', 'hold_key', 'type', 'wait',
] as const;

export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

/** 只读动作（risk 自评 allow：不碰输入设备） */
export const READ_ACTIONS: ReadonlySet<string> = new Set<ComputerAction>(['screenshot', 'cursor_position']);

/** 输入动作后缺省自动截屏（动作后注入新画面供模型核对）；mouse_move /
 *  按下松开 / wait 是连续操作的中途步，缺省不截 */
const AUTO_SCREENSHOT: ReadonlySet<string> = new Set([
  'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click',
  'left_click_drag', 'scroll', 'key', 'hold_key', 'type',
]);

/** 点动作 → 鼠标键与点击次数 */
const BUTTON_OF: Readonly<Record<string, string>> = {
  left_click: 'left', right_click: 'right', middle_click: 'middle',
  double_click: 'left', triple_click: 'left',
};
const CLICKS_OF: Readonly<Record<string, number>> = {
  left_click: 1, right_click: 1, middle_click: 1, double_click: 2, triple_click: 3,
};

/** 需要坐标的动作（coordinate 可选：缺省在当前位置执行） */
const POINT_ACTIONS: ReadonlySet<string> = new Set([
  'mouse_move', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click',
  'left_mouse_down', 'left_mouse_up', 'scroll',
]);

export type { Point, Size } from './frame.ts';

/** 面向模型可读的参数错误（execute 收敛为 tool error） */
export class ActionError extends Error {}

/** 执行器参数包：index.ts 归一后的动作 + 参数（host.ts 只认这一形状） */
export interface ExecutorCommand {
  [key: string]: unknown;
  action: string;
  point?: Point;
  from?: Point;
  button?: string;
  clicks?: number;
  dx?: number;
  dy?: number;
  amount?: number;
  combo?: { key: string; modifiers: string[] };
  ms?: number;
  text?: string;
  file?: string;
  maxWidth?: number;
  maxHeight?: number;
  format?: 'png' | 'jpeg';
  quality?: number;
}

export const MAX_WAIT_MS = 30_000;
export const MAX_HOLD_MS = 10_000;
export const MAX_SCROLL_CLICKS = 20;
export const MAX_TYPE_CHARS = 10_000;

/** 模型给出的坐标点：[x, y] 数组 / {x, y} 对象 / "x,y" 字符串；缺席 → undefined */
export function parsePoint(raw: unknown, name: string): Point | undefined {
  if (raw === undefined || raw === null) return undefined;
  let x: unknown;
  let y: unknown;
  if (Array.isArray(raw) && raw.length === 2) {
    x = raw[0];
    y = raw[1];
  } else if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    x = rec.x;
    y = rec.y;
  } else if (typeof raw === 'string') {
    const m = /^\s*(-?\d+)\s*[,\s]\s*(-?\d+)\s*$/.exec(raw);
    if (m) {
      x = m[1];
      y = m[2];
    }
  }
  const nx = Number(x);
  const ny = Number(y);
  if (x === undefined || !Number.isFinite(nx) || !Number.isFinite(ny)) {
    throw new ActionError(name + ' 须为截图像素坐标 [x, y]（原点左上角），收到：' + JSON.stringify(raw));
  }
  return { x: Math.round(nx), y: Math.round(ny) };
}

/** 截图像素坐标 → 执行器输入坐标：越界先拒（模型可读），换算归 frame.imageToInput */
function checkedImagePoint(p: Point, frame: Frame): Point {
  if (p.x < 0 || p.y < 0 || p.x >= frame.image.width || p.y >= frame.image.height) {
    throw new ActionError(
      '坐标 (' + p.x + ', ' + p.y + ') 超出截图像素范围 ' + frame.image.width + '×' + frame.image.height + '（原点左上角；坐标以最近一次截图为准）',
    );
  }
  return imageToInput(p, frame);
}

const MODIFIER_ALIASES: Readonly<Record<string, string | undefined>> = {
  ctrl: 'control', control: 'control',
  alt: 'alt', option: 'alt', opt: 'alt',
  shift: 'shift',
  super: 'command', win: 'command', windows: 'command', cmd: 'command', command: 'command', meta: 'command',
};

/** 非修饰键名归一（xdotool / 常见别名 → robotjs 键名） */
const KEY_ALIASES: Readonly<Record<string, string | undefined>> = {
  return: 'enter', escape: 'escape', esc: 'escape', spacebar: 'space',
  del: 'delete', ins: 'insert', page_up: 'pageup', prior: 'pageup', page_down: 'pagedown', next: 'pagedown',
};

/** robotjs 可识别的键名：字母 / 数字 / 单字符符号 / 功能键（别名归一后判定） */
const KEY_RE = /^(?:f(?:[1-9]|1\d|2[0-4])|[a-z0-9]|[\`\-=[\];',./])$/;
/** 具名控制键（robotjs 键名；别名归一后判定） */
const NAMED_KEYS: ReadonlySet<string> = new Set([
  'enter', 'escape', 'tab', 'space', 'backspace', 'delete', 'insert', 'home', 'end',
  'pageup', 'pagedown', 'left', 'up', 'right', 'down', 'capslock',
]);

/** 按键组合解析："ctrl+shift+s" → { key: 's', modifiers: ['control', 'shift'] }；单个大写字母视为 shift+字母 */
export function parseKeyCombo(text: string): { key: string; modifiers: string[] } {
  const parts = text.split('+').map((s) => s.trim()).filter((s) => s.length > 0);
  if (parts.length === 0) throw new ActionError('key 动作缺少按键（text：xdotool 风格组合，如 ctrl+s / Return / alt+Tab / super）');
  const last = parts[parts.length - 1]!;
  const modifiers: string[] = [];
  const names = parts.map((p) => p.toLowerCase());
  // 末位也可是修饰键本身（hold_key 单按 shift / 供 Alt+Tab 之类前置按住）
  let key = MODIFIER_ALIASES[names[names.length - 1]!] ?? KEY_ALIASES[names[names.length - 1]!] ?? names[names.length - 1]!;
  if (/^[A-Z]$/.test(last)) {
    modifiers.push('shift');
    key = last.toLowerCase();
  }
  for (let i = 0; i < names.length - 1; i++) {
    const m = MODIFIER_ALIASES[names[i]!] ?? names[i]!;
    if (m !== 'control' && m !== 'alt' && m !== 'shift' && m !== 'command') {
      throw new ActionError('不支持的修饰键 "' + parts[i] + '"（可用：ctrl / alt / shift / super）');
    }
    if (!modifiers.includes(m)) modifiers.push(m);
  }
  if (!MODIFIER_ALIASES[key] && !NAMED_KEYS.has(key) && !KEY_RE.test(key)) {
    throw new ActionError(
      '不支持的按键名 "' + last + '"（支持：字母 / 数字 / 符号键、ctrl / alt / shift / super 修饰、Return / Tab / Space / BackSpace / Delete / Insert / Home / End / Page_Up / Page_Down / 方向键 / F1-F24；加号请用 shift+=）',
    );
  }
  return { key, modifiers };
}

/** 滚动参数：scroll_direction（up/down/left/right，缺省 down）+ scroll_amount（格数，1-20，缺省 3） */
export function parseScroll(args: Record<string, unknown>): { dx: number; dy: number; amount: number } {
  const raw = String(args.scroll_direction ?? args.direction ?? 'down').toLowerCase();
  const dir = raw === 'up' || raw === 'down' || raw === 'left' || raw === 'right' ? raw : undefined;
  if (dir === undefined) throw new ActionError('scroll_direction 须为 up / down / left / right，收到：' + raw);
  const amount = Math.min(MAX_SCROLL_CLICKS, Math.max(1, Math.floor(Number(args.scroll_amount ?? args.amount) || 3)));
  return { dx: dir === 'right' ? 1 : dir === 'left' ? -1 : 0, dy: dir === 'down' ? 1 : dir === 'up' ? -1 : 0, amount };
}

/** 时长参数（秒，接受小数；缺省 defaultMs；上限 capMs）→ 毫秒 */
export function parseDurationMs(args: Record<string, unknown>, capMs: number, defaultMs: number): number {
  const raw = args.duration;
  if (raw === undefined || raw === null || raw === '') return defaultMs;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new ActionError('duration 须为非负秒数，收到：' + JSON.stringify(raw));
  return Math.min(capMs, Math.round(n * 1000));
}

/** 本动作执行后是否自动截屏（显式 with_screenshot 优先，否则按动作缺省） */
export function autoScreenshotOf(args: Record<string, unknown>, action: string): boolean {
  const explicit = args.with_screenshot ?? args.withScreenshot;
  if (typeof explicit === 'boolean') return explicit;
  return AUTO_SCREENSHOT.has(action);
}

/** 把模型参数归一为执行器命令（纯函数：校验 + 坐标换算 + 按键归一；frame.image = 最近一次截图尺寸） */
export function buildCommand(
  action: string,
  args: Record<string, unknown>,
  frame: Frame,
  file: string,
  budget: ImageBudget,
): ExecutorCommand {
  const cmd: ExecutorCommand = { action };
  if (action === 'screenshot') {
    cmd.file = file;
    cmd.maxWidth = budget.maxWidth;
    cmd.maxHeight = budget.maxHeight;
    cmd.format = budget.format;
    cmd.quality = budget.quality;
    return cmd;
  }
  if (action === 'wait') {
    cmd.ms = parseDurationMs(args, MAX_WAIT_MS, 1000);
    return cmd;
  }
  if (POINT_ACTIONS.has(action) || action === 'left_click_drag') {
    const point = parsePoint(args.coordinate, 'coordinate');
    const from = action === 'left_click_drag' ? parsePoint(args.start_coordinate, 'start_coordinate') : undefined;
    if (action === 'mouse_move' && point === undefined) throw new ActionError('mouse_move 需要 coordinate [x, y]');
    if (action === 'left_click_drag' && (point === undefined || from === undefined)) {
      throw new ActionError('left_click_drag 需要 start_coordinate（起点）与 coordinate（终点）');
    }
    if (point !== undefined) cmd.point = checkedImagePoint(point, frame);
    if (from !== undefined) cmd.from = checkedImagePoint(from, frame);
  }
  if (action in CLICKS_OF) {
    cmd.button = BUTTON_OF[action]!;
    cmd.clicks = CLICKS_OF[action]!;
  } else if (action === 'scroll') {
    Object.assign(cmd, parseScroll(args));
  } else if (action === 'key') {
    if (typeof args.text !== 'string' || args.text.length === 0) throw new ActionError('key 动作需要 text（按键组合，如 ctrl+s）');
    cmd.combo = parseKeyCombo(args.text);
  } else if (action === 'hold_key') {
    if (typeof args.text !== 'string' || args.text.length === 0) throw new ActionError('hold_key 动作需要 text（按键组合）');
    cmd.combo = parseKeyCombo(args.text);
    cmd.ms = parseDurationMs(args, MAX_HOLD_MS, 1000);
  } else if (action === 'type') {
    if (typeof args.text !== 'string') throw new ActionError('type 动作需要 text（要输入的文本）');
    if (args.text.length > MAX_TYPE_CHARS) throw new ActionError('type 文本过长（上限 ' + MAX_TYPE_CHARS + ' 字符，请分段输入）');
    cmd.text = args.text;
  }
  return cmd;
}
