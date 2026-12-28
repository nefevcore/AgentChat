// ============================================================
// client/monitorState.ts —— 监控视图模块级开关
//
// 入口动作（活动栏）与 main 席位 active 谓词共读同一响应式源。
// 打开时收主区覆盖层（矩阵 / pair / subagent）再置位；窄屏走 push 页。
// ============================================================
import { ref } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';

export const monitorVisible = ref(false);

function uiStore(): ReturnType<typeof useUiStore> | null {
  try {
    return useUiStore();
  } catch {
    // pinia 未装配（裸 boot 测试）——开关仍可翻，布局态略过
    return null;
  }
}

export function openMonitorView(): void {
  const ui = uiStore();
  ui?.exitOverlays();
  monitorVisible.value = true;
  ui?.pushMainIfNarrow();
}

/** 关闭监控视图（显式关闭：窄屏 push 页同时交还 root 列表页） */
export function closeMonitorView(): void {
  monitorVisible.value = false;
  uiStore()?.closeMobileMain();
}

export function toggleMonitorView(): void {
  if (monitorVisible.value) closeMonitorView();
  else openMonitorView();
}
