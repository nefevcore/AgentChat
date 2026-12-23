<!-- ReceptionBuckets.vue —— 前台树桶块（cr-1979 自 ReceptionPanel 抽出：通道根与 lead 组共用）
     桶头（等人中 warn 标签 / 进行中 / 待续投 / 已收束）+ 桶内票叶（ReceptionLeaf）。
     桶开合 = 本件局部态（不持久化）：首次有桶时按桶缺省态种一次（已收束缺省折叠），
     此后用户开合不被顶回。readonly = lead 票形态：叶不画 stop / retry（撤回权在
     lead Agent 的 stop_subagent，面板无对应 RPC——裁决 D-5）；nested = 整体缩进一级
     （lead 组在「Agent 任务」根下）。 -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { Icon } from '@agentchat/webui-kit';
import { BUCKET_LABEL, bucketDefaultOpen, type TicketAccount, type TicketBuckets, type TicketBucket, type WireTicket } from './ticketsApi.ts';
import ReceptionLeaf from './ReceptionLeaf.vue';

const props = defineProps<{
  buckets: TicketBuckets[];
  /** 叶只读（lead 票）：不画 stop / retry */
  readonly?: boolean;
  /** 叶的等人口径所属账（透传叶；lead 组传 'lead'——cr-1979 验收 M-1） */
  account?: TicketAccount;
  /** 嵌套一层（lead 组在「Agent 任务」根下） */
  nested?: boolean;
  /** 主区正展示的会话 id（叶选中态） */
  activeId: string | null;
  busyId: string | null;
  rpcPresent: boolean;
}>();

const emit = defineEmits<{
  activate: [ticket: WireTicket, el: HTMLElement];
  stop: [ticket: WireTicket];
  retry: [ticket: WireTicket];
}>();

const collapsed = ref(new Set<TicketBucket>());
function toggle(bucket: TicketBucket): void {
  const next = new Set(collapsed.value);
  if (next.has(bucket)) next.delete(bucket); else next.add(bucket);
  collapsed.value = next;
}
function isOpen(bucket: TicketBucket): boolean {
  return !collapsed.value.has(bucket);
}
// 已收束桶缺省折叠：首次有桶时按桶缺省态种一次（此后用户开合不被顶回）
let seeded = false;
watch(() => props.buckets, (list) => {
  if (seeded || list.length === 0) return;
  const next = new Set(collapsed.value);
  for (const b of list) if (!bucketDefaultOpen(b.bucket)) next.add(b.bucket);
  collapsed.value = next;
  seeded = true;
}, { immediate: true });

function selected(t: WireTicket): boolean {
  return props.activeId !== null && t.dispatches.some((d) => d.conversationId === props.activeId);
}
</script>

<template>
  <div class="rc-children" :class="{ 'is-nested': nested }">
    <template v-for="b in buckets" :key="b.bucket">
      <button
        type="button"
        class="rc-bucket"
        :class="{ 'is-warn': b.bucket === 'waiting' }"
        :aria-expanded="isOpen(b.bucket)"
        @click="toggle(b.bucket)"
      >
        <span class="rc-chevron" :class="{ open: isOpen(b.bucket) }"><Icon name="chevron-down" :size="14" /></span>
        <span class="rc-bucket-label">{{ BUCKET_LABEL[b.bucket] }}</span>
        <span class="rc-bucket-count">{{ b.tickets.length }}</span>
      </button>
      <template v-if="isOpen(b.bucket)">
        <ReceptionLeaf
          v-for="t in b.tickets"
          :key="t.ticketId"
          :ticket="t"
          :selected="selected(t)"
          :busy="busyId === t.ticketId"
          :rpc-present="rpcPresent"
          :readonly="readonly"
          :account="account"
          @activate="(tk, el) => emit('activate', tk, el)"
          @stop="(tk) => emit('stop', tk)"
          @retry="(tk) => emit('retry', tk)"
        />
      </template>
    </template>
  </div>
</template>

<style scoped>
.rc-children.is-nested { padding-left: var(--space-3); }

/* 桶头：SessionList .bucket-head 同配方 */
.rc-bucket {
  display: flex; align-items: center; gap: 6px;
  height: 24px; width: 100%; margin: 2px 0 var(--space-1);
  padding: 0 8px 0 16px;
  border: none; border-radius: var(--r-sm); background: none;
  color: var(--text-3); font-size: 11.5px; font-weight: 600; letter-spacing: 0.3px;
  cursor: pointer; user-select: none;
  transition: color var(--dur-fast), background var(--dur-fast);
}
.rc-bucket:hover { background: var(--bg-hover); color: var(--primary); }
.rc-bucket.is-warn { color: var(--warn); }
.rc-chevron { display: flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--text-3); transition: transform var(--dur-fast) var(--ease-out); transform: rotate(-90deg); }
.rc-chevron.open { transform: rotate(0deg); }
.rc-bucket-label { flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-bucket-count { flex-shrink: 0; min-width: 18px; padding: 0 6px; line-height: 16px; border-radius: var(--r-full); font-size: 10.5px; font-weight: 500; color: var(--text-3); background: var(--bg-inset); font-family: var(--font-mono); }
</style>
