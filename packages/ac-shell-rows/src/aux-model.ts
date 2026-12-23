// ============================================================
// aux-model.ts —— 辅助功能模型引用的纯解析（cr-1981 2026-12-24；cr-1987 改单键引用）
//
// 辅助功能（首例：auto-title 行的会话命名）不必用主对话模型——per-Agent 单元声明一个
// model 字段（global-config.ts，Agent 设置「能力配置」分区 + 全局「辅助模型」节），值是
// `name@model` 引用串（与 Agent 模型 / 会话默认模型同一引用语法，解析并源 ac-llm
// splitModelRef：含 @ 且两段非空 = 显式连接；裸名 = 按模型名路由）。层序 = 设置分层
// 标准链的工作区 → Agent → 全局三段（会话层无此单元），全未配置回落 run 路由模型
//（本行立前的现行为）。首见合法值经 pickLayered（settings-layers 单源——候选与缺省由
// 消费方给）。零 cordis 依赖。连接池可路由性不在此判（纯函数无池知识）——消费方持 llm
// 服务现判，未知模型回落 + warn。
// cr-1981 的 provider 独立字段已退役（同日改版：下拉单选即写 `p@m`，两键消歧的手填形态
// 不再需要）；盘上残留的 provider 键被忽略。
// ============================================================

import { splitModelRef } from 'ac-llm';
import { pickLayered, type SettingHit } from 'ac-agents-core';

/** per-Agent 单元名（= auto-title 行 id：Agent 面板「能力配置」分区按已装备行筛单元，单元名即行 id） */
export const AUTO_TITLE_UNIT = 'auto-title';

/** 模型引用（llm.chat 的路由键；provider 缺席 = 按模型名路由） */
export interface AuxModelRef {
  model: string;
  provider?: string;
}

/** 全不命中时的层名（= 回落 run 路由模型；消费方据此判「未配置」） */
export const RUN_MODEL_LAYER = '会话模型';

/**
 * 单元原值 → 模型引用：model 须非空字符串，按 name@model 语法拆分；含 @ 却拆不完整
 *（`p@` / `@m`）= 未配置——「只填连接」与引用语法无关，纯函数也不解析连接默认模型。
 * 非对象单元 → 未配置。
 */
export function auxModelOf(unit: unknown): AuxModelRef | undefined {
  if (unit === null || typeof unit !== 'object' || Array.isArray(unit)) return undefined;
  const raw = (unit as { model?: unknown }).model;
  if (typeof raw !== 'string') return undefined;
  const m = raw.trim();
  if (m === '') return undefined;
  const ref = splitModelRef(m);
  if (m.includes('@') && ref.provider === undefined) return undefined;
  return ref;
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