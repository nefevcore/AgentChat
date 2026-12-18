// @vitest-environment jsdom
// ============================================================
// ac-client-ui-renderer/tests/diff-view.test.ts —— DiffView 行视图验收
//（cr-1827：行内行号 / --num-w 容器变量 / 渲染上限 / plain 模式；
// cr-1830：unified 单栏单号列 / split 双栏；parseDiffText 文本形态 → 双行号还原；
// cr-1832：双栏 del/add 配对同行 / 行内词级变更区间 / lang 语法高亮 /
// 渐进显示（提示行可点显示全部）/ 内容切换回顶）
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import DiffView from '../client/DiffView.vue';
import { parseDiffText, diffNumWidth, intraLineChanges, buildDiffRows, splitSides, type DiffViewLine } from '../client/diffView.ts';
import { highlightLinesOf, markRanges, splitHighlightedHtml } from '../client/highlightLines.ts';
import { langOfPath } from '../client/hljs-languages.ts';

async function mount(props: Record<string, unknown>) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(DiffView, props) });
  app.mount(root);
  await nextTick();
  return { root, unmount: () => { app.unmount(); root.remove(); } };
}

/** 可变 props 挂载（lines 切换 → 回顶 / 上限复位验收用） */
async function mountReactive(initial: Record<string, unknown>) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const props = ref({ ...initial });
  const app = createApp({ render: () => h(DiffView, props.value) });
  app.mount(root);
  await nextTick();
  return { root, props, unmount: () => { app.unmount(); root.remove(); } };
}

const LINES: DiffViewLine[] = [
  { kind: 'ctx', oldNum: 3, newNum: 3, text: 'l3' },
  { kind: 'del', oldNum: 4, newNum: null, text: 'l4' },
  { kind: 'add', oldNum: null, newNum: 4, text: 'N1' },
  { kind: 'sep', oldNum: null, newNum: null, text: '' },
  { kind: 'ctx', oldNum: 120, newNum: 120, text: 'l120' },
];

/** 替换块：2 del + 1 add（首 del 按位配对、次 del 单侧） */
const BLOCK: DiffViewLine[] = [
  { kind: 'ctx', oldNum: 1, newNum: 1, text: 'function f() {' },
  { kind: 'del', oldNum: 2, newNum: null, text: '  return alpha + 1;' },
  { kind: 'del', oldNum: 3, newNum: null, text: '  // gone' },
  { kind: 'add', oldNum: null, newNum: 2, text: '  return beta + 2;' },
  { kind: 'ctx', oldNum: 4, newNum: 3, text: '}' },
];

const cells = (row: Element): string[] => Array.from(row.children).map((c) => c.textContent ?? '');
const halves = (row: Element): Element[] => Array.from(row.children);

describe('DiffView · 单栏（unified，缺省）：[符号][行号][正文]，单号列', () => {
  it('del 带旧号、add 带新号、ctx 带新号——号列恒在符号与正文之间（无并列双号）', async () => {
    const { root, unmount } = await mount({ lines: LINES });
    const rows = Array.from(root.querySelectorAll('.dv-line'));
    expect(root.querySelector('.dv')!.classList.contains('split')).toBe(false);
    expect(rows.map((r) => r.className)).toEqual(['dv-line is-ctx', 'dv-line is-del', 'dv-line is-add', 'dv-line is-sep', 'dv-line is-ctx']);
    expect(cells(rows[0])).toEqual([' ', '3', 'l3']);
    expect(cells(rows[1])).toEqual(['-', '4', 'l4']);
    expect(cells(rows[2])).toEqual(['+', '4', 'N1']);
    expect(cells(rows[3])).toEqual(['', '', '...']);
    expect(cells(rows[4])).toEqual([' ', '120', 'l120']);
    expect(root.querySelectorAll('.dv-old').length).toBe(0); // cr-1827 双号并列列已退役
    unmount();
  });

  it('行号列宽 = 最大行号位数（--num-w 容器变量一处算；行上无内联 style）', async () => {
    expect(diffNumWidth(LINES)).toBe('3ch');
    expect(diffNumWidth([])).toBe('2ch');
    const { root, unmount } = await mount({ lines: LINES });
    expect(root.querySelector('.dv')!.getAttribute('style')).toContain('--num-w: 3ch');
    expect(root.querySelectorAll('.dv-line[style]').length).toBe(0);
    unmount();
  });

  it('wrap prop → 根 wrap 类；缺省无', async () => {
    const a = await mount({ lines: LINES });
    expect(a.root.querySelector('.dv')!.classList.contains('wrap')).toBe(false);
    a.unmount();
    const b = await mount({ lines: LINES, wrap: true });
    expect(b.root.querySelector('.dv')!.classList.contains('wrap')).toBe(true);
    b.unmount();
  });

  it('plain（全文）模式：无符号列，单号列 = 新号', async () => {
    const { root, unmount } = await mount({ lines: LINES, plain: true });
    expect(root.querySelector('.dv-sign')).toBeNull();
    expect(cells(root.querySelectorAll('.dv-line')[0])).toEqual(['3', 'l3']);
    unmount();
  });

  it('maxLines 首批上限：超出以提示行代替（非静默截断），点提示行显示全部；lines 切换上限复位 + 回顶；0 = 不限', async () => {
    const m = await mountReactive({ lines: LINES, maxLines: 2 });
    let rows = Array.from(m.root.querySelectorAll('.dv-line'));
    expect(rows.length).toBe(3);
    expect(rows[2].classList.contains('is-more')).toBe(true);
    expect(rows[2].textContent).toContain('仅渲染前 2 行（共 5 行）');
    (rows[2] as HTMLButtonElement).click();
    await nextTick();
    expect(m.root.querySelectorAll('.dv-line').length).toBe(5);
    expect(m.root.querySelector('.is-more')).toBeNull();
    // 内容切换：上限复位回 2 行 + 滚动位归零（切换版本后不停在旧滚动位）
    m.root.querySelector('.dv')!.scrollTop = 80;
    m.props.value = { ...m.props.value, lines: [...LINES, ...LINES] };
    await nextTick();
    await nextTick();
    expect(m.root.querySelectorAll('.dv-line').length).toBe(3);
    expect(m.root.querySelector('.dv')!.scrollTop).toBe(0);
    m.unmount();
    const full = await mount({ lines: LINES, maxLines: 0 });
    expect(full.root.querySelectorAll('.dv-line').length).toBe(5);
    full.unmount();
  });
});

describe('DiffView · 双栏（split，cr-1836）：两个独立滚动容器，两侧第 k 行对齐', () => {
  const paneRows = (root: Element, side: 'old' | 'new'): Element[] => Array.from(root.querySelectorAll(`.dv-pane-${side} > .dv-line`));
  const rowCls = (rows: Element[]): string[] => rows.map((r) => r.className.replace('dv-line ', ''));

  it('左旧右新各一容器：行序 = 配对行序投影，ctx 两侧同文；1:1 替换块两侧各一行（同 k）', async () => {
    const { root, unmount } = await mount({ lines: LINES, layout: 'split' });
    expect(root.querySelector('.dv')!.classList.contains('split')).toBe(true);
    const panes = Array.from(root.querySelectorAll('.dv-pane'));
    expect(panes.map((p) => p.className)).toEqual(['dv-pane dv-pane-old', 'dv-pane dv-pane-new']);
    const L = paneRows(root, 'old');
    const R = paneRows(root, 'new');
    expect(rowCls(L)).toEqual(['is-ctx', 'is-del', 'is-sep', 'is-ctx']);
    expect(rowCls(R)).toEqual(['is-ctx', 'is-add', 'is-sep', 'is-ctx']);
    expect(cells(L[0])).toEqual([' ', '3', 'l3']);
    expect(cells(R[0])).toEqual([' ', '3', 'l3']);
    // 第 1 行两侧：左 del 旧号、右 add 新号（同一 k → 同一 y）
    expect(cells(L[1])).toEqual(['-', '4', 'l4']);
    expect(cells(R[1])).toEqual(['+', '4', 'N1']);
    expect(root.querySelectorAll('.is-empty').length).toBe(0);
    unmount();
  });

  it('不等长替换块：按位配对到较短侧，余量单侧——对侧画 is-empty 空行撑高对齐', async () => {
    const { root, unmount } = await mount({ lines: BLOCK, layout: 'split' });
    const L = paneRows(root, 'old');
    const R = paneRows(root, 'new');
    expect(rowCls(L)).toEqual(['is-ctx', 'is-del', 'is-del', 'is-ctx']);
    expect(rowCls(R)).toEqual(['is-ctx', 'is-add', 'is-empty', 'is-ctx']);
    expect(cells(L[2])).toEqual(['-', '3', '  // gone']);
    expect(cells(R[2])).toEqual(['', '', '']);
    expect(L.length).toBe(R.length);
    unmount();
  });

  it('结构：.dv-split 两列 grid 承载两个 .dv-pane，渐进显示按钮（若有）横跨其下（样式归运行时实看）', async () => {
    const { root, unmount } = await mount({ lines: LINES, layout: 'split', maxLines: 2 });
    const s = root.querySelector('.dv-split')!;
    expect(s.children.length).toBe(3);
    expect(Array.from(s.children).map((c) => c.className)).toEqual(['dv-pane dv-pane-old', 'dv-pane dv-pane-new', 'dv-line is-more dv-more dv-split-more']);
    // 两侧都只渲染首批 2 行（上限对两侧一致——行对齐不因截断错位）
    expect(paneRows(root, 'old').length).toBe(2);
    expect(paneRows(root, 'new').length).toBe(2);
    unmount();
  });

  it('plain 下 layout=split 不生效（全文无 diff 语义——恒单栏）', async () => {
    const { root, unmount } = await mount({ lines: LINES, layout: 'split', plain: true });
    expect(root.querySelector('.dv')!.classList.contains('split')).toBe(false);
    expect(root.querySelectorAll('.dv-pane').length).toBe(0);
    unmount();
  });
});


describe('intraLineChanges / buildDiffRows · 行内词级变更区间（cr-1832）', () => {
  const slice = (t: string, rs: Array<[number, number]>): string[] => rs.map(([s, e]) => t.slice(s, e));

  it('公共前后缀免比对 + 中段词元 LCS：离散改动各自成段（区间文本 = 变更词）', () => {
    const r = intraLineChanges('  return alpha + 1;', '  return beta + 2;')!;
    expect(slice('  return alpha + 1;', r.del)).toEqual(['alpha', '1']);
    expect(slice('  return beta + 2;', r.add)).toEqual(['beta', '2']);
  });

  it('纯插入 / 纯删除：一侧无区间；整行皆变更 / 仅余空白或单字符 → null（只画行底色）', () => {
    expect(intraLineChanges('hello world', 'hello brave world')).toEqual({ del: [], add: [[6, 12]] });
    expect(intraLineChanges('    x = 1', '  x = 1')).toEqual({ del: [[2, 4]], add: [] });
    expect(intraLineChanges('abc', 'xyz')).toBeNull();
    expect(intraLineChanges('}', '};')).toBeNull();
    expect(intraLineChanges('import a from \'a\';', 'export const b = 2;')).toBeNull(); // 仅空白匹配的无关行
    expect(intraLineChanges('same', 'same')).toBeNull();
  });

  it('buildDiffRows：单栏按行下标给区间（del 块在前 add 块在后的行序不变）；双栏配对成 pair', () => {
    const m = buildDiffRows(BLOCK);
    expect(m.rows).toEqual([
      { kind: 'ctx', left: 0, right: 0 },
      { kind: 'pair', left: 1, right: 3 },
      { kind: 'del', left: 2, right: null },
      { kind: 'ctx', left: 4, right: 4 },
    ]);
    expect(m.del.map((r) => r?.length ?? null)).toEqual([null, 2, null, null, null]);
    expect(m.add.map((r) => r?.length ?? null)).toEqual([null, null, null, 2, null]);
    expect(m.del[2]).toBeNull(); // 未配对的 del 无区间
  });

  it('splitSides：配对行序 → 左右两条等长投影（对侧缺席 = null 占位，保持 k 对齐）', () => {
    const s = splitSides(buildDiffRows(BLOCK).rows);
    expect(s.left).toEqual([0, 1, 2, 4]);
    expect(s.right).toEqual([0, 3, null, 4]);
    expect(s.left.length).toBe(s.right.length);
  });

  it('渲染：区间以 .dv-chg 叠在正文内（textContent 不变）；单栏 / 双栏同源', async () => {
    const u = await mount({ lines: BLOCK });
    const chg = Array.from(u.root.querySelectorAll('.is-del .dv-chg')).map((e) => e.textContent);
    expect(chg).toEqual(['alpha', '1']);
    expect(u.root.querySelector('.is-del .dv-text')!.textContent).toBe('  return alpha + 1;');
    expect(u.root.querySelectorAll('.is-add .dv-chg').length).toBe(2);
    u.unmount();
    const s = await mount({ lines: BLOCK, layout: 'split' });
    expect(Array.from(s.root.querySelectorAll('.dv-pane-new .is-add .dv-chg')).map((e) => e.textContent)).toEqual(['beta', '2']);
    expect(Array.from(s.root.querySelectorAll('.dv-pane-old .is-del .dv-chg')).map((e) => e.textContent)).toEqual(['alpha', '1']);
    s.unmount();
  });
});

describe('DiffView · lang 语法高亮（cr-1832）', () => {
  it('diff 态：旧侧 / 新侧各自成文高亮——关键字带 hljs 类，行文本不变；plain 整篇高亮', async () => {
    const ls: DiffViewLine[] = [
      { kind: 'ctx', oldNum: 1, newNum: 1, text: 'const a = 1;' },
      { kind: 'del', oldNum: 2, newNum: null, text: 'const old = "x";' },
      { kind: 'add', oldNum: null, newNum: 2, text: 'const neu = "y";' },
    ];
    const { root, unmount } = await mount({ lines: ls, lang: 'ts' });
    const kw = root.querySelectorAll('.dv-text .hljs-keyword');
    expect(kw.length).toBe(3);
    expect(Array.from(kw).map((k) => k.textContent)).toEqual(['const', 'const', 'const']);
    expect(root.querySelector('.is-add .dv-text')!.textContent).toBe('const neu = "y";');
    unmount();
    const p = await mount({ lines: ls, lang: 'ts', plain: true });
    expect(p.root.querySelectorAll('.hljs-keyword').length).toBe(3);
    p.unmount();
  });

  it('无 lang：转义纯文本（HTML 不生效，textContent = 原文）', async () => {
    const ls: DiffViewLine[] = [{ kind: 'ctx', oldNum: 1, newNum: 1, text: '<b>&x</b>' }];
    const { root, unmount } = await mount({ lines: ls });
    const text = root.querySelector('.dv-text')!;
    expect(text.querySelector('b')).toBeNull();
    expect(text.textContent).toBe('<b>&x</b>');
    unmount();
  });
});

describe('highlightLines · 逐行高亮词汇（cr-1832）', () => {
  it('langOfPath：扩展名直传（hljs 别名覆盖）+ 别名缺口映射；点文件 / 无扩展 = \'\'', () => {
    expect(langOfPath('a/b/c.ts')).toBe('ts');
    expect(langOfPath('C:\\x\\y\\Docker.YML')).toBe('yml');
    expect(langOfPath('x.vue')).toBe('xml');
    expect(langOfPath('x.txt')).toBe('plaintext');
    expect(langOfPath('.gitignore')).toBe('');
    expect(langOfPath('Makefile')).toBe('');
  });

  it('highlightLinesOf：整段一次高亮后按行切分（跨行 span 行尾闭合 / 行首重开）；空 lang = 转义', () => {
    const lines = highlightLinesOf('/* a\nb */\nconst x = 1;', 'ts');
    expect(lines.length).toBe(3);
    expect(lines[0]).toContain('hljs-comment');
    expect(lines[0]!.endsWith('</span>')).toBe(true);
    expect(lines[1]!.startsWith('<span class="hljs-comment">')).toBe(true);
    expect(lines[2]).toContain('hljs-keyword');
    expect(lines.join('\n').replace(/<[^>]+>/g, '')).toBe('/* a\nb */\nconst x = 1;');
    expect(highlightLinesOf('a<b\n&c', '')).toEqual(['a&lt;b', '&amp;c']);
    expect(highlightLinesOf('', 'ts')).toEqual([]);
  });

  it('splitHighlightedHtml：无标签快路径按换行直切', () => {
    expect(splitHighlightedHtml('x\ny\n')).toEqual(['x', 'y', '']);
  });

  it('markRanges：标签不计位、实体计 1 字；区间外的语法 span 原样；空区间数组 = 原文', () => {
    expect(markRanges('<span class="hljs-k">a</span>&lt;b&gt;c', [[0, 1], [2, 3]])).toBe('<span class="hljs-k"><span class="dv-chg">a</span></span>&lt;<span class="dv-chg">b</span>&gt;c');
    // 区间起点落在语法 span 边界：开标签在闭合标签之后开（不把前一 token 的闭合标签卷进区间）
    expect(markRanges('<span class="hljs-k">a</span>b', [[1, 2]])).toBe('<span class="hljs-k">a</span><span class="dv-chg">b</span>');
    expect(markRanges('<span class="hljs-k">a</span>', [[0, 1]])).toBe('<span class="hljs-k"><span class="dv-chg">a</span></span>');
    expect(markRanges('abc', [[1, 3]])).toBe('a<span class="dv-chg">bc</span>');
    expect(markRanges('abc', [])).toBe('abc');
  });
});

describe('parseDiffText · diff 文本 → 行模型（双行号还原）', () => {
  it('「- 12 内容」/「+ 12 内容」/「  12 内容」/「...」：del 带旧号、add 带新号、ctx 新号 = 旧号 + 累计增删差（跨 sep 仍成立）', () => {
    const lines = parseDiffText(['  11 a', '- 12 b', '+ 12 B1', '+ 13 B2', '  13 c', '...', '  99 z'].join('\n'));
    expect(lines).toEqual([
      { kind: 'ctx', oldNum: 11, newNum: 11, text: 'a' },
      { kind: 'del', oldNum: 12, newNum: null, text: 'b' },
      { kind: 'add', oldNum: null, newNum: 12, text: 'B1' },
      { kind: 'add', oldNum: null, newNum: 13, text: 'B2' },
      { kind: 'ctx', oldNum: 13, newNum: 14, text: 'c' },
      { kind: 'sep', oldNum: null, newNum: null, text: '' },
      { kind: 'ctx', oldNum: 99, newNum: 100, text: 'z' },
    ]);
  });

  it('CRLF 行尾先剥（残留 \\r 曾致正则整行失配）；无正文行（「- 3」）→ text 空串；非约定格式按无号上下文容错；空文本 = []', () => {
    expect(parseDiffText('- 3\r\n+ 3\r\njust text')).toEqual([
      { kind: 'del', oldNum: 3, newNum: null, text: '' },
      { kind: 'add', oldNum: null, newNum: 3, text: '' },
      { kind: 'ctx', oldNum: null, newNum: null, text: 'just text' },
    ]);
    expect(parseDiffText('')).toEqual([]);
  });
});
