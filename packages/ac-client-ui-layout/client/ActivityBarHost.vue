<script setup lang="ts">
// ============================================================
// client/ActivityBarHost.vue —— activity-bar 席位宿主
// 绑线经 ui store 直连（pinia——本包 owning），DOM 结构不变
// 〔零包裹纪律〕；viewer 端点 id 单源住 ac-client-runtime。
// ============================================================
import ActivityBar from './ActivityBar.vue';
import { useUiStore } from './uiStore.ts';
import { VIEWER_ID } from 'ac-client-runtime';

const ui = useUiStore();
</script>

<template>
  <ActivityBar
    :primary-visible="ui.primaryVisible"
    :primary-panel="ui.primaryPanel"
    @open-primary-panel="ui.openPrimaryPanel"
    @open-global-settings="ui.openGlobalSettings"
    @open-agent-settings="ui.openAgentSettings(VIEWER_ID)"
    @show-version="ui.openVersion"
  />
</template>
