import { describe, it, expect } from 'vitest';
import { imageDimensionsOf } from '../src/index.ts';

// 手工构头（不依赖外部 fixture）：各格式只拼尺寸所在的头部字节
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([0, 0, 0, 13], 8); // IHDR 长度
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  b[16] = width >>> 24; b[17] = width >>> 16 & 255; b[18] = width >>> 8 & 255; b[19] = width & 255;
  b[20] = height >>> 24; b[21] = height >>> 16 & 255; b[22] = height >>> 8 & 255; b[23] = height & 255;
  return b;
}

function jpeg(width: number, height: number): Uint8Array {
  // SOI + APP0（最小段：长度 2 = 仅长度字段）+ SOF0：
  // FF D8 | FF E0 00 02 | FF C0 00 11 08 HH HH WW WW …
  const b = new Uint8Array(20);
  b.set([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xc0, 0, 17, 8]);
  b[11] = height >>> 8; b[12] = height & 255;
  b[13] = width >>> 8; b[14] = width & 255;
  return b;
}

function gif(width: number, height: number): Uint8Array {
  const b = new Uint8Array(13);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  b[6] = width & 255; b[7] = width >>> 8;
  b[8] = height & 255; b[9] = height >>> 8;
  return b;
}

function webpVp8x(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  b.set([0x56, 0x50, 0x38, 0x78, 10, 0, 0, 0, 0, 0, 0, 0], 12); // VP8x + flags
  b[24] = (width - 1) & 255; b[25] = (width - 1) >>> 8 & 255; b[26] = (width - 1) >>> 16 & 255;
  b[27] = (height - 1) & 255; b[28] = (height - 1) >>> 8 & 255; b[29] = (height - 1) >>> 16 & 255;
  return b;
}

describe('imageDimensionsOf（cr-1468 尺寸守卫单源）', () => {
  it('四格式头解析：宽高正确', () => {
    expect(imageDimensionsOf(png(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(imageDimensionsOf(jpeg(3840, 2160))).toEqual({ width: 3840, height: 2160 });
    expect(imageDimensionsOf(gif(800, 600))).toEqual({ width: 800, height: 600 });
    expect(imageDimensionsOf(webpVp8x(1024, 768))).toEqual({ width: 1024, height: 768 });
  });

  it('超长截图形态（宽小高巨）：可解析出 20000px 高', () => {
    expect(imageDimensionsOf(png(900, 20000))).toEqual({ width: 900, height: 20000 });
  });

  it('非图片/截断/空 → undefined（fail-closed）', () => {
    expect(imageDimensionsOf(new Uint8Array(0))).toBeUndefined();
    expect(imageDimensionsOf(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toBeUndefined();
    expect(imageDimensionsOf(png(1, 1).slice(0, 10))).toBeUndefined();
    expect(imageDimensionsOf(new TextEncoder().encode('hello world 1234567890'))).toBeUndefined();
  });

  it('JPEG 熵数据前无 SOF → undefined；marker 前导破损 → undefined', () => {
    const b = jpeg(1, 1); b[7] = 0xda; // SOF 改 SOS——进熵数据
    expect(imageDimensionsOf(b)).toBeUndefined();
    const broken = jpeg(1, 1); broken[6] = 0x00; // marker 段前导 FF 丢失
    expect(imageDimensionsOf(broken)).toBeUndefined();
  });
});
