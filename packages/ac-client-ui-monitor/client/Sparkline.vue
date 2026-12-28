<script setup lang="ts">
// ============================================================
// client/Sparkline.vue —— 概览卡内联迷你折线（无依赖：SVG polyline）
// values 空 = 不画线；单样本 = 水平中线；样式走令牌（--primary）。
// ============================================================
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  values: number[];
  width?: number;
  height?: number;
}>(), { width: 96, height: 24 });

const pad = 2;

const points = computed(() => {
  const v = props.values;
  const w = props.width;
  const h = props.height;
  if (v.length === 0) return '';
  if (v.length === 1) return pad + ',' + (h / 2) + ' ' + (w - pad) + ',' + (h / 2);
  let min = Infinity;
  let max = -Infinity;
  for (const n of v) {
    if (n < min) min = n;
    if (n > max) max = n;
  }
  const span = max - min || 1;
  return v.map((n, i) => {
    const x = pad + (i / (v.length - 1)) * (w - pad * 2);
    const y = h - pad - ((n - min) / span) * (h - pad * 2);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
});
</script>

<template>
  <svg class="spark" :width="width" :height="height" :viewBox="`0 0 ${width} ${height}`" aria-hidden="true">
    <polyline v-if="points" class="spark-line" :points="points" fill="none" />
  </svg>
</template>

<style scoped>
.spark { display: block; flex-shrink: 0; overflow: visible; }
.spark-line {
  stroke: var(--primary);
  stroke-width: 1.5;
  stroke-linejoin: round;
  stroke-linecap: round;
}
</style>
