// ============================================================
// client/imageViewerTransform.ts —— 图片查看器变换纯函数（零 DOM，可单测）
//
// 变换模型：transform: translate(tx,ty) scale(s) rotate(r)，transform-origin
// = 画布中心（图片居中）。translate 在最左 ⇒ 拖拽像素 = 屏幕像素，与
// 旋转 / 缩放解耦（用户拖多少图就走多少，不因旋转而斜向）。
// ============================================================

/** 缩放钳位：下限防缩没、上限防像素爆帧（4000px 图 ×20 已超 8 万像素边） */
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 20;

export interface ViewTransform {
  scale: number;
  tx: number;
  ty: number;
}

export function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

/**
 * 以锚点 (px,py) 为中心缩放 factor 倍——锚点处内容不动（滚轮 / 双指
 * 中点 / 双击落点下的像素留在原地）。锚点坐标相对画布中心；缺省 (0,0)
 * = 中心缩放，平移不变。
 *
 * 推导：屏幕位置 = t + q·s（q = 内容点相对中心偏移）。锚点内容
 * q = (p − t)/s 缩放后仍在 p ⇒ t' = p − q·s' = p − (p − t)·(s'/s)。
 * 钳位后 k 按实际 s'/s 算（超限时锚点仍稳）。
 */
export function zoomAt(t: ViewTransform, factor: number, px = 0, py = 0): ViewTransform {
  const scale = clampScale(t.scale * factor);
  const k = scale / t.scale;
  return { scale, tx: px - (px - t.tx) * k, ty: py - (py - t.ty) * k };
}
