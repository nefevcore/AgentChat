// ============================================================
// ac-gc/src/media.ts —— 媒体附件收集器（纯 IO，零 cordis）
//
// 管辖的存储（数据根相对）：
//   · files/<bucket>/_tmp/**   上传 / read_image 快照 / computer 截图 /
//                              入站图快照（cr-2121 / cr-2123 起全是内容寻址
//                              或唯一命名的不可变副本）
//   · exports/inbound/**       旧入站图布局（按 channel/openid/msgId 分目录，
//                              cr-2123 前落盘的存量）
// 只回收**图片类**扩展名（png/jpg/jpeg/gif/webp/bmp——与 read_image / 入站图
// 白名单同口径）：引用事实源只认 attachments.ref，而 _tmp 里还有 Agent 当草稿区
// 写的脚本 / 笔记（.py/.cjs/.txt…）——它们被 timer / 记忆 / 后续 run 按路径
// 复用，账本里没有附件引用，按本收集器判会误删；非图片产物不归本收集器。
// 回收判据（三态）：引用在场（账本任一行 attachments.ref 指向它）→ 永不回收；
// 无引用且 mtime 在宽限期内 → 保留（落盘到账本行落地之间的在途窗口：上传先
// 落盘后发送、入站图先转存后投递）；无引用且过宽限期 → 删。
// 只碰这两类存储根之下的常规文件（符号链接 / 其他目录一律不动）；空目录
//（旧入站图分层目录）顺手收掉，存储根本身保留。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { collectAttachmentRefs } from './refs.ts';
import type { GcCollector, GcSweepContext, GcSweepResult } from './contract.ts';

/** 孤儿宽限期缺省 24h */
export const DEFAULT_GC_GRACE_MS = 24 * 60 * 60 * 1000;

/** 本收集器只回收的图片扩展名（与 read_image / 入站图白名单同口径） */
export const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);

function isDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 存储根清单：files/<bucket>/_tmp ∪ exports/inbound（缺席不列） */
export function mediaStoreDirs(dataRoot: string): string[] {
  const root = path.resolve(dataRoot);
  const out: string[] = [];
  const files = path.join(root, 'files');
  if (isDir(files)) {
    for (const bucket of fs.readdirSync(files, { withFileTypes: true })) {
      if (!bucket.isDirectory()) continue;
      const tmp = path.join(files, bucket.name, '_tmp');
      if (isDir(tmp)) out.push(tmp);
    }
  }
  const inbound = path.join(root, 'exports', 'inbound');
  if (isDir(inbound)) out.push(inbound);
  return out;
}

/** 常规文件递归枚举（符号链接 / 非常规项跳过——既不删也不跟） */
function* walkFiles(dir: string): Generator<string> {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) yield* walkFiles(full);
    else if (e.isFile()) yield full;
  }
}

/** 存储根之下的空目录自底向上收掉（存储根本身保留） */
function pruneEmptyDirs(root: string): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue;
    const full = path.join(root, e.name);
    pruneEmptyDirs(full);
    try {
      if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
    } catch { /* 非空 / 竞态 */ }
  }
}

export interface MediaSweepOptions {
  graceMs: number;
  now: number;
  dryRun: boolean;
  /** 调用方已扫好的引用集（缺省现扫） */
  refs?: Set<string>;
}

export interface MediaSweepReport extends GcSweepResult {
  /** 删除（dryRun = 将删除）的文件绝对路径 */
  removedFiles: string[];
}

export async function sweepMedia(dataRoot: string, opts: MediaSweepOptions): Promise<MediaSweepReport> {
  const root = path.resolve(dataRoot);
  const refs = opts.refs ?? (await collectAttachmentRefs(root)).refs;
  let removed = 0;
  let bytes = 0;
  let kept = 0;
  let scanned = 0;
  const removedFiles: string[] = [];
  for (const store of mediaStoreDirs(root)) {
    for (const file of walkFiles(store)) {
      if (!MEDIA_EXTENSIONS.has(path.extname(file).toLowerCase())) continue; // 非图片（草稿脚本 / 笔记）不归本收集器
      scanned += 1;
      let st: fs.Stats;
      try { st = fs.statSync(file); } catch { continue; }
      if (refs.has(path.resolve(file)) || opts.now - st.mtimeMs < opts.graceMs) {
        kept += 1;
        continue;
      }
      if (!opts.dryRun) {
        try { fs.unlinkSync(file); } catch { kept += 1; continue; }
      }
      removed += 1;
      bytes += st.size;
      removedFiles.push(file);
    }
    if (!opts.dryRun) pruneEmptyDirs(store);
  }
  return { removed, bytes, kept, scanned, removedFiles };
}

/** 注册面形态的媒体收集器 */
export function mediaCollector(opts: { graceMs?: number } = {}): GcCollector {
  const graceMs = opts.graceMs ?? DEFAULT_GC_GRACE_MS;
  return {
    name: 'media',
    description: 'files/*/_tmp 与 exports/inbound 孤儿媒体（账本无引用且过宽限期）',
    async sweep(ctx: GcSweepContext): Promise<GcSweepResult> {
      const { removedFiles: _removedFiles, ...report } = await sweepMedia(ctx.dataRoot, {
        graceMs, now: ctx.now, dryRun: ctx.dryRun,
      });
      return report;
    },
  };
}
