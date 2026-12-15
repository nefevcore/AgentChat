<script setup lang="ts">
// ============================================================
// client/BaseAssemblyHost.vue —— 「插件与装配」节宿主（settings:section 贡献；
// cr-1682 按原型二「基座装配 · 设置面板」重写插件域面板）
//
// 两级左树（原型口径——缩进即继承）：
//   宿主进程 / 界面 / Agent 壳 ▸ Agent 子节点（每个 Agent 一个基座）· 插件市场
//   （= 原「插件库」节——cr-1681 三页签，装完进对应基座）
// cr-1745：节点 = 原生 button（与设置壳外层叶同刻度：fs-md 常规字重、hover /
//   选中态、aria-current）；子级用引导线 + 图标列对齐表达嵌套；收起态不画占位节点。
// cr-1747：整行可点开合（点 Agent 壳行：未展开 → 选中 + 展开；已展开且正选中壳 → 收起；
//   选中着子节点时点壳行 = 回到壳视图、保持展开；子列表末尾另有「收起」钮；caret 是
//   纯状态指示）；树容器负外边距抵消宿主给节内容统一的 24px 横向内边距——贴边列表
//   与外层 .sp-tree 同形，首列不再空出一块。
// 右区按选中节点选举视图；底部待生效栏按基座给出生效时机（不再散落 toast）。
// cr-1743 精简：右区页头一行化（BaseHead）、长说明收进 ⓘ 折叠、过滤行并排、
// 脚注与树图例删除——同一事实只在生效位说一次（文件名在页头、生效时机在待生效栏）。
//
// 取数（挂载即拉 + plugin/updated · agents/updated 帧刷新）：
//   base/catalog 行目录 / webui/rows 界面行 / rows/list 宿主偏好 /
//   base/layer-get shell 用户层 / agents/list 名册 / config settings 全局默认层 /
//   config/schema units 声明单元（cr-1762：进声明面的行，其参数配置的编辑面在
//   设置面板——Agent 设置「行配置」分区 + 全局设置同名项；本节只管装配，不再内联
//   编辑这些单元的 config）。
//   Agent 装配视图按选中 Agent 惰性拉（agents/assembly 经活壳——不预取）。
// cr-1762 写读分离修复：此前本节「配置 / 全局默认」钮写 shell.patch.yml 行条目 config
//（行装载 config——cordis options 基线），而设置分层读取器的全局层读 config.json
// settings.<unit>：写面与消费面载体分离——用户以为改了全局默认，消费方读不到。装配
// config 的编辑退役为只读（手编基座文档仍可），per-unit 全局默认层归声明面。
// ============================================================
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, toastOk } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { AgentBriefInfo, BaseRow, LayerEntry, WebuiRow } from './pluginApi.ts';
import { getGlobalConfigSchema } from 'ac-client-ui-settings/client/api';
import type { AgentConfigEntry } from 'ac-client-ui-settings/client/api';
import { mergeCatalog, type RichRow } from './baseAssemblyModel.ts';
import PluginLibraryHost from './PluginLibraryHost.vue';
import HostBaseView from './HostBaseView.vue';
import './baseAssembly.css'; // 四视图共享样式（非 scoped——节宿主引入一次）
import WebuiBaseView from './WebuiBaseView.vue';
import ShellBaseView from './ShellBaseView.vue';
import AgentBaseView from './AgentBaseView.vue';

const rpc = useClientContext()?.rpc ?? null;

// ── 选择状态（'base:host' | 'base:webui' | 'base:shell' | 'agent:<id>' | 'market'） ──
const sel = ref('base:shell');
const agentOpen = ref(false);
const selKind = computed(() => sel.value.split(':')[0] ?? '');
const selId = computed(() => sel.value.split(':')[1] ?? '');

// ── 共享取数（三基座视图共用——节内只拉一次） ──
const rows = ref<BaseRow[]>([]);
const catalogWarnings = ref<string[]>([]);
const webuiRows = ref<WebuiRow[]>([]);
const agents = ref<AgentBriefInfo[]>([]);
const shellLayer = ref<LayerEntry[]>([]);
const globalSettings = ref<Record<string, unknown>>({});
/** 声明单元组（cr-1762：config/schema units）——进声明面的行 id 集合：本节对其只读 */
const declaredUnits = ref<Set<string>>(new Set());
const loadError = ref('');
let seq = 0;
async function loadAll(): Promise<void> {
  if (!rpc) return;
  const cur = ++seq;
  const [catR, webR, agR, layerR, globalR, schemaR] = await Promise.allSettled([
    api.getBaseCatalog(rpc),
    api.getWebuiRows(rpc),
    api.listAgents(rpc),
    api.getLayer(rpc, 'shell'),
    api.getGlobalSettings(rpc),
    getGlobalConfigSchema(),
  ]);
  if (cur !== seq) return;
  loadError.value = catR.status === 'rejected'
    ? (catR.reason instanceof Error ? catR.reason.message : String(catR.reason))
    : layerR.status === 'rejected' ? (layerR.reason instanceof Error ? layerR.reason.message : String(layerR.reason)) : '';
  // 失败保留上次清单（瞬时断连不至于打成空库）
  if (catR.status === 'fulfilled') { rows.value = catR.value.rows; catalogWarnings.value = catR.value.warnings; }
  if (webR.status === 'fulfilled') webuiRows.value = webR.value.rows;
  if (agR.status === 'fulfilled') agents.value = agR.value.agents;
  if (layerR.status === 'fulfilled') shellLayer.value = layerR.value.entries;
  if (globalR.status === 'fulfilled') globalSettings.value = globalR.value;
  if (schemaR.status === 'fulfilled') declaredUnits.value = new Set((schemaR.value.units ?? []).map((u) => u.unit));
}

const rich = computed(() => mergeCatalog(rows.value, []));
const shellRows = computed<RichRow[]>(() => rich.value.byTree.shell);
const shellSkeleton = computed(() => shellRows.value.filter((r) => r.zone === 'skeleton'));
const shellCapability = computed(() => shellRows.value.filter((r) => r.zone !== 'skeleton'));

/** 全局停用条目（含豁免）——Agent 视图判「不可装备」用 */
const shellDisabled = computed(() => new Map(
  shellLayer.value.filter((e) => e.disabled === true).map((e) => [e.id, e] as const),
));
const rowById = computed(() => rich.value.byId);
const selectedAgent = computed(() => agents.value.find((a) => a.id === selId.value) ?? null);

/** 待生效变更（按基座聚合；应用 = 提示重启——本视图不直接触发重启） */
interface Pending { base: 'host' | 'webui' | 'shell' | 'agent'; text: string }
const pending = ref<Pending[]>([]);
function pushPending(base: Pending['base'], text: string): void {
  pending.value = [...pending.value.filter((p) => !(p.base === base && p.text === text)), { base, text }];
}
function discardPending(base: Pending['base']): void {
  pending.value = pending.value.filter((p) => p.base !== base);
}
const pendingOf = (base: Pending['base']): Pending[] => pending.value.filter((p) => p.base === base);
/** 当前节点对应的待生效基座（market 无待生效面——落 host 不显示） */
const curBase = computed<Pending['base']>(() =>
  selKind.value === 'agent' ? 'agent' : sel.value === 'base:shell' ? 'shell' : sel.value === 'base:webui' ? 'webui' : 'host');
const curPending = computed(() => pendingOf(curBase.value));
const PENDING_EFFECT: Record<Pending['base'], string> = {
  host: '需重启宿主',
  webui: '宿主重扫 wire + 刷新页面',
  shell: '需重启受影响的 Agent 壳',
  agent: '需重启本 Agent 壳',
};
function applyPending(base: Pending['base']): void {
  const n = pendingOf(base).length;
  discardPending(base);
  const msg = {
    host: '已写入 host-rows.json——重启宿主后生效（设置面板底栏「重启后端」）',
    webui: '已写入 webui.patch.yml——重启宿主后重扫 wire，再刷新页面',
    shell: '已写入 shell.patch.yml——受影响的 Agent 壳下次启动生效',
    agent: '已写入 agent.patch.yml——本 Agent 壳重启后生效',
  }[base];
  toastOk(msg + '（' + n + ' 处变更）'); // 反馈同轴：toast 全局（kit 唯一反馈通道）
}

// ── 帧订阅 ──
const offWire = rpc?.onEvent((type: string, args: unknown[]) => {
  if (type === 'plugin/updated') { void loadAll(); return; }
  if (type === 'agents/updated') {
    const cfg = args[0] as { id?: string } | undefined;
    // 名册变更（创建 / 删除 / 改名）才重拉；纯配置变更由 Agent 视图自刷
    if (cfg?.id && !agents.value.some((a) => a.id === cfg.id)) void loadAll();
    else void api.listAgents(rpc!).then((r) => { agents.value = r.agents; }).catch(() => undefined);
  }
});
onMounted(() => { void loadAll(); });
onUnmounted(() => offWire?.());

// 选中 Agent 被删 → 回落 shell 基座
watch(agents, (list) => {
  if (selKind.value === 'agent' && !list.some((a) => a.id === selId.value)) sel.value = 'base:shell';
});

/** 点基座行：选中；Agent 壳行整行 toggle——展开着就收起（选中子节点时回落父节点），否则展开。
 *  收起不能只靠子列表末尾的「收起」钮：14 个子节点一长它就滚到看不见的地方。 */
function select(kind: string, id: string): void {
  if (kind === 'base' && id === 'shell' && agentOpen.value && sel.value === 'base:shell') {
    agentOpen.value = false;
    return;
  }
  if (kind === 'base' && id === 'shell') agentOpen.value = true;
  sel.value = kind + ':' + id;
}
/** 子列表末尾的收起钮：若正选中某个 Agent 子节点，选择回落到父节点——否则选中项消失在折叠里 */
function collapseAgents(): void {
  if (selKind.value === 'agent') sel.value = 'base:shell';
  agentOpen.value = false;
}
</script>

<template>
  <div class="ba">
    <div class="ba-body">
      <!-- ══ 左：两级树（基座为根，Agent 挂 shell 下——缩进即继承）。节点 = 原生 button；
           点「Agent 壳」行 = 选中 + 展开；子列表末尾一枚「收起」钮（选中子节点时收起 = 回落父节点） ══ -->
      <nav class="ba-tree" aria-label="插件与装配">
        <div class="ba-node" :class="{ 'is-active': sel === 'base:host' }">
          <button type="button" class="ba-row" :aria-current="sel === 'base:host' ? 'true' : undefined" title="平台设施 · 1 份 · 第三方不开放" @click="select('base', 'host')">
            <span class="ba-slot"></span>
            <span class="ba-ic"><Icon name="cpu" :size="14" /></span>
            <span class="ba-lbl">宿主进程</span>
            <span class="ba-cnt">{{ rich.byTree.host.length }}</span>
          </button>
        </div>
        <div class="ba-node" :class="{ 'is-active': sel === 'base:webui' }">
          <button type="button" class="ba-row" :aria-current="sel === 'base:webui' ? 'true' : undefined" title="浏览器前端行 · 1 份 · 全体用户" @click="select('base', 'webui')">
            <span class="ba-slot"></span>
            <span class="ba-ic"><Icon name="monitor" :size="14" /></span>
            <span class="ba-lbl">界面</span>
            <span class="ba-cnt">{{ webuiRows.length }}</span>
          </button>
        </div>
        <div class="ba-node" :class="{ 'is-active': sel === 'base:shell', 'is-parent-of-active': selKind === 'agent' }">
          <button type="button" class="ba-row" :aria-current="sel === 'base:shell' ? 'true' : undefined" :aria-expanded="agentOpen" aria-controls="ba-agent-kids" :title="agentOpen ? '会话循环基座 · 全局默认层——再点收起 Agent 列表' : '会话循环基座 · 全局默认层——点击展开 Agent 列表'" @click="select('base', 'shell')">
            <span class="ba-slot ba-caret" :class="{ open: agentOpen }"><Icon name="chevron-right" :size="13" /></span>
            <span class="ba-ic"><Icon name="git-branch" :size="14" /></span>
            <span class="ba-lbl">Agent 壳</span>
            <span class="ba-cnt">{{ shellSkeleton.length + shellCapability.length }}</span>
          </button>
        </div>
        <div v-if="agentOpen" id="ba-agent-kids" class="ba-kids">
          <div v-for="a in agents" :key="a.id" class="ba-node is-agent" :class="{ 'is-active': sel === 'agent:' + a.id }">
            <button type="button" class="ba-row" :aria-current="sel === 'agent:' + a.id ? 'true' : undefined" :title="a.id + ' 的基座（继承 Agent 壳）'" @click="select('agent', a.id)">
              <span class="ba-ic"><Icon name="bot" :size="14" /></span>
              <span class="ba-lbl">{{ a.name || a.id }}</span>
            </button>
          </div>
          <button type="button" class="ba-fold-up" @click="collapseAgents"><Icon name="chevron-up" :size="12" /> 收起</button>
        </div>
        <div class="ba-divider"></div>
        <div class="ba-node" :class="{ 'is-active': sel === 'market' }">
          <button type="button" class="ba-row" :aria-current="sel === 'market' ? 'true' : undefined" title="发现与安装——装完后进对应基座" @click="sel = 'market'">
            <span class="ba-slot"></span>
            <span class="ba-ic"><Icon name="store" :size="14" /></span>
            <span class="ba-lbl">插件市场</span>
          </button>
        </div>
      </nav>

      <!-- ══ 右：按节点选举视图 ══ -->
      <section class="ba-main">
        <div v-if="loadError && selKind !== 'market'" class="ba-error">
          装配数据面不可用（{{ loadError }}）——plugin-registry 行不在宿主行集，或 RPC 面下线；恢复后点「刷新」。
        </div>
        <!-- 插件市场 = 原「插件库」节整体（cr-1681 三页签，自带取数）——市场不是基座，是安装入口 -->
        <PluginLibraryHost v-if="sel === 'market'" />
        <HostBaseView v-else-if="sel === 'base:host'" :rows="rich.byTree.host" @pending="(t) => pushPending('host', t)" />
        <WebuiBaseView v-else-if="sel === 'base:webui'" :rows="webuiRows" @pending="(t) => pushPending('webui', t)" @changed="loadAll()" />
        <ShellBaseView
          v-else-if="sel === 'base:shell'"
          :skeleton="shellSkeleton" :capability="shellCapability" :layer="shellLayer"
          :agents="agents" :global-settings="globalSettings" :declared-units="declaredUnits"
          @pending="(t) => pushPending('shell', t)" @layer-changed="(l) => { shellLayer = l; }" @changed="loadAll()"
        />
        <AgentBaseView
          v-else-if="selKind === 'agent' && selectedAgent"
          :key="selectedAgent.id"
          :agent="selectedAgent" :skeleton="shellSkeleton" :capability="shellCapability"
          :disabled-map="shellDisabled" :row-by-id="rowById" :global-settings="globalSettings" :declared-units="declaredUnits"
          @pending="(t) => pushPending('agent', t)"
        />
        <div v-else class="ba-empty">选中一个基座或 Agent 查看装配</div>
      </section>
    </div>

    <!-- ══ 底栏：待生效栏（按基座给出口） + 刷新 ══ -->
    <div v-if="curPending.length > 0" class="ba-pending">
      <Icon name="clock" :size="14" />
      <span class="ba-pending-txt">
        <b>{{ curPending.length }} 处变更待生效</b>（{{ PENDING_EFFECT[curBase] }}）：{{ curPending.map((p) => p.text).join('；') }}
      </span>
      <Button variant="ghost" size="sm" @click="discardPending(curBase)">放弃</Button>
      <Button variant="primary" size="sm" icon="check" @click="applyPending(curBase)">应用</Button>
    </div>
  </div>
</template>

<style scoped>
.ba { height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.ba-body { flex: 1; min-height: 0; display: flex; }
/* 树刻度对齐设置壳外层叶（SettingsPanel .sp-tree-leaf）：fs-md 常规字重、hover / 选中态同源 */
/* 宿主给节内容统一加 24px 横向内边距（SettingsPanel .sp-main > *，为普通设置页设计）——
   树是贴边列表，与外层 .sp-tree 同形：负外边距抵消它，自己的内边距对齐外层树叶 */
.ba-tree {
  width: 216px; flex: none; margin-left: calc(-1 * var(--space-6)); padding: 0 8px 8px 4px; overflow-y: auto;
  border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 1px;
}
/* 树内容超出容器高时整体滚动——子项不得被 flex 压扁（节点 height 是命中区） */
.ba-tree > * { flex: none; }
.ba-node { flex: none; height: 32px; border-radius: var(--r-md); color: var(--text-2); user-select: none; }
.ba-row {
  display: flex; align-items: center; gap: 6px; width: 100%; height: 100%; padding: 0 6px;
  border: none; background: none; border-radius: inherit; color: inherit; font: inherit; text-align: left; cursor: pointer;
}
.ba-row:hover { background: var(--bg-hover); color: var(--text-1); }
.ba-node.is-active .ba-row { background: var(--role-selected-bg); color: var(--text-1); font-weight: 500; }
/* 子节点选中时父行提亮（不铺底）——Nested 选中态的从属提示 */
.ba-node.is-parent-of-active:not(.is-active) .ba-row { color: var(--text-1); }
/* 焦点环画在内侧：树容器 overflow 裁掉外扩的 outline */
.ba-row:focus-visible, .ba-fold-up:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: calc(-1 * var(--focus-ring-offset)); }
/* caret 槽位：所有节点同宽，图标列因此对齐；有子级的节点槽位内画 caret（纯状态指示——整行可点开合） */
.ba-slot { width: 16px; height: 100%; flex: none; display: grid; place-items: center; color: var(--text-3); }
.ba-caret svg { transition: transform var(--dur-fast); }
.ba-caret.open svg { transform: rotate(90deg); }
.ba-ic { width: 18px; height: 18px; flex: none; display: grid; place-items: center; color: var(--text-3); }
.ba-node.is-active .ba-ic { color: var(--primary-strong); }
.ba-lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-md); }
.ba-cnt { font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); margin-left: 6px; }
/* 子级：引导线过父 caret 中心，子图标列与父图标列对齐（缩进 = caret 槽位宽） */
.ba-kids {
  flex: none; display: flex; flex-direction: column; gap: 1px;
  margin: 1px 0 1px 13px; padding: 2px 0 2px 7px; border-left: 1px solid var(--line);
}
.ba-kids .ba-node { height: 32px; }
/* 子列表末尾的收起钮（与子行同缩进，弱化） */
.ba-fold-up {
  display: flex; align-items: center; gap: 4px; height: 24px; padding: 0 4px; align-self: flex-start;
  border: none; background: none; border-radius: var(--r-sm); color: var(--text-3); font: inherit; font-size: var(--fs-xs); cursor: pointer;
}
.ba-fold-up:hover { color: var(--text-1); background: var(--bg-hover); }
.ba-divider { height: 1px; background: var(--line); margin: 8px 0 4px; }
/* 顶 padding 归设置壳（.sp-main > * 统一给 12px）——此处只留左右与底，防双重留白 */
.ba-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; padding: 0 16px 8px 16px; overflow: hidden; }
.ba-error {
  flex: none; margin-bottom: 8px; padding: 8px 12px; border-radius: var(--r-md);
  background: rgba(var(--err-rgb), 0.1); color: var(--err); font-size: var(--fs-sm); line-height: var(--lh-base);
}
.ba-empty { text-align: center; padding: 28px; color: var(--text-3); font-size: var(--fs-sm); }
.ba-pending {
  flex: none; display: flex; align-items: center; gap: 10px; margin: 8px 16px; padding: 8px 12px;
  border-radius: var(--r-md); background: rgba(var(--warn-rgb), 0.1); border: 1px solid rgba(var(--warn-rgb), 0.4);
  color: var(--warn); font-size: var(--fs-sm);
}
.ba-pending-txt { flex: 1; min-width: 0; line-height: 1.5; }
</style>
