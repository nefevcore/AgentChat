// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1981 2026-12-24）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent，
// 已装备 auto-title 行的 Agent）与全局设置「模型管理」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量（aux-model.ts 纯库）；本单元缺省是动态的 run 路由
// 模型——不伪造 default，缺省语义写进 description（文本字段无「缺省」徽章）。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { AUTO_TITLE_UNIT } from './aux-model.ts';

/** 派生全局组落点：模型管理（ui-llm-pool 域节——词条 / 分区 / 叶序同其席位条目；域行缺席时的兜底叶） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'llmPools', label: '模型管理', order: 13, group: 'main' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: AUTO_TITLE_UNIT,
    label: '会话命名',
    section: 'llmPools',
    description: '会话标题生成（首步后 LLM 一句 24 字概括）用什么模型——小调用不必用主模型。取值序：工作区 > 本 Agent > 全局 > 会话模型（与本对话同一路由模型）。',
    fields: [
      {
        name: 'model',
        label: '标题生成模型',
        type: 'string',
        description: '模型管理里某连接登记的模型名。留空 = 回落会话模型（与本对话同一路由模型）；填的模型路由不到任何连接（未登记 / 连接已删）时同样回落会话模型并在壳 stderr 告警。同名模型在多个连接登记时，配合下一项指定连接可消歧。',
        agentDescription: '对本 Agent 的全部会话生效。留空 = 继承工作区 / 全局设置，再回落会话模型；填的模型路由不到任何连接时回落会话模型并在壳 stderr 告警。',
      },
      {
        name: 'provider',
        label: '标题生成连接',
        type: 'string',
        description: '模型所在的连接（模型管理里的连接名）。留空 = 按模型名路由。只填连接不填模型 = 未配置（按会话模型）。',
        agentDescription: '对本 Agent 的全部会话生效。留空 = 继承工作区 / 全局设置，再按模型名路由；只填连接不填模型 = 本 Agent 层未配置，先落工作区 / 全局层，再回落会话模型。',
      },
    ],
  },
];
