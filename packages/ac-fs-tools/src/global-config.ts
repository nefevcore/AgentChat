// ============================================================
// global-config.ts —— per-Agent 单元字段声明
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「文件」节（scope=global；节声明由 ac-file-snapshots 出）同一份声明两处渲染。
// 键名统一：同一参数在全局层与 Agent 层共用一个键（fs-tools 单元，不另起分叉键名）；
// 消费方兼容读旧键 settings.fileVersions.versioning 一个版本期。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup } from 'ac-extension-core';
import { DEFAULT_VERSIONING } from './defaults.ts';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'fs-tools',
    label: '文件工具',
    section: 'files',
    fields: [
      { name: 'versioning', label: '陈旧写保护档位', type: 'string', enum: ['off', 'foreign', 'strict'], default: DEFAULT_VERSIONING, description: '写工具写入前校验文件是否被改过：strict = 读后被任何人改过即拒绝；foreign = 只拦外部改动；off = 关闭检测。Agent 设置可单独覆盖。' },
    ],
  },
];
