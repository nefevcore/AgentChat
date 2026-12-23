// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1981 2026-12-24；cr-1987 改版）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「能力配置」分区（scope=agent，
// 已装备 auto-title 行的 Agent）与全局设置「辅助模型」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量（aux-model.ts 纯库）；本单元缺省是动态的 run 路由
// 模型——不伪造 default，缺省语义写进 placeholder（下拉「未设置」项文案）与 description。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { AUTO_TITLE_UNIT } from './aux-model.ts';

/** 派生全局组落点：辅助模型节（cr-1987——辅助功能〔会话命名〕用什么模型，与「模型管理」
 *  〔连接与凭据〕分节；无域行认领，整节 = 声明驱动渲染。后续辅助模型单元加声明即入本节） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'auxModels', label: '辅助模型', order: 14, group: 'main' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: AUTO_TITLE_UNIT,
    label: '自动标题',
    section: 'auxModels',
    fields: [
      {
        name: 'model',
        label: '自动标题',
        type: 'model',
        placeholder: '会话模型（与对话同一路由）',
        description: '会话标题生成（首步后 LLM 一句 24 字概括）用什么模型——小调用不必用主对话模型。下拉只列模型管理里已读取到清单的连接的模型；选「会话模型」或留空 = 与本对话同一路由模型。取值序：工作区 > 本 Agent > 全局 > 会话模型。所选模型的连接已删除 / 模型已下架时回落会话模型并在壳 stderr 告警。',
        agentDescription: '对本 Agent 的全部会话生效。未设置 = 继承工作区 / 全局设置，再回落会话模型；所选模型路由不到连接时回落会话模型并在壳 stderr 告警。',
      },
    ],
  },
];