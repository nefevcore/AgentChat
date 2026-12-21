// ============================================================
// ac-client-ui-renderer/client/diffView.ts —— DiffView 行模型 + 文本形态解析
//
// cr-1827：diff 渲染面的统一行模型。结构化来源 = 宿主 fileVersions/diff 的
// lines（ac-edit-core generateDiffLines 的线形镜像——跨层不 import 服务端包，
// 形状按契约声明：kind + 所在侧 1-based 行号〔另一侧 null〕+ 行文本）；文本
// 来源 = 存量工具结果 / 提示词同款 diff 文本（「- 12 内容」/「+ 12 内容」/
// 「  12 内容」/「...」）——parseDiffText 还原双行号：ctx 行文本只带旧号，新号
// = 旧号 + 累计增删差（跨「...」仍成立——被省略的是等量上下文行）。
//
// cr-1832：行内词级变更区间（intraLineChanges）+ 双栏配对行模型（buildDiffRows）。
// ============================================================

import type { TextRange } from './highlightLines.ts';

/** diff 布局：unified 单栏（缺省）/ split 双栏（plain 下无意义）。住本模块而非 .vue——
 *  共享面 api.ts 转出它，根 tsc（纯 TS 程序，不含 .vue）读不到 SFC 导出（cr-1907）。 */
export type DiffLayout = 'unified' | 'split';

export interface DiffViewLine {
  kind: 'add' | 'del' | 'ctx' | 'sep';
  /** 旧文件行号（del / ctx 行；add / sep = null） */
  oldNum: number | null;
  /** 新文件行号（add / ctx 行；del / sep = null） */
  newNum: number | null;
  text: string;
}

const DIFF_LINE_RE = /^([+\- ]) (\d+)(?: (.*))?$/;

/** diff 文本 → 行模型（CRLF 行尾先剥；非约定格式的行按无号上下文容错） */
export function parseDiffText(text: string): DiffViewLine[] {
  if (!text) return [];
  const out: DiffViewLine[] = [];
  let delta = 0; // 新文件行号相对旧文件行号的累计偏移（add +1 / del -1）
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line === '...') {
      out.push({ kind: 'sep', oldNum: null, newNum: null, text: '' });
      continue;
    }
    const m = DIFF_LINE_RE.exec(line);
    if (!m) {
      out.push({ kind: 'ctx', oldNum: null, newNum: null, text: line });
      continue;
    }
    const n = Number(m[2]);
    const body = m.at(3) ?? ''; // 可选组缺席时为 undefined
    if (m[1] === '+') {
      delta++;
      out.push({ kind: 'add', oldNum: null, newNum: n, text: body });
    } else if (m[1] === '-') {
      delta--;
      out.push({ kind: 'del', oldNum: n, newNum: null, text: body });
    } else {
      out.push({ kind: 'ctx', oldNum: n, newNum: n + delta, text: body });
    }
  }
  return out;
}

/** 行号列宽（ch）：单栏 / 双栏各号列共用——按出现的最大行号位数，最少 2 位 */
export function diffNumWidth(lines: readonly DiffViewLine[]): string {
  let max = 2;
  for (const l of lines) {
    if (l.oldNum !== null && String(l.oldNum).length > max) max = String(l.oldNum).length;
    if (l.newNum !== null && String(l.newNum).length > max) max = String(l.newNum).length;
  }
  return `${max}ch`;
}

// ============================================================
// 行内词级变更区间（cr-1832）——配对 del/add 行的「哪几个字符变了」。
// 来源：git diff-highlight（公共前后缀 + 整行皆变更即抑制）× VS Code 行内细化
// （词元级比对；无实质未变文本的配对只画行底色）。不引第三方 diff 库：单行
// 配对的词元数极小，O(n×m) 表足够，且有工作量护栏。
// ============================================================

/** 词元级比对的单元格上限（词元数乘积）：超限保留前后缀之间的整段区间 */
const INTRA_LINE_MAX_CELLS = 16_000;

/** 配对行的行内变更区间（null = 无配对 / 整行皆变更——只画行底色） */
export interface IntraLineChanges {
  del: TextRange[];
  add: TextRange[];
}

/** 词元切分：标识符 / 数字串、空白串、其余单字符——每字符恰归一个词元 */
const TOKEN_RE = /[\w$]+|\s+|[^\s]/g;

/**
 * 配对 del/add 文本 → 两侧变更区间。
 * 步骤：字符级公共前后缀（行尾改写 / 追加的最常见形态免比对）→ 中段词元 LCS
 * 细化（多处离散改动各自成段）→ 抑制：两侧未变文本皆无 ≥2 个非空白字符
 * （整行重写 / 仅余空白或单个字符——VS Code「无实质未变锚点即整行」守则）。
 */
export function intraLineChanges(oldText: string, newText: string): IntraLineChanges | null {
  if (oldText === newText) return null;
  const minLen = Math.min(oldText.length, newText.length);
  let pre = 0;
  while (pre < minLen && oldText[pre] === newText[pre]) pre++;
  let suf = 0;
  while (suf < minLen - pre && oldText[oldText.length - 1 - suf] === newText[newText.length - 1 - suf]) suf++;
  const aMid = oldText.slice(pre, oldText.length - suf);
  const bMid = newText.slice(pre, newText.length - suf);
  let del: TextRange[] = aMid ? [[pre, pre + aMid.length]] : [];
  let add: TextRange[] = bMid ? [[pre, pre + bMid.length]] : [];
  if (aMid && bMid) {
    const ta = aMid.match(TOKEN_RE) ?? [];
    const tb = bMid.match(TOKEN_RE) ?? [];
    if (ta.length * tb.length <= INTRA_LINE_MAX_CELLS) {
      const r = tokenChanges(ta, tb);
      del = r.a.map(([s, e]) => [pre + s, pre + e]);
      add = r.b.map(([s, e]) => [pre + s, pre + e]);
    }
  }
  if (meaningfulUnchanged(oldText, del) < 2 && meaningfulUnchanged(newText, add) < 2) return null;
  return { del, add };
}

/** 区间外的非空白字符数（实质未变文本量） */
function meaningfulUnchanged(text: string, ranges: readonly TextRange[]): number {
  let inside = 0;
  for (const [s, e] of ranges) {
    for (let i = s; i < e; i++) if (!/\s/.test(text[i])) inside++;
  }
  let nonSpace = 0;
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) nonSpace++;
  return nonSpace - inside;
}

/** 词元 LCS（全表回溯）→ 两侧未匹配词元区间（相邻段合并；偏移按词元拼接还原） */
function tokenChanges(ta: string[], tb: string[]): { a: TextRange[]; b: TextRange[] } {
  const n = ta.length;
  const m = tb.length;
  const w = m + 1;
  const lcs = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = ta[i] === tb[j]
        ? lcs[(i + 1) * w + j + 1] + 1
        : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const offsets = (tokens: string[]): number[] => {
    const o = [0];
    for (const t of tokens) o.push(o[o.length - 1] + t.length);
    return o;
  };
  const oa = offsets(ta);
  const ob = offsets(tb);
  const a: TextRange[] = [];
  const b: TextRange[] = [];
  const push = (out: TextRange[], start: number, end: number): void => {
    if (start >= end) return;
    const last = out.at(-1);
    if (last !== undefined && last[1] === start) last[1] = end;
    else out.push([start, end]);
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ta[i] === tb[j]) {
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
      push(a, oa[i], oa[i + 1]);
      i++;
    } else {
      push(b, ob[j], ob[j + 1]);
      j++;
    }
  }
  for (; i < n; i++) push(a, oa[i], oa[i + 1]);
  for (; j < m; j++) push(b, ob[j], ob[j + 1]);
  return { a, b };
}

// ============================================================
// 双栏行模型（cr-1832）：替换块的 del / add 按位配对同行（左旧右新——diff2html /
// react-diff-view 双栏同款），余量单侧行；单栏仍按原行序（del 块在前、add 块在后）
// 逐行取区间。
// ============================================================

/** 双栏一行：pair = 左 del 右 add；del / add = 单侧（对侧 null）；ctx / sep 两侧同下标 */
export interface DiffRow {
  kind: 'ctx' | 'sep' | 'del' | 'add' | 'pair';
  left: number | null;
  right: number | null;
}

export interface DiffRows {
  rows: DiffRow[];
  /** 逐行旧侧变更区间（按 lines 下标；非 del / 无区间 = null） */
  del: Array<TextRange[] | null>;
  /** 逐行新侧变更区间（按 lines 下标；非 add / 无区间 = null） */
  add: Array<TextRange[] | null>;
}

export function buildDiffRows(lines: readonly DiffViewLine[]): DiffRows {
  const rows: DiffRow[] = [];
  const del: Array<TextRange[] | null> = lines.map(() => null);
  const add: Array<TextRange[] | null> = lines.map(() => null);
  let i = 0;
  while (i < lines.length) {
    const kind = lines[i].kind;
    if (kind === 'del') {
      let j = i;
      while (j < lines.length && lines[j].kind === 'del') j++;
      let k = j;
      while (k < lines.length && lines[k].kind === 'add') k++;
      const paired = Math.min(j - i, k - j);
      for (let p = 0; p < paired; p++) {
        const r = intraLineChanges(lines[i + p].text, lines[j + p].text);
        del[i + p] = r?.del ?? null;
        add[j + p] = r?.add ?? null;
        rows.push({ kind: 'pair', left: i + p, right: j + p });
      }
      for (let p = i + paired; p < j; p++) rows.push({ kind: 'del', left: p, right: null });
      for (let p = j + paired; p < k; p++) rows.push({ kind: 'add', left: null, right: p });
      i = k;
      continue;
    }
    if (kind === 'add') rows.push({ kind: 'add', left: null, right: i });
    else rows.push({ kind, left: i, right: i });
    i++;
  }
  return { rows, del, add };
}

/**
 * 双栏独立两容器（cr-1836）的左右投影：按 rows 行序把两侧下标各拉成一条数组，
 * 对侧缺席的位置 = null（渲染空行——两侧第 k 行等高，行号在同一 y 对齐）。
 * 两容器各自是完整滚动面（复用单栏行布局：行宽 max-content、底色贯通、各自横滚），
 * 不再要求两半在同一 DOM 行里 50% 对齐——「对齐」由行序 + 等高保证。
 */
export interface SplitSides {
  left: Array<number | null>;
  right: Array<number | null>;
}

export function splitSides(rows: readonly DiffRow[]): SplitSides {
  const left: Array<number | null> = [];
  const right: Array<number | null> = [];
  for (const r of rows) {
    left.push(r.left);
    right.push(r.right);
  }
  return { left, right };
}
