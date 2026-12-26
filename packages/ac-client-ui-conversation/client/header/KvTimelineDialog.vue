// ============================================================
// client/header/KvTimelineDialog.vue —— KV 缓存走势弹窗（cr-1991）
// 占用面板里的走势图退役为本弹窗（cr-231 起住在弹层：220×44 的 sparkline
// 在步数多时只剩一条 99% 直线——交叉验证报告结论：run 内步 1+ 命中率常态
// ≥99%，未命中几乎全在每轮首请求）。弹窗给足尺寸画三件事：命中率折线
//（降采样同 cr-311）、轮次分界（虚线，kv-timeline 的 run 序号）、冷启动点
//（红点 = 该步命中 <50%——多为每轮首请求，含跨首个 16K 边界的清零）；下方
// 冷启动清单按推测原因归因（纯函数 kvSummaryOf，与面板摘要条同一函数）。
// 数据由父组件传入——本件零 rpc。
// 时间范围（cr-2024 2026-12-26）：长任务会话里太久远的步对分析作用不大——工具行
// Segmented 选 1h / 1天 / 1周 / 1月 / 全部（缺省 1周——cr-2026 用户裁决，不持久化），
// 本件内按 ts 客户端过滤；一切派生量（降采样 / 摘要 / 轮次分界 / 冷启动 / hover）
// 一律以范围内点为基。摘要由本件按范围自算（父组件只传压缩时刻）——面板摘要条
// 仍持全量口径。
// ============================================================

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Modal, Segmented, Tooltip } from '@agentchat/webui-kit';
import { KV_COLD_RATE, downsampleKvSteps, fmtClockShort, fmtGapShort, fmtTokenCount, kvSummaryOf, type KvTimelinePoint } from '../tokens.ts';

const props = defineProps<{
  visible: boolean;
  /** 全量步点（升序） */
  points: KvTimelinePoint[];
  /** 压缩收束时刻（冷启动归因「压缩后首请求」的依据；摘要由本件算，cr-2024） */
  compactions: Array<{ endTs: number }>;
}>();
const emit = defineEmits<{ close: [] }>();

// ── 时间范围（cr-2024 2026-12-26）──
type RangeId = 'h1' | 'd1' | 'd7' | 'd30' | 'all';
/** 预设档：标签与 RunTracking 范围分段器同词汇；ms = null 即全部 */
const RANGES: Array<{ id: RangeId; label: string; ms: number | null }> = [
  { id: 'h1', label: '1h', ms: 3_600_000 },
  { id: 'd1', label: '1天', ms: 86_400_000 },
  { id: 'd7', label: '1周', ms: 7 * 86_400_000 },
  { id: 'd30', label: '1月', ms: 30 * 86_400_000 },
  { id: 'all', label: '全部', ms: null },
];
const range = ref<RangeId>('d7'); // cr-2026：缺省近一周——开弹窗即看近期，太久远的步不再入图
const rangeDef = computed(() => RANGES.find((r) => r.id === range.value)!);
/** 范围内步点：全部档原样；其余取 ts ≥ now − 档位时长。Date.now() 在 computed 内取——
 *  时钟非响应式，重算只随 points / range（弹窗开着跨过窗口边界不自动漂移，可接受） */
const scoped = computed(() => {
  const ms = rangeDef.value.ms;
  if (ms === null) return props.points;
  const since = Date.now() - ms;
  return props.points.filter((p) => p.ts >= since);
});
const rangeLabel = computed(() => (rangeDef.value.ms === null ? '全部' : `近 ${rangeDef.value.label}`));
/** 范围说明：全部档「全部 N 步」；其余「近 X · 自 首点时刻 · a / b 步」（范围内无点省「自」段） */
const rangeNote = computed(() => {
  const total = props.points.length.toLocaleString('en-US');
  if (rangeDef.value.ms === null) return `${rangeLabel.value} ${total} 步`;
  const from = scoped.value.length > 0 ? `自 ${fmtClockShort(scoped.value[0].ts)} · ` : '';
  return `${rangeLabel.value} · ${from}${scoped.value.length.toLocaleString('en-US')} / ${total} 步`;
});

/** 范围内摘要——单一路径（不分「全部用父组件的 / 其余现算」两套）。kvSummaryOf 把 i===0 当
 *  「会话首请求」跳过：切片后窗口首点同样按此处理（它没有可见的前驱），接受；不改其语义
 *  （面板摘要条也用）。 */
const summary = computed(() => kvSummaryOf(scoped.value, props.compactions));
const samples = computed(() => downsampleKvSteps(scoped.value));

// 逻辑宽 600 = 弹窗 640 - 内边距 2×20；高度 150——Y 轴 0–100% 全程，95% 基准线
// 与冷启动深谷之间留足可读落差（44px 的 sparkline 深谷只占几个像素）
const VIEW = { W: 600, H: 150, padT: 8, padB: 8 } as const;
const inner = VIEW.H - VIEW.padT - VIEW.padB;
/** x 定位按范围内步号（scoped 的下标域——切片后首点贴左边框） */
const cx = (i: number): number => {
  const n = scoped.value.length;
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
const runLines = computed(() => summary.value.runStarts.length > RUN_LINE_MAX
  ? []
  : summary.value.runStarts.slice(1).map((i) => cx(i).toFixed(2)));
/** 冷启动点 */
const coldDots = computed(() => summary.value.coldStarts.map((c) => ({ ...c, x: cx(c.i), y: cy(c.rate) })));

/** hover：按范围内步号反推最近样本（样本按 i 升序，可提前终止） */
const hoverIdx = ref(-1);
/** 换范围 = 几何重排，旧 hover 指向的样本序号失效（键盘切档时鼠标可仍停在图上） */
watch(range, () => { hoverIdx.value = -1; });
function onMove(e: MouseEvent): void {
  const svg = e.currentTarget as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const total = scoped.value.length;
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
/** hover 卡片（cr-2042）：步号 / 轮序都是范围内序——与摘要「N 轮」同域（p.run 是全程 run
 *  序号，切片后对不上）；轮序取 runStarts 里 ≤ 本步的分界数（旧宿主无 run 序号时 runStarts 按间隔
 *  回落，同样成立）。单行曾承载步号 / 率 / 未命中 / 时间 / 间隔五事且缺全量——现分三层：标题 /
 *  量三行（全量 · 命中〔含率〕· 未命中）/ 时间行，经 Tooltip #content 插槽渲染；text（单行）仍是
 *  Tooltip 的显隐 / 重定位驱动与无插槽回退。 */
interface HoverRow { label: string; value: string; rate?: string; cold?: boolean }
const hover = computed<{ text: string; title: string; rows: HoverRow[]; meta: string }>(() => {
  if (hoverIdx.value < 0) return { text: '悬停查看每步命中率', title: '', rows: [], meta: '' };
  const s = samples.value[hoverIdx.value];
  const clock = fmtClockShort(s.ts);
  const run = `第 ${summary.value.runStarts.filter((x) => x <= s.i).length} 轮`;
  const title = `步 #${s.i + 1} · ${run}`;
  if (s.empty) return { text: `${title} · 无计量${clock ? ' · ' + clock : ''}`, title: `${title} · 无计量`, rows: [], meta: clock };
  const total = s.hit + s.miss;
  const rate = (s.hit / total) * 100;
  const gap = s.i > 0 ? fmtGapShort(s.ts - scoped.value[s.i - 1].ts) : '';
  const rows: HoverRow[] = [
    { label: '全量', value: fmtTokenCount(total) },
    { label: '命中', value: fmtTokenCount(s.hit), rate: rate.toFixed(1) + '%', cold: rate < KV_COLD_RATE * 100 },
    { label: '未命中', value: fmtTokenCount(s.miss) },
  ];
  const meta = [clock, gap !== '' ? '距上一步 ' + gap : ''].filter(Boolean).join(' · ');
  return { text: `${title} · 命中 ${rate.toFixed(1)}% · 未命中 ${fmtTokenCount(s.miss)} · 全量 ${fmtTokenCount(total)}${meta !== '' ? ' · ' + meta : ''}`, title, rows, meta };
});

/** 清单只列最近 12 条（冷启动多的会话通常是开发期改前缀，老事件无需逐条看） */
const LIST_MAX = 12;
const coldRows = computed(() => summary.value.coldStarts.slice(-LIST_MAX).reverse());
</script>

<template>
  <Modal :visible="visible" title="KV 缓存走势" :width="640" @close="emit('close')">
    <div class="kvd">
      <div class="kvd-tools">
        <Segmented :items="RANGES" :model-value="range" @update:model-value="range = $event as RangeId" />
        <span class="kvd-tools__note">{{ rangeNote }}</span>
      </div>
      <div class="kvd-meta">
        <span>{{ summary.runs }} 轮 · {{ summary.steps }} 次请求</span>
        <span>总命中 {{ summary.hitRate === null ? '—' : (summary.hitRate * 100).toFixed(1) + '%' }}</span>
        <span>未命中 {{ fmtTokenCount(summary.miss) }} token（按全价计）</span>
      </div>
      <div v-if="scoped.length === 0" class="kvd-empty">该时间范围内没有请求记录</div>
      <!-- 图表 / 图例 / 冷启动清单一体退位：空态下「没有冷启动」与零计数并读失实 -->
      <template v-else>
        <div class="kvd-chart">
          <Tooltip :text="hover.text" placement="bottom">
            <template #content>
              <div class="kvd-tip">
                <div class="kvd-tip__head">{{ hover.title || hover.text }}</div>
                <dl v-if="hover.rows.length > 0" class="kvd-tip__rows">
                  <template v-for="r in hover.rows" :key="r.label">
                    <dt>{{ r.label }}</dt>
                    <dd>{{ r.value }}<span v-if="r.rate" class="kvd-tip__rate" :class="{ 'is-cold': r.cold }">{{ r.rate }}</span></dd>
                  </template>
                </dl>
                <div v-if="hover.meta" class="kvd-tip__meta">{{ hover.meta }}</div>
              </div>
            </template>
            <svg
              class="kvd-svg"
              :viewBox="`0 0 ${VIEW.W} ${VIEW.H}`"
              role="img"
              :aria-label="`KV 缓存命中率走势（${rangeLabel}）`"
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
      </template>
    </div>
  </Modal>
</template>

<style scoped>
.kvd { display: flex; flex-direction: column; gap: 12px; padding: 12px 20px 16px; }
.kvd-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.kvd-tools__note { font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
.kvd-meta { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }

.kvd-chart { display: flex; }
.kvd-chart :deep(.ui-tip) { width: 100%; }
.kvd-svg { display: block; width: 100%; height: 150px; }
/* 空态占图表等高（150px）——切档时弹窗高度不跳 */
.kvd-empty { display: grid; place-items: center; height: 150px; font-size: var(--fs-2xs); color: var(--text-3); }
.kvd-grid { stroke: var(--line); stroke-width: 1; stroke-dasharray: 2 3; }
.kvd-grid.is-base { stroke: var(--line-strong); stroke-dasharray: 3 2; }
.kvd-gridlabel { font-size: 9px; fill: var(--text-3); }
.kvd-runline { stroke: var(--line); stroke-width: 1; stroke-dasharray: 1 3; }
.kvd-line { fill: none; stroke: var(--ok-status); stroke-width: 1.5; stroke-linejoin: round; }
.kvd-line-dot { fill: var(--ok-status); }
/* 冷启动点：状态档 err（图形件 3.0 线）——与图例文字双通道 */
.kvd-cold { fill: var(--err-status); }
.kvd-cursor { stroke: var(--primary); stroke-width: 0.8; }

/* hover 卡片（cr-2042）：经 kit Tooltip #content 插槽承载——弹层缺省 nowrap，根自行 normal；
 * 标题 / 量三行（dt 弱、dd 右对齐 tabular）/ 时间行三层；率走语义墨色档（文字 4.5 线），冷启动步转 err */
.kvd-tip { display: grid; gap: 6px; padding: 2px 2px; white-space: normal; min-width: 176px; }
.kvd-tip__head { font-weight: 600; color: var(--text-1); }
.kvd-tip__rows { display: grid; grid-template-columns: auto 1fr; gap: 2px 14px; margin: 0; font-variant-numeric: tabular-nums; }
.kvd-tip__rows dt { color: var(--text-3); }
.kvd-tip__rows dd { margin: 0; text-align: right; color: var(--text-1); }
.kvd-tip__rate { color: var(--ok); margin-left: 6px; }
.kvd-tip__rate.is-cold { color: var(--err); }
.kvd-tip__meta { color: var(--text-3); font-size: var(--fs-2xs); }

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
