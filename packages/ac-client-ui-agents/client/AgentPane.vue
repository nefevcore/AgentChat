<script setup lang="ts">
// ============================================================
// AgentPane.vue —— Agent 设置 · 编辑器（cr-1687 2026-12-10 重写）
//
// 页头（返回 + 身份 + 上 / 下切换 + 保存）与页签固定，仅页签体滚动。页签：
//   基本信息（名称与头像 / 工具调用模式 / 浏览器层级）
//   人格      （AGENTS.md / SYSTEM.md——原挤在「基本信息」尾部的两块代码域）
//   模型      （连接 / 模型 / 采样参数——effective 展示、raw 编辑、继承可还原）
//   定时任务  （TimerPane——ui-timer 行）
//   + 第三方插件页签（settings-tab:agent 槽，order 由扩展侧管）
// 档位抉择 = kit Segmented + 选中档动态说明（tag 时代的色相胶囊退役）；行卡
// 与抉择组词面同源 agentVocab。编辑写 raw（差异），展示读 effective。
// 「插件配置」页签 cr-1682 退役：行装备 / 行内 config 归「插件与装配 →
// Agent 基座」；本件不触碰装配。
// ============================================================
import { computed, onUnmounted, ref, watch } from 'vue';
import type { FieldMeta } from 'ac-client-ui-settings/client/api';
import type { TimerEntry } from 'ac-timer-core';
import type { AgentBrief } from './useAgentSettings.ts';
import { defaultRpc, filterFields, resolveTabProps, SettingField, sortedAgentSettingsTabs, toFields } from 'ac-client-ui-settings/client/api';
import { Avatar, BusyRing, Button, Checkbox, FeedbackNotice, FieldGroup, FieldRow, Icon, IconAction, Input, Segmented, Select, StatusDot, Tabs, Textarea } from '@agentchat/webui-kit';
import { TimerPane } from 'ac-client-ui-timer/client/api';
// 模型发现 / 池模型归一化经 ui-llm-pool（池域词汇，domain→domain 契约边）
import { fetchPoolModels, modelOnProviderSwitch, poolDefaultModel, poolModelEntries } from 'ac-client-ui-llm-pool/client/api';
import { avatarUrl, deleteAvatar, fetchLlmProviders, uploadAvatar, type LlmProviderStat } from './rosterApi.ts';
import { DEFAULT_TOOL_MODE, browserLevelEditable, browserLevelItems, browserLevelOf, browserLevelVocabOf, toolModeItems, toolModeVocabOf } from './agentVocab.ts';
import { MODEL_SOURCE_LABEL, globalDefaultModelOf, modelSummaryOf, type ModelPools } from './modelSummary.ts';

const props = defineProps<{
  agentId: string;
  agents: AgentBrief[];
  /** 菜单内行 id（骨架 ∪ 装备）——档位可编辑性判定 */
  rows: string[];
  raw: Record<string, any>;
  effective: Record<string, any>;
  sysContent: string; sysEnabled: boolean;
  agentContent: string; agentEnabled: boolean;
  timers: TimerEntry[];
  llmSchemas: Record<string, any[]>;
  pools: ModelPools;
  saving?: boolean;
  /** 有未保存编辑（保存钮启闭） */
  dirty?: boolean;
  /** Agent 切换装载中（页头忙指示——上一位的数据留到新数据到达） */
  switching?: boolean;
}>();
const emit = defineEmits<{
  (e: 'update:raw', v: Record<string, any>): void;
  (e: 'update:sysContent', v: string): void;
  (e: 'update:sysEnabled', v: boolean): void;
  (e: 'update:agentContent', v: string): void;
  (e: 'update:agentEnabled', v: boolean): void;
  (e: 'update:timers', v: TimerEntry[]): void;
  (e: 'switch', agentId: string): void;
  (e: 'back'): void;
  (e: 'save'): void;
  (e: 'saveTimers'): void;
  (e: 'avatar-changed', agentId: string, present: boolean, version?: string): void;
}>();

const tab = ref<string>('info');

/** Tabs 数据面：内置 4 页签 + 插件页签（settings-tab:agent 排序已由扩展侧管） */
const tabItems = computed(() => [
  { id: 'info', label: '基本信息' },
  { id: 'persona', label: '人格' },
  { id: 'llm', label: '模型' },
  { id: 'timer', label: '定时任务' },
  ...sortedAgentSettingsTabs.value.map((t) => ({ id: t.id, label: t.label })),
]);
// 当前页签退场（如插件页签随行卸载）→ 回落基本信息，不停在空页
watch(tabItems, (items) => {
  if (!items.some((i) => i.id === tab.value)) tab.value = 'info';
});

// ── 插件 Agent 设置页签（settings-tab:agent slot） ──
const pluginTab = computed(() => sortedAgentSettingsTabs.value.find((t) => t.id === tab.value) ?? null);
const pluginTabProps = computed<Record<string, unknown>>(() => {
  const t = pluginTab.value;
  if (!t) return {};
  return resolveTabProps(t, {
    agentId: props.agentId,
    raw: props.raw,
    effective: props.effective,
    emit,
  });
});

// ── 页头身份：名称 / ID + 上 / 下切换 ──
/** 显示名：raw.name 非空即它（清空输入时回落 id，不留空标题） */
const agentName = computed<string>(() => {
  const n = props.raw.name;
  return typeof n === 'string' && n.trim() ? n : props.agentId;
});
const agentIndex = computed(() => props.agents.findIndex((a) => a.id === props.agentId));
const prevAgent = computed(() => (agentIndex.value > 0 ? props.agents[agentIndex.value - 1] : null));
const nextAgent = computed(() => (agentIndex.value >= 0 && agentIndex.value < props.agents.length - 1 ? props.agents[agentIndex.value + 1] : null));

// ── 模型配置（effective 展示 / raw 编辑） ──
const llmModelsError = ref('');
const llmModelOptions = ref<string[]>([]);
/** Provider 注册面快照（llm/providers；模型页签连接选择器数据源） */
const llmStats = ref<LlmProviderStat[]>([]);
const llmEffective = computed<Record<string, any>>(() => {
  const raw = props.effective.llm;
  if (!raw) return {};
  if (typeof raw === 'string') return { $ref: raw };
  return raw;
});
const llmRaw = computed<Record<string, any>>(() => {
  const raw = props.raw.llm;
  if (!raw || typeof raw !== 'object') return {};
  return raw;
});
/** 当前连接：raw 显式（'' = 「默认」跟随池默认连接）> effective > 注册面首个
 *  （无连接 = 空）。raw.llm 含 provider 键（含 ''）即视为显式选择——不再静默
 *  回落注册面首个（否则「默认」选项永远选不上） */
const llmProvider = computed(() => {
  if ('provider' in llmRaw.value) return String(llmRaw.value.provider ?? '') || '';
  const p = llmEffective.value.provider;
  if (p) return p as string;
  return llmStats.value[0]?.name ?? '';
});
/** 当前生效模型摘要（与投递侧 poolFallbackRef 同口径——modelSummaryOf 单源） */
const llmSummary = computed(() => modelSummaryOf({
  provider: typeof llmRaw.value.provider === 'string' && llmRaw.value.provider ? llmRaw.value.provider : undefined,
  model: typeof llmRaw.value.model === 'string' && llmRaw.value.model ? llmRaw.value.model : undefined,
}, props.pools));
/** kit Select 选项表：无连接时首项（占位说明）禁选——语义同原生 option disabled */
const llmProviderOptions = computed(() => [
  {
    value: '',
    label: llmStats.value.length > 0 ? '默认（跟随模型池默认连接）' : '无可用连接（设置 → 模型管理 添加连接）',
    disabled: llmStats.value.length === 0,
  },
  ...llmStats.value.map((stat) => ({
    value: stat.name,
    label: stat.description ? `${stat.name} · ${stat.description}` : stat.name,
  })),
]);
/** 字段表：任意 provider 共用一份（连接字段已收敛；按名取不到时回落首表） */
const llmFields = computed<FieldMeta[]>(() => {
  const schemas = props.llmSchemas;
  const first = Object.keys(schemas).at(0);
  return toFields(schemas[llmProvider.value] ?? (first !== undefined ? schemas[first] : []));
});
const llmFiltered = computed(() => filterFields(llmFields.value, llmRaw.value, ''));

// 移除：logprobs / top_logprobs / tool_choice（工具默认 auto，无需配置）；
// thinking（「思考输出」勾选退役——由「推理力度=无」替代：'none' 在投递
// 边界翻译为 thinking disabled）
const HIDDEN_LLM_KEYS = new Set(['logprobs', 'top_logprobs', 'tool_choice']);
const llmVisible = computed(() => llmFiltered.value.filter(f => !HIDDEN_LLM_KEYS.has(f.key)));

/** 进模型页签即拉注册面（provider 清单 + 发现缓存），随后自动补拉模型
 *  清单；失败静默（下拉回落池条目 / 发现缓存） */
watch(tab, (t) => {
  if (t === 'llm') void refreshLlmStats().then(() => ensureLlmModels());
}, { immediate: true });
/** 切换 provider（含注册面快照到位后的回填）→ 自动补拉新连接的清单 */
watch(llmProvider, (p) => {
  if (p && tab.value === 'llm') void ensureLlmModels();
});
async function refreshLlmStats(): Promise<void> {
  try {
    const r = await fetchLlmProviders(defaultRpc);
    llmStats.value = r.stats;
  } catch { /* ignore */ }
}

/** 已尝试自动读取的 provider（每连接一次——ChatInput ensureDiscovered 同款防抖） */
const llmModelsAutoTried = new Set<string>();
/** 所选连接是否已有模型清单来源（池发现缓存 ∪ 本地读取；不含当前值保显） */
function hasModelSource(): boolean {
  const cached = (props.pools.llmProviders[llmProvider.value] as { models?: unknown } | undefined)?.models;
  return (Array.isArray(cached) && cached.length > 0) || llmModelOptions.value.length > 0;
}
/** 模型清单自动读取（llm/models 真 /models 代理：后端附加 pool:<name> 凭据；
 *  「读取」按钮退役后的唯一清单来源——无缓存才拉、静默失败） */
async function ensureLlmModels(): Promise<void> {
  const provider = llmProvider.value;
  if (!provider || llmModelsAutoTried.has(provider) || hasModelSource()) return;
  llmModelsAutoTried.add(provider);
  try {
    const data = await fetchPoolModels(provider, true, defaultRpc);
    if (data.models.length) {
      llmModelOptions.value = data.models;
      llmModelsError.value = '';
      // 本地注册面同步（发现缓存已回写 config → 热更重挂，下次拉取自然带出）
      const stat = llmStats.value.find((s) => s.name === provider);
      if (stat) stat.models = data.models;
      else llmStats.value.push({ name: provider, models: data.models });
    } else {
      llmModelsError.value = '未获取到模型清单（连接不可用或未配置凭据）';
    }
  } catch {
    llmModelsError.value = '模型清单读取失败（连接不可用或未配置凭据）';
  }
}

/** 所选 provider 的模型选项——【只列真实存在的模型】：池条目发现缓存
 *  （/models 拉取回写 config 的清单）∪ 本地读取结果 ∪ 当前值（保显）。
 *  静态缺省清单（注册面 meta.models）不进选项——调不通的模型选了没意义。
 *  【能力元数据】宽容双形态归一 + hidden 过滤（当前值保显不受隐藏影响）。 */
const llmModelOptionsMerged = computed(() => {
  const entry = props.pools.llmProviders[llmProvider.value] as { models?: unknown } | undefined;
  const cached = poolModelEntries(entry?.models);
  const list = [
    ...cached.filter((e) => e.hidden !== true).map((e) => e.model),
    ...llmModelOptions.value,
  ];
  const cur = getLLM('model');
  if (typeof cur === 'string' && cur && !list.includes(cur)) list.push(cur);
  return [...new Set(list)];
});
/** kit Select 选项表：默认项 + 合并清单。默认项语义连接感知（cr-313）：
 *  provider 显式 → 跟随该连接默认模型；未选 → 全局默认连接 */
const llmModelSelectOptions = computed(() => [
  { value: '', label: llmProvider.value ? '默认（跟随该连接的默认模型）' : '默认（按全局设置的默认模型处理）' },
  ...llmModelOptionsMerged.value.map((m) => ({ value: m, label: m })),
]);
/** 模型行脚注（连接感知——cr-313）：连接显式 → 该连接默认模型；「默认」→ 全局默认连接 */
const llmModelDefaultHint = computed(() => {
  if (llmProvider.value) {
    const m = poolDefaultModel(props.pools.llmProviders[llmProvider.value]);
    return m ? `当前连接默认模型：${m} · ${llmProvider.value}` : `该连接未设默认模型（${llmProvider.value}）`;
  }
  const g = globalDefaultModelOf(props.pools);
  if (g === null) return '模型池没有可用连接——到「模型管理」添加连接';
  return g.model ? `当前全局默认模型：${g.model} · ${g.provider}` : `全局默认连接未设默认模型（${g.provider}）`;
});

/** 选择 provider：写 raw.llm.provider；'' = 「默认」（跟随模型池默认连接
 *  ——删除 provider 覆盖、model 归''，投递侧回落 defaultPoolConnection）；
 *  模型落点 = modelOnProviderSwitch 单源（cr-312：此前 string-only 滤掉
 *  对象形态发现缓存致清单恒空——「自动换新连接模型」永不触发） */
function selectLlmProvider(name: string): void {
  if (!name) {
    // 「默认」：provider/model 双清除（继承全局，池默认热更即跟随）
    const next = { ...props.raw };
    next.llm = { ...llmRaw.value, provider: '', model: '' };
    emit('update:raw', next);
    return;
  }
  const nextModel = modelOnProviderSwitch(props.pools.llmProviders[name], getLLM('model'));
  const next = { ...props.raw };
  next.llm = { ...llmRaw.value, provider: name, ...(nextModel ? { model: nextModel } : {}) };
  emit('update:raw', next);
}
function setLLM(key: string, v: unknown): void {
  // 推理力度选「默认」= 删除覆盖（不发送推理参数，跟随服务商缺省）
  if (key === 'reasoning_effort' && v === '') {
    revertLlmToInherit(key);
    return;
  }
  const next = { ...props.raw };
  const cur = (next.llm && typeof next.llm === 'object' ? next.llm : {});
  next.llm = { ...cur, [key]: v };
  emit('update:raw', next);
}
/** 读取字段展示值：优先本 Agent 实时覆盖（raw），否则回退 effective（全局/池合并） */
function getLLM(key: string): any {
  if (key in llmRaw.value && llmRaw.value[key] !== undefined) return llmRaw.value[key];
  return llmEffective.value[key];
}

// ── 字段来源：true=本 Agent 覆盖，false=继承（全局/池）──
// 空串/null 视为未覆盖：model '' =「默认」（按全局默认模型处理）、
// reasoning_effort 空值 = 继承（'none' 才是显式「无」）
function isLlmOverridden(key: string): boolean {
  const v = llmRaw.value[key];
  return key in llmRaw.value && v !== undefined && v !== null && v !== '';
}
/** 恢复字段为"继承"：从 raw.llm 删除该字段（model 例外——显式置 ''：
 *  「默认」即重置，save 侧 '' → null 清存储——deepMerge 缺键删不掉） */
function revertLlmToInherit(key: string): void {
  const cur = { ...llmRaw.value };
  if (key === 'model') cur.model = '';
  else delete cur[key];
  const next = { ...props.raw };
  if (Object.keys(cur).length === 0) {
    delete next.llm;
  } else {
    next.llm = cur;
  }
  emit('update:raw', next);
}

// ── 推理力度（与会话输入框同词汇：默认/无/low/high/max）──
/** 选中值：'' = 默认（不覆盖——不发送推理参数，跟随服务商缺省）；
 *  'none' = 显式「无」（关闭思考输出）；继承态优先展示有效档位 */
const effortSelectValue = computed(() => {
  const v = getLLM('reasoning_effort');
  return typeof v === 'string' && v ? v : '';
});
/** 选项表：默认 + 固定档位 + 存量自定义档位保显（旧自由文本如 medium——不改不丢） */
const effortOptions = computed(() => {
  const opts = [
    { label: '默认（跟随服务商）', value: '' },
    { label: '无', value: 'none' },
    { label: 'low', value: 'low' },
    { label: 'high', value: 'high' },
    { label: 'max', value: 'max' },
  ];
  const cur = getLLM('reasoning_effort');
  if (typeof cur === 'string' && cur && cur !== 'none' && !opts.some((o) => o.value === cur)) {
    opts.push({ label: `${cur}（存量）`, value: cur });
  }
  return opts;
});
/** 还原按钮提示（连接感知）：model → 连接 / 全局默认；其余字段 → 继承全局 */
function revertLabelOf(key: string): string {
  return key === 'model'
    ? (llmProvider.value ? '恢复为默认（跟随该连接的默认模型）' : '恢复为默认（跟随全局默认模型）')
    : '恢复为继承（删除本 Agent 覆盖，回退全局默认）';
}

// ── 档位编辑（cr-953：AgentConfig.tags 退役——编辑面 = 结构化抉择；cr-1082：
//    访问档位随轴退役——权限语义迁 permission-gate，非本面板域）。词面与列表
//    徽章同源 agentVocab；未收录的开放词原样显示为一段（保显）。 ──
/** 当前工具模式（raw.toolMode；缺席 / 空 = 缺省档） */
const modeValue = computed<string>(() => (typeof props.raw.toolMode === 'string' && props.raw.toolMode ? props.raw.toolMode : DEFAULT_TOOL_MODE));
const modeItems = computed(() => toolModeItems(modeValue.value));
const modeVocab = computed(() => toolModeVocabOf(modeValue.value));
function setToolMode(v: string): void {
  emit('update:raw', { ...props.raw, toolMode: v === DEFAULT_TOOL_MODE ? null : v });
}

const browserValue = computed(() => browserLevelOf(props.raw.levels));
/** browser 行在菜单才可设层级——行不在菜单则档位不落盘（见 agentVocab） */
const browserEquipped = computed(() => browserLevelEditable(props.rows));
const browserItems = computed(() => browserLevelItems(browserValue.value).map((i) => ({ ...i, disabled: !browserEquipped.value })));
const browserVocab = computed(() => browserLevelVocabOf(browserValue.value));
function setBrowserLevel(v: string): void {
  const levels = { ...((props.raw.levels as Record<string, unknown> | undefined) ?? {}) };
  if (v === '') delete levels.browser;
  else levels.browser = v;
  emit('update:raw', { ...props.raw, levels: Object.keys(levels).length > 0 ? levels : null });
}

// ── 头像：名册条目（brief.avatar——版本化 URL，null = 无头像）为底，本地覆盖
//    承接选图预览与上载回执（kit Avatar 自带破图回退，不再自管失败态） ──
const brief = computed(() => props.agents.find((a) => a.id === props.agentId));
const avatarOverride = ref<string | null>(null);
const avatarSrc = computed(() => avatarOverride.value ?? brief.value?.avatar ?? null);
const avatarError = ref('');
const avatarUploading = ref(false);
const avatarInput = ref<HTMLInputElement | null>(null);
let avatarBlob = '';

/** 切换预览源；blob 引用换出即 revoke（每次换图不再泄漏一个 blob 引用） */
function showAvatar(url: string | null, isBlob = false): void {
  if (avatarBlob) URL.revokeObjectURL(avatarBlob);
  avatarBlob = isBlob ? (url ?? '') : '';
  avatarOverride.value = url;
}
// 名册条目跟上（上传回执改写 brief.avatar / 切换 Agent）→ 清本地覆盖与错误
watch(() => [props.agentId, brief.value?.avatar] as const, () => {
  showAvatar(null);
  avatarError.value = '';
});
onUnmounted(() => showAvatar(null));

function pickAvatar(): void {
  avatarInput.value?.click();
}

async function onAvatarFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  // 复位文件输入：不重置时连续选择同一个文件第二次不触发 change
  input.value = '';
  avatarError.value = '';
  if (file.size > 2 * 1024 * 1024) { avatarError.value = '文件大小不能超过 2MB'; return; }
  const targetId = props.agentId; // 上载期间切换 Agent 不串号
  showAvatar(URL.createObjectURL(file), true);
  avatarUploading.value = true;
  try {
    const r = await uploadAvatar(targetId, file);
    showAvatar(avatarUrl(targetId, r.version));
    emit('avatar-changed', targetId, true, r.version);
  } catch (err: any) {
    showAvatar(null);
    avatarError.value = `头像上传失败: ${err.message}`;
  } finally {
    avatarUploading.value = false;
  }
}

async function removeAvatar() {
  avatarError.value = '';
  try {
    await deleteAvatar(props.agentId);
    showAvatar(null);
    emit('avatar-changed', props.agentId, false, undefined);
  } catch (err: any) {
    avatarError.value = `删除头像失败: ${err.message}`;
  }
}
</script>

<template>
  <div class="ap">
    <!-- 页头：返回 + 身份（头像 / 名称 / ID）+ 上 / 下切换 + 保存 -->
    <div class="as-head">
      <Button variant="ghost" size="sm" icon="arrow-left" title="返回 Agent 列表" @click="emit('back')">返回</Button>
      <Avatar :src="avatarSrc" :name="agentName" :size="30" />
      <div class="as-head-title">
        <h3>
          <span class="ap-name">{{ agentName }}</span>
          <span class="as-mono">{{ agentId }}</span>
          <span v-if="raw.virtual" class="ui-badge dim" title="虚拟身份——不跑 LLM 循环，仅作会话路由端点">虚拟</span>
          <BusyRing v-if="switching" :size="13" label="加载 Agent 配置" />
        </h3>
      </div>
      <!-- 动作组成组：窄屏页头折行时「上一位 / 下一位 / 保存」整体换行靠右，不被拆散 -->
      <div class="ap-actions">
        <Button
          variant="ghost" size="sm" icon="chevron-left"
          :disabled="!prevAgent || switching"
          :title="prevAgent ? `上一个：${prevAgent.name || prevAgent.id}` : '已是第一个'"
          aria-label="上一个 Agent"
          @click="prevAgent && emit('switch', prevAgent.id)"
        />
        <Button
          variant="ghost" size="sm" icon="chevron-right"
          :disabled="!nextAgent || switching"
          :title="nextAgent ? `下一个：${nextAgent.name || nextAgent.id}` : '已是最后一个'"
          aria-label="下一个 Agent"
          @click="nextAgent && emit('switch', nextAgent.id)"
        />
        <!-- 保存（M29 P1-3b 随编辑器内迁——保存编排归域；回执与失败反馈归宿主） -->
        <Button
          variant="primary" size="sm" icon="check"
          :disabled="saving || !dirty || switching"
          :title="dirty ? '保存当前 Agent 的配置（含定时任务）' : '无未保存更改'"
          @click="emit('save')"
        >{{ saving ? '保存中…' : '保存配置' }}</Button>
      </div>
    </div>

    <!-- Tabs（kit Tabs line；插件页签 settings-tab:agent 经 items 合成） -->
    <Tabs :items="tabItems" :model-value="tab" @update:model-value="tab = $event" />

    <!-- 页签体：页头 / 页签固定，仅此处滚动 -->
    <div class="ap-body">
      <!-- ====== 基本信息 ====== -->
      <div v-if="tab === 'info'" class="ap-fields">
        <!-- 页签体 = 一组（kit FieldGroup，cr-1699）；名称行的上载 / 失败反馈随行
             （组容器的直系子元素一律视作行、画行间细线——脚注 / 反馈不夹在行间） -->
        <FieldGroup>
          <FieldRow label="名称" description="会话侧栏、消息气泡与会话头显示的名字；点击左侧头像更换（PNG / JPEG / WebP / SVG，不超过 2MB）">
            <div class="ap-field-body">
              <div class="ap-name-ctrl">
                <button type="button" class="ap-avatar" :disabled="avatarUploading" title="点击更换头像" @click="pickAvatar">
                  <Avatar :src="avatarSrc" :name="agentName" :size="40" />
                </button>
                <input
                  ref="avatarInput"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  hidden
                  @change="onAvatarFile"
                >
                <Input
                  :model-value="raw.name ?? ''"
                  placeholder="输入 Agent 名称"
                  class="ap-name-input"
                  @update:model-value="emit('update:raw', { ...raw, name: $event })"
                />
                <IconAction v-if="avatarSrc" icon="trash" label="移除头像" @click="removeAvatar" />
              </div>
              <FeedbackNotice v-if="avatarUploading" text="上传中…" tone="busy" />
              <FeedbackNotice v-if="avatarError" :text="avatarError" tone="error" />
            </div>
          </FieldRow>
          <FieldRow label="工具调用模式" description="LLM 工具面的形态——会话输入框可临时覆盖本档">
            <div class="ap-choice">
              <Segmented :items="modeItems" :model-value="modeValue" @update:model-value="setToolMode" />
              <div class="ap-choice-desc">{{ modeVocab.description }}</div>
            </div>
          </FieldRow>
          <FieldRow label="浏览器层级" description="browser 工具的能力面：只读 ⊂ 交互 ⊂ 注入——会话输入框可临时提档或禁用">
            <div class="ap-choice">
              <Segmented :items="browserItems" :model-value="browserValue" @update:model-value="setBrowserLevel" />
              <div v-if="!browserEquipped" class="ap-choice-note">
                <Icon name="info" :size="12" />
                <span>browser 行未装备——层级随行生效。到「插件与装配 → Agent 壳」下本 Agent 的基座视图装备 browser 行后可设。</span>
              </div>
              <div v-else class="ap-choice-desc">{{ browserVocab.description }}</div>
            </div>
          </FieldRow>
        </FieldGroup>
        <div class="as-anno">行的装备与行内配置不在此处——在「插件与装配 → Agent 壳」下本 Agent 的基座视图。配置保存后下次运行生效。</div>
      </div>

      <!-- ====== 人格 ====== -->
      <div v-else-if="tab === 'persona'" class="ap-fields">
        <div class="as-banner">
          <Icon name="book-open" :size="14" />
          <div><b>AGENTS.md</b> 是人格文档（persona 行装载进提示词）；<b>SYSTEM.md</b> 覆盖平台装配的系统提示词（进阶）。未启用 = 不使用自定义内容。</div>
        </div>
        <FieldGroup>
          <FieldRow label="AGENTS.md" description="定义 Agent 的角色、行为和能力边界">
            <div class="ap-doc">
              <Checkbox :model-value="agentEnabled" @update:model-value="emit('update:agentEnabled', $event)">启用自定义内容</Checkbox>
              <Textarea
                v-if="agentEnabled"
                code
                :rows="14"
                :model-value="agentContent"
                placeholder="输入 AGENTS.md 内容…"
                @update:model-value="emit('update:agentContent', $event)"
              />
            </div>
          </FieldRow>
          <FieldRow label="SYSTEM.md" description="覆盖平台装配的系统提示词——进阶，留空即用平台默认">
            <div class="ap-doc">
              <Checkbox :model-value="sysEnabled" @update:model-value="emit('update:sysEnabled', $event)">启用自定义内容</Checkbox>
              <Textarea
                v-if="sysEnabled"
                code
                :rows="14"
                :model-value="sysContent"
                placeholder="输入 SYSTEM.md 内容…"
                @update:model-value="emit('update:sysContent', $event)"
              />
            </div>
          </FieldRow>
        </FieldGroup>
      </div>

      <!-- ====== 模型 ====== -->
      <div v-else-if="tab === 'llm'" class="ap-fields">
        <template v-if="llmFields.length > 0">
          <!-- 当前生效读出（配置态在场信息，非动作结果反馈——两段结构不压平）：
               置于组前——页签顶部常驻，不随字段多寡滚出视野 -->
          <div class="ap-llm-effective">
            <StatusDot :size="6" status="ok" />
            <span class="ap-llm-effective-txt">
              当前生效：<strong>{{ llmSummary.model || llmSummary.provider || '—' }}</strong>
              <span class="ap-llm-src"> · {{ llmSummary.provider || '自动路由' }} · {{ MODEL_SOURCE_LABEL[llmSummary.source] }}</span>
            </span>
          </div>
          <FieldGroup>
            <!-- 连接选择（连接定义归模型管理——此处只选用；「默认」= 跟随模型池
                 默认连接，不写 provider / model 覆盖） -->
            <FieldRow label="模型连接" description="选择模型连接（baseUrl / API Key 在「模型管理」定义，Agent 面不可覆盖）；「默认」= 跟随模型池的默认连接">
              <Select class="ap-llm-conn" :options="llmProviderOptions" :model-value="llmProvider" @update:model-value="selectLlmProvider" />
            </FieldRow>
            <!-- 字段平铺（cr-173 分组标题退役：字段序即 schema 序）；模型行的默认值
                 脚注 / 清单读取错误随行（组内行间不夹非行元素，cr-1699） -->
            <FieldRow v-for="f in llmVisible" :key="f.key" :label="f.label" :description="f.description" :non-default="isLlmOverridden(f.key)">
              <div class="ap-field-body">
                <div class="ap-llm-ctrl">
                  <span class="ui-badge" :class="isLlmOverridden(f.key) ? 'info' : 'dim'">{{ isLlmOverridden(f.key) ? '本 Agent' : '继承' }}</span>
                  <!-- 模型 ID：纯下拉（「默认」= 按全局设置的默认模型处理；清单 =
                       连接发现缓存 ∪ 自动读取，无手输无「读取」按钮） -->
                  <Select
                    v-if="f.key === 'model'"
                    class="ap-llm-models"
                    :options="llmModelSelectOptions"
                    :model-value="(typeof llmRaw.model === 'string' && llmRaw.model) || ''"
                    @update:model-value="setLLM('model', $event)"
                  />
                  <!-- 推理力度：与会话输入框同词汇（无 / low / high / max；无 = 关闭思考输出） -->
                  <Select
                    v-else-if="f.key === 'reasoning_effort'"
                    class="ap-llm-models"
                    :options="effortOptions"
                    :model-value="effortSelectValue"
                    @update:model-value="setLLM('reasoning_effort', $event)"
                  />
                  <SettingField v-else :field="f" :model-value="getLLM(f.key)" @update:model-value="setLLM(f.key, $event)" />
                  <!-- 原生 title（cr-226）：kit Tooltip 的提示节点在滚动 / 裁剪祖先内
                       会溢出；IconAction 自带 title + aria-label 双通道 -->
                  <IconAction v-if="isLlmOverridden(f.key)" icon="rotate-ccw" :label="revertLabelOf(f.key)" @click="revertLlmToInherit(f.key)" />
                </div>
                <template v-if="f.key === 'model'">
                  <div v-if="!isLlmOverridden('model') && llmModelDefaultHint" class="ap-hint">{{ llmModelDefaultHint }}</div>
                  <FeedbackNotice v-if="!llmModelOptionsMerged.length && llmModelsError" :text="llmModelsError" tone="error" />
                </template>
              </div>
            </FieldRow>
          </FieldGroup>
        </template>
        <div v-else class="as-empty">{{ llmFiltered.length === 0 ? '未找到匹配的设置' : '当前模型无可用配置项' }}</div>
      </div>

      <!-- ====== 定时任务 ====== -->
      <div v-else-if="tab === 'timer'">
        <TimerPane :entries="timers" :saving="saving" @update:entries="emit('update:timers', $event)" @save="emit('saveTimers')" />
      </div>

      <!-- ====== 插件 Agent 设置页签（settings-tab:agent slot） ====== -->
      <div v-else-if="pluginTab">
        <component :is="pluginTab.component" v-bind="pluginTabProps" />
      </div>

      <!-- 兜底（tabItems watch 已把退场页签回落基本信息——此分支仅防御） -->
      <div v-else class="as-empty">未知页签</div>
    </div>
  </div>
</template>

<style scoped>
/* 编辑器页根：占满节高，页头 / 页签固定，仅页签体滚动 */
.ap { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 10px; }
.ap-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.ap-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; flex: none; }
.ap-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
.ap-fields { display: flex; flex-direction: column; gap: 8px; }
.ap-hint { font-size: var(--fs-xs); color: var(--text-3); margin-left: 2px; }
/* 行内附属内容随行（cr-1699：组容器的直系子元素一律视作行——脚注 / 反馈不能夹在
   行间）：控件位 = 纵向列，首行控件横排，其后是该行的脚注 / 反馈 */
.ap-field-body { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }

/* 名称行：头像（可点换图的原生 button——键盘可达）+ 名称输入 + 移除 */
.ap-avatar {
  border: 0; padding: 0; margin: 0; background: none; cursor: pointer;
  border-radius: var(--r-full); line-height: 0; flex: none;
}
.ap-avatar:disabled { cursor: progress; opacity: 0.7; }
.ap-name-ctrl { align-self: stretch; display: flex; align-items: center; gap: 8px; }
.ap-name-input { flex: 1; min-width: 0; }

/* 抉择组：Segmented + 选中档说明 / 前置条件提示（FieldRow 控件位内独占一列） */
.ap-choice { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.ap-choice-desc { font-size: var(--fs-xs); color: var(--text-3); line-height: var(--lh-loose); }
.ap-choice-note {
  display: flex; align-items: flex-start; gap: 5px;
  font-size: var(--fs-xs); color: var(--warn); line-height: var(--lh-loose);
}
.ap-choice-note > svg { flex: none; margin-top: 3px; }

/* 人格文档块：启用开关 + 代码域 */
.ap-doc { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: stretch; gap: 8px; }
.ap-doc > .ui-check { align-self: flex-start; }

/* 模型页签 */
.ap-llm-conn { min-width: 180px; max-width: 280px; }
.ap-llm-models { flex: 1; min-width: 140px; max-width: 320px; }
/* 字段行控件列（徽章 + 控件 + 复位钮）：徽章恒在控件左侧，不随宽度折行 */
.ap-llm-ctrl { align-self: stretch; display: flex; align-items: center; gap: 6px; }
.ap-llm-ctrl > .ui-badge, .ap-llm-ctrl > .ui-icon-action { flex: none; }
.ap-llm-effective {
  display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; max-width: 100%;
  padding: 4px 10px; border-radius: var(--r-sm);
  background: var(--primary-tint); border: 1px solid var(--primary-border-soft);
  font-size: var(--fs-sm); color: var(--text-2); white-space: nowrap;
}
.ap-llm-effective-txt { overflow: hidden; text-overflow: ellipsis; }
.ap-llm-effective strong { color: var(--text-1); font-weight: 600; }
.ap-llm-src { color: var(--text-3); }
</style>
