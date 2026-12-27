<!--
  webui-kit/src/base/IconAction.vue —— 小图标动作钮
  归一：9 处自建关闭钮（fpp-tab-close / wsp-tab-close / chip-x / drawer-close-btn /
  modal 内嵌 x 等）与 Tab 尾随 chevron 触发。视觉 22px、透明覆盖层撑命中区到 --hit-min。
  命中层 ::after 比钮盒大一圈（每边 1px）：贴滚动容器末边（行尾 / 末行）放置时，
  越出 padding 盒 1px 就会拉出滚动条——滚动容器末边须留 ≥1px 内距。
  disabled 是正式 prop：仅靠属性透传到原生 button 虽已拦点击，却没有禁用
  视觉（读作可点却无响应）。
-->
<script setup lang="ts">
import Icon from './Icon.vue';

withDefaults(defineProps<{
  icon?: string; // 图标名（icons.ts 注册名）
  label: string; // 无文本钮必须有 aria-label（title 见 suppressTitle）
  size?: number;
  suppressTitle?: boolean; // 外层 kit Tooltip 已供视觉提示时置 true——去掉原生 title 防双显；aria-label 恒保留
  disabled?: boolean;
}>(), { icon: 'x', size: 14, suppressTitle: false, disabled: false });

const emit = defineEmits<{ click: [] }>();
</script>

<template>
  <button
    type="button" class="ui-icon-action"
    :aria-label="label" :title="suppressTitle ? undefined : label" :disabled="disabled"
    @click.stop="emit('click')"
  >
    <!-- #icon 插槽：自定义图标内容（如真实应用位图）顶替 lucide；
         钮本体（边框/hover/焦点/命中区）仍归本组件单源 -->
    <slot name="icon">
      <Icon :name="icon" :size="size" />
    </slot>
  </button>
</template>

<style scoped>
.ui-icon-action {
  position: relative; display: grid; place-items: center;
  width: 22px; height: 22px; border: none; background: none;
  border-radius: var(--r-sm); color: var(--text-3); cursor: pointer; flex-shrink: 0;
}
.ui-icon-action::after { content: ''; position: absolute; inset: -1px; border-radius: var(--r-sm); }
.ui-icon-action:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-1); }
/* 禁用：弱化 + 禁用手势，悬停不亮底（与 kit Button 的禁用档一致） */
.ui-icon-action:disabled { opacity: 0.5; cursor: not-allowed; }
.ui-icon-action:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: var(--focus-ring-offset); }
</style>