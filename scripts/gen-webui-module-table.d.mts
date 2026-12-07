// gen-webui-module-table.mjs 的类型面（cr-1642）
export const SKELETON: readonly string[];
export const LIBRARY_SEEDS: readonly string[];
export interface ModuleTableScan { apiKeys: string[]; skeletonKeys: string[] }
export function scanModuleTable(pkgRootDir?: string): ModuleTableScan;
export function hostModuleSpecs(scan?: ModuleTableScan): string[];
export function sharedModulesSource(scan: ModuleTableScan): string;
export function hostTableSource(specs: string[]): string;
