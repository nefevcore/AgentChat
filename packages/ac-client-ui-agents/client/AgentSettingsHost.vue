<script setup lang="ts">
// ============================================================
// client/AgentSettingsHost.vue —— Agent 设置节宿主（settings:section 贡献）
//（M28 P2：原 SettingsPanel 内联 agents 节迁入；M29 P1-3b 编辑编排归域——
// useAgentSettings 本包自足，保存钮随编辑器内迁）
//
// 形态（cr-1687 2026-12-10）：列表页 ⇄ 编辑器页，切页即切组件——页头 / 搜索 /
// 行卡归 AgentListPane，页签表单归 AgentPane。宿主只管四件事：
//   · 取数编排（useAgentSettings）与跨页状态（当前编辑的 Agent）；
//   · 错误就地反馈（FeedbackNotice——此前 load / save 失败只写 error 从不渲染）；
//   · 离开编辑器的未保存守护：返回列表 / 上下切换 / 外部定位（settingsAgentTarget）
//     统一经 mayLeaveEditor 确认——此前这几条路径直接丢编辑（仅壳层关面板 /
//     切节有守护）；
//   · 动作回执（保存成功 toastOk——瞬时反馈归全局 toast）。
// 编辑态语义：离开编辑器即重置（resetAgent——再进入恒重读，外部变更不滞留）。
// ============================================================
import { computed, onUnmounted, ref, watch } from 'vue';
import { FeedbackNotice, toastOk } from '@agentchat/webui-kit';
import AgentPane from './AgentPane.vue';
import AgentListPane from './AgentListPane.vue';
import { useAgentSettings, type CreateAgentPayload } from './useAgentSettings.ts';
import { useRosterCore } from './rosterAccess.ts';
import { avatarUrl } from './rosterApi.ts';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
// 定时任务数据面（M29 P1-3c：timerApi 归 ui-timer——.vue 媒介注入编排
// composable，agents .ts 不直连 domain 行数据面）
import * as timerApi from 'ac-client-ui-timer/client/api';
// 节共享样式（两页同构的页头 / 横幅 / 行卡 / 空态——非 scoped，宿主引入一次）
import './agentSettings.css';

const settings = useAgentSettings(timerApi);
const roster = useRosterCore();
const ui = useUiStore();

/** 当前编辑的 Agent（'' = 列表页） */
const editingAgent = ref('');
/** Agent 切换装载中（编辑器页头的忙指示——上一位的数据留到新数据到达） */
const switching = ref(false);
/** 保存态（AgentPane 保存钮 spinner——含配置与定时任务） */
const savingConfig = ref(false);
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

const dirty = computed(() => settings.agentDirty.value || settings.agentAssemblyDirty.value);
/** 就地错误（配置动作 / 装配通道——装配错误此前只写不渲染） */
const notice = computed(() => settings.error.value || settings.agentAssemblyError.value);

function agentNameOf(id: string): string {
  return settings.agents.value.find((a) => a.id === id)?.name || id;
}

/** 离开当前编辑器的统一闸：有未保存编辑先确认（拒绝 = 原地不动） */
async function mayLeaveEditor(): Promise<boolean> {
  if (!editingAgent.value || !dirty.value) return true;
  return (await confirmRef.value?.ask({
    title: '放弃未保存的更改？',
    message: `「${agentNameOf(editingAgent.value)}」有未保存的更改，离开后这些更改将丢失。`,
    confirmLabel: '放弃更改并离开',
    danger: true,
  })) ?? false;
}

/** 进入编辑器：装载成功才切页（失败 = 回列表，错误经 notice 呈现）。
 *  openSeq：更晚的进入请求到达后，早先那次的结果不再驱动页面。 */
let openSeq = 0;
async function openAgentEditor(agentId: string, opts: { force?: boolean } = {}): Promise<void> {
  if (agentId === editingAgent.value) return;
  const seq = ++openSeq;
  if (!opts.force && !(await mayLeaveEditor())) return;
  switching.value = editingAgent.value !== '';
  const ok = await settings.loadAgent(agentId);
  if (seq !== openSeq) return; // 已被更晚的进入请求取代
  switching.value = false;
  // 失败时编辑态已被清空（含上一位）——无论从列表还是上下切换进入，都回列表
  editingAgent.value = ok ? agentId : '';
}

function leaveEditor(): void {
  openSeq++; // 作废在途的进入请求
  switching.value = false;
  settings.resetAgent();
  editingAgent.value = '';
}

async function backToAgentList(): Promise<void> {
  if (!(await mayLeaveEditor())) return;
  leaveEditor();
}

async function saveAgent(): Promise<void> {
  const target = editingAgent.value;
  savingConfig.value = true;
  try {
    if (!(await settings.saveAgent())) return;
    toastOk(`已保存「${agentNameOf(target)}」的配置`);
    void settings.loadAgents(); // 列表的名称 / 档位徽章即时反映落盘结果
  } finally {
    savingConfig.value = false;
  }
}
async function saveTimers(): Promise<void> {
  savingConfig.value = true;
  try {
    if (await settings.saveTimers()) toastOk('定时任务已保存');
  } finally {
    savingConfig.value = false;
  }
}

/** 头像上传 / 删除成功（AgentPane avatar-changed）：名册（侧栏 / 会话 / 气泡）经
 *  store 改写 URL 强制 <img> 重取；列表 brief 同步，返回列表即时可见。
 *  版本来自上传响应（cr-82）——版本化 URL 恒 immutable 缓存。 */
function onAgentAvatarChanged(agentId: string, present: boolean, version?: string) {
  roster.refreshAvatar(agentId, present, version);
  const i = settings.agents.value.findIndex((a) => a.id === agentId);
  if (i === -1) return;
  settings.agents.value[i] = {
    ...settings.agents.value[i],
    ...(present ? { avatar: avatarUrl(agentId, version) } : { avatar: null }),
  };
}

async function createAgent(payload: CreateAgentPayload): Promise<void> {
  const id = await settings.createAgent(payload);
  // 新建即进入（服务端派生 id——未命名的也能直进编辑器）；新建无编辑可丢，免离开确认
  if (id) await openAgentEditor(id, { force: true });
}
async function removeAgent(agentId: string): Promise<void> {
  if (await settings.removeAgent(agentId) && editingAgent.value === agentId) leaveEditor();
}

// 节挂载即装载元数据（M28 P2.5：列表 / 模型页签数据此前无人装载）
void settings.loadMeta();
// 节卸载：撤 wire 订阅 + 重置编辑态（「已放弃」的编辑不复活）+
// 清壳层 dirty 发布（设置壳关闭守护消费此标志——卸载后无编辑在场）
onUnmounted(() => {
  settings.disposeWs();
  settings.disposeOpen();
  settings.disposeEpoch();
  settings.resetAgent();
  ui.agentEditorDirty = false;
});
// 编辑 dirty 发布（壳层关闭 / 切节守护的跨包数据源——编辑编排归域后
// 壳不引编辑态，经 uiStore 单向发布）
watch(
  dirty,
  (value) => { ui.agentEditorDirty = value; },
  { immediate: true },
);

// 入口定位（聊天页 / 侧边栏「Agent 配置」）：uiStore.settingsAgentTarget
// 变化即进入对应编辑器。走 openAgentEditor——携带 loadAgent 数据装载与
// 未保存守护（同 id 守卫：已在编辑该 Agent 则不动）。
watch(
  () => [ui.globalSettingsVisible, ui.settingsAgentTarget] as const,
  ([visible, target]) => {
    if (visible && target) void openAgentEditor(target);
  },
  { immediate: true },
);
</script>

<template>
  <div class="as-root" :class="{ 'is-editing': editingAgent !== '' }">
    <FeedbackNotice v-if="notice" class="as-notice" :text="notice" tone="error" />
    <AgentPane
      v-if="editingAgent"
      :agent-id="editingAgent"
      :agents="settings.agents.value"
      :rows="settings.agentRows.value"
      :raw="settings.agentRaw.value"
      :effective="settings.agentEffective.value"
      :sys-content="settings.sysContent.value"
      :sys-enabled="settings.sysEnabled.value"
      :agent-content="settings.agentContent.value"
      :agent-enabled="settings.agentEnabled.value"
      :timers="settings.agentTimers.value"
      :llm-schemas="settings.llmSchemas.value"
      :pools="settings.pools.value"
      :saving="savingConfig"
      :switching="switching"
      :dirty="dirty"
      @update:raw="settings.agentRaw.value = $event"
      @update:sys-content="settings.sysContent.value = $event"
      @update:sys-enabled="settings.sysEnabled.value = $event"
      @update:agent-content="settings.agentContent.value = $event"
      @update:agent-enabled="settings.agentEnabled.value = $event"
      @update:timers="settings.agentTimers.value = $event"
      @switch="(id: string) => openAgentEditor(id)"
      @back="backToAgentList"
      @save="saveAgent"
      @save-timers="saveTimers"
      @avatar-changed="onAgentAvatarChanged"
    />
    <AgentListPane
      v-else
      :agents="settings.agents.value"
      :pools="settings.pools.value"
      :loading="settings.loading.value"
      @edit="openAgentEditor($event)"
      @create="createAgent"
      @delete="removeAgent"
    />
    <ConfirmDialog ref="confirmRef" />
  </div>
</template>
