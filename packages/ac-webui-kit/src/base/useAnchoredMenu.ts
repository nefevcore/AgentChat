// ============================================================
// webui-kit/src/base/useAnchoredMenu.ts —— 锚定菜单定位组合式（cr-1540）
// Teleport 到 body 的菜单需要：open 态 → nextTick 实测触发器 rect → fixed 坐标；
// 显示期滚动/resize 跟随重定位；触发器离场即关。Select / DatePicker / OpenWithButton
// 各自内联了一份（cr-175/184），ChatInput 又一份（cr-1539）——两个头部动作件
//（AgentHeaderActions / SingleHeaderActions）同款再复制就是第五、六份，收口于此。
// 约定：菜单根 class 带 .ui-dd-menu（kit 配方 left:0 / :not(.up) top:calc(100%+6px)），
// 两向都显式写 top/bottom（另一向 auto）压掉配方，防过约束把菜单拉成一条。
// ============================================================
import { computed, nextTick, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue';
import { hostZIndex } from './float.ts';

export interface AnchoredMenuPos {
  x: number;
  /** 锚边 y：向下 = 触发器底 + gap；向上 = 触发器顶 − gap */
  y: number;
  down: boolean;
  /** 菜单宽（触发器宽或调用方指定） */
  w: number;
  z: number;
}

export interface AnchoredMenuOptions {
  /** 菜单宽（缺省 = 触发器宽） */
  width?: number;
  /** 估高（决定向下/向上；缺省 240） */
  estHeight?: number;
  /** 右缘对齐触发器（贴右缘的触发器必用——左对齐会溢出视口右缘被裁/出屏） */
  align?: 'left' | 'right';
  /** 视口边距 */
  margin?: number;
  /** 触发器与菜单间距 */
  gap?: number;
}

/**
 * @param open 开合态 ref（调用方持有；组合式只读）
 * @param triggerRef 触发器元素 ref
 * @param onClose 触发器离场（卸载/隐藏）时的关层回调
 */
export function useAnchoredMenu(
  open: Ref<boolean>,
  triggerRef: Ref<HTMLElement | null | undefined>,
  onClose: () => void,
  options: AnchoredMenuOptions = {},
) {
  const { width, estHeight = 240, align = 'left', margin = 8, gap = 6 } = options;
  const pos = ref<AnchoredMenuPos | null>(null);
  let raf = 0;

  function place(): boolean {
    const tr = triggerRef.value?.getBoundingClientRect();
    if (!tr || (tr.width === 0 && tr.height === 0)) return false;
    const w = width ?? tr.width;
    const above = tr.top - gap - margin;
    const below = window.innerHeight - tr.bottom - gap - margin;
    const down = below >= estHeight || below >= above;
    const x = align === 'right'
      ? Math.max(margin, Math.min(tr.right - w, window.innerWidth - w - margin))
      : Math.max(margin, Math.min(tr.left, window.innerWidth - w - margin));
    pos.value = { x, y: down ? tr.bottom + gap : tr.top - gap, down, w, z: hostZIndex(triggerRef.value) };
    return true;
  }

  const style = computed<CSSProperties>(() => {
    const p = pos.value;
    if (!p) return { visibility: 'hidden' };
    const z = { zIndex: String(p.z) };
    const maxH = p.down ? window.innerHeight - p.y - margin : p.y - margin;
    const common = { position: 'fixed' as const, ...z, width: p.w + 'px', maxHeight: Math.max(120, maxH) + 'px' };
    return p.down
      ? { ...common, left: p.x + 'px', top: p.y + 'px', bottom: 'auto' }
      : { ...common, left: p.x + 'px', top: 'auto', bottom: (window.innerHeight - p.y) + 'px' };
  });

  function onViewportChange() {
    if (raf !== 0) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!open.value) return;
      if (!place()) onClose();
    });
  }

  watch(open, async (on) => {
    if (on) {
      await nextTick();
      if (open.value && !place()) onClose();
      window.addEventListener('scroll', onViewportChange, true);
      window.addEventListener('resize', onViewportChange);
    } else {
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
      pos.value = null;
    }
  }, { flush: 'post' });

  onBeforeUnmount(() => {
    if (raf !== 0) cancelAnimationFrame(raf);
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange);
  });

  return { style };
}
