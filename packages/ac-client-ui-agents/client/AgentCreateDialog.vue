<script setup lang="ts">
// ============================================================
// AgentCreateDialog.vue —— 新建 Agent 弹窗（cr-1700 2026-12-12）
//
// 新建 Agent 的唯一实现（cr-1726：聊天名册〔AgentList〕内联的快建弹窗退役，
// 与 Agent 设置清单列共用本件——两个入口只差「创建之后做什么」，经 created
// 事件交回宿主：设置节重拉清单并选中新 Agent，名册重拉名册）。
// 表单 = kit Modal + FieldGroup flat（cr-1725：平铺形态——弹窗面板自身已是成框面，
// 组不自框、不画行间线；cr-1699 曾把它随设置表单收编成分组列表，但弹窗里只有
// 一个表单、组不承载分组信息，只剩框中框）。字段说明不常驻：创建时字段语义自明，
// 「可选 / 留空自动生成」进标签与占位符（占位符恰在需要提示的空值态可见；常驻
// 说明是设置页形态）。
// 字段皆可省（cr-1727）：名称非必填（未命名身份在名册 / 表单头回落显示 ID），但名称与
// ID 至少填一项；名称唯一 / ID 已占用 / ID 词法由服务端写面闸裁决（单源），失败就地呈现。
// 模型 = 单下拉按连接分组（cr-1723：连接 × 模型双下拉合并；数据面 modelPicker，
// 选项表与 Agent 设置模型行同源）。
// 提交自管（cr-1726）：弹窗自己调 agents/create——创建钮忙态 + 在途守卫（重复
// 提交会建出两个 Agent）；失败就地呈现且不关窗（输入保留，可改可重试）；成功才
// 关窗并 emit created（服务端派生 id）。
// ============================================================
import { ref, watch } from 'vue';
import { Button, FieldGroup, FieldRow, Input, Modal, Select } from '@agentchat/webui-kit';
import { defaultRpc } from 'ac-client-ui-settings/client/api';
import { createAgent } from './rosterApi.ts';
import { modelPickerPayload, useModelPicker } from './modelPicker.ts';
import type { CreateAgentPayload } from './useAgentSettings.ts';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'created', agentId: string): void;
}>();

const draftName = ref('');
const draftId = ref('');
/** 模型单下拉选中值（形态见 modelPickerPayload；'' = 缺省） */
const draftModel = ref('');
const createError = ref('');
/** 创建在途（创建钮忙态——同时是在途守卫：回车提交不经钮的禁用态） */
const creating = ref(false);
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

async function submit() {
  if (creating.value) return; // 在途守卫：重复提交会创建两个 Agent
  const name = draftName.value.trim();
  const id = draftId.value.trim();
  if (!name && !id) { createError.value = '名称与 ID 至少填一项'; return; }
  const payload: CreateAgentPayload = { ...(name ? { name } : {}), ...(id ? { id } : {}), ...modelPickerPayload(draftModel.value) };
  creating.value = true;
  createError.value = '';
  try {
    const r = await createAgent(payload, defaultRpc);
    emit('created', r.agentId ?? '');
    emit('close');
  } catch (e) {
    createError.value = `创建失败: ${(e as Error).message}`;
  } finally {
    creating.value = false;
  }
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
          <Input v-model="draftId" placeholder="留空则按名称自动生成" @keyup.enter="submit" />
        </FieldRow>
        <FieldRow label="模型">
          <Select :options="modelOptions" :model-value="draftModel" @update:model-value="draftModel = $event" />
        </FieldRow>
      </FieldGroup>
      <div v-if="createError" class="acd-error">{{ createError }}</div>
    </div>
    <template #footer>
      <Button variant="ghost" @click="emit('close')">取消</Button>
      <Button variant="primary" :loading="creating" @click="submit">创建</Button>
    </template>
  </Modal>
</template>

<style scoped>
.acd-form { padding: 20px; display: flex; flex-direction: column; gap: 8px; }
.acd-error { color: var(--err); font-size: var(--fs-sm); }
</style>
