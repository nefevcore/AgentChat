<script setup lang="ts">
// ============================================================
// client/TicketsPanel.vue —— 任务账注意力面板（cr-1605 任务账 B5）
//
// 「人的注意力是上限——等人是一等事实，置顶可见」（superagent-architecture
// §1.1）：本面板按 scope 列票，等人中（blockers 非空）单独置顶成段，其余
// 新→旧；行内展示 decision / 五态 / 轮次 / 等人中 / 不可续投 / 看护介入；
// stop / retry 调 inbound/tickets 同一 RPC 控面。
//
// 数据刷新：挂载即拉 + 15s 轮询（仅面板可见时）+ 回到前台补拉；控件动作
// 后重拉。RPC 失败或账停用 → 空态降级（不报错）。
// ============================================================
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, FeedbackNotice } from '@agentchat/webui-kit';
import TicketRow from './TicketRow.vue';
import {
  channelsOf, fetchTickets, isWaiting, retryTicket, sortTickets, stopTicket,
  type WireTicket,
} from './ticketsApi.ts';

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;

const tickets = ref<WireTicket[]>([]);
const disabled = ref(false);
const omitted = ref(0);
/** 首拉完成前不闪空态 */
const loaded = ref(false);
/** RPC 面不可用（通道行未装载 / 未注册） */
const unavailable = ref(false);
const refreshing = ref(false);
/** 通道过滤器（'' = 全部；按 scope.channel 收窄） */
const channel = ref('');
/** 控面在途的票（行按钮态） */
const busyId = ref<string | null>(null);
const notice = ref<{ text: string; tone: 'info' | 'ok' | 'error' } | null>(null);

const channels = computed(() => channelsOf(tickets.value));
const scoped = computed(() => channel.value === ''
  ? tickets.value
  : tickets.value.filter((t) => t.scope.channel === channel.value));
const waiting = computed(() => sortTickets(scoped.value.filter(isWaiting)));
const others = computed(() => sortTickets(scoped.value.filter((t) => !isWaiting(t))));
const waitingCount = computed(() => tickets.value.filter(isWaiting).length);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let disposed = false;

/** 就地反馈（FeedbackNotice 单源；下一次动作覆写，刷新不清） */
function flash(text: string, tone: 'info' | 'ok' | 'error' = 'info'): void {
  notice.value = { text, tone };
}

async function load(): Promise<void> {
  if (rpc === null) {
    unavailable.value = true;
    loaded.value = true;
    return;
  }
  refreshing.value = true;
  try {
    const snap = await fetchTickets(rpc);
    if (disposed) return;
    if (snap === null) { unavailable.value = true; return; }
    unavailable.value = false;
    disabled.value = snap.disabled;
    tickets.value = snap.tickets;
    omitted.value = snap.omitted;
  } finally {
    if (!disposed) { refreshing.value = false; loaded.value = true; }
  }
}

/** 撤回（行内已二次确认）：未起派活作废 + 在飞 run 尽力中断（宿主侧） */
async function doStop(t: WireTicket): Promise<void> {
  if (rpc === null || busyId.value !== null) return;
  busyId.value = t.ticketId;
  try {
    const r = await stopTicket(rpc, t.ticketId);
    if (r.ok) flash('已撤回任务（作废派活 ' + (r.revoked?.length ?? 0) + ' 条）', 'ok');
    else flash(r.error ?? '撤回失败', 'error');
  } finally {
    busyId.value = null;
    await load();
  }
}

/** 重试：请判定者续投（账面零写入；判定者 dispatch 带 ticket = register 续投） */
async function doRetry(t: WireTicket): Promise<void> {
  if (rpc === null || busyId.value !== null) return;
  busyId.value = t.ticketId;
  try {
    const r = await retryTicket(rpc, t.ticketId);
    if (r.ok) flash('已请判定者重试（判定者将续投或向用户说明）', 'ok');
    else flash(r.error ?? '重试失败', 'error');
  } finally {
    busyId.value = null;
    await load();
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') void load();
}

onMounted(() => {
  void load();
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void load();
  }, 15_000);
  document.addEventListener('visibilitychange', onVisibility);
});

onBeforeUnmount(() => {
  disposed = true;
  if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
  document.removeEventListener('visibilitychange', onVisibility);
});
</script>

<template>
  <div class="tk-panel">
    <div class="tk-head">
      <span class="tk-title">任务</span>
      <span class="tk-sub">注意力 · 等人置顶</span>
      <span class="tk-count">{{ waitingCount > 0 ? waitingCount + ' 件等人 / 共 ' + tickets.length + ' 件' : tickets.length + ' 件' }}</span>
      <Button variant="ghost" size="sm" :disabled="refreshing" title="刷新任务账" @click="load">刷新</Button>
    </div>

    <FeedbackNotice v-if="notice" class="tk-notice" :text="notice.text" :tone="notice.tone" />

    <div v-if="disabled" class="tk-state">任务账未启用（通道配置 ticketLedger.enabled = false）。</div>
    <div v-else-if="unavailable" class="tk-state">任务账不可用——宿主通道行未装载或 RPC 未响应。</div>
    <div v-else-if="!loaded" class="tk-state">加载中…</div>
    <div v-else-if="tickets.length === 0" class="tk-state">暂无任务。IM 消息经判定派活后在此出现；等人中的任务置顶显示。</div>
    <template v-else>
      <div v-if="channels.length > 1" class="tk-filter">
        <button class="tk-chip" :class="{ active: channel === '' }" @click="channel = ''">全部通道</button>
        <button v-for="c in channels" :key="c" class="tk-chip" :class="{ active: channel === c }" @click="channel = c">{{ c }}</button>
      </div>

      <div class="tk-body">
        <section v-if="waiting.length > 0" class="tk-section">
          <div class="tk-section-title">
            <span class="tk-dot warn" aria-hidden="true" />
            等人中
            <span class="tk-section-count">{{ waiting.length }}</span>
          </div>
          <TicketRow
            v-for="t in waiting"
            :key="t.ticketId"
            :ticket="t"
            :busy="busyId === t.ticketId"
            :rpc-present="rpc !== null"
            @stop="doStop"
            @retry="doRetry"
          />
        </section>

        <section v-if="others.length > 0" class="tk-section">
          <div class="tk-section-title">
            <span class="tk-dot" aria-hidden="true" />
            其他任务
            <span class="tk-section-count">{{ others.length }}</span>
          </div>
          <TicketRow
            v-for="t in others"
            :key="t.ticketId"
            :ticket="t"
            :busy="busyId === t.ticketId"
            :rpc-present="rpc !== null"
            @stop="doStop"
            @retry="doRetry"
          />
        </section>

        <div v-if="scoped.length === 0" class="tk-state">该通道暂无任务。</div>
        <div v-if="omitted > 0" class="tk-foot">另有 {{ omitted }} 件未列出（读面单次上限，收窄通道可看更多）。</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tk-panel {
  display: flex; flex-direction: column;
  height: 100%; min-width: 0; overflow: hidden;
  background: var(--bg-base);
}
.tk-head {
  display: flex; align-items: center; gap: 8px;
  height: var(--layout-header-height, 48px); padding: 0 16px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.tk-title { font-size: var(--fs-md); font-weight: 600; flex-shrink: 0; }
.tk-sub { font-size: var(--fs-2xs); color: var(--text-3); flex-shrink: 0; }
.tk-count { font-size: var(--fs-2xs); color: var(--text-3); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
.tk-notice { margin: 8px 12px 0; }
.tk-filter {
  display: flex; flex-wrap: wrap; gap: 6px; flex-shrink: 0;
  padding: 8px 12px; border-bottom: 1px solid var(--line);
}
.tk-chip {
  min-height: var(--hit-min); padding: 1px 10px;
  border: 1px solid var(--line); border-radius: var(--r-full);
  background: transparent; color: var(--text-3); font-size: var(--fs-2xs); cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.tk-chip:hover { background: var(--bg-hover); color: var(--text-1); }
.tk-chip.active { color: var(--primary-strong); border-color: var(--primary-border); background: var(--primary-light); }
.tk-body { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 6px 16px; display: flex; flex-direction: column; gap: 14px; }
.tk-section { display: flex; flex-direction: column; gap: 2px; }
.tk-section-title {
  display: flex; align-items: center; gap: 6px;
  padding: 2px 10px 4px;
  font-size: var(--fs-2xs); letter-spacing: .5px; text-transform: uppercase;
  font-weight: 600; color: var(--text-3);
}
.tk-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); flex-shrink: 0; }
.tk-dot.warn { background: var(--warn-status); }
.tk-section-count { font-family: var(--font-mono); opacity: .8; }
.tk-state { padding: 16px; font-size: var(--fs-2xs); color: var(--text-3); line-height: 1.6; }
.tk-foot { padding: 0 10px; font-size: var(--fs-2xs); color: var(--text-3); }
</style>
