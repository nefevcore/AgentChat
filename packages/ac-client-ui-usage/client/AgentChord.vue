<script setup lang="ts">
// ============================================================
// client/AgentChord.vue —— Agent 协作弦图（原生 SVG，cr-1567 取代 d3-chord）
// 弧段长 ∝ 节点协作流量（参与弦流量和；占比 < 2% 归并「其他」，保底 top 5）；
// 弦 = 两端弧段子区间之间的带，弦端等宽（取两端较小者居中）保证「流量对得上」；
// 悬停弧段 = 点亮其全部弦，悬停弦 = 只亮自身与两端弧，其余压暗。
// ============================================================
import { computed, ref, useId } from 'vue';
import ChartTip from './ChartTip.vue';
import { useElementSize } from './useElementSize.ts';
import { formatNumber, paletteColor } from './usageChart.ts';

const props = defineProps<{
  pairs: Array<{ a: string; b: string; total_tokens: number }>;
  /** 端点清单（父方已按口径过滤；'user' 伪节点是否纳入由父方决定） */
  nodes: Array<{ id: string; name: string }>;
}>();

/** 「其他」归并节点 id */
const OTHER = 'other';
/** 渐变 id 前缀（实例级唯一——同文档多实例不撞 id） */
const gid = useId();

const wrap = ref<HTMLElement | null>(null);
const { width } = useElementSize(wrap);
/** 画布边长：随容器宽（正方形，上限 420） */
const size = computed(() => Math.max(160, Math.min(width.value, 420)));

type Hover = { kind: 'arc' | 'chord'; i: number; j: number; x: number; y: number };
const hover = ref<Hover | null>(null);

const f = (v: number) => v.toFixed(1);

/** 环形扇段路径（内缘 r1 → 外缘 r2；起始角 → 结束角，弧心角 > π 走大弧） */
function ringSector(cx: number, cy: number, r1: number, r2: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (r: number, a: number) => f(cx + Math.cos(a) * r) + ',' + f(cy + Math.sin(a) * r);
  return 'M' + p(r2, a0) + 'A' + f(r2) + ',' + f(r2) + ' 0 ' + large + ' 1 ' + p(r2, a1)
    + 'L' + p(r1, a1) + 'A' + f(r1) + ',' + f(r1) + ' 0 ' + large + ' 0 ' + p(r1, a0) + 'Z';
}
function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : s;
}
const colorOf = (id: string) => (id === OTHER ? 'var(--text-3)' : paletteColor(id));

const layout = computed(() => {
  const S = size.value, cx = S / 2, cy = S / 2;
  const rOuter = S / 2 - 14; // 弧带外缘
  const rIn = rOuter - 14;   // 弧带内缘 = 弦端连接半径
  // 节点协作流量（弦口径：每条 pair 两端各计一次）
  const flow = new Map<string, number>();
  for (const p of props.pairs) {
    flow.set(p.a, (flow.get(p.a) ?? 0) + p.total_tokens);
    flow.set(p.b, (flow.get(p.b) ?? 0) + p.total_tokens);
  }
  const flowTotal = props.pairs.reduce((s, p) => s + p.total_tokens, 0) || 1;
  const flowOf = (id: string) => flow.get(id) ?? 0;
  // 分组：< 2% 归并「其他」（保底 top 5）；主节点按 id 升序稳定，其他垫尾
  const ranked = [...props.nodes].sort((a, b) => flowOf(b.id) - flowOf(a.id));
  let main = ranked.filter((nd) => (flowOf(nd.id) / flowTotal) * 100 >= 2);
  if (main.length < 5) main = ranked.slice(0, 5);
  const mainIds = new Set(main.map((nd) => nd.id));
  const others = ranked.filter((nd) => !mainIds.has(nd.id) && flowOf(nd.id) > 0);
  const nodes = [...main].sort((a, b) => a.id.localeCompare(b.id));
  if (others.length > 0) nodes.push({ id: OTHER, name: '其他 Agent（' + others.length + ' 个）' });
  const n = nodes.length;
  const idx = new Map(nodes.map((nd, i) => [nd.id, i] as const));
  const otherIdx = others.length > 0 ? n - 1 : -1;
  // 对称矩阵（对角 0）：未入图端点归并到「其他」
  const m: number[][] = nodes.map(() => new Array<number>(n).fill(0));
  for (const p of props.pairs) {
    const ia = idx.get(p.a) ?? otherIdx;
    const ib = idx.get(p.b) ?? otherIdx;
    if (ia < 0 || ib < 0 || ia === ib) continue;
    m[ia][ib] += p.total_tokens;
    m[ib][ia] += p.total_tokens;
  }
  const rowSum = m.map((row) => row.reduce((s, v) => s + v, 0));
  const rowTotal = rowSum.reduce((s, v) => s + v, 0) || 1;
  // 弧段：自 12 点顺时针，长 ∝ rowSum；两端各留 GAP 间隙
  const GAP = 0.01;
  const segs: Array<{ a0: number; a1: number }> = [];
  let cur = -Math.PI / 2;
  for (const v of rowSum) {
    const span = (v / rowTotal) * Math.PI * 2;
    segs.push({ a0: cur + GAP, a1: cur + span - GAP });
    cur += span;
  }
  // 弦端子区间：节点 i 弧段内按 j 升序、∝ m[i][j] / rowSum[i] 切分
  const subs = m.map((row, i) => {
    const seg = segs[i];
    const span = Math.max(0, seg.a1 - seg.a0);
    const rs = rowSum[i] || 1;
    let c = seg.a0;
    return row.map((v) => {
      const sub = v > 0 ? { s: c, e: c + (v / rs) * span } : null;
      c += (v / rs) * span;
      return sub;
    });
  });
  const pt = (a: number, r: number) => ({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  // 弦带：S0 →(Q 圆心)→ T0 →沿弧→ T1 →(Q 圆心)→ S1 →沿弧回→ S0
  const chords: Array<{ i: number; j: number; v: number; d: string; colorA: string; colorB: string; x1: number; y1: number; x2: number; y2: number }> = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const v = m[i][j];
      const si = subs[i][j], sj = subs[j][i];
      if (v <= 0 || !si || !sj) continue;
      const w = Math.min(si.e - si.s, sj.e - sj.s);
      const sMid = (si.s + si.e) / 2, tMid = (sj.s + sj.e) / 2;
      const S0 = pt(sMid - w / 2, rIn), S1 = pt(sMid + w / 2, rIn);
      const T0 = pt(tMid - w / 2, rIn), T1 = pt(tMid + w / 2, rIn);
      const d = 'M' + f(S0.x) + ',' + f(S0.y) + 'Q' + cx + ',' + cy + ' ' + f(T0.x) + ',' + f(T0.y)
        + 'A' + f(rIn) + ',' + f(rIn) + ' 0 0 1 ' + f(T1.x) + ',' + f(T1.y)
        + 'Q' + cx + ',' + cy + ' ' + f(S1.x) + ',' + f(S1.y)
        + 'A' + f(rIn) + ',' + f(rIn) + ' 0 0 0 ' + f(S0.x) + ',' + f(S0.y) + 'Z';
      const sm = pt(sMid, rIn), tm = pt(tMid, rIn);
      chords.push({ i, j, v, d, colorA: colorOf(nodes[i].id), colorB: colorOf(nodes[j].id), x1: sm.x, y1: sm.y, x2: tm.x, y2: tm.y });
    }
  }
  chords.sort((a, b) => b.v - a.v);
  const arcs = nodes.map((nd, i) => {
    const seg = segs[i];
    return {
      i, id: nd.id, name: nd.name, color: colorOf(nd.id),
      d: ringSector(cx, cy, rIn, rOuter, seg.a0, seg.a1),
      mid: (seg.a0 + seg.a1) / 2,
      tokens: rowSum[i], pct: (rowSum[i] / flowTotal) * 100,
    };
  });
  // 标签：主节点按流量 top 10 + 其他（弧够长）；弧外放置，左右对齐随象限
  const lr = rOuter + 8;
  const labels: Array<{ i: number; text: string; x: number; y: number; anchor: 'start' | 'end' }> = [];
  const targets = nodes.filter((nd) => nd.id !== OTHER).sort((a, b) => flowOf(b.id) - flowOf(a.id)).slice(0, 10);
  for (const nd of targets) {
    const i = idx.get(nd.id)!;
    const a = arcs[i].mid;
    const p = pt(a, lr);
    labels.push({ i, text: truncate(nd.name, 10), x: p.x, y: p.y, anchor: Math.cos(a) >= 0 ? 'start' : 'end' });
  }
  if (otherIdx >= 0 && segs[otherIdx].a1 - segs[otherIdx].a0 > 0.12) {
    const a = arcs[otherIdx].mid;
    const p = pt(a, lr);
    labels.push({ i: otherIdx, text: '其他', x: p.x, y: p.y, anchor: Math.cos(a) >= 0 ? 'start' : 'end' });
  }
  return { arcs, chords, maxV: chords[0]?.v ?? 1, labels, flowTotal };
});

function onOver(kind: 'arc' | 'chord', i: number, j: number, e: PointerEvent): void {
  const el = wrap.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  hover.value = { kind, i, j, x: e.clientX - r.left, y: e.clientY - r.top };
}
function onMove(e: PointerEvent): void {
  const h = hover.value;
  const el = wrap.value;
  if (!h || !el) return;
  const r = el.getBoundingClientRect();
  h.x = e.clientX - r.left;
  h.y = e.clientY - r.top;
}
/** 弦不透明度：基础随流量（0.35~0.85）× 悬停联动（无关弦压暗） */
function chordOpacity(c: { i: number; j: number; v: number }): number {
  const base = 0.35 + (c.v / layout.value.maxV) * 0.5;
  const h = hover.value;
  if (!h) return base;
  const related = h.kind === 'chord' ? h.i === c.i && h.j === c.j : h.i === c.i || h.i === c.j;
  return related ? Math.min(1, base + 0.15) : 0.06;
}
/** 弧填充不透明度：悬停无关弧压暗 */
function arcOpacity(a: { i: number }): number {
  const h = hover.value;
  if (!h) return 0.9;
  const related = h.kind === 'arc' ? h.i === a.i : h.i === a.i || h.j === a.i;
  return related ? 1 : 0.3;
}
const tip = computed(() => {
  const h = hover.value;
  const L = layout.value;
  if (!h) return null;
  const pct = (v: number) => (v / L.flowTotal * 100).toFixed(1) + '%';
  if (h.kind === 'chord') {
    // 悬停索引来自已渲染的弧/弦，arcs 下标恒在界内
    const a = L.arcs[h.i], b = L.arcs[h.j];
    const c = L.chords.find((x) => x.i === h.i && x.j === h.j);
    if (!c) return null;
    return { dots: [a.color, b.color], title: a.name + ' ↔ ' + b.name, lines: [formatNumber(c.v) + ' tokens · ' + pct(c.v) + ' 协作流量'] };
  }
  const a = L.arcs[h.i];
  return { dots: [a.color], title: a.name, lines: [formatNumber(a.tokens) + ' tokens · ' + pct(a.tokens) + ' 协作流量'] };
});
</script>

<template>
  <div ref="wrap" class="ac-wrap" :style="{ height: size + 'px' }" @pointerleave="hover = null" @pointermove="onMove">
    <svg v-if="width > 0" :width="size" :height="size" class="ac-svg" role="img" aria-label="Agent 协作弦图">
      <defs>
        <linearGradient v-for="(c, k) in layout.chords" :key="k" :id="gid + '-' + k" gradientUnits="userSpaceOnUse" :x1="c.x1" :y1="c.y1" :x2="c.x2" :y2="c.y2">
          <stop offset="0" :style="{ stopColor: c.colorA }" />
          <stop offset="1" :style="{ stopColor: c.colorB }" />
        </linearGradient>
      </defs>
      <path
        v-for="(c, k) in layout.chords" :key="'c' + k"
        class="ac-chord" :d="c.d" :fill="'url(#' + gid + '-' + k + ')'" :opacity="chordOpacity(c)"
        @pointerenter="onOver('chord', c.i, c.j, $event)"
      />
      <path
        v-for="a in layout.arcs" :key="'a' + a.i"
        class="ac-arc" :d="a.d" :style="{ fill: a.color }" :fill-opacity="arcOpacity(a)"
        @pointerenter="onOver('arc', a.i, -1, $event)"
      />
      <text v-for="l in layout.labels" :key="'l' + l.i" class="ac-label" :x="l.x" :y="l.y" :text-anchor="l.anchor" dominant-baseline="middle">{{ l.text }}</text>
    </svg>
    <ChartTip v-if="hover && tip" :x="hover.x" :y="hover.y" :flip-x="hover.x > size * 0.55" :flip-y="hover.y > size * 0.6">
      <div class="tt-title"><template v-for="(d, k) in tip.dots" :key="k"><i class="tt-dot" :style="{ background: d }" />&nbsp;</template>{{ tip.title }}</div>
      <div v-for="(line, k) in tip.lines" :key="k" class="tt-row"><span class="tt-label">{{ line }}</span></div>
    </ChartTip>
  </div>
</template>

<style scoped>
.ac-wrap { position: relative; width: 100%; display: flex; justify-content: center; }
.ac-svg { display: block; max-width: 100%; user-select: none; }
.ac-chord, .ac-arc { cursor: crosshair; transition: opacity var(--dur-fast), fill-opacity var(--dur-fast); }
.ac-label { fill: var(--text-2); font-size: 11px; font-weight: 600; font-family: var(--font-ui); pointer-events: none; }
</style>
