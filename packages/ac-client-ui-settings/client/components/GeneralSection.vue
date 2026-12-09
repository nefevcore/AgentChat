<!-- ============================================================
  GeneralSection.vue —— 「通用」设置节：实例级全局配置的声明驱动聚合面

  settings:section 选举席贡献（section: 'general'，order 10 头位）。
  数据源 = config/schema（row-catalog 顶层 globalConfig——各 owning 包经
  package.json ac.globalConfig 自述的实例级配置键，构建期聚合）+ config/get
  现值。本组件零键清单：面板长什么样由声明目录决定——新增配置点 = owning
  包加一条声明 + 重跑 gen，前端零改动（cr-1097 的 devMode 硬编码随本面退役，
  cr-1684）。
  写入：单键 config/set 点路径（只动这一个键，兄弟键零触碰）；恢复缺省 =
  config/delete。布尔开关 / 枚举下拉选择即写；文本类失焦提交（格式闸不过
  = toast + 回显现值）。
  ============================================================ -->
<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue';
import type { GlobalConfigEntry, GlobalConfigField } from 'ac-extension-core';
import { FeedbackNotice, FieldRow, IconAction, toastError, toastOk } from '@agentchat/webui-kit';
import SettingField from './SettingField.vue';
import { deleteConfigKey, getGlobalConfig, getGlobalConfigSchema, setConfigKey } from '../settingsApi.ts';
import {
  boolOf, editTextOf, effectTextOf, fieldMetaOf, isInstant, isNonDefault, isSet, parseCommit, valueAt,
} from '../generalModel.ts';

const groups = ref<GlobalConfigEntry[]>([]);
const config = ref<Record<string, unknown>>({});
const loading = ref(true);
const loadError = ref('');
/** 在途写的键（串行化——在途期间控件禁用，防重复点击与回显错位） */
const busyKey = ref('');
/** 文本类控件的在编草稿（键 → 输入框文本；提交/回显后清除，回落现值派生） */
const drafts = reactive<Record<string, string | undefined>>({});
/** 控件重挂计数（键 → 次数）：非法提交回显时强制重挂——同一 tick 内「写草稿 + 失焦」
 *  时 vnode 前后值相同，Vue 不下发 DOM 更新，输入框会停留在非法文本 */
const remount = reactive<Record<string, number>>({});

async function load(): Promise<void> {
  try {
    const [schema, cfg] = await Promise.all([getGlobalConfigSchema(), getGlobalConfig()]);
    groups.value = schema.groups;
    config.value = cfg.config;
    loadError.value = '';
  } catch (e) {
    loadError.value = '全局配置目录不可用：' + (e instanceof Error ? e.message : String(e));
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });

/** 单字段组：不画组标题（组名只在与字段名不同时作前缀词） */
function solo(g: GlobalConfigEntry): boolean {
  return g.fields.length === 1;
}

/** 行标签：字段名；单字段组且组名不同 → 组名作前缀（「定时任务 · 时区」） */
function rowLabel(g: GlobalConfigEntry, f: GlobalConfigField): string {
  return solo(g) && g.label !== f.label ? g.label + ' · ' + f.label : f.label;
}

function editOf(f: GlobalConfigField): string {
  return drafts[f.key] ?? editTextOf(f, valueAt(config.value, f.key));
}

/** 提交成功后的面内收尾：回读现值（写后面貌以服务端为准）→ 解锁 → 反馈。
 *  回读失败归调用方 catch（解锁 + 错误 toast）——在途锁覆盖到回读完成。 */
async function afterWrite(text: string): Promise<void> {
  config.value = (await getGlobalConfig()).config;
  busyKey.value = '';
  toastOk(text);
}

async function reset(f: GlobalConfigField): Promise<void> {
  if (busyKey.value !== '') return;
  busyKey.value = f.key;
  try {
    await deleteConfigKey(f.key);
    await afterWrite('已恢复缺省 · ' + effectTextOf(f));
  } catch (e) {
    busyKey.value = '';
    toastError('恢复缺省失败：' + (e instanceof Error ? e.message : String(e)));
  }
}

/** 即时型（布尔 / 枚举）：选择即写 */
async function onPick(f: GlobalConfigField, v: unknown): Promise<void> {
  if (busyKey.value !== '') return;
  busyKey.value = f.key;
  try {
    await setConfigKey(f.key, v);
    await afterWrite('已保存 · ' + effectTextOf(f));
  } catch (e) {
    busyKey.value = '';
    toastError('保存失败：' + (e instanceof Error ? e.message : String(e)));
  }
}

function onToggle(f: GlobalConfigField, ev: Event): void {
  void onPick(f, (ev.target as HTMLInputElement).checked);
}

/** SettingField 双职责分发：即时型直接写；文本型只记草稿（失焦再提交） */
function onUpdate(f: GlobalConfigField, v: unknown): void {
  if (isInstant(f)) {
    void onPick(f, v);
    return;
  }
  drafts[f.key] = String(v);
}

/** 文本类失焦提交：与现值相同 = 空操作；格式闸不过 = toast + 回显现值 */
function commitText(f: GlobalConfigField): void {
  const text = drafts[f.key];
  if (isInstant(f) || text === undefined || busyKey.value !== '') return;
  const parsed = parseCommit(f, text);
  if (parsed.kind === 'invalid') {
    drafts[f.key] = editTextOf(f, valueAt(config.value, f.key));
    remount[f.key] = (remount[f.key] ?? 0) + 1;
    toastError(f.label + '：' + parsed.error);
    return;
  }
  const next = parsed.kind === 'clear' ? undefined : parsed.value;
  if (JSON.stringify(next) === JSON.stringify(valueAt(config.value, f.key))) {
    delete drafts[f.key]; // 无实质变化（含「清空」而键本就缺席）
    return;
  }
  busyKey.value = f.key;
  const write = parsed.kind === 'clear'
    ? deleteConfigKey(f.key).then(() => '已恢复缺省 · ' + effectTextOf(f))
    : setConfigKey(f.key, parsed.value).then(() => '已保存 · ' + effectTextOf(f));
  void write
    .then((text) => { delete drafts[f.key]; return afterWrite(text); })
    .catch((e: unknown) => {
      drafts[f.key] = editTextOf(f, valueAt(config.value, f.key)); // 同上：显式回显现值 + 重挂
      remount[f.key] = (remount[f.key] ?? 0) + 1;
      busyKey.value = '';
      toastError('保存失败：' + (e instanceof Error ? e.message : String(e)));
    });
}
</script>

<template>
  <div class="gs-section">
    <p class="gs-sub">实例级全局配置——每一项由其所属插件包声明；保存即落盘，生效时机见各项说明。</p>
    <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
    <div v-else-if="loading" class="gs-status">加载中…</div>
    <div v-else-if="groups.length === 0" class="gs-status">暂无可配置的全局项</div>
    <section v-for="g in groups" :key="g.id" class="gs-group">
      <header v-if="!solo(g)" class="gs-head">
        <span class="gs-head-title">{{ g.label }}</span>
        <span class="ui-badge dim" :title="'声明方：' + g.owner">{{ g.owner }}</span>
      </header>
      <p v-if="!solo(g) && g.description" class="gs-head-desc">{{ g.description }}</p>
      <div class="gs-fields">
        <template v-for="f in g.fields" :key="f.key">
          <!-- 布尔：开关行（label 左、开关右——选择即写） -->
          <div v-if="f.type === 'boolean'" class="gs-row" :class="{ 'is-non-default': isNonDefault(config, f) }">
            <div class="gs-info">
              <div class="gs-name">
                {{ rowLabel(g, f) }}
                <span v-if="solo(g)" class="ui-badge dim gs-owner" :title="'声明方：' + g.owner">{{ g.owner }}</span>
              </div>
              <div v-if="f.description" class="gs-desc">{{ f.description }}</div>
            </div>
            <IconAction v-if="isSet(config, f)" icon="rotate-ccw" label="恢复缺省" @click="reset(f)" />
            <label class="ui-switch" :title="effectTextOf(f)">
              <input type="checkbox" :checked="boolOf(config, f)" :disabled="busyKey !== ''" @change="onToggle(f, $event)" />
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
          <!-- 其余：kit FieldRow + SettingField（即时型选择即写；文本型失焦提交） -->
          <FieldRow v-else :label="rowLabel(g, f)" :description="f.description" :non-default="isNonDefault(config, f)">
            <div class="gs-ctrl" @focusout="commitText(f)">
              <SettingField
                :key="f.key + ':' + (remount[f.key] ?? 0)"
                :field="fieldMetaOf(f)"
                :model-value="isInstant(f) ? undefined : editOf(f)"
                @update:model-value="onUpdate(f, $event)"
              />
              <IconAction v-if="isSet(config, f)" icon="rotate-ccw" label="恢复缺省" @click="reset(f)" />
              <span v-if="solo(g)" class="ui-badge dim gs-owner" :title="'声明方：' + g.owner">{{ g.owner }}</span>
            </div>
            <div v-if="isSet(config, f) && f.effect && f.effect !== 'immediate'" class="gs-effect">{{ effectTextOf(f) }}</div>
          </FieldRow>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.gs-section { display: flex; flex-direction: column; gap: var(--space-4); }
.gs-sub { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
.gs-status { padding: var(--space-6) 0; text-align: center; color: var(--text-3); font-size: var(--fs-md); }

/* 组：标题行 + 字段列（单字段组不画标题——见 rowLabel 前缀规则） */
.gs-group { display: flex; flex-direction: column; gap: var(--space-2); }
.gs-head { display: flex; align-items: center; gap: var(--space-2); padding-top: var(--space-2); }
.gs-head-title { font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); }
.gs-head-desc { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
.gs-fields { display: flex; flex-direction: column; gap: var(--space-2); }

/* 布尔开关行：与 kit FieldRow 同规格的描边行；非默认态 = 左 4px 主色分栏条
  （cr-164 分栏语义——开关行不走 FieldRow，配方在此对齐） */
.gs-row { position: relative; display: flex; align-items: center; gap: var(--space-3); padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); }
.gs-row.is-non-default { border-radius: 4px var(--r-sm) var(--r-sm) 4px; overflow: hidden; }
.gs-row.is-non-default::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--primary); }
.gs-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.gs-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.gs-owner { font-weight: 400; }
.gs-desc { font-size: var(--fs-xs); color: var(--text-3); line-height: 1.6; }

.gs-ctrl { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); }
.gs-effect { font-size: var(--fs-xs); color: var(--text-3); }
</style>