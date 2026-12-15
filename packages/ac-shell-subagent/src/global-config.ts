// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1764 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「协作与委派」节（scope=global；节声明由 ac-messaging-tools 出）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup } from 'ac-extension-core';
import { DEFAULT_MAX_DEPTH } from './defaults.ts';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'subagent',
    label: '子 Agent 委派',
    section: 'collab',
    fields: [
      { name: 'maxDepth', label: '递归深度上限', type: 'number', min: 1, step: 1, default: DEFAULT_MAX_DEPTH, description: '任务会话委托链深度上限（A 委派 B、B 再委派 C 即深度 2）；链上端点重复恒拒。缺省 1 = 不允许子 Agent 再委派。' },
    ],
  },
];
