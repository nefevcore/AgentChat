<!-- ============================================================
  NotifyPrefsSection.vue —— 设置「通知」节（cr-2160 / R9）

  settings:section 贡献（section: 'notifyPrefs'，order 13，group main）。
  两键：通知总开关 / 锁屏隐藏内容——localStorage + 安卓壳桥按宿主状态镜像。
  ============================================================ -->
<script setup lang="ts">
import { ref } from 'vue';
import { Checkbox, FieldGroup, FieldRow, toastOk } from '@agentchat/webui-kit';
import { loadNotifyPrefs, saveNotifyPrefs } from './notifyPrefs.ts';

const prefs = ref(loadNotifyPrefs());

function update(key: 'enabled' | 'hideContent', value: boolean): void {
  prefs.value = { ...prefs.value, [key]: value };
  saveNotifyPrefs(prefs.value);
  toastOk('已保存', { key: 'notify-prefs' });
}
</script>

<template>
  <div class="notify-section">
    <FieldGroup>
      <FieldRow label="通知总开关" description="关闭后后台/锁屏不弹系统通知（私信到达与会话收束）">
        <Checkbox :model-value="prefs.enabled" @update:model-value="update('enabled', $event)">启用系统通知</Checkbox>
      </FieldRow>
      <FieldRow label="锁屏隐藏内容" description="页面在后台时通知正文改为通用提示，避免旁人看到消息内容">
        <Checkbox :model-value="prefs.hideContent" :disabled="!prefs.enabled" @update:model-value="update('hideContent', $event)">隐藏通知内容</Checkbox>
      </FieldRow>
    </FieldGroup>
  </div>
</template>

<style scoped>
.notify-section { display: flex; flex-direction: column; gap: var(--space-4); }
</style>
