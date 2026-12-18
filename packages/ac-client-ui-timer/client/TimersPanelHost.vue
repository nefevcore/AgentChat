<script setup lang="ts">
// ============================================================
// client/TimersPanelHost.vue —— timers aux 选区宿主（A3）
//（宽度绑线 + 通用意图消费〔panel='timers' 帧〕；聚合内容住 TimersPanel。
// cr-1860：选区激活 / 侧栏重开即重载清单——面板 keepAlive 常驻，期间 Agent
// 经 timer 工具增删改的条目否则要等到切 Agent 才上屏）
// ============================================================
import { ref, watch } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import TimersPanel from './TimersPanel.vue';

const ui = useUiStore();
const panelRef = ref<InstanceType<typeof TimersPanel> | null>(null);

// 意图消费（/timer 快捷命令等未来入口）→ 选区切换 + 展开
watch(() => ui.auxIntent, (seq) => {
  if (!seq || ui.auxIntentPanel !== 'timers') return;
  ui.selectAuxPanel('timers');
  ui.applyAuxPanelWidth('timers'); // 按选区形态重整（def.comfyWidth 单源）
  ui.openAux();
});

// 激活重载（选中本选区 / 侧栏由收起转可见且当前选区为本面板）
watch([() => ui.auxPanel, () => ui.auxVisible], ([panel, visible]) => {
  if (visible && panel === 'timers') panelRef.value?.reload();
});
</script>

<template>
  <TimersPanel ref="panelRef" :style="ui.auxPaneStyle" />
</template>

