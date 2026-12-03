<script setup lang="ts">
// ============================================================
// client/ChartTip.vue —— 图表悬停浮层（柱图 / 弦图共用）
// 定位：指针在图表容器内的相对坐标 + 越界翻转（按坐标阈值翻转，不测量
// 浮层尺寸——侧栏拖动中零抖动）。内容由插槽给（.tt-title/.tt-row/.tt-foot）。
// ============================================================
withDefaults(defineProps<{ x: number; y: number; flipX?: boolean; flipY?: boolean }>(), { flipX: false, flipY: false });
</script>

<template>
  <div
    class="chart-tip"
    :style="{
      left: (flipX ? x - 12 : x + 12) + 'px',
      top: (flipY ? y - 12 : y + 12) + 'px',
      transform: 'translate(' + (flipX ? '-100%' : '0') + ', ' + (flipY ? '-100%' : '0') + ')',
    }"
  ><slot /></div>
</template>

<style scoped>
.chart-tip {
  position: absolute; z-index: 5; pointer-events: none;
  min-width: 180px; max-width: 280px; padding: 8px 10px;
  border: 1px solid var(--line); border-radius: var(--r-md);
  background: var(--bg-raised); box-shadow: var(--shadow-pop);
  font-size: var(--fs-sm); color: var(--text-2);
}
.chart-tip :deep(.tt-title) {
  font-weight: 600; color: var(--text-1); word-break: break-all;
  display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
}
.chart-tip :deep(.tt-dot) { display: inline-block; width: 9px; height: 9px; border-radius: 2px; flex-shrink: 0; }
.chart-tip :deep(.tt-row) { display: flex; align-items: center; gap: 8px; margin-top: 3px; font-variant-numeric: tabular-nums; }
.chart-tip :deep(.tt-label) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-tip :deep(.tt-val) { flex-shrink: 0; color: var(--text-1); }
.chart-tip :deep(.tt-foot) {
  display: flex; justify-content: space-between; gap: 12px;
  margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line);
  font-size: var(--fs-2xs); color: var(--text-3);
}
.chart-tip :deep(.tt-foot .tt-val) { color: var(--text-2); }
</style>
