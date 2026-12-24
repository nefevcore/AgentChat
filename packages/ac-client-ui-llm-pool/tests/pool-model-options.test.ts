// ============================================================
// ac-client-ui-llm-pool/tests/pool-model-options.test.ts —— 模型菜单
// 分组 / 发现补拉 / 引用可达性 / 单下拉平铺选项（cr-1689：自 ChatInput 抽出，
// 与设置「默认会话设置」节共用；cr-1722：双下拉合并——选项平铺与引用文案）
// ============================================================
import { describe, it, expect } from 'vitest';
import { discoverPoolModels, poolModelGroups, poolModelPickerOptions, poolModelReachable, poolModelSelectOptions, poolModelRefLabel } from '../client/poolApi.ts';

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

describe('poolModelSelectOptions（单下拉平铺选项——cr-1722）', () => {
  it('值 = name@model，文案同形（cr-1987：同一模型登记在多个连接时收起态可辨）+ 前导弱化段 prefix = name@（cr-1999：弹层行分段渲染，省略只吃连接段、模型名不缩）；组名只在组首项带（Select 在组名变化处画组标题）；品牌图标随行；hidden 不进', () => {
    const opts = poolModelSelectOptions(poolModelGroups(POOLS));
    expect(opts).toEqual([
      { value: 'zai@glm-5.3', label: 'zai@glm-5.3', prefix: 'zai@', group: 'zai', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'zai@glm-4', label: 'zai@glm-4', prefix: 'zai@', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'bare@b-2', label: 'bare@b-2', prefix: 'bare@', group: 'bare' },
      { value: 'bare@b-1', label: 'bare@b-1', prefix: 'bare@' },
    ]);
    expect(poolModelSelectOptions([])).toEqual([]);
  });
});

describe('poolModelRefLabel（模型引用读出文案）', () => {
  it('name@model 原样（cr-1987 统一 name@model 形）；name@ → 「p@连接默认」；裸名原样', () => {
    expect(poolModelRefLabel('zai@glm-5.3')).toBe('zai@glm-5.3');
    expect(poolModelRefLabel('zai@')).toBe('zai@连接默认');
    expect(poolModelRefLabel('glm-5.3')).toBe('glm-5.3');
  });
});

describe('poolModelPickerOptions（模型单下拉完整选项表——cr-1723）', () => {
  it('默认项文案取入参；每组组首「p@模型（连接默认）」+ 逐个模型（值 p@ / p@m，文案 name@model 全形 + 前导弱化段 prefix = p@，cr-1999）；品牌图标随行；hidden 不进', () => {
    expect(poolModelPickerOptions(POOLS, '默认（全局默认模型）')).toEqual([
      { value: '', label: '默认（全局默认模型）' },
      { value: 'zai@', label: 'zai@glm-5.3（连接默认）', prefix: 'zai@', group: 'zai', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'zai@glm-5.3', label: 'zai@glm-5.3', prefix: 'zai@', group: 'zai', icon: 'si-zai', iconColor: '#134cff' }, // 组首模型仍带组名——与前一项「连接默认」同组，Select 不重复画标题
      { value: 'zai@glm-4', label: 'zai@glm-4', prefix: 'zai@', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'bare@', label: 'bare@b-2（连接默认）', prefix: 'bare@', group: 'bare' }, // 未设 defaultModel → 清单「最新」一项
      { value: 'bare@b-2', label: 'bare@b-2', prefix: 'bare@', group: 'bare' },
      { value: 'bare@b-1', label: 'bare@b-1', prefix: 'bare@' },
    ]);
  });

  it('无可选模型（空 / 坏形态 / 仅无清单连接）：默认项后出禁选的说明项', () => {
    for (const pools of [undefined, null, 'x', {}, { nocache: {} }, { $internal: { models: ['x'] } }]) {
      const opts = poolModelPickerOptions(pools, '默认');
      expect(opts).toHaveLength(2);
      expect(opts[0]).toEqual({ value: '', label: '默认' });
      expect(opts[1]!.disabled).toBe(true);
      expect(opts[1]!.group).toBeUndefined();
    }
  });
});
