<!-- ChecklistPanel.vue —— panel:view#checklist 示例面板（cr-2120 P3）
  组件契约 props { interaction, api }：interaction.props.items[]（{ text, done? }）渲染为
  可勾选清单（done = 预勾初值），底部「提交勾选」= api.reply({ outcome: 'submitted',
  done: [已勾下标], undone: [未勾下标] })——终态作答，Agent 被唤醒并关卡。
  interaction.actions（Agent 声明的动作钮）= api.act({ key })：面板保持打开，Agent
  被唤醒后可经 update 补丁改 props。窄化桥全绑本卡 id——组件拿不到别的面板 /
  别的会话的写口；下标而非文本作答（同名条目不混，补丁改文本答案仍对位）。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Checkbox } from '@agentchat/webui-kit';
import type { PanelApi, PanelUiState } from 'ac-client-ui-conversation/client/api';

const props = defineProps<{
  interaction: PanelUiState;
  api: PanelApi;
}>();

interface ChecklistItem {
  text: string;
  done?: boolean;
}

/** 清单条目（props.items 归一：只收带字符串 text 的对象项） */
const items = computed<ChecklistItem[]>(() => {
  const raw = props.interaction.props.items;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is ChecklistItem => !!x && typeof x === 'object' && typeof (x as ChecklistItem).text === 'string');
});

/** 用户勾选覆盖（下标 → 勾）：未动的条目跟 items[].done 走；换卡（interaction_id 变）重置 */
const checked = ref<Record<number, boolean | undefined>>({});
watch(() => props.interaction.interaction_id, () => { checked.value = {}; }, { immediate: true });
function isChecked(i: number, it: ChecklistItem): boolean {
  const v = checked.value[i];
  return v === undefined ? it.done === true : v;
}
function toggle(i: number, v: boolean): void {
  checked.value = { ...checked.value, [i]: v };
}

const doneIdx = computed(() => items.value.map((it, i) => (isChecked(i, it) ? i : -1)).filter((i) => i >= 0));
const undoneIdx = computed(() => items.value.map((it, i) => (isChecked(i, it) ? -1 : i)).filter((i) => i >= 0));
const progressText = computed(() => `${doneIdx.value.length} / ${items.value.length}`);

function submit(): void {
  props.api.reply({ outcome: 'submitted', done: doneIdx.value, undone: undoneIdx.value });
}
/** 动作钮：act 写口（面板仍开着）；失败反馈已由核心收敛为红条，这里吞 rejection 不冒泡 */
function act(key: string): void {
  void props.api.act({ key }).catch(() => {});
}
</script>

<template>
  <div class="cl-panel">
    <div v-if="items.length === 0" class="cl-empty">（清单为空）</div>
    <ul v-else class="cl-list" role="list">
      <li v-for="(it, i) in items" :key="i" class="cl-item" :class="{ 'is-done': isChecked(i, it) }">
        <Checkbox :model-value="isChecked(i, it)" @update:model-value="(v) => toggle(i, v)" />
        <span class="cl-text">{{ it.text }}</span>
      </li>
    </ul>
    <footer class="cl-footer">
      <span class="cl-progress">{{ progressText }}</span>
      <!-- Agent 声明的动作钮：虚线描边次级钮（不关面板——与表单卡动作钮同形） -->
      <div v-if="interaction.actions.length > 0" class="cl-actions">
        <Button v-for="a in interaction.actions" :key="a.key" size="sm" variant="ghost" class="cl-act" @click="act(a.key)">{{ a.label }}</Button>
      </div>
      <Button variant="primary" size="sm" :disabled="items.length === 0" @click="submit">提交勾选</Button>
    </footer>
  </div>
</template>

<style scoped>
.cl-panel { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.cl-empty { font-size: var(--fs-sm); color: var(--text-3); }
.cl-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cl-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--hit-min);
  font-size: var(--fs-sm);
  line-height: 18px;
  color: var(--text-1);
}
.cl-item.is-done .cl-text { color: var(--text-3); text-decoration: line-through; }
.cl-text { min-width: 0; word-break: break-word; }
.cl-footer { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cl-progress {
  flex: 1;
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--text-3);
}
.cl-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.cl-footer .cl-act { border: 1px dashed var(--line); color: var(--text-2); }
.cl-footer .cl-act:hover { border-color: var(--primary); color: var(--primary); }
</style>
