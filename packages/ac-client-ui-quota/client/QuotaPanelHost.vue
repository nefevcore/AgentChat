<script setup lang="ts">
// ============================================================
// client/QuotaPanelHost.vue —— quota aux 选区宿主
//
// 宽度绑线 + 激活重载（TimersPanelHost 同款）：面板 keepAlive 常驻，选中本选区 /
// 侧栏由收起转可见时重拉读数——额度随 LLM 调用实时变化，常驻旧值会误导。
// ============================================================
import { ref, watch } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import QuotaPanel from './QuotaPanel.vue';

const ui = useUiStore();
const panelRef = ref<InstanceType<typeof QuotaPanel> | null>(null);

watch([() => ui.auxPanel, () => ui.auxVisible], ([panel, visible]) => {
  if (visible && panel === 'quota') panelRef.value?.reload();
});
</script>

<template>
  <QuotaPanel ref="panelRef" :style="ui.auxPaneStyle" />
</template>
