<script setup lang="ts">
import { computed } from 'vue';
import { CodeCard, DiffView, parseDiffText, langOfPath } from 'ac-client-ui-renderer/client/api';
import { BusyRing } from '@agentchat/webui-kit';

const props = defineProps<{
  data: Record<string, unknown>;
  toolName?: string;
  loading?: boolean;
}>();

// 文件路径：结果里的 path/file，或调用参数里的 file_path/filePath/path
const filePath = computed(() => String(
  props.data.path
  || props.data.file
  || props.data.file_path
  || props.data.filePath
  || ''
));
const fileName = computed(() => filePath.value.split(/[/\\]/).pop() || filePath.value || '(未知)');
/** diff 体语法高亮语言（cr-1832：按文件扩展名——与文件编辑面板同源 langOfPath） */
const diffLang = computed(() => langOfPath(filePath.value));

/**
 * 变更统计徽章（cr-1827）：cr-1663 起成功输出不再带 edits_applied / diff 文本，
 * 只带 diff_added / diff_removed——徽章改读两者（此前读 edits_applied 恒显
 * 「0 处替换」）；存量结果（cr-1663 前的消息）回落 edits_applied。
 */
const stat = computed(() => {
  const added = Number(props.data.diff_added);
  const removed = Number(props.data.diff_removed);
  if (added > 0 || removed > 0) return `+${added} -${removed}`;
  const edits = Number(props.data.edits_applied) || 0;
  return edits > 0 ? `${edits} 处替换` : '';
});

/** diff 文本体（存量结果携带；cr-1663 后的新结果为空）→ 行模型（DiffView 直取） */
const diffText = computed(() => String(props.data.diff || ''));
const diffLines = computed(() => parseDiffText(diffText.value));
const hasDiffMarkers = computed(() => diffLines.value.some((l) => l.kind === 'add' || l.kind === 'del'));

/** 非 diff 正文：readback 落点回显（cr-1663 后成功路径的正文）或无标记的存量文本 */
const plainText = computed(() => {
  if (hasDiffMarkers.value) return '';
  if (diffText.value) return diffText.value;
  return typeof props.data.readback === 'string' ? props.data.readback : '';
});

/** 卡头行数 / 复制 = 所见正文（diff 文本优先，其次纯文本正文） */
const copySource = computed(() => (hasDiffMarkers.value ? diffText.value : plainText.value));
</script>

<template>
  <!-- 反馈 #8：edit 卡换 CodeCard 统一壳——头（文件名 + 徽章 controls 插槽 + 复制钮
       归骨架）+ diff 体（默认插槽：DiffView 行模型渲染，cr-1827 与文件编辑面板同源） -->
  <CodeCard class="tool-result-edit" :code="copySource" lang="diff" :title="fileName">
    <template #controls>
      <span v-if="stat" class="ui-badge dim">{{ stat }}</span>
      <span v-if="data.first_changed_line" class="ui-badge dim">L{{ data.first_changed_line }}</span>
    </template>
    <!-- default slot 接 CodeCard 下发的 wrap（#17C 折行开关对 diff 体同样生效） -->
    <template #default="{ wrap }">
      <!-- 执行中（调用阶段即可看到文件卡） -->
      <div v-if="loading && !copySource" class="edit-loading">
        <BusyRing :size="13" />
        <span class="edit-loading-text">正在应用编辑...</span>
      </div>
      <DiffView v-else-if="hasDiffMarkers" :lines="diffLines" :lang="diffLang" :wrap="wrap" class="edit-diff-body" />
      <pre v-else-if="plainText" class="edit-plain-text">{{ plainText }}</pre>
    </template>
  </CodeCard>
</template>

<style scoped>
/* 反馈 #8：卡壳（边框/圆角/底色/头部）归 CodeCard——本组件只留正文体样式 */
.tool-result-edit { min-width: 0; }

/* diff 体 = DiffView（滚动面 / 行渲染 / 行号列归组件）；会话卡统一限高 */
.edit-diff-body { max-height: var(--card-viewport-max); }

/* 纯文本正文（readback 落点回显 / 无 diff 标记的存量文本） */
.edit-plain-text {
  margin: 0;
  padding: 12px 16px;
  font-size: 12px;
  line-height: 1.7;
  font-family: var(--font-mono);
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--code-bg);
  max-height: var(--card-viewport-max);
  overflow: auto;
}

/* ---- 执行中 loading ---- */
.edit-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 16px;
  font-size: 12px;
  color: var(--text-2);
}
/* cr-129 R2：自建忙指示（三点脉冲）→ BusyRing（忙指示唯一源） */
.edit-loading-text { margin-left: 2px; }
</style>