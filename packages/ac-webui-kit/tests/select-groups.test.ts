// @vitest-environment jsdom
// ============================================================
// ac-webui-kit/tests/select-groups.test.ts —— 表单下拉标准件 Select 的
// 分组 / 禁选 / 键盘契约（cr-1722）
//
// 真渲染（createApp 直 mount——项目惯例，@vue/test-utils 不可用）：弹层
// Teleport 到 body，断言落在 document.body。锁定：组标题只在组名变化处
// 渲染（首组前无分隔线、组间有）；触发器只显选项 label（cr-1987 起组名不前缀）；
// 禁选项指针 / 键盘都不可选；方向键开菜单即渲染弹层（此前 open 置位但
// 定位未就位——弹层不出现）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import Select from '../src/base/Select.vue';

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
});

/** 等异步编排落定（toggle 内 await nextTick 后才定位并渲染弹层） */
async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) { await new Promise<void>((r) => setTimeout(r, 0)); await nextTick(); }
}

function mountSelect(options: Array<Record<string, unknown>>, modelValue = '') {
  const picked: string[] = [];
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({
    render: () => h(Select, {
      options,
      modelValue,
      'onUpdate:modelValue': (v: string) => picked.push(v),
    } as never),
  });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return {
    picked,
    trigger: () => root.querySelector<HTMLButtonElement>('.ui-sel-trigger')!,
    valueText: () => root.querySelector('.ui-sel-value')?.textContent?.trim() ?? '',
    valueTitle: () => root.querySelector('.ui-sel-value')?.title ?? '',
    menu: () => document.body.querySelector<HTMLElement>('.ui-sel-menu'),
  };
}

function key(el: HTMLElement, k: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
}

/** 默认项 + a / b 两组（b 组与 a 组同名模型 x——跨组同名） */
const GROUPED = [
  { value: '', label: '默认' },
  { value: 'a@x', label: 'x', group: 'a' },
  { value: 'a@y', label: 'y' },
  { value: 'b@x', label: 'x', group: 'b' },
];

describe('Select 分组（cr-1722）', () => {
  it('组标题只在组名变化处渲染：首组前无分隔线、组间有；选项行数与 options 一致', async () => {
    const s = mountSelect(GROUPED);
    s.trigger().click();
    await settle();
    const menu = s.menu()!;
    expect(menu).not.toBeNull();
    expect(Array.from(menu.querySelectorAll('.ui-dd-group'), (g) => g.textContent?.trim())).toEqual(['a', 'b']);
    expect(menu.querySelectorAll('.ui-dd-div')).toHaveLength(2); // 默认项 → a 组、a 组 → b 组各一条
    expect(menu.querySelectorAll('.ui-dd-opt')).toHaveLength(4);
    expect(Array.from(menu.querySelectorAll('.ui-dd-opt-name'), (n) => n.textContent?.trim())).toEqual(['默认', 'x', 'y', 'x']);
  });

  it('触发器只显选项 label（cr-1987：组名不前缀——跨组同名的消歧由 label 自带，池模型选项文案 name@model）；完整文本进 title；无匹配值回落占位', async () => {
    const a = mountSelect(GROUPED, 'a@x');
    expect(a.valueText()).toBe('x');
    expect(a.valueTitle()).toBe('x'); // 完整文本进 title（触发器窄列 ellipsis 时悬停可读）
    const b = mountSelect(GROUPED, 'b@x');
    expect(b.valueText()).toBe('x');
    const d = mountSelect(GROUPED, '');
    expect(d.valueText()).toBe('默认');
    const none = mountSelect(GROUPED, 'zzz');
    expect(none.valueText()).toBe('请选择');
  });

  it('无分组选项：不渲染任何组标题 / 分隔线（存量消费方形态不变）', async () => {
    const s = mountSelect([{ value: '1', label: '一' }, { value: '2', label: '二' }]);
    s.trigger().click();
    await settle();
    expect(s.menu()!.querySelector('.ui-dd-group')).toBeNull();
    expect(s.menu()!.querySelector('.ui-dd-div')).toBeNull();
  });

  it('禁选项不可选：点击不 emit；键盘方向键跳过；aria-disabled 标注', async () => {
    const s = mountSelect([
      { value: '', label: '默认' },
      { value: '__none__', label: '暂无可选模型', disabled: true },
    ]);
    s.trigger().click();
    await settle();
    const opts = Array.from(s.menu()!.querySelectorAll<HTMLButtonElement>('.ui-dd-opt'));
    expect(opts[1]!.getAttribute('aria-disabled')).toBe('true');
    opts[1]!.click();
    expect(s.picked).toEqual([]);
    opts[0]!.click();
    expect(s.picked).toEqual(['']);
    await settle(); // 选中即关（弹层卸载在下一拍）
    expect(s.menu()).toBeNull();
  });

  it('方向键开菜单即渲染弹层；再按即下移高亮（跳过禁用项）；Enter 选中高亮项', async () => {
    const s = mountSelect([
      { value: '', label: '默认' },
      { value: '__none__', label: '占位', disabled: true },
      { value: 'a@x', label: 'x', group: 'a' },
    ]);
    key(s.trigger(), 'ArrowDown');
    await settle();
    expect(s.menu()).not.toBeNull();
    expect(s.menu()!.querySelectorAll('.ui-dd-opt')[0]!.getAttribute('style')).toContain('background');
    key(s.trigger(), 'ArrowDown'); // 跳过占位项 → a@x
    await settle();
    expect(s.menu()!.querySelectorAll('.ui-dd-opt')[2]!.getAttribute('style')).toContain('background');
    key(s.trigger(), 'Enter');
    expect(s.picked).toEqual(['a@x']);
    await settle();
    expect(s.menu()).toBeNull();
  });

  it('点击选项即 emit 并关闭（指针路径的 click 兜底）', async () => {
    const s = mountSelect(GROUPED, 'a@x');
    s.trigger().click();
    await settle();
    expect(s.menu()!.querySelectorAll('.ui-dd-opt.is-selected')).toHaveLength(1);
    Array.from(s.menu()!.querySelectorAll<HTMLButtonElement>('.ui-dd-opt'))[3]!.click();
    expect(s.picked).toEqual(['b@x']);
    await settle();
    expect(s.menu()).toBeNull();
  });
});