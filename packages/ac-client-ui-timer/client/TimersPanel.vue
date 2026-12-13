<script setup lang="ts">
// ============================================================
// client/TimersPanel.vue —— 定时任务聚合 aux 选区面板（A3；2026-09-13 重设计；
// cr-1735 2026-12-13 按 aux 选区惯例归一）
//
// 「到点要发生什么」监视语义归位：当前 Agent 的定时器 + 全局定时任务
// 一屏纵览。职责分层：
//   · 面板头：标题 + 统计（N 启用）+ 保存按钮（dirty 态浮现——
//     Agent 定时器是显式保存模型，全局任务保存即生效无需保存）；
//   · 段头：面板标签档的段题 + 上下文副文（Agent 名 / 跨 Agent）+ 段级
//     添加钮（kit IconAction）；
//   · 段体：TimerPane / GlobalTimerHost（hideHeader 复用——条目行同归
//     TimerRow，两段视觉同构）；
//   · 底注：保存语义一句话说明。
// cr-1735：面板透明（aux 选区惯例——底色归宿主容器）；标题栏与段头取 aux
// 面板的工具条形态（RunTrackingPanel / RunNodesPanel 同款：12px 600 字距
// 标签、内边距 10/14/6）；滚动区内边距 4 + 条目行 10，文字与标题栏标签
// 对齐在距面板边 14 处；硬编码字号 / 圆角 / 回退值改令牌；自建加号方钮退役。
// ============================================================
import { computed, ref, watch } from 'vue';
import { Button, IconAction } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { getAgentTimers, saveAgentTimers, type TimerEntry } from './timerApi.ts';
import TimerPane from './TimerPane.vue';
import GlobalTimerHost from './GlobalTimerHost.vue';

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;
const roster = useRosterCore();
const agentId = computed(() => roster.activeAgentId.value || null);
const agentName = computed(() => agentId.value ? (roster.getAgentName(agentId.value) || agentId.value) : '');

// ── Agent 级定时器（timer/entries RPC：读 + 写回） ──
const timers = ref<TimerEntry[]>([]);
const saving = ref(false);
const dirty = ref(false);
const timerPaneRef = ref<InstanceType<typeof TimerPane> | null>(null);
const globalHostRef = ref<InstanceType<typeof GlobalTimerHost> | null>(null);

async function loadTimers() {
  const id = agentId.value;
  if (!id || !rpc) { timers.value = []; return; }
  try {
    const r = await getAgentTimers(id, rpc);
    if (agentId.value === id) { timers.value = r.entries; dirty.value = false; } // 防串台
  } catch { timers.value = []; }
}
watch(agentId, () => void loadTimers(), { immediate: true });

function onTimersUpdate(v: TimerEntry[]) {
  timers.value = v;
  dirty.value = true;
}
async function save() {
  const id = agentId.value;
  if (!id || !rpc || saving.value) return;
  saving.value = true;
  try {
    await saveAgentTimers(id, timers.value, rpc);
    dirty.value = false;
  } finally { saving.value = false; }
}

const enabledCount = computed(() => timers.value.filter(t => t.enabled !== false).length);
</script>

<template>
  <div class="tmp-panel">
    <div class="tmp-head">
      <span class="tmp-title">定时任务</span>
      <span class="tmp-count">{{ agentId ? `${enabledCount}/${timers.length} 启用` : '未选 Agent' }}</span>
      <Button v-if="dirty" variant="primary" size="sm" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</Button>
    </div>
    <div class="tmp-body">
      <!-- Agent 级（当前活跃 Agent；无选中提示） -->
      <div class="tmp-section">
        <div class="tmp-section-title">
          <span class="tmp-section-label">Agent 定时器</span>
          <span class="tmp-section-sub">{{ agentName || '未选中 Agent' }}</span>
          <IconAction icon="plus" label="添加 Agent 定时任务" :disabled="!agentId" @click="timerPaneRef?.addTimer()" />
        </div>
        <TimerPane v-if="agentId" ref="timerPaneRef" :entries="timers" :saving="saving" hide-header @update:entries="onTimersUpdate" @save="save" />
        <div v-else class="timer-empty">在主侧边栏选择一个 Agent 查看其定时器</div>
      </div>

      <!-- 全局定时任务（系统机制任务 + 自定义） -->
      <div class="tmp-section">
        <div class="tmp-section-title">
          <span class="tmp-section-label">全局任务</span>
          <span class="tmp-section-sub">跨 Agent</span>
          <IconAction icon="plus" label="添加全局定时任务" :disabled="!rpc" @click="globalHostRef?.startAddTask()" />
        </div>
        <GlobalTimerHost ref="globalHostRef" />
      </div>

      <div class="tmp-foot">Agent 定时器改动需保存后生效；全局任务保存即生效。</div>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例——面板自身透明，底色归宿主 aux 容器；标题栏 =
   RunTrackingPanel / RunNodesPanel 的工具条形态） */
.tmp-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.tmp-head { display: flex; align-items: center; gap: var(--space-2); padding: 10px 14px 6px; flex-shrink: 0; }
.tmp-title { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.tmp-count {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-xs); color: var(--text-3);
}
/* 滚动区：内边距 4——段头与条目行的文字落在距面板边 14 处（4 + 10），与
   标题栏标签对齐（RunNodesPanel 同款） */
.tmp-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-1) var(--space-1) var(--space-3);
  display: flex; flex-direction: column; gap: var(--space-5);
}
.tmp-section { display: flex; flex-direction: column; gap: var(--space-2); }
.tmp-section-title { display: flex; align-items: center; gap: var(--space-2); padding: 0 10px; }
.tmp-section-label { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.tmp-section-sub {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-xs); color: var(--text-3);
}
.tmp-foot {
  flex: none; margin: 0 10px; padding-top: var(--space-2); border-top: 1px solid var(--line);
  font-size: var(--fs-xs); line-height: var(--lh-loose); color: var(--text-3);
}
</style>

