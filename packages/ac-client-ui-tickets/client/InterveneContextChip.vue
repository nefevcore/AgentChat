<!-- InterveneContextChip.vue —— 输入上下文 chip（conversation:composer-hint，cr-1890）
     「发这句话意味着什么」按会话身份画（single 形态）：
       · reception · webui 通道在场（cr-1899：不再按 origin 的通道键判——判定会话全局一条，
         发言是否经入站链进账看 webui 通道是否配置）→ info「直达判定者 · 派活进账」
         ——发言经入站链进判定会话，判定者 dispatch 即登记进任务账，结果回本会话
       · reception · webui 通道缺席 → warn「介入 · 不经判定 · 不进账」（cr-1890——替 IM 用户
         查询 / 纠偏，不铸运营者的票；要进账请配置 webui 通道）
       · task（任务会话）→ 「→ <票短 id> · steer」+「作答 = 替用户答复」（cr-1979：票经
         store.ticketOf 两账并查——inbound 票 ∪ lead 票派活会话同文案，D-9）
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
const webui = computed(() => role.value === 'reception' && webuiChannelIdOf(store.snapshot.value ?? { channels: [] }) !== undefined);
</script>

<template>
  <template v-if="webui">
    <span class="ui-badge info rc-ctx" title="WebUI 运营者通道在场：发言经入站链直达判定者，判定者 dispatch 即登记进任务账（票进前台树）；worker 收束后结束通知回本会话，结果写在这里">
      <Icon name="megaphone" :size="12" />
      直达判定者 · 派活进账
    </span>
  </template>
  <template v-else-if="role === 'reception'">
    <span class="ui-badge warn rc-ctx" title="对判定会话发言 = 运营者介入：不经 IM 判定、驱动一次判定 run、不进任务账（替 IM 用户查询 / 纠偏——要让自己的任务进账，请配置 webui 运营者通道）">
      <Icon name="megaphone" :size="12" />
      介入 · {{ operatorNoteOf('reception') }} · 不进账
    </span>
  </template>
  <template v-else-if="role === 'task'">
    <span class="ui-badge rc-ctx" title="补充材料注入该任务（steer / queue）——不回前台、不新铸票">
      <Icon name="send" :size="12" />
      → {{ taskId || '任务' }} · steer
    </span>
    <span class="ui-badge rc-ctx" title="ask_questions 决策卡在此作答 = 替用户答复">作答 = 替用户答复</span>
  </template>
</template>

<style scoped>
.rc-ctx { gap: 4px; align-items: center; height: 24px; }
</style>
