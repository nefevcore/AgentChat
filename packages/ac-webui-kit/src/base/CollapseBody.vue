<!-- ============================================================
  webui-kit/src/base/CollapseBody.vue —— 折叠行展开体（左竖线体单源，cr-1985）
  会话流折叠卡展开体的共用形态：margin-left 7 / border-left 1px --line /
  padding-left 14（对齐 label 行 14px 图标位中心）——CardFrame /
  ToolMessage / AssistantMessage 思考体 / TurnDisplayItem 链体四处收口。
  只管竖线体形态：显隐（v-show / v-if）、限高与滚动跟随全归消费方
  （class 透传到根；滚动容器需要元素时经 expose 的 el 取）。
  ============================================================ -->
<script setup lang="ts">
import { ref } from 'vue';

const el = ref<HTMLElement | null>(null);
defineExpose({ el });
</script>

<template>
  <div ref="el" class="cb"><slot /></div>
</template>

<style scoped>
.cb { margin-left: 7px; border-left: 1px solid var(--line); padding-left: 14px; min-width: 0; }
</style>
