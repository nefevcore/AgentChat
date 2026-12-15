// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1760 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「技能」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入；无缺省常量（留空 = 全部全局技能可见）。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1763 2026-12-15）：技能——全局技能可见范围的域节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'skill', label: '技能', order: 17, description: '全局技能对 Agent 的可见范围——留空 = 全部可见；Agent 设置「行配置」分区可按 Agent 覆盖。' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'skill',
    label: '技能注入',
    section: 'skill',
    fields: [
      { name: 'whitelist', label: '全局技能白名单', type: 'list', description: '留空 = 全部全局技能可见；本 Agent 专属技能不受此约束。每行一个技能名（name 或 dirName）。' },
    ],
  },
];
