// ============================================================
// client/header/KvTimelineDialog.vue —— KV 缓存走势弹窗（cr-1991）
// 占用面板里的走势图退役为本弹窗（cr-231 起住在弹层：220×44 的 sparkline
// 在步数多时只剩一条 99% 直线——交叉验证报告结论：run 内步 1+ 命中率常态
// ≥99%，未命中几乎全在每轮首请求）。弹窗给足尺寸画三件事：命中率折线
//（降采样同 cr-311）、轮次分界（虚线，kv-timeline 的 run 序号）、冷启动点
//（红点 = 该步命中 <50%——多为每轮首请求，含跨首个 16K 边界的清零）；下方冷启动清单按推测原因归因（纯函数
// kvSummaryOf，与面板摘要条同源）。数据由父组件传入——本件零 rpc。
// ============================================================

<script setup lang="ts">
import { computed, ref } from 'vue';
import { Modal, Tooltip } from '@agentchat/webui-kit';
import { downsampleKvSteps, fmtClockShort, fmtTokenCount, type KvSummary, type KvTimelinePoint } from '../tokens.ts';

const props = defineProps<{
  visible: boolean;
  /** 全量步点（升序） */
  points: KvTimelinePoint[];
  summary: KvSummary;
}>();
const emit = defineEmits<{ close: [] }>();

const samples = computed(() => downsampleKvSteps(props.points));

// 逻辑宽 600 = 弹窗 640 - 内边距 2×20；高度 150——Y 轴 0–100% 全程，95% 基准线
// 与冷启动深谷之间留足可读落差（44px 的 sparkline 深谷只占几个像素）
const VIEW = { W: 600, H: 150, padT: 8, padB: 8 } as const;
const inner = VIEW.H - VIEW.padT - VIEW.padB;
const cx = (i: number): number => {
  const n = props.points.length;
  if (n <= 1) return VIEW.W / 2;
  return (i / (n - 1)) * VIEW.W;
};
const cy = (rate: number): number => VIEW.padT + (1 - rate) * inner;
/** 参考线：95% 健康基准（cr-243）/ 50% 冷启动判定线 */
const gridY = [{ rate: 0.95, label: '95%' }, { rate: 0.5, label: '50%' }];

/** 折线段（empty 样本断线——无计量的步不连线糊弄，cr-311 语义不变） */
const polyline = computed(() => {
  const segs: string[] = [];
  let cur: string[] = [];
  for (const s of samples.value) {
    if (s.empty) {
      if (cur.length > 1) segs.push(cur.join(' '));
      cur = [];
    } else {
      cur.push(`${cx(s.i).toFixed(2)},${cy(s.hit / (s.hit + s.miss)).toFixed(2)}`);
    }
  }
  if (cur.length > 1) segs.push(cur.join(' '));
  return segs;
});

/** 轮次分界：每轮首请求的 x（第 0 步贴左边框不画）。轮次超过 80 时整体不画——
 *  600px 宽里每 3px 一线只剩灰底噪音（cr-1991 实拍 192 轮），图例同步隐藏。 */
const RUN_LINE_MAX = 80;
const runLines = computed(() => props.summary.runStarts.length > RUN_LINE_MAX
  ? []
  : props.summary.runStarts.slice(1).map((i) => cx(i).toFixed(2)));
/** 冷启动点 */
const coldDots = computed(() => props.summary.coldStarts.map((c) => ({ ...c, x: cx(c.i), y: cy(c.rate) })));

/** hover：按原始步号反推最近样本（样本按 i 升序，可提前终止） */
const hoverIdx = ref(-1);
function onMove(e: MouseEvent): void {
  const svg = e.currentTarget as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const total = props.points.length;
  if (total <= 1) { hoverIdx.value = 0; return; }
  const stepNo = frac * (total - 1);
  let best = 0, bestD = Infinity;
  for (let k = 0; k < samples.value.length; k++) {
    const d = Math.abs(samples.value[k].i - stepNo);
    if (d < bestD) { bestD = d; best = k; }
    if (samples.value[k].i > stepNo + 1) break;
  }
  hoverIdx.value = best;
}
const hoverText = computed(() => {
  if (hoverIdx.value < 0) return '悬停查看每步命中率';
  const s = samples.value[hoverIdx.value];
  const p = props.points[s.i];
  const clock = fmtClockShort(s.ts);
  const gap = s.i > 0 ? ` · 距上一步 ${Math.round((s.ts - props.points[s.i - 1].ts) / 60_000)} 分` : '';
  const run = typeof p.run === 'number' ? ` · 第 ${p.run + 1} 轮` : '';
  if (s.empty) return `步 #${s.i + 1}${run} · 无计量${clock ? ' · ' + clock : ''}`;
  return `步 #${s.i + 1}${run} · 命中 ${((s.hit / (s.hit + s.miss)) * 100).toFixed(1)}% · 未命中 ${fmtTokenCount(s.miss)} · ${clock}${gap}`;
});

/** 清单只列最近 12 条（冷启动多的会话通常是开发期改前缀，老事件无需逐条看） */
const LIST_MAX = 12;
const coldRows = computed(() => props.summary.coldStarts.slice(-LIST_MAX).reverse());
</script>

<template>
  <Modal :visible="visible" title="KV 缓存走势" :width="640" @close="emit('close')">
    <div class="kvd">
      <div class="kvd-meta">
        <span>{{ summary.runs }} 轮 · {{ summary.steps }} 次请求</span>
        <span>总命中 {{ summary.hitRate === null ? '—' : (summary.hitRate * 100).toFixed(1) + '%' }}</span>
        <span>未命中 {{ fmtTokenCount(summary.miss) }} token（按全价计）</span>
      </div>
      <div class="kvd-chart">
        <Tooltip :text="hoverText" placement="bottom">
          <svg
            class="kvd-svg"
            :viewBox="`0 0 ${VIEW.W} ${VIEW.H}`"
            role="img"
            aria-label="KV 缓存命中率走势（全部步）"
            @mousemove="onMove"
            @mouseleave="hoverIdx = -1"
          >
            <!-- 轮次分界（首请求左侧的弱虚线） -->
            <line v-for="(x, i) in runLines" :key="'r' + i" class="kvd-runline" :x1="x" :y1="VIEW.padT" :x2="x" :y2="VIEW.H - VIEW.padB" />
            <g v-for="g in gridY" :key="g.rate">
              <line class="kvd-grid" :class="{ 'is-base': g.rate > 0.9 }" :x1="0" :y1="cy(g.rate)" :x2="VIEW.W" :y2="cy(g.rate)" />
              <text class="kvd-gridlabel" :x="VIEW.W - 2" :y="cy(g.rate) - 3" text-anchor="end">{{ g.label }}</text>
            </g>
            <polyline v-for="(seg, si) in polyline" :key="'p' + si" class="kvd-line" :points="seg" />
            <circle v-if="samples.length === 1 && !samples[0].empty" class="kvd-line-dot" :cx="cx(0)" :cy="cy(samples[0].hit / (samples[0].hit + samples[0].miss))" r="2" />
            <circle v-for="d in coldDots" :key="'c' + d.i" class="kvd-cold" :cx="d.x" :cy="d.y" r="3.5" />
            <line v-if="hoverIdx >= 0 && samples[hoverIdx]" class="kvd-cursor" :x1="cx(samples[hoverIdx].i)" :y1="VIEW.padT" :x2="cx(samples[hoverIdx].i)" :y2="VIEW.H - VIEW.padB" />
          </svg>
        </Tooltip>
      </div>
      <div class="kvd-legend">
        <span><i class="kvd-legend__line"></i>命中率</span>
        <span v-if="runLines.length > 0"><i class="kvd-legend__run"></i>轮次分界</span>
        <span><i class="kvd-legend__cold"></i>冷启动（该步命中 &lt;50%）</span>
      </div>

      <div class="kvd-list">
        <div class="kvd-list__head">
          冷启动 <strong>{{ summary.coldStarts.length }}</strong> / {{ summary.runs }} 轮
          <span class="kvd-list__hint">原因按间隔与压缩时刻推测</span>
        </div>
        <div v-if="coldRows.length === 0" class="kvd-list__empty">没有冷启动——每轮首请求都接上了缓存</div>
        <div v-for="c in coldRows" :key="c.i" class="kvd-row" :class="'is-' + c.cause">
          <span class="kvd-row__at">{{ fmtClockShort(c.ts) }}</span>
          <span class="kvd-row__cause">{{ c.causeText }}</span>
          <span class="kvd-row__miss" :title="'命中 ' + fmtTokenCount(c.hit) + ' / 未命中 ' + fmtTokenCount(c.miss)">未命中 {{ fmtTokenCount(c.miss) }}</span>
        </div>
        <div v-if="summary.coldStarts.length > LIST_MAX" class="kvd-list__more">另有 {{ summary.coldStarts.length - LIST_MAX }} 次更早的冷启动未列出</div>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
.kvd { display: flex; flex-direction: column; gap: 12px; padding: 12px 20px 16px; }
.kvd-meta { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }

.kvd-chart { display: flex; }
.kvd-chart :deep(.ui-tip) { width: 100%; }
.kvd-svg { display: block; width: 100%; height: 150px; }
.kvd-grid { stroke: var(--line); stroke-width: 1; stroke-dasharray: 2 3; }
.kvd-grid.is-base { stroke: var(--line-strong); stroke-dasharray: 3 2; }
.kvd-gridlabel { font-size: 9px; fill: var(--text-3); }
.kvd-runline { stroke: var(--line); stroke-width: 1; stroke-dasharray: 1 3; }
.kvd-line { fill: none; stroke: var(--ok-status); stroke-width: 1.5; stroke-linejoin: round; }
.kvd-line-dot { fill: var(--ok-status); }
/* 冷启动点：状态档 err（图形件 3.0 线）——与图例文字双通道 */
.kvd-cold { fill: var(--err-status); }
.kvd-cursor { stroke: var(--primary); stroke-width: 0.8; }

.kvd-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: var(--fs-2xs); color: var(--text-3); }
.kvd-legend span { display: inline-flex; align-items: center; gap: 5px; }
.kvd-legend__line { width: 12px; height: 2px; border-radius: 1px; background: var(--ok-status); }
.kvd-legend__run { width: 1px; height: 10px; border-left: 1px dashed var(--line-strong); }
.kvd-legend__cold { width: 7px; height: 7px; border-radius: 50%; background: var(--err-status); }

/* 清单：kit .ui-row 同配方的扁平行（本件行内三列固定，不引 row.css 全局类） */
.kvd-list { display: flex; flex-direction: column; gap: 2px; border-top: 1px solid var(--line); padding-top: 10px; }
.kvd-list__head { display: flex; align-items: baseline; gap: 6px; font-size: var(--fs-xs); font-weight: 400; color: var(--text-2); margin-bottom: 4px; }
.kvd-list__head strong { font-weight: 700; color: var(--text-1); font-variant-numeric: tabular-nums; }
.kvd-list__hint { margin-left: auto; font-size: var(--fs-2xs); color: var(--text-3); }
.kvd-list__empty, .kvd-list__more { font-size: var(--fs-2xs); color: var(--text-3); padding: 4px 0; }
.kvd-row { display: grid; grid-template-columns: 86px 1fr auto; align-items: baseline; gap: 10px; font-size: var(--fs-xs); padding: 3px 6px; border-radius: var(--r-sm); }
.kvd-row:hover { background: var(--bg-hover); }
.kvd-row__at { color: var(--text-3); font-variant-numeric: tabular-nums; }
.kvd-row__cause { color: var(--text-2); min-width: 0; }
.kvd-row__miss { color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
