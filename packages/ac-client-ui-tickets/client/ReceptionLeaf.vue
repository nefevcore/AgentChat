<!-- ReceptionLeaf.vue —— 前台树票叶（cr-1890）
     30px 单行叶（SessionList .ws-children .list-item 同配方，缩进 28px）：
     票根图标 · decision（单行省略，title 全文）· 等人中「待答」徽章 ·
     hover 动作（撤回 stop / 重试 retry / 多派活钻取角标）。点叶 = 钻会话：
     单派活直接打开；多派活由面板弹浮层列会话（本件只上抛 activate + 触发器）。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { BusyRing, Icon, IconAction } from '@agentchat/webui-kit';
import { canRetry, canStop, dispatchesOf, isWaiting, relativeAge, statusLabel, type WireTicket } from './ticketsApi.ts';

const props = defineProps<{
  ticket: WireTicket;
  /** 该票任一派活会话正被主区展示（activeSingleId 命中） */
  selected: boolean;
  busy: boolean;
  rpcPresent: boolean;
}>();

const emit = defineEmits<{
  stop: [ticket: WireTicket];
  retry: [ticket: WireTicket];
  /** 点叶（非动作区）：el = 触发器（多派活浮层锚） */
  activate: [ticket: WireTicket, el: HTMLElement];
}>();

const waiting = computed(() => isWaiting(props.ticket));
const dispatchCount = computed(() => dispatchesOf(props.ticket).length);
const multi = computed(() => dispatchCount.value > 1);
const stoppable = computed(() => canStop(props.ticket));
const retryable = computed(() => canRetry(props.ticket));
const cancelled = computed(() => props.ticket.status === 'cancelled');
/** 悬停全文：decision + 状态 / 执行者 / 时间 / 轮次（行内只留 decision） */
const fullTitle = computed(() => [
  props.ticket.decision || '（无任务描述）',
  [statusLabel(props.ticket.status) + (waiting.value ? '（等人中）' : ''), '第 ' + props.ticket.round + ' 轮', relativeAge(props.ticket.createdAt)].join(' · '),
].join('\n'));
</script>

<template>
  <button
    type="button"
    class="rc-leaf"
    :class="{ 'is-selected': selected, 'is-waiting': waiting, 'is-cancelled': cancelled }"
    :title="fullTitle"
    @click="emit('activate', ticket, $event.currentTarget as HTMLElement)"
  >
    <span class="rc-leaf-ic"><Icon name="ticket" :size="15" /></span>
    <span class="rc-leaf-name">{{ ticket.decision || '（无任务描述）' }}</span>
    <!-- cr-1892：不显示执行者名——worker 预设名（「创造模式」等）对票无信息量；多派活以会话数提示钻取 -->
    <span v-if="multi" class="rc-leaf-dim">{{ dispatchCount }} 条会话</span>
    <span v-if="waiting" class="ui-badge warn rc-leaf-wait">待答</span>
    <span class="rc-leaf-act" @click.stop>
      <BusyRing v-if="busy" :size="12" />
      <IconAction v-else-if="stoppable" icon="stop" label="撤回任务（作废派活 + 中断在飞 run）" @click="emit('stop', ticket)" />
      <IconAction v-else-if="retryable" icon="rotate-ccw" label="请判定者重试（续投或向用户说明）" @click="emit('retry', ticket)" />
      <Icon v-else-if="multi" name="corner-down-right" :size="13" class="rc-leaf-drill" />
    </span>
  </button>
</template>

<style scoped>
.rc-leaf {
  display: flex; align-items: center; gap: 8px;
  width: 100%; height: 30px;
  padding: 0 8px 0 28px;
  margin-bottom: var(--space-1);
  border: none; border-radius: var(--r-md);
  background: none; text-align: left;
  color: var(--text-1); cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out);
}
.rc-leaf:hover { background: var(--bg-hover); }
.rc-leaf.is-selected { background: var(--role-selected-bg); }
.rc-leaf.is-waiting { background: rgba(var(--warn-rgb), 0.06); }
.rc-leaf.is-waiting:hover { background: rgba(var(--warn-rgb), 0.1); }
.rc-leaf.is-waiting.is-selected { background: var(--role-selected-bg); }
.rc-leaf.is-waiting .rc-leaf-ic { color: var(--warn); }
.rc-leaf.is-cancelled .rc-leaf-name { color: var(--text-3); text-decoration: line-through; }

.rc-leaf-ic { display: flex; align-items: center; justify-content: center; color: var(--text-3); flex-shrink: 0; }
.rc-leaf-name {
  flex: 1; min-width: 0;
  font-size: var(--fs-md); font-weight: 500; line-height: 20px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.rc-leaf-dim { flex-shrink: 0; font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }
.rc-leaf-wait { font-size: 9.5px; padding: 2px 6px; }
.rc-leaf-act { display: none; align-items: center; justify-content: center; flex-shrink: 0; color: var(--text-3); }
.rc-leaf:hover .rc-leaf-act { display: flex; }
.rc-leaf-drill { display: block; }
@media (hover: none) { .rc-leaf-act { display: flex; } }
</style>
