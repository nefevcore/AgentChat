// ============================================================
// ac-client-ui-usage/client/useElementSize.ts —— 元素内容尺寸跟随
//（cr-1567 原生 SVG 图表的响应式尺寸源：ResizeObserver → {width,height}；
// 侧栏拖动 / 窄屏铺满 / keepAlive 隐藏再显示均自适应。隐藏（display:none）
// 时尺寸为 0，消费方据此不渲染 SVG，再显示时 RO 回报实际尺寸）
// ============================================================
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

export function useElementSize(target: Ref<HTMLElement | null>) {
  const width = ref(0);
  const height = ref(0);
  let ro: ResizeObserver | null = null;
  const read = (w: number, h: number) => { width.value = Math.floor(w); height.value = Math.floor(h); };
  onMounted(() => {
    const el = target.value;
    if (!el) return;
    read(el.clientWidth, el.clientHeight);
    ro = new ResizeObserver((entries) => {
      for (const e of entries) read(e.contentRect.width, e.contentRect.height);
    });
    ro.observe(el);
  });
  onBeforeUnmount(() => { ro?.disconnect(); ro = null; });
  return { width, height };
}
