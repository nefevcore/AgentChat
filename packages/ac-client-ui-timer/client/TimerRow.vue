<script setup lang="ts">
// ============================================================
// TimerRow.vue —— 定时条目行（cr-1735：行结构单源）
//
// Agent 定时器（TimerPane）与全局任务（GlobalTimerHost）共用：主行 = 名称
// + 可选状态徽章；副行 = 时钟图标 + 摘要；行尾 = 动作区（缺省插槽）。
// 底座 = kit .ui-row 扁平行。行内边距横向读 --timer-row-px：缺省 10px
//（kit 行底座值——侧栏面板的滚动区内边距 4 + 行 10 = 文字距面板边 14，
// 与 aux 面板工具条标签对齐）；Agent 设置分区的宿主抬到 16（与成框字段行
// 的文字左缘对齐）。停用 = 名称弱化 + 徽章（文字与颜色双通道）。
// ============================================================
import { Icon } from '@agentchat/webui-kit';

withDefaults(defineProps<{
  /** 主行名称 */
  title: string;
  /** 副行摘要 */
  meta: string;
  /** 名称后的状态徽章文字（「已停用」/「系统」）；缺省不出徽章 */
  badge?: string;
  /** 徽章色调：dim = 中性（停用）；info = 主色（系统机制任务） */
  badgeTone?: 'dim' | 'info';
  /** 停用条目（名称弱化） */
  paused?: boolean;
  /** 悬停提示（完整文本——副行单行省略） */
  hint?: string;
}>(), { badge: '', badgeTone: 'dim', paused: false, hint: undefined });
</script>

<template>
  <div class="timer-item ui-row" :class="{ 'is-paused': paused }">
    <div class="timer-info" :title="hint">
      <div class="timer-name">
        <span class="timer-name-text">{{ title }}</span>
        <span v-if="badge" class="ui-badge" :class="badgeTone">{{ badge }}</span>
      </div>
      <div class="timer-meta">
        <Icon name="clock" :size="12" />
        <span class="timer-meta-text">{{ meta }}</span>
      </div>
    </div>
    <div class="timer-actions"><slot /></div>
  </div>
</template>

<style>
/* 清单容器与空态：本包多组件共用的配方（非 scoped——引入本件即带；类名带
   timer- 前缀）。空态 = 居中弱化文本（aux 选区面板的空态惯例） */
.timer-list { display: flex; flex-direction: column; gap: 2px; }
.timer-empty {
  padding: var(--space-6) var(--space-3); text-align: center;
  font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-3);
}
</style>

<style scoped>
.timer-item { padding: var(--space-2) var(--timer-row-px, 10px); }
.timer-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.timer-name {
  display: flex; align-items: center; gap: 6px; min-width: 0;
  font-size: var(--fs-md); font-weight: 500; color: var(--text-1);
}
.timer-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.timer-item.is-paused .timer-name-text { color: var(--text-3); }
.timer-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--text-3); }
.timer-meta > svg { flex: none; }
.timer-meta-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.timer-actions { display: flex; align-items: center; gap: var(--space-1); flex: none; }
/* 删除钮（动作区里带 timer-del 类的图标钮）：悬停转警示色——危险动作的悬停
   确认感；禁用态不转 */
.timer-actions :slotted(.timer-del):not(:disabled):hover { color: var(--err); background: rgba(var(--err-rgb), 0.12); }
</style>
