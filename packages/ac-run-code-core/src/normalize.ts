// ============================================================
// ac-run-code-core/src/normalize.ts —— 源码词法归一（可擦除 TS 前置层）
//
// 模型源码常见语感漂移的确定性救活（cr-59 # 注释归一起源；本文件
// 自 worker.ts 迁入并扩展——worker 顶层执行 main()，纯函数须住纯库
// 才可单测；prompt.ts/tool.ts 已同包引用先例，bundle 经 esbuild 打包
// workspace 依赖，dev/bundle 双形态无差）。
//
// 全部纯函数：零 cordis/node:worker_threads 依赖，共享 lexicalRegionEnd
// 词法骨架——改写器逐字符走查与掩蔽器 maskLexicalRegions 同一判定单源
//（cr-1652 起 findBannedModuleSyntax 亦经掩蔽器消费骨架，不再自带剥除扫描）。
// ============================================================
// ── 词法骨架 + # 注释规范化（cr-59）──

/**
 * 正则字面量结束索引（cr-1651）：src[start] 为起始 `/`，按正则语法手写扫描——
 * 首个未转义、不在字符类 [`…`] 内的 `/` 即结束，后随 flag 字母；不跨行。
 * 旧实现用单条大正则识别：字符类 `[^*\n\\[…\r]` 排除 `*` 且贪婪回溯到
 * 行内最后一个 `/`——`/ab.*$/` 这类含 `*` 的正则识别失败，结束斜杠被当新
 * 正则起点、吞到同行字符串内的 `/`，引号奇偶翻转 → normalizeStringNewlines
 * 把跨行代码当含裸换行的串改写（近 15 天账本全模型 84 次合法程序被改坏）。
 * 与 V8 一致的边界：空正则 `//` 是行注释（由调用方分支处理，不进本函数）；
 * 起始 `/` 后紧跟 `*` 为块注释（同上）。返回 undefined = 不是正则字面量。
 */
export function regexLiteralEnd(src: string, start: number): number | undefined {
  let j = start + 1;
  let inClass = false;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') { j += 2; continue; }
    if (ch === '\n' || ch === '\r') return undefined;
    if (inClass) { if (ch === ']') inClass = false; }
    else if (ch === '[') inClass = true;
    else if (ch === '/') {
      j += 1;
      while (j < src.length && /[a-z]/.test(src[j])) j += 1;
      return j;
    }
    j += 1;
  }
  return undefined;
}

/** 其后可接正则字面量的关键字（操作数位置） */
const KEYWORDS_BEFORE_REGEX = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await', 'throw',
]);

/**
 * `/` 是否为正则字面量起点（cr-1651 除法消歧）：按前一有效 token 判——
 * 操作数结尾（标识符非关键字 / 数字 / `)` / `]` / 字符串结束 / 上一个正则
 * 结束）→ 除法（false）；运算符 / 括号开头 / 关键字 / 文件头 → 正则（true）。
 * `)` 后接正则（`if (x) /re/.test(y)`）与 `}` 后接正则均按除法——误判方向是
 * 「不吞」（区域不被跳过，交给逐字符走查），零破坏。
 */
export function isRegexStartPosition(src: string, start: number): boolean {
  let j = start - 1;
  while (j >= 0 && /\s/.test(src[j])) j -= 1;
  if (j < 0) return true;
  const c = src[j];
  if (/[\w$]/.test(c)) {
    let k = j;
    while (k > 0 && /[\w$]/.test(src[k - 1])) k -= 1;
    return KEYWORDS_BEFORE_REGEX.has(src.slice(k, j + 1));
  }
  if (c === ')' || c === ']' || c === '"' || c === "'" || c === '`' || c === '/' || c === '}') return false;
  return true;
}

/**
 * 词法骨架：src[i] 起若为字符串/模板/正则字面量或注释，返回其结束索引
 * （region 恰含首尾界定符）；否则返回 i。正则/除法二义按启发式判——
 * 误读仅导致该段被整体跳过（调用方按原文透传，零破坏）。
 */
export function lexicalRegionEnd(src: string, i: number): number {
  const c = src[i];
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < src.length && src[j] !== c) {
      if (src[j] === '\\') j += 1;
      j += 1;
    }
    return Math.min(j + 1, src.length);
  }
  if (c === '`') {
    let j = i + 1;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') return j + 1;
      if (src[j] === '$' && src[j + 1] === '{') {
        // 插值段：嵌套深度走到配对 }——其间的字符串/模板/注释整段跳过
        //（改写器会变更源码，插值内文本零触碰）
        let depth = 1;
        let k = j + 2;
        while (k < src.length && depth > 0) {
          const ch = src[k];
          if (ch === '{') depth += 1;
          else if (ch === '}') depth -= 1;
          else if (ch === '"' || ch === "'" || ch === '`' || (ch === '/' && (src[k + 1] === '/' || src[k + 1] === '*'))) {
            const sub = lexicalRegionEnd(src, k);
            k = sub > k ? sub : k + 1;
            continue;
          }
          k += 1;
        }
        j = k;
        continue;
      }
      j += 1;
    }
    return src.length;
  }
  if (c === '/' && src[i + 1] === '/') {
    const nl = src.indexOf('\n', i);
    return nl === -1 ? src.length : nl + 1;
  }
  if (c === '/' && src[i + 1] === '*') {
    const close = src.indexOf('*/', i + 2);
    return close === -1 ? src.length : close + 2;
  }
  if (c === '/') {
    // 除法消歧（cr-1651）：前一有效 token 是操作数结尾（标识符/字面量/`)`/`]`）
    // 则为除法，不是正则起点——`(p.c / p.s)` 曾被吞成正则字面量（账本
    // 修复正则分支后仍残留的 25 例 B 类全部为此形态）。`return /re/` 类
    // 关键字后仍判正则起点。
    if (isRegexStartPosition(src, i)) {
      const end = regexLiteralEnd(src, i);
      if (end !== undefined) return end;
    }
  }
  return i;
}

/**
 * # → // 规范化。# 非 TS 注释符（私有字段除外）——shell/Python 语感
 * 漂移混入即校验失败；中文 # 注释更会骗过擦除、在 V8 编译才挂且报错无
 * 行号（实测），模型无从定位学习。擦除前确定性归一：
 * · #!、# 后接空格/Tab/非 ASCII——判为注释改写 //；
 * · 紧邻标识符（#x，前后无空白）= class 私有字段/访问语法，不动；# 前
 *   是 '.' 同样不动（obj.#x）。中缀紧贴形态（a #b）罕见且与私有字段语法
 *   无法局部区分——保守不动，漏网交由报错提示兜底。
 */
export function normalizeHashComments(src: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const end = lexicalRegionEnd(src, i);
    if (end > i) {
      out.push(src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === '#') {
      const after = src[i + 1] ?? '';
      const before = i === 0 ? '' : src[i - 1];
      const shebangOrSpaced = after === '!' || after === ' ' || after === '\t' || after.charCodeAt(0) > 0x7f;
      const idiom = after !== '#' && !/[\w$\s]/.test(after) && !/[\w$.]/.test(before);
      if (shebangOrSpaced || idiom) {
        out.push('//');
        i += 1;
        continue;
      }
    }
    out.push(src[i]);
    i += 1;
  }
  return out.join('');
}

/** # 注释漂移的修复提示文案（擦除失败与 V8 编译失败两路共用） */
export const HASH_HINT = '# 不是 TS 注释符——行注释一律 //、块注释 /* */（#x 是 class 私有字段语法，须在 class 内使用）';

/** 代码位首个 # 的索引（词法骨架跳过字符串/模板/正则/注释）；无则 undefined */
export function indexCodeHash(src: string): number | undefined {
  for (let i = 0; i < src.length; ) {
    const end = lexicalRegionEnd(src, i);
    if (end > i) { i = end; continue; }
    if (src[i] === '#') return i;
    i += 1;
  }
  return undefined;
}

/** 等长空白：非换行字符抹为空格、换行原样（掩蔽不改行号，行首锚定正则仍可用） */
function blank(s: string): string {
  return s.replace(/[^\n]/g, ' ');
}

/**
 * 词法区域（字符串/模板/正则/注释）等长掩蔽为空白——保留结构与行号。
 * keepQuotes：串/模板区域保留首尾界定符（未闭合只留起始符）——调用检测
 * 正则要看到 require('…') 的引号才能命中，全抹成空格会让 require('node:fs')
 * 漏检（实测：动态 import('node:fs') 曾因此在 worker 里真跑通）。
 */
function maskLexicalRegions(src: string, keepQuotes = false): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const end = lexicalRegionEnd(src, i);
    if (end > i) {
      const region = src.slice(i, end);
      const q = region[0];
      if (keepQuotes && (q === '"' || q === "'" || q === '`')) {
        const closed = region.length >= 2 && region[region.length - 1] === q;
        out += q + blank(closed ? region.slice(1, -1) : region.slice(1)) + (closed ? q : '');
      } else {
        out += blank(region);
      }
      i = end;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

// ── 自由变量扫描（lib.define 防呆告警，非安全边界）──

/** 词法白名单：JS/Node 常用全局 + 保留字——都不算自由变量 */
const LEXER_GLOBALS = new Set([
  // JS 内置
  'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Date',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'Error', 'TypeError', 'RangeError',
  'SyntaxError', 'RegExp', 'BigInt', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'structuredClone', 'console', 'globalThis', 'Infinity', 'NaN', 'undefined',
  // Node 运行时（worker 内在场）
  'process', 'Buffer', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  // 闭包内置参数（库内可调工具）；log 不在列（cr-1818 退役——库源码里引用 log 是真悬空引用，
  // define 期就该告警；console 已在 JS 内置行）
  'tools', 'lib', 'arguments', 'this',
]);
export const LEXER_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue',
  'return', 'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof', 'in', 'of',
  'delete', 'void', 'await', 'yield', 'async', 'function', 'class', 'const', 'let', 'var',
  'extends', 'super', 'import', 'export', 'true', 'false', 'null', 'as', 'satisfies',
  'keyof', 'readonly', 'type', 'interface', 'enum', 'namespace', 'declare',
]);

/**
 * 词法级自由变量扫描（近似——告警用，非精确作用域分析）。
 *
 * 动机（2026-09-21 追记 Ⓐ 延伸实测）：lib.define('trap', (s) => s.slice(0, LIMIT))
 * 注册成功（试求值只造函数不执行体）、resolve 成功（返回可调用函数）、同程序直调
 * 原函数也成功（闭包活着）——唯独跨程序 resolve 后调用炸 ReferenceError。
 * 「测试时好、复用时炸」的完美静默陷阱，define 期就该露头。
 *
 * 近似策略（漏报可接受、误报尽量压）：剥字符串/模板/注释 → 收集声明名
 * （const/let/var/function/class）+ 参数名（所有「(...) =>」与「function (...)」
 * 的括号段标识符，含默认值/解构成员——误入参数集是漏报方向）→ 收集剩余裸
 * 标识符引用（跳过属性访问 .x / ?.x 与对象字面量 key x:）→ 差集即自由变量。
 */
export function scanFreeVariables(src: string): string[] {
  // 1. 词法区域等长掩蔽（骨架单源——见 lexicalRegionEnd）
  const stripped = maskLexicalRegions(src);
  // 2. 声明名 + 参数名收集（近似并集）
  const bound = new Set<string>();
  for (const m of stripped.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) bound.add(m[1]!);
  // 参数列表：(...) => 与 function (...)（[^()] 不含嵌套，内层括号自成参数段）
  for (const m of stripped.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const p of m[1]!.matchAll(/[A-Za-z_$][\w$]*/g)) bound.add(p[0]);
  }
  for (const m of stripped.matchAll(/\bfunction\s*[\w$]*\s*\(([^)]*)\)/g)) {
    for (const p of m[1]!.matchAll(/[A-Za-z_$][\w$]*/g)) bound.add(p[0]);
  }
  // 单参无括号箭头：x => ...
  for (const m of stripped.matchAll(/(^|[^\w$.])\s*([A-Za-z_$][\w$]*)\s*=>/g)) bound.add(m[2]!);
  // catch (e)
  for (const m of stripped.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) bound.add(m[1]!);
  // 3. 引用收集：跳过属性访问（.x / ?.x）与对象字面量 key（x:）
  const free = new Set<string>();
  const identRe = /[A-Za-z_$][\w$]*/g;
  let m: RegExpExecArray | null;
  while ((m = identRe.exec(stripped)) !== null) {
    const name = m[0];
    const before = stripped.slice(Math.max(0, m.index - 2), m.index);
    const after = stripped.slice(m.index + name.length).match(/^\s*:/);
    if (/\.\s*$/.test(before) || /\?\.$/.test(before)) continue; // 属性访问 .x / ?.x
    if (after) continue; // 对象字面量 key（漏报方向：三元分支中段也误跳——可容忍）
    if (LEXER_KEYWORDS.has(name) || LEXER_GLOBALS.has(name) || bound.has(name)) continue;
    free.add(name);
  }
  return [...free].slice(0, 5);
}

/**
 * import/require 预检（实测复盘 4cd1a90d：旧正则 /\b(?:import|require)\s*\(?
 * 连字符串字面量与注释一起杀——模型把 node -e 命令文本写进 pwsh 参数、
 * 注释里提到 require 一词均被拒，四连败后被迫放弃验证路径）。
 *
 * 判定收窄到真模块语义：
 *   ① 静态 import——行首（含缩进）import …（from 'x' / 'x' / type）；
 *   ② 动态 require 调用——require('x' | "x") 字面量参数形态；
 *   ③ 动态 import 调用——同上。
 * 字符串/模板字面量/注释/正则字面量中出现的词不再命中（词法区域掩蔽后再测；
 * 掩蔽保留串首尾引号——调用形态检测需要引号在场）。
 * 恶意拼装（eval('req'+'uire')…）本就不防——containment 边界在工具桥，
 * 预检是防呆不是安全边界（worker 头注释口径）。
 */
export function findBannedModuleSyntax(code: string): string | undefined {
  const rejectedAt = (kind: string, index: number): string =>
    `程序体不允许 ${kind}（工具调用经 tools.* 桥接）——命中位置：${snippetAt(code, index)}`;
  // 词法区域掩蔽后只测「代码」（模板串插值段一并掩蔽——插值中写 require('x')
  // 属拼装规避，不在防呆面内）；等长掩蔽使命中索引与原文对齐
  const stripped = maskLexicalRegions(code, true);
  // ① 静态 import：行首 import（模块语法在函数体内非法，但 strip 前
  // 源文本可判；strip 后模块语义会导致 new Function 编译错，预检给出
  // 更友好的报错）
  const importRe = /^[ \t]*import[\s{*'"]/m;
  const importMatch = importRe.exec(stripped);
  if (importMatch) {
    return rejectedAt('import 语法', importMatch.index);
  }
  // ② require('x') / ③ import('x')——带字面量参数的调用形态
  const callRe = /\b(?:require|import)\s*\(\s*['"]/g;
  const callMatch = callRe.exec(stripped);
  if (callMatch) {
    return rejectedAt(callMatch[0].startsWith('require') ? 'require() 调用' : 'import() 调用', callMatch.index);
  }
  return undefined;
}

/** 命中位置前后各 ~30 字符的源文本预览（错误信息可定位） */
export function snippetAt(code: string, index: number): string {
  const start = Math.max(0, index - 30);
  const end = Math.min(code.length, index + 40);
  return `…${code.slice(start, end).replace(/\s+/g, ' ')}…`;
}

/**
 * 单/双引号字符串字面量内嵌真实换行符的确定性归一。
 *
 * JS 禁止普通字符串内裸换行（换行即字面量终止、后续是垃圾 token）；
 * shell/Python 语感漂移下高频出现，此前直接进 strip 报
 * 「Invalid or unexpected token（仅行号）」——不点病因，模型无从自修。
 * 与 # → //（cr-59）同族：写法漂移的确定性救活，语义还原作者本意
 * （跨行文本 = \n 换行的字符串）。
 *
 * 机制：走查共享词法骨架（注释/模板/正则整段跳过——与 normalizeHashComments
 * 同一判定单源）。骨架会把「遇换行仍不闭合的串」整段当区域吞掉，故引号字符
 * 由本函数先行拦截、做换行容错的配对扫描：
 * · 串内裸 LF / CRLF / CR → 确定性转义 \n（既有反斜杠转义对原样保留）；
 * · 无裸换行的合法串 → 原样跳过（合法程序字节零触碰）；
 * · 无配对终止符（到 EOI 未闭合）→ 原样透传，strip 报准确的 unterminated。
 * 已知边界：模板串插值段内的漂移串不归一（骨架把整个模板作单区域跳过、
 * 插值内文本零触碰——沿用 cr-59 口径）。
 */
export function normalizeStringNewlines(src: string): string {
  let out = '';
  let pos = 0;
  let i = 0;
  while (i < src.length) {
    const q = src[i];
    if (q === '"' || q === "'") {
      // 换行容错扫描：找配对终止符（反斜杠转义跳过；换行不终止——
      // 合法串不会在闭合前遇换行，遇到即为漂移形态）
      let j = i + 1;
      let sawNl = false;
      while (j < src.length) {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === q) break;
        if (d === '\n' || d === '\r') sawNl = true;
        j += 1;
      }
      if (j < src.length && sawNl) {
        // (i, j) 为含裸换行的串字面量整体：串体换行转义重写
        let body = '';
        for (let t = i + 1; t < j; t++) {
          const e = src[t];
          if (e === '\\') { body += e + (src[t + 1] ?? ''); t += 1; continue; }
          if (e === '\r') { if (src[t + 1] === '\n') t += 1; body += '\\n'; continue; }
          if (e === '\n') { body += '\\n'; continue; }
          body += e;
        }
        out += src.slice(pos, i) + q + body + src[j];
        pos = j + 1;
        i = j + 1;
        continue;
      }
      // 合法串（无裸换行）跳到闭合符后；未闭合（j 到 EOI）单步前进透传
      if (j < src.length) { i = j + 1; continue; }
      i += 1;
      continue;
    }
    const end = lexicalRegionEnd(src, i);
    i = end > i ? end : i + 1;
  }
  return pos === 0 ? src : out + src.slice(pos);
}

/**
 * vars 键安全判定（cr-1670）：可作闭包参数名——标识符 + 非保留字 + 不撞
 * 内置注入名（tools/lib）与 JS 全局名（撞了会把 Promise 等遮蔽成字符串，
 * 后续子调用静默走坏）。log 自 cr-1818 起是合法段名（不再被闭包参数占用；
 * console 仍被全局名规则拒）。
 */
export function isVarsKeySafe(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) && !LEXER_KEYWORDS.has(key) && !LEXER_GLOBALS.has(key) && key !== 'tools' && key !== 'lib';
}

/**
 * vars 段头行（cr-1673）：`=== 名字 ===`——顶格、名字为单个标识符、等号与
 * 名字间空白容忍。选 `===` 而非 Markdown 系的 `#`/`---`：正文（尤其 Markdown
 * 文档）里几乎不会出现整行恰为此形的文本，段头与内容的冲突面最小；名字限定
 * 标识符形态，`==========` 一类纯等号分隔线不会被误判成段头。
 */
const VARS_HEADER = /^===\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*===$/;

/**
 * vars 纯文本解析（cr-1673，取代 cr-1670 的 JSON 对象入参）：每个常量一段
 * ——段头行 `=== 名字 ===`，其后直到下一段头的全部行即该常量的字符串值
 * （逐字保留，行间以 \n 连接；段末留一空行 = 值以换行结尾）。
 * 为什么不收 JSON 对象：工具调用参数本身已是 JSON，对象形态要求正文在其中
 * 再套一层 JSON 字符串转义（\n/\"/\\）外加 JSON 结构（引号键/逗号/花括号）；
 * 纯文本段格式下书写面只剩传输层那一道转义，不再有 JSON 结构可写错。
 * 拒绝项（错误面向模型自修，fail-fast 不静默丢段）：首段头前出现非空行 /
 * 段头形似但名字不是标识符 / 段名不安全（isVarsKeySafe 同口径）/ 段名重复 /
 * 全文无段头。
 */
export function parseVarsText(text: string): { ok: true; vars: Record<string, string> } | { ok: false; error: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sections = new Map<string, string>();
  let current: string | undefined;
  let buf: string[] = [];
  const flush = (): void => {
    if (current !== undefined) sections.set(current, buf.join('\n'));
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trimEnd();
    const m = VARS_HEADER.exec(line);
    if (m !== null) {
      flush();
      const name = m[1];
      if (!isVarsKeySafe(name)) {
        return { ok: false, error: `vars 段名不安全：${name}（第 ${i + 1} 行——须为合法标识符，且不是保留字/全局名/tools/lib）` };
      }
      if (sections.has(name)) {
        return { ok: false, error: `vars 段名重复：${name}（第 ${i + 1} 行）` };
      }
      current = name;
      buf = [];
      continue;
    }
    if (current === undefined) {
      // 首段头之前：空行放行；形似段头（名字不是标识符）给格式提示，其余非空行报缺段头
      if (/^===\s+\S+\s+===$/.test(line)) {
        return { ok: false, error: `vars 段头格式不对（第 ${i + 1} 行）：须为「=== 名字 ===」，名字是单个标识符——${line.slice(0, 60)}` };
      }
      if (line.trim() !== '') {
        return { ok: false, error: `vars 须以「=== 名字 ===」段头行开始（第 ${i + 1} 行在首个段头前出现了非空行）：${line.slice(0, 60)}` };
      }
      continue;
    }
    buf.push(raw);
  }
  flush();
  if (sections.size === 0) {
    return { ok: false, error: 'vars 文本没有任何「=== 名字 ===」段头' };
  }
  return { ok: true, vars: Object.fromEntries(sections) };
}

/**
 * 对象键名尾随引号归一（cr-1651）：`{ offset": 2215 }` → `{ offset: 2215 }`。
 *
 * glm-5.4 特征性笔误（近 15 天账本 ~28 次）：写对象字面量时在键名后多敲
 * 一个双引号。安全性来自走查顺序：合法的字符串键 `"offset":` 以闭合串
 * 形态从起始引号起被词法骨架整段跳过，不会走到「引号紧贴标识符」的键位
 * 判定——能走到这里的 `标识符"` 紧跟 `:` 只能是笔误。
 * 只在代码位匹配（词法骨架跳过字符串/模板/注释/正则）；单引号形态
 * `offset':` 同理。仅处理 `"` 紧贴标识符且其后（可跨空白）为 `:` 的形态。
 */
export function normalizeKeyTrailingQuote(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const q = src[i];
    // 键位判定须先于词法骨架：尾随引号会被骨架当成串起点、吞到下一个引号
    if ((q === '"' || q === "'") && /[\w$]/.test(src[i - 1] ?? '') && /^\s*:/.test(src.slice(i + 1, i + 20))) {
      i += 1; // 删除键名尾随引号
      continue;
    }
    const end = lexicalRegionEnd(src, i);
    if (end > i) {
      out += src.slice(i, end);
      i = end;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

/**
 * 擦除前总归一：# 注释 + 字符串裸换行 + 键名尾随引号（cr-59 + cr-1651）。
 * 幂等：归一只重写确定性字面量区域，重复调用字节不变。
 */
export function normalizeSource(src: string): string {
  return normalizeKeyTrailingQuote(normalizeStringNewlines(normalizeHashComments(src)));
}
