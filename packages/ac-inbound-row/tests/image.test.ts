// ============================================================
// image.ts 单测（cr-1406 P4）：图片转存——成功/失败/超限/无图
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { saveImage, saveImagesIntoText } from '../src/image.ts';

const ROOT = path.join('sandbox', 'test-inbound-image-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); vi.unstubAllGlobals(); });

describe('saveImage', () => {
  it('下载成功 → 落盘（扩展名按 mime）', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }));
    const r = await saveImage({ kind: 'image', url: 'https://x/a', mime: 'image/png' }, path.join(ROOT, 'd'), 0);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.path.endsWith('0.png')).toBe(true);
      expect(fs.readFileSync(r.path).byteLength).toBe(3);
    }
  });

  it('HTTP 失败 → FailedImage（不抛）', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 403 }));
    const r = await saveImage({ kind: 'image', url: 'https://x/a' }, path.join(ROOT, 'd'), 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('403');
  });

  it('fetch 抛错 → FailedImage', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('net down'); });
    const r = await saveImage({ kind: 'image', url: 'https://x/a' }, path.join(ROOT, 'd'), 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('net down');
  });
});

describe('saveImagesIntoText', () => {
  it('无图 → 空注记', async () => {
    const r = await saveImagesIntoText([{ kind: 'file', url: 'https://x/f' }], path.join(ROOT, 'd'));
    expect(r).toEqual({ text: '', paths: [], images: [] });
  });

  it('多图 → 附注含完整本地路径 + 多模态引用（mime）；失败项带原因', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => { n += 1; return n === 1 ? { ok: true, arrayBuffer: async () => new Uint8Array([9]).buffer } : { ok: false, status: 500 }; });
    const r = await saveImagesIntoText([
      { kind: 'image', url: 'https://x/1', mime: 'image/jpeg' },
      { kind: 'image', url: 'https://x/2' },
    ], path.join(ROOT, 'd'));
    expect(r.paths).toHaveLength(1);
    // cr-1460：正文不再宣称「用 read_image 读」（exports 属持久化域读写双禁，
    // 判定者即便有 read_image 也读不到——提示与实际能力必须一致）
    expect(r.text).not.toContain('read_image');
    expect(r.text).toContain('0.jpg');
    expect(r.text).toContain('image/jpeg');
    expect(r.text).toContain('下载失败');
    // 多模态引用：绝对路径 + MIME（调用方挂 payload.attachments）
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.ref).toBe(r.paths[0]);
    expect(r.images[0]!.mime).toBe('image/jpeg');
  });
});
