<script setup lang="ts">
// ============================================================
// client/BaseAssemblyHost.vue —— 「插件与装配」节宿主（settings:section 贡献；
// cr-1682 按原型二「基座装配 · 设置面板」重写插件域面板）
//
// 两级左树（原型口径——缩进即继承）：
//   基座   宿主进程 / 界面 / Agent 壳 ▸ Agent 子节点（每个 Agent 一个基座）
//   发现   插件市场（= 原「插件库」节——cr-1681 三页签，装完进对应基座）
// 右区按选中节点选举视图；底部待生效栏按基座给出生效时机（不再散落 toast）。
//
// 取数（挂载即拉 + plugin/updated · agents/updated 帧刷新）：
//   base/catalog 行目录 / webui/rows 界面行 / rows/list 宿主偏好 /
//   base/layer-get shell 用户层 / agents/list 名册 / config settings 全局默认层。
//   Agent 装配视图按选中 Agent 惰性拉（agents/assembly 经活壳——不预取）。
// ============================================================
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, StarAvatar, starColor, toastOk } from '@agentchat/webui-kit';
import { useThemeStore } from 'ac-client-ui-theme/client/api';
import * as api from './pluginApi.ts';
import type { AgentBriefInfo, BaseRow, LayerEntry, WebuiRow } from './pluginApi.ts';
import { mergeCatalog, type RichRow } from './baseAssemblyModel.ts';
import PluginLibraryHost from './PluginLibraryHost.vue';
import HostBaseView from './HostBaseView.vue';
import './baseAssembly.css'; // 四视图共享样式（非 scoped——节宿主引入一次）
import WebuiBaseView from './WebuiBaseView.vue';
import ShellBaseView from './ShellBaseView.vue';
import AgentBaseView from './AgentBaseView.vue';

const rpc = useClientContext()?.rpc ?? null;
const themeStore = useThemeStore();

// ── 选择状态（'base:host' | 'base:webui' | 'base:shell' | 'agent:<id>' | 'market'） ──
const sel = ref('base:shell');
const agentOpen = ref(false);
const selKind = computed(() => sel.value.split(':')[0] ?? '');
const selId = computed(() => sel.value.split(':')[1] ?? '');
function colorOf(id: string): string {
  return starColor(id, themeStore.theme === 'dark' ? 'nebula' : 'aurora');
}

// ── 共享取数（三基座视图共用——节内只拉一次） ──
const rows = ref<BaseRow[]>([]);
const catalogWarnings = ref<string[]>([]);
const webuiRows = ref<WebuiRow[]>([]);
const agents = ref<AgentBriefInfo[]>([]);
const shellLayer = ref<LayerEntry[]>([]);
const globalSettings = ref<Record<string, unknown>>({});
const loadError = ref('');
let seq = 0;
async function loadAll(): Promise<void> {
  if (!rpc) return;
  const cur = ++seq;
  const [catR, webR, agR, layerR, globalR] = await Promise.allSettled([
    api.getBaseCatalog(rpc),
    api.getWebuiRows(rpc),
    api.listAgents(rpc),
    api.getLayer(rpc, 'shell'),
    api.getGlobalSettings(rpc),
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

function select(kind: string, id: string): void {
  sel.value = kind + ':' + id;
}

/** Agent 列表开合（caret 独立可点）：收起时若正选中某个 Agent 子节点，选择回落到父节点——否则选中项消失在折叠里 */
function toggleAgentOpen(): void {
  if (agentOpen.value && selKind.value === 'agent') sel.value = 'base:shell';
  agentOpen.value = !agentOpen.value;
}
</script>

<template>
  <div class="ba">
    <div class="ba-body">
      <!-- ══ 左：两级树（基座为根，Agent 挂 shell 下——缩进即继承） ══ -->
      <nav class="ba-tree">
        <div class="ba-tree-title">基座</div>
        <div class="ba-node is-base" :class="{ 'is-active': sel === 'base:host' }" title="平台设施 · 1 份 · 第三方不开放" @click="select('base', 'host')">
          <span class="ba-caret leaf"><Icon name="chevron-right" :size="13" /></span>
          <Icon name="cpu" :size="14" />
          <span class="ba-lbl">宿主进程</span>
          <span class="ba-cnt">{{ rich.byTree.host.length }}</span>
        </div>
        <div class="ba-node is-base" :class="{ 'is-active': sel === 'base:webui' }" title="浏览器前端行 · 1 份 · 全体用户" @click="select('base', 'webui')">
          <span class="ba-caret leaf"><Icon name="chevron-right" :size="13" /></span>
          <Icon name="monitor" :size="14" />
          <span class="ba-lbl">界面</span>
          <span class="ba-cnt">{{ webuiRows.length }}</span>
        </div>
        <div class="ba-node is-base" :class="{ 'is-active': sel === 'base:shell' }" title="会话循环基座 · 全局默认层" @click="select('base', 'shell'); agentOpen = true">
          <span class="ba-caret" :class="{ open: agentOpen }" :title="agentOpen ? '收起 Agent 列表' : '展开 Agent 列表'" @click.stop="toggleAgentOpen"><Icon name="chevron-right" :size="13" /></span>
          <Icon name="git-branch" :size="14" />
          <span class="ba-lbl">Agent 壳</span>
          <span class="ba-cnt">{{ shellSkeleton.length + shellCapability.length }}</span>
        </div>
        <div class="ba-kids">
          <template v-if="agentOpen">
            <div
              v-for="a in agents" :key="a.id"
              class="ba-node is-agent" :class="{ 'is-active': sel === 'agent:' + a.id }"
              :title="a.id + ' 的基座（继承 Agent 壳）'" @click="select('agent', a.id)"
            >
              <StarAvatar :name="a.name || a.id" :color="colorOf(a.id)" :size="18" />
              <span class="ba-lbl">{{ a.name || a.id }}</span>
            </div>
          </template>
          <div v-else class="ba-node is-agent is-fold" @click="agentOpen = true">
            <Icon name="users" :size="13" />
            <span class="ba-lbl">{{ agents.length }} 个 Agent · 点击展开</span>
          </div>
        </div>
        <div class="ba-divider"></div>
        <div class="ba-tree-title">发现</div>
        <div class="ba-node is-base" :class="{ 'is-active': sel === 'market' }" title="发现与安装——装完后进对应基座" @click="sel = 'market'">
          <span class="ba-caret leaf"><Icon name="chevron-right" :size="13" /></span>
          <Icon name="store" :size="14" />
          <span class="ba-lbl">插件市场</span>
        </div>
        <div class="ba-legend">
          缩进 = 继承：Agent 基座在 Agent 壳上二次装配——菜单 = 骨架 ∪ 本 Agent 片段 ∪ 第三方，再叠 shell 用户层。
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
          :agents="agents" :global-settings="globalSettings"
          @pending="(t) => pushPending('shell', t)" @layer-changed="(l) => { shellLayer = l; }" @changed="loadAll()"
        />
        <AgentBaseView
          v-else-if="selKind === 'agent' && selectedAgent"
          :key="selectedAgent.id"
          :agent="selectedAgent" :skeleton="shellSkeleton" :capability="shellCapability"
          :disabled-map="shellDisabled" :row-by-id="rowById" :global-settings="globalSettings"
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
.ba-tree {
  width: 208px; flex: none; padding: 0 8px 8px; overflow-y: auto;
  border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 1px;
}
/* 树内容超出容器高时整体滚动——子项不得被 flex 压扁（节点 height 是命中区） */
.ba-tree > * { flex: none; }
.ba-tree-title { padding: 6px 6px 4px; font-size: var(--fs-2xs); letter-spacing: .6px; color: var(--text-3); text-transform: uppercase; }
.ba-node {
  display: flex; align-items: center; height: 32px; padding: 0 6px;
  border-radius: var(--r-md); cursor: pointer; color: var(--text-2); user-select: none;
}
.ba-node:hover { background: var(--bg-hover); }
.ba-node.is-active { background: var(--role-selected-bg); color: var(--text-1); font-weight: 500; }
.ba-caret { display: flex; align-items: center; justify-content: center; width: 16px; color: var(--text-3); flex: none; transition: transform var(--dur-fast); }
.ba-caret.open { transform: rotate(90deg); }
.ba-caret.leaf { visibility: hidden; }
.ba-node > .ui-icon, .ba-node > svg { margin-right: 7px; flex: none; }
.ba-lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-md); }
.ba-node.is-base .ba-lbl { font-weight: 600; }
.ba-cnt { font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); margin-left: 6px; }
.ba-kids { display: flex; flex-direction: column; gap: 1px; flex: none; }
.ba-kids > * { flex: none; }
.ba-node.is-agent { height: 30px; padding-left: 31px; }
.ba-node.is-agent .ba-lbl { font-size: var(--fs-sm); }
.ba-node.is-fold { color: var(--text-3); }
.ba-divider { height: 1px; background: var(--line); margin: 8px 0 4px; }
.ba-legend { margin: 10px 10px 0; padding-top: 8px; border-top: 1px dashed var(--line); font-size: var(--fs-2xs); color: var(--text-3); line-height: 1.6; }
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
