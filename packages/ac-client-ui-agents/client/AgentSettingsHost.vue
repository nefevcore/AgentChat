<script setup lang="ts">
// ============================================================
// client/AgentSettingsHost.vue —— Agent 设置节宿主（settings:section 贡献）
//（M28 P2：原 SettingsPanel 内联 agents 节迁入；M29 P1-3b 编辑编排归域——
// useAgentSettings 本包自足）
//
// 形态（cr-1700 2026-12-12）：「清单 + 表单」单屏双栏——左清单即选即显，右
// 表单分区纵排；容器窄时清单列收成选择条（开合见 ui-settings settingsListForm.css）。此前
// 的列表页 ⇄ 编辑器页切页服务于 tag 时代「一次显式大量」的列表页；tag 退役
// （cr-953 / cr-1082）后配置面只剩几组，换一位 Agent 要「返回 → 点下一行」
// 是纯开销。宿主管五件事：
//   · 取数编排（useAgentSettings）与选中态——「当前是谁」以编排层的 agentId
//     为单一事实源（装载内容到达即有值，失败 / 取消即空），宿主不另持镜像；
//     装载中的那一位经 pendingId 即时高亮（点选有即时反馈）；
//   · 错误就地反馈（FeedbackNotice）；
//   · 未保存守护：换选 / 外部定位（settingsAgentTarget）统一经 mayLeaveEditor
//     确认（壳层关面板 / 切节另有守护，消费 uiStore.agentEditorDirty）；
//   · 撤销（revertAgent）、删除（清单行发起——确认后删；删的是选中位时让给邻居）；
//   · 动作回执（保存成功 toastOk——瞬时反馈归全局 toast）。
// ============================================================
import { computed, onUnmounted, ref, watch } from 'vue';
import { BusyRing, Button, FeedbackNotice, IconAction, toastOk } from '@agentchat/webui-kit';

// 双栏节壳（cr-1803：开合 / 清单列 / 选择条 / 滚动面单源——工作区设置节同款）
import { SettingsListFormLayout } from 'ac-client-ui-settings/client/api';
import AgentPane from './AgentPane.vue';
import AgentListPane from './AgentListPane.vue';
import AgentCreateDialog from './AgentCreateDialog.vue';
import { useAgentSettings } from './useAgentSettings.ts';
import { useRosterCore } from './rosterAccess.ts';
import { avatarUrl } from './rosterApi.ts';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
// 定时任务数据面（M29 P1-3c：timerApi 归 ui-timer——.vue 媒介注入编排
// composable，agents .ts 不直连 domain 行数据面）
import * as timerApi from 'ac-client-ui-timer/client/api';
// 节样式由壳 SettingsListFormLayout 引入（settingsListForm.css 编排 + settingsForm.css 表单体语义——cr-1803）

const settings = useAgentSettings(timerApi);
const roster = useRosterCore();
const ui = useUiStore();

/** 已装载的选中 Agent（'' = 无）——编排层 agentId 的只读投影：装载内容到达即有值 */
const selectedId = computed(() => settings.agentId.value);
/** 装载中的那一位（点选即高亮；装载结束清空） */
const pendingId = ref('');
/** 清单高亮位：装载中优先（点选即时反馈），否则已选中 */
const activeId = computed(() => pendingId.value || selectedId.value);
/** Agent 切换装载中（表单头忙指示——上一位的数据留到新数据到达） */
const switching = ref(false);
/** 保存态（表单头保存钮 spinner——含配置与定时任务） */
const savingConfig = ref(false);
const showCreate = ref(false);
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

const dirty = computed(() => settings.agentDirty.value || settings.agentAssemblyDirty.value);
/** 就地错误（配置动作 / 装配通道——装配错误此前只写不渲染） */
const notice = computed(() => settings.error.value || settings.agentAssemblyError.value);
/** 双栏节壳的清单条目（显示名 · ID；搜索按两者匹配） */
const listItems = computed(() => settings.agents.value.map((a) => {
  const name = a.name || a.id;
  return { id: a.id, searchText: `${name} ${a.id}`, pickerLabel: `${name} · ${a.id}` };
}));

function agentNameOf(id: string): string {
  return settings.agents.value.find((a) => a.id === id)?.name || id;
}

/** 换选的统一闸：有未保存编辑先确认（拒绝 = 原地不动） */
async function mayLeaveEditor(): Promise<boolean> {
  if (!selectedId.value || !dirty.value) return true;
  return (await confirmRef.value?.ask({
    title: '放弃未保存的更改？',
    message: `「${agentNameOf(selectedId.value)}」有未保存的更改，离开后这些更改将丢失。`,
    confirmLabel: '放弃更改并离开',
    danger: true,
  })) ?? false;
}

let openSeq = 0;
/** 守护弹窗在场：期间的再次点选不重复弹（取消后可重点） */
let guarding = false;
/** 选中并装载：配置内容到达编排层即换人（失败 = 无选中，错误经 notice 呈现）。
 *  openSeq：更晚的选中请求到达后，早先那次的结果不再驱动页面。 */
async function selectAgent(agentId: string, opts: { force?: boolean } = {}): Promise<void> {
  if (agentId === activeId.value || guarding) return;
  if (!opts.force && dirty.value) {
    guarding = true;
    const ok = await mayLeaveEditor().finally(() => { guarding = false; });
    if (!ok) return;
  }
  const seq = ++openSeq;
  pendingId.value = agentId;
  switching.value = selectedId.value !== '';
  await settings.loadAgent(agentId);
  if (seq !== openSeq) return; // 已被更晚的选中请求取代
  switching.value = false;
  pendingId.value = '';
}

/** 取消选中（删除后无邻居可接）：编辑态随之清空——「已放弃」的编辑不复活 */
function clearSelection(): void {
  openSeq++; // 作废在途的装载
  switching.value = false;
  pendingId.value = '';
  settings.resetAgent();
}

async function saveAgent(): Promise<void> {
  const target = selectedId.value;
  // 回执用草稿名：保存后清单重拉是异步的，按清单取名会报出改名前的旧名
  const draft = settings.agentRaw.value.name;
  const label = typeof draft === 'string' && draft.trim() ? draft.trim() : agentNameOf(target);
  savingConfig.value = true;
  try {
    if (!(await settings.saveAgent())) return;
    toastOk(`已保存「${label}」的配置`);
    void settings.loadAgents(); // 清单的名称即时反映落盘结果
  } finally {
    savingConfig.value = false;
  }
}

/** 删除（清单行删除钮 / 窄容器选择条）：确认后删。删的是当前选中位时让给邻居
 *  （同位次的下一位，末位则上一位）；删他人不动选中位 */
const deleting = ref(false);
async function removeAgent(target: string): Promise<void> {
  // 确认弹窗 / 删除在途期间的再次点击不重复弹（ask 覆盖会让前一个确认悬而不决）
  if (deleting.value) return;
  deleting.value = true;
  try {
    const confirmed = await confirmRef.value?.ask({
      title: '删除 Agent？',
      message: `确定删除「${agentNameOf(target)}」吗？\n将删除其全部配置、会话历史与凭据，不可恢复。`,
      confirmLabel: '永久删除',
      danger: true,
    });
    if (!confirmed) return;
    const list = settings.agents.value;
    const idx = list.findIndex((a) => a.id === target);
    // 邻居：同位次的下一位，末位则上一位；删到空则无
    const neighbor = idx + 1 < list.length ? list[idx + 1] : idx > 0 ? list[idx - 1] : null;
    if (!(await settings.removeAgent(target))) return; // 失败：错误经 notice 呈现，选中位不动
    if (selectedId.value !== target) return; // 删的不是选中位，或删除在途时已换选
    clearSelection();
    if (neighbor) void selectAgent(neighbor.id, { force: true });
  } finally {
    deleting.value = false;
  }
}

/** 头像上传成功（AgentPane avatar-changed）：名册（侧栏 / 会话 / 气泡）经 store
 *  改写 URL 强制 <img> 重取；清单条目同步。
 *  版本来自上传响应（cr-82）——版本化 URL 恒 immutable 缓存。present=false（删除）
 *  分支 cr-1721 起无发送方（表单头「移除头像」钮退役）——通道与后端删除接口
 *  保留，待头像方案重议。 */
function onAgentAvatarChanged(agentId: string, present: boolean, version?: string) {
  roster.refreshAvatar(agentId, present, version);
  const i = settings.agents.value.findIndex((a) => a.id === agentId);
  if (i === -1) return;
  settings.agents.value[i] = {
    ...settings.agents.value[i],
    ...(present ? { avatar: avatarUrl(agentId, version) } : { avatar: null }),
  };
}

/** 新建成功回执（弹窗自管提交与失败呈现，cr-1726）：清单重拉后新建即选中——
 *  服务端派生 id 经回执带回；新建无编辑可丢，免离开确认 */
async function onAgentCreated(id: string): Promise<void> {
  await settings.loadMeta();
  if (id) await selectAgent(id, { force: true });
}

// 节挂载即装载元数据（M28 P2.5：清单 / 模型字段的数据此前无人装载）
void settings.loadMeta();
/** 首次进入未带定位目标：自动选中清单首位——表单即有内容，不必先点一下。
 *  只做一次：装载失败不重试成环（错误经 notice 呈现，用户可再点选）。 */
let autoSelected = false;
watch(() => settings.agents.value, (list) => {
  if (autoSelected || list.length === 0) return;
  autoSelected = true;
  if (activeId.value === '') void selectAgent(list[0]!.id, { force: true });
}, { immediate: true });

// 节卸载：撤 wire 订阅 + 重置编辑态 + 清壳层 dirty 发布（卸载后无编辑在场）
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
// 变化即选中对应 Agent。走 selectAgent——携带数据装载与未保存守护
// （同 id 守卫：已选中该 Agent 则不动）。
watch(
  () => [ui.globalSettingsVisible, ui.settingsAgentTarget] as const,
  ([visible, target]) => {
    if (visible && target) void selectAgent(target);
  },
  { immediate: true },
);
</script>

<template>
  <!-- 双栏节壳（cr-1803：开合 / 清单列 / 选择条 / 滚动面归 SettingsListFormLayout——
       与工作区设置节同一份编排；本宿主只剩选中编排、未保存守护、新建 / 删除。
       清单搜索由壳过滤——「新建」钮经 list-head 插槽补位 -->
  <SettingsListFormLayout
    :items="listItems"
    :active-id="activeId"
    search-placeholder="搜索 Agent"
    item-noun="Agent"
    :has-selection="!!selectedId"
    empty-selection-text="选择一个 Agent 查看与编辑配置"
    @select="selectAgent($event)"
  >
    <template #notice>
      <FeedbackNotice v-if="notice" :text="notice" tone="error" />
    </template>
    <template #list-head-suffix>
      <Button variant="ghost" size="sm" icon="plus" title="新建 Agent" aria-label="新建 Agent" @click="showCreate = true" />
    </template>
    <template #row="{ item, active }">
      <AgentListPane
        :agent="settings.agents.value.find((a) => a.id === item.id)!"
        :pools="settings.pools.value"
        :active="active"
        @select="selectAgent($event)"
        @delete="removeAgent"
      />
    </template>
    <template #picker-suffix>
      <Button variant="ghost" size="sm" icon="plus" @click="showCreate = true">新建</Button>
      <!-- 清单列收起时行内删除不可达——对所选 Agent 的删除入口留在选择条 -->
      <IconAction icon="trash" label="删除所选 Agent" :disabled="!selectedId" @click="removeAgent(selectedId)" />
    </template>
    <template #empty>
      <div class="as-empty">
        <BusyRing v-if="settings.loading.value" :size="16" label="加载 Agent 清单" />
        <template v-else>
          <span>暂无 Agent</span>
          <Button variant="primary" size="sm" icon="plus" @click="showCreate = true">新建第一个 Agent</Button>
        </template>
      </div>
    </template>
        <AgentPane
          v-if="selectedId"
          :agent-id="selectedId"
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
          :schema-units="settings.schemaUnits.value"
          :global-settings="settings.globalSettings.value"
          :saving="savingConfig"
          :switching="switching"
          :dirty="dirty"
          @update:raw="settings.agentRaw.value = $event"
          @update:sys-content="settings.sysContent.value = $event"
          @update:sys-enabled="settings.sysEnabled.value = $event"
          @update:agent-content="settings.agentContent.value = $event"
          @update:agent-enabled="settings.agentEnabled.value = $event"
          @update:timers="settings.agentTimers.value = $event"
          @revert="settings.revertAgent()"
          @save="saveAgent"
          @avatar-changed="onAgentAvatarChanged"

        />
  </SettingsListFormLayout>
  <AgentCreateDialog :visible="showCreate" @close="showCreate = false" @created="onAgentCreated" />
  <ConfirmDialog ref="confirmRef" />
</template>
