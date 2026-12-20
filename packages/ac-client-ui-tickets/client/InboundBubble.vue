<!-- InboundBubble.vue —— 入站消息卡（inject-card:view kind 'im-inbound'，cr-1890）
     IM 用户经通道发来的消息：三种用户侧气泡之二——同一右侧位，raised 底 +
     主色软描边；发送者行 `<通道图标> <平台名 / 昵称> · <openid 尾> · <时刻>`；
     气泡内 chip「入站 · msg <平台消息 id 尾>」。不折叠（入站原文即用户看到的
     事实，不是给模型的材料）；附件与 ContextInjectCard 同款图片面。
     数据面 = context 行 payload {channel, platform, openid, name?, platformMessageId?,
     direction}（cr-1447 现行形；cr-1890 读侧归一的旧形带 legacy + name，无平台名）。
     挂位 = 时间线独立位（注册 placement:'timeline'——buildTurns 以 system 空轮
     承载，TranscriptList 降级位直出；degraded 标记对本卡无意义，不显示）。 -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { Chip, Icon, formatRelativeTime } from '@agentchat/webui-kit';
import type { InjectCard } from 'ac-client-ui-conversation/client/api';
import { filePreviewUrl, isImageRef } from 'ac-client-ui-conversation/client/api';
import { openidTail } from './ticketsApi.ts';

interface InboundPayload {
  channel?: string;
  platform?: string;
  openid?: string;
  name?: string;
  platformMessageId?: string;
  direction?: string;
  legacy?: boolean;
}

const props = defineProps<{
  card: InjectCard;
  /** 独立降级位标记（宿主挂位传 true——本卡恒独立位，不显示「独立上下文」） */
  degraded?: boolean;
}>();

const emit = defineEmits<{ previewFile: [filePath: string] }>();

const payload = computed(() => (props.card.payload ?? {}) as unknown as InboundPayload);
/** 发送者名：昵称 > 平台名 > 通道 id（旧形无平台名——昵称自正文前缀解析） */
const sender = computed(() => payload.value.name ?? payload.value.platform ?? payload.value.channel ?? 'IM');
const openid = computed(() => (payload.value.openid !== undefined && payload.value.openid !== '' ? openidTail(payload.value.openid) : ''));
const msgTail = computed(() => {
  const id = payload.value.platformMessageId;
  return id !== undefined && id !== '' ? (id.length > 6 ? '…' + id.slice(-4) : id) : '';
});
const timeText = computed(() => (props.card.ts !== undefined ? formatRelativeTime(props.card.ts) : ''));
const content = computed(() => props.card.content ?? '');

// 附件（cr-1581 同款图片面：图片直接渲染缩略图，失败回退 chip；非图片 chip）
const thumbFailed = ref(new Set<number>());
const images = computed(() => (props.card.files ?? []).map((f, i) => ({ f, i })).filter(({ f }) => isImageRef(f.text, f.filename)));
const others = computed(() => (props.card.files ?? []).filter((f) => !isImageRef(f.text, f.filename)));
function onThumbError(i: number): void {
  thumbFailed.value.add(i);
  thumbFailed.value = new Set(thumbFailed.value);
}
</script>

<template>
  <div class="inb-turn">
    <div class="inb-from">
      <Icon name="message-circle" :size="11" />
      <span>{{ sender }}<template v-if="openid"> · {{ openid }}</template><template v-if="timeText"> · {{ timeText }}</template></span>
    </div>
    <div class="inb-bubble">
      <div class="inb-chip">
        <Icon name="inbox" :size="11" />
        <span>入站<template v-if="msgTail"> · msg {{ msgTail }}</template><template v-if="payload.legacy"> · 旧形</template></span>
      </div>
      <div v-if="images.length > 0 || others.length > 0" class="inb-files">
        <template v-for="{ f, i } in images" :key="i">
          <div v-if="!thumbFailed.has(i) && f.text" class="inb-file-image" :title="f.filename || f.text" @click="emit('previewFile', f.text)">
            <img class="inb-thumb" :src="filePreviewUrl(f.text)" :alt="f.filename" @error="onThumbError(i)" />
          </div>
          <Chip v-else dim icon="paperclip" :title="f.text || f.filename">{{ f.filename }}</Chip>
        </template>
        <Chip v-for="f in others" :key="f.text" dim icon="paperclip" :title="f.text || f.filename">{{ f.filename }}</Chip>
      </div>
      <div v-if="content" class="inb-body">{{ content }}</div>
    </div>
  </div>
</template>

<style scoped>
/* 同一右侧位（用户侧）：右对齐 + 与用户轮同宽上限 */
.inb-turn {
  display: flex; flex-direction: column; align-items: flex-end; gap: 2px;
  max-width: 70%; margin-left: auto; min-width: 0;
  padding: var(--space-1) 0;
}
.inb-from {
  display: flex; align-items: center; gap: 5px;
  padding: 0 4px; font-size: 11px; line-height: 1.4; color: var(--text-3);
  min-width: 0;
}
.inb-from span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inb-bubble {
  background: var(--bg-raised);
  border: 1px solid var(--primary-border-soft);
  border-radius: var(--r-lg);
  padding: 12px 16px;
  box-shadow: var(--elev-hairline);
  font-size: 14px; line-height: 1.5; color: var(--text-1);
  min-width: 0; max-width: 100%; overflow: hidden;
}
.inb-chip {
  display: flex; align-items: center; gap: 4px;
  margin-bottom: 6px;
  font-family: var(--font-mono); font-size: 10.5px; line-height: 1; color: var(--text-3);
}
.inb-body { display: block; white-space: pre-wrap; word-break: break-word; }
.inb-files { display: flex; flex-wrap: wrap; gap: 4px; }
.inb-files:not(:last-child) { margin-bottom: 6px; }
.inb-file-image { display: inline-flex; cursor: pointer; border-radius: var(--r-sm); }
.inb-thumb {
  display: block; width: 132px; height: 88px; object-fit: cover;
  border-radius: var(--r-sm); border: 1px solid var(--line); background: var(--bg-surface);
}
.inb-file-image:hover .inb-thumb { border-color: var(--primary); }
</style>