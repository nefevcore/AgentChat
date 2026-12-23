// @vitest-environment jsdom
// ============================================================
// ac-webui-kit/tests/collapse-label.test.ts —— 折叠行 label 的插槽契约与配方锁
// （cr-1985 验收修复）
//
// 契约：只渲染 #meta / #controls 两个具名插槽，默认插槽不渲染——ToolMessage 的
// diff-stat / 耗时 / 直达提示曾误放默认插槽而整段静默消失（独立验收 S1-1，
// 703 用例全绿漏网）。本文件把契约钉死：若日后决定渲染默认插槽，必须有意识地
// 同时改这里与 CollapseLabel 头注。
// 配方锁：.cl 的 line-height 继承（button 的 UA 字体重置会归 normal，body 的 1.6
// 丢失——S3-2）与命中区 --hit-min 托底（S4-2）是 CSS 属性，jsdom 不计算样式，
// 按组件源文本锁（run-status-dock-markup 同款手法）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp, h } from 'vue';
import CollapseLabel from '../src/base/CollapseLabel.vue';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '../src/base/CollapseLabel.vue'), 'utf8');

const mounted: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];
afterEach(() => { for (const { app, root } of mounted.splice(0)) { app.unmount(); root.remove(); } });

function mountLabel(props: Record<string, unknown>, slots: Record<string, () => unknown> = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(CollapseLabel, props, slots) });
  app.mount(root);
  mounted.push({ app, root });
  return root.querySelector<HTMLElement>('.cl')!;
}

const classOrder = (el: HTMLElement) => Array.from(el.children).map((c) => c.getAttribute('class') ?? '');

describe('CollapseLabel 插槽契约', () => {
  it('#meta / #controls 渲染且在标题之后（meta → controls）；默认插槽不渲染', () => {
    const cl = mountLabel({ label: '标题', icon: 'file' }, {
      default: () => h('span', { class: 'probe-default' }, 'D'),
      meta: () => h('span', { class: 'probe-meta' }, 'M'),
      controls: () => h('span', { class: 'probe-controls' }, 'C'),
    });
    expect(cl.querySelector('.probe-default')).toBeNull();
    expect(cl.textContent).not.toContain('D');
    expect(cl.textContent).toContain('M');
    expect(cl.textContent).toContain('C');
    const order = classOrder(cl);
    expect(order.indexOf('probe-meta')).toBe(order.indexOf('cl-title') + 1);
    expect(order.indexOf('probe-controls')).toBe(order.indexOf('probe-meta') + 1);
  });

  it('meta prop 与 #meta 槽并存：prop 的 .cl-meta 在槽内容之前', () => {
    const cl = mountLabel({ label: 'x', meta: '3 步' }, { meta: () => h('span', { class: 'probe-meta' }, 'M') });
    const order = classOrder(cl);
    expect(order.indexOf('cl-meta')).toBe(order.indexOf('cl-title') + 1);
    expect(order.indexOf('probe-meta')).toBe(order.indexOf('cl-meta') + 1);
    expect(cl.querySelector('.cl-meta')?.textContent).toBe('3 步');
  });

  it('可展开 = button + aria-expanded；不可展开 = div.no-expand 且无 aria-expanded', () => {
    const btn = mountLabel({ label: 'x', canExpand: true, open: false });
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.classList.contains('no-expand')).toBe(false);
    const div = mountLabel({ label: 'x', canExpand: false });
    expect(div.tagName).toBe('DIV');
    expect(div.classList.contains('no-expand')).toBe(true);
    expect(div.getAttribute('aria-expanded')).toBeNull();
  });
});

describe('CollapseLabel 行配方（源文本锁）', () => {
  const clBlock = () => source.match(/\.cl \{[^}]*\}/)?.[0] ?? '';
  it('line-height 显式继承：button 的 UA 字体重置会把它归 normal（S3-2）', () => {
    expect(clBlock()).toMatch(/line-height:\s*inherit/);
  });
  it('命中区托底 --hit-min：label 行是折叠开关，触发面即行盒（S4-2）', () => {
    expect(clBlock()).toMatch(/min-height:\s*var\(--hit-min\)/);
  });
  it('模板只有 meta / controls 两个具名槽，不含默认 <slot/>', () => {
    expect(source).not.toMatch(/<slot\s*\/>/);
    expect(source.match(/<slot name="(meta|controls)" \/>/g)?.length).toBe(2);
  });
});
