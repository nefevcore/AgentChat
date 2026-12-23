<!-- ============================================================
  DeclaredConfigField.vue —— 声明配置字段行（声明驱动设置节共用；cr-1690
  自 GeneralSection 抽出）

  一个 ac.globalConfig 声明字段的完整行：控件（布尔 = 开关行；其余 = kit
  FieldRow + SettingField）、提交（即时型选择即写；文本类失焦提交）、默认态
  （已设置 → 恢复缺省；非默认 → 左分栏条）与生效时机说明。写入经节持有的
  写编排面（useConfigWriter：串行化 + 回读 + 反馈）；本件只管草稿 / 格式闸 /
  失败回滚。实例级配置项一律住「通用」节（字段 section 路由 cr-1698 退役）。
  池模型下拉（cr-1987）：type 'model' 字段画 kit Select（选项源 = 池域行注册的插槽，
  modelRefOptions.ts；无源走 SettingField 文本退化形）——「未设置」项 value '' = 删键回落。
  ============================================================ -->
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import type { GlobalConfigField } from 'ac-extension-core';
import { FieldRow, IconAction, Select, toastError } from '@agentchat/webui-kit';
import SettingField from './SettingField.vue';
import { deleteConfigKey, setConfigKey } from '../settingsApi.ts';
import type { ConfigWriter } from '../configWriter.ts';
// 选项源插槽必须经公开说明符取（cr-1488 模块身份）：注册方 llm-pool 经 'ac-client-ui-settings/client/api'
// 写进宿主种子实例；本包组件若相对路径引 modelRefOptions.ts，通道包会另打一份——注册了也读不到
import { ensureModelRefSource, hasModelRefSource, modelRefOptions, withCurrentOption } from 'ac-client-ui-settings/client/api';
import {
  boolOf, controlValueOf, editTextOf, effectTextOf, fieldMetaOf, isDefaultState, isInstant, isNonDefault, isSet, isShortControl, parseCommit, valueAt,
} from '../generalModel.ts';

const props = defineProps<{
  /** 声明字段（config/schema 目录条目的字段） */
  field: GlobalConfigField;
  /** 行标签（节按组名前缀规则派生——generalModel.rowLabelOf） */
  label: string;
  /** 声明方徽章（单字段组时由节传入；缺省不显示） */
  owner?: string;
  /** config/get 现值（写后由节回读刷新——控件绑现值，不做乐观更新） */
  config: unknown;
  /** 节持有的写编排面 */
  writer: ConfigWriter;
}>();

/** 文本类控件的在编草稿（键 → 输入框文本；提交/回显后清除，回落现值派生） */
const drafts = reactive<Record<string, string | undefined>>({});
/** 控件重挂计数：非法提交回显时强制重挂——同一 tick 内「写草稿 + 失焦」
 *  时 vnode 前后值相同，Vue 不下发 DOM 更新，输入框会停留在非法文本 */
const remount = ref(0);
const busy = computed(() => props.writer.busyKey.value !== '');

// ── 池模型下拉（cr-1987）：选项源插槽在挂载时 ensure 一次；源缺席 = 文本退化形（走 SettingField） ──
const modelSource = computed(() => hasModelRefSource());
const modelOptions = computed(() => withCurrentOption(modelRefOptions(props.field.placeholder ?? '默认'), valueAt(props.config, props.field.key)));
onMounted(() => ensureModelRefSource());

/** 即时型（布尔 / 枚举 / 池模型）：选择即写；池模型的「未设置」项（''）= 删键回落缺省，不落 '' 到盘 */
async function onPick(v: unknown): Promise<void> {
  const f = props.field;
  if (f.type === 'model' && v === '') {
    await reset(); // 「未设置」项 = 删键回落缺省（不落 '' 到盘）
    return;
  }
  await props.writer.write(f, () => setConfigKey(f.key, v), '已保存 · ' + effectTextOf(f), '保存失败：');
}

function onToggle(ev: Event): void {
  void onPick((ev.target as HTMLInputElement).checked);
}

function reset(): void {
  const f = props.field;
  void props.writer.write(f, () => deleteConfigKey(f.key), '已恢复缺省 · ' + effectTextOf(f), '恢复缺省失败：');
}

/** SettingField 双职责分发：即时型直接写；文本型只记草稿（失焦再提交） */
function onUpdate(v: unknown): void {
  if (isInstant(props.field)) {
    void onPick(v);
    return;
  }
  drafts[props.field.key] = String(v);
}

/** 回显现值：非法 / 失败后输入框回到现值的编辑文本并重挂控件 */
function reflectCurrent(): void {
  drafts[props.field.key] = editTextOf(props.field, valueAt(props.config, props.field.key));
  remount.value++;
}

/** 文本类失焦提交：与现值相同 = 空操作；格式闸不过 = toast + 回显现值 */
function commitText(): void {
  const f = props.field;
  const text = drafts[f.key];
  if (isInstant(f) || text === undefined || busy.value) return;
  const parsed = parseCommit(f, text);
  if (parsed.kind === 'invalid') {
    reflectCurrent();
    toastError(f.label + '：' + parsed.error);
    return;
  }
  const restore = parsed.kind === 'clear';
  const value = parsed.kind === 'value' ? parsed.value : undefined;
  if (JSON.stringify(value) === JSON.stringify(valueAt(props.config, f.key))) {
    delete drafts[f.key]; // 无实质变化（含「清空」而键本就缺席）
    return;
  }
  void props.writer.write(
    f,
    restore ? () => deleteConfigKey(f.key) : () => setConfigKey(f.key, value),
    (restore ? '已恢复缺省 · ' : '已保存 · ') + effectTextOf(f),
    '保存失败：',
  ).then((ok) => {
    if (ok) delete drafts[f.key];
    else reflectCurrent();
  });
}
</script>

<template>
  <!-- 布尔：开关行（label 左、开关右——选择即写） -->
  <div v-if="field.type === 'boolean'" class="dc-row" :class="{ 'is-non-default': isNonDefault(config, field) }">
    <div class="dc-info">
      <div class="dc-name">
        {{ label }}
        <span v-if="isDefaultState(config, field)" class="ui-badge dim dc-default" :title="'未设置——当前生效的是声明缺省值'">缺省</span>
        <span v-if="owner" class="ui-badge dim dc-owner" :title="'声明方：' + owner">{{ owner }}</span>
      </div>
      <div v-if="field.description" class="dc-desc">{{ field.description }}</div>
    </div>
    <IconAction v-if="isSet(config, field)" icon="rotate-ccw" label="恢复缺省" @click="reset" />
    <label class="ui-switch" :title="effectTextOf(field)">
      <input type="checkbox" :checked="boolOf(config, field)" :disabled="busy" @change="onToggle" />
      <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
    </label>
  </div>
  <!-- 池模型下拉（cr-1987）：kit Select 直挂控件列（同「默认会话设置」节的模型行）；选择即写 -->
  <FieldRow v-else-if="field.type === 'model' && modelSource" :label="label" :description="field.description" :non-default="isNonDefault(config, field)" :short-control="isShortControl(field)">
    <div class="dc-ctrl">
      <Select :options="modelOptions" :model-value="String(valueAt(config, field.key) ?? '')" @update:model-value="onPick" />
      <IconAction v-if="isSet(config, field)" icon="rotate-ccw" label="恢复缺省" @click="reset" />
      <span v-if="owner" class="ui-badge dim dc-owner" :title="'声明方：' + owner">{{ owner }}</span>
    </div>
  </FieldRow>
  <!-- 其余：kit FieldRow + SettingField（即时型选择即写；文本型失焦提交；短控件并排、长输入上下——cr-1715） -->
  <FieldRow v-else :label="label" :description="field.description" :non-default="isNonDefault(config, field)" :short-control="isShortControl(field)">
    <div class="dc-ctrl" @focusout="commitText">
      <SettingField
        :key="field.key + ':' + remount"
        :field="fieldMetaOf(field)"
        :model-value="controlValueOf(field, config, drafts)"
        @update:model-value="onUpdate"
      />
      <IconAction v-if="isSet(config, field)" icon="rotate-ccw" label="恢复缺省" @click="reset" />
      <span v-if="isDefaultState(config, field)" class="ui-badge dim dc-default" :title="'未设置——当前生效的是声明缺省值'">缺省</span>
      <span v-if="owner" class="ui-badge dim dc-owner" :title="'声明方：' + owner">{{ owner }}</span>
    </div>
    <div v-if="isSet(config, field) && field.effect && field.effect !== 'immediate'" class="dc-effect">{{ effectTextOf(field) }}</div>
  </FieldRow>
</template>

<style scoped>
/* 布尔开关行：与 kit FieldRow 同规格的描边行；非默认态 = 左 4px 主色分栏条
  （cr-164 分栏语义——开关行不走 FieldRow，配方在此对齐）。形态三件与 FieldRow
  读同一组 --field-* 变量（cr-1697）——kit FieldGroup 组内与本件其余字段的
  FieldRow 一并归平 */
.dc-row {
  position: relative; display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4);
  border: var(--field-border, 1px solid var(--line));
  border-radius: var(--field-radius, var(--r-sm));
  box-shadow: var(--field-shadow, var(--shadow-input));
}
.dc-row.is-non-default {
  border-radius: var(--field-radius-bar, 4px) var(--field-radius, var(--r-sm)) var(--field-radius, var(--r-sm)) var(--field-radius-bar, 4px);
  overflow: hidden;
}
.dc-row.is-non-default::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--primary); }
.dc-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.dc-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.dc-owner, .dc-default { font-weight: 400; }
.dc-default { order: var(--field-order-action, 0); }
.dc-desc { font-size: var(--fs-sm); color: var(--text-3); line-height: 1.6; }

/* 并排形态（FieldRow short-control，cr-1715）：包裹层读 FieldRow 下发的对齐值——主控件贴
   控件列右缘；声明方徽章 / 生效说明排到其左（复位钮由 kit FieldRow 统一排前），与布尔
   开关行 [复位][开关] 同序。上下布局下两变量取缺省值 = DOM 序、靠左，长相不变。 */
.dc-ctrl { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); justify-content: var(--field-ctrl-align, flex-start); }
.dc-owner, .dc-effect { order: var(--field-order-action, 0); }
.dc-effect { font-size: var(--fs-xs); color: var(--text-3); }
</style>