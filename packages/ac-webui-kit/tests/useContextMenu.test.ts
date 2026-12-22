// @vitest-environment jsdom
// ============================================================
// useContextMenu.test.ts —— 右键菜单定位组合式契约（cr-1869）
//
// 锁真事件时序（源码对拍锁不住）：
//   ① 落点打开：preventDefault 压原生菜单 + fixed 坐标 = 指针 + z 随宿主层；
//   ② 贴视口右缘 / 下缘：x 夹紧、下方不足向上翻（bottom 锚）；
//   ③ 已开着再右键 = 原菜单重定位（不关不开、不重挂监听）；
//   ④ 滚动 / resize / ESC 即关，但菜单自身的内部滚动不关（overflow-y:auto 的
//      scroll 同走 capture 监听——不排除会把菜单滚没）；
//   ⑤ closeOnScroll:false（cr-1927，页面级清单）：外部滚动不关，resize / ESC 仍关。
// 挂载姿势：createApp + 极简宿主（组合式须在 setup 内调用；菜单 Teleport
// 语义与定位无关，此处直接渲染在宿主内）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { useContextMenu } from '../src/base/useContextMenu.ts';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); document.body.innerHTML = ''; });

type Api = ReturnType<typeof useContextMenu>;
function mountMenu(closeOnScroll?: boolean) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const menuRef = ref<HTMLElement | null>(null);
  let api!: Api;
  const Comp = defineComponent({
    setup() {
      api = useContextMenu({ width: 220, estHeight: 200, menuRef, closeOnScroll }); // undefined = 缺省 true
      return () => h('div', [
        h('div', { class: 'target', onContextmenu: (e: MouseEvent) => api.show(e) }),
        api.open.value ? h('div', { ref: menuRef, class: 'menu', style: api.style.value }, [h('div', { class: 'menu-scroll' })]) : null,
      ]);
    },
  });
  const app = createApp(Comp);
  app.mount(host);
  unmounts.push(() => { app.unmount(); host.remove(); });
  return {
    api,
    target: () => host.querySelector('.target')!,
    menu: () => host.querySelector('.menu'),
    scrollArea: () => host.querySelector('.menu-scroll')!,
  };
}

const contextmenu = (el: Element, x: number, y: number) => {
  const e = new MouseEvent('contextmenu', { clientX: x, clientY: y, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e;
};
const scroll = (el: Element) => { el.dispatchEvent(new Event('scroll')); };
const styleOf = (m: Api) => m.style.value as Record<string, string>;

describe('useContextMenu（cr-1869）', () => {
  it('① 落点打开：压原生菜单 + fixed 坐标 = 指针（向下）+ z 随宿主层', async () => {
    const t = mountMenu();
    const e = contextmenu(t.target(), 100, 200);
    expect(e.defaultPrevented).toBe(true);
    expect(t.api.open.value).toBe(true);
    const s = styleOf(t.api);
    expect(s.position).toBe('fixed');
    expect(s.left).toBe('100px');
    expect(s.top).toBe('200px');
    expect(s.bottom).toBe('auto');
    expect(s.width).toBe('220px');
    expect(s.zIndex).toBe('1100'); // 无定位祖先 = 页面平层缺省（float.ts hostZIndex）
    await nextTick();
    expect(t.menu()).not.toBeNull();
  });

  it('② 贴右缘 / 下方不足：x 夹紧视口、向上翻（bottom 锚指针 y）', () => {
    const t = mountMenu();
    contextmenu(t.target(), window.innerWidth - 10, 200);
    expect(styleOf(t.api).left).toBe(window.innerWidth - 220 - 8 + 'px');
    // 下方剩余 768-760-8 = 0 < 估高 200 → 向上：菜单底边贴指针 y（bottom = 视口高 − y）
    const y = window.innerHeight - 8;
    contextmenu(t.target(), 100, y);
    const s = styleOf(t.api);
    expect(s.top).toBe('auto');
    expect(s.bottom).toBe(window.innerHeight - y + 'px');
  });

  it('③ 已开着再右键别处 = 重定位，不关不开', async () => {
    const t = mountMenu();
    contextmenu(t.target(), 100, 100);
    contextmenu(t.target(), 300, 400);
    expect(t.api.open.value).toBe(true);
    expect(styleOf(t.api).left).toBe('300px');
    expect(styleOf(t.api).top).toBe('400px');
  });

  it('④ 菜单自身滚动不关；外部滚动 / resize / ESC 关', async () => {
    const t = mountMenu();
    contextmenu(t.target(), 100, 100);
    await nextTick();
    scroll(t.scrollArea());
    expect(t.api.open.value).toBe(true);
    scroll(document.body);
    expect(t.api.open.value).toBe(false);
    await nextTick();
    expect(t.menu()).toBeNull();

    contextmenu(t.target(), 100, 100);
    await nextTick();
    window.dispatchEvent(new Event('resize'));
    expect(t.api.open.value).toBe(false);

    contextmenu(t.target(), 100, 100);
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(t.api.open.value).toBe(false);
    // 非 ESC 不关
    contextmenu(t.target(), 100, 100);
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(t.api.open.value).toBe(true);
    t.api.close();
  });

  it('⑤ closeOnScroll:false（cr-1927 页面级清单）：外部滚动不关；resize / ESC 仍关', async () => {
    const t = mountMenu(false);
    contextmenu(t.target(), 100, 100);
    await nextTick();
    scroll(document.body);
    expect(t.api.open.value).toBe(true);
    window.dispatchEvent(new Event('resize'));
    expect(t.api.open.value).toBe(false);

    contextmenu(t.target(), 100, 100);
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(t.api.open.value).toBe(false);
  });
});

