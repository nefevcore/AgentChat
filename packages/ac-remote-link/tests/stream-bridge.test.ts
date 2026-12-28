// ============================================================
// ac-remote-link/tests/stream-bridge.test.ts —— 大载荷分片 / Range / 流式 /
// 取消（cr-2153）：下游分片拉取（任意序号/重拉）、Range 透传、取消回收、
// TTL 过期、上传分片组装（缺片/重复/大小不符校验）、活跃会话淘汰。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import {
  HttpStreamService, createHttpStreamMuxHandler, STREAM_CHUNK_BYTES, MAX_STREAM_BYTES, STREAM_TTL_MS,
  type ProxyFn,
} from '../src/stream-bridge.ts';
import type { HttpBridgeParams, HttpBridgeResult } from '../src/http-bridge.ts';

function bodyOf(size: number): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, i) => (i * 13 + 5) & 255));
}

function fakeProxy(result: HttpBridgeResult, capture?: (p: HttpBridgeParams, opts?: { maxBytes?: number }) => void): ProxyFn {
  return async (p, opts) => {
    capture?.(p, opts);
    return result;
  };
}

function reassemble(svc: HttpStreamService, streamId: string, chunkCount: number): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const r = svc.chunk(streamId, i);
    expect(r.index).toBe(i);
    expect(r.done).toBe(i === chunkCount - 1);
    parts.push(Buffer.from(r.dataB64, 'base64url'));
  }
  return Buffer.concat(parts);
}

describe('HttpStreamService：下游分片（>4MiB 兼容路径）', () => {
  it('600KiB 应答切成 3 片（256KiB），任意序号可重拉，拼回原文', async () => {
    const bytes = bodyOf(600 * 1024);
    const svc = new HttpStreamService(fakeProxy({
      status: 200, contentType: 'application/octet-stream', bodyB64: bytes.toString('base64url'),
    }));
    const opened = await svc.open({ method: 'GET', path: '/api/big' });
    expect(opened.status).toBe(200);
    expect(opened.size).toBe(bytes.length);
    expect(opened.chunkSize).toBe(STREAM_CHUNK_BYTES);
    expect(opened.chunkCount).toBe(3);
    expect(reassemble(svc, opened.streamId, opened.chunkCount)).toEqual(bytes);
    // 重复拉同一片（断点/重试）幂等
    expect(svc.chunk(opened.streamId, 1)).toEqual(svc.chunk(opened.streamId, 1));
    expect(() => svc.chunk(opened.streamId, 3)).toThrow(/越界/);
    expect(() => svc.chunk('missing', 0)).toThrow(/不存在/);
    expect(svc.cancel(opened.streamId)).toEqual({ cancelled: true });
    expect(() => svc.chunk(opened.streamId, 0)).toThrow(/不存在/);
  });

  it('空响应 chunkCount=0；取消返回 cancelled=false 幂等', async () => {
    const svc = new HttpStreamService(fakeProxy({ status: 304, contentType: 'text/plain', bodyB64: '' }));
    const opened = await svc.open({ method: 'GET', path: '/api/empty' });
    expect(opened.chunkCount).toBe(0);
    expect(opened.size).toBe(0);
    expect(svc.cancel(opened.streamId)).toEqual({ cancelled: true });
    expect(svc.cancel(opened.streamId)).toEqual({ cancelled: false });
  });

  it('Range 头原样透传给 proxy，contentRange/acceptRanges 透传回结果', async () => {
    const capture = vi.fn();
    const svc = new HttpStreamService(fakeProxy({
      status: 206, contentType: 'video/mp4', bodyB64: Buffer.from('abc').toString('base64url'),
      contentRange: 'bytes 100-102/1000', acceptRanges: 'bytes',
    }, capture));
    const opened = await svc.open({ method: 'GET', path: '/api/file', range: 'bytes=100-102' });
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({ range: 'bytes=100-102', supportsGzip: false }),
      { maxBytes: MAX_STREAM_BYTES },
    );
    expect(opened.status).toBe(206);
    expect(opened.contentRange).toBe('bytes 100-102/1000');
    expect(opened.acceptRanges).toBe('bytes');
    expect(svc.chunk(opened.streamId, 0).dataB64).toBe(Buffer.from('abc').toString('base64url'));
  });

  it('read/static 只接受 GET；write 允许 POST', async () => {
    const svc = new HttpStreamService(fakeProxy({ status: 200, contentType: 'text/plain', bodyB64: '' }));
    await expect(svc.open({ method: 'POST', path: '/api/x', kind: 'read' })).rejects.toThrow(/只接受 GET/);
    await expect(svc.open({ method: 'GET', path: '/x.js', kind: 'static' })).resolves.toMatchObject({ status: 200 });
    await expect(svc.open({ method: 'POST', path: '/api/x', kind: 'write' })).resolves.toMatchObject({ status: 200 });
  });

  it('TTL 过期会话被回收；并发上限淘汰最旧', async () => {
    let now = 1000;
    const svc = new HttpStreamService(fakeProxy({ status: 200, contentType: 'text/plain', bodyB64: '' }), () => now);
    const s1 = await svc.open({ method: 'GET', path: '/a' });
    now += STREAM_TTL_MS + 1;
    expect(() => svc.chunk(s1.streamId, 0)).toThrow(/过期/);
    for (let i = 0; i < 33; i++) await svc.open({ method: 'GET', path: `/a${i}` });
    expect(svc.activeCounts().streams).toBeLessThanOrEqual(32);
  });
});

describe('HttpStreamService：上传分片', () => {
  it('open → chunk（乱序）→ finish 组装投递；重复/缺片/超限拒绝', async () => {
    const capture = vi.fn();
    const svc = new HttpStreamService(fakeProxy({
      status: 201, contentType: 'application/json', bodyB64: Buffer.from('{"ok":true}').toString('base64url'),
    }, capture));
    const up = svc.uploadOpen({ method: 'POST', path: '/api/upload', contentType: 'application/octet-stream', size: 300 * 1024 });
    const bytes = bodyOf(300 * 1024);
    const c0 = bytes.subarray(0, STREAM_CHUNK_BYTES).toString('base64url');
    const c1 = bytes.subarray(STREAM_CHUNK_BYTES).toString('base64url');
    svc.uploadChunk(up.uploadId, 1, c1); // 乱序
    expect(() => svc.uploadChunk(up.uploadId, 1, c1)).toThrow(/重复/);
    svc.uploadChunk(up.uploadId, 0, c0);
    const res = await svc.uploadFinish(up.uploadId);
    expect(res.status).toBe(201);
    const forwarded = capture.mock.calls[0][0] as HttpBridgeParams;
    expect(forwarded.method).toBe('POST');
    expect(forwarded.path).toBe('/api/upload');
    expect(Buffer.from(forwarded.bodyB64!, 'base64url')).toEqual(bytes);
    // finish 后会话清理
    await expect(svc.uploadFinish(up.uploadId)).rejects.toThrow(/不存在/);
  });

  it('http/stream Mux 端点：分片 item 推送（首片带元数据/末片 done）+ 取消停止', async () => {
    const bytes = bodyOf(600 * 1024);
    const capture = vi.fn();
    const handler = createHttpStreamMuxHandler(fakeProxy({
      status: 206,
      contentType: 'application/octet-stream',
      bodyB64: bytes.toString('base64url'),
      contentRange: 'bytes 0-614399/614400',
      acceptRanges: 'bytes',
      cacheHeaders: { etag: '"x"' },
    }, capture));
    const items: Array<Record<string, unknown>> = [];
    await handler(
      { method: 'GET', path: '/api/big', range: 'bytes=0-614399', kind: 'read' },
      { item: (p) => { items.push(p as Record<string, unknown>); return true; }, aborted: false },
    );
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      index: 0, chunkCount: 3, done: false, status: 206,
      contentType: 'application/octet-stream', size: bytes.length,
      contentRange: 'bytes 0-614399/614400', acceptRanges: 'bytes',
      cacheHeaders: { etag: '"x"' },
    });
    expect(items[1]).not.toHaveProperty('status');
    expect(items[2]).toMatchObject({ index: 2, done: true });
    const rebuilt = Buffer.concat(items.map((it) => Buffer.from(String(it.dataB64), 'base64url')));
    expect(rebuilt).toEqual(bytes);
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', path: '/api/big', range: 'bytes=0-614399', supportsGzip: false }),
      { maxBytes: MAX_STREAM_BYTES },
    );
    // read/static 只接受 GET
    await expect(handler({ method: 'POST', path: '/api/x', kind: 'read' }, { item: () => true, aborted: false }))
      .rejects.toThrow(/只接受 GET/);
    // 取消后不再推送
    const cancelled: unknown[] = [];
    const handler2 = createHttpStreamMuxHandler(fakeProxy({
      status: 200, contentType: 'application/octet-stream', bodyB64: bytes.toString('base64url'),
    }));
    await handler2({ path: '/api/big' }, {
      item: (p) => { cancelled.push(p); return true; },
      get aborted() { return cancelled.length >= 1; },
    });
    expect(cancelled).toHaveLength(1);
  });

  it('缺片/大小不符/超限报错并清理；cancel 清理', async () => {
    const svc = new HttpStreamService(fakeProxy({ status: 200, contentType: 'text/plain', bodyB64: '' }));
    const up = svc.uploadOpen({ method: 'POST', path: '/api/u', size: 0 });
    svc.uploadChunk(up.uploadId, 0, Buffer.from('a').toString('base64url'));
    svc.uploadChunk(up.uploadId, 2, Buffer.from('c').toString('base64url'));
    await expect(svc.uploadFinish(up.uploadId)).rejects.toThrow(/缺少分片 1/);

    const up2 = svc.uploadOpen({ method: 'POST', path: '/api/u', size: 10 });
    svc.uploadChunk(up2.uploadId, 0, Buffer.from('a').toString('base64url'));
    await expect(svc.uploadFinish(up2.uploadId)).rejects.toThrow(/大小不符/);

    expect(() => svc.uploadOpen({ method: 'POST', path: '/api/u', size: MAX_STREAM_BYTES + 1 })).toThrow(/超过上限/);
    const up3 = svc.uploadOpen({ method: 'POST', path: '/api/u', size: 1 });
    expect(svc.uploadCancel(up3.uploadId)).toEqual({ cancelled: true });
    expect(svc.uploadCancel(up3.uploadId)).toEqual({ cancelled: false });
  });
});
