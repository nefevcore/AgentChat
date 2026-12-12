// ============================================================
// ac-client-ui-llm-pool/tests/pool-default-model.test.ts —— 连接默认模型
// 解析单测（cr-312 建立时兼测切 Provider 落点 modelOnProviderSwitch；
// cr-1722 该函数随连接 × 模型双下拉退役——发现缓存的对象形态归一由
// poolModelEntries 承担，分组口径见 pool-model-options.test.ts）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { poolDefaultModel } from '../client/poolApi.ts';

/** 对象形态发现缓存（PoolManager 读取清单回写 config 的真实形态）。
 *  版本式命名——降序字典序首项 ≈ 命名最新（与后端 newestVisibleModel
 *  同假设；英文词序命名如 older/newest 不满足字典序，不作夹具） */
const OBJ_ENTRY = { base_url: 'https://x.example/v1', models: [
  { model: 'm-1' },
  { model: 'm-3', vision: true },
  { model: 'm-2', hidden: true },
] };

describe('poolDefaultModel（连接默认模型——与后端 defaultPoolConnection 同口径）', () => {
  it('defaultModel 优先 → 旧别名 model → 可见清单降序首项（hidden 跳过）', () => {
    expect(poolDefaultModel({ ...OBJ_ENTRY, defaultModel: 'd-1' })).toBe('d-1');
    expect(poolDefaultModel({ model: 'legacy-1' })).toBe('legacy-1');
    expect(poolDefaultModel(OBJ_ENTRY)).toBe('m-3');
  });

  it('字符串数组形态（宽容双形态归一）与空/坏形态', () => {
    expect(poolDefaultModel({ models: ['a-2', 'a-1'] })).toBe('a-2');
    expect(poolDefaultModel(undefined)).toBeUndefined();
    expect(poolDefaultModel({ models: 'nope' })).toBeUndefined();
    expect(poolDefaultModel({ models: [{ model: 'only-hidden', hidden: true }] })).toBeUndefined();
  });
});

