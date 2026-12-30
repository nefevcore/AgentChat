<!-- InboundBubble.vue —— 入站消息卡（inject-card:view kind 'im-inbound'）
     IM 用户经通道发来的消息：三种用户侧气泡之二——同一右侧位，raised 底 +
     主色软描边；发送者行 `<通道图标> <平台名 / 昵称> · <openid 尾> · <时刻>`；
     气泡内 chip「入站 · msg <平台消息 id 尾>」。不折叠（入站原文即用户看到的
     事实，不是给模型的材料）；附件与 ContextInjectCard 同款图片面。
     数据面 = context 行 payload {channel, platform, openid, name?, platformMessageId?,
     direction}（读侧归一的旧形带 legacy + name，无平台名）。
     挂位 = 时间线独立位（注册 placement:'timeline'——buildTurns 以 system 空轮
     承载，TranscriptList 降级位直出；degraded 标记对本卡无意义，不显示）。 -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { Chip, Icon, formatRelativeTime } from '@agentchat/webui-kit';
import type { InjectCard } from 'ac-client-ui-conversation/client/api';
import { filePreviewUrl, isImageRef } from 'ac-client-ui-conversation/client/api';
import { openidTail } from './ticketsApi.ts';

interface InboundFaceWire {
  faceType?: number;
  faceId?: string;
  name?: string;
}
interface InboundPayload {
  channel?: string;
  platform?: string;
  openid?: string;
  name?: string;
  platformMessageId?: string;
  direction?: string;
  legacy?: boolean;
  /** 结构化表情（入站边界解析；与正文 [表情:名称] 占位并存） */
  faces?: InboundFaceWire[];
  /** 原始未规范化 content（审计回溯） */
  rawContent?: string;
}

/** QQ 经典表情 faceId → Unicode emoji（零外链；未知 faceId 走名称映射/原样文本兜底） */
const FACE_ID_EMOJI: Record<string, string | undefined> = {
  '0': '😮', '1': '😕', '2': '😍', '3': '😶', '4': '😏', '5': '😭', '6': '😳',
  '7': '🤐', '8': '😴', '9': '😭', '10': '😅', '11': '😡', '12': '😜', '13': '😁',
  '14': '😊', '15': '😔', '16': '😎', '18': '🥰', '20': '🤭', '23': '🙄', '26': '😅',
  '32': '❓', '33': '😫', '34': '😝', '36': '😨', '37': '😰', '38': '😄', '39': '🤭',
  '49': '😓', '63': '😕', '64': '😭', '66': '❤️', '67': '💔', '74': '☀️', '75': '🌙',
  '76': '👍', '77': '👎', '78': '🤝', '79': '✌️', '85': '😘', '96': '👏', '172': '🤗',
  '173': '👍', '175': '😂', '179': '🤒', '193': '🌹', '196': '❤️', '264': '😳',
};
/** 表情名 → Unicode emoji（无 faceId 或旧记录按名称兜底） */
const FACE_NAME_EMOJI: Record<string, string | undefined> = {
  疑问: '❓', 笔芯: '❤️', 笑哭: '😂', 摆烂: '🫠', 捂脸: '🤦', 害羞: '😳',
  微笑: '😊', 呲牙: '😁', 流泪: '😭', 赞: '👍', 爱心: '❤️',
};

interface BubbleSegment {
  text?: string;
  emoji?: string;
  label?: string;
}

/** 正文 [表情:…] 占位 → 与 faces[] 同序配对；无名/无 id 的 token 解析回名称 */
function faceOfToken(token: string): InboundFaceWire | undefined {
  const inner = token.slice('[表情:'.length, -1);
  if (inner.startsWith('faceType=')) return { faceType: Number(inner.slice('faceType='.length)) || undefined };
  return inner !== '' ? { name: inner } : undefined;
}
function emojiOfFace(face: InboundFaceWire | undefined): string | undefined {
  if (face === undefined) return undefined;
  if (face.faceId !== undefined && face.faceId !== '' && FACE_ID_EMOJI[face.faceId] !== undefined) return FACE_ID_EMOJI[face.faceId];
  if (face.name !== undefined && FACE_NAME_EMOJI[face.name] !== undefined) return FACE_NAME_EMOJI[face.name];
  return undefined;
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
/** 入站气泡分段：文本段 + 表情段（已知 faceId/名称渲染 emoji，未知回退原 [表情:名称] 文本） */
const segments = computed<BubbleSegment[]>(() => {
  const text = content.value;
  if (text === '') return [];
  const faces = payload.value.faces ?? [];
  const out: BubbleSegment[] = [];
  const re = /\[表情:[^\]]+\]/g;
  let last = 0;
  let faceIdx = 0;
  for (;;) {
    const m = re.exec(text);
    if (m === null) break;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    const token = m[0];
    const wire: InboundFaceWire | undefined = faceIdx < faces.length ? faces[faceIdx] : undefined;
    const face: InboundFaceWire | undefined = wire ?? faceOfToken(token);
    faceIdx += 1;
    const emoji = emojiOfFace(face);
    if (emoji !== undefined) out.push({ emoji, label: face?.name ?? token });
    else out.push({ text: token });
    last = m.index + token.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
});

// 附件（同款图片面：图片直接渲染缩略图，失败回退 chip；非图片 chip）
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
      <div v-if="segments.length > 0" class="inb-body">
        <template v-for="(seg, i) in segments" :key="i">
          <span v-if="seg.emoji" class="inb-emoji" :title="seg.label">{{ seg.emoji }}</span>
          <template v-else>{{ seg.text }}</template>
        </template>
      </div>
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
.inb-emoji { font-size: 16px; line-height: 1; vertical-align: -2px; }
.inb-files { display: flex; flex-wrap: wrap; gap: 4px; }
.inb-files:not(:last-child) { margin-bottom: 6px; }
.inb-file-image { display: inline-flex; cursor: pointer; border-radius: var(--r-sm); }
.inb-thumb {
  display: block; width: 132px; height: 88px; object-fit: cover;
  border-radius: var(--r-sm); border: 1px solid var(--line); background: var(--bg-surface);
}
.inb-file-image:hover .inb-thumb { border-color: var(--primary); }
</style>