// ============================================================
// ac-edit-core —— 编辑引擎纯库（零 cordis 依赖）
//
//   · fuzzy-match  —— 三级模糊匹配（精确 → NFKC+trimEnd → NFKC+trim；
//                     trim 级只定位不替换，唯一性三级交叉校验）
//   · line-ending  —— BOM 剥离 + 行尾归一（写回恒 LF；*.bat/*.cmd 保持 CRLF）
//   · apply        —— old_string 唯一性/重叠校验 + 从后往前替换
//   · diff         —— 变更摘要（编辑位置已知）/ 全量 diff（结构化行供渲染面；文本供版本保护·提示词）
//   · syntax-check —— 写回前语法预检（JSON 解析 / JS·TS 真实解析器 / 括号配平，fail-fast）
//   · mutation-queue —— 同文件写串行化（read/write/edit 共享，一致性）
//   · executor     —— 统一管线（路径解析归调用方，零策略）
// ============================================================
export {
  normalizeForFuzzyMatch,
  fuzzyFindText,
} from './fuzzy-match.ts';
export {
  stripBom,
  detectLineEnding,
  normalizeToLF,
  repairDuplicatedCr,
  restoreLineEndings,
} from './line-ending.ts';
export type { LineEnding, RawLine } from './line-ending.ts';
export { applyEditsToNormalizedContent } from './apply.ts';
export { summarizeEdits, generateDiffLines, formatDiffLines, generateDiffString, countLineChanges } from './diff.ts';
export type { DiffLine, DiffLines } from './diff.ts';
export type { SyntaxCheckResult } from './syntax-check.ts';
export { withFileMutationQueue } from './mutation-queue.ts';
export { applyEditBatch } from './executor.ts';
export type { EditBatch, EditBatchResult } from './executor.ts';
export type { ReplaceEdit, FuzzyMatchResult, AppliedEditsResult, EditPosition, EditMatchLevel } from './types.ts';
