<script setup lang="ts">
// ============================================================
// components/DeclaredUnitFields.vue —— 声明单元字段组 · 草稿态渲染（cr-1760 立；cr-1803
// 自 ui-agents AgentUnitFields 下沉 ui-settings 并泛化为作用域无关：scope=agent 写
// Agent 差异层、scope=workspace 写工作区设置层——同一份声明、同一个渲染器）
//
// 一个 per-Agent 单元（agentConfig 组）的字段行：控件 / 类型闸 / 编辑文本复用
// ui-settings 的声明渲染纯函数（fieldMetaOf / parseCommit / editTextOf / isInstant /
// isShortControl）与 SettingField 原子——与全局设置同一套视觉语言（FieldRow short-
// control 并排、非默认左条、恢复继承钮）。与 DeclaredConfigField 的分界：那边是
// 「单键即写 + 回读」（config/set），本件是 Agent 面板「统一保存」草稿模型的一个
// 分区——控件只改草稿（emit update），落盘归 saveAgent。
// cr-1779：flat prop——行配置分区改「分区级一个组、单元分段」，本件在段内平铺
//（不自框；kit FieldGroup flat）；缺省仍自框（独立消费面）。
//
// 三态：键在草稿 = 本层覆盖（左条 + 恢复钮）；键不在草稿 = 继承——说明位读出
// 继承来源的值（全局层 settings.<unit>.<name> 在场 =「继承全局：X」，否则 = 声明缺省
// 「缺省：X」）。枚举下拉多一个「继承」首项（'' 值——写回 = 从草稿删键）。
// scope 只分叉文案（说明来源 / 继承去向 / 钮标签），控件与草稿语义两 scope 同款。
// 池模型字段（type 'model'，cr-1987）：有选项源画 kit Select（首项仍是「继承」——其后是
// 池域行给的 name@model 选项）；无源走 SettingField 文本退化形。
// ============================================================
import { computed, onMounted, reactive } from 'vue';
import type { AgentConfigEntry, AgentConfigField, GlobalConfigField } from 'ac-client-ui-settings/client/api';
import { FieldGroup, FieldRow, IconAction, Select, toastError } from '@agentchat/webui-kit';
import { SettingField, editTextOf, isInstant, isShortControl, parseCommit } from 'ac-client-ui-settings/client/api';
// 选项源插槽经公开说明符取（模块身份与注册方 llm-pool 同一份——见 DeclaredConfigField 同注）
import { ensureModelRefSource, hasModelRefSource, modelRefOptions, withCurrentOption } from 'ac-client-ui-settings/client/api';

const props = defineProps<{
  unit: AgentConfigEntry;
  /** 本 Agent 草稿单元（raw.units[unit]；缺省 = 继承态） */
  draft: Record<string, unknown> | undefined;
  /** 全局默认层 settings.<unit> 现值（继承态说明读出） */
  inherited: Record<string, unknown> | undefined;
  /** 平铺形态（cr-1779）：所在面已由外层 FieldGroup 承框（行配置分区按单元分段、
   *  分区级一个组）——本件不再自框，只排行距；内边距归所在面（kit flat，cr-1725） */
  flat?: boolean;
  /** 作用域（cr-1803）：agent = Agent 差异层（说明取 agentDescription、继承去向「全局」）；
   *  workspace = 工作区设置层（说明取 description、未设置时回落 Agent / 全局） */
  scope?: 'agent' | 'workspace';
}>();
const isWorkspace = computed(() => props.scope === 'workspace');
const emit = defineEmits<{ (e: 'set', name: string, value: unknown): void }>();

const drafts = reactive<Record<string, string | undefined>>({});
/** 控件重挂计数（按字段——一个字段回显时只重挂它自己的控件，不丢其它字段的焦点） */
const remounts = reactive<Record<string, number>>({});
const modelSource = computed(() => hasModelRefSource());
onMounted(() => ensureModelRefSource());

/** 继承值：全局层在场 > 声明缺省（undefined = 无来源——说明位不读出值） */
function inheritedOf(f: AgentConfigField): unknown {
  if (props.inherited !== undefined && f.name in props.inherited) return props.inherited[f.name];
  return f.default;
}

/** 说明文案：声明说明 + 继承态时读出来源值 */
function descOf(f: AgentConfigField): string {
  const base = isWorkspace.value ? (f.description ?? '') : (f.agentDescription ?? f.description ?? '');
  if (props.draft !== undefined && f.name in props.draft) return base;
  const v = inheritedOf(f);
  if (v === undefined) return base;
  const from = props.inherited !== undefined && f.name in props.inherited ? (isWorkspace.value ? '全局：' : '继承全局：') : '缺省：';
  const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
  const hint = from + (text.length > 60 ? text.slice(0, 60) + '…' : text);
  return base ? base + '（' + hint + '）' : hint;
}

function isOverridden(f: AgentConfigField): boolean {
  return props.draft !== undefined && f.name in props.draft;
}

/** 下拉选项：枚举 + 「继承」首项（文案含继承去向）。继承项文案 = 「继承（X）」，X 取 enumLabels——
 *  可带括号说明（如「转后台继续（推荐）」），整体较长：枚举行的控件列放宽到 240 且下拉撑满列宽
 *  （见模板内联 --field-ctrl-w 与 .auf-ctrl 的覆盖规则，cr-1779） */
function selectOptionsOf(f: AgentConfigField): Array<{ label: string; value: string; group?: string; icon?: string; iconColor?: string }> {
  // 池模型字段（cr-1987）：候选项 = 池域行给的 name@model（去掉源的「未设置」首项——本件的
  // 首项是带继承语义的「继承（X）」）；草稿现值不在清单（连接已删 / 模型下架）保留可见可改
  const opts: Array<{ label: string; value: string; group?: string; icon?: string; iconColor?: string }> = f.type === 'model'
    ? withCurrentOption(modelRefOptions('').filter((o) => o.value !== ''), props.draft?.[f.name])
    : (f.enum ?? []).map((v) => ({ label: f.enumLabels?.[v] ?? v, value: v }));
  const v = inheritedOf(f);
  const text = v !== undefined && typeof v !== 'object' ? (f.enumLabels?.[String(v)] ?? String(v)) : undefined;
  const inheritWord = isWorkspace.value ? '未设置' : '继承';
  // workspace scope 的枚举词条常自带括号说明（「一次性（缺省：每次全新 profile…）」）
  // ——外套一层成「未设置（一次性（…））」双括号嵌套，改中点分隔；agent scope 维持
  // 「继承（X）」既有契约（agent-settings-panel.test 锁定）
  const label = text === undefined ? inheritWord
    : isWorkspace.value ? inheritWord + ' · ' + text
    : inheritWord + '（' + text + '）';
  return [{ label, value: '' }, ...opts];
}

/** 控件绑定值：覆盖态 = 草稿值；继承态 = ''（下拉的继承首项）/ 空文本 */
function controlValueOf(f: AgentConfigField): unknown {
  const g = toGlobalShape(f);
  if (props.draft !== undefined && f.name in props.draft) {
    const v = props.draft[f.name];
    return drafts[f.name] ?? (isInstant(g) ? v : editTextOf(g, v));
  }
  return isInstant(g) ? '' : (drafts[f.name] ?? '');
}

/** 声明字段 → 全局字段形（ui-settings 纯函数的入参形状：key = 单元.字段——剥 Agent 专属键） */
function toGlobalShape(f: AgentConfigField): GlobalConfigField {
  const { name: _n, agentDescription: _ad, ...rest } = f;
  return { ...rest, key: props.unit.unit + '.' + f.name };
}

function onUpdate(f: AgentConfigField, v: unknown): void {
  const g = toGlobalShape(f);
  if (isInstant(g)) {
    if (f.type === 'boolean') { emit('set', f.name, v); return; }
    // 枚举下拉：'' = 继承（删键）
    const s = String(v);
    if (s === '') { emit('set', f.name, undefined); return; }
    emit('set', f.name, s);
    return;
  }
  drafts[f.name] = String(v);
}

function reflect(f: AgentConfigField): void {
  drafts[f.name] = props.draft !== undefined && f.name in props.draft ? editTextOf(toGlobalShape(f), props.draft[f.name]) : '';
  remounts[f.name] = (remounts[f.name] ?? 0) + 1;
}

/** 文本类失焦提交：与草稿现值相同 = 空操作；格式闸不过 = toast + 回显 */
function commitText(f: AgentConfigField): void {
  const text = drafts[f.name];
  if (isInstant(toGlobalShape(f)) || text === undefined) return;
  const parsed = parseCommit(toGlobalShape(f), text);
  if (parsed.kind === 'invalid') {
    reflect(f);
    toastError(f.label + '：' + parsed.error);
    return;
  }
  const value = parsed.kind === 'value' ? parsed.value : undefined;
  if (props.draft !== undefined && f.name in props.draft && JSON.stringify(value) === JSON.stringify(props.draft[f.name])) {
    delete drafts[f.name];
    return;
  }
  emit('set', f.name, value);
  delete drafts[f.name];
}

/** 恢复继承 = 从草稿删键 */
const inheritLabel = computed(() => isWorkspace.value ? '删除本工作区覆盖（回落 Agent 设置 / 全局 / 缺省）' : '恢复继承（删除本 Agent 覆盖，回落全局 / 缺省）');
function inherit(f: AgentConfigField): void {
  emit('set', f.name, undefined);
  delete drafts[f.name];
}

const fieldMetaOf = (f: AgentConfigField) => {
  const g = toGlobalShape(f);
  const base = { key: g.key, label: g.label, description: '' };
  switch (g.type) {
    case 'number':
      return { ...base, type: 'number' as const, min: g.min, max: g.max, step: g.step, placeholder: g.default === undefined ? undefined : '缺省 ' + String(g.default) };
    case 'string':
      return g.enum !== undefined
        ? { ...base, type: 'select' as const, options: selectOptionsOf(f) }
        : { ...base, type: 'text' as const, placeholder: g.default === undefined ? undefined : '缺省 ' + String(g.default) };
    case 'list':
      return { ...base, type: 'textarea' as const, placeholder: '每行一项', rows: 4 };
    case 'json':
      return { ...base, type: 'textarea' as const, placeholder: 'JSON', rows: 5 };
    case 'text':
      return { ...base, type: 'textarea' as const, rows: 4 };
    case 'model':
      return { ...base, type: 'text' as const, placeholder: g.placeholder };
    default:
      return { ...base, type: 'text' as const };
  }
};

const fields = computed(() => props.unit.fields);
</script>

<template>
  <FieldGroup class="auf" compact :flat="flat">
    <!-- 布尔字段：开关行（label 左、说明下、开关右——改草稿） -->
    <div
      v-for="f in fields.filter((x) => x.type === 'boolean')"
      :key="f.name"
      class="auf-row"
      :class="{ 'is-non-default': isOverridden(f) }"
    >
      <div class="auf-info">
        <div class="auf-name">{{ f.label }}</div>
        <div v-if="descOf(f)" class="auf-desc">{{ descOf(f) }}</div>
      </div>
      <IconAction v-if="isOverridden(f)" icon="rotate-ccw" :label="inheritLabel" @click="inherit(f)" />
      <label class="ui-switch" :title="f.description">
        <input
          type="checkbox"
:checked="(draft !== undefined && f.name in draft) ? draft[f.name] === true : inheritedOf(f) === true"
          @change="onUpdate(f, ($event.target as HTMLInputElement).checked)"
        />
        <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
      </label>
    </div>
    <!-- 池模型字段（cr-1987，有选项源）：kit Select 直挂控件列；首项「继承」= 删键 -->
    <FieldRow
      v-for="f in fields.filter((x) => x.type === 'model' && modelSource)"
      :key="f.name"
      :label="f.label"
      :description="descOf(f)"
      :non-default="isOverridden(f)"
      :short-control="isShortControl(toGlobalShape(f))"
      :style="{ '--field-ctrl-w': '240px' }"
    >
      <div class="auf-ctrl">
        <Select :options="selectOptionsOf(f)" :model-value="String(controlValueOf(f) ?? '')" @update:model-value="onUpdate(f, $event)" />
        <IconAction v-if="isOverridden(f)" icon="rotate-ccw" :label="inheritLabel" @click="inherit(f)" />
      </div>
    </FieldRow>
    <!-- 其余：kit FieldRow + SettingField -->
    <FieldRow
      v-for="f in fields.filter((x) => x.type !== 'boolean' && !(x.type === 'model' && modelSource))"
      :key="f.name"
      :label="f.label"
      :description="descOf(f)"
      :non-default="isOverridden(f)"
      :short-control="isShortControl(toGlobalShape(f))"
      :style="f.enum !== undefined ? { '--field-ctrl-w': '240px' } : undefined"
    >
      <div class="auf-ctrl" @focusout="commitText(f)">
        <SettingField
          :key="unit.unit + '.' + f.name + ':' + (remounts[f.name] ?? 0)"
          :field="fieldMetaOf(f)"
          :model-value="controlValueOf(f)"
          @update:model-value="onUpdate(f, $event)"
        />
        <IconAction v-if="isOverridden(f)" icon="rotate-ccw" :label="inheritLabel" @click="inherit(f)" />
      </div>
    </FieldRow>
  </FieldGroup>
</template>

<style scoped>
/* 布尔开关行：与 kit FieldRow 同规格（cr-164 分栏语义——配方对齐 DeclaredConfigField） */
.auf { display: flex; flex-direction: column; }
.auf-row {
  position: relative; display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4);
  border: var(--field-border, 1px solid var(--line));
  border-radius: var(--field-radius, var(--r-sm));
  box-shadow: var(--field-shadow, var(--shadow-input));
}
.auf-row.is-non-default {
  border-radius: var(--field-radius-bar, 4px) var(--field-radius, var(--r-sm)) var(--field-radius, var(--r-sm)) var(--field-radius-bar, 4px);
  overflow: hidden;
}
.auf-row.is-non-default::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--primary); }
.auf-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.auf-name { font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.auf-desc { font-size: var(--fs-sm); color: var(--text-3); line-height: 1.6; }
.auf-ctrl { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); justify-content: var(--field-ctrl-align, flex-start); }
/* SettingField 的按类型定宽（.sf-w-select 180 等，cr-162）早于 FieldRow 的控件列宽声明（cr-1715）——
   在本件的列内让下拉 / 数字撑满列宽，列宽才真正生效（否则行上调多少都是 180）。枚举行的列宽
   240（模板内联）：继承项文案「继承（X）」的 X 取 enumLabels、可带括号说明（「转后台继续（推荐）」
   ≈ 13 全角字 = 169px），加 padding 22 + 箭头 16 → 200 装不下、240 够（cr-1779） */
.auf-ctrl > :deep(.sf-w-select), .auf-ctrl > :deep(.sf-w-short) { flex: 1 1 auto; width: auto; min-width: 0; }

</style>
