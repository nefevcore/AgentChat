// @vitest-environment jsdom
// ============================================================
// ac-client-ui-renderer/tests/diff-view.test.ts —— DiffView 行视图验收
//（cr-1827：行内行号 / --num-w 容器变量 / 渲染上限 / plain 模式；
// cr-1830：unified 单栏单号列 / split 双栏；parseDiffText 文本形态 → 双行号还原）
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import DiffView from '../client/DiffView.vue';
import { parseDiffText, diffNumWidth, type DiffViewLine } from '../client/diffView.ts';

async function mount(props: Record<string, unknown>) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(DiffView, props) });
  app.mount(root);
  await nextTick();
  return { root, unmount: () => { app.unmount(); root.remove(); } };
}

const LINES: DiffViewLine[] = [
  { kind: 'ctx', oldNum: 3, newNum: 3, text: 'l3' },
  { kind: 'del', oldNum: 4, newNum: null, text: 'l4' },
  { kind: 'add', oldNum: null, newNum: 4, text: 'N1' },
  { kind: 'sep', oldNum: null, newNum: null, text: '' },
  { kind: 'ctx', oldNum: 120, newNum: 120, text: 'l120' },
];

const cells = (row: Element): string[] => Array.from(row.children).map((c) => c.textContent ?? '');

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

  it('maxLines 渲染上限：超出部分以计数提示行代替（非静默截断）；0 = 不限', async () => {
    const { root, unmount } = await mount({ lines: LINES, maxLines: 2 });
    const rows = Array.from(root.querySelectorAll('.dv-line'));
    expect(rows.length).toBe(3);
    expect(rows[2].classList.contains('is-more')).toBe(true);
    expect(rows[2].textContent).toContain('仅渲染前 2 行（共 5 行）');
    unmount();
    const full = await mount({ lines: LINES, maxLines: 0 });
    expect(full.root.querySelectorAll('.dv-line').length).toBe(5);
    full.unmount();
  });
});

describe('DiffView · 双栏（split）：左旧右新，del 右半留空 / add 左半留空', () => {
  it('每行 = [旧号][旧文][新号][新文]；空半带 is-empty（铺凹嵌底）；ctx 两侧同文', async () => {
    const { root, unmount } = await mount({ lines: LINES, layout: 'split' });
    expect(root.querySelector('.dv')!.classList.contains('split')).toBe(true);
    const rows = Array.from(root.querySelectorAll('.dv-cols'));
    expect(rows.map((r) => r.className)).toEqual(['dv-cols is-ctx', 'dv-cols is-del', 'dv-cols is-add', 'dv-cols is-sep', 'dv-cols is-ctx']);
    expect(cells(rows[0])).toEqual(['3', 'l3', '3', 'l3']);
    expect(cells(rows[1])).toEqual(['4', 'l4', '', '']);
    expect(rows[1].children[3].classList.contains('is-empty')).toBe(true);
    expect(cells(rows[2])).toEqual(['', '', '4', 'N1']);
    expect(rows[2].children[1].classList.contains('is-empty')).toBe(true);
    expect(cells(rows[4])).toEqual(['120', 'l120', '120', 'l120']);
    unmount();
  });

  it('plain 下 layout=split 不生效（全文无 diff 语义——恒单栏）', async () => {
    const { root, unmount } = await mount({ lines: LINES, layout: 'split', plain: true });
    expect(root.querySelector('.dv')!.classList.contains('split')).toBe(false);
    expect(root.querySelectorAll('.dv-cols').length).toBe(0);
    unmount();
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
