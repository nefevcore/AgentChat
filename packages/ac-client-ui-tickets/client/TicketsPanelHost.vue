<script setup lang="ts">
// ============================================================
// client/TicketsPanelHost.vue —— tickets aux 选区宿主
//（宽度绑线；内容 = TicketsPanel——RPC 驱动自动重拉，无意图消费）
// ============================================================
import { useUiStore } from 'ac-client-ui-layout/client/uiStore.ts';
import TicketsPanel from './TicketsPanel.vue';

const ui = useUiStore();
</script>

<template>
  <TicketsPanel :style="ui.auxPaneStyle" />
</template>
