// ============================================================
// ac-computer-use：截图像素处理行为锁（cr-1791）——PNG 编码结构 /
// BGRA→RGBA 行距与 alpha / 面积平均降采样
// ============================================================
import { describe, it, expect } from 'vitest';
import { inflateSync } from 'node:zlib';
import { imageDimensionsOf } from 'ac-image-size';
import { encodePng, downscaleBgra } from '../src/image.ts';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parseChunks(png: Buffer): Array<{ type: string; data: Buffer }> {
  const out: Array<{ type: string; data: Buffer }> = [];
  let off = 8;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    out.push({ type: png.toString('ascii', off + 4, off + 8), data: png.subarray(off + 8, off + 8 + len) });
    off += 12 + len;
  }
  return out;
}

/** 2×2 BGRA 位图，byteWidth 12（每行 4 字节 padding） */
function bgra2x2(): Buffer {
  const src = Buffer.alloc(24);
  src.set([1, 2, 3, 0, 4, 5, 6, 0, 0, 0, 0, 0], 0);
  src.set([7, 8, 9, 0, 10, 11, 12, 0, 0, 0, 0, 0], 12);
  return src;
}

describe('encodePng', () => {
  it('RGBA → 合法 PNG：签名 / IHDR(8bit RGBA) / IDAT 可回放为 filter0 行 / IEND；头解析尺寸一致', () => {
    const px = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 255]);
    const png = encodePng(px, 2, 2);
    expect(png.subarray(0, 8)).toEqual(SIGNATURE);
    const chunks = parseChunks(png);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    const ihdr = chunks[0]!.data;
    expect(ihdr.readUInt32BE(0)).toBe(2);
    expect(ihdr.readUInt32BE(4)).toBe(2);
    expect([...ihdr.subarray(8, 13)]).toEqual([8, 6, 0, 0, 0]);
    const raw = inflateSync(chunks[1]!.data);
    expect(raw.length).toBe(2 * (1 + 8));
    expect([...raw.subarray(0, 9)]).toEqual([0, 255, 0, 0, 255, 0, 255, 0, 255]);
    expect([...raw.subarray(9, 18)]).toEqual([0, 0, 0, 255, 255, 1, 2, 3, 255]);
    expect(imageDimensionsOf(png)).toEqual({ width: 2, height: 2 });
  });
});

describe('downscaleBgra', () => {
  it('不超限：BGRA → RGBA，alpha 恒 255，byteWidth 行距生效', () => {
    const r = downscaleBgra(bgra2x2(), 2, 2, 12, 100, 100);
    expect(r.width).toBe(2);
    expect(r.height).toBe(2);
    expect([...r.data]).toEqual([3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255, 12, 11, 10, 255]);
  });
  it('超限：4×2 → 2×1 面积平均（2×2 块），按宽高比取较小缩放', () => {
    // 4×2：左半 B=0 G=20 R=30，右半 B=40 G=20 R=30 → 2×1 两像素 (30,20,0) 与 (30,20,40)
    const w = 4;
    const src = Buffer.alloc(w * 2 * 4);
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < w; x++) {
        const b = x < 2 ? 0 : 40;
        src.set([b, 20, 30, 0], (y * w + x) * 4);
      }
    }
    const r = downscaleBgra(src, w, 2, w * 4, 2, 1);
    expect(r.width).toBe(2);
    expect(r.height).toBe(1);
    expect([...r.data]).toEqual([30, 20, 0, 255, 30, 20, 40, 255]);
    // 1000×500 超 500×500 上限 → 缩比例 0.5 → 500×250（不按高轴再缩）
    const big = downscaleBgra(Buffer.alloc(1000 * 500 * 4), 1000, 500, 4000, 500, 500);
    expect(big.width).toBe(500);
    expect(big.height).toBe(250);
  });
  it('不放大：小图保持原尺寸', () => {
    const r = downscaleBgra(bgra2x2(), 2, 2, 12, 4096, 4096);
    expect(r.width).toBe(2);
    expect(r.height).toBe(2);
  });
});
