<script setup lang="ts">
// ============================================================
// client/ShellBaseView.vue —— 基座装配 · Agent 壳视图（cr-1682）
//
// 这里是全局默认层：菜单决定「Agent 能装什么」，行内 config 决定「装了之后
// 默认值是什么」。Agent 基座在左树里是本节点的子节点——每个 Agent 可以在
// 自己的片段里装备 / 卸下行、覆盖配置；此处停用一行 = 全部 Agent 失去它
// （可对个别 Agent 设豁免）。骨架折叠只读（恒装面）。
//
// 写面：shell.patch.yml（base/layer-set proc=shell）——停用 / 豁免 / 行内
// config 三词形。config 无键元数据源：按「全局默认层键 ∪ Agent 差异键」推断。
// cr-1762 写读分离修复：行条目 config = 行装载 config（cordis options 基线），不是
// 设置分层读取器读的「全局默认层」（config.json settings.<unit>）——此前「配置 /
// 全局默认」钮写前者、Agent 视图按后者展示继承，用户以为改了全局默认而消费方读不到。
// 进声明面的单元（declaredUnits——config/schema units）参数配置归设置面板（Agent
// 设置「行配置」/ 全局设置同名项），本视图对其**只读**（抽屉查看）；未声明的行保留
// 抽屉编辑（装配 config 的唯一 UI 面）。
// ============================================================
import { computed, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, SearchInput, Select } from '@agentchat/webui-kit';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import BaseHead from './BaseHead.vue';
import RowDrawer from './RowDrawer.vue';
import * as api from './pluginApi.ts';
import type { AgentBriefInfo, LayerEntry } from './pluginApi.ts';
import {
  CATEGORY_ICONS, CATEGORY_LABELS, CATEGORY_ORDER, categoryOf, fmtVal, layerEntryOf, recordOf, type RowCategory,
} from './baseAssemblyModel.ts';
import type { RichRow } from './baseAssemblyModel.ts';

const props = defineProps<{
  skeleton: RichRow[];
  capability: RichRow[];
  layer: LayerEntry[];
  agents: AgentBriefInfo[];
  globalSettings: Record<string, unknown>;
  /** 进声明面的单元（cr-1762）——参数配置归设置面板，本视图只读 */
  declaredUnits: Set<string>;
}>();
const emit = defineEmits<{
  (e: 'pending', text: string): void;
  (e: 'layer-changed', layer: LayerEntry[]): void;
}>();
/** 详情抽屉目标行 */
const detailRow = ref<RichRow | null>(null);
const rpc = useClientContext()?.rpc ?? null;
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

// ── 过滤 ──
const query = ref('');
const cat = ref<RowCategory | 'all'>('all');
const onlyOff = ref(false);
const onlyCfg = ref(false);
const skelOpen = ref(false);

function hasCfg(r: RichRow): boolean {
  return r.configKeys !== undefined && r.configKeys.length > 0;
}
/** 声明单元行：参数配置在设置面板（两处 scope）——本视图不出编辑入口 */
function isDeclared(r: RichRow): boolean {
  return props.declaredUnits.has(r.id);
}
function globalUnitOf(r: RichRow): Record<string, unknown> | undefined {
  // 行内 config 的单元名 = 行 id（settings.<id>）——包名与行 id 多数同名
  const g = recordOf(props.globalSettings[r.id]);
  if (g !== undefined) return g;
  // 回落：按包尾段找（ac-web-tools → browser 的 levels 类单元不在本视图）
  return undefined;
}
function rowOff(r: RichRow): LayerEntry | undefined {
  const e = layerEntryOf(props.layer, r.id);
  return e !== undefined && e.disabled === true ? e : undefined;
}
const offCount = computed(() => props.capability.filter((r) => rowOff(r) !== undefined).length);

const catCounts = computed(() => {
  const m = new Map<RowCategory, number>();
  for (const r of props.capability) {
    const c = categoryOf(r);
    m.set(c, (m.get(c) ?? 0) + 1);
  }
  return m;
});
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.capability.filter((r) => {
    if (cat.value !== 'all' && categoryOf(r) !== cat.value) return false;
    if (onlyOff.value && rowOff(r) === undefined) return false;
    if (onlyCfg.value && !hasCfg(r)) return false;
    if (!q) return true;
    return [r.id, r.description ?? '', r.path ?? '', r.plugin ?? '', ...r.tools].some((f) => f.toLowerCase().includes(q));
  });
});
const byCat = computed(() => CATEGORY_ORDER
  .map((c) => ({ cat: c, rows: rows.value.filter((r) => categoryOf(r) === c) }))
  .filter((g) => g.rows.length > 0));
/** 分类下拉选项（计数恒按全量能力区——与搜索 / 勾选过滤无关）；选中具体分类时不再分段 */
const catOptions = computed(() => [
  { value: 'all', label: '全部分类 ' + props.capability.length },
  ...CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABELS[c] + ' ' + (catCounts.value.get(c) ?? 0), icon: CATEGORY_ICONS[c] })),
]);
const sectioned = computed(() => cat.value === 'all');

// ── 写：停用 / 豁免 / 行内 config ──
const busyId = ref('');
const error = ref('');
async function writeLayer(next: LayerEntry[]): Promise<void> {
  if (!rpc) return;
  const view = await api.setLayer(rpc, 'shell', next);
  emit('layer-changed', view.entries);
  if (view.warnings.length > 0) error.value = view.warnings.join('；');
}

async function toggleOff(r: RichRow, on: boolean): Promise<void> {
  if (!rpc) return;
  const label = r.id;
  const equipped = props.agents.length; // 装备面是 Agent 片段——此处只提示「受影响」
  if (!on && equipped > 0) {
    const ok = await confirmRef.value?.ask({
      title: '全局停用「' + label + '」？',
      message: '已装备此行的 Agent 重启壳后将失去它（' + equipped + ' 个 Agent 基座继承本层）。可在详情抽屉为个别 Agent 设豁免。',
      confirmLabel: '全局停用',
      danger: true,
    });
    if (!ok) return;
  }
  busyId.value = r.id;
  error.value = '';
  try {
    // 保留 config 条目与它行条目；replace 条目由后端 keep 回写
    const others = props.layer.filter((e) => e.id !== r.id && (e.config !== undefined || e.replace !== undefined));
    const cur = layerEntryOf(props.layer, r.id);
    const next: LayerEntry[] = on
      ? [...others, ...(cur?.config !== undefined ? [{ id: r.id, config: cur.config }] : [])]
      : [...others, { id: r.id, disabled: true, ...(cur?.except !== undefined ? { except: cur.except } : {}), ...(cur?.config !== undefined ? { config: cur.config } : {}) }];
    await writeLayer(next);
    emit('pending', (on ? '启用' : '全局停用') + '「' + label + '」');
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyId.value = '';
  }
}

async function setExempt(r: RichRow, agentId: string, on: boolean): Promise<void> {
  if (!rpc) return;
  const cur = layerEntryOf(props.layer, r.id);
  if (cur === undefined || cur.disabled !== true) return;
  const prev = cur.except ?? [];
  const except = on ? [...new Set([...prev, agentId])] : prev.filter((x) => x !== agentId);
  const others = props.layer.filter((e) => e.id !== r.id);
  await writeLayer([...others, { id: r.id, disabled: true, ...(except.length > 0 ? { except } : {}), ...(cur.config !== undefined ? { config: cur.config } : {}) }]);
  emit('pending', (on ? '豁免 ' : '取消豁免 ') + agentId + '「' + r.id + '」');
}

/** 豁免编辑面板（行卡上的内联胶囊组） */
const exemptOpenId = ref('');
function exemptSet(r: RichRow): Set<string> {
  return new Set(layerEntryOf(props.layer, r.id)?.except ?? []);
}

/** chips 标题：声明单元 = 设置面板同名项现值（只读）；未声明 = 行装载 config（可编辑） */
function chipTitle(r: RichRow, key: string): string {
  return key + (isDeclared(r) ? '（设置面板同名项的现值——此处只读）' : '（shell 行装载 config——点「配置」编辑）');
}
function cfgChips(r: RichRow): Array<{ key: string; v: unknown }> {
  const g = globalUnitOf(r);
  if (g === undefined) return [];
  return (r.configKeys ?? Object.keys(g)).map((k) => ({ key: k, v: g[k] }));
}
</script>

<template>
  <div class="ba-shell">
    <BaseHead icon="git-branch" title="Agent 壳" file="shell.yml">
      <template #sub>全局默认层 · 被 {{ agents.length }} 个 Agent 继承 · 停用一行 = 全部 Agent 失去它（可豁免）</template>
      <template #help>
        这里是<b>全局默认层</b>：菜单决定「Agent 能装什么」，行内 config 决定「装了之后默认值是什么」。骨架 {{ skeleton.length }} ∪ 能力区 {{ capability.length }} = {{ skeleton.length + capability.length }} 行。Agent 基座在左侧树里是本节点的子节点——每个 Agent 可以在自己的片段里装备 / 卸下行、覆盖配置；此处停用一行 = 全部 Agent 失去它（可对个别 Agent 设豁免）。停用 / 配置写 <code>shell.patch.yml</code>，重启受影响的 Agent 壳后生效。
      </template>
    </BaseHead>
    <div v-if="error" class="ba-banner locked">{{ error }}</div>
    <div class="ba-filter">
      <SearchInput v-model="query" class="ba-search" placeholder="搜索行（名称 / id / 描述 / 工具）" />
      <span class="ba-cat"><Select v-model="cat" :options="catOptions" /></span>
      <button type="button" class="ba-chip" :class="{ 'is-active': onlyCfg }" :aria-pressed="onlyCfg" title="只显示有行内配置的行" @click="onlyCfg = !onlyCfg">可配置</button>
      <button v-if="offCount > 0" type="button" class="ba-chip" :class="{ 'is-active': onlyOff }" :aria-pressed="onlyOff" title="只显示全局停用的行" @click="onlyOff = !onlyOff">已停用 {{ offCount }}</button>
      <span class="ba-count">{{ rows.length }} 行</span>
    </div>
    <div class="ba-scroll">
      <template v-for="g in byCat" :key="g.cat">
        <div v-if="sectioned" class="ba-section">
          <span class="n">{{ g.rows.length }}</span> {{ CATEGORY_LABELS[g.cat] }}
          <span v-if="g.rows.some((r) => rowOff(r) !== undefined)" class="tail">{{ g.rows.filter((r) => rowOff(r) !== undefined).length }} 全局停用</span>
          <span class="line"></span>
        </div>
        <div v-for="r in g.rows" :key="r.id" class="ui-row ba-row" :class="{ 'is-off': rowOff(r) !== undefined }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon :name="CATEGORY_ICONS[categoryOf(r)]" :size="15" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name" title="查看详情" @click="detailRow = r">{{ r.id }}</span>
                <span v-if="r.plugin !== undefined" class="ui-badge info" title="来自已安装插件——manifest.rows 反向适配，恒 tree=shell">第三方</span>
                <span v-if="rowOff(r)" class="ui-badge warn">{{ exemptSet(r).size > 0 ? '全局停用 · 豁免 ' + exemptSet(r).size : '全局停用' }}</span>
              </div>
              <div class="ba-row-desc" :title="(r.description ?? '') + (r.tools.length > 0 ? ' · 工具：' + r.tools.join(' / ') : '')">
                {{ r.description ?? '—' }}
              </div>
              <div v-if="cfgChips(r).length > 0" class="ba-cfg">
                <span v-for="c in cfgChips(r)" :key="c.key" class="ba-kv" :title="chipTitle(r, c.key)">{{ c.key }}=<b>{{ fmtVal(c.v) }}</b></span>
              </div>
            </div>
          </div>
          <div class="ba-row-actions">
            <span v-if="rowOff(r) && exemptOpenId !== r.id" class="ba-actions-note" title="点击编辑豁免——豁免的 Agent 重启壳后继续装备此行" style="cursor:pointer" @click="exemptOpenId = r.id">
              豁免 <b>{{ exemptSet(r).size }}</b> / {{ agents.length }}
            </span>
            <Button v-if="isDeclared(r)" variant="ghost" size="sm" icon="external-link" :disabled="rowOff(r) !== undefined" title="参数配置在设置面板：Agent 设置「行配置」分区（本 Agent 覆盖）/ 全局设置同名项（全局默认层）——此处只读查看装配" @click="detailRow = r">查看</Button>
            <Button v-else-if="hasCfg(r)" variant="ghost" size="sm" icon="settings" :disabled="rowOff(r) !== undefined" @click="detailRow = r">配置</Button>
            <label class="ui-switch" :title="rowOff(r) ? '全局停用中——开启后全部 Agent 可装备' : '开启中——关闭 = 全局停用（写 shell.patch.yml；已装备的 Agent 重启壳后失去此行，可设豁免）'">
              <input type="checkbox" :checked="rowOff(r) === undefined" :disabled="busyId === r.id" @change="toggleOff(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
        <!-- 豁免编辑条（展开态——全局停用行下方） -->
        <div v-for="r in g.rows.filter((x) => exemptOpenId === x.id)" :key="'ex-' + r.id" class="ba-exempt">
          <span class="ba-exempt-lbl">豁免（重启壳后继续装备）：</span>
          <button v-for="a in agents" :key="a.id" class="ba-chip" :class="{ 'is-active': exemptSet(r).has(a.id) }" @click="setExempt(r, a.id, !exemptSet(r).has(a.id))">{{ a.name || a.id }}</button>
          <Button variant="ghost" size="sm" @click="exemptOpenId = ''">收起</Button>
        </div>
      </template>
      <div v-if="byCat.length === 0" class="ba-empty">没有命中的能力行</div>

      <!-- 骨架折叠（恒装 · 不可停用 · Agent 不可卸下） -->
      <div class="ba-fold">
        <div class="ba-fold-head" @click="skelOpen = !skelOpen">
          <span class="caret" :class="{ open: skelOpen }"><Icon name="chevron-right" :size="14" /></span>
          <span class="t">骨架 {{ skeleton.length }} 行</span>
          <span class="ui-badge dim">恒装 · 不可停用 · Agent 不可卸下</span>
          <span class="ba-spacer"></span>
          <span class="ba-actions-note">{{ skelOpen ? '点击收起' : '点击展开' }}</span>
        </div>
        <div v-if="skelOpen" class="ba-fold-body">
          <div v-for="r in skeleton" :key="r.id" class="ui-row ba-row is-skel">
            <div class="ba-row-main">
              <div class="ba-row-icon"><Icon name="shield" :size="13" /></div>
              <div class="ba-row-body">
                <div class="ba-row-title">
                  <span class="ba-row-name is-static">{{ r.id }}</span>
                  <span class="ba-src skel">骨架 · 恒装</span>
                  <template v-for="req in r.requires ?? []" :key="req">
                    <span class="ba-src skel" :title="'骨架行（恒在场）：' + req"><Icon name="git-branch" :size="9" /> {{ req }}</span>
                  </template>
                </div>
                <div class="ba-row-desc">{{ r.description ?? '—' }}</div>
              </div>
            </div>
            <div class="ba-row-actions">
              <Button v-if="isDeclared(r)" variant="ghost" size="sm" icon="external-link" title="参数配置在设置面板（全局设置同名项）——此处只读查看装配" @click="detailRow = r">查看</Button>
              <Button v-else-if="hasCfg(r)" variant="ghost" size="sm" icon="settings" @click="detailRow = r">配置</Button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <ConfirmDialog ref="confirmRef" />
    <RowDrawer
      :row="detailRow" mode="shell" :layer="layer" :agents="agents" :global-settings="globalSettings" :declared-units="declaredUnits"
      @close="detailRow = null" @pending="(t) => emit('pending', t)" @layer-changed="(l) => emit('layer-changed', l)"
    />
  </div>
</template>

<style scoped>
.ba-shell { display: flex; flex-direction: column; min-height: 0; height: 100%; flex: 1; }
.ba-exempt {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 2px 0 6px; padding: 8px 12px;
  border-radius: var(--r-md); background: var(--bg-surface); border: 1px dashed var(--line-strong);
}
.ba-exempt-lbl { font-size: var(--fs-xs); color: var(--text-3); }
</style>
