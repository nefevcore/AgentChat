// ============================================================
// ac-glob-core —— glob/regex 检索纯库（零 cordis 依赖）：
//   · globToRegExp / normalizeGlobPattern —— glob → RegExp
//     （** 跨层级 / * ? 单段 / {a,b} 交替 / [...] 字符类）
//   · walkFiles —— 有界递归收集（异步逐目录让出事件循环；敏感路径过滤经 isDenied 注入）
//   · pathNotFoundHint —— 「路径不存在」纠偏提示（口径见 path-hint.ts 文件头）
// ac-fs-search / ac-fs-tools 行消费。
// ============================================================
export { globToRegExp, normalizeGlobPattern, literalDirPrefix } from './glob-regex.ts';
export { walkFiles, toPosix, SKIP_DIRS, SKIP_BASE, MAX_SCAN_FILES } from './walk.ts';
export type { WalkEntry, WalkOptions } from './walk.ts';
export { pathNotFoundHint } from './path-hint.ts';
export type { PathHintOptions } from './path-hint.ts';
