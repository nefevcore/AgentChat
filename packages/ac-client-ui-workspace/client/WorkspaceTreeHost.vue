<script setup lang="ts">
// ============================================================
// client/WorkspaceTreeHost.vue —— workspace 域 aside 席位选区宿主
//（aside = 第四层右侧区域；宽度/预览绑线经 ui store 直连，DOM 结构不变
//〔零包裹纪律〕；收起走 rail 二次点击 / 窄屏 Sheet 关闭）
// previewFile 携带树基准上下文（agentId/conversationId）——
// 树随会话定位后点击路径相对基准，预览读面同基准推导。
// ============================================================
import WorkspaceTree from './WorkspaceTree.vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';

const ui = useUiStore();

function onPreviewFile(path: string, agentId: string, conversationId: string) {
  ui.openPreview(path, agentId, conversationId);
}
</script>

<template>
  <WorkspaceTree
    :style="ui.auxPaneStyle"
    @preview-file="onPreviewFile"
  />
</template>
