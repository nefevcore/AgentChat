<script setup lang="ts">
// ============================================================
// client/TicketRow.vue —— 任务票单行（注意力面板）
//
// 展示：decision（一句话任务描述，单行省略 + title 全文）· 五态徽章 ·
// 轮次 · scope（通道 · openid 尾）· 线程键 · 看护介入 · 派活摘要 ·
// 等人/不可续投标注。控面：停止（行内二次确认，撤回不可撤销）/
// 重试（请判定者续投）。
// ============================================================
import { computed, ref } from 'vue';
import { Button } from '@agentchat/webui-kit';
import {
  canRetry, canStop, dispatchStateLabel, inflightCount, isChainPending, isWaiting,
  openidTail, relativeAge, statusBadgeTone, statusLabel,
  type WireTicket,
} from './ticketsApi.ts';

const props = defineProps<{
  ticket: WireTicket;
  busy: boolean;
  rpcPresent: boolean;
}>();

const emit = defineEmits<{
  stop: [ticket: WireTicket];
  retry: [ticket: WireTicket];
}>();

const waiting = computed(() => isWaiting(props.ticket));
const chainPending = computed(() => isChainPending(props.ticket));
const inflight = computed(() => inflightCount(props.ticket));
const label = computed(() => statusLabel(props.ticket.status));
const tone = computed(() => statusBadgeTone(props.ticket.status));
const age = computed(() => relativeAge(props.ticket.createdAt));
const stoppable = computed(() => canStop(props.ticket));
const retryable = computed(() => canRetry(props.ticket));
// 最近 4 条派活摘要（旧条目折叠为省略号——诊断不追求全量）
const recent = computed(() => props.ticket.dispatches.slice(-4));
const hidden = computed(() => Math.max(0, props.ticket.dispatches.length - recent.value.length));

// 行内二次确认（撤回不可撤销；不引额外弹层依赖）
const confirming = ref(false);

function emitStop(): void {
  confirming.value = false;
  emit('stop', props.ticket);
}
</script>

<template>
  <div class="ui-row tk-row" :class="{ 'is-waiting': waiting, 'is-cancelled': ticket.status === 'cancelled' }">
    <div class="tk-main">
      <div class="tk-decision" :title="ticket.decision">{{ ticket.decision || '（无任务描述）' }}</div>
      <div class="tk-meta">
        <span class="ui-badge" :class="tone">{{ label }}</span>
        <span v-if="waiting" class="ui-badge warn">等人中</span>
        <span v-if="chainPending" class="ui-badge dim">不可续投</span>
        <span class="tk-meta-item">第 {{ ticket.round }} 轮</span>
        <span class="tk-meta-item" :title="ticket.scope.openid">{{ ticket.scope.channel }} · {{ openidTail(ticket.scope.openid) }}</span>
        <span v-if="ticket.thread" class="tk-meta-item" :title="ticket.thread">线程 {{ ticket.thread }}</span>
        <span v-if="ticket.interventions.length > 0" class="ui-badge info">看护介入 {{ ticket.interventions.length }} 次</span>
        <span class="tk-meta-item">{{ age }}</span>
      </div>
      <div v-if="ticket.dispatches.length > 0" class="tk-line">
        派活 {{ ticket.dispatches.length }}<template v-if="inflight > 0">（在飞 {{ inflight }}）</template>：
        <span v-for="(d, i) in recent" :key="d.requestId">{{ i > 0 ? ' · ' : '' }}{{ openidTail(d.conversationId) }} {{ dispatchStateLabel(d.outcome) }}</span>
        <span v-if="hidden > 0"> · …另有 {{ hidden }} 条</span>
      </div>
      <div v-if="waiting" class="tk-line tk-wait">
        等人：{{ ticket.blockers.length }} 项交互待答复（用户回应后自动解除）
      </div>
    </div>
    <div class="tk-actions">
      <template v-if="busy">
        <span class="tk-idle">处理中…</span>
      </template>
      <template v-else-if="confirming && stoppable">
        <Button variant="danger" size="sm" :disabled="!rpcPresent" @click="emitStop">确认撤回</Button>
        <Button variant="ghost" size="sm" @click="confirming = false">取消</Button>
      </template>
      <template v-else>
        <Button v-if="stoppable" variant="danger" size="sm" :disabled="!rpcPresent" title="撤回任务：未起派活作废，在飞 run 尽力中断" @click="confirming = true">停止</Button>
        <Button v-if="retryable" variant="ghost" size="sm" :disabled="!rpcPresent" title="请判定者续投该任务" @click="emit('retry', ticket)">重试</Button>
        <span v-if="!stoppable && !retryable" class="tk-idle">{{ ticket.status === 'working' ? '执行中' : '' }}</span>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tk-row { align-items: flex-start; }
.tk-row.is-waiting { background: rgba(var(--warn-rgb), 0.06); }
.tk-row.is-waiting:hover { background: rgba(var(--warn-rgb), 0.1); }
.tk-row.is-cancelled .tk-decision { color: var(--text-3); text-decoration: line-through; }
.tk-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.tk-decision {
  font-size: var(--fs-md); color: var(--text-1); font-weight: 500;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tk-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.tk-meta-item { font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }
.tk-line { font-size: var(--fs-2xs); color: var(--text-3); line-height: 1.5; }
.tk-wait { color: var(--warn); }
.tk-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.tk-idle { font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }
</style>
