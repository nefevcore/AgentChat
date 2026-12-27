// ============================================================
// ac-gc/src/refs.ts —— 账本附件引用扫描（纯 IO，零 cordis）
//
// 「谁还在用这张图」的唯一事实源 = 账本行：attachments[].ref 出现在
//   · agents/<agent>/sessions/<uuid>/messages.jsonl（user / agent 域发言行、
//     inject 行、context / event 行——上传 / read_image / computer 截图 /
//     入站多模态直挂全在此）；
//   · 同目录 inbox/*.json（durable 信封——落盘到消费点之间的在途附件）；
//   · 同目录 archive/history_*.jsonl(.gz)（压缩段——历史仍可回读即仍需图）；
//   · 重定向表（meta/session-redirects.json）指向的真身 / 通信账目录
//    （reception 判定会话不在 agents/ 下——按表并入；越出数据根的目录不扫）。
// 判定保守：读失败 / 解析失败的文件跳过（少删不错删）。ref 归一 = 数据根
// 相对 → 绝对；http(s) 等非路径引用原样保留（永远匹配不到本地文件 = 恒
// 不构成引用）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { sessionRedirectTable } from 'ac-ledger-core';

const ATTACHMENT_KINDS: ReadonlySet<string> = new Set(['image', 'video', 'file']);
/** 行内快筛：attachments 键不在场的行不必 JSON.parse（绝大多数行） */
const MARKER = '"attachments"';
/** 行内快筛：Markdown 图片语法 `![alt](url)`——Agent 终稿按图片内嵌展示规则（cr-2036）
 *  引用数据根图片时，UI 渲染的就是这个路径；脚本生成后经 Markdown 展示的图没有
 *  attachments 行，只在这里被引用。 */
const MD_IMAGE_MARKER = '](';
const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?/g;

export interface MediaRefScan {
  /** 归一后的绝对路径（或非路径引用原文） */
  refs: Set<string>;
  files: number;
  lines: number;
}

function isDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function listDirs(p: string): string[] {
  try {
    return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name));
  } catch { return []; }
}

/** 单会话目录内的账本文件（messages / inbox 信封 / 归档段） */
function pushSessionLedger(out: string[], dir: string): void {
  const messages = path.join(dir, 'messages.jsonl');
  if (fs.existsSync(messages)) out.push(messages);
  const inbox = path.join(dir, 'inbox');
  if (isDir(inbox)) {
    for (const f of fs.readdirSync(inbox)) if (f.endsWith('.json')) out.push(path.join(inbox, f));
  }
  const archive = path.join(dir, 'archive');
  if (isDir(archive)) {
    for (const f of fs.readdirSync(archive)) {
      if (f.endsWith('.jsonl') || f.endsWith('.jsonl.gz') || f.endsWith('.json')) out.push(path.join(archive, f));
    }
  }
}

/** 数据根内一切可能携带 attachments 的账本文件（去重；越界目录不扫） */
export function ledgerFilesOf(dataRoot: string): string[] {
  const root = path.resolve(dataRoot);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string): void => {
    const abs = path.resolve(dir);
    const rel = path.relative(root, abs);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return; // 越出数据根
    if (seen.has(abs)) return;
    seen.add(abs);
    pushSessionLedger(out, abs);
  };
  const agents = path.join(root, 'agents');
  for (const agentDir of listDirs(agents)) {
    for (const sessionDir of listDirs(path.join(agentDir, 'sessions'))) add(sessionDir);
  }
  for (const dirs of sessionRedirectTable(root).values()) {
    if (dirs.session !== undefined) add(dirs.session);
    if (dirs.delegation !== undefined) add(dirs.delegation);
  }
  return out;
}

/** Windows 盘符路径（C:\…）不是 URL scheme */
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** ref 归一：数据根相对 → 绝对；绝对路径原样 resolve；非路径引用（http(s) 等）原样 */
export function normalizeRef(ref: string, dataRoot: string): string {
  if (URL_SCHEME_RE.test(ref) && !WINDOWS_DRIVE_RE.test(ref)) return ref;
  return path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(dataRoot, ref);
}

/** Markdown 图片语法里的路径引用（数据根相对 / 绝对；http(s) 原样——不构成对本地文件的引用） */
export function collectMarkdownImageRefs(text: string, dataRoot: string, out: Set<string>): void {
  for (const m of text.matchAll(MD_IMAGE_RE)) out.add(normalizeRef(m[1]!, dataRoot));
}

/** 递归收集 JSON 里一切附件形状（kind ∈ image|video|file 且 ref 为串）——行顶层 / payload 嵌套通吃 */
export function collectRefs(value: unknown, dataRoot: string, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectRefs(v, dataRoot, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const o = value as Record<string, unknown>;
  if (typeof o.kind === 'string' && ATTACHMENT_KINDS.has(o.kind) && typeof o.ref === 'string') {
    out.add(normalizeRef(o.ref, dataRoot));
  }
  for (const v of Object.values(o)) collectRefs(v, dataRoot, out);
}

/** 逐行读（gz 自动解压；坏流 / 中断 → 抛给调用方跳文件） */
async function* linesOf(file: string): AsyncGenerator<string> {
  const source = file.endsWith('.gz')
    ? fs.createReadStream(file).pipe(createGunzip())
    : fs.createReadStream(file, { encoding: 'utf8' });
  const rl = createInterface({ input: source, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

/** 全量扫描：返回引用集 + 扫描统计 */
export async function collectAttachmentRefs(dataRoot: string): Promise<MediaRefScan> {
  const root = path.resolve(dataRoot);
  const refs = new Set<string>();
  let files = 0;
  let lines = 0;
  for (const file of ledgerFilesOf(root)) {
    files += 1;
    try {
      if (file.endsWith('.json')) {
        // inbox 信封 / 归档 JSON：单文档整体解析（正文里的 Markdown 图片同扫）
        const raw = fs.readFileSync(file, 'utf8');
        collectRefs(JSON.parse(raw), root, refs);
        if (raw.includes(MD_IMAGE_MARKER)) collectMarkdownImageRefs(raw, root, refs);
        lines += 1;
        continue;
      }
      for await (const line of linesOf(file)) {
        lines += 1;
        const hasAttachments = line.includes(MARKER);
        const hasMdImage = line.includes(MD_IMAGE_MARKER);
        if (!hasAttachments && !hasMdImage) continue;
        if (hasMdImage) collectMarkdownImageRefs(line, root, refs);
        if (!hasAttachments) continue;
        let obj: unknown;
        try { obj = JSON.parse(line); } catch { continue; } // 坏行：不构成引用（保守 = 少删）
        collectRefs(obj, root, refs);
      }
    } catch {
      // 读失败（竞态删除 / 权限 / 坏 gz）：该文件本轮不扫——少删不错删
    }
  }
  return { refs, files, lines };
}
