// ============================================================
// defaults.ts —— 记忆行的实现兜底常量（纯数据；cr-1760）
// index.ts（行实现）与 global-config.ts（声明模块——构建期 gen 链 import，被引模块
// 须无装载副作用）同引：缺省值单源。
// ============================================================

/** 注入 token 预算缺省（per-Agent settings['memory'].maxTokens 覆盖） */
export const DEFAULT_MAX_TOKENS = 2000;
