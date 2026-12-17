<script setup lang="ts">
// ============================================================
// client/WorkspaceSettingsHost.vue —— 工作区设置节宿主（settings:section 贡献，cr-1803）
//
// 形态 = Agent 设置同款「清单 + 表单」双栏——cr-1803 UI 收口三：编排归 ui-settings
// SettingsListFormLayout 壳（开合 / 滚动面 / 清单列 / 选择条 / 空态单源，本节不再
// 自持一份）；本宿主只剩取数、选中编排、草稿 diff → 按单元 patch、未保存守护。
// 表单列内容包裹 .ap（头常驻 / 体独占滚动）同住壳引入的 settingsForm.css——标记与
// 样式必须同源（cr-1805：此前只有 AgentPane scoped 带样式，本节抄了标记没抄到样式，
// 表单体被节根裁掉不可滚）。
// 单元 = 分区（cr-1806）：一单元一节、标题在卡片外、渲染器自框——与「通用」/ 目录派生节
// 同形；不套「能力配置」伞形组（一个框里塞十个单元段 = 组中组，观感与其他节不同）。
// 右表单 = 声明单元字段的草稿态编辑（同一份 agentConfig 声明的第三个 scope，
// DeclaredUnitFields scope=workspace）：键在草稿 = 本工作区覆盖，不在 = 回落
// Agent 设置 / 全局 / 缺省。取值序：会话 → 工作区 → Agent → 全局 → 缺省。
// 新建工作区的入口在会话列表「+」（登记文件夹需本机目录选择），此处不重复。
// ============================================================
import { computed, onUnmounted, ref, watch } from 'vue';
import { BusyRing, Button, FeedbackNotice, Icon, toastOk } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { ConfirmDialog, DeclaredUnitFields, getGlobalConfig, getGlobalConfigSchema, SettingsListFormLayout, type AgentConfigEntry } from 'ac-client-ui-settings/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import type { Workspace } from './index.ts';
import { objectUnitsOf, setUnitKey, settingsPatchOf, type UnitDraft } from './workspaceSettings.ts';

const board = useClientContext()?.workspaceBoard;
const ui = useUiStore();

const workspaces = computed<Workspace[]>(() => board?.workspaces.value ?? []);
/** 清单首次拉取是否已回（空态的忙指示读它——声明的装载是另一条链） */
const listLoaded = computed(() => board?.loaded.value ?? true);
const selectedId = ref('');
const selected = computed(() => workspaces.value.find((w) => w.id === selectedId.value));

/** 壳的清单条目（名称 / 路径拼搜索文本；选择条 = 名称 · 路径） */
const listItems = computed(() => workspaces.value.map((w) => ({
  id: w.id,
  searchText: `${w.name} ${w.path}`,
  pickerLabel: `${w.name} · ${w.path}`,
})));

/** 声明单元目录（全部单元进链——与 Agent / 全局两个 scope 同一份声明）+ 全局层现值（继承态说明读出） */
const units = ref<AgentConfigEntry[]>([]);
const globalSettings = ref<Record<string, unknown>>({});
const loadingMeta = ref(true);
const error = ref('');
const saving = ref(false);

/** 草稿：单元 → 字段（只收对象单元——非对象单元值在链上是原值，不进编辑面；逻辑住 workspaceSettings.ts 纯函数） */
const draft = ref<UnitDraft>({});
const savedUnits = computed(() => objectUnitsOf(selected.value?.settings));
function loadDraft(): void { draft.value = objectUnitsOf(selected.value?.settings); }
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(savedUnits.value));

function unitDraft(unit: string): Record<string, unknown> | undefined { return draft.value[unit]; }
function overrideCountOf(unit: string): number { return Object.keys(draft.value[unit] ?? {}).length; }

/** 保存：草稿 vs 落盘按单元 diff——改了 / 新增 = 对象整体替换，删尽 = null 删单元 */
async function save(): Promise<void> {
  const target = selected.value;
  if (target === undefined) return;
  const patch = settingsPatchOf(draft.value, savedUnits.value);
  if (Object.keys(patch).length === 0) return;
  saving.value = true;
  error.value = '';
  try {
    await board?.updateSettings(target.id, patch);
    loadDraft();
    toastOk(`已保存「${target.name}」的工作区设置`);
  } catch (e: unknown) {
    error.value = (e as { message?: string }).message ?? String(e);
  } finally {
    saving.value = false;
  }
}

const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);
/** 换选闸：有未保存编辑先确认（拒绝 = 原地不动）——与 Agent 设置同款 ConfirmDialog */
async function selectWorkspace(id: string): Promise<void> {
  if (id === selectedId.value) return;
  if (dirty.value) {
    const ok = await confirmRef.value?.ask({
      title: '放弃未保存的更改？',
      message: `「${selected.value?.name ?? ''}」有未保存的工作区设置，离开后这些更改将丢失。`,
      confirmLabel: '放弃更改并离开',
      danger: true,
    });
    if (!ok) return;
  }
  selectedId.value = id;
  loadDraft();
}

// 节挂载：清单 + 声明目录 + 全局层现值；首次自动选中首位
void board?.refresh();
void (async () => {
  try {
    const [schema, cfg] = await Promise.all([getGlobalConfigSchema(), getGlobalConfig()]);
    units.value = schema.units ?? [];
    globalSettings.value = cfg.config ?? {};
  } catch (e: unknown) {
    error.value = (e as { message?: string }).message ?? String(e);
  } finally {
    loadingMeta.value = false;
  }
})();
let autoSelected = false;
watch(workspaces, (list) => {
  if (autoSelected || list.length === 0) return;
  autoSelected = true;
  selectedId.value = list[0]!.id;
  loadDraft();
}, { immediate: true });
// 删除 / 登记变化后选中位失踪 → 让给首位（无 = 清空）
watch(workspaces, (list) => {
  if (selectedId.value !== '' && !list.some((w) => w.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? '';
    loadDraft();
  }
});

onUnmounted(() => { ui.agentEditorDirty = false; });
watch(dirty, (v) => { ui.agentEditorDirty = v; }, { immediate: true });
</script>

<template>
  <SettingsListFormLayout
    :items="listItems"
    :active-id="selectedId"
    search-placeholder="搜索工作区"
    item-noun="工作区"
    :list-width="220"
    :has-selection="!!selected"
    empty-selection-text="选择一个工作区查看与编辑设置"
    @select="selectWorkspace($event)"
  >
    <template #notice>
      <FeedbackNotice v-if="error" :text="error" tone="error" />
    </template>
    <template #empty>
      <div class="as-empty">
        <BusyRing v-if="!listLoaded" :size="16" label="加载工作区清单" />
        <span v-else>暂无工作区——在会话列表「+」登记一个文件夹后，可在此设置该工作区的参数</span>
      </div>
    </template>
    <!-- 行：名称 + 路径（kit .ui-row 底座归壳；等宽小字用 as-mono 与 Agent 行同款；
         路径加 as-path 尾部优先省略——前缀条条相同，区分度在尾部） -->
    <template #row="{ item, active }">
      <button type="button" class="as-row-main" :aria-current="active ? 'true' : undefined" @click="selectWorkspace(item.id)">
        <span class="as-row-body">
          <span class="as-row-name">{{ workspaces.find((w) => w.id === item.id)?.name }}</span>
          <span class="as-row-meta"><span class="as-mono as-path" :title="workspaces.find((w) => w.id === item.id)?.path">{{ workspaces.find((w) => w.id === item.id)?.path }}</span></span>
        </span>
      </button>
    </template>
    <!-- 表单列（壳默认插槽）：表单头（常驻）+ 表单体（仅此滚动）——与 AgentPane 同形 -->
    <div class="ap">
      <div class="as-form-head">
        <div class="as-form-title">
          <span class="as-form-name">{{ selected?.name }}</span>
          <div class="as-form-sub"><span class="as-mono as-path" :title="selected?.path">{{ selected?.path }}</span></div>
        </div>
        <div class="as-form-actions">
          <Button variant="ghost" size="sm" icon="rotate-ccw" :disabled="!dirty || saving" title="放弃全部未保存的更改，还原到上次保存" @click="loadDraft()">撤销更改</Button>
          <Button variant="primary" size="sm" icon="check" :loading="saving" :disabled="!dirty" title="保存当前工作区的设置" @click="save">{{ saving ? '保存中…' : '保存设置' }}</Button>
        </div>
      </div>
      <div class="as-form-body">
        <section class="as-sec">
          <div class="as-banner">
            <Icon name="info" :size="14" />
            <span>挂载工作区的设置层——取值序：会话设置 &gt; 工作区设置 &gt; Agent 设置 &gt; 全局设置 &gt; 缺省，对挂载该工作区的全部会话生效；未设置的项回落 Agent 设置 / 全局设置。</span>
          </div>
        </section>
        <!-- 单元 = 分区（cr-1806）：节头 = 单元名 + 弱化单元 id + 覆盖状态，卡片 = 渲染器自框
             （DeclaredUnitFields 非 flat）——与「通用」/ 目录派生节同形 -->
        <section v-for="u in units" :key="u.unit" class="as-sec">
          <div class="as-sec-head">
            <h4 class="as-sec-title">{{ u.label }}</h4>
            <span class="ui-badge dim" :title="'单元 ' + u.unit">{{ u.unit }}</span>
            <span v-if="overrideCountOf(u.unit) > 0" class="ui-badge ok" :title="'本工作区覆盖了 ' + overrideCountOf(u.unit) + ' 个字段'">覆盖 {{ overrideCountOf(u.unit) }}</span>
            <span v-else class="ap-unit-inherit">未设置</span>
          </div>
          <p v-if="u.description" class="as-sec-desc">{{ u.description }}</p>
          <DeclaredUnitFields
            scope="workspace"
            :unit="u"
            :draft="unitDraft(u.unit)"
            :inherited="(globalSettings[u.unit] as Record<string, unknown> | undefined)"
            @set="(name, v) => { draft = setUnitKey(draft, u.unit, name, v); }"
          />
        </section>
        <div v-if="units.length === 0 && !loadingMeta" class="as-empty">暂无可配置的能力单元</div>
        <div v-if="units.length > 0" class="as-anno">取值序：会话设置 &gt; 本工作区 &gt; Agent 设置 &gt; 全局设置 &gt; 缺省——挂载该工作区的会话生效；删除覆盖即回落 Agent 设置 / 全局设置。</div>
      </div>
    </div>
  </SettingsListFormLayout>
  <ConfirmDialog ref="confirmRef" />
</template>

