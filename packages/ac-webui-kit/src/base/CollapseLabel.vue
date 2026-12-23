<!--
  webui-kit/src/base/CollapseLabel.vue —— 折叠行 label（cr-1985）
  会话流「可折叠卡」label 行的单源：CardFrame / ToolMessage 工具卡 /
  AssistantMessage 思考行 / TurnDisplayItem 链栏四处同配方收口
  （flex · gap 6 · fs-sm/500 · text-2 · hover text-1 · 标题单行省略 ·
  hover 让位折叠箭头 · running 让位旋转环 · tone 整行变色）。
  插槽只有两个具名位：#meta（标题后的元信息——工具卡 diff-stat / 耗时 / 直达提示）
  / #controls（右侧控件锚点）；默认插槽不渲染（契约，tests/collapse-label.test.ts 锁定——
  cr-1985 验收 S1-1：尾缀误放默认插槽整段静默消失）。
  line-height 继承外层（button 的 UA 字体重置会把它归 normal，body 的 1.6 丢失）；
  行盒 ≥ --hit-min（折叠开关的触发面即行盒——webui-style L0 命中区口径）。
  只管 label 行：不含展开体与显隐策略——链栏折叠是 v-if 不建树
  （2026-09-24 性能裁决），套不了 CardFrame 的 v-show 体，故与 CardFrame
  平级而非被其替代。
-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from './Icon.vue';
import BusyRing from './BusyRing.vue';

const props = withDefaults(defineProps<{
  /** 标题文本（单行省略） */
  label?: string;
  /** 标题的原生 title 提示（省略后悬浮看全文；缺省不加） */
  title?: string;
  /** 语义图标名（icons.ts 注册表）；hover 让位折叠箭头，running 让位旋转环 */
  icon?: string;
  /** 展开态：hover 箭头方向 + aria-expanded */
  open?: boolean;
  /** 执行中：图标位渲染 BusyRing（可展开行 hover 时让位箭头——交互优先） */
  running?: boolean;
  /** 可展开：true = button + aria 折叠语义 + hover 换箭头；false = 纯状态行（div，cursor default） */
  canExpand?: boolean;
  /** 状态色：err 失败红 / warn 警示黄（整行，图标随行色） */
  tone?: 'err' | 'warn' | '';
  /** aria-controls 目标 id（展开体） */
  controls?: string;
  /** 右侧元信息（fs-2xs · text-3 · mono） */
  meta?: string;
}>(), { label: '', title: '', icon: '', open: false, running: false, canExpand: true, tone: '', controls: '', meta: '' });

const emit = defineEmits<{
  /** 可展开行被点击（消费方切换展开态） */
  (e: 'toggle', open: boolean): void;
  /** 行被点击——不可展开的直达动作行（工具卡 write→预览 / web_search→侧栏）也经此 */
  (e: 'click', ev: MouseEvent): void;
}>();

const hover = ref(false);

/** 图标位渲染旋转环：执行中；可展开行 hover 时让位箭头，不可展开行恒环 */
const showRing = computed(() => props.running && !(hover.value && props.canExpand));
/** 图标位：hover 折叠箭头（可展开时）> 语义图标 > 默认 chevron（可展开时） */
const leadIcon = computed(() => {
  if (hover.value && props.canExpand) return props.open ? 'chevron-up' : 'chevron-down';
  return props.icon || (props.canExpand ? 'chevron-down' : '');
});
/** 默认 chevron（无语义图标）：随展开态旋转 180° 表方向 */
const isFold = computed(() => !props.icon && !hover.value && props.canExpand);

function onClick(ev: MouseEvent) {
  emit('click', ev);
  if (props.canExpand) emit('toggle', !props.open);
}
</script>

<template>
  <component
    :is="canExpand ? 'button' : 'div'"
    :type="canExpand ? 'button' : undefined"
    class="cl"
    :class="[tone ? 'is-' + tone : '', { 'no-expand': !canExpand, 'is-open': open }]"
    :aria-expanded="canExpand ? open : undefined"
    :aria-controls="canExpand && controls ? controls : undefined"
    @click="onClick"
    @mouseenter="hover = true"
    @mouseleave="hover = false"
  >
    <BusyRing v-if="showRing" :size="13" class="cl-spin" />
    <Icon v-else-if="leadIcon" :name="leadIcon" :size="14" class="cl-icon" :class="{ 'is-fold': isFold }" />
    <span class="cl-title" :title="title || undefined">{{ label }}</span>
    <span v-if="meta" class="cl-meta">{{ meta }}</span>
    <slot name="meta" />
    <slot name="controls" />
  </component>
</template>

<style scoped>
.cl {
  display: flex; align-items: center; gap: 6px;
  padding: 2px 0; border: 0; background: transparent; text-align: left;
  /* line-height 显式继承：button 的 UA 字体重置会把它归 normal（S3-2）；
     min-height = 命中区托底（S4-2） */
  font-family: inherit; font-size: var(--fs-sm); font-weight: 500; line-height: inherit;
  min-width: 0; min-height: var(--hit-min);
  color: var(--text-2); cursor: pointer; user-select: none;
  transition: color var(--dur-fast) var(--ease-out);
}
.cl:hover { color: var(--text-1); }
.cl.is-err, .cl.is-err:hover { color: var(--err); }
.cl.is-warn, .cl.is-warn:hover { color: var(--warn); }
.cl.no-expand { cursor: default; }
.cl-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-meta { font-size: var(--fs-2xs); color: var(--text-3); flex-shrink: 0; font-family: var(--font-mono); }
/* 图标位 14px；色随行色（currentColor）——失败红整行时图标同步 */
.cl-icon { width: 14px; height: 14px; flex-shrink: 0; }
.cl-spin { margin: 0.5px; /* 环径 13 居中于 14px 图标位 */ }
.cl-icon.is-fold { transition: transform calc(0.12s * var(--motion-scale)) var(--ease-out); }
.cl.is-open .cl-icon.is-fold { transform: rotate(180deg); }
</style>
