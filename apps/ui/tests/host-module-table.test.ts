// @vitest-environment jsdom
// ============================================================
// host-module-table.test.ts —— 宿主模块表对账锁（cr-905 批3 切片二；
// cr-1642 改锁生成器：docs/design/webui/webui-channel-split.md §3.1）
//
// ① 生成物 ≡ 生成器现算（两表任一手改 = 红）；
// ② 键集结构：库种子 ∪ 骨架 3 件 ∪ 各包 exports["./client/api"]——
//    键数随声明增减，但三类来源的结构不变；
// ③ 运行时种子表（skeletonSeedsV3）⊇ 宿主模块表（构建面 ⊆ 装载面）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { HOST_MODULE_SPECS } from '../scripts/host-module-table.ts';
import { sharedModules } from '../client/shared-modules.ts';
import { skeletonSeedsV3 } from '../client/seeds-v3.ts';
import { scanModuleTable, hostModuleSpecs, SKELETON, LIBRARY_SEEDS } from '../../../scripts/gen-webui-module-table.mjs';

describe('宿主模块表（生成物 ≡ 生成器现算）', () => {
  it('HOST_MODULE_SPECS = hostModuleSpecs(scanModuleTable())', () => {
    expect([...HOST_MODULE_SPECS]).toEqual(hostModuleSpecs(scanModuleTable()));
  });

  it('sharedModules 键集 = 各包 client/api ∪ 骨架插件面（生成器的两组键）', () => {
    const scan = scanModuleTable();
    expect(Object.keys(sharedModules()).sort()).toEqual([...scan.apiKeys, ...scan.skeletonKeys].sort());
  });

  it('三类来源结构不变：库种子与骨架 3 件恒在表', () => {
    for (const s of LIBRARY_SEEDS) expect(HOST_MODULE_SPECS).toContain(s);
    for (const s of SKELETON) expect(HOST_MODULE_SPECS).toContain(s + '/client'); // 插件面（协议持有者，无 wire 行——必须经种子可达）
  });

  it('运行时种子表 ⊇ 宿主模块表（构建面 external 的词装载时必可解析）', () => {
    const seeds = new Set(Object.keys(skeletonSeedsV3()));
    const missing = HOST_MODULE_SPECS.filter((s) => !seeds.has(s));
    expect(missing, '装载面缺词：' + missing.join(', ')).toEqual([]);
  });
});
