// ============================================================
// defaults.ts —— run_code 行的资源约束缺省（纯数据；cr-1760）
// tool.ts（行实现）与 global-config.ts（声明模块——构建期 gen 链 import，被引模块
// 须无装载副作用）同引：缺省值单源。
// ============================================================

/** 墙钟预算缺省毫秒（实战自然完成 MAX×3；0 = 不限）——超限中止程序 */
export const DEFAULT_MAX_WALL_MS = 720_000;
/** 输出字节上限缺省（return 值与单条 console 条目共用口径；0 = 不限） */
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
