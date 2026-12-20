<!-- DrillMenu.vue —— 多派活票的钻取浮层（cr-1890）
     Teleport + fixed（useAnchoredMenu 定位：右缘对齐夹紧视口 / 两向显式 /
     滚动跟随）；条目 = 该票的派活会话（同会话多轮去重）：状态点（在飞 primary /
     ok 绿 / failed 红）· 会话标题（面板经 singles 域 titleOf 解析；未装载回落
     「会话 <id 尾>」）· 结局 · 轮次。点条目 = 打开该会话。
     cr-1892：主标签不再用执行者名——同票多派活常是同一 worker（预设名无区分度）。 -->
<script setup lang="ts">
import { Icon } from '@agentchat/webui-kit';
import type { CSSProperties } from 'vue';
import { convTail, dispatchStateLabel, dispatchesOf, ticketShortId, type WireTicket } from './ticketsApi.ts';

defineProps<{
  ticket: WireTicket;
  style: CSSProperties;
  /** 会话 id → 会话标题（面板经 singles 域 titleOf 解析；缺席 = 未装载，模板回落 id 尾） */
  labelOf: (conversationId: string) => string | undefined;
}>();

const emit = defineEmits<{ pick: [conversationId: string]; close: [] }>();

function dotOf(outcome: string | undefined): string {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'failed') return 'err';
  if (outcome === 'cancelled') return 'dim';
  return '';
}
</script>

<template>
  <Teleport to="body">
    <div class="ui-dd-menu rc-drill" :style="style" role="menu" @click.stop>
      <div class="rc-drill-head">
        <span class="rc-drill-title">{{ ticket.decision }}</span>
        <span class="rc-drill-meta">{{ ticketShortId(ticket.ticketId) }} · 第 {{ ticket.round }} 轮</span>
      </div>
      <button
        v-for="it in dispatchesOf(ticket)"
        :key="it.conversationId"
        type="button"
        class="ui-dd-opt rc-drill-item"
        role="menuitem"
        :title="labelOf(it.conversationId) ?? '会话 ' + convTail(it.conversationId)"
        @click="emit('pick', it.conversationId)"
      >
        <span class="rc-drill-dot" :class="dotOf(it.outcome)" aria-hidden="true" />
        <span class="rc-drill-name">{{ labelOf(it.conversationId) ?? '会话 ' + convTail(it.conversationId) }}</span>
        <span class="rc-drill-sub">{{ dispatchStateLabel(it.outcome) }} · 第 {{ it.round }} 轮</span>
        <Icon name="corner-down-right" :size="12" class="rc-drill-go" />
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.rc-drill { min-width: 220px; padding: 4px; }
.rc-drill-head {
  display: flex; flex-direction: column; gap: 1px;
  padding: 6px 8px 6px;
}
.rc-drill-title {
  font-size: var(--fs-sm); font-weight: 600; color: var(--text-1);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.rc-drill-meta { font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); }
.rc-drill-item { height: 28px; gap: 8px; font-size: var(--fs-sm); }
.rc-drill-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--primary); flex-shrink: 0; }
.rc-drill-dot.ok { background: var(--ok-status); }
.rc-drill-dot.err { background: var(--err-status); }
.rc-drill-dot.dim { background: var(--text-3); }
.rc-drill-name { color: var(--text-1); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-drill-sub { margin-left: auto; font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }
.rc-drill-go { color: var(--text-3); flex-shrink: 0; }
</style>
