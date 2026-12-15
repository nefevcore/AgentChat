// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1760 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「ISSUE 反馈」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { DEFAULT_REPO, DEFAULT_SERVER } from './defaults.ts';

/** 面板落点节（cr-1763 2026-12-15）：ISSUE 反馈——submit_issue 的托管台 / 仓库缺省 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'issue', label: 'ISSUE 反馈', order: 18, description: 'submit_issue 未传参时的托管台与仓库缺省——Agent 设置「行配置」分区可按 Agent 覆盖。' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'issue-tools',
    label: 'ISSUE 反馈',
    section: 'issue',
    fields: [
      { name: 'server', label: '默认托管台', type: 'string', enum: ['github', 'gitee'], default: DEFAULT_SERVER, description: 'submit_issue 未传 server 时使用。' },
      { name: 'repo', label: '目标仓库', type: 'string', default: DEFAULT_REPO, description: 'owner/repo 形；未传 repo 时使用。', pattern: '^[\\w.-]+/[\\w.-]+$' },
      { name: 'apiBase', label: 'API 前缀覆盖', type: 'string', description: 'GitHub 兼容自建台（如 Gitea 的 https://git.example.com/api/v3）；留空 = 托管台官方地址。' },
      { name: 'labels', label: '附加标签', type: 'list', description: '与调用参数并集；Gitee 上限 5 个。每行一个。' },
    ],
  },
];
