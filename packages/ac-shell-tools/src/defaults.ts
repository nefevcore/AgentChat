// ============================================================
// defaults.ts —— 命令执行行的实现兜底常量（纯数据；cr-1760）
// index.ts（行实现）与 global-config.ts（声明模块——构建期 gen 链 import，被引模块
// 须无装载副作用）同引：缺省值单源，两处不可能漂移。
// ============================================================

/** 超时处置缺省（'handoff'——声明与实现单源） */
export const DEFAULT_TIMEOUT_ACTION: 'handoff' | 'kill' = 'handoff';

/** 命令缺省超时毫秒（未传 timeout 时；0 = 不限） */
export const DEFAULT_DEFAULT_TIMEOUT = 30_000;
/** 命令超时上限毫秒（timeout 参数 clamp 上界；0 = 不设上限） */
export const DEFAULT_MAX_TIMEOUT = 120_000;
/** 单次命令输出最大保留字符数 */
export const DEFAULT_OUTPUT_MAX_LEN = 50_000;
