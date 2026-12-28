<!-- ============================================================
  ReadOnlySection.vue —— 设置「只读会话模式」节（cr-2161 / S1）

  settings:section 贡献（section: 'readonlyMode'，order 14，group main）。
  单开关：开启后所有会话输入栏禁用发送（只看不写）。
  ============================================================ -->
<script setup lang="ts">
import { Checkbox, FieldGroup, FieldRow, toastOk } from '@agentchat/webui-kit';
import { readonlyMode, setReadonlyMode } from './readonlyMode.ts';

function update(on: boolean): void {
  setReadonlyMode(on);
  toastOk(on ? '已开启只读会话模式' : '已关闭只读会话模式', { key: 'readonly-mode' });
}
</script>

<template>
  <div class="readonly-section">
    <FieldGroup>
      <FieldRow label="只读会话模式" description="开启后会话输入栏禁用（不能发送消息/附件），适合旁观或防止误操作；不影响查看历史与事件流">
        <Checkbox :model-value="readonlyMode" @update:model-value="update($event)">禁止发送消息</Checkbox>
      </FieldRow>
    </FieldGroup>
  </div>
</template>

<style scoped>
.readonly-section { display: flex; flex-direction: column; gap: var(--space-4); }
</style>
