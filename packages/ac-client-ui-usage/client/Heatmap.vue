<script setup lang="ts">
// ============================================================
// client/Heatmap.vue —— 日 × 小时负载热力图（cr-1570；cr-1571 GitHub 式；
// cr-1574 两小时粒度 + 平滑色阶）
// 水平时间轴：列 = 日（窗口内连续，升序左→右），行 = 2 小时桶（0-1 / 2-3 / … /
// 22-23，共 12 行；cr-1574 实测 24 行在侧栏高度下每格 11px 偏密）；正方格 + 等
// 间隙（CSS grid）。色深 = 该桶 token 在窗口内的分位（等频 5 档 + 空档），
// 色阶 = 主色 α 五档递进（禁散点——经 rgba(var(--primary-rgb), α) 令牌通道，
// 主题切换自动跟随）。老数据无小时维（by_day_hour undefined）→ 降级文案。
// ============================================================
import { computed, ref } from 'vue';
import ChartTip from './ChartTip.vue';
import { useElementSize } from './useElementSize.ts';
import { formatNumber } from './usageChart.ts';

const props = defineProps<{
  /** 日 × 小时桶（已按统计范围裁切；hour 0-23） */
  cells: Array<{ date: string; hour: number; runs: number; total_tokens: number }>;
  /** 窗口内全部日期（升序连续；含零用量日——空列照样占位，作息断档可见） */
  dates: string[];
  /** 色标随段标题内联（不单独占一行——面板高度紧） */
  inlineLegend?: boolean;
}>();

/** 小时桶宽（2 小时/行）与行数 */
const HOUR_STEP = 2;
const ROWS = 24 / HOUR_STEP;
/** 色阶档数（空 + 5 级深浅） */
const LEVELS = 6;
/** 格间隙（px）；格边长钳 [MIN_CELL, MAX_CELL]——宽窗口（近 90 天 / 全部）列多
 *  到放不下时不再缩格（实测 90 天压到 8px 不可读），改横向滚动 */
const GAP = 4;
const MIN_CELL = 11;
/** 格边长上限随高度预算走：高屏（用户实测 ~1300px 视口）面板有纵向富余，
 *  格子放大到 24px 填满；矮屏由宽度约束主导 */
const MAX_CELL = 24;
/** 小时行标签列宽（左缘）与星期标签行高（顶部） */
const LABEL_W = 30;
const WEEKDAY_H = 14;

const wrap = ref<HTMLElement | null>(null);
const plot = ref<HTMLElement | null>(null);
const { width, height: wrapHeight } = useElementSize(wrap);
/** 横向滚动偏移（浮层锚点 = 滚动内容坐标，随图平移） */
const scrollLeft = ref(0);
const hover = ref<{ date: string; row: number; x: number; y: number } | null>(null);

/** 格边长 = min(宽度约束, 高度约束)，钳 [MIN_CELL, MAX_CELL]。
 *  宽度：容器宽 - 标签列 → 均分给 N 列；高度：容器高 - 周标签行 → 均分给 12 行。
 *  父方给 .hm-wrap 一个 flex 高度预算（高屏富余时），两边同时约束才能填满不溢出。 */
const cell = computed(() => {
  const n = Math.max(1, props.dates.length);
  const byW = (width.value - LABEL_W - GAP * (n - 1)) / n;
  // 高度侧留 2px/行余量：flex 分配高随格子放大而变（wrap 高 = 分配高 ≥ 内容高），
  // 不留余量会在临界视口出现 1 行高差的滚动条（实测 720 视口溢 15px）
  const byH = (wrapHeight.value - WEEKDAY_H - GAP * (ROWS - 1)) / ROWS - 2;
  return Math.max(MIN_CELL, Math.min(MAX_CELL, Math.floor(Math.min(byW, byH))));
});
const plotW = computed(() => props.dates.length * cell.value + Math.max(0, props.dates.length - 1) * GAP);
const plotH = computed(() => ROWS * cell.value + (ROWS - 1) * GAP);
/** plot 容器显式高：子层全是 absolute 定位，容器无内容高——不给高度就塌成 0 */
const plotBoxH = computed(() => WEEKDAY_H + plotH.value);
/** 放不下（plot 宽 > 容器宽）→ 横向滚动（周标签随网格一起滚——同一滚动容器） */
const scrollable = computed(() => LABEL_W + plotW.value > width.value);

/** 顶部星期标签：每周首日（周一）标日期；周分界线画在该列左缘 */
const weekMarks = computed(() => {
  const out: Array<{ idx: number; label: string }> = [];
  props.dates.forEach((d, i) => {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (dow === 1 || i === 0) out.push({ idx: i, label: d.slice(5) });
  });
  return out;
});

/** 桶索引：date|row → {runs, total_tokens}（相邻两小时合并；缺省 = 零用量） */
const cellMap = computed(() => {
  const m = new Map<string, { runs: number; total_tokens: number }>();
  for (const c of props.cells) {
    const k = c.date + '|' + Math.floor(c.hour / HOUR_STEP);
    const prev = m.get(k);
    m.set(k, prev ? { runs: prev.runs + c.runs, total_tokens: prev.total_tokens + c.total_tokens } : { runs: c.runs, total_tokens: c.total_tokens });
  }
  return m;
});

/** 分位色阶：非空桶按 token 排序，各档等频（每档 ≈ 1/(LEVELS-1) 的桶数）。
 *  token 桶分布重尾（实测 min 1.5K / p50 15M / max 511M——单一巨型桶把对数
 *  等距色阶压成一片；p90 钳制又因近日常超早期 p90 而让大半桶顶档）。
 *  等频分档对重尾与负载漂移都稳健：色深 = "相对本窗口其他时段的排名"。 */
const thresholds = computed(() => {
  const pos: number[] = [];
  for (const v of cellMap.value.values()) if (v.total_tokens > 0) pos.push(v.total_tokens);
  if (pos.length === 0) return null;
  pos.sort((a, b) => a - b);
  // thresholds[k] = 进入档 k+1 的下界（k = 0..LEVELS-2；档 1 门槛 = 最小值）
  return Array.from({ length: LEVELS - 1 }, (_, k) => pos[Math.floor((pos.length - 1) * (k / (LEVELS - 1)))]);
});

function levelOf(total: number): number {
  if (total <= 0 || !thresholds.value) return 0;
  let lv = 1;
  for (let k = 1; k < thresholds.value.length; k++) if (total >= thresholds.value[k]) lv = k + 1;
  return lv;
}
const lvClass = (date: string, row: number) => 'lv-' + levelOf(cellMap.value.get(date + '|' + row)?.total_tokens ?? 0);

/** 行标签：每行都标（12 行够疏） */
const rowLabel = (row: number) => String(row * HOUR_STEP).padStart(2, '0');

const tip = computed(() => {
  const h = hover.value;
  if (!h) return null;
  const c = cellMap.value.get(h.date + '|' + h.row);
  return { tokens: c?.total_tokens ?? 0, runs: c?.runs ?? 0 };
});

/** 命中：按 grid 几何反推（列 = 日索引，行 = 2 小时桶），只在格身内才算（间隙不算） */
function onMove(e: PointerEvent): void {
  const el = plot.value;
  if (!el || props.dates.length === 0) return;
  const r = el.getBoundingClientRect();
  const x = e.clientX - r.left - LABEL_W;
  const y = e.clientY - r.top - WEEKDAY_H;
  const pitch = cell.value + GAP;
  const col = Math.floor(x / pitch);
  const row = Math.floor(y / pitch);
  const inCell = x - col * pitch <= cell.value && y - row * pitch <= cell.value;
  if (!inCell || col < 0 || col >= props.dates.length || row < 0 || row >= ROWS) { hover.value = null; return; }
  const wr = wrap.value?.getBoundingClientRect() ?? r;
  scrollLeft.value = wrap.value?.querySelector('.hm-scroller')?.scrollLeft ?? 0;
  hover.value = { date: props.dates[col], row, x: e.clientX - wr.left + scrollLeft.value, y: e.clientY - wr.top };
}
const tipRange = (row: number) => String(row * HOUR_STEP).padStart(2, '0') + ':00–' + String(row * HOUR_STEP + HOUR_STEP - 1).padStart(2, '0') + ':59';
defineExpose({ LEVELS, thresholds });
</script>

<template>
  <div ref="wrap" class="hm-wrap" :class="{ 'is-scroll': scrollable }" >
    <div class="hm-scroller" :class="{ 'is-scroll': scrollable }" @scroll.passive="scrollLeft = ($event.target as HTMLElement).scrollLeft">
    <div ref="plot" class="hm-plot" :style="{ width: (LABEL_W + plotW) + 'px', height: plotBoxH + 'px' }" @pointerleave="hover = null" @pointermove="onMove">
      <!-- 顶部：星期/日期标签（每周首日）+ 周分界线 -->
      <div class="hm-week" :style="{ height: WEEKDAY_H + 'px', left: LABEL_W + 'px', width: plotW + 'px' }">
        <span v-for="w in weekMarks" :key="w.idx" :style="{ left: (w.idx * (cell + GAP)) + 'px' }">{{ w.label }}</span>
        <i v-for="w in weekMarks" :key="'l' + w.idx" :style="{ left: (w.idx * (cell + GAP) - Math.ceil(GAP / 2)) + 'px' }" />
      </div>
      <!-- 左缘：小时标签 -->
      <div class="hm-hours" :style="{ top: WEEKDAY_H + 'px', width: LABEL_W + 'px', height: plotH + 'px' }">
        <span v-for="row in ROWS" :key="row" :style="{ top: ((row - 1) * (cell + GAP) + cell / 2) + 'px' }">{{ rowLabel(row - 1) }}</span>
      </div>
      <!-- 网格：列 = 日，行 = 2 小时桶（grid-auto-flow: column——逐列填充） -->
      <div
        class="hm-grid"
        :style="{
          left: LABEL_W + 'px', top: WEEKDAY_H + 'px', width: plotW + 'px', height: plotH + 'px',
          gridAutoColumns: cell + 'px', gridAutoRows: cell + 'px', gap: GAP + 'px',
        }"
      >
        <template v-for="d in dates" :key="d">
          <i v-for="row in ROWS" :key="row" class="hm-cell" :class="lvClass(d, row - 1)" :style="{ borderRadius: Math.min(3, cell / 5) + 'px' }" />
        </template>
      </div>
      <!-- 悬停高亮框 -->
      <i
        v-if="hover"
        class="hm-cursor"
        :style="{
          left: (LABEL_W + dates.indexOf(hover.date) * (cell + GAP) - 1) + 'px',
          top: (WEEKDAY_H + hover.row * (cell + GAP) - 1) + 'px',
          width: (cell + 2) + 'px', height: (cell + 2) + 'px', borderRadius: Math.min(3, cell / 5) + 'px',
        }"
      />
    </div>
    </div>
    <ChartTip v-if="hover && tip" :x="hover.x" :y="hover.y" :flip-x="(hover.x - scrollLeft) > width * 0.6" :flip-y="hover.y > plotBoxH * 0.6">
      <div class="tt-title">{{ hover.date }} {{ tipRange(hover.row) }}</div>
      <div class="tt-row"><span class="tt-label">用量</span><span class="tt-val">{{ formatNumber(tip.tokens) }} tokens</span></div>
      <div class="tt-row"><span class="tt-label">请求数</span><span class="tt-val">{{ tip.runs }}</span></div>
    </ChartTip>
    <div class="hm-legend" :class="{ inline: inlineLegend }">
      <span>少</span>
      <i v-for="l in LEVELS" :key="l" :class="'lv-' + (l - 1)" />
      <span>多</span>
      <span v-if="thresholds" class="hm-legend-range">{{ formatNumber(thresholds[0]) }} – {{ formatNumber(thresholds[thresholds.length - 1]) }}+</span>
    </div>
  </div>
</template>

<style scoped>
.hm-wrap { position: relative; width: 100%; min-width: 0; display: flex; flex-direction: column; justify-content: flex-start; }
.hm-plot { position: relative; user-select: none; margin-top: 2px; }
/* 宽窗口横向滚动：滚动容器 = wrap（含周标签与小时标签——整图平移）；细滚动条 */
.hm-wrap.is-scroll { padding-bottom: 4px; }
.hm-wrap.is-scroll .hm-plot { overflow-x: auto; scrollbar-width: thin; }
.hm-week, .hm-hours { position: absolute; }
.hm-week span, .hm-hours span {
  position: absolute; font-size: 10px; color: var(--text-3); font-family: var(--font-ui);
  font-variant-numeric: tabular-nums; white-space: nowrap; line-height: 1;
}
.hm-week span { top: 2px; transform: translateX(2px); }
.hm-week i { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--line); }
.hm-hours span { right: 6px; transform: translateY(-50%); }
.hm-grid {
  position: absolute; display: grid;
  grid-auto-flow: column; grid-template-rows: repeat(12, auto);
}
.hm-cell { display: block; }
.hm-cursor { position: absolute; border: 1px solid var(--text-1); pointer-events: none; }
/* 色阶：主色 α 五档递进（rgba(var(--primary-rgb), α) 是令牌通道允许的 tint 形态——
   cr-170 禁的是散点 α 字面值；这里 α 是刻意的等感差梯度：0.22/0.36/0.50/0.68/0.88
   （顶档不取 1.0——纯主色块在暗底上过突兀，cr-1575 实测反馈），
   替代原 tint 档位（暗档四档挤在 #313443~#3d4367 不可辨、border→primary 跳变过大） */
.hm-cell.lv-0, .hm-legend i.lv-0 { background: var(--bg-inset); }
.hm-cell.lv-1, .hm-legend i.lv-1 { background: rgba(var(--primary-rgb), 0.22); }
.hm-cell.lv-2, .hm-legend i.lv-2 { background: rgba(var(--primary-rgb), 0.36); }
.hm-cell.lv-3, .hm-legend i.lv-3 { background: rgba(var(--primary-rgb), 0.50); }
.hm-cell.lv-4, .hm-legend i.lv-4 { background: rgba(var(--primary-rgb), 0.68); }
.hm-cell.lv-5, .hm-legend i.lv-5 { background: rgba(var(--primary-rgb), 0.88); }
.hm-legend {
  display: flex; align-items: center; gap: 4px; margin-top: 8px;
  font-size: var(--fs-2xs); color: var(--text-3);
}
/* 内联：图例先于图渲染（order），与段标题视觉同行由父方负外边距对齐 */
.hm-legend.inline { order: -1; margin-top: 0; margin-bottom: 4px; justify-content: flex-end; }
.hm-legend i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; }
.hm-legend-range { margin-left: 6px; font-variant-numeric: tabular-nums; }
</style>
