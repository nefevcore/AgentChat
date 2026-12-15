<script setup lang="ts">
// ============================================================
// client/RowDrawer.vue —— 行详情 · 配置抽屉（cr-1682；kit Sheet right）
//
// 两模式同形（原型 detailBody / cfgForm）：
//   · detail：描述 / 定义来源 / 依赖 / 工具面 / 所在基座 / 装备情况（哪些
//     Agent 装了、全局停用与豁免）/ 配置键面三层归因表 / 生效时机
//   · cfg：行内 config 编辑——shell 模式写 shell.patch.yml 的 config 条目
//     （**行装载 config**——cordis options 基线；cr-1762 前文案叫「全局默认层」是
//     错名：设置分层读取器的全局层读 config.json settings.<unit>，与此载体分离）；
//     agent 模式写 agents/assembly/update settings（差异层，只存与全局默认不同
//     的项）。每个字段标来源、一键恢复继承。
// 无键元数据源：控件按现值类型推断（布尔 / 数字 / 枚举〔两层值并集 ≤ 6 时
//     下拉〕/ JSON / 文本）。
// cr-1762 写读分离修复：进声明面的单元（props.declaredUnits 含 row.id）参数配置归
// 设置面板（Agent 设置「行配置」/ 全局设置同名项——同一份声明、有标签 / 说明 / 枚举
// 文案）——本抽屉对其只读（键面三层归因表照画，不出编辑钮）。
// ============================================================
import { computed, ref, watch } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, Sheet, StarAvatar } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { AgentBriefInfo, LayerEntry } from './pluginApi.ts';
import { configKeysOf, fmtVal, recordOf } from './baseAssemblyModel.ts';
import type { RichRow } from './baseAssemblyModel.ts';

const props = defineProps<{
  row: RichRow | null;
  /** shell = 全局默认层；agent = 本 Agent 差异层 */
  mode: 'shell' | 'agent';
  /** agent 模式：目标 Agent 与其装配回包 */
  agent?: AgentBriefInfo | null;
  agentRows?: string[];
  agentSettings?: Record<string, unknown>;
  /** shell 层（停用 / 豁免态展示 + shell 模式写回的层全文） */
  layer: LayerEntry[];
  agents: AgentBriefInfo[];
  globalSettings: Record<string, unknown>;
  /** 进声明面的单元（cr-1762）——参数配置归设置面板，本抽屉只读 */
  declaredUnits?: Set<string>;
}>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'pending', text: string): void;
  (e: 'layer-changed', layer: LayerEntry[]): void;
  (e: 'agent-saved'): void;
  (e: 'jump', agentId: string): void;
}>();
const rpc = useClientContext()?.rpc ?? null;

const layerEntry = computed(() => props.row !== null ? props.layer.find((e) => e.id === props.row!.id) : undefined);
const isOff = computed(() => layerEntry.value?.disabled === true);
const exemptSet = computed(() => new Set(layerEntry.value?.except ?? []));
const globalUnit = computed(() => recordOf(props.row !== null ? props.globalSettings[props.row.id] : undefined) ?? {});
const agentUnit = computed(() => recordOf(props.row !== null ? props.agentSettings?.[props.row.id] : undefined) ?? {});
/** 只读判据：行是声明单元（参数配置在设置面板） */
const declared = computed(() => props.row !== null && (props.declaredUnits?.has(props.row.id) ?? false));
/** 键面：声明单元 = 两层现值并集（只读展示）；否则 = configKeys 声明 ∪ 两层现值（cr-1762 前形态——
 *  shell 模式编辑行装载 config 仍需现值并集：存量 config 条目的键未必在自述键面） */
const keys = computed(() => props.row !== null ? configKeysOf(props.row, agentUnit.value, globalUnit.value) : []);
const agentEquipped = computed(() => props.row !== null && (props.agentRows ?? []).includes(props.row.id));
const agentBlocked = computed(() => props.row !== null && isOff.value && !exemptSet.value.has(props.agent?.id ?? ''));

// ── 编辑草稿 ──
const editing = ref(false);
const draft = ref<Record<string, unknown>>({});
const removed = ref<Set<string>>(new Set());
const error = ref('');
const busy = ref(false);

watch(() => props.row, () => { editing.value = false; draft.value = {}; removed.value = new Set(); error.value = ''; });

function openEdit(): void {
  const base = props.mode === 'agent' ? agentUnit.value : globalUnit.value;
  draft.value = { ...base };
  removed.value = new Set();
  editing.value = true;
}

/** 字段现值（编辑态）：草稿 > 清除态回落下层 > 两层现值 */
function valueOf(key: string): unknown {
  if (editing.value) {
    if (key in draft.value) return draft.value[key];
    if (removed.value.has(key)) {
      const parent = props.mode === 'agent' ? globalUnit.value : {};
      return key in parent ? parent[key] : undefined;
    }
    const own = props.mode === 'agent' ? agentUnit.value : globalUnit.value;
    return key in own ? own[key] : key in globalUnit.value ? globalUnit.value[key] : undefined;
  }
  if (key in agentUnit.value) return agentUnit.value[key];
  if (key in globalUnit.value) return globalUnit.value[key];
  return undefined;
}
type Src = 'agent' | 'global' | 'default';
function sourceOf(key: string): Src {
  if (editing.value) {
    if (key in draft.value) return props.mode === 'agent' ? 'agent' : 'global';
    if (removed.value.has(key)) return props.mode === 'agent' ? (key in globalUnit.value ? 'global' : 'default') : 'default';
  }
  if (props.mode === 'agent' && key in agentUnit.value) return 'agent';
  if (key in globalUnit.value) return 'global';
  return 'default';
}
const SRC_LABEL: Record<Src, string> = { agent: '本 Agent 覆盖', global: 'shell 全局默认', default: '行缺省' };
const SRC_CLASS: Record<Src, string> = { agent: 'agent', global: 'global', default: 'default' };

function setValue(key: string, v: unknown): void {
  const d = { ...draft.value };
  if (v === undefined) delete d[key];
  else d[key] = v;
  draft.value = d;
  const r = new Set(removed.value);
  r.delete(key);
  removed.value = r;
}
function inheritKey(key: string): void {
  const d = { ...draft.value };
  delete d[key];
  draft.value = d;
  const r = new Set(removed.value);
  r.add(key);
  removed.value = r;
}

/** 控件类型推断（无声明元数据——按两层现值） */
function kindOf(key: string): 'bool' | 'number' | 'enum' | 'json' | 'text' {
  const vals = [agentUnit.value[key], globalUnit.value[key]].filter((v) => v !== undefined);
  const first = vals[0];
  if (typeof first === 'boolean') return 'bool';
  if (typeof first === 'number') return 'number';
  if (typeof first === 'object' && first !== null) return 'json';
  return 'text';
}
function inputText(key: string): string {
  const v = valueOf(key);
  if (v === undefined || v === null) return '';
  return typeof v === 'object' ? JSON.stringify(v, null, 0) : String(v);
}
function onInput(key: string, raw: string): void {
  if (raw.trim() === '') { setValue(key, undefined); return; }
  const k = kindOf(key);
  if (k === 'number') { const n = Number(raw); setValue(key, Number.isFinite(n) ? n : raw); return; }
  if (k === 'json') { try { setValue(key, JSON.parse(raw)); } catch { setValue(key, raw); } return; }
  setValue(key, raw);
}

async function save(): Promise<void> {
  if (!rpc || props.row === null) return;
  busy.value = true;
  error.value = '';
  try {
    const id = props.row.id;
    if (props.mode === 'agent') {
      // 差异层：只存与 shell 默认不同的项；全部回落 = 删单元（null）
      const merged: Record<string, unknown> = { ...agentUnit.value, ...draft.value };
      for (const k of removed.value) delete merged[k];
      const diff: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(merged)) {
        if (JSON.stringify(v) !== JSON.stringify(globalUnit.value[k])) diff[k] = v;
      }
      await api.setAgentAssembly(rpc, props.agent!.id, {
        settings: { [id]: Object.keys(diff).length > 0 ? diff : null },
      });
      emit('pending', '保存本 Agent 配置「' + id + '」');
      emit('agent-saved');
    } else {
      // 全局默认层：写 shell.patch.yml 的 config 条目（层全文——保留它行条目）
      const next: Record<string, unknown> = { ...globalUnit.value, ...draft.value };
      for (const k of removed.value) delete next[k];
      const others = props.layer.filter((e) => e.id !== id && (e.disabled === true || e.replace !== undefined || e.config !== undefined));
      const entry: LayerEntry = { id };
      if (isOff.value) { entry.disabled = true; if (layerEntry.value?.except !== undefined) entry.except = layerEntry.value.except; }
      if (Object.keys(next).length > 0) entry.config = next;
      const view = await api.setLayer(rpc, 'shell', [...others, entry]);
      emit('layer-changed', view.entries);
      emit('pending', '保存 shell 全局默认「' + id + '」');
    }
    editing.value = false;
  } catch (e) {
    error.value = '保存失败: ' + (e instanceof Error ? e.message : String(e));
  } finally {
    busy.value = false;
  }
}

const category = computed(() => props.row !== null ? (props.row.plugin !== undefined ? '第三方行' : props.row.zone === 'skeleton' ? '骨架行' : '能力行') : '');
const sourceText = computed(() => {
  if (props.row === null) return '';
  if (props.row.tree === 'host') return '宿主基座 host.yml（平台设施）';
  if (props.row.plugin !== undefined) return '已安装插件 ' + props.row.plugin + ' · manifest.rows';
  return (props.row.zone === 'skeleton' ? '壳骨架 shell.yml（恒装面）' : '出厂能力目录') + (props.row.path !== undefined ? ' · ' + props.row.path : '');
});
const effectText = computed(() => props.mode === 'agent'
  ? '装备 / 卸下 / 配置 → 保存后重启本 Agent 壳'
  : '全局停用 / 全局默认配置 → 重启受影响的 Agent 壳');
</script>

<template>
  <Sheet :visible="row !== null" :title="row ? row.id : ''" side="right" :side-width="520" :z-index="1150" @close="emit('close')">
    <div v-if="row" class="ba-drawer">
      <div class="ba-drawer-head">
        <span class="ui-badge" :class="row.plugin !== undefined ? 'info' : row.zone === 'skeleton' ? 'dim' : 'ok'">{{ category }}</span>
        <span v-if="isOff" class="ui-badge warn">{{ exemptSet.size > 0 ? 'shell 全局停用 · 豁免 ' + exemptSet.size : 'shell 全局停用' }}</span>
        <span v-if="mode === 'agent'" class="ui-badge" :class="agentEquipped ? (agentBlocked ? 'warn' : 'ok') : 'dim'">
          {{ agentEquipped ? (agentBlocked ? '本 Agent 已装备 · 重启后失效' : '本 Agent 已装备') : agentBlocked ? '本 Agent 不可装备' : '本 Agent 未装备' }}
        </span>
      </div>

      <dl class="ba-kv-table">
        <dt>描述</dt><dd class="ba-kv-text">{{ row.description ?? '（无描述）' }}</dd>
        <dt>定义来源</dt><dd class="ba-kv-text">{{ sourceText }}</dd>
        <dt>依赖</dt>
        <dd>
          <span v-if="!row.requires || row.requires.length === 0" class="ba-src dim">无依赖</span>
          <span v-for="req in row.requires ?? []" :key="req" class="ba-src skel" :title="'骨架行（恒在场）：' + req"><Icon name="git-branch" :size="9" /> {{ req }}</span>
        </dd>
        <template v-if="row.tools.length > 0">
          <dt>工具面</dt>
          <dd><span v-for="t in row.tools" :key="t" class="ba-kv">{{ t }}</span></dd>
        </template>
        <dt>所在基座</dt>
        <dd>
          <span class="ba-src" :class="row.tree === 'host' ? 'host' : 'cap'">{{ row.tree === 'host' ? 'host.yml' : 'shell.yml' }}</span>
          <span v-if="row.tree === 'shell' && row.zone === 'skeleton'" class="ui-badge dim">骨架 · 恒装 · 全部 Agent</span>
        </dd>
        <template v-if="row.tree === 'shell'">
          <dt>{{ mode === 'agent' ? '本 Agent' : '装备情况' }}</dt>
          <dd style="display:block">
            <div class="ba-agents">
              <!-- 装备面是 Agent 片段——此处按全局停用 / 豁免陈述（逐 Agent 装备态只在 agent 模式可知） -->
              <span v-for="a in agents" :key="a.id" class="ba-av" :class="{ off: agentBlocked && a.id === agent?.id, ov: exemptSet.has(a.id) }" :title="exemptSet.has(a.id) ? '豁免——shell 停用后仍装备' : isOff ? '继承全局停用' : '继承 shell 菜单'">
                <StarAvatar :name="a.name || a.id" :size="18" />
                {{ a.name || a.id }}
                <span v-if="exemptSet.has(a.id)" class="ba-src agent">豁免</span>
              </span>
            </div>
          </dd>
        </template>
        <dt>配置键面</dt>
        <dd style="display:block">
          <table v-if="keys.length > 0" class="ba-table">
            <thead><tr><th>键</th><th>shell 全局默认</th><th v-if="mode === 'agent'">本 Agent</th></tr></thead>
            <tbody>
              <tr v-for="k in keys" :key="k">
                <td class="mono">{{ k }}</td>
                <td class="mono">{{ k in globalUnit ? fmtVal(globalUnit[k]) : '—' }}</td>
                <td v-if="mode === 'agent'" class="mono" :style="k in agentUnit ? 'color: var(--primary-strong); font-weight: 600' : ''">
                  {{ k in agentUnit ? fmtVal(agentUnit[k]) : '继承' }}
                </td>
              </tr>
            </tbody>
          </table>
          <span v-else class="ba-src dim">未自述 configKeys，两层亦无现值——无可配置项</span>
        </dd>
        <dt>生效时机</dt><dd class="ba-kv-text">{{ effectText }}</dd>
      </dl>

      <!-- ══ 配置编辑 ══ -->
      <template v-if="editing">
        <div class="ba-banner" style="margin:0 0 4px">
          <Icon name="info" :size="14" />
          <div>{{ mode === 'agent' ? '只存差异项（空 = 继承）；生效序：本 Agent 覆盖 > shell 行装载 config > 行缺省。' : 'shell 行装载 config（shell.patch.yml 行内 config 条目——cordis options 基线，全体 Agent 继承）。注意：这不是设置面板的「全局默认层」（config.json settings.<unit>）——进声明面的单元请到设置面板改。' }}</div>
        </div>
        <div v-for="k in keys" :key="k" class="ba-field">
          <div class="ba-field-label"><code>{{ k }}</code><span class="ui-badge kind">{{ kindOf(k) }}</span></div>
          <div class="ba-field-ctrl">
            <label v-if="kindOf(k) === 'bool'" class="ui-switch" :title="valueOf(k) === true ? '开' : '关'">
              <input type="checkbox" :checked="valueOf(k) === true" @change="setValue(k, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
            <input v-else class="ui-input" :value="inputText(k)" :placeholder="'未配置（继承：' + (mode === 'agent' && k in globalUnit ? 'shell 全局默认' : '行缺省') + '）'" @change="onInput(k, ($event.target as HTMLInputElement).value)">
          </div>
          <div class="ba-field-meta">
            <span>来源 <span class="ba-src" :class="SRC_CLASS[sourceOf(k)]">{{ SRC_LABEL[sourceOf(k)] }}</span></span>
            <span v-if="mode === 'agent' && k in globalUnit">shell 默认 <code>{{ fmtVal(globalUnit[k]) }}</code></span>
            <Button v-if="sourceOf(k) !== 'default' || removed.has(k)" variant="ghost" size="sm" icon="rotate-ccw" :title="mode === 'agent' ? '清键——回落到 shell 全局默认 / 行缺省' : '清除全局覆盖——回落到行缺省'" @click="inheritKey(k)">
              {{ mode === 'agent' ? '恢复继承' : '清除' }}
            </Button>
          </div>
        </div>
        <div v-if="keys.length === 0" class="ba-anno">本行未自述 configKeys，两层也无现值——无可配置项。</div>
        <div v-if="error" class="ba-error">{{ error }}</div>
      </template>

      <div class="ba-drawer-foot">
        <Button variant="ghost" @click="editing ? (editing = false) : emit('close')">{{ editing ? '取消' : '关闭' }}</Button>
        <span v-if="!editing && declared" class="ba-anno">参数配置在设置面板：Agent 设置「行配置」分区（本 Agent 覆盖）/ 全局设置同名项（全局默认层）——此处只读查看装配。</span>
        <Button v-else-if="!editing && keys.length > 0 && row.tree === 'shell' && !(mode === 'agent' && !agentEquipped)" variant="primary" icon="settings" @click="openEdit">
          {{ mode === 'agent' ? '编辑本 Agent 装配 config' : '编辑 shell 行装载 config' }}
        </Button>
        <Button v-else-if="editing" variant="primary" icon="check" :disabled="busy" @click="save">{{ busy ? '保存中…' : '保存' }}</Button>
      </div>
    </div>
  </Sheet>
</template>

<style scoped>
.ba-drawer { display: flex; flex-direction: column; min-height: 100%; padding: 0 16px; }
.ba-drawer-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 4px 0 8px; border-bottom: 1px solid var(--line); }
.ba-drawer .ba-kv-table { border-bottom: 1px solid var(--line); }
.ba-drawer-foot {
  position: sticky; bottom: 0; flex: none; display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  padding: 10px 0 4px; border-top: 1px solid var(--line); background: var(--bg-raised); margin-top: 8px;
}
.ba-error { font-size: var(--fs-sm); color: var(--err); padding: 6px 0; }
</style>
