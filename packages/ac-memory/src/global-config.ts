// ============================================================
// global-config.ts —— per-Agent 单元字段声明
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「记忆归档」节（scope=global；节声明由 ac-archive-core 出）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup } from 'ac-extension-core';
import { DEFAULT_LAYOUT, DEFAULT_MAX_TOKENS, DEFAULT_REQUIRE_KIND, DEFAULT_STATE_TTL_DAYS } from './defaults.ts';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'memory',
    label: '记忆时间线',
    section: 'archive',
    fields: [
      { name: 'maxTokens', label: '注入 token 预算', type: 'number', min: 0, step: 1000, default: DEFAULT_MAX_TOKENS, description: '快照 / delta 注入的 token 预算（整数条截断 + 溢出注记）。' },
      { name: 'layout', label: '快照布局', type: 'string', enum: [DEFAULT_LAYOUT, 'legacy'], enumLabels: { index: '索引式（身份块 + 问题簿 + 最近记录）', legacy: '旧版（最近 M 条）' }, default: DEFAULT_LAYOUT, description: '新会话快照形态：索引式按四型分段（规则一链一行常驻）；旧版 = 预算内最近条。' },
      { name: 'requireKind', label: '写入必带类型', type: 'boolean', default: DEFAULT_REQUIRE_KIND, description: '开：memory_write 不带 kind 即拒绝（四型选型纪律）；关：未带时按标签推导并在回执提示。' },
      { name: 'stateTtlDays', label: '状态缺省有效期（天）', type: 'number', min: 1, step: 1, default: DEFAULT_STATE_TTL_DAYS, description: 'kind=state 且未写 until 时的缺省过期天数；到期不再注入，交记忆整理沉降。' },
    ],
  },
];
