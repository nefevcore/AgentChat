// ============================================================
// ac-client-ui-renderer/client/highlightLines.ts —— 代码文本 → 逐行高亮 HTML
//
// cr-1832：diff / 全文行视图（DiffView）与文件预览（ac-client-ui-workspace
// filePreviewContent）共用的高亮词汇，单源归 renderer（渲染域词汇——
// codeFence.ts 同理；splitHighlightedHtml 自 filePreviewContent 迁入）。
//   · highlightLinesOf —— 整段文本一次高亮 → 逐行 HTML：跨行 <span>（块注释 /
//                        模板串）行尾闭合、行首重开，每行是平衡 HTML 可独立
//                        v-html；语言未注册 / 体量超限 / 高亮异常 → 转义纯文本
//   · splitHighlightedHtml —— 高亮 HTML 按行切分（跨行标签平衡）
//   · markRanges        —— 在高亮 HTML 上按文本区间包裹标注 span（行内变更
//                        区间叠在语法 span 之内——两层独立，GitHub / VS Code 同款）
// ============================================================
import { hljs, ensureHljsLanguage, hljsLanguageVersion } from './hljs-languages.ts';

/** 文本区间：UTF-16 偏移半开区间 [start, end) */
export type TextRange = [number, number];

/** 高亮体量上限（字符）：整段 hljs 高亮是同步主线程工作，兆级文本走转义纯文本 */
export const HIGHLIGHT_MAX_CHARS = 400_000;

/** 转义（与 hljs 输出口径一致：& < > " '——markRanges 据此把实体计 1 字） */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 整段文本 → 逐行高亮 HTML（行数 = text.split('\n').length）。
 * 响应式依赖：调用方在 computed 内调用即订阅 hljsLanguageVersion——冷门语言
 * 动态注册完成后自动重算补齐颜色（「先出内容，后补颜色」）。
 */
export function highlightLinesOf(text: string, lang: string): string[] {
  if (!text) return [];
  void hljsLanguageVersion.value;
  if (!lang || text.length > HIGHLIGHT_MAX_CHARS) return splitHighlightedHtml(escapeHtml(text));
  void ensureHljsLanguage(lang);
  if (!hljs.getLanguage(lang)) return splitHighlightedHtml(escapeHtml(text));
  try {
    return splitHighlightedHtml(hljs.highlight(text, { language: lang }).value);
  } catch {
    return splitHighlightedHtml(escapeHtml(text));
  }
}

/**
 * 按行切分 hljs 高亮 HTML：跨行 <span>（块注释/模板串）行尾闭合、
 * 行首重开——颜色跨行延续且每行是平衡 HTML（可独立 v-html 渲染）。
 * 纯文本（无标签）路径 = 按换行直切。
 */
export function splitHighlightedHtml(html: string): string[] {
  if (!html) return [];
  // 无标签快路径（hljs 不可识别语言 → 纯转义文本）
  if (!html.includes('<')) return html.split('\n');
  const out: string[] = [];
  // 用占位符保护实体（&amp; 等不被行切分破坏——split 不动它们，此处无需处理）
  let openTags: string[] = []; // 未闭合标签栈（跨行延续）
  // 逐字符扫描太慢；按标签与换行 tokenize
  const tokens = html.split(/(<[^>]+>)/);
  let line = '';
  for (const tk of tokens) {
    if (tk === '\n') {
      out.push(openTags.length ? `${line}${openTags.map(() => '</span>').join('')}` : line);
      line = openTags.length ? openTags.join('') : '';
      continue;
    }
    if (tk.startsWith('<')) {
      if (tk.startsWith('</')) {
        openTags.pop(); // hljs 输出规范：闭合与开标签严格配对
      } else if (!tk.endsWith('/>')) {
        openTags.push(tk);
      }
      line += tk;
    } else {
      // 文本 token：可能内含换行（split 只切标签，文本里的 \n 保留）
      const parts = tk.split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) {
          out.push(openTags.length ? `${line}${openTags.map(() => '</span>').join('')}` : line);
          line = openTags.length ? openTags.join('') : '';
        }
        line += parts[i];
      }
    }
  }
  out.push(line);
  return out;
}

/**
 * 在高亮 HTML 上按文本区间包裹 <span class="dv-chg">（文本位 = 解码后的 UTF-16
 * 偏移；标签不计位，&amp; 等实体计 1 字）。区间须升序且互不相交；相邻区间不
 * 嵌套（前闭后开）。区间外的字节原样透传——语法 span 结构不变。
 */
export function markRanges(html: string, ranges: readonly TextRange[]): string {
  if (ranges.length === 0) return html;
  const out: string[] = [];
  let pos = 0; // 当前文本位
  let ri = 0; // 下一个待结算的区间
  let open = false;
  let i = 0;
  // 每个文本位三步：① 终点已到的区间先闭合（紧贴末字符——不把语法闭合标签卷进
  // 区间）② 消费当前位置的全部零宽标签（不计文本位）③ 起点已到的区间在标签之后
  // 开（落在后续语法 span 之内）；然后消费一个文本单元（实体计 1 字）
  while (i <= html.length) {
    while (ri < ranges.length && ranges[ri][1] <= pos) {
      if (open) {
        out.push('</span>');
        open = false;
      }
      ri++;
    }
    while (i < html.length && html[i] === '<') {
      const j = html.indexOf('>', i);
      const end = j < 0 ? html.length : j + 1;
      out.push(html.slice(i, end));
      i = end;
    }
    if (!open && ri < ranges.length && ranges[ri][0] <= pos) {
      out.push('<span class="dv-chg">');
      open = true;
    }
    if (i >= html.length) break;
    const ch = html[i];
    if (ch === '&') {
      const j = html.indexOf(';', i);
      if (j > i && j - i <= 8) {
        out.push(html.slice(i, j + 1));
        i = j + 1;
        pos++;
        continue;
      }
    }
    out.push(ch);
    i++;
    pos++;
  }
  if (open) out.push('</span>');
  return out.join('');
}


