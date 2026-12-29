<!-- ImageViewer.vue —— 图片查看器弹层（文件预览面板图片分支的放大态）
  基座 = kit Modal（Teleport / 遮罩 / ESC / 窄屏全屏一改全改）；头部
  head-extra = 缩放读数 + 工具条（缩小 / 放大 / 适应窗口 / 1:1 / 左旋 / 右旋）。
  变换模型见 imageViewerTransform.ts（translate 在最左——拖拽像素 = 屏幕
  像素）。初始 scale=1 = 适应窗口（img max-width/height 100% 自然收缩）。
  交互：滚轮缩放（指针落点为锚）；单指拖拽平移；双指 pinch（中点为锚）；
  双击在 1× ↔ 2.5× 间切换（落点为锚）；键盘 +/−/0/1/r。
  指针走 Pointer Events（统一鼠标 / 触屏）+ setPointerCapture（出画布不
  丢拖拽）；画布 touch-action:none 压掉浏览器手势（否则触屏拖拽变滚动）。 -->
<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { Button, IconAction, Modal } from '@agentchat/webui-kit';
import { zoomAt, clampScale, type ViewTransform } from './imageViewerTransform.ts';

const props = defineProps<{
  visible: boolean;
  src: string;
  /** 标题（文件名）兼 alt */
  name?: string;
}>();
const emit = defineEmits<{ close: [] }>();

// ── 变换状态（rotate 不进 ViewTransform——它不参与缩放锚点推导） ──
const scale = ref(1);
const rotate = ref(0);
const tx = ref(0);
const ty = ref(0);
const canvas = ref<HTMLElement | null>(null);
const img = ref<HTMLImageElement | null>(null);

/** 适应窗口：平移归零 + 1×（旋转保留——转正看细节后再 fit 是常见序） */
function fit() {
  scale.value = 1;
  tx.value = 0;
  ty.value = 0;
}

watch(() => props.visible, (v) => { if (v) { fit(); rotate.value = 0; } });

// ── 缩放（锚点 = 指针相对画布中心的偏移；缺省中心） ──
function centerOffset(clientX: number, clientY: number): [number, number] {
  const el = canvas.value;
  if (!el) return [0, 0];
  const r = el.getBoundingClientRect();
  return [clientX - r.left - r.width / 2, clientY - r.top - r.height / 2];
}

function applyZoom(factor: number, cx?: number, cy?: number) {
  const [px, py] = cx === undefined || cy === undefined ? [0, 0] : centerOffset(cx, cy);
  const next = zoomAt(current(), factor, px, py);
  scale.value = next.scale;
  tx.value = next.tx;
  ty.value = next.ty;
}

function current(): ViewTransform {
  return { scale: scale.value, tx: tx.value, ty: ty.value };
}

const ZOOM_STEP = 1.25;
const DBLCLICK_SCALE = 2.5;

function zoomIn() { applyZoom(ZOOM_STEP); }
function zoomOut() { applyZoom(1 / ZOOM_STEP); }
function rotateBy(deg: number) { rotate.value = (rotate.value + deg) % 360; }

/** 1:1 = 原始像素：offsetWidth 是未变换布局宽（getBoundingClientRect 会随
 *  旋转 / 缩放变，不能用）；比值即目标 scale。平移归零让中心对齐 */
function actualSize() {
  const el = img.value;
  if (!el || !el.naturalWidth || !el.offsetWidth) return;
  tx.value = 0;
  ty.value = 0;
  scale.value = clampScale(el.naturalWidth / el.offsetWidth);
}

/** 滚轮：deltaY 负 = 放大；行 / 页滚动模式（Firefox）换算成像素量级 */
function onWheel(e: WheelEvent) {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
  applyZoom(Math.exp(-dy * 0.0015), e.clientX, e.clientY);
}

// ── 指针：单指拖拽 / 双指 pinch（Pointer Events 统一鼠标与触屏） ──
const pointers = new Map<number, { x: number; y: number }>();
const dragging = ref(false);
let pinchStart: { dist: number; scale: number } | null = null;

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  e.preventDefault();
  // 捕获失败（老 WebView 无此 API / 合成事件无活动指针）不中断手势——
  // 退化为出画布丢跟手，而非整个 pointerdown 作废
  try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* 退化 */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  dragging.value = pointers.size === 1;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: scale.value };
    dragging.value = false;
  }
}

function onPointerMove(e: PointerEvent) {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  if (pointers.size === 1) {
    tx.value += e.clientX - prev.x;
    ty.value += e.clientY - prev.y;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2 && pinchStart) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const target = clampScale(pinchStart.scale * dist / pinchStart.dist);
    // 相对当前 scale 的增量因子，以双指中点为锚
    applyZoom(target / scale.value, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
}

function onPointerUp(e: PointerEvent) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchStart = null;
  dragging.value = pointers.size === 1;
}

/** 双击：1× ↔ 2.5×（落点为锚） */
function onDoubleClick(e: MouseEvent) {
  applyZoom(scale.value > 1 ? 1 / scale.value : DBLCLICK_SCALE, e.clientX, e.clientY);
}

// ── 键盘（Modal 只接 ESC；查看器自有键在 visible 期间挂 document） ──
function onKey(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case '+': case '=': zoomIn(); break;
    case '-': case '_': zoomOut(); break;
    case '0': fit(); break;
    case '1': actualSize(); break;
    case 'r': case 'R': rotateBy(90); break;
    default: return;
  }
  e.preventDefault();
}
watch(() => props.visible, (v) => {
  if (v) document.addEventListener('keydown', onKey);
  else document.removeEventListener('keydown', onKey);
}, { immediate: true });
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));

const transform = computed(() => 'translate(' + tx.value + 'px, ' + ty.value + 'px) scale(' + scale.value + ') rotate(' + rotate.value + 'deg)');
const zoomPercent = computed(() => Math.round(scale.value * 100) + '%');
</script>

<template>
  <Modal :visible="visible" :title="name || '图片'" width="92vw" height="86vh" @close="emit('close')">
    <template #head-extra>
      <span class="iv-zoom" title="缩放比例">{{ zoomPercent }}</span>
      <IconAction icon="zoom-out" label="缩小（-）" :size="14" suppress-title @click="zoomOut" />
      <IconAction icon="zoom-in" label="放大（+）" :size="14" suppress-title @click="zoomIn" />
      <IconAction icon="maximize" label="适应窗口（0）" :size="14" suppress-title @click="fit" />
      <Button variant="ghost" size="sm" class="iv-actual" title="原始像素（1）" @click="actualSize">1:1</Button>
      <IconAction icon="rotate-ccw" label="左旋 90°" :size="14" suppress-title @click="rotateBy(-90)" />
      <IconAction icon="rotate-cw" label="右旋 90°（R）" :size="14" suppress-title @click="rotateBy(90)" />
    </template>
    <div
      ref="canvas"
      class="iv-canvas"
      :class="{ 'is-grabbing': dragging }"
      @wheel="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @dblclick="onDoubleClick"
    >
      <img ref="img" :src="src" :alt="name || ''" class="iv-img" draggable="false" :style="{ transform }" />
    </div>
  </Modal>
</template>

<style scoped>
/* 画布：flex 居中 + overflow hidden（放大 / 平移后越界部分裁掉，不撑出
   Modal body 滚动条——transform 不影响布局，本就不会撑大）；棋盘底与
   预览 pane .fpt-image-wrap 同配方（透明 PNG 可辨） */
.iv-canvas {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  position: relative;
  touch-action: none;
  cursor: grab;
  user-select: none;
  background: repeating-conic-gradient(rgba(var(--text-3-rgb), 0.06) 0% 25%, transparent 0% 50%) 50% / 20px 20px;
}
.iv-canvas.is-grabbing { cursor: grabbing; }
.iv-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  transform-origin: center;
  will-change: transform;
  pointer-events: none; /* 指针事件全归画布（拖拽 / pinch 不被 img 吃掉） */
}
/* head-extra：读数 text-3 档 + 工具钮紧凑排布 */
.iv-zoom {
  font-size: var(--fs-xs);
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  min-width: 3.5em;
  text-align: right;
  margin-right: var(--space-1);
}
.iv-actual { font-size: var(--fs-xs); padding: 0 var(--space-1); }
</style>
