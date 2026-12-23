<!-- AttachmentThumb.vue —— 消息 / 注入卡附件缩略图单源（cr-1985）
  图片附件：132×88 缩略图（点击预览大图，文件名退 title 提示），加载失败回退
  文件 chip；非图片附件直接 chip（kit Chip dim）。此前 UserMessage /
  ContextInjectCard 各存一份同款样式与 thumbFailed 回退逻辑，本件并源。
  直链 URL 由消费方算（UserMessage 无会话上下文 / ContextInjectCard 带
  agentId·conversationId 基准，见 media.ts filePreviewUrl）。 -->
<script setup lang="ts">
import { ref } from 'vue';
import { Chip } from '@agentchat/webui-kit';

withDefaults(defineProps<{
  /** 是否按图片渲染（非图片直接走 chip） */
  image?: boolean;
  /** 缩略图直链（缺席 = 无图可显，走 chip） */
  src?: string;
  filename?: string;
  /** 文件引用（chip 的 title） */
  text?: string;
}>(), { image: false, src: '', filename: '', text: '' });

const emit = defineEmits<{
  /** 点击缩略图 / chip → 预览 */
  preview: [];
}>();

/** 加载失败回退 chip（每实例自持——随 v-for key 复位） */
const failed = ref(false);
</script>

<template>
  <div
    v-if="image && src && !failed"
    class="att-thumb"
    :title="filename || text"
    @click="emit('preview')"
  >
    <img class="att-thumb-img" :src="src" :alt="filename" @error="failed = true" />
  </div>
  <Chip v-else dim icon="paperclip" :title="text || filename" @click="emit('preview')">
    <slot>{{ filename }}</slot>
  </Chip>
</template>

<style scoped>
/* 图片附件形态特异保留（kit Chip 只承载文本附件——图片点击预览大图）；取本源令牌 */
.att-thumb { display: inline-flex; cursor: pointer; border-radius: var(--r-sm); }
.att-thumb-img {
  display: block;
  width: 132px;
  height: 88px;
  object-fit: cover;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-surface);
}
.att-thumb:hover .att-thumb-img { border-color: var(--primary); }
</style>
