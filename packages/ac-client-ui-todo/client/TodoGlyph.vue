<!-- TodoGlyph.vue —— 待办状态 glyph 单源（三形：勾圈 / 虚线圈 / 取消叉圈）
  in_progress 用 kit BusyRing（忙指示唯一源），不在此组件内。
  消费面（TodoPanel dock 卡 / ToolResultTodo 工具卡）共用本件与同一色档：
  图标性元素一律 *-status 状态档（completed 取 --ok-status），不自带墨色档。 -->
<script setup lang="ts">
defineProps<{
  status: 'completed' | 'pending' | 'cancelled';
  /** 视觉外径 px（dock 行 / 工具卡行均 14） */
  size?: number;
}>();
</script>

<template>
  <svg
    v-if="status === 'completed'"
    class="glyph-done"
    :width="size"
    :height="size"
    viewBox="0 0 14 14"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="7" cy="7" r="6.4" stroke="currentColor" stroke-width="1.2" />
    <path d="M10.96 5.71L7.7 8.98c-.22.22-.42.42-.61.57-.19.16-.43.3-.73.35-.16.03-.32.03-.48 0-.3-.05-.54-.19-.73-.35-.18-.15-.38-.35-.61-.57L3.04 7.46l.93-.93 1.51 1.52c.24.24.39.38.5.48.11.09.13.09.16.08.02.01.05.01.07 0 .03.01.05-.01.16-.1.12-.09.27-.24.5-.48L10.04 4.79l.92.92z" fill="currentColor" />
  </svg>
  <svg
    v-else-if="status === 'cancelled'"
    class="glyph-cancelled"
    :width="size"
    :height="size"
    viewBox="0 0 14 14"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="7" cy="7" r="6.4" stroke="currentColor" stroke-width="1.2" />
    <path d="M5 5l4 4M9 5l-4 4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
  </svg>
  <svg
    v-else
    class="glyph-pending"
    :width="size"
    :height="size"
    viewBox="0 0 14 14"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="7" cy="7" r="6.4" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 2.4" />
  </svg>
</template>

<style scoped>
.glyph-done { color: var(--ok-status); }
.glyph-pending, .glyph-cancelled { color: var(--text-3); }
</style>
