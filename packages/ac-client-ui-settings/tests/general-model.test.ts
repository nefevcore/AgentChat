// ============================================================
// general-model.test.ts —— 声明驱动设置节的纯函数（通用节 cr-1684；面板
// 路由 cr-1690）
// 声明字段 → 控件映射 / 点路径取值 / 默认态判定 / 提交类型闸 / 面板路由。
// ============================================================
import { describe, it, expect } from 'vitest';
import type { GlobalConfigEntry, GlobalConfigField } from 'ac-extension-core';
import {
  GENERAL_SECTION, boolOf, controlValueOf, editTextOf, effectTextOf, fieldMetaOf, groupsForSection, isInstant, isNonDefault,
  isSet, parseCommit, rowLabelOf, sectionOf, valueAt,
} from '../client/generalModel.ts';

const field = (over: Partial<GlobalConfigField>): GlobalConfigField =>
  ({ key: 'settings.x.k', label: 'x', type: 'string', ...over }) as GlobalConfigField;

describe('cr-1684 · 声明字段 → 控件映射', () => {
  it('类型映射：number / enum→select / string→text / list·json·text→textarea / file→text', () => {
    expect(fieldMetaOf(field({ type: 'number', min: 0, step: 5, default: 10 })))
      .toEqual({ key: 'settings.x.k', label: 'x', description: '', type: 'number', min: 0, max: undefined, step: 5, placeholder: '缺省 10' });
    expect(fieldMetaOf(field({ type: 'string', enum: ['ask', 'deny'], default: 'ask' })))
      .toEqual({ key: 'settings.x.k', label: 'x', description: '', type: 'select', options: [{ label: 'ask', value: 'ask' }, { label: 'deny', value: 'deny' }], default: 'ask' });
    expect(fieldMetaOf(field({ type: 'string', pattern: '^wss?://' })).type).toBe('text');
    expect(fieldMetaOf(field({ type: 'string', pattern: '^wss?://' })).placeholder).toBeUndefined(); // 无声明缺省不造占位
    expect(fieldMetaOf(field({ type: 'list' }))).toMatchObject({ type: 'textarea', rows: 4 });
    expect(fieldMetaOf(field({ type: 'json' }))).toMatchObject({ type: 'textarea', rows: 5, placeholder: 'JSON' });
    expect(fieldMetaOf(field({ type: 'text' }))).toMatchObject({ type: 'textarea', rows: 4 });
    expect(fieldMetaOf(field({ type: 'file' })).type).toBe('text'); // 路径字符串——无原生文件对话框
    expect(fieldMetaOf(field({ description: '说明' })).description).toBe('说明');
  });

  it('即时型判定：布尔 / 枚举下拉选择即写，其余失焦提交', () => {
    expect(isInstant(field({ type: 'boolean' }))).toBe(true);
    expect(isInstant(field({ type: 'string', enum: ['a'] }))).toBe(true);
    expect(isInstant(field({ type: 'string' }))).toBe(false);
    expect(isInstant(field({ type: 'number' }))).toBe(false);
  });

  it('生效时机文案：缺省即时 / new-shell / restart', () => {
    expect(effectTextOf(field({}))).toBe('即时生效');
    expect(effectTextOf(field({ effect: 'immediate' }))).toBe('即时生效');
    expect(effectTextOf(field({ effect: 'new-shell' }))).toContain('新启动的 Agent 壳');
    expect(effectTextOf(field({ effect: 'restart' }))).toContain('重启后端');
  });

  it('枚举候选文案（cr-1686）：enumLabels 为 label 单源；未覆盖的候选回落裸值', () => {
    const meta = fieldMetaOf(field({ type: 'string', enum: ['allow', 'ask'], enumLabels: { allow: '沙箱内自动放行' }, default: 'ask' }));
    expect(meta.options).toEqual([{ label: '沙箱内自动放行', value: 'allow' }, { label: 'ask', value: 'ask' }]);
  });
});

describe('cr-1684 · 现值与默认态', () => {
  const config = { settings: { fileSnapshots: { maxBytes: 0 }, 'permission-gate': { onAsk: 'allow' }, devMode: false } };

  it('valueAt：点路径取值（0 / false 是合法值；中途非对象 → undefined）', () => {
    expect(valueAt(config, 'settings.fileSnapshots.maxBytes')).toBe(0);
    expect(valueAt(config, 'settings.devMode')).toBe(false);
    expect(valueAt(config, 'settings.permission-gate.onAsk')).toBe('allow'); // 段内连字符
    expect(valueAt(config, 'settings.fileSnapshots.maxAgeDays')).toBeUndefined();
    expect(valueAt(config, 'settings.devMode.x')).toBeUndefined();
    expect(valueAt(undefined, 'a')).toBeUndefined();
  });

  it('isSet / isNonDefault：键在场即设置；偏离缺省才点亮左条', () => {
    const f = field({ key: 'settings.fileSnapshots.maxBytes', type: 'number', default: 2097152 });
    expect(isSet(config, f)).toBe(true);
    expect(isNonDefault(config, f)).toBe(true);
    const unset = field({ key: 'settings.fileSnapshots.maxAgeDays', type: 'number', default: 30 });
    expect(isSet(config, unset)).toBe(false);
    expect(isNonDefault(config, unset)).toBe(false);
    const same = field({ key: 'settings.devMode', type: 'boolean', default: false });
    expect(isSet(config, same)).toBe(true); // 显式写了缺省值：已设置但非「偏离」
    expect(isNonDefault(config, same)).toBe(false);
  });

  it('boolOf：布尔值原样；未设置 / 非法值 → 声明缺省 → false', () => {
    expect(boolOf(config, field({ key: 'settings.devMode', type: 'boolean', default: true }))).toBe(false);
    expect(boolOf(config, field({ key: 'settings.nope', type: 'boolean', default: true }))).toBe(true);
    expect(boolOf(config, field({ key: 'settings.fileSnapshots', type: 'boolean' }))).toBe(false); // 非布尔值
  });

  it('editTextOf：未设置空串；json 缩进；list 逐行；其余 String', () => {
    expect(editTextOf(field({ type: 'json' }), undefined)).toBe('');
    expect(editTextOf(field({ type: 'json' }), { a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(editTextOf(field({ type: 'list' }), ['x', 'y'])).toBe('x\ny');
    expect(editTextOf(field({ type: 'number' }), 0)).toBe('0');
    expect(editTextOf(field({ type: 'file' }), 'mcp.json')).toBe('mcp.json');
  });
});

describe('cr-1686 · 控件绑定值（controlValueOf）——下拉回显跟随落盘值', () => {
  const select = field({ key: 'settings.permission-gate.onAsk', type: 'string', enum: ['allow', 'ask', 'deny'], default: 'ask' });
  const num = field({ key: 'settings.fileSnapshots.maxBytes', type: 'number', default: 2097152 });
  const config = { settings: { 'permission-gate': { onAsk: 'allow' }, fileSnapshots: { maxBytes: 0 } } };

  it('即时型（下拉）绑现值本体：已设置 = 落盘值；未设置 = undefined（SettingField 回落声明缺省）', () => {
    expect(controlValueOf(select, config, {})).toBe('allow'); // 曾恒绑 undefined——写成功而下拉永显缺省
    expect(controlValueOf(select, {}, {})).toBeUndefined();
  });

  it('文本型：草稿优先；无草稿 = 现值的编辑文本（0 是合法值；未设置为空串）', () => {
    expect(controlValueOf(num, config, { 'settings.fileSnapshots.maxBytes': '4096' })).toBe('4096');
    expect(controlValueOf(num, config, {})).toBe('0');
    expect(controlValueOf(num, {}, {})).toBe('');
  });
});

describe('cr-1684 · 提交类型闸（parseCommit）', () => {
  it('number：空 = 清空（删键，不是 0）；非数 / 越界拒绝；范围内通过', () => {
    const f = field({ type: 'number', min: 0, max: 10, step: 1 });
    expect(parseCommit(f, '')).toEqual({ kind: 'clear' });
    expect(parseCommit(f, '  ')).toEqual({ kind: 'clear' });
    expect(parseCommit(f, 'abc')).toMatchObject({ kind: 'invalid' });
    expect(parseCommit(f, '11')).toEqual({ kind: 'invalid', error: '须在 0 ~ 10 之间' });
    expect(parseCommit(f, '4.5')).toEqual({ kind: 'value', value: 4.5 });
    expect(parseCommit(field({ type: 'number', min: 0 }), '-1')).toMatchObject({ kind: 'invalid' });
  });

  it('string：trim 写入、空串放行（清除语义）、pattern 只拦非空', () => {
    const f = field({ type: 'string', pattern: '^wss?://' });
    expect(parseCommit(f, ' wss://relay.example.com ')).toEqual({ kind: 'value', value: 'wss://relay.example.com' });
    expect(parseCommit(f, '')).toEqual({ kind: 'value', value: '' });
    expect(parseCommit(f, 'http://x')).toEqual({ kind: 'invalid', error: '格式不正确' });
    expect(parseCommit(field({ type: 'file' }), ' mcp.json ')).toEqual({ kind: 'value', value: 'mcp.json' });
  });

  it('text：原样写入（多行文本不 trim）', () => {
    expect(parseCommit(field({ type: 'text' }), ' a\n b ')).toEqual({ kind: 'value', value: ' a\n b ' });
  });

  it('list：逐行去空项；空文本 = 空数组', () => {
    expect(parseCommit(field({ type: 'list' }), ' a \n\n b\n')).toEqual({ kind: 'value', value: ['a', 'b'] });
    expect(parseCommit(field({ type: 'list' }), '')).toEqual({ kind: 'value', value: [] });
  });

  it('json：合法 JSON 解析为值；非法拒绝', () => {
    expect(parseCommit(field({ type: 'json' }), '[{"id":"a"}]')).toEqual({ kind: 'value', value: [{ id: 'a' }] });
    expect(parseCommit(field({ type: 'json' }), '')).toEqual({ kind: 'invalid', error: '须为合法 JSON' });
    expect(parseCommit(field({ type: 'json' }), '{oops')).toMatchObject({ kind: 'invalid' });
  });
});
describe('cr-1690 · 声明字段的面板路由（groupsForSection / sectionOf / rowLabelOf）', () => {
  const groups: GlobalConfigEntry[] = [
    { id: 'devMode', label: '开发者模式', owner: 'ac-host-rows',
      fields: [field({ key: 'settings.devMode', label: '开发者模式', type: 'boolean' })] },
    { id: 'permissionGate', label: '权限审批', owner: 'ac-permission-gate',
      fields: [field({ key: 'settings.permission-gate.onAsk', label: '工具需审批时的缺省处置', section: 'sessionDefaults' })] },
    { id: 'timers', label: '定时任务', owner: 'ac-host-rows', fields: [
      field({ key: 'settings.timers.timezone', label: '时区' }),
      field({ key: 'settings.timers.other', label: '其他', section: 'sessionDefaults' }),
    ] },
  ];
  const present = new Set(['general', 'sessionDefaults']);
  const keysOf = (gs: GlobalConfigEntry[]) => gs.map((g) => [g.id, g.fields.map((f) => f.key)]);

  it('sectionOf：缺省通用节；声明值原样', () => {
    expect(sectionOf(field({}))).toBe(GENERAL_SECTION);
    expect(sectionOf(field({ section: 'sessionDefaults' }))).toBe('sessionDefaults');
  });

  it('通用节：未路由字段 + 显式 general 落本节；路由到在场节的字段不落通用', () => {
    expect(keysOf(groupsForSection(groups, GENERAL_SECTION, present))).toEqual([
      ['devMode', ['settings.devMode']],
      ['timers', ['settings.timers.timezone']],
    ]);
    expect(groupsForSection([groups[1]!], GENERAL_SECTION, present)).toEqual([]); // 整组路由走 = 通用节无此组
  });

  it('目标节：只收路由到本节的字段；单字段组标签按分流后的字段数算', () => {
    const sd = groupsForSection(groups, 'sessionDefaults');
    expect(keysOf(sd)).toEqual([
      ['permissionGate', ['settings.permission-gate.onAsk']],
      ['timers', ['settings.timers.other']],
    ]);
    expect(rowLabelOf(sd[0]!, sd[0]!.fields[0]!)).toBe('权限审批 · 工具需审批时的缺省处置');
    expect(rowLabelOf(sd[1]!, sd[1]!.fields[0]!)).toBe('定时任务 · 其他'); // 分流后成了单字段组：组名 ≠ 字段名 → 带前缀
    expect(rowLabelOf(groups[2]!, groups[2]!.fields[0]!)).toBe('时区'); // 原组双字段：无前缀
  });

  it('目标节缺席回落通用节（行卸载不静默丢设置）；非通用节调用不带在场集 = 不回落', () => {
    const fallen = groupsForSection(groups, GENERAL_SECTION, new Set(['general']));
    expect(fallen.flatMap((g) => g.fields.map((f) => f.key))).toEqual([
      'settings.devMode', 'settings.permission-gate.onAsk', 'settings.timers.timezone', 'settings.timers.other',
    ]);
    expect(groupsForSection(groups, 'pluginAssembly')).toEqual([]);
  });
});
