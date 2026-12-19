<script setup lang="ts">
// ============================================================
// client/steps/AgentStep.vue —— 第 4 步 · Agent 设置（cr-300 批 3）
//
// 最小字段集（plan §3.2）：名称 / 模型 / 人格（system）。写口 =
// agents/create；建完即刻出现在左侧 Agent 列表（agents/updated 帧贯通——R5）。
//
// 模型 = 单下拉按连接分组（cr-1871：并源 modelPicker——与新建 Agent 弹窗
// 同一张选项表，cr-1723 裁决；旧 provider × 模型双下拉与 poolModelCache
// 退役）。人格字段是引导独有（长期调整入口在 Agent 设置）。
//
// 嵌入向导底栏（cr-1871）：不出创建钮，expose submit 由壳的「创建并继续」
// 调用；成功后表单清空可再建（池步骤同款——不切成功态页）。表单 = kit
// FieldGroup flat。
// ============================================================
import { onMounted, ref } from 'vue';
import { FeedbackNotice, FieldGroup, FieldRow, Input, Select, Textarea } from '@agentchat/webui-kit';
import { createAgent, modelPickerPayload, useModelPicker } from 'ac-client-ui-agents/client/api';
import { defaultRpc } from 'ac-client-ui-settings/client/api';

const emit = defineEmits<{ (e: 'saved'): void }>();

const name = ref('');
const system = ref('');
/** 模型单下拉选中值（形态见 modelPickerPayload；'' = 缺省） */
const model = ref('');
const { options: modelOptions, ensureLoaded } = useModelPicker('默认（全局默认模型）');

// 步骤挂载即拉池数据（每次进入重拉——第 2 步新增的连接即时可见）
onMounted(() => ensureLoaded(defaultRpc));

// ── 创建 ──
const creating = ref(false);
const feedback = ref<{ tone: 'ok' | 'error'; text: string } | null>(null);

async function submit(): Promise<void> {
  if (creating.value) return; // 在途守卫：重复提交会建出两个 Agent
  const trimmed = name.value.trim();
  if (!trimmed) { feedback.value = { tone: 'error', text: '请输入 Agent 名称' }; return; }
  creating.value = true;
  feedback.value = null;
  try {
    await createAgent({
      name: trimmed,
      ...modelPickerPayload(model.value),
      ...(system.value.trim() ? { system: system.value.trim() } : {}),
    }, defaultRpc);
    feedback.value = { tone: 'ok', text: `已创建「${trimmed}」——左侧 Agent 列表即刻可见` };
    name.value = '';
    system.value = '';
    emit('saved');
  } catch (err) {
    feedback.value = { tone: 'error', text: `创建失败：${(err as Error).message}` };
  } finally {
    creating.value = false;
  }
}
defineExpose({ submit });
</script>

<template>
  <div class="ag-step">
    <FieldGroup flat>
      <FieldRow label="名称">
        <Input v-model="name" placeholder="如：我的助手" :disabled="creating" @keyup.enter="submit" />
      </FieldRow>
      <FieldRow label="模型">
        <Select :options="modelOptions" :model-value="model" @update:model-value="model = $event" />
      </FieldRow>
      <FieldRow label="人格（可选）">
        <Textarea v-model="system" :rows="4" placeholder="用一段话告诉它你是谁、它该怎么帮你——这就是它的人格。" :disabled="creating" />
      </FieldRow>
    </FieldGroup>
    <FeedbackNotice v-if="feedback" :tone="feedback.tone" :text="feedback.text" />
  </div>
</template>

<style scoped>
.ag-step { display: flex; flex-direction: column; gap: 12px; }
</style>
