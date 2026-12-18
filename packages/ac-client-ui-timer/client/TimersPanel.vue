<script setup lang="ts">
// ============================================================
// client/TimersPanel.vue —— 定时任务 aux 选区面板（A3；2026-09-13 重设计；
// cr-1735 2026-12-13 按 aux 选区惯例归一；cr-1860 2026-12-19 即时保存 + 归属回落；
// cr-1861 全局任务段退役——面板只剩当前 Agent 的定时器）
//
// 「到点要发生什么」监视语义归位：当前 Agent 的定时器纵览。职责分层：
//   · 面板头：标题（工具条形态——计数在段头，与运行跟踪面板「节点承计数」
//     同口径）；
//   · 段头：面板标签档的段题 + 计数徽章（.ui-badge info：全部启用 = 总数，
//     有停用 = 启用/总数）+ 上下文副文（Agent 名）+ 段级添加钮（kit IconAction）；
//   · 段体：TimerPane（条目行 = TimerRow）。
// cr-1860 即时保存：Agent 定时器原是「草稿 + 保存钮」模型（settings 分区
// 「随保存配置落盘」的遗产）——切 Agent 时未保存的改动静默丢弃。现统一为改动即
// 整表写回（宿主校验 / 落盘 / 重排）：保存钮、脏态随之退役；写失败就地反馈并
// 回到宿主现值。
// cr-1860 归属回落：Agent 归属原只认 Agent 聊天的选中项——单会话态（主区
// 是 single 会话时名册无选中）整段空。现回落活跃 single 会话的 Agent。
// cr-1735：面板透明（aux 选区惯例——底色归宿主容器）；标题栏与段头取 aux
// 面板的工具条形态（RunTrackingPanel 同款：12px 600 字距标签、内边距
// 10/14/6）；滚动区内边距 4 + 条目行 10，文字与标题栏标签对齐在距面板边
// 14 处。
// ============================================================
import { computed, ref, watch } from 'vue';
import { FeedbackNotice, IconAction } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { countText } from './timerSummary.ts';
import { getAgentTimers, saveAgentTimers, type TimerEntry } from './timerApi.ts';
import TimerPane from './TimerPane.vue';

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;
const roster = useRosterCore();
/** ctx.singleBoard 的最小面（ac-client-ui-singles 无 client/api 出口，跨包说明符只许
 *  <pkg>/client/api——结构子集就地声明，runview 取 singleBoard 同款姿势） */
const singleBoard = (ctx as { singleBoard?: { activeSingle: { value: { agentId?: string } | null } } } | undefined)?.singleBoard;
/** Agent 归属：Agent 聊天选中优先；否则活跃 single 会话的 Agent（草稿会话带预设 Agent 亦可） */
const agentId = computed(() => roster.activeAgentId.value || singleBoard?.activeSingle.value?.agentId || null);
const agentName = computed(() => agentId.value ? (roster.getAgentName(agentId.value) || agentId.value) : '');

// ── Agent 级定时器（timer/entries RPC 读；改动即 timer/save 整表写回） ──
const timers = ref<TimerEntry[]>([]);
/** 就地反馈（读取 / 写回失败） */
const notice = ref('');
const timerPaneRef = ref<InstanceType<typeof TimerPane> | null>(null);

async function loadTimers() {
  const id = agentId.value;
  if (!id || !rpc) { timers.value = []; return; }
  try {
    const r = await getAgentTimers(id, rpc);
    if (agentId.value === id) { timers.value = r.entries; notice.value = ''; } // 防串台
  } catch (err) {
    if (agentId.value === id) { timers.value = []; notice.value = `定时任务读取失败：${(err as Error).message}`; }
  }
}
watch(agentId, () => { notice.value = ''; void loadTimers(); }, { immediate: true });

// ── 即时写回：在途写未落定前的新改动排其后（串行化——末次写携带终表） ──
let writeChain: Promise<void> = Promise.resolve();
function onTimersUpdate(v: TimerEntry[]) {
  timers.value = v;
  const id = agentId.value;
  if (!id || !rpc) return;
  notice.value = '';
  writeChain = writeChain.then(async () => {
    try {
      await saveAgentTimers(id, v, rpc);
    } catch (err) {
      await loadTimers(); // 回到宿主现值（本地清单不悬空）
      if (agentId.value === id) notice.value = `保存失败：${(err as Error).message}`; // 已切走则不打扰当前面
    }
  });
}

const timerCount = computed(() => countText(timers.value));

/** 选区激活重载（TimersPanelHost 调用——keepAlive 常驻期间 Agent 经 timer 工具改过的条目） */
function reload(): void {
  void loadTimers();
}
defineExpose({ reload });
</script>

<template>
  <div class="tmp-panel">
    <div class="tmp-head">
      <span class="tmp-title">定时任务</span>
    </div>
    <div class="tmp-body">
      <!-- Agent 级（当前归属 Agent；无归属时一句提示——不在头部 / 段头重复） -->
      <div class="tmp-section">
        <div class="tmp-section-title">
          <span class="tmp-section-label">Agent 定时器</span>
          <span v-if="timerCount !== ''" class="ui-badge info tmp-badge" :title="`共 ${timers.length} 条`">{{ timerCount }}</span>
          <span v-if="agentName" class="tmp-section-sub">{{ agentName }}</span>
          <IconAction icon="plus" label="添加 Agent 定时任务" :disabled="!agentId || !rpc" @click="timerPaneRef?.addTimer()" />
        </div>
        <FeedbackNotice v-if="notice" class="timer-notice" :text="notice" tone="error" />
        <TimerPane v-if="agentId" ref="timerPaneRef" :entries="timers" @update:entries="onTimersUpdate" />
        <div v-else class="timer-empty">在左侧选择 Agent 或会话，查看其定时器</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例——面板自身透明，底色归宿主 aux 容器；标题栏 =
   RunTrackingPanel 的工具条形态） */
.tmp-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.tmp-head { display: flex; align-items: center; gap: var(--space-2); padding: 10px 14px 6px; flex-shrink: 0; }
.tmp-title { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
/* 滚动区：内边距 4——段头与条目行的文字落在距面板边 14 处（4 + 10），与
   标题栏标签对齐 */
.tmp-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-1) var(--space-1) var(--space-3);
  display: flex; flex-direction: column;
}
.tmp-section { display: flex; flex-direction: column; gap: var(--space-2); }
.tmp-section-title { display: flex; align-items: center; gap: var(--space-2); padding: 0 10px; }
.tmp-section-label { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
/* 段头计数徽章（形态归 kit .ui-badge info；本地只留行尾不收缩 + 等宽数字——
   RunTrackingPanel .node-badge 同配方） */
.tmp-badge { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.tmp-section-sub {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-xs); color: var(--text-3);
}
</style>
