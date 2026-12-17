<script setup lang="ts">
// ============================================================
// AgentListPane.vue —— Agent 设置 · 清单行渲染（cr-1700 2026-12-12 立；
// cr-1720 行内删除；cr-1803 列 / 搜索 / 开合上移 SettingsListFormLayout——
// 本件只剩一行：Agent 身份 + 「未配置模型」提示 + 行内删除）
//
// 行只陈述身份（头像 / 名称 / ID）：tag 时代的档位徽章与模型摘要服务于
// 「一次显式大量」的列表页形态，随该形态退役——这些事实在表单分区里可读。
// 唯一保留的行内提示是「未配置模型」：需要人处理的问题才值得在清单上占位。
// 删除入口在行上（cr-1720：表单页脚退役，高度还给表单体）。危险动作不常驻
// ——悬停 / 选中行浮现，确认归宿主；键盘路径 = 选中行的删除钮进 Tab 序。
// ============================================================
import { computed } from 'vue';
import { Avatar, IconAction } from '@agentchat/webui-kit';
import type { AgentBrief } from './useAgentSettings.ts';
import { modelSummaryOf, type ModelPools } from './modelSummary.ts';

const props = defineProps<{
  agent: AgentBrief;
  /** 模型池读面（「未配置模型」判定的连接默认 / 全局默认解析） */
  pools: ModelPools;
  /** 本行是否选中（删除钮显隐 / Tab 序） */
  active: boolean;
}>();
const emit = defineEmits<{
  (e: 'select', agentId: string): void;
  (e: 'delete', agentId: string): void;
}>();

const view = computed(() => {
  const summary = modelSummaryOf({ provider: props.agent.provider, model: props.agent.model }, props.pools);
  return {
    displayName: props.agent.name || props.agent.id,
    // 虚拟身份不跑 LLM 循环——「未配置模型」对其不是问题
    noModel: summary.source === 'none' && !props.agent.virtual,
  };
});
</script>

<template>
  <!-- 行底座 = 壳的 kit .ui-row；主区是原生 button（点击 / 回车选中——键盘可达），删除钮在主区外（button 不可嵌套） -->
  <button
    type="button"
    class="as-row-main"
    :aria-current="active ? 'true' : undefined"
    @click="emit('select', agent.id)"
  >
    <Avatar :src="agent.avatar" :name="view.displayName" :size="28" />
    <span class="as-row-body">
      <span class="as-row-name">{{ view.displayName }}</span>
      <span class="as-row-meta">
        <span class="as-mono">{{ agent.id }}</span>
        <span
          v-if="view.noModel"
          class="ui-badge warn"
          title="未指定模型，且模型池没有可用连接——到「模型管理」添加连接，或在表单的「模型」分区选择"
        >未配置模型</span>
      </span>
    </span>
  </button>
  <IconAction
    class="as-row-del"
    icon="trash"
    :label="`删除「${view.displayName}」`"
    :tabindex="active ? undefined : -1"
    @click="emit('delete', agent.id)"
  />
</template>

<style scoped>
/* 行主体样式（as-row-main / body / name / meta）已上移 ui-settings settingsForm.css（cr-1803——工作区设置行共用）；
   此处只留 Agent 专属的行内删除钮显隐 */
/* 行内删除：不常驻——悬停 / 选中行浮现。隐藏态不接指针事件（避免「隐形可点」）；
   钮的显隐样式须压过 kit IconAction 自身的 hover 配方（带行前缀抬特异性） */
.as-row-del {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
  opacity: 0; pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast), background var(--dur-fast);
}
.slf-row:hover .as-row-del, .slf-row.is-selected .as-row-del, .as-row-del:focus-visible { opacity: 1; pointer-events: auto; }
.slf-row .as-row-del:hover { color: var(--err); background: rgba(var(--err-rgb), 0.12); }
</style>

