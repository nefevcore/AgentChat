<!-- PanelDock.vue —— 自定义面板 dock 卡（composer 上方，order 13 = 表单卡之后、审批卡之前）
  数据面：chatStore.panels（当前会话键路由的面板列，升序）取首张；类型 → 组件经
  panel:view 席位解析面（resolvePanelView）选举——域行贡献组件以 props
  { interaction, api } 渲染（api = chatStore.panelApi 窄化桥：reply / act /
  callTool / followUp 全绑本卡 id）。无贡献 → 降级说明卡（类型 + 通用 JSON
  props + 最小 关闭 / 提交 钮）——面板行卸载 / 域行未装载时 Agent 开的卡仍
  可作答（I3：工具无 UI 也可用）。
  头部 × = cancelled（Agent 收到「用户关闭了面板」）；同会话其余面板排队计数。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, DockCard, IconAction, Tooltip } from '@agentchat/webui-kit';
import { useChatStore } from './chatStore.ts';
import { resolvePanelView } from './panelViews.ts';
import type { PanelApi, PanelUiState } from './chatOps.ts';

const chatStore = useChatStore();
const panel = computed<PanelUiState | null>(() => chatStore.panels[0] ?? null);
const view = computed(() => resolvePanelView(panel.value?.panelType));
/** 同会话排队中的其他面板（先发起先答） */
const queueBehind = computed(() => Math.max(0, chatStore.panels.length - 1));

/**
 * 窄化桥按 interaction_id 缓存：updated 帧换身（props 补丁）只换 interaction，
 * api 对象 identity 不变——贡献组件 watch(api) 不被无谓触发；卡出列即清。
 */
const apiById = new Map<string, PanelApi>();
const api = computed<PanelApi | null>(() => {
  const it = panel.value;
  if (!it) return null;
  let a = apiById.get(it.interaction_id);
  if (!a) {
    a = chatStore.panelApi(it);
    apiById.set(it.interaction_id, a);
  }
  return a;
});

/** 收起态：只留头部条（不遮挡会话流）；换卡复位 */
const minimized = ref(false);
watch(panel, (cur, prev) => {
  if (cur?.interaction_id !== prev?.interaction_id) {
    minimized.value = false;
    if (prev) apiById.delete(prev.interaction_id);
  }
});

/** 降级卡原始数据（面板 props 通用呈现；stringify 失败回落 String） */
const propsJson = computed(() => {
  const p = panel.value?.props;
  try { return JSON.stringify(p ?? {}, null, 2); } catch { return String(p ?? ''); }
});
const eyebrow = computed(() => `面板 · ${panel.value?.agent_id || 'Agent'}`);
/** 头部图标：贡献 def 自带优先，缺省 app-window（通用面板位） */
const icon = computed(() => view.value?.icon ?? 'app-window');

/** 关闭 = cancelled（Agent 收到通知并关卡） */
function cancel(): void {
  api.value?.reply({ outcome: 'cancelled' });
}
/** 降级卡最小提交：无组件可收集结构化答案，只送 submitted 让 Agent 继续 */
function submit(): void {
  api.value?.reply({ outcome: 'submitted' });
}
</script>

<template>
  <Transition name="pd-card-in" appear>
    <DockCard
      v-if="panel && api"
      class="panel-dock"
      collapsible
      :open="!minimized"
      @toggle="(o) => (minimized = !o)"
      :icon="icon"
      :eyebrow="eyebrow"
    >
      <template #actions>
        <Tooltip text="关闭面板（视为取消，Agent 会收到通知）" placement="bottom">
          <IconAction icon="x" :size="13" label="关闭面板（视为取消，Agent 会收到通知）" suppress-title @click="cancel" />
        </Tooltip>
      </template>
      <h3 class="pd-title">{{ panel.title }}</h3>
      <div class="pd-body">
        <!-- 域行贡献组件：props { interaction, api }（panel:view 契约，cr-2120） -->
        <component v-if="view" :is="view.component" :interaction="panel" :api="api" />
        <!-- 降级说明卡：该类型无渲染组件（域行未装载）——原始数据仍可见、仍可作答 -->
        <div v-else class="pd-fallback">
          <div class="pd-hint">该面板类型 {{ panel.panelType }} 无渲染组件（域行未装载）——以下为原始数据</div>
          <pre class="pd-props">{{ propsJson }}</pre>
          <div class="pd-fallback-actions">
            <Button size="sm" class="pd-close" @click="cancel">关闭</Button>
            <Button variant="primary" size="sm" @click="submit">提交</Button>
          </div>
        </div>
      </div>
      <footer v-if="queueBehind > 0" class="pd-footer">还有 {{ queueBehind }} 张面板排队</footer>
    </DockCard>
  </Transition>
</template>

<style scoped>
.panel-dock { flex-shrink: 0; }
.pd-title {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  line-height: 20px;
  color: var(--text-1);
  word-break: break-word;
}
/* 面板体限高内滚：dock 卡自 composer 列向上生长，体量过大会把 DockCard 头部
  （折叠 / 关闭）顶出视口并挤没会话流——贡献组件与降级数据同一限高（表单卡同口径） */
.pd-body {
  margin-top: 6px;
  max-height: min(36vh, 300px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.pd-fallback { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.pd-hint { font-size: var(--fs-sm); color: var(--text-2); }
.pd-props {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  line-height: 18px;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.pd-fallback-actions { display: flex; justify-content: flex-end; gap: 6px; }
/* 关闭钮 hover 保中性 text-1（kit ghost hover 落 --primary 会与「提交」实底同色相） */
.pd-fallback-actions .pd-close:hover:not(:disabled) { color: var(--text-1); }
.pd-footer {
  margin-top: 4px;
  color: var(--text-3);
  font-size: var(--fs-sm);
  line-height: 22px;
}
.pd-card-in-enter-active { transition: opacity 0.16s var(--ease-out), transform 0.16s var(--ease-out); }
.pd-card-in-enter-from { opacity: 0; transform: translateY(6px); }
</style>
