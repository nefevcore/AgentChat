// ============================================================
// ac-edit-core/src/types.ts —— 编辑引擎共享类型
// ============================================================

/** 单个替换编辑（old_string 模糊匹配） */
export interface ReplaceEdit {
  oldText: string;
  newText: string;
}

/** 模糊匹配结果 */
export interface FuzzyMatchResult {
  found: boolean;
  index: number;
  usedFuzzyMatch: boolean;
  /** 匹配级别：0=精确, 1=trimEnd模糊, 2=trim模糊（去行首空白） */
  fuzzyLevel: number;
}

/** applyEditsToNormalizedContent 的返回结果 */
export interface AppliedEditsResult {
  /** 原始归一化内容（变更摘要的比对基线） */
  baseContent: string;
  /** 替换后的归一化内容 */
  newContent: string;
  /** 每个 edit 在 baseContent 中的位置信息（用于变更摘要与 readback 窗口） */
  editPositions: EditPosition[];
  /** 每个 edit 实际生效的匹配级别（0=精确, 1=归一化模糊；2 只定位不替换不会出现） */
  matchLevels: EditMatchLevel[];
}

/** 编辑实际生效的匹配级别：0=精确, 1=归一化模糊（Level 2 拒绝编辑） */
export type EditMatchLevel = 0 | 1;

/** 单个编辑在原始内容中的位置 */
export interface EditPosition {
  /** baseContent 中的字符偏移 */
  oldCharStart: number;
  /** oldText 长度 */
  oldCharLen: number;
  /** newText 长度 */
  newCharLen: number;
}
