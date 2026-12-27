// ============================================================
// image.ts 单测：入站图转存——内容寻址快照 / 失败 / 超限 / 无图 / 幂等（cr-2123）
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { bucketOf, saveImage, saveImagesIntoText } from '../src/image.ts';

const ROOT = path.join('sandbox', 'test-inbound-image-' + process.pid);
/** 快照落位 = 判定者 Agent 桶 */
const STORE = { dataRoot: ROOT, bucket: 'judge' };
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); vi.unstubAllGlobals(); });

const stubBytes = (bytes: number[]): void => {
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer }));
};

describe('saveImage', () => {
  it('下载成功 → files/<判定者>/_tmp/<sha1-12>.<ext>（数据根相对 ref + 本机绝对路径，扩展名按 mime）', async () => {
    stubBytes([1, 2, 3]);
    const r = await saveImage({ kind: 'image', url: 'https://x/a', mime: 'image/png' }, STORE);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.ref).toMatch(/^files\/judge\/_tmp\/[0-9a-f]{12}\.png$/);
      expect(r.path).toBe(path.resolve(ROOT, r.ref));
      expect(fs.readFileSync(r.path).byteLength).toBe(3);
      expect(r.mime).toBe('image/png');
    }
  });

  it('同内容幂等（已存在即跳过）；桶名守卫：无身份 / 含路径组件 → shared', async () => {
    stubBytes([7, 7, 7]);
    const a = await saveImage({ kind: 'image', url: 'https://x/a', mime: 'image/png' }, STORE);
    const again = await saveImage({ kind: 'image', url: 'https://x/a', mime: 'image/png' }, STORE);
    const evil = await saveImage({ kind: 'image', url: 'https://x/a', mime: 'image/png' }, { dataRoot: ROOT, bucket: '../../etc' });
    expect(a.ok && again.ok && evil.ok).toBe(true);
    if (a.ok && again.ok && evil.ok) {
      expect(again.ref).toBe(a.ref); // 同内容同名
      expect(evil.ref.startsWith('files/shared/_tmp/')).toBe(true); // 穿越段不进路径
      expect(path.basename(evil.ref)).toBe(path.basename(a.ref));
      expect(fs.existsSync(path.join(ROOT, '../../etc'))).toBe(false);
    }
    expect(bucketOf(undefined)).toBe('shared');
    expect(bucketOf('a~b')).toBe('shared'); // 会话键形不是 Agent id
    expect(bucketOf('neko')).toBe('neko');
  });

  it('HTTP 失败 → FailedImage（不抛）', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 403 }));
    const r = await saveImage({ kind: 'image', url: 'https://x/a' }, STORE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('403');
  });

  it('fetch 抛错 → FailedImage', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('net down'); });
    const r = await saveImage({ kind: 'image', url: 'https://x/a' }, STORE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('net down');
  });
});

describe('saveImagesIntoText', () => {
  it('无图 → 空注记', async () => {
    const r = await saveImagesIntoText([{ kind: 'file', url: 'https://x/f' }], STORE);
    expect(r).toEqual({ text: '', paths: [], images: [] });
  });

  it('多图 → 附注含本机路径 + 多模态引用（数据根相对 ref，与 path 同文件；mime）；失败项带原因', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => { n += 1; return n === 1 ? { ok: true, arrayBuffer: async () => new Uint8Array([9]).buffer } : { ok: false, status: 500 }; });
    const r = await saveImagesIntoText([
      { kind: 'image', url: 'https://x/1.jpg', mime: 'image/jpeg' },
      { kind: 'image', url: 'https://x/2' },
    ], STORE);
    expect(r.paths).toHaveLength(1);
    // 正文不得宣称「用 read_image 读」（直挂多模态是主路径——提示与实际能力一致）
    expect(r.text).not.toContain('read_image');
    expect(r.images).toHaveLength(1);
    const img = r.images[0]!;
    expect(img.ref).toMatch(/^files\/judge\/_tmp\/[0-9a-f]{12}\.jpg$/);
    expect(img.mime).toBe('image/jpeg');
    expect(path.resolve(ROOT, img.ref)).toBe(r.paths[0]); // 引用与附注路径同一文件
    expect(r.text).toContain(path.basename(img.ref));
    expect(r.text).toContain('image/jpeg');
    expect(r.text).toContain('下载失败');
  });
});
