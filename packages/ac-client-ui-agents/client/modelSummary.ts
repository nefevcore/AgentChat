// ============================================================
// client/modelSummary.ts —— Agent 生效模型摘要（cr-1687 2026-12-10 并源）
//
// 清单列「未配置模型」判定与表单模型行说明位的默认解析共用，与投递侧
// poolFallbackRef 同口径：
//   · model 显式          → 本 Agent 配置（provider 空 = 裸名路由）
//   · model 空 + 连接显式  → 该连接的默认模型（引用——连接热更即跟随）
//   · 双空                → 全局默认连接（default:true 优先，缺省首条）
//   · 模型池无连接         → 未配置
// cr-1687 自编辑器内联抽成纯函数单源；cr-1700 清单列只陈述身份，行摘要文案
// （modelSummaryText）随「一次显式大量」的列表页形态退役；cr-1720 表单「当前
// 生效」读出条退役（来源词表随之退场）——默认解析改写在模型行的说明位。
// 纯模块（零 vue）：tests/model-summary.test.ts 直测。
// ============================================================
import { poolDefaultModel } from 'ac-client-ui-llm-pool/client/api';

/** 模型池读面（getPools().llmProviders——连接条目表；$ 前缀为池内保留键） */
export interface ModelPools {
  llmProviders: Record<string, unknown>;
}

/** Agent 的模型配置（AgentConfig.provider / model 双字段） */
export interface ModelRef {
  provider?: string;
  model?: string;
}

export type ModelSource = 'agent' | 'connection' | 'pool' | 'none';

export interface ModelSummary {
  provider: string;
  model: string;
  source: ModelSource;
}

function connectionEntries(pools: ModelPools): Array<[string, Record<string, unknown>]> {
  return Object.entries(pools.llmProviders).filter(
    (e): e is [string, Record<string, unknown>] => !e[0].startsWith('$') && e[1] !== null && typeof e[1] === 'object',
  );
}

/** 全局默认连接及其默认模型（与后端 defaultPoolConnection 同口径）；无连接 = null */
export function globalDefaultModelOf(pools: ModelPools): { provider: string; model: string } | null {
  const entries = connectionEntries(pools);
  const hit = entries.find(([, v]) => v.default === true) ?? entries.at(0);
  if (hit === undefined) return null;
  return { provider: hit[0], model: poolDefaultModel(hit[1]) ?? '' };
}

export function modelSummaryOf(ref: ModelRef, pools: ModelPools): ModelSummary {
  const provider = typeof ref.provider === 'string' && ref.provider ? ref.provider : '';
  if (typeof ref.model === 'string' && ref.model) {
    return { provider, model: ref.model, source: 'agent' };
  }
  const conn = provider
    ? { provider, model: poolDefaultModel(pools.llmProviders[provider]) ?? '' }
    : globalDefaultModelOf(pools);
  if (conn === null) return { provider: '', model: '', source: 'none' };
  return { provider: conn.provider, model: conn.model, source: provider ? 'connection' : 'pool' };
}
