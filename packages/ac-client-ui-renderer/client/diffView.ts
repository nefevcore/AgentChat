// ============================================================
// ac-client-ui-renderer/client/diffView.ts —— DiffView 行模型 + 文本形态解析
//
// cr-1827：diff 渲染面的统一行模型。结构化来源 = 宿主 fileVersions/diff 的
// lines（ac-edit-core generateDiffLines 的线形镜像——跨层不 import 服务端包，
// 形状按契约声明：kind + 所在侧 1-based 行号〔另一侧 null〕+ 行文本）；文本
// 来源 = 存量工具结果 / 提示词同款 diff 文本（「- 12 内容」/「+ 12 内容」/
// 「  12 内容」/「...」）——parseDiffText 还原双行号：ctx 行文本只带旧号，新号
// = 旧号 + 累计增删差（跨「...」仍成立——被省略的是等量上下文行）。
// ============================================================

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