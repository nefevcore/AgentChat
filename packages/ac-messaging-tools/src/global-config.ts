// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1764 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「协作与委派」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量（被引模块须纯数据 / 纯库）；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1764 2026-12-15）：协作与委派——群聊契约文案与子 Agent 递归深度的域节
 *  （节声明由本包出，ac-shell-subagent 只指 section） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'collab', label: '协作与委派', order: 19, description: '群聊发言契约与子 Agent 委派深度——Agent 设置「行配置」分区可按 Agent 覆盖，此处是全局默认层。' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'group',
    label: '群聊契约',
    section: 'collab',
    description: '群会话 run 注入的行为契约（回复走 send_group、无话可说静默）。留空 = 使用内置正典文案；per-Agent 覆盖供文案实验。',
    fields: [
      { name: 'contractText', label: '契约文案覆盖', type: 'text', description: '非空时整体替换内置正典（M26 验证有效的沉默率 / 回复质量基线——改动需过真实群验收）。留空 = 回落正典。' },
    ],
  },
];
