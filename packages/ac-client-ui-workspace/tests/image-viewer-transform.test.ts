// ============================================================
// imageViewerTransform.ts：查看器缩放锚点数学——锚点处内容不动是
// 滚轮 / 双指 / 双击缩放的手感根基（偏一点就「越缩越飘」）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { zoomAt, clampScale, MIN_SCALE, MAX_SCALE } from '../client/imageViewerTransform.ts';

describe('zoomAt 锚点缩放', () => {
  it('锚点处内容不动：缩放后该内容点仍在同一屏幕位置', () => {
    const r = zoomAt({ scale: 1, tx: 0, ty: 0 }, 2, 100, 50);
    expect(r.scale).toBe(2);
    // 锚点内容 q = (100 − 0)/1 = 100；缩放后 t' + q·2 = 100 ⇒ t' = −100
    expect(r.tx).toBe(-100);
    expect(r.ty).toBe(-50);
    // 不变量：t + q·s 在缩放前后相等
    const q = (100 - 0) / 1;
    expect(r.tx + q * r.scale).toBeCloseTo(100);
  });

  it('已有平移 / 缩放的态上再缩放，锚点仍稳', () => {
    const t = { scale: 1.5, tx: 30, ty: -20 };
    const px = 120, py = -40;
    const r = zoomAt(t, 1.5, px, py);
    const qx = (px - t.tx) / t.scale, qy = (py - t.ty) / t.scale;
    expect(r.tx + qx * r.scale).toBeCloseTo(px);
    expect(r.ty + qy * r.scale).toBeCloseTo(py);
  });

  it('中心缩放（无锚点）：整体以中心等比放大——平移按 k 缩放（射线上的点留射线上）', () => {
    expect(zoomAt({ scale: 1.5, tx: 30, ty: -20 }, 2)).toEqual({ scale: 3, tx: 60, ty: -40 });
  });

  it('因子 1 恒等（任意锚点）', () => {
    const t = { scale: 2, tx: 10, ty: 20 };
    expect(zoomAt(t, 1, 999, -999)).toEqual(t);
  });

  it('钳位：超上限按上限落，平移按实际 k 算（锚点不飘）', () => {
    const t = { scale: 10, tx: 0, ty: 0 };
    const r = zoomAt(t, 10, 50, 0);
    expect(r.scale).toBe(MAX_SCALE);
    expect(r.tx).toBeCloseTo(50 - 50 * (MAX_SCALE / 10));
  });

  it('钳位：超下限按下限落', () => {
    expect(zoomAt({ scale: 0.2, tx: 0, ty: 0 }, 0.01).scale).toBe(MIN_SCALE);
    expect(clampScale(5)).toBe(5);
    expect(clampScale(0)).toBe(MIN_SCALE);
    expect(clampScale(Infinity)).toBe(MAX_SCALE);
  });
});
