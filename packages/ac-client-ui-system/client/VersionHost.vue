<script setup lang="ts">
// ============================================================
// client/VersionHost.vue —— system 域 overlay 席位宿主
// 绑线经 ui store 直连；根节点直出 VersionDialog（席位零包裹，不增设 DOM 层）
// ============================================================
import VersionDialog from './VersionDialog.vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';

const ui = useUiStore();
</script>

<template>
  <!-- 版本信息弹窗 -->
  <VersionDialog :visible="ui.versionVisible" @close="ui.closeVersion" />
</template>
