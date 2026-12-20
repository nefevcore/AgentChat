<!-- InterveneContextChip.vue —— 输入上下文 chip（conversation:composer-hint，cr-1890）
     「发这句话意味着什么」按会话身份画（single 形态）：
       · reception · 运营者前台（channel:webui，cr-1898）→ 「运营者前台 · 直达判定者 · 派活进账」
         ——发言经入站链进判定会话，判定者 dispatch 即登记进任务账，结果回本会话
       · reception · IM 判定会话 → warn「介入 · 不经判定 · 不进账」（cr-1890——替 IM 用户查询 / 纠偏，
         不铸运营者的票；运营者自己的任务去运营者前台下达）
       · task（任务会话）→ 「→ tk-xxx · steer」+「作答 = 替用户答复」
     direct / group 形态不画（本件渲染空）。数据 = single.origin + ticketsStore。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@agentchat/webui-kit';
import { operatorNoteOf, sessionRoleOf } from 'ac-client-ui-conversation/client/api';
import type { ComposerHintOwnerData } from 'ac-client-ui-conversation/client/api';
import { ticketShortId, webuiChannelIdOf } from './ticketsApi.ts';
import { ticketsStore } from './ticketsStore.ts';

const props = defineProps<{ data?: ComposerHintOwnerData }>();

const store = ticketsStore();
const role = computed(() => (props.data?.form === 'single' ? sessionRoleOf(props.data.single?.origin) : 'user'));
const ticket = computed(() => (role.value === 'task' && props.data?.single?.id !== undefined ? store.ticketOf(props.data.single.id) : undefined));
const taskId = computed(() => (ticket.value !== undefined ? ticketShortId(ticket.value.ticketId) : ''));
/** 本判定会话是否运营者前台（channel:webui）：按注册表身份里的通道键判（agent:inbound-<channel>[:openid]） */
const webui = computed(() => {
  const snap = store.snapshot.value;
  const origin = props.data?.form === 'single' ? props.data.single?.origin : undefined;
  if (snap === null || origin === undefined || role.value !== 'reception') return false;
  const ch = webuiChannelIdOf(snap);
  return ch !== undefined && (origin === 'agent:inbound-' + ch || origin.startsWith('agent:inbound-' + ch + ':'));
});
</script>

<template>
  <template v-if="role === 'reception' && webui">
    <span class="ui-badge info rc-ctx" title="运营者前台（WebUI 通道的判定会话）：发言经入站链直达判定者，判定者 dispatch 即登记进任务账（票进前台树）；worker 收束后结束通知回本会话，结果写在这里">
      <Icon name="megaphone" :size="12" />
      运营者前台 · 直达判定者 · 派活进账
    </span>
  </template>
  <template v-else-if="role === 'reception'">
    <span class="ui-badge warn rc-ctx" title="对 IM 判定会话发言 = 运营者介入：不经 IM 判定、驱动一次判定 run、不进任务账（替 IM 用户查询 / 纠偏——运营者自己的任务请到运营者前台下达）">
      <Icon name="megaphone" :size="12" />
      介入 · {{ operatorNoteOf('reception') }} · 不进账
    </span>
  </template>
  <template v-else-if="role === 'task'">
    <span class="ui-badge rc-ctx" title="补充材料注入该任务（steer / queue）——不回前台、不记账">
      <Icon name="send" :size="12" />
      → {{ taskId || '任务' }} · steer
    </span>
    <span class="ui-badge rc-ctx" title="ask_questions 决策卡在此作答 = 替用户答复">作答 = 替用户答复</span>
  </template>
</template>

<style scoped>
.rc-ctx { gap: 4px; align-items: center; height: 24px; }
</style>
