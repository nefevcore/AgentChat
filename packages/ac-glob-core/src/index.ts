// ============================================================
// ac-glob-core —— glob/regex 检索纯库（零 cordis 依赖）
//
// src fs-search 的 glob-regex + walk 原样平移（参数化脱 AgentConfig）：
//   · globToRegExp / normalizeGlobPattern —— glob → RegExp
//     （** 跨层级 / * ? 单段 / {a,b} 交替 / [...] 字符类）
//   · walkFiles —— 有界递归收集（异步逐目录让出事件循环；SKIP_DIRS/黑名单回调；mtime 惰性——调用方按需补）
//   · pathNotFoundHint —— 「路径不存在」纠偏提示（最近存在祖先 / 近似条目 /
//     末段同名命中 / 换基准可解析 / 盘符指纹；cr-1564 / ISSUE-46）
// ac-fs-search / ac-fs-tools 行消费。
// ============================================================
export { globToRegExp, normalizeGlobPattern, literalDirPrefix } from './glob-regex.ts';
export { walkFiles, toPosix, SKIP_DIRS, SKIP_BASE, MAX_SCAN_FILES } from './walk.ts';
export type { WalkEntry, WalkOptions } from './walk.ts';
export { pathNotFoundHint } from './path-hint.ts';
export type { PathHintOptions } from './path-hint.ts';
