// ============================================================
// ac-remote-link/src/stream-bridge.ts —— 大载荷分片/Range/流式/取消（cr-2153）
//
// 解决 4MiB 单帧上限（http-bridge MAX_PROXY_BODY_BYTES）：把 HTTP 应答体切
// 成 ≤256KiB 的 base64url 分片，客户端按 index 逐片拉取（支持任意顺序 /
// 续拉），可取消回收服务端状态；上传面同理分片（upload-open/chunk/finish/
// cancel）组装后再走同一 proxyToSelf。全过程不放开 relay 单帧上限：
// 256KiB × 4/3 ≈ 342KiB + 包装远低于 8MiB relay 帧顶。
//
// 兼容：旧客户端继续走 http/read|http/static|http/write；新客户端只在
// 413 缺省包过大 / 大上传时走流式面，旧核心端不支持新 RPC 时桥侧可回退。
// ============================================================
import type { HttpBridgeParams, HttpBridgeResult } from './http-bridge.ts';

export const STREAM_CHUNK_BYTES = 256 * 1024;
export const MAX_STREAM_BYTES = 32 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
export const STREAM_TTL_MS = 120_000;
export const MAX_ACTIVE_STREAMS = 32;

export type ProxyFn = (params: HttpBridgeParams, opts?: { maxBytes?: number }) => Promise<HttpBridgeResult>;

export interface StreamOpenParams extends HttpBridgeParams {
  kind?: 'read' | 'static' | 'write';
  /** 显式 Range（bytes=start-end）；与 params.range 同义，优先本字段 */
  range?: string;
}

export interface StreamOpenResult {
  streamId: string;
  status: number;
  contentType: string;
  /** 本次响应体总字节（Range 时为该段长度） */
  size: number;
  chunkCount: number;
  chunkSize: number;
  cacheHeaders?: Record<string, string>;
  contentRange?: string;
  acceptRanges?: string;
  gzip?: boolean;
}

export interface StreamChunkResult {
  dataB64: string;
  done: boolean;
  index: number;
  chunkCount: number;
}

interface StoredStream {
  chunks: string[];
  createdAt: number;
  status: number;
  contentType: string;
  size: number;
  chunkSize: number;
  cacheHeaders?: Record<string, string>;
  contentRange?: string;
  acceptRanges?: string;
  gzip?: boolean;
}

interface StoredUpload {
  method: string;
  path: string;
  contentType?: string;
  declaredSize: number;
  chunks: Map<number, Buffer>;
  bytes: number;
  createdAt: number;
}

export interface UploadOpenResult {
  uploadId: string;
  chunkSize: number;
}

export class HttpStreamService {
  private readonly proxy: ProxyFn;
  private readonly now: () => number;
  private streams = new Map<string, StoredStream>();
  private uploads = new Map<string, StoredUpload>();
  private seq = 0;

  constructor(proxy: ProxyFn, now: () => number = Date.now) {
    this.proxy = proxy;
    this.now = now;
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, s] of this.streams) {
      if (t - s.createdAt > STREAM_TTL_MS) this.streams.delete(id);
    }
    for (const [id, u] of this.uploads) {
      if (t - u.createdAt > STREAM_TTL_MS) this.uploads.delete(id);
    }
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * 打开下游流：把一次完整 HTTP 代理结果切成片存起来（支持 Range 透传）。
   * 超出 MAX_STREAM_BYTES 返回 413 结果（同旧路错误形态）。
   */
  async open(params: StreamOpenParams): Promise<StreamOpenResult> {
    this.sweep();
    if (this.streams.size >= MAX_ACTIVE_STREAMS) {
      // 淘汰最旧会话（LRU 近似：Map 保插入序）
      const oldest = this.streams.keys().next().value;
      if (oldest !== undefined) this.streams.delete(oldest);
    }
    const method = (params.method ?? 'GET').toUpperCase();
    const kind = params.kind ?? (method === 'GET' ? (params.path?.startsWith('/api/') ? 'read' : 'static') : 'write');
    if ((kind === 'read' || kind === 'static') && method !== 'GET') {
      throw new Error(`http/stream-open: ${kind} 只接受 GET`);
    }
    const range = params.range;
    const proxyParams: HttpBridgeParams = {
      ...params,
      method,
      supportsGzip: false, // 流式面按原始字节分片（避免跨片 gzip 解压依赖）
      ...(range ? { range } : {}),
    };
    // 清理多余键（kind 不是 HttpBridgeParams 字段）
    delete (proxyParams as { kind?: unknown }).kind;
    const res = await this.proxy(proxyParams, { maxBytes: MAX_STREAM_BYTES });
    const body = Buffer.from(res.bodyB64, 'base64url');
    const size = body.byteLength;
    const chunkSize = STREAM_CHUNK_BYTES;
    const chunks: string[] = [];
    for (let off = 0; off < size; off += chunkSize) {
      chunks.push(body.subarray(off, Math.min(size, off + chunkSize)).toString('base64url'));
    }
    const streamId = this.nextId('st');
    this.streams.set(streamId, {
      chunks,
      createdAt: this.now(),
      status: res.status,
      contentType: res.contentType,
      size,
      chunkSize,
      ...(res.cacheHeaders ? { cacheHeaders: res.cacheHeaders } : {}),
      ...(res.contentRange ? { contentRange: res.contentRange } : {}),
      ...(res.acceptRanges ? { acceptRanges: res.acceptRanges } : {}),
    });
    return {
      streamId,
      status: res.status,
      contentType: res.contentType,
      size,
      chunkCount: chunks.length,
      chunkSize,
      ...(res.cacheHeaders ? { cacheHeaders: res.cacheHeaders } : {}),
      ...(res.contentRange ? { contentRange: res.contentRange } : {}),
      ...(res.acceptRanges ? { acceptRanges: res.acceptRanges } : {}),
    };
  }

  /** 取一片（任意 index 可重拉，支持断点/乱序） */
  chunk(streamId: string, index: number): StreamChunkResult {
    this.sweep();
    const s = this.streams.get(streamId);
    if (!s) throw new Error(`http/stream-chunk: 流不存在或已过期: ${streamId}`);
    if (!Number.isInteger(index) || index < 0 || index >= s.chunks.length) {
      throw new Error(`http/stream-chunk: 分片序号越界: ${index}/${s.chunks.length}`);
    }
    return {
      dataB64: s.chunks[index],
      done: index === s.chunks.length - 1,
      index,
      chunkCount: s.chunks.length,
    };
  }

  cancel(streamId: string): { cancelled: boolean } {
    const existed = this.streams.delete(streamId);
    return { cancelled: existed };
  }

  // ---- 上传分片（大 body 上行） ----

  uploadOpen(params: { method: string; path: string; contentType?: string; size?: number }): UploadOpenResult {
    this.sweep();
    if (this.uploads.size >= MAX_ACTIVE_STREAMS) {
      const oldest = this.uploads.keys().next().value;
      if (oldest !== undefined) this.uploads.delete(oldest);
    }
    const size = params.size ?? 0;
    if (size > MAX_UPLOAD_BYTES) throw new Error(`http/upload-open: 请求体超过上限 ${MAX_UPLOAD_BYTES}`);
    const uploadId = this.nextId('up');
    this.uploads.set(uploadId, {
      method: params.method.toUpperCase(),
      path: params.path,
      ...(params.contentType ? { contentType: params.contentType } : {}),
      declaredSize: size,
      chunks: new Map(),
      bytes: 0,
      createdAt: this.now(),
    });
    return { uploadId, chunkSize: STREAM_CHUNK_BYTES };
  }

  uploadChunk(uploadId: string, index: number, dataB64: string): { received: number; chunks: number } {
    const u = this.uploads.get(uploadId);
    if (!u) throw new Error(`http/upload-chunk: 上传会话不存在或已过期: ${uploadId}`);
    if (!Number.isInteger(index) || index < 0) throw new Error('http/upload-chunk: 非法分片序号');
    if (u.chunks.has(index)) throw new Error(`http/upload-chunk: 重复分片 ${index}`);
    const buf = Buffer.from(dataB64, 'base64url');
    if (buf.byteLength > STREAM_CHUNK_BYTES) throw new Error(`http/upload-chunk: 分片超过 ${STREAM_CHUNK_BYTES} 字节`);
    if (u.bytes + buf.byteLength > MAX_UPLOAD_BYTES) throw new Error(`http/upload-chunk: 超过上限 ${MAX_UPLOAD_BYTES}`);
    u.chunks.set(index, buf);
    u.bytes += buf.byteLength;
    return { received: u.bytes, chunks: u.chunks.size };
  }

  /** 组装全部分片并投递 proxy；清理会话（无论成败） */
  async uploadFinish(uploadId: string): Promise<HttpBridgeResult> {
    const u = this.uploads.get(uploadId);
    if (!u) throw new Error(`http/upload-finish: 上传会话不存在或已过期: ${uploadId}`);
    this.uploads.delete(uploadId);
    const keys = [...u.chunks.keys()].sort((a, b) => a - b);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== i) throw new Error(`http/upload-finish: 缺少分片 ${i}`);
    }
    const body = Buffer.concat(keys.map((k) => u.chunks.get(k)!));
    if (u.declaredSize > 0 && body.byteLength !== u.declaredSize) {
      throw new Error(`http/upload-finish: 大小不符 ${body.byteLength}/${u.declaredSize}`);
    }
    return this.proxy({
      method: u.method,
      path: u.path,
      ...(u.contentType ? { contentType: u.contentType } : {}),
      bodyB64: body.toString('base64url'),
      supportsGzip: false,
    }, { maxBytes: MAX_STREAM_BYTES });
  }

  uploadCancel(uploadId: string): { cancelled: boolean } {
    return { cancelled: this.uploads.delete(uploadId) };
  }

  /** 诊断/测试用：活跃会话数 */
  activeCounts(): { streams: number; uploads: number } {
    this.sweep();
    return { streams: this.streams.size, uploads: this.uploads.size };
  }
}

/** Mux 逻辑流 item 出口（与 ac-wire-mux MuxStreamContext 结构兼容） */
export interface MuxStreamSink {
  item(payload: unknown): boolean;
  readonly aborted: boolean;
}

/**
 * http/stream Mux 逻辑流端点（cr-2159 / R6）：把一次 HTTP 代理结果按 256KiB
 * 分片作为 mux/item 依次推给客户端——首片携带应答元数据（status/contentType/
 * size/cacheHeaders/contentRange/acceptRanges），末片 done=true。客户端按序
 * 收集拼回原文即可；Range 透传与只读 kind 校验与 HttpStreamService 同口径。
 */
export function createHttpStreamMuxHandler(proxy: ProxyFn) {
  return async (payload: unknown, ctx: MuxStreamSink): Promise<void> => {
    const p = (payload !== null && typeof payload === 'object' ? payload : {}) as StreamOpenParams;
    const method = (p.method ?? 'GET').toUpperCase();
    const kind = p.kind ?? (method === 'GET' ? (p.path?.startsWith('/api/') ? 'read' : 'static') : 'write');
    if ((kind === 'read' || kind === 'static') && method !== 'GET') {
      throw new Error(`http/stream: ${kind} 只接受 GET`);
    }
    const proxyParams: HttpBridgeParams = {
      ...p,
      method,
      supportsGzip: false,
      ...(p.range ? { range: p.range } : {}),
    };
    delete (proxyParams as { kind?: unknown }).kind;
    const res = await proxy(proxyParams, { maxBytes: MAX_STREAM_BYTES });
    const body = Buffer.from(res.bodyB64, 'base64url');
    const chunkCount = Math.max(1, Math.ceil(body.byteLength / STREAM_CHUNK_BYTES));
    for (let i = 0; i < chunkCount; i++) {
      if (ctx.aborted) return;
      const slice = body.subarray(i * STREAM_CHUNK_BYTES, Math.min(body.byteLength, (i + 1) * STREAM_CHUNK_BYTES));
      ctx.item({
        index: i,
        chunkCount,
        done: i === chunkCount - 1,
        dataB64: slice.toString('base64url'),
        ...(i === 0 ? {
          status: res.status,
          contentType: res.contentType,
          size: body.byteLength,
          ...(res.cacheHeaders ? { cacheHeaders: res.cacheHeaders } : {}),
          ...(res.contentRange ? { contentRange: res.contentRange } : {}),
          ...(res.acceptRanges ? { acceptRanges: res.acceptRanges } : {}),
        } : {}),
      });
      // 让出事件循环：给 mux/cancel 与其他流调度机会
      await Promise.resolve();
    }
  };
}
