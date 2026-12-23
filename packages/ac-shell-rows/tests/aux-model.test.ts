// ============================================================
// aux-model.test.ts —— 辅助模型引用的纯解析（cr-1981 立；cr-1987 改 `name@model` 单键）：
// 层序 工作区 > Agent > 全局 > run 路由模型；含 @ 却拆不完整 / 非对象单元 = 未配置。
// ============================================================
import { describe, it, expect } from 'vitest';
import { auxModelOf, resolveAuxModel } from '../src/aux-model.ts';

const RUN = { model: 'glm-main', provider: 'pool-main' };
const none = { workspace: undefined, agent: undefined, global: undefined };

describe('auxModelOf：单元原值 → 模型引用（name@model 单键）', () => {
  it('裸名 = 按模型名路由；`p@m` = 显式连接 + 模型；两端空白裁掉', () => {
    expect(auxModelOf({ model: ' glm-flash ' })).toEqual({ model: 'glm-flash' });
    expect(auxModelOf({ model: ' pool-b@glm-flash ' })).toEqual({ model: 'glm-flash', provider: 'pool-b' });
  });

  it('含 @ 却拆不完整（`p@` / `@m`）= 未配置——纯函数不解析连接默认模型；model 非字符串 = 未配置', () => {
    expect(auxModelOf({ model: 'pool-b@' })).toBeUndefined();
    expect(auxModelOf({ model: '@glm-flash' })).toBeUndefined();
    expect(auxModelOf({ model: 7 })).toBeUndefined();
  });

  it('cr-1981 的 provider 独立字段已退役：盘上残留被忽略，只看 model；model 空串 / 非对象单元（字符串 / null / 数组 / 缺席）= 未配置', () => {
    expect(auxModelOf({ model: 'glm-flash', provider: 'pool-b' })).toEqual({ model: 'glm-flash' });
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

  it('按层整体采用：引用不完整的层跳过；裸名层不继承 run 的 provider', () => {
    expect(resolveAuxModel({ ...none, agent: { model: 'pool-a@' }, global: { model: 'pool-g@global-model' } }, RUN).value).toEqual({ model: 'global-model', provider: 'pool-g' });
    expect(resolveAuxModel({ ...none, agent: { model: 'a' } }, RUN).value).toEqual({ model: 'a' });
  });
});
