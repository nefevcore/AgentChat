// ============================================================
// ac-computer-use/src/image.ts —— 截图像素处理（纯函数，零依赖）
//
// cr-1791 2026-12-16：robotjs screen.capture 产出 BGRA 原始位图（byteWidth
// 行距），这里做两件事：面积平均降采样（大屏缩到模型友好的上限尺寸，保持
// 宽高比、不放大）与 PNG 编码（8bit RGBA、filter 0、node:zlib）——仓库
// 不引入图像库。坐标换算（截图像素 ↔ 屏幕）住 actions.ts，尺寸随截图回执
// 一并回给模型。
// ============================================================
import * as zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** RGBA（每像素 4 字节，行距 width*4）→ PNG 字节 */
export function encodePng(rgba: Buffer, width: number, height: number, level = 6): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0; // filter: None
    rgba.copy(raw, row + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace: none
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface Raster {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * BGRA 位图 → RGBA；尺寸超出 maxW×maxH 时按较长轴比例面积平均降采样。
 * alpha 恒置 255（采集的 alpha 字节无意义，保留会把桌面写成透明 PNG）。
 */
export function downscaleBgra(src: Buffer, width: number, height: number, byteWidth: number, maxW: number, maxH: number): Raster {
  const scale = Math.min(maxW / width, maxH / height, 1);
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  const out = Buffer.alloc(dw * dh * 4);
  if (dw === width && dh === height) {
    for (let y = 0; y < height; y++) {
      let si = y * byteWidth;
      let di = y * width * 4;
      for (let x = 0; x < width; x++) {
        out[di] = src[si + 2];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si];
        out[di + 3] = 255;
        si += 4;
        di += 4;
      }
    }
    return { data: out, width, height };
  }
  // 面积平均：目标像素覆盖的源矩形按重叠面积加权
  const sx = width / dw;
  const sy = height / dh;
  const area = sx * sy;
  for (let dy = 0; dy < dh; dy++) {
    const y0 = dy * sy;
    const y1 = y0 + sy;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(height, Math.ceil(y1));
    for (let dx = 0; dx < dw; dx++) {
      const x0 = dx * sx;
      const x1 = x0 + sx;
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(width, Math.ceil(x1));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let iy = iy0; iy < iy1; iy++) {
        const wy = Math.min(y1, iy + 1) - Math.max(y0, iy);
        let si = iy * byteWidth + ix0 * 4;
        for (let ix = ix0; ix < ix1; ix++) {
          const w = wy * (Math.min(x1, ix + 1) - Math.max(x0, ix));
          b += src[si]! * w;
          g += src[si + 1]! * w;
          r += src[si + 2]! * w;
          si += 4;
        }
      }
      const di = (dy * dw + dx) * 4;
      out[di] = Math.round(r / area);
      out[di + 1] = Math.round(g / area);
      out[di + 2] = Math.round(b / area);
      out[di + 3] = 255;
    }
  }
  return { data: out, width: dw, height: dh };
}
