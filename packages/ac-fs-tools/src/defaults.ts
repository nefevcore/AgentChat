// ============================================================
// defaults.ts —— 文件工具行缺省常量（cr-1764 2026-12-15）
// 纯数据模块：实现侧（ac-file-snapshots 消费 settings['fs-tools'].versioning）
// 与声明侧（global-config.ts）同源——声明模块被构建期 gen 链 import，缺省常量
// 须下沉至此（不跨包引 ac-file-snapshots：伴生装配不入 deps，避免造依赖边；
// 与 ac-file-snapshots versions.DEFAULT_VERSIONING 的相等由源码对账测试锁）。
// ============================================================

/** 陈旧写保护缺省档位（settings['fs-tools'].versioning 缺席时的全壳兜底） */
export const DEFAULT_VERSIONING = 'strict' as const;
