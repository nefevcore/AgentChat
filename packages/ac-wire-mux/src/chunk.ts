// ============================================================
// ac-wire-mux/src/chunk.ts —— 大载荷分片 / Range / 流式 / 取消纯工具（cr-2153）
//
// 对应 R6：
//   · base64url 编解码（与 relay/loopback 帧同字符集）；
//   · 分片/组装（ChunkAssembler：重复/越界/缺片可判定）；
//   · HTTP Range 解析/生成 + 断点续传请求规划（206/200/416 语义）；
//   · 逻辑流拉取器（pullChunkedStream：逐片拉取 + 进度 + 取消调 cancel）。
// 零 DOM/Node 依赖（btoa/atob 在浏览器与 Node≥16 均可用）。
// ============================================================

export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const MAX_CHUNK_BYTES = 1024 * 1024;

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64_ALPHA[(n >>> 18) & 63] + B64_ALPHA[(n >>> 12) & 63] + B64_ALPHA[(n >>> 6) & 63] + B64_ALPHA[n & 63];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += B64_ALPHA[(n >>> 18) & 63] + B64_ALPHA[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64_ALPHA[(n >>> 18) & 63] + B64_ALPHA[(n >>> 12) & 63] + B64_ALPHA[(n >>> 6) & 63];
  }
  return out;
}

export function base64UrlToBytes(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '');
  const len = clean.length;
  if (len % 4 === 1) throw new Error('invalid base64url length');
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const idx = B64_ALPHA.indexOf(clean[i]);
    if (idx < 0) throw new Error('invalid base64url char: ' + clean[i]);
    buf = (buf << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >>> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

/** 按 chunkSize 切成分片（上限 1MiB，超限钳制） */
export function encodeChunks(bytes: Uint8Array, chunkSize: number = DEFAULT_CHUNK_SIZE): string[] {
  const size = Math.max(1, Math.min(Math.floor(chunkSize) || DEFAULT_CHUNK_SIZE, MAX_CHUNK_BYTES));
  const out: string[] = [];
  for (let off = 0; off < bytes.length; off += size) {
    out.push(bytesToBase64Url(bytes.subarray(off, Math.min(bytes.length, off + size))));
  }
  return out;
}

/** 分片组装器：按序拼回完整字节；重复片/越界/缺片显式失败 */
export class ChunkAssembler {
  readonly chunkCount: number;
  private readonly parts: Array<Uint8Array | undefined>;
  private received = 0;
  private cancelled = false;

  constructor(chunkCount: number) {
    if (!Number.isInteger(chunkCount) || chunkCount < 0) throw new Error('invalid chunkCount');
    this.chunkCount = chunkCount;
    this.parts = new Array(chunkCount);
  }

  /** 放入一片（base64url 或字节）；重复片/越界抛错 */
  push(index: number, data: string | Uint8Array): void {
    if (this.cancelled) throw new Error('assembler cancelled');
    if (!Number.isInteger(index) || index < 0 || index >= this.chunkCount) {
      throw new Error(`chunk index out of range: ${index}/${this.chunkCount}`);
    }
    if (this.parts[index] !== undefined) throw new Error(`duplicate chunk index: ${index}`);
    const bytes = typeof data === 'string' ? base64UrlToBytes(data) : data;
    this.parts[index] = bytes;
    this.received += 1;
  }

  get progress(): { received: number; total: number } {
    return { received: this.received, total: this.chunkCount };
  }

  get complete(): boolean {
    return this.received === this.chunkCount;
  }

  cancel(): void {
    this.cancelled = true;
  }

  /** 拼回完整字节（缺片抛错） */
  assemble(): Uint8Array {
    if (!this.complete) {
      const missing: number[] = [];
      for (let i = 0; i < this.chunkCount; i++) if (this.parts[i] === undefined) missing.push(i);
      throw new Error(`missing chunks: ${missing.slice(0, 8).join(',')}${missing.length > 8 ? '…' : ''}`);
    }
    let total = 0;
    for (const p of this.parts) total += p!.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of this.parts) {
      out.set(p!, off);
      off += p!.length;
    }
    return out;
  }
}

export interface ParsedRange {
  start: number;
  /** 含端点（undefined = 到末尾） */
  end?: number;
}

/** 解析单段 Range 头（bytes=start-end / bytes=start- / bytes=-suffix） */
export function parseRangeHeader(value: string | null | undefined): ParsedRange | null {
  if (!value) return null;
  const m = /^\s*bytes=(\d*)-(\d*)\s*$/.exec(value);
  if (!m) return null;
  const [, a, b] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: -suffix };
  }
  const start = Number(a);
  if (!Number.isFinite(start) || start < 0) return null;
  const end = b === '' ? undefined : Number(b);
  if (end !== undefined && (!Number.isFinite(end) || end < start)) return null;
  return { start, ...(end !== undefined ? { end } : {}) };
}

export function formatRangeHeader(range: ParsedRange): string {
  if (range.start < 0) return `bytes=${range.start}`;
  return `bytes=${range.start}-${range.end !== undefined ? range.end : ''}`;
}

/**
 * 断点续传规划：已有 partBytes 时发 Range: bytes=part-；
 * expectedSize 已知且 partBytes >= expectedSize → complete（无需请求）。
 */
export function planResume(
  partBytes: number,
  expectedSize?: number,
): { complete: boolean; headers: Record<string, string>; range: ParsedRange | null } {
  const have = Math.max(0, Math.floor(partBytes));
  if (expectedSize !== undefined && expectedSize > 0 && have >= expectedSize) {
    return { complete: true, headers: {}, range: null };
  }
  if (have <= 0) return { complete: false, headers: {}, range: null };
  const range: ParsedRange = { start: have };
  return { complete: false, headers: { Range: formatRangeHeader(range) }, range };
}

export interface ChunkStreamHandle {
  streamId: string;
  status?: number;
  contentType?: string;
  size: number;
  chunkCount: number;
  chunkSize?: number;
  cacheHeaders?: Record<string, string>;
}

export interface PullChunkedOptions {
  open: () => Promise<ChunkStreamHandle>;
  pull: (streamId: string, index: number) => Promise<{ dataB64?: string; done?: boolean }>;
  cancel?: (streamId: string) => Promise<void>;
  onProgress?: (p: { received: number; total: number }) => void;
  /** 返回 true 即取消（调用 cancel 并抛错） */
  isCancelled?: () => boolean;
  /** 失败重试单片次数（缺省 0） */
  retriesPerChunk?: number;
}

/**
 * 经逻辑流分片拉取完整响应：逐片组装 + 进度 + 取消（取消时调 cancel 回收服务端状态）。
 * 任一片失败默认重试（retriesPerChunk），仍失败则取消清理并抛出。
 */
export async function pullChunkedStream(opts: PullChunkedOptions): Promise<Uint8Array> {
  const handle = await opts.open();
  const assembler = new ChunkAssembler(handle.chunkCount);
  const retries = Math.max(0, opts.retriesPerChunk ?? 0);
  let ok = false;
  try {
    for (let i = 0; i < handle.chunkCount; i++) {
      if (opts.isCancelled?.()) throw new Error('cancelled');
      let lastErr: unknown = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const r = await opts.pull(handle.streamId, i);
          assembler.push(i, r.dataB64 ?? '');
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (lastErr !== null) throw lastErr;
      opts.onProgress?.(assembler.progress);
    }
    const bytes = assembler.assemble();
    if (handle.size > 0 && bytes.length !== handle.size) {
      throw new Error(`stream size mismatch: ${bytes.length}/${handle.size}`);
    }
    ok = true;
    return bytes;
  } finally {
    if (!ok) {
      assembler.cancel();
      if (opts.cancel) {
        try { await opts.cancel(handle.streamId); } catch { /* 清理失败不掩盖原错 */ }
      }
    }
  }
}
