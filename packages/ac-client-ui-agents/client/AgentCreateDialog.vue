<script setup lang="ts">
// ============================================================
// AgentCreateDialog.vue —— 新建 Agent 弹窗（cr-1700 2026-12-12）
//
// 自 AgentListPane 上提为独立件：清单列的「新建」与窄容器选择条的「新建」
// 两个入口共用；零 Agent 空态（清单列不在场）也要能新建——弹窗归属随之上移。
// 表单 = kit Modal + FieldGroup flat（cr-1725：平铺形态——弹窗面板自身已是成框面，
// 组不自框、不画行间线；cr-1699 曾把它随设置表单收编成分组列表，但弹窗里只有
// 一个表单、组不承载分组信息，只剩框中框）。字段说明不常驻：创建时字段语义自明，
// 「可选 / 留空自动生成」进标签与占位符（占位符恰在需要提示的空值态可见；常驻
// 说明是设置页形态）。
// 模型 = 单下拉按连接分组（cr-1723：连接 × 模型双下拉合并；数据面与窄容器快建弹窗
// 共用 modelPicker，选项表与 Agent 设置模型行同源）。
// 提交只 emit 载荷（创建编排归宿主——失败经宿主 notice 就地呈现）。
// ============================================================
import { ref, watch } from 'vue';
import { Button, FieldGroup, FieldRow, Input, Modal, Select } from '@agentchat/webui-kit';
import { defaultRpc } from 'ac-client-ui-settings/client/api';
import { modelPickerPayload, useModelPicker } from './modelPicker.ts';
import type { CreateAgentPayload } from './useAgentSettings.ts';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'create', payload: CreateAgentPayload): void;
}>();

const draftName = ref('');
const draftId = ref('');
/** 模型单下拉选中值（形态见 modelPickerPayload；'' = 缺省） */
const draftModel = ref('');
const createError = ref('');
const { options: modelOptions, ensureLoaded } = useModelPicker('默认（全局默认模型）');

// 打开即重置草稿并拉模型选项（每次打开重拉——「模型管理」里的变更即时可见）
watch(() => props.visible, (open) => {
  if (!open) return;
  draftName.value = '';
  draftId.value = '';
  draftModel.value = '';
  createError.value = '';
  ensureLoaded(defaultRpc);
}, { immediate: true });

function submit() {
  const name = draftName.value.trim();
  if (!name) { createError.value = '请输入 Agent 名称'; return; }
  const id = draftId.value.trim();
  const payload: CreateAgentPayload = { name, ...(id ? { id } : {}), ...modelPickerPayload(draftModel.value) };
  emit('create', payload);
  emit('close');
}
</script>

<template>
  <Modal :visible="visible" title="新建 Agent" :width="460" :z-index="1200" @close="emit('close')">
    <div class="acd-form">
      <FieldGroup flat>
        <FieldRow label="名称">
          <Input v-model="draftName" placeholder="如：ABAP 开发顾问" @keyup.enter="submit" />
        </FieldRow>
        <FieldRow label="ID（可选）">
          <Input v-model="draftId" placeholder="留空则按名称自动生成" />
        </FieldRow>
        <FieldRow label="模型">
          <Select :options="modelOptions" :model-value="draftModel" @update:model-value="draftModel = $event" />
        </FieldRow>
      </FieldGroup>
      <div v-if="createError" class="acd-error">{{ createError }}</div>
    </div>
    <template #footer>
      <Button variant="ghost" @click="emit('close')">取消</Button>
      <Button variant="primary" @click="submit">创建</Button>
    </template>
  </Modal>
</template>

<style scoped>
.acd-form { padding: 20px; display: flex; flex-direction: column; gap: 8px; }
.acd-error { color: var(--err); font-size: var(--fs-sm); }
</style>
