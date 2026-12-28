// ============================================================
// ac-computer-use/src/frame.ts —— 坐标系单源（纯函数，cr-2143）
//
// 三个坐标系：
//   physical  物理屏幕像素——UIA 元素矩形恒为此系；执行器 DPI 感知时其尺寸与鼠标亦为此系
//   input     robotjs 输入坐标系——执行器 DPI 感知时 = physical；否则是 Windows 对非感知
//             进程的虚拟化坐标（2560×1440@150% → 1707×960，差一个缩放比）
//   image     注入模型的截图像素（模型唯一可见的坐标系）
// 截图覆盖的物理区域 = crop，尺寸恒等于 capture 尺寸（= robotjs 屏幕尺寸 = input）：
// 感知模式下即全屏；非感知退化模式下 robotjs 按虚拟尺寸开位图而屏幕 DC 给的是 1:1 物理
// 像素，截图成了左上角裁切（2560×1440@150% → 只剩左上 1707×960 物理像素，右下 1/3 丢失）。
// 所有换算经本模块：模型只看 image，输入动作落在 input，UIA 矩形来自 physical。
// ============================================================

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; w: number; h: number }

export interface Frame {
  physical: Size;
  input: Size;
  /** 截图覆盖的物理区域（原点 0,0；尺寸 = capture 尺寸 = input 尺寸） */
  crop: Rect;
  image: Size;
}

/** 组装坐标系：image 缺省 = input 尺寸（未截过屏时模型按屏幕 1:1） */
export function makeFrame(parts: { physical: Size; input: Size; image?: Size }): Frame {
  const image = parts.image ?? { width: parts.input.width, height: parts.input.height };
  return {
    physical: parts.physical,
    input: parts.input,
    crop: { x: 0, y: 0, w: parts.input.width, h: parts.input.height },
    image,
  };
}

/** 执行器非 DPI 感知（input ≠ physical）：截图是裁切、输入坐标被虚拟化 */
export function isDegraded(f: Frame): boolean {
  return f.input.width !== f.physical.width || f.input.height !== f.physical.height;
}

/** 截图像素 → 物理像素（连续值） */
export function imageToPhysical(p: Point, f: Frame): Point {
  return { x: f.crop.x + (p.x * f.crop.w) / f.image.width, y: f.crop.y + (p.y * f.crop.h) / f.image.height };
}

/** 物理像素 → 输入坐标（robotjs 鼠标；非感知模式按轴比例虚拟化） */
export function physicalToInput(p: Point, f: Frame): Point {
  return { x: (p.x * f.input.width) / f.physical.width, y: (p.y * f.input.height) / f.physical.height };
}

/** 截图像素 → 输入坐标（robotjs 鼠标）：四舍五入并夹在输入屏内（越界校验归 buildCommand） */
export function imageToInput(p: Point, f: Frame): Point {
  const inp = physicalToInput(imageToPhysical(p, f), f);
  return { x: Math.min(f.input.width - 1, Math.round(inp.x)), y: Math.min(f.input.height - 1, Math.round(inp.y)) };
}

/** 输入坐标（robotjs 光标）→ 截图像素 */
export function inputToImage(p: Point, f: Frame): Point {
  const x = ((p.x * f.physical.width) / f.input.width - f.crop.x) * (f.image.width / f.crop.w);
  const y = ((p.y * f.physical.height) / f.input.height - f.crop.y) * (f.image.height / f.crop.h);
  return { x: Math.round(x), y: Math.round(y) };
}

/** 物理矩形（UIA）→ 截图坐标（按轴比例；空矩形原样 null；不裁剪——离屏部分留给模型判断） */
export function physicalToImageRect(r: Rect | null, f: Frame): Rect | null {
  if (r === null) return null;
  const sx = f.image.width / f.crop.w;
  const sy = f.image.height / f.crop.h;
  return {
    x: Math.round((r.x - f.crop.x) * sx),
    y: Math.round((r.y - f.crop.y) * sy),
    w: Math.max(1, Math.round(r.w * sx)),
    h: Math.max(1, Math.round(r.h * sy)),
  };
}

/** 矩形中心点（截图坐标）——点动作的目标 */
export function centerOf(r: Rect): Point {
  return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) };
}
