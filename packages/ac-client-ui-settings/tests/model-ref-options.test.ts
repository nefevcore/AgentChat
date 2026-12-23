// ============================================================
// model-ref-options.test.ts —— 声明字段 model 型的选项源插槽（cr-1987）
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  ensureModelRefSource, hasModelRefSource, modelRefOptions, registerModelRefSource, withCurrentOption,
} from '../client/modelRefOptions.ts';

describe('选项源插槽：无源 = 空表（渲染件退化为文本）；注册即可读；ensure 同源一次', () => {
  it('无源：hasModelRefSource false、options 空；withCurrentOption 对空表只补现值', () => {
    expect(hasModelRefSource()).toBe(false);
    expect(modelRefOptions('默认')).toEqual([]);
    expect(withCurrentOption([], 'zai@glm')).toEqual([{ value: 'zai@glm', label: 'zai@glm' }]);
    expect(withCurrentOption([], undefined)).toEqual([]);
  });

  it('注册后 options 直通源；多次 ensure 同源只调一次；重注册新源重新 ensure', () => {
    let ensured = 0;
    const a = { ensure: () => { ensured++; }, options: (d: string) => [{ value: '', label: d }, { value: 'p@m', label: 'p@m', group: 'p' }] };
    registerModelRefSource(a);
    expect(hasModelRefSource()).toBe(true);
    expect(modelRefOptions('会话模型')).toEqual([{ value: '', label: '会话模型' }, { value: 'p@m', label: 'p@m', group: 'p' }]);
    ensureModelRefSource();
    ensureModelRefSource();
    expect(ensured).toBe(1);
    registerModelRefSource({ ensure: () => { ensured += 10; }, options: (d) => [{ value: '', label: d }] });
    ensureModelRefSource();
    expect(ensured).toBe(11);
    expect(modelRefOptions('x')).toEqual([{ value: '', label: 'x' }]);
  });

  it('withCurrentOption：现值已在清单不重复；不在清单（连接已删 / 模型下架）追加原串可见可改', () => {
    const opts = [{ value: '', label: '默认' }, { value: 'p@m', label: 'p@m' }];
    expect(withCurrentOption(opts, 'p@m')).toEqual(opts);
    expect(withCurrentOption(opts, 'gone@x')).toEqual([...opts, { value: 'gone@x', label: 'gone@x' }]);
    expect(withCurrentOption(opts, '')).toEqual(opts);
  });
});