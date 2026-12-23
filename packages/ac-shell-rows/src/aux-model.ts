// ============================================================
// aux-model.ts —— 辅助功能模型引用的纯解析（cr-1981 2026-12-24）
//
// 辅助功能（首例：auto-title 行的会话命名）不必用主对话模型——per-Agent 单元
// 声明 model / provider 两字段（global-config.ts，Agent 设置「行配置」分区 + 全局
// 「模型管理」派生组），层序 = 设置分层标准链的工作区 → Agent → 全局三段（会话层
// 无此单元），全未配置回落 run 路由模型（本行立前的现行为）。
// 值是二元组 {provider?, model}，按层整体采用：首层有合法 model 即取该层的
// model + provider，不跨层拼接——provider 限定的是它自己那层登记的 model，
// Agent 层只写 model 时不该继承全局层的 provider。仅填 provider 不算配置。
// 首见合法值经 pickLayered（settings-layers 单源——候选与缺省由消费方给）。
// 零 cordis 依赖。连接池可路由性不在此判（纯函数无池知识）——消费方持 llm
// 服务现判，未知模型回落 + warn。
// ============================================================

import { pickLayered, type SettingHit } from 'ac-agents-core';

/** per-Agent 单元名（= auto-title 行 id：Agent 面板「行配置」分区按已装备行筛单元，单元名即行 id） */
export const AUTO_TITLE_UNIT = 'auto-title';

/** 模型引用（llm.chat 的路由键；provider 缺席 = 按模型名路由） */
export interface AuxModelRef {
  model: string;
  provider?: string;
}

/** 全不命中时的层名（= 回落 run 路由模型；消费方据此判「未配置」） */
export const RUN_MODEL_LAYER = '会话模型';

/** 单元原值 → 模型引用：model 须非空字符串；provider 空串 / 非字符串视为缺席；非对象单元 → 未配置 */
export function auxModelOf(unit: unknown): AuxModelRef | undefined {
  if (unit === null || typeof unit !== 'object' || Array.isArray(unit)) return undefined;
  const { model, provider } = unit as { model?: unknown; provider?: unknown };
  if (typeof model !== 'string' || model.trim() === '') return undefined;
  const p = typeof provider === 'string' ? provider.trim() : '';
  return { model: model.trim(), ...(p !== '' ? { provider: p } : {}) };
}

/** 层序解析：工作区 > Agent > 全局 > fallback（run 路由模型，layer = RUN_MODEL_LAYER）；每层经 auxModelOf 整体判定 */
export function resolveAuxModel(
  units: { workspace: unknown; agent: unknown; global: unknown },
  fallback: AuxModelRef,
): SettingHit<AuxModelRef> {
  return pickLayered<AuxModelRef>([
    { layer: '工作区设置', value: units.workspace },
    { layer: 'Agent 设置', value: units.agent },
    { layer: '全局 config', value: units.global },
  ], auxModelOf, fallback, RUN_MODEL_LAYER);
}
