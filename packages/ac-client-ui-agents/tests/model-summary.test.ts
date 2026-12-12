// ============================================================
// ac-client-ui-agents/tests/model-summary.test.ts —— 生效模型摘要（cr-1687）
//
// 表单「模型」分区「当前生效」读出与清单列「未配置模型」判定共用的纯函数：
// 四态来源（本 Agent 配置 / 连接默认 / 全局默认 / 未配置）与投递侧
// poolFallbackRef 同口径。
// ============================================================
import { describe, it, expect } from 'vitest';
import { globalDefaultModelOf, modelSummaryOf } from '../client/modelSummary.ts';

const pools = {
  llmProviders: {
    '$meta': { defaultModel: '保留键不参与' },
    connA: { defaultModel: 'a-default' },
    connB: { default: true, defaultModel: 'b-default' },
    connC: { models: ['c-1', 'c-2'] },
    connD: {},
  },
};

describe('cr-1687 · modelSummaryOf（四态来源）', () => {
  it('model 显式 → 本 Agent 配置（来源词可辨「显式钉定」）；provider 空 = 裸名自动路由', () => {
    expect(modelSummaryOf({ model: 'glm-4.6' }, pools)).toEqual({ provider: '', model: 'glm-4.6', source: 'agent' });
    expect(modelSummaryOf({ provider: 'connA', model: 'x' }, pools)).toEqual({ provider: 'connA', model: 'x', source: 'agent' });
  });

  it('model 空 + 连接显式 → 该连接默认模型（defaultModel → 可见清单降序首项）；连接无默认留空不编造', () => {
    expect(modelSummaryOf({ provider: 'connA' }, pools)).toEqual({ provider: 'connA', model: 'a-default', source: 'connection' });
    expect(modelSummaryOf({ provider: 'connC' }, pools)).toEqual({ provider: 'connC', model: 'c-2', source: 'connection' });
    expect(modelSummaryOf({ provider: 'connD' }, pools)).toEqual({ provider: 'connD', model: '', source: 'connection' });
  });

  it('双空 → 全局默认连接：default:true 优先于首条，$ 保留键不参与', () => {
    expect(globalDefaultModelOf(pools)).toEqual({ provider: 'connB', model: 'b-default' });
    expect(modelSummaryOf({}, pools)).toEqual({ provider: 'connB', model: 'b-default', source: 'pool' });
    const noDefaultFlag = { llmProviders: { connA: pools.llmProviders.connA, connD: pools.llmProviders.connD } };
    expect(globalDefaultModelOf(noDefaultFlag)).toEqual({ provider: 'connA', model: 'a-default' });
  });

  it('模型池无连接 → 未配置（非虚拟身份的「未配置模型」提示态判定源）', () => {
    expect(modelSummaryOf({ provider: '', model: '' }, { llmProviders: { $only: {} } }))
      .toEqual({ provider: '', model: '', source: 'none' });
  });
});
