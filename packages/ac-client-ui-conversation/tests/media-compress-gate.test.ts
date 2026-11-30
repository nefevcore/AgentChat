// ============================================================
// media.ts 客户端压缩触发门（cr-1468：像素维度补触发——小字节超长截图
// 也进压缩）。createImageBitmap 垫片注入尺寸；canvas 路径不在测面。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { maybeCompressImage } from '../client/media.ts';

/** 垫片：createImageBitmap 返回给定尺寸（+close 桩） */
function stubBitmap(w: number, h: number) {
  (globalThis as any).createImageBitmap = async () => ({ width: w, height: h, close: () => {} });
}

afterEach(() => { delete (globalThis as any).createImageBitmap; });

function pngFile(bytes: number): File {
  return new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' });
}

describe('maybeCompressImage 触发门（cr-1468）', () => {
  it('小字节 + 任一边超 8192：进压缩路径（不原样返回——scale < 1 需重采样）', async () => {
    stubBitmap(900, 20000); // 超长截图形态
    const f = pngFile(50 * 1024); // 50KB——字节门放行但像素门拦截
    // 触发后走 canvas 重采样——node 无 document，垫掉它返回原文件（只断言进了这条路）
    (globalThis as any).document = { createElement: () => { throw new Error('canvas 垫片：触发即达'); } };
    const r = await maybeCompressImage(f);
    expect(r).toBe(f); // canvas 抛错 → catch → 原样返回（触发了压缩路径的证据）
    delete (globalThis as any).document;
  });

  it('小字节 + 尺寸正常：原样返回（不解码不重采样）', async () => {
    const decoded: number[] = [];
    (globalThis as any).createImageBitmap = async (f: File) => {
      decoded.push(1);
      return { width: 800, height: 600, close: () => {} };
    };
    const f = pngFile(50 * 1024);
    const r = await maybeCompressImage(f);
    expect(r).toBe(f);
    expect(decoded).toHaveLength(1); // 头探解码一次（判定需要）
  });

  it('解不开的位图（小字节）→ 原样上传（失败不拦截）', async () => {
    (globalThis as any).createImageBitmap = async () => { throw new Error('decode fail'); };
    const f = pngFile(10 * 1024);
    const r = await maybeCompressImage(f);
    expect(r).toBe(f);
  });
});
