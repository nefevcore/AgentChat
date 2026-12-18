<script setup lang="ts">
// ============================================================
// TimerRow.vue —— 定时条目行（cr-1735：行结构单源；cr-1860 2026-12-19：
// 2×2 行布局）
//
// Agent 定时器清单（TimerPane）的条目行：
//   左列（通栏）= 主行名称 + 副行（时钟图标 + 摘要 + 状态徽章 + 动作槽）；
//   右上 = 开关槽（switch——与名称行对齐）；副行行尾 = 动作槽（actions：
//   编辑 / 删除——悬停 / 聚焦行时浮现，触屏无 hover 恒显）。
// 布局动机（cr-1860）：原「信息区 | 开关 + 编辑 + 删除」单列行尾在 280px
// 侧栏里占走 86px，名称只剩 ~150px 被截成「…」；开关挪右上、编辑 / 删除
// 挪副行行尾后名称行通栏（~210px）。状态徽章随之下移副行，不再挤名称。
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
  /** 副行的状态徽章文字（「已停用」——中性 dim 档）；缺省不出徽章 */
  badge?: string;
  /** 停用条目（名称弱化） */
  paused?: boolean;
  /** 悬停提示（完整文本——副行单行省略） */
  hint?: string;
}>(), { badge: '', paused: false, hint: undefined });
</script>

<template>
  <div class="timer-item ui-row" :class="{ 'is-paused': paused }">
    <div class="timer-info" :title="hint">
      <div class="timer-name">
        <span class="timer-name-text">{{ title }}</span>
      </div>
      <div class="timer-meta">
        <Icon name="clock" :size="12" />
        <span class="timer-meta-text">{{ meta }}</span>
        <span v-if="badge" class="ui-badge dim">{{ badge }}</span>
        <div v-if="$slots.actions" class="timer-act"><slot name="actions" /></div>
      </div>
    </div>
    <div v-if="$slots.switch" class="timer-switch"><slot name="switch" /></div>
  </div>
</template>

<style>
/* 清单容器 / 空态 / 就地反馈条位：本包多组件共用的配方（非 scoped——引入
   本件即带；类名带 timer- 前缀）。空态 = 居中弱化文本（aux 选区面板的空态
   惯例） */
.timer-list { display: flex; flex-direction: column; gap: 2px; }
.timer-empty {
  padding: var(--space-6) var(--space-3); text-align: center;
  font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-3);
}
/* 就地反馈条位（本体归 kit FeedbackNotice）：错误文案可长——解除 chip 的单行省略 */
.timer-notice { align-self: stretch; max-width: 100%; white-space: normal; margin: 0 var(--timer-row-px, 10px); }
.timer-notice .feedback-text { white-space: normal; overflow: visible; }
</style>

<style scoped>
/* 行骨架：顶对齐（开关贴名称行、动作贴副行）；间距收到 space-2（kit 行底座
   12px 是单列行的节奏） */
.timer-item { padding: var(--space-2) var(--timer-row-px, 10px); align-items: flex-start; gap: var(--space-2); }
.timer-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
/* 名称文本块级（省略号要块盒）+ 行高 = 开关命中区高（--hit-min）：右上开关盒
   与名称行盒等高，两行顶对齐即自然居中——不用负外边距凑对齐 */
.timer-name { min-width: 0; font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.timer-name-text { display: block; line-height: var(--hit-min); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.timer-item.is-paused .timer-name-text { color: var(--text-3); }
.timer-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--text-3); }
.timer-meta > svg { flex: none; }
.timer-meta-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.timer-meta > .ui-badge { flex: none; }
.timer-switch { flex: none; }
/* 副行行尾动作（编辑 / 删除）：常驻占位透明待命，悬停 / 聚焦行时浮现（SessionList
   行删除钮同配方）；触屏无 hover 直接可见。它在副行——不占名称行宽度，
   所以占位不换来标题截断 */
.timer-act {
  display: flex; align-items: center; gap: var(--space-1); flex: none; margin-left: auto;
  opacity: 0; transition: opacity calc(var(--dur-fast) * var(--motion-scale)) var(--ease-out);
}
.timer-item:hover .timer-act, .timer-item:focus-within .timer-act { opacity: 1; }
@media (hover: none) { .timer-act { opacity: 1; } }
/* 删除钮（动作槽里带 timer-del 类的图标钮）：悬停转警示色——危险动作的悬停
   确认感；禁用态不转 */
.timer-act :slotted(.timer-del):not(:disabled):hover { color: var(--err); background: rgba(var(--err-rgb), 0.12); }
</style>
