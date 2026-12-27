<!-- FormPanel.vue —— show_form 表单 dock 卡（composer 上方，order 12）
  数据面：chatStore.form（当前会话键路由的待填表单）+ chatStore.pendingOf('form')
  （同会话排队计数）。形态与 InteractionBar / ApprovalBar 同族：DockCard =
  头部（eyebrow 表单方 + 关闭 ×）+ 标题 / 说明 + 字段区（kit FieldGroup flat +
  FieldRow；控件按类型：text / number → Input、textarea → Textarea、select /
  multiselect → OptionRow 列、checkbox → Checkbox、date → DatePicker）+ 底部
  （排队计数 + 反馈 + 拒绝 / 提交）。
  作答三态：提交 = submitted（携 values）；拒绝 = declined；头部 × = cancelled
  （携已填草稿）。草稿按 interaction_id 保留（切卡再回不丢——InteractionBar 同
  纪律）；提交绑定当前卡 id（顶换窗口内不串卡）。校验失败走 FeedbackNotice
  error。表单不设期限（后端不设 deadline）——无倒计时逻辑。 -->
<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import { Button, Checkbox, DatePicker, DockCard, FeedbackNotice, FieldGroup, FieldRow, IconAction, Input, OptionRow, Textarea, Tooltip } from '@agentchat/webui-kit';
import { useChatStore } from './chatStore.ts';
import type { FormFieldUi, FormValueUi } from './types.ts';

const chatStore = useChatStore();
const form = computed(() => chatStore.form);
const fields = computed<FormFieldUi[]>(() => form.value?.form.fields ?? []);

/** 会话归属门控：store 的 form 已按当前上下文会话键路由，此处仅防御性复核（InteractionBar 同款） */
const visible = computed(() => {
  const it = form.value;
  if (!it) return false;
  if (!it.agent_id || !it.key) return true;
  return it.agent_id === (chatStore.resolveContext()?.agentId ?? '');
});

/** 同会话排队中的其他表单（先发起先填） */
const queueBehind = computed(() => {
  const it = form.value;
  if (!it || !it.key) return 0;
  return chatStore.pendingOf('form').filter((p) => p.key === it.key && p.interaction_id !== it.interaction_id).length;
});

/** 草稿初值：default 在场取 default，否则按类型空值（checkbox false / multiselect [] / 其余 ''） */
function initialDraft(fs: FormFieldUi[]): Record<string, FormValueUi> {
  const d: Record<string, FormValueUi> = {};
  for (const f of fs) {
    d[f.key] = f.default !== undefined ? f.default : f.type === 'checkbox' ? false : f.type === 'multiselect' ? [] : '';
  }
  return d;
}

/** 全部待填表的草稿：interaction_id → { key: value }（以 id 为键持久——卡切换不清空） */
const draftsByCard = new Map<string, Record<string, FormValueUi>>();
/** 当前卡草稿（无草稿按当前字段集现建——形状恒定，渲染读安全；必须 reactive） */
const drafts = computed(() => {
  const it = form.value;
  if (!it) return {} as Record<string, FormValueUi>;
  let d = draftsByCard.get(it.interaction_id);
  if (!d) { d = reactive(initialDraft(it.form.fields)); draftsByCard.set(it.interaction_id, d); }
  return d;
});

/** 收起态：只留头部条（不遮挡会话流） */
const minimized = ref(false);
/** 底部校验反馈文案（随任意作答清除） */
const feedback = ref('');
watch(form, (val, old) => {
  if (val?.interaction_id !== old?.interaction_id) { feedback.value = ''; minimized.value = false; }
});

function setVal(key: string, v: FormValueUi): void {
  drafts.value[key] = v;
  feedback.value = '';
}
function strOf(f: FormFieldUi): string {
  const v = drafts.value[f.key];
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}
function multiHas(f: FormFieldUi, opt: string): boolean {
  const v = drafts.value[f.key];
  return Array.isArray(v) && v.includes(opt);
}
function toggleMulti(f: FormFieldUi, opt: string): void {
  const cur = drafts.value[f.key];
  const arr = Array.isArray(cur) ? cur : [];
  setVal(f.key, arr.includes(opt) ? arr.filter((o) => o !== opt) : [...arr, opt]);
}

const isEmpty = (v: FormValueUi | undefined): boolean => v === '' || v === null || v === undefined || (Array.isArray(v) && v.length === 0);

/** 提交校验：required 非空、number 为数且在区间、select 值在选项内；返回首条错误文案 */
function validate(): string {
  const d = drafts.value;
  for (const f of fields.value) {
    const v = d[f.key];
    if (f.type === 'checkbox') continue;
    if (f.required && isEmpty(v)) return `请填写「${f.label}」`;
    if (isEmpty(v)) continue;
    if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return `「${f.label}」需要是数字`;
      if (f.min !== undefined && n < f.min) return `「${f.label}」不能小于 ${f.min}`;
      if (f.max !== undefined && n > f.max) return `「${f.label}」不能大于 ${f.max}`;
    }
    if (f.type === 'select' && f.options && !f.options.includes(String(v))) return `「${f.label}」请选择列表中的选项`;
  }
  return '';
}

/** 草稿 → 作答值：number 转数值、空值转 null（skipEmpty = 只带已填值——取消态的
 *  部分草稿；checkbox 的 false 在缺省非 true 时视作未动，不进草稿） */
function collect(skipEmpty: boolean): Record<string, FormValueUi> {
  const d = drafts.value;
  const out: Record<string, FormValueUi> = {};
  for (const f of fields.value) {
    const v = d[f.key];
    const untouched = f.type === 'checkbox' && v === false && f.default !== true;
    if (isEmpty(v) || (skipEmpty && untouched)) { if (!skipEmpty && !untouched) out[f.key] = null; continue; }
    out[f.key] = f.type === 'number' ? Number(v) : v;
  }
  return out;
}

function submit(): void {
  const err = validate();
  if (err) { feedback.value = err; return; }
  const it = form.value;
  if (!it) return;
  chatStore.respondForm(it.interaction_id, { outcome: 'submitted', values: collect(false) });
  draftsByCard.delete(it.interaction_id);
}
function decline(): void {
  const it = form.value;
  if (it) chatStore.respondForm(it.interaction_id, { outcome: 'declined' });
}
function cancel(): void {
  const it = form.value;
  if (!it) return;
  chatStore.respondForm(it.interaction_id, { outcome: 'cancelled', values: collect(true) });
  draftsByCard.delete(it.interaction_id);
}
/** 短控件行（定宽控件与标签并排）：number / date；选项列（select / multiselect）
 *  占满整行更可读——窄右列里堆选项行会挤成一条 */
const isShort = (f: FormFieldUi): boolean => f.type === 'date' || f.type === 'number';
</script>

<template>
  <Transition name="fp-card-in" appear>
    <DockCard
      v-if="form && visible"
      class="form-panel"
      collapsible
      :open="!minimized"
      @toggle="(o) => (minimized = !o)"
      icon="clipboard-list"
      :eyebrow="`表单 · ${form.agent_id || 'Agent'}`"
    >
      <template #actions>
        <Tooltip text="关闭表单（视为取消，Agent 会收到通知）" placement="bottom">
          <IconAction icon="x" :size="13" label="关闭表单（视为取消，Agent 会收到通知）" suppress-title @click="cancel" />
        </Tooltip>
      </template>
      <h3 class="fp-title">{{ form.form.title }}</h3>
      <p v-if="form.form.description" class="fp-desc">{{ form.form.description }}</p>
      <div class="fp-body">
        <FieldGroup flat>
          <FieldRow
            v-for="f in fields"
            :key="f.key"
            :label="f.required ? f.label + ' *' : f.label"
            :description="f.help"
            :short-control="isShort(f)"
          >
            <Input v-if="f.type === 'text'" :model-value="strOf(f)" :placeholder="f.placeholder" @update:model-value="(v) => setVal(f.key, v)" />
            <Input v-else-if="f.type === 'number'" type="number" :model-value="strOf(f)" :placeholder="f.placeholder" @update:model-value="(v) => setVal(f.key, v)" />
            <Textarea v-else-if="f.type === 'textarea'" :rows="3" :model-value="strOf(f)" :placeholder="f.placeholder" @update:model-value="(v) => setVal(f.key, v)" />
            <DatePicker v-else-if="f.type === 'date'" :model-value="strOf(f)" @update:model-value="(v) => setVal(f.key, v)" />
            <Checkbox v-else-if="f.type === 'checkbox'" :model-value="drafts[f.key] === true" @update:model-value="(v) => setVal(f.key, v)" />
            <div v-else-if="f.type === 'multiselect'" class="fp-opts" role="group" :aria-label="f.label">
              <OptionRow v-for="(o, oi) in f.options ?? []" :key="oi" multi :selected="multiHas(f, o)" @choose="toggleMulti(f, o)">{{ o }}</OptionRow>
            </div>
            <div v-else class="fp-opts" role="radiogroup" :aria-label="f.label">
              <OptionRow v-for="(o, oi) in f.options ?? []" :key="oi" :index="oi + 1" :selected="strOf(f) === o" @choose="setVal(f.key, o)">{{ o }}</OptionRow>
            </div>
          </FieldRow>
        </FieldGroup>
      </div>
      <footer class="fp-footer">
        <div v-if="queueBehind > 0" class="fp-queue">还有 {{ queueBehind }} 张表单排队</div>
        <div class="fp-feedback"><FeedbackNotice :text="feedback" tone="error" /></div>
        <div class="fp-actions">
          <Button size="sm" class="fp-decline" @click="decline">拒绝</Button>
          <Button variant="primary" size="sm" class="fp-submit" @click="submit">{{ form.form.submitLabel || '提交' }}</Button>
        </div>
      </footer>
    </DockCard>
  </Transition>
</template>

<style scoped>
.form-panel { flex-shrink: 0; }
.fp-title {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  line-height: 20px;
  color: var(--text-1);
  word-break: break-word;
}
.fp-desc {
  margin: 2px 0 0;
  font-size: var(--fs-sm);
  line-height: 18px;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
/* 字段区限高内滚：dock 卡自 composer 列向上生长，体量过大会把 DockCard 头部
  （折叠 / 关闭）顶出视口并挤没会话流——七字段表单也要留出头部与转录区 */
.fp-body {
  margin-top: 6px;
  max-height: min(36vh, 300px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.fp-opts {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
}
.fp-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  padding: 0 10px 8px 12px;
}
.fp-queue {
  flex-shrink: 0;
  color: var(--text-3);
  font-size: var(--fs-sm);
  line-height: 22px;
  padding-left: 4px;
}
.fp-feedback {
  flex: 1;
  min-height: 16px;
  text-align: right;
}
.fp-actions { display: flex; flex-shrink: 0; align-items: center; gap: 6px; }
/* 拒绝钮 hover 保中性 text-1（kit ghost hover 落 --primary 会与「提交」实底同色相） */
.fp-actions .fp-decline:hover:not(:disabled) { color: var(--text-1); }
.fp-card-in-enter-active { transition: opacity 0.16s var(--ease-out), transform 0.16s var(--ease-out); }
.fp-card-in-enter-from { opacity: 0; transform: translateY(6px); }
</style>
