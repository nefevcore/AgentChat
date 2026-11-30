// ============================================================
// ac-image-size —— 位图头解析纯库（PNG/JPEG/GIF/WebP）
//
// 只读文件头前几十字节取宽高，不解码像素——大文件零成本。供 LLM 媒体
// 物化的尺寸守卫（cr-1468）与客户端上传压缩的像素触发共用单源。
// 机制归位：协议解析/纯算法 → 纯库包（零 cordis 依赖，可独立单测）。
// ============================================================
/**
 * 解析位图头取宽高（PNG IHDR / JPEG SOF / GIF 逻辑屏 / WebP VP8x·VP8·VP8L）。
 * 只读前 64KB：四种格式的尺寸字段都在头部近段（JPEG 逐 marker 扫描，
 * 异常 marker 序列最坏耗尽缓冲即返回 undefined——不猜、不越界）。
 * 非图片/截断/损坏 → undefined（fail-closed：调用方按既有降级策略处理）。
 */
export function imageDimensionsOf(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 12) return undefined;
  // PNG：89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    // IHDR 必为首 chunk（偏 8 + 4 长度 + 4 类型），宽高各 4 字节大端
    if (bytes.length < 24) return undefined;
    const type = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (type !== 'IHDR') return undefined;
    return { width: readU32be(bytes, 16), height: readU32be(bytes, 20) };
  }
  // JPEG：FF D8 开头，逐 marker 扫 SOFn
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegDimensions(bytes);
  // GIF：GIF87a/GIF89a，逻辑屏宽高各 2 字节小端
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return { width: readU16le(bytes, 6), height: readU16le(bytes, 8) };
  }
  // WebP：RIFF....WEBP
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return webpDimensions(bytes);
  }
  return undefined;
}

function readU32be(b: Uint8Array, i: number): number { return b[i]! * 2 ** 24 + b[i + 1]! * 2 ** 16 + b[i + 2]! * 2 ** 8 + b[i + 3]!; }

function readU16le(b: Uint8Array, i: number): number { return b[i]! + b[i + 1]! * 256; }

function jpegDimensions(b: Uint8Array): { width: number; height: number } | undefined {
  // 逐 marker：FF XX [长度 2 字节大端]——SOS（DA）起为熵数据，尺寸只住
  // SOFn（C0-CF 除 C4/C8/CC）；长度含自身 2 字节
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return undefined; // 破损：marker 前导丢失
    const marker = b[i + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; } // 无长度 marker
    if (marker === 0xda) return undefined; // 进熵数据仍未遇 SOF（渐进式首段前无尺寸——fail-closed）
    const len = b[i + 2]! * 256 + b[i + 3]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > b.length) return undefined;
      return { height: b[i + 5]! * 256 + b[i + 6]!, width: b[i + 7]! * 256 + b[i + 8]! };
    }
    if (len < 2) return undefined; // 破损长度
    i += 2 + len;
  }
  return undefined;
}

function webpDimensions(b: Uint8Array): { width: number; height: number } | undefined {
  // RIFF 头后紧跟 chunk：VP8x（扩展格式含画布尺寸）/ VP8（有损）/ VP8L（无损）
  const tag = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
  if (tag === 'VP8x') {
    if (b.length < 30) return undefined;
    // 14 字节 chunk：4 tag + 4 size + 4 flags + 24bit 宽-1 + 24bit 高-1（小端）
    return { width: (b[24]! | b[25]! << 8 | b[26]! << 16) + 1, height: (b[27]! | b[28]! << 8 | b[29]! << 16) + 1 };
  }
  if (tag === 'VP8 ') {
    if (b.length < 30) return undefined;
    // 3 字节帧 tag + 2 sync 0x9D 0x01 2 0x2D | 14bit 宽 2 字节小端
    if (b[20]! !== 0x9d || b[21]! !== 0x01 || b[22]! !== 0x2a) return undefined;
    return { width: (b[26]! | b[27]! << 8) & 0x3fff, height: (b[28]! | b[29]! << 8) & 0x3fff };
  }
  if (tag === 'VP8L') {
    if (b.length < 25) return undefined;
    // 5 字节 chunk 头 + 1 signature 0x2F + 14bit 宽-1 14bit 高-1 1bit alpha（bit 打包小端序）
    if (b[20]! !== 0x2f) return undefined;
    const bits = b[21]! | b[22]! << 8 | b[23]! << 16;
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return undefined;
}
