<script setup lang="ts">
// ============================================================
// SettingsOverlayHost.vue —— settings 基础件的 overlay 席位宿主：
// 挂载 SettingsPanel，绑线经 ui store 直连；根级零包裹
// （不新增 DOM 节点，DOM 结构不变）
// ============================================================
import SettingsPanel from './components/SettingsPanel.vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';

const ui = useUiStore();
</script>

<template>
  <!-- 全局配置面板（含 Agent 设置） -->
  <SettingsPanel
    :visible="ui.globalSettingsVisible"
    :initial-agent-id="ui.settingsAgentTarget"
    :initial-section="ui.settingsSectionTarget"
    @close="ui.closeSettings"
  />
</template>
