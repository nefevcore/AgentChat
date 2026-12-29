<script setup lang="ts">
// ============================================================
// InboundChannelsHost.vue —— 「入向通道」节的通道清单宿主（settings:section 贡献）
//
// 清单行 = 每条配置通道 + 运行态（在跑 / 已停用 / 适配器未知 / 凭据不可用 /
// 职位不可用——「配了没起」在面板可见，不只在日志里）；编辑弹窗体 = ChannelForm。
// 读：inbound/channels（运行态）+ config/get（原值，编辑对象）；写：config/set
// inbound.channels 整值（热生效）。总开关与判定职位不在本件——声明组由面板壳
// 追加在本组件之后（DeclaredGroupsSection）。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import { Button, FeedbackNotice, Modal, StatusDot, toastError, toastOk } from '@agentchat/webui-kit';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import { fetchAgents, fetchInboundChannels, fetchRawChannels, saveChannels, type InboundChannelsView } from './inboundApi.ts';
import { emptyDraft, entryOf, splitLines, statusOf, type ChannelEntry, type ChannelState } from './channelModel.ts';
import ChannelForm from './ChannelForm.vue';

const view = ref<InboundChannelsView | null>(null);
const raw = ref<unknown[]>([]);
const agents = ref<Array<{ id: string; name?: string }>>([]);
const loading = ref(true);
const loadError = ref('');
const saving = ref(false);
/** 编辑位：null = 关闭；-1 = 新建；≥ 0 = 编辑该下标 */
const editing = ref<number | null>(null);
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

const entries = computed(() => raw.value.map(entryOf));
const channelIds = computed(() => entries.value.filter((e) => !e.broken).map((e) => e.draft.id));
const NEW_ENTRY: ChannelEntry = { draft: emptyDraft(), broken: false };
const editingEntry = computed<ChannelEntry | null>(() => {
  if (editing.value === null) return null;
  return editing.value < 0 ? NEW_ENTRY : (entries.value[editing.value] ?? NEW_ENTRY);
});
/** 撞名闸的「其余通道」：排除正在编辑的下标 */
const otherIds = computed(() => entries.value
  .filter((e, i) => i !== editing.value && !e.broken)
  .map((e) => e.draft.id));
const statesById = computed(() => new Map((view.value?.channels ?? []).map((s) => [s.id, s])));

/** 行缺席（运行态不可用）= 中性态；在场按 statusOf（文字 + 颜色双通道） */
function stateOf(e: ChannelEntry): { dot: 'ok' | 'err' | 'idle'; text: string } {
  if (view.value === null) return { dot: 'idle', text: '运行态不可用' };
  const s: ChannelState = statesById.value.get(e.draft.id)
    ?? { id: e.draft.id, adapter: e.draft.adapter, enabled: e.draft.enabled, running: false };
  return statusOf(s);
}
function allowText(e: ChannelEntry): string {
  const n = splitLines(e.draft.allowFrom).length;
  if (n > 0) return '白名单 ' + n + ' 人';
  return e.draft.adapter === 'system' ? '白名单缺省 system' : '白名单空（全拒）';
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [v, list, roster] = await Promise.all([fetchInboundChannels(), fetchRawChannels(), fetchAgents()]);
    view.value = v;
    raw.value = list;
    agents.value = roster;
    loadError.value = '';
  } catch (e) {
    loadError.value = '通道清单加载失败：' + (e instanceof Error ? e.message : String(e));
  } finally {
    loading.value = false;
  }
}
onMounted(() => { void load(); });

/** 整值写 → 回读（写后面貌以服务端为准：运行态随 config/changed 热重载已变） */
async function persist(next: unknown[], okText: string): Promise<boolean> {
  saving.value = true;
  try {
    await saveChannels(next);
    toastOk(okText + ' · 热生效');
    await load();
    return true;
  } catch (e) {
    toastError('通道清单保存失败：' + (e instanceof Error ? e.message : String(e)));
    return false;
  } finally {
    saving.value = false;
  }
}
function onSave(channel: Record<string, unknown>): void {
  const idx = editing.value ?? -1;
  const next = [...raw.value];
  if (idx < 0) next.push(channel);
  else next[idx] = channel;
  void persist(next, idx < 0 ? '已添加通道' : '已保存通道').then((ok) => { if (ok) editing.value = null; });
}
async function removeAt(idx: number): Promise<void> {
  const e = entries.value[idx]!;
  const id = e.broken ? '（无效条目）' : e.draft.id;
  const ok = await confirmRef.value?.ask({
    title: '删除通道 "' + id + '"？',
    message: '通道停止运行；配对表与通信卷的历史保留。',
    confirmLabel: '删除通道',
    danger: true,
  });
  if (!ok) return;
  await persist(raw.value.filter((_, i) => i !== idx), '已删除通道');
}
</script>

<template>
  <div class="ib">
    <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
    <div v-else-if="loading" class="ib-status">加载中…</div>
    <template v-else>
      <FeedbackNotice v-if="view === null" tone="info" text="入向通道行未装载（宿主行集不含 inbound）——运行态不可用，此处仍可编辑通道清单。" />
      <template v-else>
        <FeedbackNotice v-if="!view.enabled" tone="info" text="总开关已关闭——全部通道未启动（见下方「启用入向通道」）。" />
        <FeedbackNotice v-else-if="view.reception === null" tone="error" text="判定职位不可用——全部通道拒启：请在下方配置判定 Agent（须为低权 Agent，或显式配置不含工作类工具的判定工具面）。" />
        <FeedbackNotice v-if="view.diagnostics.length > 0" tone="error" :text="'配置诊断：' + view.diagnostics.join('；')" />
      </template>

      <div class="ib-head">
        <div class="ib-head-title">
          通道清单
          <span class="ui-badge dim" :title="'已配置 ' + channelIds.length + ' 条'">{{ channelIds.length }}</span>
        </div>
        <Button variant="primary" size="sm" icon="plus" :disabled="saving" @click="editing = -1">添加通道</Button>
      </div>
      <div v-if="raw.length === 0" class="ib-empty">暂无通道，点击「添加通道」创建；保存即热生效，无需重启。</div>
      <div v-else class="ib-list">
        <div v-for="(e, i) in entries" :key="i" class="ui-row ib-row">
          <template v-if="e.broken">
            <StatusDot status="err" :size="8" />
            <div class="ib-info">
              <div class="ib-name">无效条目</div>
              <div class="ib-desc">缺 id / adapter 或非对象——后端解析期跳过，不启动</div>
            </div>
            <div class="ib-actions">
              <Button variant="danger" size="sm" :disabled="saving" @click="removeAt(i)">删除</Button>
            </div>
          </template>
          <template v-else>
            <StatusDot :status="stateOf(e).dot" :size="8" />
            <div class="ib-info">
              <div class="ib-name">
                {{ e.draft.id }}
                <span class="ui-badge dim">{{ e.draft.adapter }}</span>
                <span v-if="!e.draft.enabled" class="ui-badge dim">已停用</span>
              </div>
              <div class="ib-desc">{{ stateOf(e).text }} · {{ allowText(e) }}</div>
            </div>
            <div class="ib-actions">
              <Button variant="ghost" size="sm" :disabled="saving" @click="editing = i">编辑</Button>
              <Button variant="danger" size="sm" :disabled="saving" @click="removeAt(i)">删除</Button>
            </div>
          </template>
        </div>
      </div>

      <Modal
        :visible="editing !== null"
        :title="editing !== null && editing >= 0 ? '编辑通道 ' + (editingEntry && !editingEntry.broken ? editingEntry.draft.id : '') : '新建通道'"
        :width="640" height="80vh" :z-index="1200"
        @close="editing = null"
      >
        <div class="ib-modal-body">
          <ChannelForm
            v-if="editingEntry"
            :entry="editingEntry"
            :is-edit="editing !== null && editing >= 0"
            :adapters="view?.adapters ?? []"
            :defaults="view?.defaults ?? {}"
            :channel-ids="channelIds"
            :other-ids="otherIds"
            :agents="agents"
            @save="onSave"
            @cancel="editing = null"
          />
        </div>
      </Modal>
    </template>
    <ConfirmDialog ref="confirmRef" />
  </div>
</template>

<style scoped>
.ib { display: flex; flex-direction: column; gap: var(--space-4); }
.ib-head { display: flex; align-items: center; justify-content: space-between; padding-bottom: var(--space-2); border-bottom: 1px solid var(--line); }
.ib-head-title { display: flex; align-items: center; gap: var(--space-2); font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); }
.ib-list { display: flex; flex-direction: column; gap: 6px; }
/* 行 = kit .ui-row（透明底扁平行）；状态点 + 信息列 + 动作区 */
.ib-row { align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3); }
.ib-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ib-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.ib-desc { font-size: var(--fs-sm); color: var(--text-3); }
.ib-actions { display: flex; gap: var(--space-2); flex-shrink: 0; }
.ib-empty, .ib-status { padding: var(--space-5) 0; text-align: center; color: var(--text-3); font-size: var(--fs-md); }
.ib-modal-body { padding: var(--space-4) var(--space-5); }
</style>
