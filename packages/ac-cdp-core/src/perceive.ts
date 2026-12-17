// ============================================================
// ac-cdp-core/src/perceive.ts —— 感知层（M2）
//
// DOMSnapshot.captureSnapshot（扁平索引数组形态）→ 树重建 →
// 交互性过滤 → 可见性（layoutIndex -1 = 未绘制）→ 稳定 ref 编号
// → 序列化（[n]<tag role name> 截断形）。正文抽取：正文密度启发，
// 输出 markdown 化文本（绕过 innerText 对 shadow DOM/虚拟列表的短板）。
//
// cr-1813 2026-12-17 感知-动作环修正：
//   · 坐标系：DOMSnapshot 的 bounds 是文档坐标——旧实现直接当视口坐标做
//     视口过滤与点击，首屏以下元素整体不可达；现减 scrollOffset 得视口
//     坐标，all 模式列出离屏元素（click 侧再 scrollIntoView 重解析）
//   · 交互性：标签/onclick 之外增认 role=button 族、tabindex≥0、
//     cursor:pointer（computedStyles）——框架 addEventListener 挂的
//     可点目标此前不进索引；disabled / 离屏状态随行输出
//   · ref 失稳处置（browser-cdp-plan §10 兑现）：条目携带 backendNodeId，
//     click 时按它当帧重解析 + 签名比对（service 侧），失稳即拒
//   · read 不再整树跳过 FORM（表单页正文残缺）；extractText 支持 offset
// ============================================================
import type { CdpFlatNodes, CdpSnapshotDoc } from './protocol.ts';

export interface RefElement {
  ref: number;
  tag: string;
  role: string;
  name: string;
  /** 视口坐标（点击用：文档坐标 − 文档滚动偏移） */
  x: number;
  y: number;
  /** 视口尺寸（截图标注框用） */
  w: number;
  h: number;
  /** 是否在视口内（all 模式下离屏元素为 false） */
  inView: boolean;
  disabled: boolean;
  /** 后端节点 id（click 侧当帧重解析 + 失稳校验） */
  backendNodeId?: number;
}

/** 重建后的树节点（内部形态） */
interface TreeNode {
  nodeType: number;
  tag: string; // 大写标签名；'#text' 等
  text: string;
  attrs: Map<string, string>;
  bounds?: [number, number, number, number];
  backendNodeId?: number;
  /** computedStyles 请求的 cursor 值（未请求 / 无布局时缺省） */
  cursor?: string;
  children: TreeNode[];
  parent?: TreeNode;
}

const INTERACTIVE_TAGS = new Set([
  'A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'OPTION', 'LABEL',
]);

/** 显式 role 即交互语义（ARIA） */
const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio',
  'switch', 'option', 'textbox', 'combobox', 'slider', 'treeitem', 'spinbutton',
]);

/** 扁平索引数组 → 树（parentIndex 亲代关系；文档序天然保持）。
 * bounds 来自文档级 layout.nodeIndex 倒排（节点下标 → 布局条目）；
 * layout.styles 同序（每个布局条目 computedStyles.length 个值——这里请求了 cursor 一个）。 */
function buildTree(nodes: CdpFlatNodes, strings: string[], layout?: { nodeIndex: number[]; bounds: number[][]; styles?: number[] }): TreeNode | null {
  const n = nodes.parentIndex.length;
  const treeNodes: Array<TreeNode | null> = new Array(n).fill(null);
  // 布局倒排：nodeIndex[i] = 节点下标 → layouts[i].bounds / styles[i]
  const boundsOf = new Map<number, [number, number, number, number]>();
  const cursorOf = new Map<number, string>();
  if (layout) {
    for (let i = 0; i < layout.nodeIndex.length; i++) {
      const b = layout.bounds[i] ?? [];
      if (b.length === 4) boundsOf.set(layout.nodeIndex[i]!, [b[0]!, b[1]!, b[2]!, b[3]!]);
      const s = layout.styles?.[i];
      if (s !== undefined) cursorOf.set(layout.nodeIndex[i]!, String(strings[s] ?? ''));
    }
  }
  let root: TreeNode | null = null;
  for (let i = 0; i < n; i++) {
    const nodeType = nodes.nodeType[i] ?? 0;
    const attrs = new Map<string, string>();
    const raw = nodes.attributes[i] ?? [];
    for (let k = 0; k + 1 < raw.length; k += 2) {
      attrs.set(String(strings[raw[k]] ?? ''), String(strings[raw[k + 1]] ?? ''));
    }
    const textIdx = nodes.textValue?.[i] ?? nodes.nodeValue?.[i] ?? -1;
    const node: TreeNode = {
      nodeType,
      tag: nodeType === 3 ? '#text' : String(strings[nodes.nodeName[i] ?? -1] ?? '').toUpperCase(),
      text: nodeType === 3 ? String(strings[textIdx] ?? '') : '',
      attrs,
      bounds: boundsOf.get(i),
      backendNodeId: nodes.backendNodeId?.[i],
      cursor: cursorOf.get(i),
      children: [],
    };
    treeNodes[i] = node;
    const parent = nodes.parentIndex[i] ?? -1;
    if (parent < 0 || !treeNodes[parent]) root = node;
    else { treeNodes[parent]!.children.push(node); node.parent = treeNodes[parent]!; }
  }
  return root;
}

/** 无障碍角色启发（不调 Accessibility 域——DOM 形状启发够 M2 用） */
function roleOf(tag: string, attrs: Map<string, string>): string {
  const role = attrs.get('role');
  if (role) return role;
  switch (tag) {
    case 'A': return attrs.has('href') ? 'link' : 'generic';
    case 'BUTTON': case 'SUMMARY': return 'button';
    case 'INPUT': {
      const t = attrs.get('type') ?? 'text';
      return t === 'checkbox' || t === 'radio' ? t : ('input_' + t);
    }
    case 'SELECT': return 'combobox';
    case 'TEXTAREA': return 'textbox';
    case 'OPTION': return 'option';
    default: return 'generic';
  }
}

/** 可点容器（button / a / [role=button] / [tabindex]）——其子节点不单独进索引（点子节点 = 点容器，重复条目只是噪声） */
function clickableAncestor(node: TreeNode): TreeNode | undefined {
  for (let p = node.parent; p; p = p.parent) {
    const t = p.tag;
    if (t === 'BUTTON' || t === 'A' || t === 'LABEL' || t === 'SUMMARY' || (p.attrs.has('role') && INTERACTIVE_ROLES.has(p.attrs.get('role')!)) || p.attrs.has('tabindex')) return p;
  }
  return undefined;
}

/** 节点可读名（aria-label > alt > title > placeholder > 自有文本首段） */
function nameOf(node: TreeNode): string {
  const pick = node.attrs.get('aria-label') ?? node.attrs.get('alt') ?? node.attrs.get('title') ?? node.attrs.get('placeholder');
  if (pick) return pick;
  for (const c of node.children) {
    if (c.nodeType === 3 && c.text.trim()) return c.text.trim();
  }
  // 无直接文本子节点（<button><span>开机</span></button>——框架组件常态）：回退完整文本，空白折叠
  return node.children.map((c) => collectNodeText(c)).join('').replace(/\s+/g, ' ').trim();
}

function collectNodeText(node: TreeNode): string {
  return node.nodeType === 3 ? node.text : node.children.map(collectNodeText).join('');
}

/**
 * 交互性判定：交互标签 / onclick 属性 / tabindex≥0 / 交互 role / cursor:pointer。
 * 框架（Vue/React）用 addEventListener 挂的点击在 DOM 属性上不可见，cursor 样式
 * 是它们最常见的可点标识。
 */
function isInteractive(node: TreeNode): boolean {
  if (INTERACTIVE_TAGS.has(node.tag)) return true;
  const a = node.attrs;
  if (a.has('onclick')) return true;
  if (a.has('tabindex') && a.get('tabindex') !== '-1') return true;
  const role = a.get('role');
  if (role && INTERACTIVE_ROLES.has(role)) return true;
  return node.cursor === 'pointer';
}

const MAX_REFS = 100;
const MAX_REFS_ALL = 300;
const NAME_TRUNCATE = 60;

function inViewport(b: [number, number, number, number], vp: { width: number; height: number }): boolean {
  const [x, y, w, h] = b;
  if (w <= 0 || h <= 0) return false;
  return x < vp.width && y < vp.height && x + w > 0 && y + h > 0;
}

export interface ExtractElementsOptions {
  /** 列出离屏元素（视口过滤关闭；上限升至 300） */
  all?: boolean;
  /** 条目上限（缺省：视口模式 100 / all 模式 300） */
  max?: number;
}

/** 从快照提取可交互元素索引（缺省视口内、有 layout、非隐藏；ref 从 1 起文档序；坐标为视口系） */
export function extractElements(doc: CdpSnapshotDoc, viewport: { width: number; height: number }, opts: ExtractElementsOptions = {}): RefElement[] {
  const strings = doc.strings;
  const entry = doc.documents.at(0);
  if (!entry) return [];
  const sx = entry.scrollOffsetX ?? 0;
  const sy = entry.scrollOffsetY ?? 0;
  const root = buildTree(entry.nodes, strings, entry.layout);
  const cap = opts.max ?? (opts.all ? MAX_REFS_ALL : MAX_REFS);
  const out: RefElement[] = [];
  const walk = (node: TreeNode | null): void => {
    if (!node || out.length >= cap) return;
    if (node.nodeType === 1) {
      // 容器内可点子节点（button 里的 svg / span）不单独列：nameOf 只读自有文本，子节点拿不到容器名
      if (node.bounds && isInteractive(node) && !clickableAncestor(node)) {
        const [bx, by, bw, bh] = node.bounds;
        const view: [number, number, number, number] = [bx - sx, by - sy, bw, bh];
        const inView = inViewport(view, viewport);
        if ((opts.all || inView) && bw > 0 && bh > 0) {
          const name = nameOf(node);
          if (name || node.tag !== 'LABEL') {
            out.push({
              ref: out.length + 1,
              tag: node.tag.toLowerCase(),
              role: roleOf(node.tag, node.attrs),
              name: name.length > NAME_TRUNCATE ? name.slice(0, NAME_TRUNCATE) + '…' : name,
              x: Math.round(view[0] + bw / 2),
              y: Math.round(view[1] + bh / 2),
              w: Math.round(bw),
              h: Math.round(bh),
              inView,
              disabled: node.attrs.has('disabled') || node.attrs.get('aria-disabled') === 'true',
              ...(node.backendNodeId !== undefined ? { backendNodeId: node.backendNodeId } : {}),
            });
          }
        }
      }
    }
    for (const c of node.children) walk(c);
  };
  walk(root);
  return out;
}

/** 元素索引序列化（LLM 可读行；role 与 tag 本义同则省略——button/button 冗余） */
const IMPLICIT_ROLE: Record<string, string> = { button: 'button', combobox: 'combobox', textbox: 'textbox', option: 'option', input_checkbox: 'checkbox', input_radio: 'radio' };
const isImplicitRole = (tag: string, role: string): boolean => IMPLICIT_ROLE[tag] === role || (tag === 'input' && role.startsWith('input_'));
export function serializeElements(refs: RefElement[], opts: { coords?: boolean } = {}): string[] {
  return refs.map((e) =>
    `[${e.ref}] <${e.tag}${e.role !== 'generic' && !isImplicitRole(e.tag, e.role) ? ` role=${e.role}` : ''}>${e.name ? ` ${e.name}` : ''}` +
    `${e.disabled ? ' [disabled]' : ''}${e.inView ? '' : ' [offscreen]'}${opts.coords ? ` @${e.x},${e.y}` : ''}`,
  );
}

/** 条目签名（tag|role|name）——click 侧当帧重取后比对，判 ref 是否失稳 */
export function signatureOf(ref: RefElement): string {
  return `${ref.tag}|${ref.role}|${ref.name}`;
}

// ── 正文抽取（read）──────────────────────────────────────────

export interface ExtractedText {
  text: string;
  title: string;
  /** 全文长度（offset 分页用） */
  total: number;
  /** 还有后续时的下一页起点（读尽 = 缺省） */
  nextOffset?: number;
}

/**
 * 正文抽取（正文密度启发）：跳过 script/style/nav/header/footer/aside/
 * noscript/svg/iframe/button/select，保留标题层级与链接文本的 markdown 化
 * （# 前缀 / [text](url)）。FORM 不整树跳过（cr-1813：表单页正文残缺）。
 * offset 起读（长文分页），total / nextOffset 回报全文长度与下一页。
 */
export function extractText(doc: CdpSnapshotDoc, maxLen: number, offset = 0): ExtractedText {
  const strings = doc.strings;
  const docEntry = doc.documents.at(0);
  if (!docEntry) return { text: '', title: '', total: 0 };
  const title = docEntry.title !== undefined ? String(strings[docEntry.title] ?? '') : '';
  const start = Math.max(0, Math.floor(offset));
  const root = buildTree(docEntry.nodes, strings, docEntry.layout);
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IFRAME', 'TEMPLATE', 'NAV', 'HEADER', 'FOOTER', 'ASIDE', 'BUTTON', 'SELECT', 'HEAD']);
  const lines: string[] = [];
  // 累计文本预算（早停阈值：start + maxLen*2，防超长页整树遍历）——
  // 逐行累加替代每节点 join 全量重算（O(n²)→O(n)，merge 尾段仍兜底截断）
  let collected = 0;

  const collectText = (node: TreeNode): string =>
    node.nodeType === 3 ? node.text : node.children.map(collectText).join('');

  const walk = (node: TreeNode | null): void => {
    if (!node || collected > start + maxLen * 2) return;
    if (node.nodeType === 3) {
      const t = node.text.trim();
      if (t) { lines.push(t); collected += t.length; }
      return;
    }
    if (node.nodeType !== 1) {
      for (const c of node.children) walk(c); // document(9)/fragment(11)：深入
      return;
    }
    if (skip.has(node.tag)) return;
    const heading = /^H([1-6])$/.exec(node.tag);
    if (heading) {
      const inner = collectText(node).trim();
      if (inner) { lines.push('#'.repeat(Number(heading[1])) + ' ' + inner); collected += inner.length + 2; }
      return;
    }
    const href = node.attrs.get('href');
    if (node.tag === 'A' && href) {
      const inner = collectText(node).trim();
      if (inner) {
        lines.push('[' + inner + '](' + (href.startsWith('javascript:') ? '' : href) + ')');
        collected += inner.length + href.length + 4;
        return;
      }
    }
    if (node.tag === 'P' || node.tag === 'LI' || node.tag === 'BLOCKQUOTE' || node.tag === 'PRE' || node.tag === 'TD' || node.tag === 'TH' || node.tag === 'LABEL') {
      const inner = collectText(node).replace(/\s+/g, ' ').trim();
      if (inner) { lines.push(node.tag === 'LI' ? '- ' + inner : inner); collected += inner.length + 2; }
      return;
    }
    if (node.tag === 'BR') { lines.push(''); return; }
    for (const c of node.children) walk(c);
  };

  walk(root);
  const merged: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t) {
      if (merged.length && merged[merged.length - 1] !== '') merged.push('');
      continue;
    }
    merged.push(t);
  }
  while (merged.length && merged[merged.length - 1] === '') merged.pop();
  const full = merged.join('\n');
  const page = full.slice(start, start + maxLen);
  const nextOffset = start + page.length;
  return {
    text: nextOffset < full.length ? page + '…' : page,
    title,
    total: full.length,
    ...(nextOffset < full.length ? { nextOffset } : {}),
  };
}
