// ============================================================
// ac-client-ui-settings/client/sectionTree.ts —— 设置左树节派生
// 纯函数（2026-09-11 左树数据化）
//
// 树叶不再壳内硬编码：域行贡献 settings:section 携带
// meta.section（选举键）/ meta.label（叶词条）+ 顶层 order（叶序轴），
// 壳按席位条目派生平铺叶——左树叶与右区内容同源，行装卸 → 叶/节
// 同步出现/消失（D19 整枝退场在设置面板完整兑现）。
//
// 第二叶源（cr-1757）：全局配置声明的节目录（config/schema 的
// globalConfigSections——组级 section 路由的目标节）。两源合并：同 id 域行
// 优先、按 order 同轴稳定排序；目录节由壳用同一泛化渲染器画（声明组仍可达）。
//
// 分区（cr-1771）：叶携 group（域行 meta.group / 节声明 group，同一词汇）——
// 常用区置顶、其余区以分隔线相接。order 自此只是组内序：新节缺省落次级区，
// 不挤占常用位，也不再与别的区的叶撞值。
// ============================================================
import type { SlotEntry } from 'ac-client-slots';
import type { GlobalConfigSection, SettingsSectionGroup } from 'ac-extension-core';

/** 左树平铺叶（id = 选举键 meta.section；label = 贡献词条；description = 节头说明，缺省 = 壳不画节头） */
export interface SectionLeaf {
  id: string;
  label: string;
  description?: string;
  /** 所属分区（缺省键 = capability——未认领的叶落次级区） */
  group?: SettingsSectionGroup;
}

/** 分区块（区内叶保持传入序；空区不出现——壳据此不画多余分隔线） */
export interface SectionBlock {
  group: SettingsSectionGroup;
  leaves: SectionLeaf[];
}

/** 分区呈现序（即合法词汇；数组序 = 左树块序） */
const GROUPS: readonly SettingsSectionGroup[] = ['main', 'capability', 'system'];

/** 分区归一：词表外 / 缺席 → capability */
const groupOf = (value: unknown): SettingsSectionGroup => GROUPS.find((g) => g === value) ?? 'capability';

/**
 * settings:section 席位条目 → 左树平铺叶（纯映射）。
 *
 * 排序不是本函数职责——entries() 已按 order 升序稳定（同轴注册序）。
 * 防御口径：缺 meta.section 的条目弃置（无选举键不可寻址）；缺
 * meta.label 回落节 id（叶仍可选、内容仍可达，词条缺失不构成整节目击
 * 失效）。meta.description（可选，cr-1716）= 内容区节头的一句说明——随叶同源
 * 派生，壳画「节名 + 说明」；未贡献的节不画节头（自带头部的域节不重复画）。
 * meta.group（可选，cr-1771）= 左树分区；未贡献 / 词表外归 capability。
 */
export function deriveSectionLeaves(entries: readonly SlotEntry[]): SectionLeaf[] {
  const leaves: SectionLeaf[] = [];
  for (const e of entries) {
    const section = e.meta?.section;
    if (typeof section !== 'string' || section === '') continue;
    const label = e.meta?.label;
    const description = e.meta?.description;
    const group = groupOf(e.meta?.group);
    leaves.push({
      id: section,
      label: typeof label === 'string' && label !== '' ? label : section,
      // 键只在有值时出现——叶保持最小形状（无说明 / 次级区的叶与此前逐字段相同）
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      ...(group !== 'capability' ? { group } : {}),
    });
  }
  return leaves;
}

/**
 * 域行叶 ∪ 声明目录节叶（cr-1757）。同 id 去重、域行优先——叶词条与节选举同源，
 * 节声明是摘掉域行后的兜底叶来源（如 ac-remote-link 声明「远程设备」节：ui-remote
 * 在场用其叶，摘掉后声明组仍有叶可达）。排序同轴：域行叶 order = 席位条目 order，
 * 目录节 order = 节声明 order；同 order 域行先于目录（稳定）。分区随叶透传
 * （域行 meta.group / 节声明 group）。
 */
export function mergeSectionLeaves(
  entries: readonly SlotEntry[], sections: readonly GlobalConfigSection[],
): SectionLeaf[] {
  const domain = deriveSectionLeaves(entries);
  const domainOrder = new Map<string, number>();
  for (const e of entries) {
    const section = e.meta?.section;
    if (typeof section === 'string' && section !== '' && !domainOrder.has(section)) {
      domainOrder.set(section, e.order ?? 100);
    }
  }
  const merged: Array<SectionLeaf & { order: number }> = [
    ...domain.map((leaf) => ({ ...leaf, order: domainOrder.get(leaf.id) ?? 100 })),
    ...sections
      .filter((s) => !domainOrder.has(s.id))
      .map((s) => ({
        id: s.id, label: s.label, order: s.order ?? 100,
        ...(s.description ? { description: s.description } : {}),
        ...(s.group ? { group: s.group } : {}),
      })),
  ];
  return merged
    .map((leaf, i) => ({ leaf, i }))
    .sort((a, b) => (a.leaf.order - b.leaf.order) || (a.i - b.i))
    .map(({ leaf }) => ({
      id: leaf.id, label: leaf.label,
      ...(leaf.description ? { description: leaf.description } : {}),
      ...(leaf.group ? { group: leaf.group } : {}),
    }));
}

/**
 * 平铺叶 → 分区块（cr-1771）：按 group 归块，块序 = 常用 → 能力与行为 → 系统；
 * 块内保持传入序（mergeSectionLeaves 已按 order 稳定排序），空区不出现。
 * 叶在块内携确定 group（缺省 / 词表外归 capability）——壳按它画常用区字重。
 */
export function groupSectionLeaves(leaves: readonly SectionLeaf[]): SectionBlock[] {
  const blocks: SectionBlock[] = [];
  for (const group of GROUPS) {
    const own = leaves.filter((leaf) => groupOf(leaf.group) === group);
    if (own.length > 0) blocks.push({ group, leaves: own.map((leaf) => ({ ...leaf, group })) });
  }
  return blocks;
}
