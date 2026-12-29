// ============================================================
// defaults.ts —— 记忆行的实现兜底常量（纯数据）
// index.ts（行实现）与 global-config.ts（声明模块——构建期 gen 链 import，被引模块
// 须无装载副作用）同引：缺省值单源。
// ============================================================

/** 注入 token 预算缺省（per-Agent settings['memory'].maxTokens 覆盖） */
export const DEFAULT_MAX_TOKENS = 2000;

/** 快照布局缺省：index = 身份块 + 问题簿索引 + 最近记录（cr-2172）；legacy = 纯尾部 */
export const DEFAULT_LAYOUT = 'index';

/** memory_write 必带 kind 的缺省：关（未带时按标签推导并在回执提示；试点 Agent 开） */
export const DEFAULT_REQUIRE_KIND = false;

/** state 型未写 until 时的缺省有效期（天） */
export const DEFAULT_STATE_TTL_DAYS = 14;
