<script setup lang="ts">
// ============================================================
// client/SchedulePanelHost.vue —— 日程 aux 选区宿主
//（宽度绑线 + 激活重载；内容住 SchedulePanel。keepAlive 常驻期间 Agent 经
// schedule 工具声明 / 撤销的事件，切回选区即重读快照）
// ============================================================
import { ref, watch } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import SchedulePanel from './SchedulePanel.vue';

const ui = useUiStore();
const panelRef = ref<InstanceType<typeof SchedulePanel> | null>(null);

watch([() => ui.auxPanel, () => ui.auxVisible], ([panel, visible]) => {
  if (visible && panel === 'schedule') void panelRef.value?.reload();
});
</script>

<template>
  <SchedulePanel ref="panelRef" :style="ui.auxPaneStyle" />
</template>
