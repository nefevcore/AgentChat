// ============================================================
// ac-wire-mux/tests/chunk.test.ts —— 大载荷分片 / Range / 流式 / 取消
// （cr-2153）纯工具测试。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import {
  bytesToBase64Url, base64UrlToBytes, encodeChunks, ChunkAssembler,
  parseRangeHeader, formatRangeHeader, planResume, pullChunkedStream,
} from '../src/index.ts';

describe('base64url 与分片', () => {
  it('编解码往返（各模 3 长度）', () => {
    for (const len of [0, 1, 2, 3, 4, 5, 255, 1000]) {
      const bytes = new Uint8Array(len).map((_, i) => (i * 31 + 7) & 255);
      expect(base64UrlToBytes(bytesToBase64Url(bytes))).toEqual(bytes);
    }
    expect(base64UrlToBytes('')).toEqual(new Uint8Array(0));
    expect(() => base64UrlToBytes('a+b/')).toThrow();
  });

  it('encodeChunks + ChunkAssembler 往返；缺片/重复/越界判定', () => {
    const data = new Uint8Array(10_000).map((_, i) => i % 251);
    const chunks = encodeChunks(data, 4096);
    expect(chunks).toHaveLength(3);
    const asm = new ChunkAssembler(chunks.length);
    chunks.forEach((c, i) => asm.push(i, c));
    expect(asm.complete).toBe(true);
    expect(asm.assemble()).toEqual(data);
    expect(asm.progress).toEqual({ received: 3, total: 3 });
    expect(() => asm.push(0, chunks[0])).toThrow(/duplicate/);
    expect(() => asm.push(5, chunks[0])).toThrow(/out of range/);
    const partial = new ChunkAssembler(2);
    partial.push(0, chunks[0]);
    expect(() => partial.assemble()).toThrow(/missing/);
  });

  it('超限 chunkSize 钳制到 MAX_CHUNK_BYTES', () => {
    const data = new Uint8Array(1024 * 1024 + 10);
    const chunks = encodeChunks(data, 10 * 1024 * 1024);
    expect(chunks).toHaveLength(2);
  });
});

describe('Range 与断点续传规划', () => {
  it('parseRangeHeader / formatRangeHeader', () => {
    expect(parseRangeHeader('bytes=10-20')).toEqual({ start: 10, end: 20 });
    expect(parseRangeHeader('bytes=100-')).toEqual({ start: 100 });
    expect(parseRangeHeader('bytes=-50')).toEqual({ start: -50 });
    expect(parseRangeHeader('items=1-2')).toBeNull();
    expect(parseRangeHeader('bytes=20-10')).toBeNull();
    expect(formatRangeHeader({ start: 10, end: 20 })).toBe('bytes=10-20');
    expect(formatRangeHeader({ start: 10 })).toBe('bytes=10-');
  });

  it('planResume：已有字节发 Range；满额 complete', () => {
    expect(planResume(0, 100)).toEqual({ complete: false, headers: {}, range: null });
    expect(planResume(40, 100)).toEqual({
      complete: false,
      headers: { Range: 'bytes=40-' },
      range: { start: 40 },
    });
    expect(planResume(100, 100)).toMatchObject({ complete: true, range: null });
    expect(planResume(120, 100)).toMatchObject({ complete: true });
  });
});

describe('pullChunkedStream：逐片拉取 + 取消清理 + 重试', () => {
  const data = new Uint8Array(9000).map((_, i) => i % 253);
  const chunks = encodeChunks(data, 4096);

  it('成功组装并报告进度', async () => {
    const progress: Array<{ received: number; total: number }> = [];
    const cancel = vi.fn(async () => {});
    const out = await pullChunkedStream({
      open: async () => ({ streamId: 'st1', size: data.length, chunkCount: chunks.length }),
      pull: async (_sid, index) => ({ dataB64: chunks[index], done: index === chunks.length - 1 }),
      cancel,
      onProgress: (p) => progress.push(p),
    });
    expect(out).toEqual(data);
    expect(progress.map((p) => p.received)).toEqual([1, 2, 3]);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('单片失败按重试次数重试；最终失败调 cancel 清理并抛错', async () => {
    let attempts = 0;
    const cancel = vi.fn(async () => {});
    const out = await pullChunkedStream({
      open: async () => ({ streamId: 'st2', size: data.length, chunkCount: chunks.length }),
      pull: async (_sid, index) => {
        if (index === 1 && attempts++ < 1) throw new Error('transient');
        return { dataB64: chunks[index] };
      },
      cancel,
      retriesPerChunk: 1,
    });
    expect(out).toEqual(data);
    const cancel2 = vi.fn(async () => {});
    await expect(pullChunkedStream({
      open: async () => ({ streamId: 'st3', size: data.length, chunkCount: chunks.length }),
      pull: async () => { throw new Error('boom'); },
      cancel: cancel2,
      retriesPerChunk: 0,
    })).rejects.toThrow('boom');
    expect(cancel2).toHaveBeenCalledWith('st3');
  });

  it('取消标记触发 cancel 并中止', async () => {
    const cancel = vi.fn(async () => {});
    let n = 0;
    await expect(pullChunkedStream({
      open: async () => ({ streamId: 'st4', size: data.length, chunkCount: chunks.length }),
      pull: async (_sid, index) => ({ dataB64: chunks[index] }),
      cancel,
      isCancelled: () => ++n > 2,
    })).rejects.toThrow('cancelled');
    expect(cancel).toHaveBeenCalledWith('st4');
  });

  it('总大小不符 → 抛错并清理', async () => {
    const cancel = vi.fn(async () => {});
    await expect(pullChunkedStream({
      open: async () => ({ streamId: 'st5', size: 99999, chunkCount: chunks.length }),
      pull: async (_sid, index) => ({ dataB64: chunks[index] }),
      cancel,
    })).rejects.toThrow(/size mismatch/);
    expect(cancel).toHaveBeenCalledWith('st5');
  });
});
