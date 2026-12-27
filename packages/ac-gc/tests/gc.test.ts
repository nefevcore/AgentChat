// ============================================================
// ac-gc/tests/gc.test.ts —— GC 底座行为锁
//   · 引用扫描：messages / inject / inbox 信封 / 归档 gz / 重定向真身，相对与绝对 ref 归一
//   · 媒体回收三态：引用在场永不回收 / 宽限期内保留 / 过期孤儿删除；只碰两类存储根
//   · 底座：注册面（撞名 / 撤登记）、逐收集器错误隔离、gc/ran、boot 延迟首轮
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Context, type Fiber } from '@agentchat/cordis';
import { collectAttachmentRefs, ledgerFilesOf } from '../src/refs.ts';
import { mediaCollector, sweepMedia } from '../src/media.ts';
import { GcService } from '../src/service.ts';
import type { GcCollector, GcRunReport } from '../src/contract.ts';

const ROOT = path.join('sandbox', 'test-gc-' + process.pid);
const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function write(rel: string, data: string | Buffer, ageMs?: number): string {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (ageMs !== undefined) {
    const at = new Date(NOW - ageMs);
    fs.utimesSync(file, at, at);
  }
  return file;
}
const old = (rel: string, data: string | Buffer = 'x'): string => write(rel, data, 48 * HOUR);
const fresh = (rel: string, data: string | Buffer = 'x'): string => write(rel, data, 1 * HOUR);
const exists = (rel: string): boolean => fs.existsSync(path.join(ROOT, rel));

/** 固定夹具：四路引用 + 三类孤儿 + 两类不该碰的目录 */
function fixture(): void {
  fs.mkdirSync(ROOT, { recursive: true });
  // 被引用：相对 ref（message 行）/ 绝对 ref（inject 行）
  old('files/a1/_tmp/ref-relative.png');
  old('files/shared/_tmp/ref-abs.png');
  const absRef = path.resolve(ROOT, 'files/shared/_tmp/ref-abs.png'); // 绝对 ref（上传 absPath / 旧入站图形态）
  write('agents/a1/sessions/c1/messages.jsonl', [
    JSON.stringify({ type: 'message', role: 'user', content: '看图', attachments: [{ kind: 'image', ref: 'files/a1/_tmp/ref-relative.png' }] }),
    JSON.stringify({ type: 'step/reasoning', text: 'no attachments here' }),
    JSON.stringify({ type: 'inject', content: '已注入图片', attachments: [{ kind: 'image', ref: absRef, filename: 'ref-abs.png' }] }),
    JSON.stringify({ type: 'message', role: 'user', content: '外链', attachments: [{ kind: 'image', ref: 'https://cdn.example/x.png' }] }),
  ].join('\n'));
  // 被引用：归档段（gz）
  old('files/a1/_tmp/ref-archive.png');
  old('exports/inbound/qq/u1/m1/0.png');
  write('agents/a1/sessions/c1/archive/history_1.jsonl.gz', zlib.gzipSync(JSON.stringify({
    type: 'message', role: 'user', content: '历史', attachments: [
      { kind: 'image', ref: 'files/a1/_tmp/ref-archive.png' },
      { kind: 'image', ref: path.resolve(ROOT, 'exports/inbound/qq/u1/m1/0.png') },
    ],
  }) + '\n'));
  // 被引用：Agent 终稿按 Markdown 图片语法内嵌展示（无 attachments 行——脚本生成后内嵌的图）
  old('files/a1/_tmp/embedded.png');
  old('files/a1/_tmp/embedded-abs.png');
  write('agents/a1/sessions/c1/messages.jsonl', [
    JSON.stringify({ type: 'message', role: 'user', content: '看图', attachments: [{ kind: 'image', ref: 'files/a1/_tmp/ref-relative.png' }] }),
    JSON.stringify({ type: 'step/reasoning', text: 'no attachments here' }),
    JSON.stringify({ type: 'inject', content: '已注入图片', attachments: [{ kind: 'image', ref: absRef, filename: 'ref-abs.png' }] }),
    JSON.stringify({ type: 'message', role: 'user', content: '外链', attachments: [{ kind: 'image', ref: 'https://cdn.example/x.png' }] }),
    JSON.stringify({ type: 'message', role: 'agent', content: '对比图：![相对](files/a1/_tmp/embedded.png) 与 ![绝对](' + path.resolve(ROOT, 'files/a1/_tmp/embedded-abs.png') + ')，外链 ![x](https://cdn.example/y.png)' }),
  ].join('\n'));
  // 被引用：inbox durable 信封（payload.attachments 嵌套）
  old('files/shared/_tmp/ref-inbox.png');
  write('agents/user/sessions/c1/inbox/send-1.json', JSON.stringify({ requestId: 'send-1', payload: { attachments: [{ kind: 'image', ref: 'files/shared/_tmp/ref-inbox.png' }] } }));
  // 被引用：重定向真身（不在 agents/ 下）
  old('files/a1/_tmp/ref-redirect.png');
  write('reception/c2/messages.jsonl', JSON.stringify({ type: 'message', role: 'user', content: '判定', attachments: [{ kind: 'image', ref: 'files/a1/_tmp/ref-redirect.png' }] }) + '\n');
  write('meta/session-redirects.json', JSON.stringify({ c2: { session: 'reception/c2' } }));
  // 孤儿：过期 → 删；新鲜 → 宽限保留
  old('files/a1/_tmp/orphan.png');
  old('exports/inbound/qq/u1/m2/9.png', 'orphan');
  fresh('files/a1/_tmp/fresh-orphan.png');
  // 不该碰：_tmp 之外 / exports 其他子树 / _tmp 里的非图片草稿（Agent 当草稿区写的脚本，无附件引用）
  old('files/a1/notes.txt', 'keep');
  old('exports/fs/view/x.txt', 'keep');
  old('files/a1/_tmp/scratch.py', 'print(1)');
  old('files/a1/_tmp/notes.md', 'keep');
}

beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fixture(); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('引用扫描（refs.ts）', () => {
  it('ledgerFilesOf：messages / inbox 信封 / 归档段 / 重定向真身；越出数据根的目录不扫', () => {
    const files = ledgerFilesOf(ROOT).map((f) => path.relative(ROOT, f).replace(/\\/g, '/')).sort();
    expect(files).toEqual([
      'agents/a1/sessions/c1/archive/history_1.jsonl.gz',
      'agents/a1/sessions/c1/messages.jsonl',
      'agents/user/sessions/c1/inbox/send-1.json',
      'reception/c2/messages.jsonl',
    ]);
    fs.writeFileSync(path.join(ROOT, 'meta/session-redirects.json'), JSON.stringify({ c3: { session: path.join(ROOT, '..', 'outside') } }));
    expect(ledgerFilesOf(ROOT).some((f) => f.includes('outside'))).toBe(false);
  });

  it('collectAttachmentRefs：相对 / 绝对 ref 归一为绝对路径，嵌套 payload 与 gz 行通吃，URL 原样', async () => {
    const scan = await collectAttachmentRefs(ROOT);
    const rel = (p: string): string => path.relative(ROOT, p).replace(/\\/g, '/');
    const local = [...scan.refs].filter((r) => !r.startsWith('http')).map(rel).sort();
    expect(local).toEqual([
      'exports/inbound/qq/u1/m1/0.png',
      'files/a1/_tmp/embedded-abs.png', // Markdown 图片语法（绝对路径）
      'files/a1/_tmp/embedded.png', // Markdown 图片语法（数据根相对）
      'files/a1/_tmp/ref-archive.png',
      'files/a1/_tmp/ref-redirect.png',
      'files/a1/_tmp/ref-relative.png',
      'files/shared/_tmp/ref-abs.png',
      'files/shared/_tmp/ref-inbox.png',
    ]);
    expect(scan.refs.has('https://cdn.example/x.png')).toBe(true);
    expect(scan.refs.has('https://cdn.example/y.png')).toBe(true); // Markdown 外链同样原样
    expect(scan.files).toBe(4);
  });
});

describe('媒体回收（media.ts）', () => {
  it('dryRun：只报告过期孤儿，不删任何文件', async () => {
    const r = await sweepMedia(ROOT, { graceMs: 24 * HOUR, now: NOW, dryRun: true });
    const rel = r.removedFiles.map((f) => path.relative(ROOT, f).replace(/\\/g, '/')).sort();
    expect(rel).toEqual(['exports/inbound/qq/u1/m2/9.png', 'files/a1/_tmp/orphan.png']);
    expect(exists('files/a1/_tmp/orphan.png')).toBe(true);
    expect(exists('exports/inbound/qq/u1/m2/9.png')).toBe(true);
  });

  it('live：删过期孤儿、保留引用在场与宽限期内、收掉旧入站空目录、不碰 _tmp 之外', async () => {
    const r = await sweepMedia(ROOT, { graceMs: 24 * HOUR, now: NOW, dryRun: false });
    expect(r.removed).toBe(2);
    expect(r.bytes).toBe(1 + 'orphan'.length);
    expect(r.kept).toBe(9); // 6 张附件引用 + 2 张 Markdown 内嵌 + 1 张宽限期内
    expect(exists('files/a1/_tmp/orphan.png')).toBe(false);
    expect(exists('exports/inbound/qq/u1/m2')).toBe(false); // 空目录收掉
    expect(exists('exports/inbound/qq/u1/m1/0.png')).toBe(true); // 引用在场
    expect(exists('files/a1/_tmp/ref-relative.png')).toBe(true);
    expect(exists('files/shared/_tmp/ref-abs.png')).toBe(true);
    expect(exists('files/a1/_tmp/ref-archive.png')).toBe(true);
    expect(exists('files/shared/_tmp/ref-inbox.png')).toBe(true);
    expect(exists('files/a1/_tmp/ref-redirect.png')).toBe(true);
    expect(exists('files/a1/_tmp/embedded.png')).toBe(true); // Markdown 内嵌引用在场
    expect(exists('files/a1/_tmp/embedded-abs.png')).toBe(true);
    expect(exists('files/a1/_tmp/fresh-orphan.png')).toBe(true);
    expect(exists('files/a1/_tmp')).toBe(true); // 存储根本身保留
    expect(exists('files/a1/notes.txt')).toBe(true);
    expect(exists('exports/fs/view/x.txt')).toBe(true);
    expect(exists('files/a1/_tmp/scratch.py')).toBe(true); // 非图片不归本收集器
    expect(exists('files/a1/_tmp/notes.md')).toBe(true);
  });

  it('宽限期 0：新鲜孤儿也回收；收集器形态报告同口径', async () => {
    const r = await mediaCollector({ graceMs: 0 }).sweep({ dataRoot: ROOT, dryRun: true, now: NOW });
    expect(r.removed).toBe(3);
    expect(r.kept).toBe(8); // 8 张被引用（附件 + Markdown）
  });
});

describe('底座（service.ts）', () => {
  async function boot(options: Record<string, unknown> = {}): Promise<{ ctx: Context; svc: GcService; fibers: Fiber[]; frames: GcRunReport[] }> {
    const ctx = new Context();
    const frames: GcRunReport[] = [];
    ctx.on('gc/ran', (r: GcRunReport) => { frames.push(r); });
    const fiber = ctx.plugin(class extends GcService { constructor(c: Context) { super(c, { dataRoot: ROOT, now: () => NOW, ...options } as never); } });
    await fiber;
    return { ctx, svc: ctx.get('gc') as GcService, fibers: [fiber], frames };
  }

  it('注册面：内置 media 在册；撞名 fail-loud；disposer / fiber 卸载撤登记', async () => {
    const { ctx, svc, fibers } = await boot({ intervalMs: 0 });
    expect(svc.listCollectors()).toEqual(['media']);
    expect(() => svc.register(mediaCollector())).toThrow(/已登记/);
    const probe: GcCollector = { name: 'probe', sweep: () => ({ removed: 0, bytes: 0 }) };
    const dispose = svc.register(probe);
    expect(svc.listCollectors()).toContain('probe');
    // 经独立 fiber 登记：该 fiber 卸载即撤登记
    const owner = ctx.plugin((c: Context) => { c.get('gc')!.register({ name: 'owned', sweep: () => ({ removed: 0, bytes: 0 }) }); });
    await owner;
    expect(svc.listCollectors()).toContain('owned');
    await owner.dispose();
    expect(svc.listCollectors()).not.toContain('owned');
    dispose();
    expect(svc.listCollectors()).not.toContain('probe');
    for (const f of fibers) await f.dispose();
  });

  it('runAll：逐收集器错误隔离 + dryRun 不删 + gc/ran 载荷', async () => {
    const { svc, frames, fibers } = await boot({ intervalMs: 0 });
    svc.register({ name: 'boom', sweep: () => { throw new Error('disk on fire'); } });
    const r = await svc.runAll({ dryRun: true });
    const byName = Object.fromEntries(r.collectors.map((c) => [c.name, c]));
    expect(byName.media.ok).toBe(true);
    expect(byName.media.removed).toBe(2);
    expect(byName.boom.ok).toBe(false);
    expect(byName.boom.error).toContain('disk on fire');
    expect(r.dryRun).toBe(true);
    expect(frames).toHaveLength(1);
    expect(exists('files/a1/_tmp/orphan.png')).toBe(true);
    expect(svc.report()).toBe(r);
    for (const f of fibers) await f.dispose();
  });

  it('调度：bootDelayMs 首轮自动跑、intervalMs ≤0 不调度', async () => {
    const { svc, frames, fibers } = await boot({ intervalMs: 0, bootDelayMs: 0 });
    // intervalMs ≤0 = 不调度（即便 bootDelayMs=0）——等两拍仍无轮次
    await new Promise((r) => setTimeout(r, 30));
    expect(svc.report()).toBeNull();
    for (const f of fibers) await f.dispose();
    const second = await boot({ intervalMs: 60_000, bootDelayMs: 5 });
    const deadline = Date.now() + 2_000;
    while (second.svc.report() === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(second.svc.report()?.dryRun).toBe(false);
    expect(second.frames.length).toBeGreaterThanOrEqual(1);
    expect(exists('files/a1/_tmp/orphan.png')).toBe(false); // 真删
    for (const f of second.fibers) await f.dispose();
  });
});
