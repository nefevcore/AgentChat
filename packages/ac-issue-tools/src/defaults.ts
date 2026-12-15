// ============================================================
// defaults.ts —— ISSUE 反馈行的内置缺省（纯数据；cr-1760）
// index.ts（行实现）与 global-config.ts（声明模块——构建期 gen 链 import，被引模块
// 须无装载副作用）同引：缺省值单源。
// ============================================================

/** 缺省托管台 */
export const DEFAULT_SERVER = 'github';
/** 缺省目标仓库（本产品主仓库） */
export const DEFAULT_REPO = 'nefevcore/AgentChat';
