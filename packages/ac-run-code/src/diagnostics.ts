// ============================================================
// ac-run-code/src/diagnostics.ts —— 程序体错误归因（纯函数）
//
// 擦除失败 / 运行时错误的可定位化：stack 帧解析出行列 + 按源码
// 特征给修复嫌疑。零 worker_threads / cordis 依赖——独立成模块才能单测
//（worker.ts 顶层即要求 worker 环境、住 main() 闭包内无法直接单测）。
// ============================================================
import { indexCodeHash, snippetAt, HASH_HINT } from 'ac-run-code-core';

/**
 * 类型擦除失败的修复提示（转义税治理，正本见 run-code-hardening-backlog）：
 * 头号失败形态 = 模板串跨行文本（内嵌反引号/未转义 ${）——占失败 2/3。
 * 源码特征对上给针对性正解，否则只给不可擦除语法通用指引。
 */
export function hintSyntaxRecovery(code: string, msg = ''): string {
  const hints: string[] = [];
  if (code.includes('`')) {
    hints.push("模板串内嵌反引号须转义（`用 \\`pwsh\\` 执行`）或改用单/双引号串；大段内容改经 vars 参数传入、代码里只写名字");
    hints.push("多行文本优先 ['行1', '行2'].join('\\n') 拼接，避免模板串跨行");
  }
  if (code.includes('$' + '{')) hints.push("模板串内 ${ 会按插值表达式解析——要输出字面 ${ 写 \\${");
  // 高频形态——字符串内 \u/\U 后非 4 位 hex（Windows 路径
  // 反斜杠未双写 "C:\Users" 即炸 Expected unicode escape）；串内双引号未转义
  if (/escape/i.test(msg)) {
    const bad = /(?<!\\)\\[uU](?![0-9a-fA-F]{4})(?!\{)/.exec(code);
    if (bad !== null) hints.push(`字符串内 \\u/\\U 后须跟 4 位十六进制——Windows 路径的反斜杠须双写（"C:\\\\Users"）或改用正斜杠（"C:/Users"）（附近：${snippetAt(code, bad.index)}）`);
  }
  if (/string literal|got 'ident'|Unterminated string/i.test(msg) && code.includes('"')) {
    hints.push('字符串内双引号须转义（写 \\"）或外层改用单引号；对象键名后不要多敲引号（offset": 是笔误，应为 offset:）');
  }
  const hashAt = indexCodeHash(code);
  if (hashAt !== undefined) hints.push(`${HASH_HINT}（附近：${snippetAt(code, hashAt)}）`);
  const lead = hints.length > 0 ? `——常见嫌疑：${hints.join('；')}` : '';
  return `${lead ? `${lead}。` : ''}enum/命名空间/参数属性不可擦除——改普通常量/对象/显式赋值`;
}

/**
 * 运行时错误的修复提示（按错误消息 + 程序体特征定向指出正解；对不上返回空串）：
 * · 本环境没有 log 函数（输出通道是 console.log）——沿用 log(...) 写法报 ReferenceError；
 * · cr-2111：对 undefined 取属性且程序调过提交类载体（session_digest / submit）——
 *   其回执只有 { ok: true }（提交由宿主冒泡、程序拿不到 submit 键），r.output ?? r.error
 *   为 undefined，JSON.stringify(undefined) 再 .slice 即炸；只在此组合下提示，不猜其他场景。
 */
export function hintRuntime(msg: string, code = ''): string {
  if (/\blog is not defined\b/.test(msg)) {
    return '——本环境没有 log 函数：输出用 console.log(...)（命名数据也请避开 console）';
  }
  if (/Cannot read properties of undefined/.test(msg) && /\b(session_digest|submit)\(/.test(code)) {
    return '——提交类载体（session_digest / submit）的回执只有 { ok: true }，没有 output 也没有 error：判定成功看 r.ok，不要对 r.output ?? r.error 做字符串加工（JSON.stringify(undefined) 返回 undefined，.slice 即炸）';
  }
  return '';
}

/** 错误消息首行（strip 的 message 带长枚举尾——截到首个句点/120 字符） */
export function errText(err: Error): string {
  const first = err.message.split('\n')[0] ?? '';
  const cut = first.search(/\.\s|\.$/);
  return first.length > 140 && cut > 20 ? first.slice(0, cut) : first.slice(0, 140);
}

/**
 * 错误的代码帧 → 程序体行列：strip / vm.compileFunction 的
 * SyntaxError 在 stack 里带帧（`:行号` + 源行 + ^^^^ 指标），运行时错误
 * stack 首帧带 `文件名:行:列`（只取 message 时模型拿不到位置）。
 * 包裹首行是 `(async () => {`，程序体行号 = 帧行号 - 1。定位失败返回空串。
 */
export function frameOf(err: Error, code: string): string {
  const stack = err.stack ?? '';
  const lines = stack.split('\n');
  const srcLines = code.split('\n');
  let line = 0;
  let col = 0;
  // 帧首行两种形态：strip 的 `:行号`；vm.compileFunction 的 `文件名:行号`
  const frameHead = /^(?:\S*:)?(\d+)\s*$/.exec(lines[0] ?? '');
  if (frameHead !== null) {
    line = Number(frameHead[1]) - 1;
    const caret = lines.findIndex((l) => /^\s*\^/.test(l));
    if (caret >= 0) col = Math.max(0, (lines[caret] ?? '').indexOf('^') + 1);
  } else {
    const at = /at \S+:(\d+):(\d+)/.exec(lines[1] ?? '');
    if (at !== null) { line = Number(at[1]); col = Number(at[2]); }
  }
  if (line < 1 || line > srcLines.length) return '';
  const text = (srcLines[line - 1] ?? '').trim().slice(0, 120);
  return `\n〔位置：程序第 ${line} 行${col > 0 ? ` 第 ${col} 列` : ''}〕${text}`;
}
