<!-- ============================================================
  SessionDefaultsSection.vue —— 设置「默认会话设置」节（cr-1689）

  settings:section 选举席贡献（section: 'sessionDefaults'，order 12——通用 /
  Agent 设置之后、模型管理之前）。数据面 = sessionDefaults（localStorage 单
  键，整份读写）；本节是唯一写方。新会话从默认设置取初值，不再继承上次
  会话：Agent/预设 · 模型 · 工作区 = 独立会话的草稿身份（singles
  board.startDraft），思考强度 · 工具调用模式 · 浏览器档 · 工具审批 = 输入栏
  组合初值（ChatInput；工具审批为新会话落会话键 approval，cr-1692）。
  交互同「通用」节：选择即写 + toast；显式设置过的项左条点亮 + 恢复缺省。
  七行皆下拉（短控件）：行标 short-control——宽面板里标签与下拉并排、窄屏回落上下（cr-1715）。
  失效项（Agent 已删 / 工作区已删 / 模型连接已删）就地提示——新会话按缺省
  处理（消费方用前回落），此处重新选择或恢复缺省即可。
  本节只有新会话初值，不承载实例级配置项——cr-1690 曾让声明 section 的字段
  路由进本节，cr-1698 整体退役（cr-1694 权限审批缺省处置迁回通用节后机制零
  使用；实例级配置一律住「通用」节）。
  ============================================================ -->

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { FeedbackNotice, FieldGroup, FieldRow, IconAction, Select, toastOk } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { fetchPools, useRosterCore } from 'ac-client-ui-agents/client/api';
import { discoverPoolModels, poolModelGroups, poolModelReachable } from 'ac-client-ui-llm-pool/client/api';
import {
  APPROVAL_OPTIONS,
  BROWSER_TIER_OPTIONS,
  EFFORT_OPTIONS,
  TOOL_MODE_OPTIONS,
  type ComposeApproval,
  type ComposeBrowserTier,
  type ComposeEffort,
  type ComposeToolMode,
} from './composeOptions.ts';
import { loadSessionDefaults, saveSessionDefaults, type SessionDefaults } from './sessionDefaults.ts';

/** 默认工作区「不指定」哨兵（Select 值域是字符串；键缺席要有一个可选项） */
const WS_UNSPECIFIED = '__unspecified__';

// 所需面在 setup 顶部取好（useClientContext = inject()，事件处理器内调用恒 undefined）
const rpc = useClientContext()?.rpc ?? null;
const wsBoard = useClientContext()?.workspaceBoard;
const roster = useRosterCore();

const defaults = ref<SessionDefaults>(loadSessionDefaults());

/** 单字段写回：整份保存 + 反馈（值归一由调用方做——'' 对「缺席即默认」的键传 undefined） */
function set(key: keyof SessionDefaults, value: undefined | string): void {
  defaults.value = { ...defaults.value, [key]: value };
  saveSessionDefaults(defaults.value);
  toastOk('已保存 · 对新会话生效', { key: 'session-defaults' }); // 连续调整原位刷新，不堆叠
}

function isSet(key: keyof SessionDefaults): boolean {
  return defaults.value[key] !== undefined;
}

// ── 默认 Agent / 预设（选项面与输入栏开场身份菜单同源：默认预设 + 其余预设 + 实体 Agent）──
const rosterLoaded = computed(() => roster.agents.value.length > 0 || roster.presets.value.length > 0);
const defaultPresetLabel = computed(() => roster.defaultPreset.value?.label || '标准');
const agentOptions = computed(() => {
  const presets = roster.presets.value.filter((p) => p.id !== roster.defaultPreset.value?.id);
  const presetIds = new Set([roster.defaultPreset.value?.id, ...presets.map((p) => p.id)]);
  return [
    { value: '', label: defaultPresetLabel.value + '（默认预设）' },
    ...presets.map((p) => ({ value: p.id, label: (p.label || p.name) + '（预设）' })),
    ...roster.agents.value.filter((a) => !a.virtual && !presetIds.has(a.id)).map((a) => ({ value: a.id, label: a.name || a.id })),
  ];
});

// ── 默认模型（两级：连接 → 模型；设置页只写 name@model 显式连接形态）──
const pools = ref<Record<string, unknown>>({});
const poolsLoaded = ref(false);
const modelGroups = computed(() => poolModelGroups(pools.value));
const modelRef = computed(() => defaults.value.model ?? '');
const modelPool = computed(() => {
  const at = modelRef.value.indexOf('@');
  return at > 0 ? modelRef.value.slice(0, at) : '';
});
const modelName = computed(() => (modelPool.value ? modelRef.value.slice(modelPool.value.length + 1) : modelRef.value));
const poolOptions = computed(() => [
  { value: '', label: '默认模型（Agent 原配置）' },
  ...modelGroups.value.map((g) => ({ value: g.name, label: g.name, icon: g.icon, iconColor: g.iconColor })),
  // 已保存的连接不在可选清单（已删 / 未发现模型）——保留原值可见，标「不可用」
  ...(modelPool.value && !modelGroups.value.some((g) => g.name === modelPool.value)
    ? [{ value: modelPool.value, label: modelPool.value + '（不可用）' }]
    : []),
]);
const modelOptions = computed(() => {
  const options = (modelGroups.value.find((g) => g.name === modelPool.value)?.models ?? []).map((m) => ({ value: m.model, label: m.model }));
  return modelName.value && !options.some((o) => o.value === modelName.value)
    ? [...options, { value: modelName.value, label: modelName.value + '（不可用）' }]
    : options;
});

/** 选连接即落该连接的默认模型（无默认取清单首项）——两步选择中途离开也不留半截 */
function pickPool(name: string): void {
  const group = modelGroups.value.find((g) => g.name === name);
  if (!group) return; // 「不可用」占位项（已是现值）与默认项之外的空清单连接：无动作
  set('model', name ? name + '@' + (group.models.find((m) => m.isDefault)?.model ?? group.models[0].model) : undefined);
}

function pickModel(model: string): void {
  if (modelPool.value) set('model', modelPool.value + '@' + model);
}

// ── 默认工作区 ──
const wsValue = computed(() => defaults.value.workspaceId ?? WS_UNSPECIFIED);
const wsOptions = computed(() => [
  { value: WS_UNSPECIFIED, label: '不指定（跟随当前所在会话的工作区）' },
  { value: '', label: '未分组' },
  ...(wsBoard?.workspaces.value ?? []).map((w) => ({ value: w.id, label: w.name })),
  ...(defaults.value.workspaceId && wsBoard?.loaded.value && !wsBoard.workspaces.value.some((w) => w.id === defaults.value.workspaceId)
    ? [{ value: defaults.value.workspaceId, label: defaults.value.workspaceId + '（不可用）' }]
    : []),
]);

function pickWorkspace(v: string): void {
  set('workspaceId', v === WS_UNSPECIFIED ? undefined : v);
}

// ── 组合初值（思考强度 / 工具调用模式 / 浏览器档 / 工具审批——词汇单源 composeOptions.ts）──

const effortOptions = EFFORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const toolModeOptions = TOOL_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const browserTierOptions = BROWSER_TIER_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const approvalOptions = APPROVAL_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

/** 失效的缺省项（对应清单已装载才判定——未装载不误报）；新会话按缺省处理 */
const stale = computed(() => [
  ...(rosterLoaded.value && defaults.value.agentId && !agentOptions.value.some((o) => o.value === defaults.value.agentId)
    ? ['默认 Agent（已删除）']
    : []),
  ...(poolsLoaded.value && defaults.value.model && !poolModelReachable(pools.value, defaults.value.model)
    ? ['默认模型（连接已删除或模型已下架）']
    : []),
  ...(wsBoard?.loaded.value && defaults.value.workspaceId && !wsBoard.workspaces.value.some((w) => w.id === defaults.value.workspaceId)
    ? ['默认工作区（已删除）']
    : []),
]);

onMounted(() => {
  void roster.requestAgents();
  if (wsBoard && !wsBoard.loaded.value) void wsBoard.refresh();
  if (!rpc) return;
  // 预载池数据 + 无发现清单的连接补拉一次（同输入栏模型菜单——未配置的连接选了也没意义）
  void fetchPools(rpc)
    .then((r) => {
      pools.value = r.llmProviders;
      poolsLoaded.value = true;
      discoverPoolModels(
        pools.value,
        new Set<string>(),
        (name) => rpc.call<{ models?: string[] }>('llm/models', { name }),
        (name, models) => {
          pools.value = { ...pools.value, [name]: { ...((pools.value[name] ?? {}) as Record<string, unknown>), models } };
        },
      );
    })
    .catch(() => undefined);
});
</script>

<template>
  <div class="sd-section">
    <p class="sd-sub">新会话的初始设置——新增会话从这里取初值，不再继承上一个会话里的选择（会话内的调整只属于该会话）。</p>
    <FeedbackNotice
      v-if="stale.length > 0"
      tone="error"
      :text="'已失效：' + stale.join('、') + '。新会话按缺省处理，请重新选择或恢复缺省'"
    />

    <FieldGroup>
      <FieldRow label="默认 Agent / 预设" description="新会话的开场身份；缺省 = 默认预设" :non-default="isSet('agentId')" short-control>
        <Select :options="agentOptions" :model-value="defaults.agentId ?? ''" @update:model-value="set('agentId', $event || undefined)" />
        <IconAction v-if="isSet('agentId')" icon="rotate-ccw" label="恢复缺省" @click="set('agentId', undefined)" />
      </FieldRow>

      <!-- 连接 + 模型双下拉：控件列加宽——两枚下拉各占半列（缺省列宽 240px 放不下） -->
      <FieldRow label="默认模型" description="新会话的模型覆盖；缺省 = Agent 原配置的模型" :non-default="isSet('model')" short-control style="--field-ctrl-w: 400px">
        <Select :options="poolOptions" :model-value="modelPool" @update:model-value="pickPool" />
        <Select :options="modelOptions" :model-value="modelName" :disabled="!modelPool" placeholder="模型" @update:model-value="pickModel" />
        <IconAction v-if="isSet('model')" icon="rotate-ccw" label="恢复缺省" @click="set('model', undefined)" />
      </FieldRow>

      <FieldRow label="默认工作区" description="工作区 + 号新建的会话始终挂所点击的工作区，不受此项影响" :non-default="isSet('workspaceId')" short-control>
        <Select :options="wsOptions" :model-value="wsValue" @update:model-value="pickWorkspace" />
        <IconAction v-if="isSet('workspaceId')" icon="rotate-ccw" label="恢复缺省" @click="set('workspaceId', undefined)" />
      </FieldRow>

      <FieldRow label="思考强度" description="新会话的初始档位；缺省 High" :non-default="isSet('effort')" short-control>
        <Select :options="effortOptions" :model-value="defaults.effort ?? 'high'" @update:model-value="set('effort', $event as ComposeEffort)" />
        <IconAction v-if="isSet('effort')" icon="rotate-ccw" label="恢复缺省" @click="set('effort', undefined)" />
      </FieldRow>

      <FieldRow label="工具调用模式" description="新会话的初始档位；缺省跟随 Agent 配置" :non-default="isSet('toolMode')" short-control>
        <Select :options="toolModeOptions" :model-value="defaults.toolMode ?? ''" @update:model-value="set('toolMode', ($event || undefined) as ComposeToolMode | undefined)" />
        <IconAction v-if="isSet('toolMode')" icon="rotate-ccw" label="恢复缺省" @click="set('toolMode', undefined)" />
      </FieldRow>

      <FieldRow label="浏览器使用" description="新会话的初始档位；缺省跟随 Agent 配置" :non-default="isSet('browserTier')" short-control>
        <Select :options="browserTierOptions" :model-value="defaults.browserTier ?? ''" @update:model-value="set('browserTier', ($event || undefined) as ComposeBrowserTier | undefined)" />
        <IconAction v-if="isSet('browserTier')" icon="rotate-ccw" label="恢复缺省" @click="set('browserTier', undefined)" />
      </FieldRow>

      <!-- 工具审批（cr-1692）：新会话初值——与上方组合初值同模型（输入栏草稿位取
           初值、首条消息写会话键 approval）；实例级兜底「权限审批 · 工具需审批时
           的缺省处置」住「通用」节（cr-1694；本节不承载实例级配置项，cr-1698） -->
      <FieldRow label="工具审批" description="新会话的初始档位，首次发送时写入会话；缺省跟随模式 / Agent 审批设置（均未设置时用「通用」设置的权限审批缺省处置）" :non-default="isSet('approval')" short-control>

        <Select :options="approvalOptions" :model-value="defaults.approval ?? ''" @update:model-value="set('approval', ($event || undefined) as ComposeApproval | undefined)" />
        <IconAction v-if="isSet('approval')" icon="rotate-ccw" label="恢复缺省" @click="set('approval', undefined)" />
      </FieldRow>
    </FieldGroup>
  </div>
</template>

<style scoped>
.sd-section { display: flex; flex-direction: column; gap: var(--space-4); }
.sd-sub { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
</style>
