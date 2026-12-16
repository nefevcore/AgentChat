// @vitest-environment jsdom
// ============================================================
// ac-webui-kit/tests/auto-hide-scrollbar.test.ts —— 滚动条自动显隐委托（cr-1773）
//
// 配方在 tokens.css（.sb-on 显色），事件面是 installAutoHideScrollbars 的 document 级
// 委托。锁三件事：指针下的可滚动祖先链整链显形（嵌套滚动容器同显）、离开链即隐、
// 滚动中显形且停滚后指针不在其上则隐；overflow:hidden 的裁剪容器不算可滚动。
// jsdom 无布局：scrollHeight / clientHeight 以实例属性桩给。
// ============================================================
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { installAutoHideScrollbars } from '../src/base/autoHideScrollbar.ts';

function box(overflow: string, scrollable: boolean, parent?: HTMLElement): HTMLElement {
  const el = document.createElement('div');
  // jsdom 不从 overflow 简写派生 overflow-x/y 计算值——两轴分别给
  el.style.overflowX = overflow;
  el.style.overflowY = overflow;
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: scrollable ? 300 : 100, configurable: true });
  Object.defineProperty(el, 'clientWidth', { value: 200, configurable: true });
  Object.defineProperty(el, 'scrollWidth', { value: 200, configurable: true });
  parent?.appendChild(el);
  return el;
}
const over = (el: Element, relatedTarget: Element | null = null) =>
  el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget }));

let uninstall = () => {};
let outer: HTMLElement;
let inner: HTMLElement;
let clipped: HTMLElement;
let plain: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  uninstall = installAutoHideScrollbars(document);
  document.body.innerHTML = '';
  outer = box('auto', true, document.body);
  inner = box('auto', true, outer);
  clipped = box('hidden', true, document.body);
  plain = box('visible', false, document.body);
});
afterEach(() => { uninstall(); vi.useRealTimers(); });

describe('installAutoHideScrollbars（cr-1773）', () => {
  it('指针进入内层：指针下的可滚动祖先链整链 .sb-on；裁剪容器与非溢出元素不算', () => {
    over(inner);
    expect(outer.classList.contains('sb-on')).toBe(true);
    expect(inner.classList.contains('sb-on')).toBe(true);
    over(clipped);
    expect(clipped.classList.contains('sb-on')).toBe(false);
    over(plain);
    expect(plain.classList.contains('sb-on')).toBe(false);
  });

  it('指针移到链外：离开链的元素摘类', () => {
    over(inner);
    over(plain, inner);
    expect(outer.classList.contains('sb-on')).toBe(false);
    expect(inner.classList.contains('sb-on')).toBe(false);
  });

  it('指针离开视口（relatedTarget null）：全部摘类', () => {
    over(inner);
    inner.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }));
    expect(outer.classList.contains('sb-on')).toBe(false);
    expect(inner.classList.contains('sb-on')).toBe(false);
  });

  it('滚动中显形；停滚 700ms 后指针不在其上则隐，指针仍在其上则保持', () => {
    outer.dispatchEvent(new Event('scroll'));
    expect(outer.classList.contains('sb-on')).toBe(true);
    vi.advanceTimersByTime(699);
    expect(outer.classList.contains('sb-on')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(outer.classList.contains('sb-on')).toBe(false);

    over(outer);
    outer.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(1000);
    expect(outer.classList.contains('sb-on')).toBe(true);
  });

  it('滚动中离开指针：滚动未停前保持显形，停滚后隐', () => {
    over(outer);
    outer.dispatchEvent(new Event('scroll'));
    over(plain, outer);
    expect(outer.classList.contains('sb-on')).toBe(true);
    vi.advanceTimersByTime(700);
    expect(outer.classList.contains('sb-on')).toBe(false);
  });

  it('卸载：摘掉监听并清空已显形的元素', () => {
    over(inner);
    uninstall();
    expect(outer.classList.contains('sb-on')).toBe(false);
    over(inner);
    expect(inner.classList.contains('sb-on')).toBe(false);
  });
});
