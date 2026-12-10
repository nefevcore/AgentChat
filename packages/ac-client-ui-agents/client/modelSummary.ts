// ============================================================
// client/modelSummary.ts —— Agent 生效模型摘要（cr-1687 2026-12-10 并源）
//
// 列表行卡与编辑器「当前生效」读出共用，与投递侧 poolFallbackRef 同口径：
//   · model 显式          → 本 Agent 配置（provider 空 = 裸名路由）
//   · model 空 + 连接显式  → 该连接的默认模型（引用——连接热更即跟随）
//   · 双空                → 全局默认连接（default:true 优先，缺省首条）
//   · 模型池无连接         → 未配置
// 此前摘要是编辑器内联私有：列表要显示模型就得再抄一份——抽成纯函数单源。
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

/** 摘要来源词（编辑器「当前生效」读出） */
export const MODEL_SOURCE_LABEL: Record<ModelSource, string> = {
  agent: '本 Agent 配置',
  connection: '连接默认',
  pool: '全局默认',
  none: '无可用连接',
};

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

/** 行卡摘要文案（一行）：来源随文可辨——显式配置写「连接 / 模型」、连接默认
 *  与全局默认各带来源词（同一模型名下「跟随默认」与「显式钉定」是两件事）；
 *  连接未设默认模型时如实说，不编造模型名。 */
export function modelSummaryText(s: ModelSummary): string {
  if (s.source === 'none') return '未配置模型';
  if (!s.model) return s.provider + '（未设默认模型）';
  if (s.source === 'agent') return s.provider ? s.provider + ' / ' + s.model : s.model + ' · 自动路由';
  if (s.source === 'connection') return s.provider + ' · 默认 ' + s.model;
  return '全局默认 ' + s.provider + ' / ' + s.model;
}

