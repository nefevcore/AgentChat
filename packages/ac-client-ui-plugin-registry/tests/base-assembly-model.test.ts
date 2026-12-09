// ============================================================
// ac-client-ui-plugin-registry/tests/base-assembly-model.test.ts
// —— 基座装配纯函数模型契约锁（cr-1682）：行分类 / 工具归并 / 键面推断 /
// 值格式化。纯函数零 rpc——直接调用。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  categoryOf, mergeCatalog, configKeysOf, fmtVal, layerEntryOf, recordOf, CATEGORY_ORDER,
} from '../client/baseAssemblyModel.ts';

describe('baseAssemblyModel · 行分类', () => {
  it('第三方行恒归 third；出厂行按 id 词表；未命中归 other', () => {
    expect(categoryOf({ id: 'browser' })).toBe('web');
    expect(categoryOf({ id: 'fs-tools' })).toBe('tools');
    expect(categoryOf({ id: 'subagent' })).toBe('collab');
    expect(categoryOf({ id: 'browser', plugin: 'ac-x' })).toBe('third');
    expect(categoryOf({ id: 'never-seen' })).toBe('other');
    expect(CATEGORY_ORDER).not.toContain('other'); // other 不进分类芯片（兜底归「全部」）
  });
});

describe('baseAssemblyModel · mergeCatalog（工具归并）', () => {
  const rows = [
    { id: 'browser', tree: 'shell' as const, zone: 'capability' as const, path: 'packages/ac-web-tools' },
    { id: 'web-tools', tree: 'shell' as const, zone: 'capability' as const, path: 'packages/ac-web-tools' },
    { id: 'fs-tools', tree: 'shell' as const, zone: 'capability' as const, path: 'packages/ac-fs-tools' },
    { id: 'tools', tree: 'shell' as const, zone: 'skeleton' as const, path: 'packages/ac-tools' },
    { id: 'config', tree: 'host' as const, path: 'packages/ac-config' },
  ];
  it('owner = 行 id 精确命中；owner 尾段唯一命中行时归并；同包多行不归并（不误导）；无归属丢弃', () => {
    const tools = [
      { name: 'browser', owner: 'ac-web-tools' },   // 同包两行（browser / web-tools）→ 不归并
      { name: 'web_search', owner: 'ac-web-tools' },
      { name: 'read', owner: 'ac-fs-tools' },       // 尾段唯一命中 fs-tools
      { name: 'browse', owner: 'browser' },         // 行 id 精确命中（即便同包多行）
      { name: 'go', owner: 'unknown-pkg' },         // 无归属行——丢弃
    ];
    const m = mergeCatalog(rows, tools);
    expect(m.byId.get('browser')!.tools).toEqual(['browse']);
    expect(m.byId.get('web-tools')!.tools).toEqual([]);
    expect(m.byId.get('fs-tools')!.tools).toEqual(['read']);
    expect(m.byTree.host.map((r) => r.id)).toEqual(['config']);
    expect(m.byTree.shell).toHaveLength(4);
  });
  it('无工具目录 → 各行 tools 恒空', () => {
    const m = mergeCatalog(rows, []);
    expect(m.byId.get('browser')!.tools).toEqual([]);
  });
});

describe('baseAssemblyModel · configKeysOf / fmtVal / recordOf / layerEntryOf', () => {
  it('键面：声明优先；未声明 = 两层键并集排序；两层皆空 = 空', () => {
    expect(configKeysOf({ id: 'x', configKeys: ['b', 'a'] }, {}, {})).toEqual(['b', 'a']);
    expect(configKeysOf({ id: 'x' }, { b: 1 }, { a: 2, c: 3 })).toEqual(['a', 'b', 'c']);
    expect(configKeysOf({ id: 'x' }, undefined, 'not-object')).toEqual([]);
  });
  it('值格式化：布尔 / 数组 / 对象 / 空值', () => {
    expect(fmtVal(true)).toBe('开');
    expect(fmtVal(['a', 'b'])).toBe('a、b');
    expect(fmtVal([])).toBe('（空）');
    expect(fmtVal({ k: 1 })).toBe('{"k":1}');
    expect(fmtVal(undefined)).toBe('—');
    expect(fmtVal(null)).toBe('—');
    expect(fmtVal('x')).toBe('x');
  });
  it('recordOf：对象放行、数组 / 标量 / null → undefined', () => {
    expect(recordOf({ a: 1 })).toEqual({ a: 1 });
    expect(recordOf([1])).toBeUndefined();
    expect(recordOf('s')).toBeUndefined();
    expect(recordOf(null)).toBeUndefined();
  });
  it('layerEntryOf：按 id 查层条目', () => {
    expect(layerEntryOf([{ id: 'a', disabled: true }], 'a')).toEqual({ id: 'a', disabled: true });
    expect(layerEntryOf([{ id: 'a' }], 'b')).toBeUndefined();
  });
});
