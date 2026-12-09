// ============================================================
// ac-edit-core/src/syntax-check.ts —— 写回前轻量语法预检（fail-fast）
//
// 事故背景（docs/design/archive/ops/edit-tool-incident-report.md §2.3）：替换后的内容不经
// 任何语法检查直接写回——TS 文件 interface 未闭合一类结构损坏要到下一轮
// typecheck 才暴露，而那时调用方已基于损坏文件继续编辑，连环二次破坏。
// 本模块按扩展名做写回前校验，失败即拒绝写回、文件保持原状。
//
// 范围：
//   .json  → JSON.parse 严格校验（tsconfig*.json / jsconfig.json / .jsonc 按 JSONC：去注释与尾逗号后解析）
//   .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts → typescript 解析器裁决（仅语法层，不做类型检查）
//   .vue   → 顶层 <script> 块同上；<style> 块括号配平；模板段是 HTML，不参与
//   .css/.scss → 括号配平
//   其余   → 不校验（返回 null 放行）
//
// 两层校验的分工（cr-1685）：括号配平是字符串/模板/注释/正则感知的单遍状态机，
// 看不见括号之外的损坏（关键字误用、非法字符——账本 30 例漏检全是这类），且有
// 启发式盲区（正则/除号）；真实解析器两者都能断，但只对它认识的方言有发言权。
// 所以 JS/TS 以解析器为准，解析器无发言权时（装不上 / 过大 / 编辑前就解析不过）
// 退回括号配平。两层共用同一条基线规则：文件编辑前已是损坏态时放行（修复编辑
// 不该被旧伤锁死）。
// ============================================================

import type { DiagnosticMessageChain, ScriptKind } from 'typescript';

/** 语法预检结果：null = 放行（无校验 / 通过 / 判定修复编辑） */
export interface SyntaxCheckResult {
  /** 拒绝原因（调用方原样转成编辑错误） */
  reason: string;
}

/** 按 JSONC 读的配置文件：消费方（tsc / Vite / 语言服务）接受注释与尾逗号 */
const JSONC_FILE_RE = /(?:^|[\\/])(?:tsconfig|jsconfig)[^\\/]*\.json$/i;

const PAIRED_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css', '.scss',
]);

/**
 * 写回前语法预检。返回 null 放行写回；返回 reason 则拒绝编辑、文件保持原状。
 */
export async function syntaxCheckBeforeWrite(
  filePath: string,
  before: string,
  after: string,
): Promise<SyntaxCheckResult | null> {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();

  if (ext === '.json' || ext === '.jsonc') {
    // 其余 .json 的消费方一律读严格 JSON（package.json 带注释 = pnpm 装不上——账本实锤，照拦）
    const check = (s: string) => jsonCheck(ext === '.jsonc' || JSONC_FILE_RE.test(filePath) ? jsoncToStrictJson(s) : s);
    const r = check(after);
    if (r === null) return null;
    // 基线也解析失败 → 判定修复编辑，放行（与配平预检同语义）
    return check(before) !== null ? null : r;
  }
  if (ext === '.vue') return sfcCheck(filePath, before, after);
  if (PAIRED_EXTS.has(ext)) {
    if (TS_PARSE_EXTS.has(ext)) {
      const parsed = await parseCheck(filePath, ext, before, after);
      if (parsed !== FALLBACK) return parsed;
    }
    return pairedCheck(before, after);
  }
  return null;
}

// ============================================================
// JSON / JSONC
// ============================================================

function jsonCheck(content: string): SyntaxCheckResult | null {
  if (content.trim().length === 0) return null; // 空文件视为待写状态，放行
  try {
    JSON.parse(content);
    return null;
  } catch (e) {
    return { reason: `JSON 解析失败（${e instanceof Error ? e.message : String(e)}）。` };
  }
}

/** JSONC → 严格 JSON：剥注释 + 去尾逗号 */
function jsoncToStrictJson(text: string): string {
  return dropTrailingCommas(stripJsonComments(text));
}

/** 去尾逗号（`,]` / `,}`）；字符串感知（`, }` 可以是字符串内容） */
function dropTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

/** 剥 // 与块注释（保留字符串字面量内的注释符） */
function stripJsonComments(text: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    const next = text.at(i + 1);
    if (inString) {
      out += c;
      if (c === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i = Math.min(i + 2, text.length);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// ============================================================
// 括号配平（字符串/模板/注释/正则感知的单遍状态机）
// ============================================================

/**
 * 栈项：'(' | '[' | '{' —— 普通括号；'T' —— 模板字面量内部；
 * 'P' —— 模板 ${ 占位符表达式（其内的 } 闭合占位符而非普通花括号）。
 * 栈元素带开启下标（{ ch, pos }）——报错时换算成「第 N 行第 C 列 + 行预览」，
 * 裸字符下标（如「位置 124732」）对人与模型均不可读。
 */
type StackEntry = '(' | '[' | '{' | 'T' | 'P';

/** 配平扫描的出错点：下标 + 人话描述（定位文案由调用方按自己的坐标基准渲染） */
interface ScanError {
  pos: number;
  message: string;
}

/** 配平扫描：返回出错点（null = 配平） */
function pairedScan(content: string): ScanError | null {
  const stack: Array<{ ch: StackEntry; pos: number; ctrl?: boolean }> = [];
  let inTemplate = false; // 当前在模板内部（只认 ` ${ \）
  let prev = ''; // 上一个有意义字符（正则/除号判定）
  let afterControl = false; // 上一个有意义字符是否刚闭合了 if/for/while/with 的条件括号

  let i = 0;
  while (i < content.length) {
    const c = content[i];

    if (inTemplate) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        if (stack.pop()?.ch !== 'T') return { pos: i, message: '模板字面量闭合错配' };
        inTemplate = false;
        prev = '`';
        i++;
        continue;
      }
      if (c === '$' && content[i + 1] === '{') {
        stack.push({ ch: 'P', pos: i }); // 占位符表达式按代码扫描
        inTemplate = false;
        prev = '{';
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // —— 代码模式 ——
    if (c === '/' && content[i + 1] === '/') {
      i = skipLineComment(content, i);
      continue; // '\n' 留给主循环按空白处理
    }

    if (c === '/' && content[i + 1] === '*') {
      i = skipBlockComment(content, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipQuoted(content, i, c);
      prev = '"';
      continue;
    }
    if (c === '`') {
      stack.push({ ch: 'T', pos: i });
      inTemplate = true;
      i++;
      continue;
    }
    if (c === '/' && isRegexStart(content, i, prev, afterControl)) {
      i = skipRegex(content, i);
      prev = '/';
      continue;
    }

    let ctrlClosed = false; // 本字符闭合了控制关键字的条件括号
    if (c === '(' || c === '[' || c === '{') {
      stack.push({ ch: c, pos: i, ctrl: c === '(' && CONTROL_KEYWORDS.has(wordBefore(content, i)) });
    } else if (c === ')' || c === ']') {
      const top = stack.pop();
      if (!top || top.ch !== (c === ')' ? '(' : '[')) {
        return top === undefined
          ? { pos: i, message: `'${c}' 无对应开括号` }
          : { pos: i, message: `'${c}' 与 ${describeStackTop(top.ch)} 不配对` };
      }
      ctrlClosed = c === ')' && top.ctrl === true;
    } else if (c === '}') {
      const top = stack.pop();
      if (top?.ch === 'P') {
        inTemplate = true; // 占位符结束 → 回模板内部
      } else if (top?.ch === '{') {
        // 正常闭合
      } else if (top === undefined) {
        return { pos: i, message: "'}' 无对应开括号" };
      } else {
        return { pos: i, message: `'}' 与 ${describeStackTop(top.ch)} 不配对` };
      }
    }

    if (!/\s/.test(c)) {
      prev = c;
      afterControl = ctrlClosed;
    }
    i++;
  }

  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    return {
      pos: top.pos,
      message: top.ch === 'T' ? '模板字面量未闭合' : `${describeStackTop(top.ch)} 未闭合（其后直至结尾未见配对闭括号）`,
    };
  }
  return null;
}

/** 栈记号进报错文案的人话形态（'T'/'P' 是内部记号，不能裸进消息） */
function describeStackTop(ch: StackEntry): string {
  if (ch === 'T') return '模板字面量 `';
  if (ch === 'P') return '模板占位符 ${';
  return `'${ch}'`;
}

/** 出错点 → 「第 N 行第 C 列（该行内容预览）：描述」 */
function describeScanError(content: string, err: ScanError): string {
  return `${locate(content, err.pos)}：${err.message}`;
}

/** 字符下标 → 「第 N 行第 C 列（该行内容预览）」；行号与 read 工具同口径（1 起） */
function locate(content: string, pos: number): string {
  let line = 1;
  let lineStart = 0;
  for (let j = 0; j < pos && j < content.length; j++) {
    if (content[j] === '\n') {
      line++;
      lineStart = j + 1;
    }
  }
  let lineEnd = content.indexOf('\n', lineStart);
  if (lineEnd === -1) lineEnd = content.length;
  const text = content.slice(lineStart, lineEnd).trim();
  const preview = text.length > 40 ? `${text.slice(0, 40)}…` : text;
  const at = `第 ${line} 行第 ${pos - lineStart + 1} 列`;
  return preview ? `${at}（${preview}）` : at;
}

/** 其后只能接表达式、不可能接除号的关键字（`return /re/`、`case /re/:`、`typeof /re/`） */
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await', 'throw',
]);

/** 带条件括号的控制关键字：`if (c) /re/.test(x)`——条件括号后的 `/` 必为正则（语句不能以除号起头） */
const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'with']);

/** pos 前紧邻的词（跳过其间空白）；非标识符或经 `.` 访问的属性名（`a.return / 2`）→ 空串 */
function wordBefore(content: string, pos: number): string {
  let end = pos;
  while (end > 0 && /\s/.test(content[end - 1])) end--;
  let start = end;
  while (start > 0 && /[\w$]/.test(content[start - 1])) start--;
  if (start === end || content[start - 1] === '.') return '';
  return content.slice(start, end);
}

/**
 * 正则/除号判定（cr-1685）：前一有意义字符是操作数结尾（标识符/右括号/引号）→ 除号。
 * 两处例外按正则处理——账本实锤的误拦源：`return /^\s*…\(/.test(src)` 里的 `\(`
 * 被当代码扫描，栈里多出一个永不闭合的 `(`，合法编辑被拒。
 */
function isRegexStart(content: string, pos: number, prev: string, afterControl: boolean): boolean {
  if (!prev) return true; // 文件开头
  if (afterControl) return true;
  if (!/[\w$]/.test(prev)) return !/[)\]'"`]/.test(prev);
  return REGEX_KEYWORDS.has(wordBefore(content, pos));
}

/** 跳过 // 行注释，返回换行符下标（留给调用方按空白处理） */
function skipLineComment(content: string, start: number): number {
  let i = start;
  while (i < content.length && content[i] !== '\n') i++;
  return i;
}

/** 跳过块注释，返回闭合符之后的位置（未闭合则到文件尾） */
function skipBlockComment(content: string, start: number): number {
  let i = start + 2;
  while (i + 1 < content.length && !(content[i] === '*' && content[i + 1] === '/')) i++;
  return Math.min(i + 2, content.length);
}

/** 跳过字符串字面量，返回下一个待处理位置（闭合引号之后） */
function skipQuoted(content: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < content.length) {
    const c = content[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    if (c === '\n') return i; // 未闭合：按行止（宽松），'\n' 留给主循环
    i++;
  }
  return i;
}

/** 跳过正则字面量（含字符类），返回下一个待处理位置 */
function skipRegex(content: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < content.length) {
    const c = content[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '\n') return i; // 跨行按未闭合正则宽松处理
    if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') {
      inClass = true;
    } else if (c === '/') {
      return i + 1;
    }
    i++;
  }
  return i;
}

/** 配平裁决：编辑后配平 → null；基线也坏 → null（放行修复编辑）；否则返回编辑后内容的出错点 */
function pairedVerdict(before: string, after: string): ScanError | null {
  const err = pairedScan(after);
  if (err === null) return null;
  return pairedScan(before) !== null ? null : err;
}

/** 配平类扩展名：编辑后配平失败 + 基线通过 → 拒绝；基线也失败 → 判修复编辑放行 */
function pairedCheck(before: string, after: string): SyntaxCheckResult | null {
  const err = pairedVerdict(before, after);
  if (err === null) return null;
  return {
    reason:
      `括号配平预检失败：${describeScanError(after, err)}。` +
      `行号按编辑后内容计（未写盘，现盘文件保持原状）；old_string 可能匹配错位。`,
  };
}

// ============================================================
// 真实解析器（typescript，仅语法层——不做类型检查）
// ============================================================

/** 由解析器裁决的文件类型（.vue 的 <script> 块按 lang 属性折算进来） */
const TS_PARSE_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

/** 超过此字符数不解析（生成物/打包产物：单次解析上百毫秒）——退回括号配平 */
const PARSE_MAX_CHARS = 2_000_000;

/** parseCheck 的第三种结论：解析器对这份文件没有发言权，交括号配平裁决 */
const FALLBACK = 'fallback';

type TsModule = typeof import('typescript');

let tsLoader: Promise<TsModule | null> | null = null;

/**
 * 懒加载 typescript：冷加载约 230ms、常驻 +40MB——只在实际校验代码文件的进程里
 * 付一次，不进启动路径。加载失败不致命：按「无发言权」降级为括号配平。
 */
function loadTs(): Promise<TsModule | null> {
  tsLoader ??= import('typescript')
    .then((m) => {
      const mod = m as Partial<TsModule> & { default?: TsModule };
      return mod.default ?? (mod as TsModule);
    })
    .catch((e: unknown) => {
      console.warn(`[ac-edit-core] typescript 加载失败——语法预检降级为括号配平：${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
  return tsLoader;
}

/** 解析方言：按扩展名 */
function scriptKind(ts: TsModule, ext: string): ScriptKind {
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** createSourceFile 的语法诊断（公开类型未声明该字段，运行时自 TS 1.x 稳定存在；
 *  公开替代 transpileModule 要连打印一起做，单次成本约两倍） */
interface ParsedSource {
  parseDiagnostics: Array<{ start?: number; messageText: string | DiagnosticMessageChain }>;
}

/**
 * 解析裁决：编辑后解析无错 → 放行（null）；编辑前解析无错而编辑后有错 → 拒绝，
 * 报首条诊断（其余多为连锁反应）。其余情况返回 FALLBACK：装不上 / 过大 /
 * 编辑前就解析不过（这份文件的方言不归解析器管）。block = 这段文本所在的容器
 * （.vue 的块体及其在全文中的起始下标）——给了就按全文坐标报行号。
 */
async function parseCheck(
  filePath: string,
  ext: string,
  before: string,
  after: string,
  block?: { text: string; offset: number },
): Promise<SyntaxCheckResult | null | typeof FALLBACK> {
  if (before.length > PARSE_MAX_CHARS || after.length > PARSE_MAX_CHARS) return FALLBACK;
  const ts = await loadTs();
  if (ts === null) return FALLBACK;
  const diagsOf = (text: string) =>
    (ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind(ts, ext)) as unknown as ParsedSource).parseDiagnostics;
  const diags = diagsOf(after);
  if (diags.length === 0) return null;
  if (diagsOf(before).length > 0) return FALLBACK;
  const first = diags[0];
  const message = ts.flattenDiagnosticMessageText(first.messageText, ' ').replace(/\.$/, '');
  const rest = diags.length > 1 ? `（另有 ${diags.length - 1} 处报错，多为连锁反应——先修第一处）` : '';
  return {
    reason:
      `语法解析失败：${locate(block?.text ?? after, (block?.offset ?? 0) + (first.start ?? 0))}：${message}${rest}。` +
      `行号按编辑后内容计（未写盘，现盘文件保持原状）。`,
  };
}


// ============================================================
// .vue 单文件组件：按顶层块校验
// ============================================================

/** 顶层块（行首的 <script|style …>…</tag>——缩进的出现在模板里，不算） */
const SFC_BLOCK_RE = /^[ \t]*<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gm;
const SFC_OPEN_RE = /^[ \t]*<(script|style)\b/gm;

interface SfcBlock {
  tag: string;
  /** 同类第 n 块（`script#0`）——编辑前后据此配对取基线 */
  key: string;
  /** 开标签在全文中的下标 */
  open: number;
  /** 块体在全文中的起始下标 */
  start: number;
  text: string;
  /** <script lang="…">；无则空串（按 JS 解析） */
  lang: string;
}

function sfcBlocks(text: string): SfcBlock[] {
  const out: SfcBlock[] = [];
  const seen = new Map<string, number>();
  for (const m of text.matchAll(SFC_BLOCK_RE)) {
    const tag = m[1];
    out.push({
      tag,
      key: `${tag}#${seen.get(tag) ?? 0}`,
      open: m.index,
      start: m.index + m[0].indexOf('>') + 1,
      text: m[2],
      lang: /\blang\s*=\s*["']?([\w-]+)/.exec(m[0])?.[1] ?? '',
    });
    seen.set(tag, (seen.get(tag) ?? 0) + 1);
  }
  return out;
}

/** 丢了闭标签的顶层块（块体因此配不出来——不能因此免检） */
function unclosedSfcOpens(text: string): Array<{ tag: string; pos: number }> {
  const closed = new Set(sfcBlocks(text).map((b) => b.open));
  const out: Array<{ tag: string; pos: number }> = [];
  for (const m of text.matchAll(SFC_OPEN_RE)) {
    if (!closed.has(m.index)) out.push({ tag: m[1], pos: m.index });
  }
  return out;
}

/** <script> 的 lang 属性 → 解析方言对应的扩展名 */
const SFC_LANG_EXT: Record<string, string> = { ts: '.ts', mts: '.ts', tsx: '.tsx', jsx: '.jsx' };

/**
 * .vue 校验：模板段是 HTML（属性值可跨行、{{ }} 插值），不参与；只看顶层块，同类
 * 第 n 块互为基线。<script> 交给真实解析器（无发言权时退回括号配平），<style>
 * 只做括号配平。账本实锤（cr-1685）：整文件按脚本扫描时，跨行属性值
 * :class="{ … }" 的换行被当成未闭合字符串，吞掉其中的 { → 误报「} 无对应开括号」。
 */
async function sfcCheck(filePath: string, before: string, after: string): Promise<SyntaxCheckResult | null> {
  const base = new Map(sfcBlocks(before).map((b) => [b.key, b.text]));
  // 顶层块丢了闭标签：编辑前同样丢过 → 放行（修复编辑不被旧伤锁死）
  const unclosed = unclosedSfcOpens(after);
  if (unclosed.length > 0 && unclosedSfcOpens(before).length === 0) {
    const u = unclosed[0];
    return {
      reason:
        `括号配平预检失败：${locate(after, u.pos)}：<${u.tag}> 块未闭合（其后未见 </${u.tag}>）。` +
        `行号按编辑后内容计（未写盘，现盘文件保持原状）。`,
    };
  }
  for (const b of sfcBlocks(after)) {
    const prev = base.get(b.key) ?? '';
    if (b.tag === 'script') {
      const parsed = await parseCheck(filePath, SFC_LANG_EXT[b.lang] ?? '.js', prev, b.text, { text: after, offset: b.start });
      if (parsed !== FALLBACK) {
        if (parsed !== null) return parsed;
        continue; // 解析器放行即为定论——括号扫描对脚本块的启发式没有否决权
      }
    }
    const err = pairedVerdict(prev, b.text);
    if (err) {
      return {
        reason:
          `括号配平预检失败：<${b.tag}> 块内 ${describeScanError(after, { pos: b.start + err.pos, message: err.message })}。` +
          `行号按编辑后内容计（未写盘，现盘文件保持原状）。`,
      };
    }
  }
  return null;
}

// ============================================================
// 增量诊断：拒绝原因的补充线索（只提示，不参与放行判定）
// ============================================================

/**
 * old_string → new_string 的增量线索（cr-1685）。账本 110 例 JS/TS 真错里：85 例
 * 括号计数对不上（少写/多写闭括号），20 例括号没少、是字符串里的裸换行把其后
 * 代码吞成了字符串内容。括号只数不判语境（字符串/注释里的也计入），且只列净差
 * 不为零的括号对——成对平衡的插入/删除（大段新增代码）不是线索。
 */
export function editDeltaHint(oldText: string, newText: string): string {
  const count = (s: string, ch: string) => s.split(ch).length - 1;
  const lines: string[] = [];
  const changed = (['()', '[]', '{}'] as const).filter(
    ([o, c]) => count(oldText, o) - count(oldText, c) !== count(newText, o) - count(newText, c),
  );
  if (changed.length > 0) {
    lines.push(
      `括号计数（old_string→new_string）：${changed.map(([o, c]) => `${o} ${count(oldText, o)}→${count(newText, o)}、${c} ${count(oldText, c)}→${count(newText, c)}`).join('；')}`,
    );
  }
  // 片段起点若本就在字符串里（如模板字面量内的撇号），old/new 会同样被判未闭合——基线比对压掉
  const line = unterminatedStringLine(newText);
  if (line > 0 && unterminatedStringLine(oldText) === 0) {
    lines.push(`new_string 第 ${line} 行：字符串未闭合即换行（字符串里的换行须写成 \\n 转义，或改用反引号模板字面量）`);
  }
  return lines.join('\n');
}

/** 片段里首个「未闭合即换行」的字符串所在行（1 起）；无则 0 */
function unterminatedStringLine(text: string): number {
  let prev = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (c === '"' || c === "'") {
      const end = skipQuoted(text, i, c);
      if (text[end] === '\n') return text.slice(0, i).split('\n').length;
      i = end;
      prev = '"';
      continue;
    }
    if (c === '/' && isRegexStart(text, i, prev, false)) {
      i = skipRegex(text, i);
      prev = '/';
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return 0;
}
