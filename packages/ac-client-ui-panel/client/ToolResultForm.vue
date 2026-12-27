<!-- ToolResultForm.vue —— show_form 表单工具卡（固化渲染）
  CardFrame + 四态：调用中（参数预览字段）/ 等待填写（BusyRing）/ 已提交（字段值
  表）/ 已拒绝 / 已关闭（部分草稿）。作答数据面 = 工具行 output.answer（feed 的
  表单回并补丁：作答 context 行按 interaction_id 并进本工具行——刷新历史同路径）。
  值格式化与后端 formAnswerLines 同口径（数组「A、B」/ 布尔 是·否 / 空 (未填)）。
  注册面 = 行 client 插件出厂贡献 tool-card:result-view#show_form。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { CardFrame, BusyRing, Icon } from '@agentchat/webui-kit';
import type { FormFieldUi, FormSpecUi, FormValueUi } from 'ac-client-ui-conversation/client/api';

const props = defineProps<{
  data: Record<string, unknown>;
  loading?: boolean;
}>();

type Outcome = 'pending' | 'submitted' | 'declined' | 'cancelled';

/** 规格：结果 output.form 优先；调用中（结果未返）回落参数预览 fields / title */
const form = computed<FormSpecUi | null>(() => {
  const f = props.data.form;
  if (f && typeof f === 'object' && Array.isArray((f as FormSpecUi).fields)) return f as FormSpecUi;
  if (Array.isArray(props.data.fields)) {
    return {
      title: typeof props.data.title === 'string' && props.data.title ? props.data.title : '表单',
      ...(typeof props.data.description === 'string' ? { description: props.data.description } : {}),
      fields: props.data.fields.filter((x): x is FormFieldUi => !!x && typeof x === 'object') as FormFieldUi[],
    };
  }
  return null;
});
const fields = computed<FormFieldUi[]>(() => form.value?.fields ?? []);

/** 作答（feed 回并补丁；缺席 = 等待） */
const answer = computed<{ outcome?: string; values?: Record<string, FormValueUi> } | null>(() => {
  const a = props.data.answer;
  return a && typeof a === 'object' ? (a as { outcome?: string; values?: Record<string, FormValueUi> }) : null;
});
const outcome = computed<Outcome>(() => {
  const o = answer.value?.outcome;
  return o === 'submitted' || o === 'declined' || o === 'cancelled' ? o : 'pending';
});

/** 已作答态默认展开（值直接可见）；用户手动开合后不再被顶开 */
const isExpanded = ref(outcome.value !== 'pending');
const userToggled = ref(false);
watch(outcome, (o) => { if (o !== 'pending' && !userToggled.value) isExpanded.value = true; });
function toggle(): void {
  userToggled.value = true;
  isExpanded.value = !isExpanded.value;
}

const STATUS_TEXT: Record<Outcome, string> = { pending: '等待填写', submitted: '已提交', declined: '已拒绝', cancelled: '已关闭' };
const TITLE: Record<Outcome, string> = {
  pending: '表单 · 等待用户填写',
  submitted: '表单 · 用户已提交',
  declined: '表单 · 用户拒绝填写',
  cancelled: '表单 · 用户已关闭',
};
const statusText = computed(() => STATUS_TEXT[outcome.value]);
const title = computed(() => TITLE[outcome.value]);
const meta = computed(() => `${fields.value.length} 字段 · ${statusText.value}`);
const icon = computed(() => (outcome.value === 'pending' ? 'clipboard-list' : 'file-text'));

/** 值格式化（与后端 formatFormValue 同口径） */
function fmt(v: FormValueUi | undefined): string {
  if (v === undefined || v === null || v === '') return '(未填)';
  if (Array.isArray(v)) return v.length ? `「${v.join('、')}」` : '(未选)';
  if (typeof v === 'boolean') return v ? '是' : '否';
  return String(v);
}
const isEmptyValue = (key: string): boolean => {
  const v = answer.value?.values?.[key];
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
};
/** 字段类型词（等待态的字段清单尾缀） */
const TYPE_WORD: Record<string, string> = { text: '文本', textarea: '长文本', number: '数字', select: '单选', multiselect: '多选', checkbox: '勾选', date: '日期' };
const typeWord = (t: string): string => TYPE_WORD[t] ?? t;
</script>

<template>
  <CardFrame
    class="form-card"
    :title="title"
    :icon="icon"
    :meta="meta"
    :open="isExpanded"
    :can-expand="!!form"
    @toggle="toggle"
  >
    <div v-if="form" class="fc-body">
      <!-- 已提交 / 已关闭：字段值表（取消态只带已填草稿，其余 (未填)） -->
      <div v-if="outcome === 'submitted' || outcome === 'cancelled'" class="fc-sec fc-values">
        <div v-for="f in fields" :key="f.key" class="fc-row">
          <span class="fc-label">{{ f.label }}</span>
          <span class="fc-value" :class="{ 'is-empty': isEmptyValue(f.key) }">{{ fmt(answer?.values?.[f.key]) }}</span>
        </div>
      </div>
      <!-- 等待：表单标题 / 说明 + 字段清单（标签 + 类型词 + 必填标） -->
      <template v-else-if="outcome === 'pending'">
        <div class="fc-form-title">{{ form.title }}</div>
        <div v-if="form.description" class="fc-desc">{{ form.description }}</div>
        <div class="fc-sec">
          <div v-for="f in fields" :key="f.key" class="fc-row">
            <Icon name="square" :size="12" class="fc-mark" />
            <span class="fc-label">{{ f.label }}</span>
            <span class="fc-type">{{ typeWord(f.type) }}{{ f.required ? ' · 必填' : '' }}</span>
          </div>
        </div>
        <div class="fc-sec fc-waiting"><BusyRing :size="12" />{{ loading ? '正在发起表单…' : '等待用户填写（在输入框上方的表单卡作答）' }}</div>
      </template>
      <div v-else class="fc-sec fc-declined">用户拒绝填写此表单</div>
    </div>
    <div v-else class="fc-empty">{{ loading ? '正在发起表单…' : '（无可解析表单）' }}</div>
  </CardFrame>
</template>

<style scoped>
.form-card { min-width: 0; width: 100%; }
.fc-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.fc-form-title { font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.fc-desc { font-size: var(--fs-sm); color: var(--text-2); white-space: pre-wrap; word-break: break-word; }
.fc-sec { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.fc-row { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: var(--fs-sm); }
.fc-mark { vertical-align: -0.125em; flex-shrink: 0; align-self: center; color: var(--text-3); }
.fc-label { color: var(--text-2); flex-shrink: 0; }
.fc-type { color: var(--text-3); font-size: var(--fs-2xs); }
.fc-value { color: var(--text-1); word-break: break-word; min-width: 0; }
.fc-value.is-empty { color: var(--text-3); }
/* 值表：ok 色调底（badge.css 同 rgba 配方） */
.fc-values { background: rgba(var(--ok-rgb), 0.08); border-radius: var(--r-sm); padding: 6px 10px; }
.fc-waiting { color: var(--text-3); flex-direction: row; align-items: center; gap: 8px; }
.fc-declined { color: var(--warn); }
.fc-empty { margin: 0; font-size: var(--fs-sm); color: var(--text-3); }
</style>
