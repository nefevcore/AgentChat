<script setup lang="ts">
// ============================================================
// AgentListPane.vue —— Agent 设置 · 列表页（cr-1687 2026-12-10 重写）
//
// 页头（图标 + 标题 + 计数 + 新建）/ 搜索 / 行卡清单 / 页脚。行卡底座 =
// kit .ui-row、徽章 = .ui-badge 族、头像 = kit Avatar——tag 时代的自建标签
// 胶囊（agent-pool-tag + 色相表）随 tag 退役（cr-953 / cr-1082）清零；行卡
// 改陈述结构化事实：档位徽章（人话词面，agentVocab 单源）+ 生效模型摘要。
// 取数与增删编排归宿主（useAgentSettings）——本件只管过滤、行卡呈现与新建表单。
// ============================================================
import { computed, ref } from 'vue';
import { Avatar, BusyRing, Button, FieldGroup, FieldRow, Icon, Input, Modal, SearchInput, Select } from '@agentchat/webui-kit';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import type { LlmProviderStat } from './rosterApi.ts';
import { loadPoolModelCache } from './poolModelCache.ts';
import type { AgentBrief, CreateAgentPayload } from './useAgentSettings.ts';
import { browserBadgeOf, toolModeBadgeOf } from './agentVocab.ts';
import { modelSummaryOf, modelSummaryText, type ModelPools } from './modelSummary.ts';

const props = defineProps<{
  agents: AgentBrief[];
  /** 模型池读面（行卡「生效模型」摘要的连接默认 / 全局默认解析） */
  pools: ModelPools;
  /** 清单装载中（首载空表不闪「暂无 Agent」的误导空态） */
  loading?: boolean;
}>();
const emit = defineEmits<{
  (e: 'edit', agentId: string): void;
  (e: 'create', payload: CreateAgentPayload): void;
  (e: 'delete', agentId: string): void;
}>();

const query = ref('');

interface Row {
  agent: AgentBrief;
  displayName: string;
  modeBadge: ReturnType<typeof toolModeBadgeOf>;
  browserBadge: ReturnType<typeof browserBadgeOf>;
  /** 生效模型摘要；空串 = 不显示（未配置模型走徽章；虚拟身份不跑循环不判） */
  modelText: string;
  noModel: boolean;
}

const rows = computed<Row[]>(() => props.agents.map((agent) => {
  const summary = modelSummaryOf({ provider: agent.provider, model: agent.model }, props.pools);
  return {
    agent,
    displayName: agent.name || agent.id,
    modeBadge: toolModeBadgeOf(agent.toolMode),
    browserBadge: browserBadgeOf(agent.levels),
    modelText: summary.source === 'none' ? '' : modelSummaryText(summary),
    // 虚拟身份不跑 LLM 循环——「未配置模型」对其不是问题
    noModel: summary.source === 'none' && !agent.virtual,
  };
}));

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return rows.value;
  return rows.value.filter((r) => r.displayName.toLowerCase().includes(q) || r.agent.id.toLowerCase().includes(q));
});

// ── 删除确认（危险动作——ConfirmDialog 替代原生 confirm） ──
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);
async function requestDelete(r: Row): Promise<void> {
  const ok = await confirmRef.value?.ask({
    title: '删除 Agent？',
    message: `确定删除「${r.displayName}」吗？\n将删除其全部配置、会话历史与凭据，不可恢复。`,
    confirmLabel: '永久删除',
    danger: true,
  });
  if (ok) emit('delete', r.agent.id);
}

// ── 新建弹窗（模型 = 连接 × 模型双下拉；数据源 = llm/providers 注册面 +
//    池发现缓存【只列真实存在的模型】，静态缺省清单不进选项） ──
const showCreate = ref(false);
const createError = ref('');
const draftName = ref('');
const draftId = ref('');
const draftProvider = ref('');
const draftModel = ref('');
const providerStats = ref<LlmProviderStat[]>([]);
const poolModels = ref<Record<string, string[]>>({});
const draftModels = computed(() => poolModels.value[draftProvider.value] ?? []);
const providerOptions = computed(() => [
  { value: '', label: '继承全局默认连接' },
  ...providerStats.value.map((s) => ({ value: s.name, label: s.description ? `${s.name} · ${s.description}` : s.name })),
]);
const modelOptions = computed(() => [
  { value: '', label: '默认（该连接的默认模型）' },
  ...draftModels.value.map((m) => ({ value: m, label: m })),
]);

function openCreate() {
  draftName.value = '';
  draftId.value = '';
  draftProvider.value = '';
  draftModel.value = '';
  createError.value = '';
  showCreate.value = true;
  // provider 注册面 + 池发现缓存（并源 poolModelCache——与首启向导共用，cr-300）
  if (providerStats.value.length === 0) {
    void loadPoolModelCache().then((c) => {
      providerStats.value = c.stats;
      poolModels.value = c.models;
    });
  }
}
function onProviderChange(p: string) {
  draftProvider.value = p;
  // 不预钉首个模型：留「默认」= 跟随该连接的默认模型（连接热更即跟随）
  draftModel.value = '';
}
function submitCreate() {
  const name = draftName.value.trim();
  if (!name) { createError.value = '请输入 Agent 名称'; return; }
  const id = draftId.value.trim();
  const payload: CreateAgentPayload = { name, ...(id ? { id } : {}) };
  if (draftProvider.value) {
    payload.provider = draftProvider.value;
    payload.llm = { provider: draftProvider.value, ...(draftModel.value ? { model: draftModel.value } : {}) };
  }
  emit('create', payload);
  showCreate.value = false;
}
</script>

<template>
  <div class="al">
    <!-- 页头：图标 + 标题 + 计数 + 新建 -->
    <div class="as-head">
      <div class="as-head-icon"><Icon name="bot" :size="18" /></div>
      <div class="as-head-title">
        <h3>Agent 设置 <span v-if="agents.length > 0" class="as-count">{{ agents.length }} 个</span></h3>
        <div class="as-sub">身份、档位、模型与人格文档在此配置；行的装备与行内配置在「插件与装配」的 Agent 基座</div>
      </div>
      <Button variant="primary" size="sm" icon="plus" @click="openCreate">新建 Agent</Button>
    </div>

    <div v-if="agents.length > 0" class="as-filter">
      <SearchInput v-model="query" class="as-search" placeholder="搜索 Agent（名称 / ID）" />
      <span class="as-filter-count">{{ query.trim() ? `${filteredRows.length} / ${agents.length}` : `${agents.length} 个` }}</span>
    </div>

    <div v-if="loading && agents.length === 0" class="as-empty"><BusyRing :size="16" label="加载 Agent 清单" /></div>
    <div v-else-if="agents.length === 0" class="as-empty">
      <span>暂无 Agent</span>
      <Button variant="primary" size="sm" icon="plus" @click="openCreate">新建第一个 Agent</Button>
    </div>
    <div v-else-if="filteredRows.length === 0" class="as-empty">无匹配的 Agent——清除搜索查看全部 {{ agents.length }} 个</div>
    <div v-else class="al-list">
      <!-- 行卡：主区是原生 button（点击 / 回车进入配置），删除钮在主区外 -->
      <div v-for="r in filteredRows" :key="r.agent.id" class="ui-row as-row">
        <button type="button" class="as-row-main" @click="emit('edit', r.agent.id)">
          <Avatar :src="r.agent.avatar" :name="r.displayName" :size="36" />
          <div class="as-row-body">
            <div class="as-row-title">
              <span class="as-row-name">{{ r.displayName }}</span>
              <span v-if="r.agent.virtual" class="ui-badge dim" title="虚拟身份——不跑 LLM 循环，仅作会话路由端点">虚拟</span>
              <span v-if="r.modeBadge" class="ui-badge info" :title="r.modeBadge.title">{{ r.modeBadge.label }}</span>
              <span
                v-if="r.noModel"
                class="ui-badge warn"
                title="未指定模型，且模型池没有可用连接——到「模型管理」添加连接，或进入本 Agent 的「模型」页签选择"
              >未配置模型</span>
            </div>
            <div class="as-row-meta">
              <!-- 分隔点写进条目内：窄屏折行时「· 模型摘要」整体换行，不留行尾孤点 -->
              <span class="as-mono">{{ r.agent.id }}</span>
              <span v-if="r.modelText">· {{ r.modelText }}</span>
              <span v-if="r.browserBadge" :title="r.browserBadge.title">· {{ r.browserBadge.label }}</span>
            </div>
          </div>
        </button>
        <div class="as-row-actions">
          <Button variant="danger" size="sm" icon="trash" :title="`删除「${r.displayName}」`" @click="requestDelete(r)">删除</Button>
          <Icon name="chevron-right" :size="14" class="as-row-chev" />
        </div>
      </div>
    </div>

    <div class="as-foot">点击行卡进入配置 · 档案写入 <code>agents/&lt;id&gt;/agent.json</code> · 模型连接在「模型管理」定义</div>

    <!-- 新建弹窗（kit Modal + FieldGroup 表单——字段行装组，cr-1699） -->
    <Modal :visible="showCreate" title="新建 Agent" :width="460" :z-index="1200" @close="showCreate = false">
      <div class="al-form">
        <FieldGroup>
          <FieldRow label="名称" description="会话侧栏与消息气泡显示的名字">
            <Input v-model="draftName" placeholder="如：ABAP 开发顾问" @keyup.enter="submitCreate" />
          </FieldRow>
          <FieldRow label="ID" description="留空则按名称自动生成（字母 / 数字 / 连字符 / 下划线）">
            <Input v-model="draftId" placeholder="可选" />
          </FieldRow>
          <FieldRow label="模型连接" description="可选——连接的 baseUrl 与 API Key 在「模型管理」定义">
            <Select :options="providerOptions" :model-value="draftProvider" @update:model-value="onProviderChange" />
          </FieldRow>
          <FieldRow v-if="draftProvider" label="模型" description="默认 = 该连接的默认模型；清单来自连接的模型发现">
            <Select :options="modelOptions" :model-value="draftModel" @update:model-value="draftModel = $event" />
          </FieldRow>
        </FieldGroup>
        <div v-if="createError" class="al-form-error">{{ createError }}</div>
      </div>
      <template #footer>
        <Button variant="ghost" @click="showCreate = false">取消</Button>
        <Button variant="primary" @click="submitCreate">创建</Button>
      </template>
    </Modal>

    <ConfirmDialog ref="confirmRef" />
  </div>
</template>

<style scoped>
.al { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 10px; }
.al-list { display: flex; flex-direction: column; gap: 2px; }
/* 新建弹窗表单：kit FieldGroup（字段行装组，cr-1699）；gap = 组与错误提示的间距 */
.al-form { padding: 14px 20px; display: flex; flex-direction: column; gap: 8px; }
.al-form-error { color: var(--err); font-size: var(--fs-sm); }
</style>
