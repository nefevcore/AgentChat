// ============================================================
// ac-glob-core/src/path-hint.ts —— 「路径不存在」纠偏提示（cr-1564 / ISSUE-46）
//
// 裸文案「路径不存在: <p>」不含纠偏信息，模型只能逐个试（12-01 单 run 放大
// 46 例；基线 25~30 例/日）。本模块把纠偏信息收成一条纯函数，供 read / grep /
// glob / edit 的 ENOENT 分支共用（单源，文案不随工具漂移）：
//   ① 最近存在的祖先 + 缺失段——模型由此知道路径按哪个锚点解析、从哪一段开始错；
//   ② 祖先下与首缺失段近似的条目（大小写 / 前缀 / 编辑距离 ≤2）——旧包名形态
//      （ac-session → ac-session-core）一条信息收敛；无近似时给目录样本；
//   ③ 末段同名在祖先子树内的命中（有界深度 + 扫描上限）——目录放错层级形态
//      （<dataRoot>/workspace/.runtime/logs → 同名 logs 在 .runtime/ 下）；
//   ④ 同一输入沿锚点父链换基准可解析（≤3 级）——数据根相对路径（files/shared/x）
//      被当成锚点相对的形态；
//   ⑤ 盘符后无分隔符（C:xxx）——JS 字符串字面量吃掉反斜杠的指纹（ISSUE-42 同款）。
// 全部是建议而非改写；黑名单条目不外显（isDenied 过滤；祖先自身被拒则不列
// 条目、不搜子树）。零 cordis 依赖。
// ============================================================
import { readdir, stat } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import * as path from 'node:path';
import { SKIP_DIRS, toPosix } from './walk.ts';

export interface PathHintOptions {
  /** 路径解析锚点（sandbox.workdir）：祖先不可得时告知解析基准；换基准尝试沿其父链上溯 */
  anchor: string;
  /** 黑名单判定（被拒条目不外显、被拒目录不进子树；缺省不过滤） */
  isDenied?: (abs: string) => boolean;
}

/** 祖先下近似条目展示上限 / 无近似时目录样本上限 */
const NEAR_ENTRIES_MAX = 5;
const LISTING_MAX = 8;
/** 末段同名搜索：命中上限 / 深度上限（祖先下 1 级起算）/ 扫描条目上限（防大数据根拖慢错误路径） */
const SAME_NAME_HITS_MAX = 3;
const SAME_NAME_MAX_DEPTH = 4;
const SAME_NAME_SCAN_MAX = 3000;
/** 换基准上溯级数上限（锚点父链） */
const REBASE_MAX_UP = 3;

/** 盘符后无分隔符：Windows 反斜杠路径写进 JS 字符串字面量、反斜杠被转义吃掉的指纹 */
const DRIVE_RELATIVE_RE = /^[A-Za-z]:[^\\/]/;

/**
 * 「路径不存在」的纠偏提示行（不含首行——首行措辞归各工具：路径不存在 / 文件不存在）。
 * abs = 按 opts.anchor 解析后的绝对路径。所有绝对路径以 / 分隔输出（模型直接
 * 回填时不必再转义反斜杠）。
 */
export async function pathNotFoundHint(input: string, abs: string, opts: PathHintOptions): Promise<string[]> {
  const lines: string[] = [];
  const isDenied = opts.isDenied;
  const ancestor = await nearestExistingAncestor(abs);
  if (ancestor === undefined) {
    lines.push(`解析基准（锚点）: ${toPosix(opts.anchor)}`);
  } else if (ancestor.isFile) {
    lines.push(`路径中间段 ${toPosix(ancestor.abs)} 是文件而非目录`);
  } else {
    // 祖先自身被拒：不列条目、不搜子树（发现面不外显黑名单目录内容——与 read 目录列表同口径）
    const denied = isDenied?.(ancestor.abs) === true;
    lines.push(`最近存在的祖先: ${toPosix(ancestor.abs)}（缺失段: ${ancestor.missing}）`);
    const firstMissing = ancestor.missing.split('/')[0] ?? ancestor.missing;
    if (!denied) lines.push(...(await nearEntriesLines(ancestor.abs, firstMissing, isDenied)));
    const lastName = path.basename(abs);
    const hits = denied ? [] : await findSameName(ancestor.abs, lastName, isDenied);
    if (hits.length > 0) {
      const rel = hits.map((h) => toPosix(path.relative(opts.anchor, path.resolve(ancestor.abs, h))));
      lines.push(`末段「${lastName}」在祖先子树内的命中（相对锚点，可直接作 path）: ${rel.join('、')}`);
    }
  }
  const rebased = path.isAbsolute(input) ? undefined : await findRebased(input, abs, opts.anchor);
  if (rebased !== undefined) {
    lines.push(`同一输入换基准可解析: 相对 ${toPosix(rebased.base)} → ${toPosix(rebased.candidate)}（是否把数据根相对路径当成了锚点相对？）`);
  }
  if (DRIVE_RELATIVE_RE.test(input)) {
    lines.push('⚠ 传入路径盘符后无分隔符（C:xxx 形）——Windows 反斜杠路径写进 JS 字符串字面量时反斜杠被转义吃掉的典型指纹，请改用 / 或双反斜杠');
  }
  return lines;
}

async function statOrNull(p: string): Promise<Stats | undefined> {
  try {
    return await stat(p);
  } catch {
    return undefined;
  }
}

/** 最近存在的祖先目录 + 自它起缺失的段（posix 相对）；上溯到根仍不存在 → undefined */
async function nearestExistingAncestor(abs: string): Promise<{ abs: string; missing: string; isFile: boolean } | undefined> {
  let cur = abs;
  for (;;) {
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    const st = await statOrNull(parent);
    if (st !== undefined) {
      return { abs: parent, missing: toPosix(path.relative(parent, abs)), isFile: !st.isDirectory() };
    }
    cur = parent;
  }
}

/** 祖先目录条目行：有近似（按相似度）列近似；无近似给目录样本（目录在前） */
async function nearEntriesLines(dir: string, target: string, isDenied: ((abs: string) => boolean) | undefined): Promise<string[]> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  if (isDenied !== undefined) {
    dirents = dirents.filter((d) => !isDenied(path.join(dir, d.name)));
  }
  const fmt = (d: Dirent): string => d.name + (d.isDirectory() ? '/' : '');
  const byName = (a: Dirent, b: Dirent): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const scored = dirents
    .map((d) => ({ d, score: nameSimilarity(d.name, target) }))
    .filter((x): x is { d: Dirent; score: number } => x.score !== undefined)
    .sort((a, b) => a.score - b.score || byName(a.d, b.d));
  if (scored.length > 0) {
    return [`祖先下近似「${target}」的条目: ${scored.slice(0, NEAR_ENTRIES_MAX).map((x) => fmt(x.d)).join('、')}`];
  }
  if (dirents.length === 0) return ['祖先目录为空'];
  const sorted = [...dirents].sort(
    (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || byName(a, b),
  );
  const more = dirents.length > LISTING_MAX ? ` …共 ${dirents.length} 条` : '';
  return [`祖先下无近似「${target}」的条目（目录含: ${sorted.slice(0, LISTING_MAX).map(fmt).join('、')}${more}）`];
}

/**
 * 名字相似度（越小越近）：0 大小写不同 / 1 前缀包含（短侧 ≥3 字符——ac-session →
 * ac-session-core）/ 2 编辑距离 ≤2（短侧 ≥4——防短名巧合）；不相似 → undefined。
 */
function nameSimilarity(name: string, target: string): number | undefined {
  const a = name.toLowerCase();
  const b = target.toLowerCase();
  if (a === b) return 0;
  const shorter = Math.min(a.length, b.length);
  if (shorter >= 3 && (a.startsWith(b) || b.startsWith(a))) return 1;
  if (shorter >= 4 && editDistanceAtMost(a, b, 2)) return 2;
  return undefined;
}

/** 有界 Levenshtein：距离 ≤ cap 返回 true（行最小值超 cap 提前退出——短名字场景足够） */
function editDistanceAtMost(a: string, b: string, cap: number): boolean {
  if (Math.abs(a.length - b.length) > cap) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return false;
    prev = cur;
  }
  return prev[b.length]! <= cap;
}

/**
 * 祖先子树内与 lastName 同名（大小写不敏感——模型常误记大小写）的条目（文件或目录），
 * 返回相对祖先的 posix 路径。按名排序 DFS、跳 SKIP_DIRS 与黑名单；深度 / 扫描条目 /
 * 命中数三重有界——错误路径上的尽力而为，不保证穷尽。
 */
async function findSameName(
  root: string,
  lastName: string,
  isDenied: ((abs: string) => boolean) | undefined,
): Promise<string[]> {
  const hits: string[] = [];
  let scanned = 0;
  const want = lastName.toLowerCase();
  const visit = async (dir: string, rel: string, depth: number): Promise<void> => {
    let dirents: Dirent[];
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // 无权限/竞争删除：跳过
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of dirents) {
      if (hits.length >= SAME_NAME_HITS_MAX || scanned >= SAME_NAME_SCAN_MAX) return;
      scanned++;
      const abs = path.join(dir, ent.name);
      if (isDenied?.(abs) === true) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.name.toLowerCase() === want) {
        hits.push(childRel);
        continue;
      }
      if (ent.isDirectory() && !SKIP_DIRS.has(ent.name) && depth < SAME_NAME_MAX_DEPTH) {
        await visit(abs, childRel, depth + 1);
      }
    }
  };
  await visit(root, '', 1);
  return hits;
}

/** 同一输入沿锚点父链换基准（≤REBASE_MAX_UP 级）是否可解析到既存路径 */
async function findRebased(
  input: string,
  abs: string,
  anchor: string,
): Promise<{ base: string; candidate: string } | undefined> {
  let base = anchor;
  for (let up = 0; up < REBASE_MAX_UP; up++) {
    const parent = path.dirname(base);
    if (parent === base) return undefined;
    base = parent;
    const candidate = path.resolve(base, input);
    if (candidate === abs) continue;
    if ((await statOrNull(candidate)) !== undefined) return { base, candidate };
  }
  return undefined;
}
