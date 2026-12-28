// ============================================================
// ac-computer-use/src/image.ts —— 截图像素处理（纯函数，零依赖）
//
// robotjs screen.capture 产出 BGRA 原始位图（byteWidth 行距），这里做两件事：
// 面积平均降采样（大屏缩到预算尺寸，保持宽高比、不放大）与编码：PNG 自写（8bit
// RGBA、filter 0、node:zlib，无损）；JPEG 经 jpeg-js（纯 JS）——cr-2143 实测 glm-5.4：
// 图片 token ≈ 像素/784 只看分辩率、与格式无关，而缩放后的 PNG 因抗锯齿噪声字节膨胀
// （2560×1440 原图 277KB → 1920×1080 PNG 449KB），JPEG q75 仅 121KB 且盲测小字可辨，
// 故预算缺省 JPEG；PNG 保留为无损选项。预算 ImageBudget 住本模块，坐标换算住 frame.ts。
// ============================================================
import { createRequire } from 'node:module';
import * as zlib from 'node:zlib';

/** CJS 纯 JS 模块经 createRequire 显式加载（与 host.ts 加载 robotjs 同款，依赖检查按此形态识别） */
const require = createRequire(import.meta.url);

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

export interface ImageBudget {
  maxWidth: number;
  maxHeight: number;
  format: 'png' | 'jpeg';
  /** JPEG 质量 1-100（format=png 时忽略） */
  quality: number;
}

/** 缺省预算（cr-2143 实测 glm-5.4：token ≈ 像素/784）：1600×900 ≈ 1.8k token/张、JPEG q75 ≈ 120KB；
 *  盲测 1920×1080 q85 / 1600×900 q75 小字可辨，1280×720 起小字出错——取可辨的下沿 */
export const DEFAULT_IMAGE_BUDGET: Readonly<ImageBudget> = { maxWidth: 1600, maxHeight: 900, format: 'jpeg', quality: 75 };

/** 预算内的目标尺寸（不放大；按较长轴比例取较小缩放；至少 1×1） */
export function fitToBudget(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(maxWidth / width, maxHeight / height, 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const mimeOf: Readonly<Record<ImageBudget['format'], string>> = { png: 'image/png', jpeg: 'image/jpeg' };
const extensionOf: Readonly<Record<ImageBudget['format'], string>> = { png: 'png', jpeg: 'jpg' };

/** RGBA（每像素 4 字节，行距 width*4）→ JPEG 字节（基线 DCT，4:2:0） */
export function encodeJpeg(raster: Raster, quality: number): Buffer {
  // 懒加载：只有 JPEG 路径才需要 jpeg-js（PNG 路径与单测保持零图像依赖）
  const jpeg = require('jpeg-js') as {
    encode(img: { data: Buffer; width: number; height: number }, q: number): { data: Buffer };
  };
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  return jpeg.encode({ data: raster.data, width: raster.width, height: raster.height }, q).data;
}

/** 预算格式对应的落盘扩展名与注入 MIME */
export function imageExt(format: ImageBudget['format']): string {
  return extensionOf[format];
}
export function imageMime(format: ImageBudget['format']): string {
  return mimeOf[format];
}

/**
 * BGRA 位图 → RGBA；尺寸超出 maxW×maxH 时按较长轴比例面积平均降采样。
 * alpha 恒置 255（采集的 alpha 字节无意义，保留会把桌面写成透明 PNG）。
 */
export function downscaleBgra(src: Buffer, width: number, height: number, byteWidth: number, maxW: number, maxH: number): Raster {
  const { width: dw, height: dh } = fitToBudget(width, height, maxW, maxH);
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
