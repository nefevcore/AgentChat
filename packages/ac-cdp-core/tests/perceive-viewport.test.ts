// ============================================================
// cr-1813 行为锁（纯函数面）：感知层坐标系与交互性判定
//   · elements 的 bounds 是文档坐标——减 scrollOffset 得视口坐标再做视口过滤
//   · all 模式列出离屏元素（[offscreen]），coords 模式行尾带 @x,y
//   · 交互性增认 role / tabindex≥0 / cursor:pointer；disabled 随行输出
//   · read 不整树跳过 FORM；extractText offset 分页回报 total / nextOffset
// ============================================================
import { describe, it, expect } from 'vitest';
import { extractElements, serializeElements, extractText, signatureOf } from '../src/perceive.ts';
import type { CdpSnapshotDoc } from '../src/protocol.ts';

interface N {
  parent: number; type: number; name: string; text?: string; attrs?: Record<string, string>;
  layout?: [number, number, number, number]; cursor?: string; backend?: number;
}

/** 快照夹具构造：strings 表自动编号，layout 与 styles 同序（每布局条目一个 cursor 值） */
function doc(nodes: N[], scrollY = 0): CdpSnapshotDoc {
  const strings: string[] = [];
  const idx = (s: string): number => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const flat = { parentIndex: [] as number[], nodeType: [] as number[], nodeName: [] as number[], textValue: [] as number[], attributes: [] as number[][], backendNodeId: [] as number[] };
  const layout = { nodeIndex: [] as number[], bounds: [] as number[][], styles: [] as number[] };
  nodes.forEach((n, i) => {
    flat.parentIndex.push(n.parent);
    flat.nodeType.push(n.type);
    flat.nodeName.push(n.type === 3 ? -1 : idx(n.name));
    flat.textValue.push(n.text !== undefined ? idx(n.text) : -1);
    const a: number[] = [];
    for (const [k, v] of Object.entries(n.attrs ?? {})) a.push(idx(k), idx(v));
    flat.attributes.push(a);
    flat.backendNodeId.push(n.backend ?? -1);
    if (n.layout) { layout.nodeIndex.push(i); layout.bounds.push(n.layout); layout.styles.push(idx(n.cursor ?? 'auto')); }
  });
  return { strings, documents: [{ nodes: flat, layout, scrollOffsetX: 0, scrollOffsetY: scrollY }] };
}

const VP = { width: 1280, height: 720 };
const tall = (): N[] => [
  { parent: -1, type: 9, name: '' },
  { parent: 0, type: 1, name: 'HTML' },
  { parent: 1, type: 1, name: 'BODY' },
  { parent: 2, type: 1, name: 'BUTTON', text: 'TOPBTN', layout: [10, 10, 100, 30], backend: 11 },
  { parent: 3, type: 3, name: '', text: 'TOPBTN' },
  { parent: 2, type: 1, name: 'BUTTON', text: 'FARBTN', layout: [10, 3000, 100, 30], backend: 12 },
  { parent: 5, type: 3, name: '', text: 'FARBTN' },
];

describe('extractElements 视口坐标系（cr-1813）', () => {
  it('缺省只列视口内元素；坐标 = 文档坐标 − scrollOffset', () => {
    const top = extractElements(doc(tall()), VP);
    expect(top.map((r) => r.name)).toEqual(['TOPBTN']);
    expect(top[0]).toMatchObject({ x: 60, y: 25, w: 100, h: 30, inView: true, backendNodeId: 11 });
    const scrolled = extractElements(doc(tall(), 2900), VP);
    expect(scrolled.map((r) => r.name)).toEqual(['FARBTN']);
    expect(scrolled[0]).toMatchObject({ x: 60, y: 115, inView: true });
  });

  it('all 模式列出离屏元素并标 [offscreen]；coords 行尾带 @x,y', () => {
    const refs = extractElements(doc(tall()), VP, { all: true });
    expect(refs.map((r) => r.name)).toEqual(['TOPBTN', 'FARBTN']);
    expect(refs[1]!.inView).toBe(false);
    expect(serializeElements(refs)).toEqual(['[1] <button> TOPBTN', '[2] <button> FARBTN [offscreen]']);
    expect(serializeElements(refs.slice(0, 1), { coords: true })).toEqual(['[1] <button> TOPBTN @60,25']);
  });

  it('交互性：role=button / tabindex≥0 / cursor:pointer 进索引；tabindex=-1 与普通 div 不进；disabled 随行', () => {
    const refs = extractElements(doc([
      { parent: -1, type: 9, name: '' },
      { parent: 0, type: 1, name: 'DIV', attrs: { role: 'button' }, text: 'RoleBtn', layout: [0, 0, 10, 10] },
      { parent: 0, type: 1, name: 'SPAN', attrs: { tabindex: '0' }, text: 'TabSpan', layout: [0, 20, 10, 10] },
      { parent: 0, type: 1, name: 'DIV', attrs: { tabindex: '-1' }, text: 'ProgFocus', layout: [0, 40, 10, 10] },
      { parent: 0, type: 1, name: 'DIV', text: 'CursorDiv', layout: [0, 60, 10, 10], cursor: 'pointer' },
      { parent: 0, type: 1, name: 'DIV', text: 'PlainDiv', layout: [0, 80, 10, 10] },
      { parent: 0, type: 1, name: 'BUTTON', attrs: { disabled: '' }, text: 'DisBtn', layout: [0, 100, 10, 10] },
      // 文本子节点
      { parent: 1, type: 3, name: '', text: 'RoleBtn' }, { parent: 2, type: 3, name: '', text: 'TabSpan' },
      { parent: 4, type: 3, name: '', text: 'CursorDiv' }, { parent: 6, type: 3, name: '', text: 'DisBtn' },
    ]), VP);
    expect(refs.map((r) => r.name)).toEqual(['RoleBtn', 'TabSpan', 'CursorDiv', 'DisBtn']);
    expect(refs[0]!.role).toBe('button');
    expect(serializeElements(refs)[3]).toBe('[4] <button> DisBtn [disabled]');
  });

  it('可点容器内的子节点不单独进索引（button 里的 svg / span——点子节点 = 点容器）', () => {
    const refs = extractElements(doc([
      { parent: -1, type: 9, name: '' }, { parent: 0, type: 1, name: 'BODY' },
      { parent: 1, type: 1, name: 'BUTTON', attrs: { 'aria-label': '全局设置' }, layout: [0, 0, 40, 40] },
      { parent: 2, type: 1, name: 'SVG', attrs: { tabindex: '0' }, layout: [4, 4, 32, 32] },
      { parent: 3, type: 1, name: 'PATH', layout: [4, 4, 32, 32], cursor: 'pointer' },
      { parent: 1, type: 1, name: 'DIV', text: 'Plain', layout: [0, 50, 40, 20] },
    ]), VP);
    expect(refs.map((r) => `${r.tag}:${r.name}`)).toEqual(['button:全局设置']);
  });

  it('签名 = tag|role|name（click 侧失稳比对）', () => {
    const [r] = extractElements(doc(tall()), VP);
    expect(signatureOf(r!)).toBe('button|button|TOPBTN');
  });
});

describe('extractText：FORM 不整树跳过 + offset 分页（cr-1813）', () => {
  const form = (): N[] => [
    { parent: -1, type: 9, name: '' }, { parent: 0, type: 1, name: 'HTML' }, { parent: 1, type: 1, name: 'BODY' },
    { parent: 2, type: 1, name: 'FORM' },
    { parent: 3, type: 1, name: 'LABEL' }, { parent: 4, type: 3, name: '', text: 'Search' },
    { parent: 3, type: 1, name: 'INPUT', attrs: { placeholder: 'q' } },
    { parent: 3, type: 1, name: 'P' }, { parent: 7, type: 3, name: '', text: 'P in form' },
    { parent: 3, type: 1, name: 'BUTTON' }, { parent: 9, type: 3, name: '', text: 'Go' },
    { parent: 2, type: 1, name: 'P' }, { parent: 11, type: 3, name: '', text: 'After' },
  ];

  it('表单内 label / 段落文本进正文；button 仍跳过', () => {
    const r = extractText(doc(form()), 8000);
    expect(r.text.split('\n')).toEqual(['Search', 'P in form', 'After']);
  });

  it('offset 起读；total / nextOffset 回报；读尽无 nextOffset；截断以 … 结尾', () => {
    const pages = (): N[] => [
      { parent: -1, type: 9, name: '' }, { parent: 0, type: 1, name: 'HTML' }, { parent: 1, type: 1, name: 'BODY' },
      { parent: 2, type: 1, name: 'P' }, { parent: 3, type: 3, name: '', text: 'aaa' },
      { parent: 2, type: 1, name: 'P' }, { parent: 5, type: 3, name: '', text: 'bbb' },
      { parent: 2, type: 1, name: 'P' }, { parent: 7, type: 3, name: '', text: 'ccc' },
    ];
    const first = extractText(doc(pages()), 5, 0);
    expect(first).toMatchObject({ text: 'aaa\nb…', total: 11, nextOffset: 5 });
    const second = extractText(doc(pages()), 5, first.nextOffset);
    expect(second).toMatchObject({ text: 'bb\ncc…', nextOffset: 10 });
    const last = extractText(doc(pages()), 50, 10);
    expect(last.text).toBe('c');
    expect(last.nextOffset).toBeUndefined();
  });
});
