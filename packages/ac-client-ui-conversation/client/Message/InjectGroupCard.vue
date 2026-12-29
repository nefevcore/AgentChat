<!-- InjectGroupCard.vue -->
<!-- ============================================================
// 注入合成组卡（cr-2141 2026-12-28）：同一落位连续的通用材料卡（before-run
// 注入的时间信息 / MCP 目录 / 技能目录 / 执行者清单……同拍到达、同属「给模型
// 的上下文」）合成一张——label 行 = 「上下文注入 ×N」+ 组内标题串（单行省略，
// title 悬浮看全），展开体 = 组内逐卡 InjectCardHost（各卡自带展开体 / 载入态
// / error 色，单源不重实现）。默认折叠（与工具卡一致）；组内任一卡在载入窗口
// （content 缺席 + bytes 在场）→ running 环 + 「载入中 · N KB」，点开组头即经
// feed.loadInjectBodies 立即按需重拉（cr-2164——组内卡点开同样触发）。独立
// 降级位标记同 ContextInjectCard（kit 徽章）。分组规则归 injectSlots.groupInjectCards。
// ============================================================ -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { CardFrame, formatFileSize } from '@agentchat/webui-kit';
import InjectCardHost from './InjectCardHost.vue';
import { useFeedStore } from '../feedStore.ts';
import type { InjectCard } from '../types.ts';

const props = defineProps<{
  cards: InjectCard[];
  /** 独立降级位（会话无 agent 轮可挂）：label 右侧挂「独立上下文」徽章 */
  degraded?: boolean;
  /** 读面上下文（组内通用卡附件缩略图直链） */
  agentId?: string;
  conversationId?: string;
}>();

const emit = defineEmits<{
  previewFile: [filePath: string];
}>();

const feed = useFeedStore();
const isExpanded = ref(false);
// 载入窗口点开组（cr-2164）：用户手势优先——立即强制重拉该分区，组内各卡
// 正文同锚吸收后各自可展开（组内卡的点开同样触发，feed 侧在途互斥）
const toggle = () => {
  isExpanded.value = !isExpanded.value;
  if (isExpanded.value && isLoading.value) feed.loadInjectBodies(props.agentId, props.conversationId);
};

/** 组内标题串（账本序，去空）——label 行右侧弱化直出，单行省略 */
const labelList = computed(() => props.cards.map((c) => c.label).filter(Boolean).join(' · '));

// 载入窗口（落账 → settlement 重拉权威行）：组内仍有卡 content 缺席 → 旋转环
// + 缺席卡字节合计（与 ContextInjectCard 的「载入中 · N KB」同口径）
const loadingBytes = computed(() => props.cards
  .filter((c) => !c.content && !c.files?.length)
  .reduce((sum, c) => sum + (c.bytes ?? 0), 0));
const isLoading = computed(() => props.cards.some((c) => !c.content && !!c.bytes && !c.files?.length));
</script>

<template>
  <CardFrame
    class="inject-card inject-group"
    :title="`上下文注入 ×${cards.length}`"
    icon="layers"
    :meta="isLoading ? `载入中 · ${formatFileSize(loadingBytes)}` : ''"
    :open="isExpanded"
    :running="isLoading"
    @toggle="toggle"
  >
    <template #meta>
      <span v-if="degraded" class="ui-badge dim" title="会话内无 agent 轮可挂——独立占一行">独立上下文</span>
      <span class="inject-group-labels" :title="labelList">{{ labelList }}</span>
    </template>
    <div class="inject-group-list">
      <InjectCardHost
        v-for="c in cards"
        :key="c.key"
        :card="c"
        :agent-id="agentId"
        :conversation-id="conversationId"
        @preview-file="emit('previewFile', $event)"
      />
    </div>
  </CardFrame>
</template>

<style scoped>
/* 组卡根：与链内其余卡同宽（无独立背景——链内嵌卡不浮面） */
.inject-group {
  min-width: 0;
  width: 100%;
}

/* 组标题不参与压缩（短词），压缩让给右侧标题串 */
.inject-group :deep(.cl-title) { flex-shrink: 0; }

/* 组内标题串：label 行右侧弱化档（fs-2xs / text-3），单行省略、悬浮看全 */
.inject-group-labels {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-2xs);
  color: var(--text-3);
  font-family: var(--font-ui);
}

.inject-group-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
