<script setup lang="ts">
// ============================================================
// client/AgentBaseView.vue —— 基座装配 · Agent 基座视图（cr-1682）
//
// 每个 Agent 的 agent.patch.yml 是菜单片段：点名 = 装备，不点名 = 不装。
// 顶部合成条显示 骨架 ∪ 装备 ∪ 第三方 = 总行数；「← Agent 壳」随时回到父节点。
//
// 取数：agents/assembly（tools.include = 骨架 ∪ 片段行 id；settings = 行内
// config 差异层；tools.enabled = 活壳生效工具名）。装配面经活壳——读操作
// 可能拉起壳（既有行为，与原「插件配置」页签同）。
// 写面：agents/assembly/update——rows 全量意图（骨架行恒在集）+ settings
// 单元补丁（null = 删单元）。编辑态本地草稿 + 保存钮（与 Agent 编辑器同
// 纪律：切 Agent / 关面板丢草稿——本视图 key=agentId 即重挂载）。
//
// 配置三层归因：本 Agent 覆盖 > shell 全局默认 > 行缺省——只画行内 config
// （旧 settings.<ns> 差异层通道不建模）。键面 = configKeys 声明 ∪ 两层键并集。
// cr-1762 写读分离修复：进声明面的单元（declaredUnits——config/schema units）参数
// 配置归设置面板（Agent 设置「行配置」分区写 agents/<id>/<unit>.json——与本视图
// agents/assembly/update settings 补丁落同一文件；全局设置同名项写 config.json
// settings.<unit>——本视图此前按它展示「继承」却只能写 shell.patch.yml 的行装载
// config）。本视图对声明单元**只读**（chips + 指路），内联编辑只列 configKeys 声明
// 键、不再按两层现值并集推断控件（声明之外的键不编辑——否则又是一个「两种可配置项」）。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { BusyRing, Button, Icon, SearchInput, Select, Tabs } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { AgentBriefInfo, LayerEntry } from './pluginApi.ts';
import {
  CATEGORY_ICONS, CATEGORY_LABELS, CATEGORY_ORDER, categoryOf, fmtVal, recordOf, type RowCategory,
} from './baseAssemblyModel.ts';
import type { RichRow } from './baseAssemblyModel.ts';
import BaseHead from './BaseHead.vue';
import RowDrawer from './RowDrawer.vue';

const props = defineProps<{
  agent: AgentBriefInfo;
  skeleton: RichRow[];
  capability: RichRow[];
  disabledMap: Map<string, LayerEntry>;
  rowById: Map<string, RichRow>;
  globalSettings: Record<string, unknown>;
  /** 进声明面的单元（cr-1762）——参数配置归设置面板，本视图只读 */
  declaredUnits: Set<string>;
}>();
const emit = defineEmits<{ (e: 'pending', text: string): void }>();
/** 详情抽屉目标行 */
const detailRow = ref<RichRow | null>(null);
const rpc = useClientContext()?.rpc ?? null;
/** 抽屉的 shell 层（disabledMap 的来源视图——抽屉只读停用 / 豁免态） */
const layerList = computed(() => [...props.disabledMap.values()]);

// ── 装配草稿（保存前本地态） ──
const loaded = ref<api.AgentAssembly | null>(null);
const draftRows = ref<Set<string>>(new Set());
const draftSettings = ref<Record<string, Record<string, unknown> | null>>({});
const savedKey = ref('');
const loadError = ref('');
const saving = ref(false);

function keyOf(): string {
  return JSON.stringify({ rows: [...draftRows.value].sort(), settings: draftSettings.value });
}
const dirty = computed(() => savedKey.value !== '' && keyOf() !== savedKey.value);

async function load(): Promise<void> {
  if (!rpc) return;
  loadError.value = '';
  try {
    const a = await api.getAgentAssembly(rpc, props.agent.id);
    loaded.value = a;
    draftRows.value = new Set(a.rows);
    draftSettings.value = {};
    savedKey.value = JSON.stringify({ rows: [...a.rows].sort(), settings: {} });
  } catch (e) {
    loadError.value = '装配视图加载失败: ' + (e instanceof Error ? e.message : String(e));
  }
}
onMounted(() => { void load(); });

/** 草稿增删（相对装配回包的 rows）——保存前本地态 */
const draftToggles = ref<Map<string, boolean>>(new Map());
function isEquipped(r: RichRow): boolean {
  const t = draftToggles.value.get(r.id);
  if (t !== undefined) return t;
  return loaded.value?.rows.includes(r.id) ?? false;
}
/** 行内 config：草稿单元（null = 已卸下清空）> 装配回包 settings（本 Agent 差异层） */
function agentUnitOf(r: RichRow): Record<string, unknown> {
  if (r.id in draftSettings.value) return recordOf(draftSettings.value[r.id]) ?? {};
  return recordOf(loaded.value?.settings[r.id]) ?? {};
}
function globalUnitOf(r: RichRow): Record<string, unknown> {
  return recordOf(props.globalSettings[r.id]) ?? {};
}
function isExempt(r: RichRow): boolean {
  const e = props.disabledMap.get(r.id);
  return e !== undefined && (e.except ?? []).includes(props.agent.id);
}
function blocked(r: RichRow): boolean {
  return props.disabledMap.has(r.id) && !isExempt(r);
}

async function toggleEquip(r: RichRow, on: boolean): Promise<void> {
  if (blocked(r)) return;
  const next = new Map(draftToggles.value);
  next.set(r.id, on);
  draftToggles.value = next;
  if (!on) {
    // 卸下 = 清本行配置差异
    const s = { ...draftSettings.value };
    s[r.id] = null;
    draftSettings.value = s;
  }
}

// ── 行内配置编辑（内联展开——一个字段一行；无声明元数据：按现值推断控件） ──
const cfgOpenId = ref('');
function draftValue(r: RichRow, key: string): unknown {
  const u = agentUnitOf(r);
  return key in u ? u[key] : globalUnitOf(r)[key];
}
function valueSource(r: RichRow, key: string): 'agent' | 'global' | 'default' {
  const a = agentUnitOf(r);
  if (key in a) return 'agent';
  if (key in globalUnitOf(r)) return 'global';
  return 'default';
}
function setDraftValue(r: RichRow, key: string, v: unknown): void {
  const cur = { ...(recordOf(draftSettings.value[r.id]) ?? agentUnitOf(r)) };
  if (v === undefined) delete cur[key];
  else cur[key] = v;
  const s = { ...draftSettings.value };
  s[r.id] = Object.keys(cur).length > 0 ? cur : null;
  draftSettings.value = s;
}
/** 恢复继承 = 清本 Agent 键（回落 shell 全局默认 / 行缺省） */
function inheritKey(r: RichRow, key: string): void {
  const cur = { ...agentUnitOf(r) };
  delete cur[key];
  const s = { ...draftSettings.value };
  s[r.id] = Object.keys(cur).length > 0 ? cur : null;
  draftSettings.value = s;
}
function parseInput(raw: string, cur: unknown): unknown {
  if (raw === '') return undefined;
  if (typeof cur === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  }
  if (typeof cur === 'boolean') return raw === 'true';
  if (typeof cur === 'object' && cur !== null) {
    try { return JSON.parse(raw); } catch { return raw; }
  }
  return raw;
}
const kindOf = (v: unknown): string => Array.isArray(v) ? 'list' : v !== null && typeof v === 'object' ? 'json' : typeof v;

// ── 过滤 ──
const tab = ref<'rows' | 'equipped'>('rows');
const query = ref('');
const cat = ref<RowCategory | 'all'>('all');
const onlyCfg = ref(false);
/** 可内联编辑的键面（cr-1762）：只认 configKeys 声明——未自述 = 无可编辑项（不按两层现值并集推断控件） */
function editableKeys(r: RichRow): string[] { return r.configKeys ?? []; }
function hasCfg(r: RichRow): boolean { return editableKeys(r).length > 0; }
/** 声明单元行：参数配置在设置面板——本视图只读（chips 照画，不出编辑钮） */
function isDeclared(r: RichRow): boolean { return props.declaredUnits.has(r.id); }
const equippedCount = computed(() => props.capability.filter((r) => isEquipped(r)).length);
const overrideCount = computed(() => Object.values(loaded.value?.settings ?? {}).filter((u) => recordOf(u) !== undefined && Object.keys(recordOf(u)!).length > 0).length);
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const scope = tab.value === 'equipped' ? props.capability.filter((r) => isEquipped(r)) : props.capability;
  return scope.filter((r) => {
    if (cat.value !== 'all' && categoryOf(r) !== cat.value) return false;
    if (onlyCfg.value && !hasCfg(r)) return false;
    if (!q) return true;
    return [r.id, r.description ?? '', r.plugin ?? '', ...r.tools].some((f) => f.toLowerCase().includes(q));
  });
});
const byCat = computed(() => CATEGORY_ORDER
  .map((c) => ({ cat: c, rows: rows.value.filter((r) => categoryOf(r) === c) }))
  .filter((g) => g.rows.length > 0));
/** 分类下拉选项（计数恒按全量能力区）；选中具体分类时不再分段 */
const catOptions = computed(() => [
  { value: 'all', label: '全部分类 ' + props.capability.length },
  ...CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABELS[c] + ' ' + props.capability.filter((r) => categoryOf(r) === c).length, icon: CATEGORY_ICONS[c] })),
]);
const sectioned = computed(() => cat.value === 'all');
const tabs = computed(() => [
  { id: 'rows', label: '可装备 ' + props.capability.length },
  { id: 'equipped', label: '已装备 ' + equippedCount.value },
]);

// ── 保存 ──
async function save(): Promise<void> {
  if (!rpc || !dirty.value) return;
  saving.value = true;
  loadError.value = '';
  try {
    const equipped = props.capability.filter((r) => isEquipped(r)).map((r) => r.id);
    // rows 意图 = 骨架 ∪ 装备（骨架恒在集——后端按目录正清单拷贝定义）
    const skeletonIds = props.skeleton.map((r) => r.id);
    // 装配回包 rows 里可能含目录外的行（已卸载插件的孤儿条目）——原样保留
    const extra = (loaded.value?.rows ?? []).filter((id) => !props.rowById.has(id));
    const settings: Record<string, Record<string, unknown> | null> = {};
    for (const [unit, v] of Object.entries(draftSettings.value)) {
      if (v === null || (recordOf(v) !== undefined && Object.keys(recordOf(v)!).length > 0)) settings[unit] = v;
    }
    const a = await api.setAgentAssembly(rpc, props.agent.id, {
      rows: { include: [...new Set([...skeletonIds, ...equipped, ...extra])] },
      settings,
    });
    loaded.value = a;
    draftToggles.value = new Map();
    draftSettings.value = {};
    savedKey.value = JSON.stringify({ rows: [...a.rows].sort(), settings: {} });
    emit('pending', '保存装配（' + (Object.keys(settings).length > 0 ? '含行内配置' : '行集') + '）');
  } catch (e) {
    loadError.value = '保存失败: ' + (e instanceof Error ? e.message : String(e));
  } finally {
    saving.value = false;
  }
}
function discard(): void {
  draftToggles.value = new Map();
  draftSettings.value = {};
}
</script>

<template>
  <div class="ba-agent">
    <BaseHead icon="bot" :title="agent.name || agent.id" :file="agent.id">
      <template #title>
        {{ agent.name || agent.id }} <span class="ba-row-id">{{ agent.id }}</span>
        <span v-if="agent.virtual" class="ui-badge dim">虚拟端点</span>
      </template>
      <template #sub>继承 Agent 壳 · 菜单片段 <code>agent.patch.yml</code> · 覆盖 {{ overrideCount }} 项配置</template>
      <template #actions>
        <span v-if="dirty" class="ba-dirty-note">有未保存的装配更改</span>
        <Button variant="primary" size="sm" icon="check" :disabled="saving || !dirty" :title="dirty ? '保存装配（agent.patch.yml）' : '无未保存更改'" @click="save">
          {{ saving ? '保存中…' : '保存配置' }}
        </Button>
      </template>
      <template #help>
        <b>继承自 Agent 壳</b>：骨架 {{ skeleton.length }} 行恒装、不可卸下；能力区默认按 shell 菜单，本 Agent 通过菜单片段「点名 / 不点名」决定装什么（保存写 <code>agent.patch.yml</code>，原文件留 <code>.bak</code> 备份）；配置取值 <b>本 Agent 覆盖 &gt; shell 全局默认 &gt; 行缺省</b>，只存差异项。装配经活壳读取——切到本视图可能拉起壳。
      </template>
    </BaseHead>
    <div v-if="loadError" class="ba-banner locked">{{ loadError }}</div>
    <Tabs :items="tabs" :model-value="tab" @update:model-value="tab = $event as 'rows' | 'equipped'" />
    <div class="ba-filter">
      <SearchInput v-model="query" class="ba-search" placeholder="搜索行（名称 / id / 描述 / 工具）" />
      <span class="ba-cat"><Select v-model="cat" :options="catOptions" /></span>
      <button type="button" class="ba-chip" :class="{ 'is-active': onlyCfg }" :aria-pressed="onlyCfg" title="只显示有行内配置的行" @click="onlyCfg = !onlyCfg">可配置</button>
      <span class="ba-count">{{ rows.length }} 行</span>
    </div>
    <!-- 装配经活壳读取（可能拉起壳，秒级）——回包前不画列表：否则先渲染「全部未装备」再翻转 -->
    <div v-if="!loaded && !loadError" class="ba-empty ba-loading"><BusyRing :size="14" label="读取装配" /> 读取本 Agent 装配中…</div>
    <div v-else class="ba-scroll">
      <template v-for="g in byCat" :key="g.cat">
        <div v-if="sectioned" class="ba-section">
          <span class="n">{{ g.rows.length }}</span> {{ CATEGORY_LABELS[g.cat] }}
          <span v-if="tab === 'rows'" class="tail">{{ g.rows.filter((r) => isEquipped(r)).length }} 已装备</span>
          <span class="line"></span>
        </div>
        <template v-for="r in g.rows" :key="r.id">
          <div class="ui-row ba-row" :class="{ 'is-agent-on': isEquipped(r), 'is-off': blocked(r) }">
            <div class="ba-row-main">
              <div class="ba-row-icon"><Icon :name="CATEGORY_ICONS[categoryOf(r)]" :size="15" /></div>
              <div class="ba-row-body">
                <div class="ba-row-title">
                  <span class="ba-row-name" title="查看详情" @click="detailRow = r">{{ r.id }}</span>
                  <span v-if="r.plugin !== undefined" class="ui-badge info">第三方</span>
                  <span v-if="isEquipped(r) && blocked(r)" class="ui-badge warn" title="shell 全局停用——本 Agent 重启壳后失去此行；可在此卸下，或到 Agent 壳基座为本 Agent 添加豁免">全局停用 · 重启后失效</span>
                  <span v-else-if="isEquipped(r) && isExempt(r)" class="ui-badge warn" title="shell 已全局停用，本 Agent 经豁免继续装备">豁免</span>
                  <span v-else-if="blocked(r)" class="ui-badge dim" title="shell 全局停用——不可装备">全局停用</span>
                  <span v-if="isEquipped(r) && Object.keys(agentUnitOf(r)).length > 0" class="ui-badge ok" title="本 Agent 覆盖了行内配置">覆盖 {{ Object.keys(agentUnitOf(r)).length }}</span>
                </div>
                <div class="ba-row-desc" :title="(r.description ?? '') + (r.tools.length > 0 ? ' · 工具：' + r.tools.join(' / ') : '')">{{ r.description ?? '—' }}</div>
                <div v-if="(hasCfg(r) || isDeclared(r)) && cfgOpenId !== r.id && isEquipped(r)" class="ba-cfg">
                  <span v-for="k in (isDeclared(r) ? Object.keys({ ...globalUnitOf(r), ...agentUnitOf(r) }) : editableKeys(r))" :key="k" class="ba-kv" :title="k + (isDeclared(r) ? '（设置面板同名项——此处只读）' : ' 的取值归因')">
                    {{ k }}=<b>{{ fmtVal(draftValue(r, k)) }}</b>
                    <span class="ba-src" :class="valueSource(r, k) === 'agent' ? 'agent' : valueSource(r, k) === 'global' ? 'cap' : 'default'" style="margin-left:2px">
                      {{ valueSource(r, k) === 'agent' ? 'Agent' : valueSource(r, k) === 'global' ? '全局' : '缺省' }}
                    </span>
                  </span>
                </div>
              </div>
            </div>
            <div class="ba-row-actions">
              <span v-if="isDeclared(r) && isEquipped(r)" class="ba-actions-note" title="参数配置在 Agent 设置「行配置」分区（本 Agent 覆盖）与全局设置同名项（全局默认层）——此处只读查看装配">设置面板</span>
              <Button v-else-if="hasCfg(r) && isEquipped(r)" variant="ghost" size="sm" icon="settings" @click="cfgOpenId = cfgOpenId === r.id ? '' : r.id">
                {{ cfgOpenId === r.id ? '收起' : '配置' }}
              </Button>
              <label class="ui-switch" :title="!isEquipped(r) ? (blocked(r) ? 'shell 全局停用——不可装备' : '未装备——点击装备（写入 agent.patch.yml，重启本 Agent 壳生效）') : '已装备——点击卸下（从菜单片段移除，重启壳生效）'">
                <input type="checkbox" :checked="isEquipped(r)" :disabled="blocked(r)" @change="toggleEquip(r, ($event.target as HTMLInputElement).checked)">
                <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
              </label>
            </div>
          </div>
          <!-- 行内配置编辑（展开态） -->
          <div v-if="cfgOpenId === r.id && isEquipped(r)" class="ba-cfg-edit">
            <div v-for="k in editableKeys(r)" :key="k" class="ba-field">
              <div class="ba-field-label">
                <code>{{ k }}</code><span class="ui-badge kind">{{ kindOf(draftValue(r, k)) }}</span>
              </div>
              <div class="ba-field-ctrl">
                <input
                  class="ui-input" :value="fmtVal(draftValue(r, k)) === '—' ? '' : String(typeof draftValue(r, k) === 'object' ? JSON.stringify(draftValue(r, k)) : draftValue(r, k))"
                  :placeholder="'未配置（继承：' + (valueSource(r, k) === 'global' ? 'shell 全局默认' : '行缺省') + '）'"
                  @change="setDraftValue(r, k, parseInput(($event.target as HTMLInputElement).value, draftValue(r, k)))"
                >
                <span class="ba-field-meta">
                  <span v-if="valueSource(r, k) === 'global'">shell 默认 <code>{{ fmtVal(globalUnitOf(r)[k]) }}</code></span>
                  <span>来源 <span class="ba-src" :class="valueSource(r, k)">{{ valueSource(r, k) === 'agent' ? '本 Agent 覆盖' : valueSource(r, k) === 'global' ? 'shell 全局默认' : '行缺省' }}</span></span>
                  <Button v-if="valueSource(r, k) === 'agent'" variant="ghost" size="sm" icon="rotate-ccw" title="清键——回落到 shell 全局默认 / 行缺省" @click="inheritKey(r, k)">恢复继承</Button>
                </span>
              </div>
            </div>
            <div v-if="editableKeys(r).length === 0" class="ba-anno">本行未自述 configKeys——无可内联编辑的装配 config。</div>
          </div>
        </template>
      </template>
      <div v-if="byCat.length === 0" class="ba-empty">{{ tab === 'equipped' ? '本 Agent 还没有装备任何行' : '没有命中的能力行' }}</div>
    </div>
    <RowDrawer
      :row="detailRow" mode="agent" :agent="agent" :agent-rows="loaded?.rows ?? []" :agent-settings="loaded?.settings ?? {}"
      :layer="layerList" :agents="[agent]" :global-settings="globalSettings" :declared-units="declaredUnits"
      @close="detailRow = null" @pending="(t) => emit('pending', t)" @agent-saved="load()"
    />
  </div>
</template>

<style scoped>
.ba-agent { display: flex; flex-direction: column; min-height: 0; height: 100%; flex: 1; }
.ba-dirty-note { font-size: var(--fs-sm); color: var(--warn); align-self: center; white-space: nowrap; }
.ba-loading { display: flex; align-items: center; justify-content: center; gap: 8px; }
.ba-cfg-edit {
  margin: 2px 0 6px; padding: 4px 14px 4px 53px;
  border-radius: var(--r-md); background: var(--bg-surface); border: 1px solid var(--line);
}
</style>
