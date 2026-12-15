<script setup lang="ts">
// ============================================================
// client/BaseHead.vue —— 基座视图共用页头（cr-1743）
// 一行节头 = 图标 + 节名 + 来源文件 mono 标 + 一句说明（cr-1716 节头刻度：
// 节名 --fs-xl / 600、说明 --fs-sm / text-3），右侧 actions 插槽。
// 装配模型的长说明不再常驻横幅（cr-1682 四视图各写一段，首行内容被挤到
// 视口底部）——收进 ⓘ 折叠：默认收起零占位，展开态复用 .ba-banner。
// ============================================================
import { ref, useSlots } from 'vue';
import { Icon, IconAction } from '@agentchat/webui-kit';

defineProps<{ icon: string; title: string; file?: string }>();
const slots = useSlots();
const helpOpen = ref(false);
</script>

<template>
  <div class="ba-head">
    <Icon class="ba-head-ic" :name="icon" :size="16" />
    <div class="ba-head-title">
      <h3><slot name="title">{{ title }}<span v-if="file" class="ba-row-id">{{ file }}</span></slot></h3>
      <div v-if="slots.sub" class="ba-sub"><slot name="sub" /></div>
    </div>
    <div class="ba-spacer"></div>
    <slot name="actions" />
    <IconAction v-if="slots.help" icon="info" :label="helpOpen ? '收起说明' : '查看说明'" @click="helpOpen = !helpOpen" />
  </div>
  <div v-if="helpOpen && slots.help" class="ba-banner ba-help">
    <Icon name="info" :size="14" />
    <div><slot name="help" /></div>
  </div>
</template>
