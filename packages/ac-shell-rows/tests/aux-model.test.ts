// ============================================================
// aux-model.test.ts —— 标题模型引用的纯解析（cr-1981）：层序 工作区 > Agent >
// 全局 > run 路由模型；值按层整体采用（provider 不跨层拼接）；仅填 provider /
// 非对象单元 = 未配置。
// ============================================================
import { describe, it, expect } from 'vitest';
import { auxModelOf, resolveAuxModel } from '../src/aux-model.ts';

const RUN = { model: 'glm-main', provider: 'pool-main' };
const none = { workspace: undefined, agent: undefined, global: undefined };

describe('auxModelOf：单元原值 → 模型引用', () => {
  it('model 非空字符串才算配置；provider 空串 / 非字符串视为缺席；两端空白裁掉', () => {
    expect(auxModelOf({ model: ' glm-flash ' })).toEqual({ model: 'glm-flash' });
    expect(auxModelOf({ model: 'glm-flash', provider: ' pool-b ' })).toEqual({ model: 'glm-flash', provider: 'pool-b' });
    expect(auxModelOf({ model: 'glm-flash', provider: '' })).toEqual({ model: 'glm-flash' });
    expect(auxModelOf({ model: 'glm-flash', provider: 7 })).toEqual({ model: 'glm-flash' });
  });

  it('仅填 provider / model 空串 / 非对象单元（字符串 / null / 数组 / 缺席）= 未配置', () => {
    expect(auxModelOf({ provider: 'pool-b' })).toBeUndefined();
    expect(auxModelOf({ model: '   ' })).toBeUndefined();
    expect(auxModelOf('glm-flash')).toBeUndefined();
    expect(auxModelOf(null)).toBeUndefined();
    expect(auxModelOf(['glm-flash'])).toBeUndefined();
    expect(auxModelOf(undefined)).toBeUndefined();
  });
});

describe('resolveAuxModel：工作区 > Agent > 全局 > run 路由模型', () => {
  it('三层均未配置 → run 路由模型（来源「会话模型」）', () => {
    expect(resolveAuxModel(none, RUN)).toEqual({ value: RUN, layer: '会话模型' });
  });

  it('单层配置 → 该层；层序 工作区 > Agent > 全局', () => {
    expect(resolveAuxModel({ ...none, global: { model: 'g' } }, RUN)).toEqual({ value: { model: 'g' }, layer: '全局 config' });
    expect(resolveAuxModel({ ...none, agent: { model: 'a' } }, RUN)).toEqual({ value: { model: 'a' }, layer: 'Agent 设置' });
    expect(resolveAuxModel({ ...none, workspace: { model: 'w' } }, RUN)).toEqual({ value: { model: 'w' }, layer: '工作区设置' });
    expect(resolveAuxModel({ workspace: { model: 'w' }, agent: { model: 'a' }, global: { model: 'g' } }, RUN).value).toEqual({ model: 'w' });
  });

  it('按层整体采用：Agent 层只写 model 时不继承全局层 / run 的 provider；仅填 provider 的层跳过', () => {
    expect(resolveAuxModel({ ...none, agent: { model: 'a' }, global: { model: 'g', provider: 'pool-g' } }, RUN).value).toEqual({ model: 'a' });
    expect(resolveAuxModel({ ...none, agent: { provider: 'pool-a' }, global: { model: 'g', provider: 'pool-g' } }, RUN).value).toEqual({ model: 'g', provider: 'pool-g' });
    expect(resolveAuxModel({ ...none, agent: { model: 'a', provider: 'pool-a' } }, RUN).value).toEqual({ model: 'a', provider: 'pool-a' });

  });
});
