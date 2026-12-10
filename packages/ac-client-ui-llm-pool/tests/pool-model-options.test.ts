// ============================================================
// ac-client-ui-llm-pool/tests/pool-model-options.test.ts —— 模型菜单
// 分组 / 发现补拉 / 引用可达性单测（cr-1689：自 ChatInput 抽出，与设置
// 「默认会话设置」节共用）
// ============================================================
import { describe, it, expect } from 'vitest';
import { discoverPoolModels, poolModelGroups, poolModelReachable } from '../client/poolApi.ts';

const POOLS = {
  $internal: { models: ['x-internal'] },
  zai: {
    base_url: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5.3',
    models: [{ model: 'glm-5.3' }, { model: 'glm-4', vision: true }, { model: 'secret', hidden: true }],
  },
  bare: { models: ['b-2', 'b-1'] },
  nocache: { defaultModel: 'n-1' },
};

describe('poolModelGroups（模型菜单分组）', () => {
  it('只列有可见清单的连接：$ 内部键 / 无清单 / 全 hidden 不进；hidden 过滤；默认与视觉徽章、品牌图标随行', () => {
    const groups = poolModelGroups({ ...POOLS, empty: { models: [{ model: 'only-hidden', hidden: true }] } });
    expect(groups.map((g) => g.name)).toEqual(['zai', 'bare']);
    expect(groups[0]!.models).toEqual([
      { model: 'glm-5.3', isDefault: true, vision: false },
      { model: 'glm-4', isDefault: false, vision: true },
    ]);
    expect(groups[0]!.icon).toBe('si-zai');
    expect(groups[0]!.iconColor).toBe('#134cff');
    expect(groups[1]!.icon).toBeUndefined();
  });

  it('宽容：非对象 / 空值 → 空数组', () => {
    expect(poolModelGroups(undefined)).toEqual([]);
    expect(poolModelGroups(null)).toEqual([]);
    expect(poolModelGroups('x')).toEqual([]);
    expect(poolModelGroups({ a: null })).toEqual([]);
  });
});

describe('discoverPoolModels（发现清单缺失补拉）', () => {
  it('只对无清单连接各发一次；有结果即回调；失败 / 空结果静默；attempted 集阻止重试', async () => {
    const calls: string[] = [];
    const found: Array<[string, string[]]> = [];
    const attempted = new Set<string>();
    const call = async (name: string): Promise<{ models?: string[] }> => {
      calls.push(name);
      if (name === 'nocache') throw new Error('网络不通');
      return { models: name === 'fresh' ? ['m-new'] : [] };
    };
    const pools = { fresh: {}, $internal: {}, zai: { models: ['x'] }, nocache: {} };
    discoverPoolModels(pools, attempted, call, (name, models) => { found.push([name, models]); });
    expect(calls).toEqual(['fresh', 'nocache']); // 有清单 / $ 内部键不发
    await new Promise((r) => setTimeout(r, 0));
    expect(found).toEqual([['fresh', ['m-new']]]); // nocache 失败静默
    expect([...attempted].sort()).toEqual(['fresh', 'nocache']);
    discoverPoolModels(pools, attempted, call, () => undefined);
    expect(calls).toHaveLength(2); // 已尝试的不再发
    expect(discoverPoolModels(undefined, attempted, call, () => undefined)).toBeUndefined(); // 非对象不炸
  });
});

describe('poolModelReachable（模型引用可达性——保守：拿不准 = 可达）', () => {
  it('name@model：连接不在池 / 清单不含 = 不可达；连接在池无清单（未探测）= 按可达', () => {
    expect(poolModelReachable(POOLS, 'zai@glm-5.3')).toBe(true);
    expect(poolModelReachable(POOLS, 'zai@secret')).toBe(true); // hidden 是显示语义，不是不可用
    expect(poolModelReachable(POOLS, 'zai@gone')).toBe(false);
    expect(poolModelReachable(POOLS, 'gone@glm-5.3')).toBe(false);
    expect(poolModelReachable(POOLS, 'nocache@whatever')).toBe(true);
    expect(poolModelReachable(POOLS, 'bare@b-2')).toBe(true);
  });

  it('裸名：任一清单含它 = 可达；全部连接都有清单而无一含 = 不可达；有连接未探测 = 拿不准按可达', () => {
    expect(poolModelReachable(POOLS, 'b-2')).toBe(true);
    expect(poolModelReachable(POOLS, 'nope')).toBe(true); // nocache 未探测
    expect(poolModelReachable({ a: { models: ['a-1'] }, b: { models: ['b-1'] } }, 'nope')).toBe(false);
    expect(poolModelReachable({ a: { models: ['a-1'] } }, 'a-1')).toBe(true);
    expect(poolModelReachable({ a: { models: ['a-1'] } }, 'a-2')).toBe(false);
  });

  it('池为空（未装载 / 未配置 / 仅 $ 内部键）= 拿不准按可达——回落只作用于确证失效', () => {
    expect(poolModelReachable({}, 'zai@glm-5.3')).toBe(true);
    expect(poolModelReachable(undefined, 'zai@glm-5.3')).toBe(true);
    expect(poolModelReachable({ $internal: { models: ['x'] } }, 'zai@glm-5.3')).toBe(true);
  });
});
