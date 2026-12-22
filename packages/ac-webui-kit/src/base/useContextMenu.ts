// ============================================================
// webui-kit/src/base/useContextMenu.ts —— 右键菜单定位组合式（cr-1869）
//
// useAnchoredMenu 锚的是触发器 rect；右键菜单锚的是指针落点（contextmenu 的
// clientX/Y）。共用同一套 Teleport+fixed 硬约束：视口夹紧、z 随宿主层
//（hostZIndex）、两向都显式写 top/bottom（另一向 auto）压掉 kit .ui-dd-menu
// 配方过约束。差异：指针菜单没有「触发器」可跟随——滚动 / resize 即关（菜单
// 与落点下的内容已错位，原地重锚只会指错对象；清单与落点无关的页面级菜单以
// closeOnScroll:false 退出滚动即关——cr-1927）；ESC 关（kit Modal 同键）。
// 消费：@contextmenu="ctxMenu.open($event)"（内部 preventDefault 压掉原生
// 菜单；已开着时再次右键 = 原菜单重定位）+ 菜单根 :style="ctxMenu.style"。
// 点外关闭 / 与其它弹层互斥由调用方接 useClickOutside（菜单 Teleport 到
// body，isInside 须把菜单根判进去）；menuRef 同时供本组合式排除菜单自身
// 的内部滚动（overflow-y:auto 滚动也走 capture 监听，不排除会把菜单滚没）。
// ============================================================
import { computed, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue';
import { hostZIndex } from './float.ts';

export interface ContextMenuOptions {
  /** 菜单宽（缺省 200） */
  width?: number;
  /** 估高（决定向下 / 向上翻；缺省 240） */
  estHeight?: number;
  /** 视口边距 */
  margin?: number;
  /** 菜单根（可选）：其内部滚动不算视口滚动（不触发关闭） */
  menuRef?: Ref<HTMLElement | null | undefined>;
  /** 滚动即关（缺省 true）：清单绑定指针下元素时，滚动后落点内容错位、菜单会
   *  指错对象。页面级动作菜单（与落点无关）置 false——消息区流式贴底 / 回填补挂
   *  的程序性 scrollTop 赋值与用户滚动同为 scroll 事件，缺省即「开即被关」（cr-1927） */
  closeOnScroll?: boolean;
}

interface ContextMenuPos {
  x: number;
  /** 锚边 y = 指针 y：向下 = 菜单顶；向上 = 菜单底 */
  y: number;
  down: boolean;
  z: number;
}

export function useContextMenu(options: ContextMenuOptions = {}) {
  const { width = 200, estHeight = 240, margin = 8, menuRef, closeOnScroll = true } = options;
  const open = ref(false);
  const pos = ref<ContextMenuPos | null>(null);

  function close(): void {
    open.value = false;
    pos.value = null;
  }

  function onViewportChange(e: Event): void {
    const t = e.target;
    if (menuRef?.value && t instanceof Node && menuRef.value.contains(t)) return; // 菜单自身滚动
    close();
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
  }

  /** 在指针落点打开（contextmenu 处理器直传事件；右键二次触发 = 重定位） */
  function show(e: MouseEvent): void {
    e.preventDefault();
    const below = window.innerHeight - e.clientY - margin;
    const above = e.clientY - margin;
    pos.value = {
      x: Math.max(margin, Math.min(e.clientX, window.innerWidth - width - margin)),
      y: e.clientY,
      down: below >= estHeight || below >= above,
      z: hostZIndex(e.currentTarget instanceof HTMLElement ? e.currentTarget : null),
    };
    open.value = true;
  }

  const style = computed<CSSProperties>(() => {
    const p = pos.value;
    if (!p) return { visibility: 'hidden' };
    const z = { zIndex: String(p.z) };
    const maxH = p.down ? window.innerHeight - p.y - margin : p.y - margin;
    const common = { position: 'fixed' as const, ...z, width: width + 'px', maxHeight: Math.max(120, maxH) + 'px' };
    return p.down
      ? { ...common, left: p.x + 'px', top: p.y + 'px', bottom: 'auto' }
      : { ...common, left: p.x + 'px', top: 'auto', bottom: (window.innerHeight - p.y) + 'px' };
  });

  function listen(on: boolean): void {
    if (on) {
      if (closeOnScroll) window.addEventListener('scroll', onViewportChange, true);
      window.addEventListener('resize', onViewportChange);
      document.addEventListener('keydown', onKey, true);
    } else {
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
      document.removeEventListener('keydown', onKey, true);
    }
  }
  watch(open, listen, { flush: 'post' });
  onBeforeUnmount(() => listen(false));

  return { open, show, close, style };
}
