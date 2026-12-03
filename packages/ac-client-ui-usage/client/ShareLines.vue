<script setup lang="ts">
// ============================================================
// client/ShareArea.vue —— 每日模型份额 100% 堆叠平滑折线（cr-1570；cr-1572 改线）
// x = 日（窗口内连续），y = 当日各模型 token 占比（0–100%）；堆叠折线 = 各模型
// 的"累计上沿"（streamgraph 的折线形态）——迁移时刻看线的交叉与斜率。曲线
// Catmull-Rom → 三次贝塞尔（张力 0.5），大面积不填色：折线 2px + 系列色降
// 不透明度（分类板 18 色在大面积填充下刺眼——cr-1572 实测反馈）。
// ============================================================
import { computed, ref, useId } from 'vue';
import ChartTip from './ChartTip.vue';
import { useElementSize } from './useElementSize.ts';
import { formatNumber, formatPct } from './usageChart.ts';

const props = defineProps<{
  /** 日期（升序连续，含零用量日） */
  dates: string[];
  /** 系列：label / 颜色 / 与 dates 同序的每日 token */
  series: Array<{ label: string; color: string; values: number[] }>;
  height?: number;
}>();

const PAD = { l: 36, r: 8, t: 8, b: 20 };
const wrap = ref<HTMLElement | null>(null);
const { width } = useElementSize(wrap);
const hover = ref<{ idx: number; x: number; y: number } | null>(null);
const gid = useId();
const H = computed(() => props.height ?? 160);

const f = (v: number) => Math.round(v * 100) / 100;

/** Catmull-Rom 控制点（tension：0 = 标准 0.5；越小越平） */
function smoothPath(pts: Array<{ x: number; y: number }>): string {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return 'M' + f(pts[0].x) + ',' + f(pts[0].y);
  let d = 'M' + f(pts[0].x) + ',' + f(pts[0].y);
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += 'C' + f(c1x) + ',' + f(c1y) + ' ' + f(c2x) + ',' + f(c2y) + ' ' + f(p2.x) + ',' + f(p2.y);
  }
  return d;
}

const geom = computed(() => {
  const n = props.dates.length;
  const plotW = Math.max(0, width.value - PAD.l - PAD.r);
  const plotH = Math.max(0, H.value - PAD.t - PAD.b);
  const band = n > 1 ? plotW / (n - 1) : plotW;
  const x = (i: number) => PAD.l + band * i;
  const y = (v: number) => PAD.t + plotH * (1 - v);
  const dayTotals = Array.from({ length: n }, (_, i) => props.series.reduce((s, sr) => s + (sr.values[i] ?? 0), 0));
  // 每系列每日份额。零用量日沿用最近非零日的份额（线连续——空日不是"模型退场"）；
  // 首个非零日之前的空档按首非零日前向补齐
  const shares: number[][] = props.series.map((sr) => {
    let last = 0;
    const out = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const t = dayTotals[i];
      if (t > 0) last = (sr.values[i] ?? 0) / t;
      out[i] = last;
    }
    const firstIdx = out.findIndex((v) => v > 0);
    if (firstIdx > 0) for (let i = 0; i < firstIdx; i++) out[i] = out[firstIdx];
    return out;
  });
  // 堆叠边界 closed[k][i] = 前 k 个系列在日 i 的份额和（closed[0] 恒 0、顶层 ≈ 1）
  const closed: number[][] = [new Array<number>(n).fill(0)];
  for (const s of shares) closed.push(closed[closed.length - 1].map((v, i) => v + s[i]));
  // 第 k 系列的折线 = 其累计上沿 closed[k+1]（堆底 0 不画；顶层 = 100% 线不画）
  const lines = props.series.map((_, k) => {
    const upper = closed[k + 1];
    return smoothPath(Array.from({ length: n }, (_, i) => ({ x: x(i), y: y(upper[i]) })));
  });
  // 带状填充（极淡：让相邻线之间的区域可辨，不抢眼）：上沿正向曲线 + 下沿反向曲线闭合
  const bands = props.series.map((_, k) => {
    const lo = closed[k];
    const hi = closed[k + 1];
    const fwd = Array.from({ length: n }, (_, i) => ({ x: x(i), y: y(hi[i]) }));
    const back = Array.from({ length: n }, (_, i) => ({ x: x(i), y: y(lo[i]) })).reverse();
    const backD = smoothPath(back);
    return smoothPath(fwd) + (n > 1 ? 'L' + backD.slice(1) : '') + 'Z';
  });
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((v) => ({ y: f(y(v)), label: Math.round(v * 100) + '%' }));
  const xStep = Math.max(1, Math.ceil((n * 44) / Math.max(1, plotW)));
  const xTicks = Array.from({ length: n }, (_, i) => i).filter((i) => i % xStep === 0);
  return { plotW, plotH, band, x, y, lines, bands, yTicks, xTicks, dayTotals, closed };
});

const tip = computed(() => {
  const h = hover.value;
  if (!h) return null;
  const i = h.idx;
  const total = geom.value.dayTotals[i] ?? 0;
  const rows = props.series
    .map((s, k) => ({ label: s.label, color: s.color, val: s.values[i] ?? 0, pct: (geom.value.closed[k + 1][i] - geom.value.closed[k][i]) * 100 }))
    .filter((r) => r.val > 0)
    .sort((a, b) => b.val - a.val);
  return { title: props.dates[i], rows, total };
});

/** 悬停点上的系列圆点位置（每条线的 y） */
function lineYAt(k: number, i: number): number {
  return geom.value.y(geom.value.closed[k + 1][i]);
}

function onMove(e: PointerEvent): void {
  const el = wrap.value;
  const g = geom.value;
  if (!el || props.dates.length === 0) return;
  const r = el.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  const i = props.dates.length === 1 ? 0 : Math.round((x - PAD.l) / Math.max(1, g.band));
  hover.value = { idx: Math.min(props.dates.length - 1, Math.max(0, i)), x, y };
}
</script>

<template>
  <div ref="wrap" class="sa-wrap" :style="{ height: H + 'px' }" @pointerleave="hover = null" @pointermove="onMove">
    <svg v-if="width > 0" :width="width" :height="H" class="sa-svg" role="img" aria-label="每日模型份额">
      <defs>
        <clipPath :id="gid"><rect :x="PAD.l" :y="PAD.t" :width="geom.plotW" :height="geom.plotH" /></clipPath>
      </defs>
      <g v-for="t in geom.yTicks" :key="t.y">
        <line class="sa-grid" :x1="PAD.l" :x2="width - PAD.r" :y1="t.y" :y2="t.y" />
        <text class="sa-axis" :x="PAD.l - 6" :y="t.y" text-anchor="end" dominant-baseline="middle">{{ t.label }}</text>
      </g>
      <g :clip-path="'url(#' + gid + ')'">
        <path v-for="(d, k) in geom.bands" :key="'b' + k" class="sa-band" :d="d" :style="{ fill: series[k].color }" />
        <path v-for="(d, k) in geom.lines" :key="'l' + k" class="sa-line" :d="d" :style="{ stroke: series[k].color }" />
      </g>
      <line v-if="hover" class="sa-cursor" :x1="geom.x(hover.idx)" :x2="geom.x(hover.idx)" :y1="PAD.t" :y2="H - PAD.b" />
      <template v-if="hover">
        <circle v-for="(s, k) in series" :key="'p' + k" class="sa-dot" :cx="geom.x(hover.idx)" :cy="lineYAt(k, hover.idx)" :style="{ fill: s.color }" />
      </template>
      <text v-for="i in geom.xTicks" :key="'x' + i" class="sa-axis" :x="geom.x(i)" :y="H - 6" text-anchor="middle">{{ dates[i].slice(5) }}</text>
    </svg>
    <ChartTip v-if="hover && tip" :x="hover.x" :y="hover.y" :flip-x="hover.x > width * 0.55" :flip-y="hover.y > H * 0.6">
      <div class="tt-title">{{ tip.title }} · {{ formatNumber(tip.total) }} tokens</div>
      <div v-for="r in tip.rows" :key="r.label" class="tt-row">
        <i class="tt-dot" :style="{ background: r.color }" /><span class="tt-label">{{ r.label }}</span>
        <span class="tt-val">{{ formatNumber(r.val) }} · {{ formatPct(r.val, tip.total, 0) }}</span>
      </div>
    </ChartTip>
  </div>
</template>

<style scoped>
.sa-wrap { position: relative; width: 100%; min-width: 0; }
.sa-svg { display: block; width: 100%; user-select: none; }
.sa-grid { stroke: var(--line); stroke-width: 1; }
.sa-axis { fill: var(--text-3); font-size: 10px; font-family: var(--font-ui); font-variant-numeric: tabular-nums; }
/* 大面积不刺眼：带状填充 8% 不透明度（只做区域可辨），折线 70% + 1.5px */
.sa-band { fill-opacity: 0.08; }
.sa-line { fill: none; stroke-width: 1.5; stroke-opacity: 0.7; stroke-linejoin: round; stroke-linecap: round; }
.sa-dot { r: 3; stroke: var(--bg-raised); stroke-width: 1.5; }
.sa-cursor { stroke: var(--text-2); stroke-width: 1; stroke-dasharray: 2 2; pointer-events: none; }
</style>
