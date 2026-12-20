<!-- SpeakerChip.vue —— 会话身份徽章（conversation:header-widget order 5，cr-1890）
     single 形态按注册表身份（single.origin → sessionRoleOf）画：
       · reception（前台判定会话）→ 「前台」chip + 通道 · 共享前台 / openid 尾
       · task（任务会话）→ 票短 id chip + 票状态徽章（等人中 warn——与左栏树同步）
     票 / 通道信息来自 ticketsStore 常驻快照（无数据 = 只画身份 chip）。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@agentchat/webui-kit';
import { sessionRoleOf } from 'ac-client-ui-conversation/client/api';
import type { ComposerHintOwnerData } from 'ac-client-ui-conversation/client/api';
import { isWaiting, statusLabel, ticketShortId, webuiChannelIdOf } from './ticketsApi.ts';
import { ticketsStore } from './ticketsStore.ts';

const props = defineProps<{ data?: { form?: string; single?: { origin?: string; id?: string } | null } }>();

const store = ticketsStore();
const role = computed(() => (props.data?.form === 'single' ? sessionRoleOf(props.data.single?.origin) : 'user'));
const singleId = computed(() => props.data?.single?.id);
const ticket = computed(() => (role.value === 'task' && singleId.value !== undefined ? store.ticketOf(singleId.value) : undefined));
const reception = computed(() => (role.value === 'reception' && singleId.value !== undefined ? store.receptionOf(singleId.value) : undefined));
const channelLabel = computed(() => {
  const r = reception.value;
  if (r === undefined) return '';
  // 运营者前台（channel:webui，cr-1898）：根名统一，不写通道 id
  if (r.channel === webuiChannelIdOf({ channels: store.snapshot.value?.channels ?? [] })) return '运营者前台';
  return r.openid !== undefined ? r.channel + ' · ' + r.openid.slice(-6) : r.channel + ' · 共享前台';
});
</script>

<template>
  <span v-if="role === 'reception'" class="ui-badge info rc-speaker" :title="'前台判定会话' + (channelLabel ? ' · ' + channelLabel : '')">
    <Icon name="bell" :size="11" />
    前台
    <span v-if="channelLabel" class="rc-speaker-sub">{{ channelLabel }}</span>
  </span>
  <span v-else-if="role === 'task' && ticket" class="rc-speaker-group" :title="'任务会话 · 票 ' + ticket.ticketId + ' · ' + (ticket.decision || '')">
    <span class="ui-badge rc-speaker-id">{{ ticketShortId(ticket.ticketId) }}</span>
    <span class="ui-badge" :class="isWaiting(ticket) ? 'warn' : 'dim'">{{ isWaiting(ticket) ? '等人中' : statusLabel(ticket.status) }}</span>
  </span>
  <span v-else-if="role === 'task'" class="ui-badge dim rc-speaker" title="任务会话（Agent 开立）">
    <Icon name="ticket" :size="11" />
    任务
  </span>
</template>

<style scoped>
.rc-speaker { gap: 4px; align-items: center; flex-shrink: 0; }
.rc-speaker-sub { opacity: 0.8; }
.rc-speaker-group { display: inline-flex; gap: 4px; flex-shrink: 0; align-items: center; }
.rc-speaker-id { font-family: var(--font-mono); }
</style>