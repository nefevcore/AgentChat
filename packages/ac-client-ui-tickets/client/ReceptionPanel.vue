<!-- ReceptionPanel.vue —— 前台树（cr-1890 reception-web-entry-plan B2 → cr-1899 判定会话全局一条 → cr-1979 两源）
     主侧边栏第四面板（primary-sidebar:domain meta.panel='reception'）：
       置顶 = 判定会话（全局一条；判定者头像 + 身份；职位不可用则缺席）——点 = singlesBoard.selectSingle
       根 = 通道（入口）——30px 文件夹行（SessionList .ws-node 同配方），计数 = 等人中 / 总票数；
         票按 scope.channel 归根，通道已删 / 未启的票也有根（running:false）
       根 = 「Agent 任务」（cr-1979：lead 票——Agent 自己的任务账，与 inbound 账并列不合并；
         排在通道根之后；空 / 读面不可用不画）→ 组 = 发起 Agent（头像 + 名册名，可折叠）
       桶 = 等人中（warn 标签，缺省展开）/ 进行中 / 待续投 / 已收束（缺省折叠）——ReceptionBuckets
       票叶 = ReceptionLeaf；点叶钻会话：单派活直接打开，多派活 DrillMenu 浮层；lead 票叶只读
     入口策略（cr-1893 → cr-1896）不在本件：进面板落判定会话由壳按贡献 meta.enter
     调 client/panelEntry.ts（壳管启动链时序 / 覆盖层 / 同面板重挂载不重跑）。
     数据 = ticketsStore 常驻快照（随行装载：事件触发重拉 + 60s 兜底——活动栏徽章同源，
     徽章只计 inbound 等人）；挂载 / 回到前台补拉；账停用 → 只画根 + 判定会话叶 + 说明；
     inbound 账不可用而 lead 账在场 → Agent 任务照画 + 说明；两账皆不可用 / 空态各有文案。 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Avatar, BusyRing, Icon, IconAction, FeedbackNotice, useAnchoredMenu, useClickOutside } from '@agentchat/webui-kit';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { buildReceptionTree, drillTargetOf, relativeAge, type TicketsSnapshot, type WireTicket } from './ticketsApi.ts';
import { retryTicket, stopTicket } from './ticketsApi.ts';
import { ticketsStore } from './ticketsStore.ts';
import ReceptionBuckets from './ReceptionBuckets.vue';
import DrillMenu from './DrillMenu.vue';

const ui = useUiStore();
const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;
const roster = ctx?.roster ?? null;
const board = ctx?.singleBoard ?? null;
const store = ticketsStore();
const { snapshot, leads, loaded, refreshing, waitingCount } = store;

/** inbound 账不可用时的空源（lead 账在场时树照建——只少通道根与判定会话） */
const NO_INBOUND: TicketsSnapshot = { disabled: false, tickets: [], omitted: 0, reception: [], channels: [] };
const tree = computed(() => buildReceptionTree(snapshot.value ?? NO_INBOUND, leads.value));
const disabled = computed(() => snapshot.value?.disabled === true);
const unavailable = computed(() => loaded.value && snapshot.value === null && leads.value === null);
const inboundDown = computed(() => loaded.value && snapshot.value === null && leads.value !== null);
const activeId = computed(() => board?.activeSingleId.value ?? null);
/** 「Agent 任务」根的折叠态键（lead 组各自以 leadId 为键） */
const LEAD_ROOT_KEY = 'leads';
const LEAD_ROOT_TITLE = 'Agent 任务：各 Agent 派活的票（只读——撤回 / 续投由发起 Agent 的 stop_subagent / spawn_subagent 收口）';
const leadTotal = computed(() => leads.value?.tickets.length ?? 0);
const leadWaiting = computed(() => tree.value.leads.reduce((n, g) => n + g.waiting, 0));
/** 名册解析 Agent 名（判定会话叶 / lead 组头 / 头部副标 / 会话标题回落的 agentName 回调；不可辨回落 id）。
 *  cr-1892：票叶不再显示执行者名——worker 预设名对票无信息量，面板只剩判定者与 lead 用名册 */
function agentNameOf(agentId: string): string {
  return roster?.getAgentName(agentId) || agentId;
}

// ── 折叠态（通道根 / Agent 任务根 / lead 组——会话内局部态，不持久化；桶开合住 ReceptionBuckets）──
const collapsedRoots = ref(new Set<string>());
function toggleRoot(key: string): void {
  const next = new Set(collapsedRoots.value);
  if (next.has(key)) next.delete(key); else next.add(key);
  collapsedRoots.value = next;
}

function collapsed(key: string): boolean {
  return collapsedRoots.value.has(key);
}

// ── 钻取：单派活直接打开；多派活浮层（useAnchoredMenu 定位 + 点外关闭）──
function openConversation(conversationId: string): void {
  if (board === null) return;
  board.selectSingle(conversationId);
  ui.pushMainIfNarrow();
}
const drillOpen = ref(false);
const drillTrigger = ref<HTMLElement | null>(null);
const drillTicket = ref<WireTicket | null>(null);
function closeDrill(): void { drillOpen.value = false; }
// cr-1891：必须解构 { style }——useAnchoredMenu 返回 { style: ComputedRef }；整对象当
// :style 传下去时 Vue 对 { style: ComputedRef } 一个 CSS 属性都落不上，浮层按 kit 配方
// 贴 body 下沿落到视口外（typecheck 抓不到：CSSProperties 全是可选键，整对象可赋值）
const { style: drillStyle } = useAnchoredMenu(drillOpen, drillTrigger, closeDrill, { width: 320, estHeight: 200, align: 'left' });

// 点外关闭：触发器叶 + 浮层根（Teleport 到 body——按 class 锚定浮层 DOM）
useClickOutside(drillOpen, closeDrill, (t) => !!drillTrigger.value?.contains(t) || (t instanceof Element && t.closest('.rc-drill') !== null));
/** 钻取条目标签 = 任务会话标题（singles 域投影 board.titleOf 单源——运行跟踪 / 会话列表同口径，
 *  cr-1892：不再拿执行者名冒充条目名；不在已装载前缀的会话 → 缺席，模板回落「会话 <id 尾>」） */
function drillLabelOf(conversationId: string): string | undefined {
  if (board === null) return undefined;
  const single = board.singles.value.find((s) => s.id === conversationId);
  return single === undefined ? undefined : board.titleOf(single, agentNameOf);
}
function onLeafActivate(t: WireTicket, el: HTMLElement): void {
  const target = drillTargetOf(t);
  if (target === null) return; // 零派活：票尚未落到任何会话——不可钻
  if (target.kind === 'single') { openConversation(target.conversationId); return; }
  drillTicket.value = t;
  drillTrigger.value = el;
  drillOpen.value = true;
}
function onDrillPick(conversationId: string): void {
  closeDrill();
  openConversation(conversationId);
}

// ── 控面（撤回 / 重试）——就地反馈，动作后重拉 ──
const busyId = ref<string | null>(null);
const notice = ref<{ text: string; tone: 'ok' | 'error' | 'info' } | null>(null);
async function doStop(t: WireTicket): Promise<void> {
  if (rpc === null || busyId.value !== null) return;
  busyId.value = t.ticketId;
  try {
    const r = await stopTicket(rpc, t.ticketId);
    notice.value = r.ok
      ? { text: '已撤回 ' + (t.decision || t.ticketId) + '（作废派活 ' + (r.revoked?.length ?? 0) + ' 条）', tone: 'ok' }
      : { text: r.error ?? '撤回失败', tone: 'error' };
  } finally {
    busyId.value = null;
    await store.refresh();
  }
}
async function doRetry(t: WireTicket): Promise<void> {
  if (rpc === null || busyId.value !== null) return;
  busyId.value = t.ticketId;
  try {
    const r = await retryTicket(rpc, t.ticketId);
    notice.value = r.ok
      ? { text: '已请判定者重试 ' + (t.decision || t.ticketId), tone: 'ok' }
      : { text: r.error ?? '重试失败', tone: 'error' };
  } finally {
    busyId.value = null;
    await store.refresh();
  }
}

// ── 头部副标 / 底栏 ──
const judges = computed(() => {
  const names = new Set<string>();
  for (const r of snapshot.value?.reception ?? []) names.add(agentNameOf(r.agentId));
  return [...names];
});
const channelCount = computed(() => new Set((snapshot.value?.channels ?? []).map((c) => c.id)).size || new Set(tree.value.roots.map((r) => r.channel)).size);
const subLabel = computed(() => {
  if (snapshot.value === null && leads.value === null) return '';
  const parts: string[] = [];
  if (judges.value.length > 0) parts.push('判定者 ' + judges.value.join(' / '));
  if (channelCount.value > 0) parts.push(channelCount.value + ' 通道');
  if (tree.value.leads.length > 0) parts.push(tree.value.leads.length + ' 个 Agent 的任务');
  return parts.join(' · ');
});
const total = computed(() => snapshot.value?.tickets.length ?? 0);
const latestAt = computed(() => snapshot.value?.tickets.reduce((m, t) => Math.max(m, t.createdAt), 0) ?? 0);
const omitted = computed(() => (snapshot.value?.omitted ?? 0) + (leads.value?.omitted ?? 0));

onMounted(() => {
  void store.refresh(); // 常驻轮询之外的挂载补拉（面板打开即新鲜）
});
</script>

<template>
  <div class="rc-panel">
    <div class="rc-head">
      <span class="rc-title">前台</span>
      <span class="rc-sub">{{ subLabel }}</span>
      <IconAction icon="refresh-cw" label="刷新任务账" :disabled="refreshing" @click="store.refresh()" />
    </div>

    <FeedbackNotice v-if="notice" class="rc-notice" :text="notice.text" :tone="notice.tone" />

    <div v-if="unavailable" class="rc-state">任务账不可用——宿主通道行未装载、任务读面未注册或 RPC 未响应。</div>
    <div v-else-if="!loaded" class="rc-state"><BusyRing :size="13" label="加载中" /> 加载中…</div>
    <div v-else-if="!inboundDown && tree.roots.length === 0 && tree.reception === undefined && tree.leads.length === 0" class="rc-state">未配置入向通道、也无 Agent 任务——通道启动后此处按通道成树（置顶判定会话 + 任务票）；Agent 派活带票即出现「Agent 任务」根。</div>
    <template v-else>
      <div v-if="inboundDown" class="rc-note">入向任务账不可用——宿主通道行未装载或 RPC 未响应；Agent 任务照画。</div>
      <div v-if="disabled" class="rc-note">任务账未启用（通道配置 ticketLedger.enabled = false）。判定会话仍可打开；IM 消息经判定派活后不记账、不出现在此清单。</div>
      <div class="rc-scroll">
        <!-- 判定会话固定置顶于树之上（全局一条；头像位 = 判定者身份） -->
        <button
          v-if="tree.reception"
          type="button"
          class="rc-leaf rc-reception"
          :class="{ 'is-selected': activeId === tree.reception.conversationId }"
          :title="'判定会话 · ' + agentNameOf(tree.reception.agentId) + ' · 全局一条（所有入口的判定都在这里）'"
          @click="openConversation(tree.reception.conversationId)"
        >
          <span class="rc-reception-avatar"><Avatar :src="roster?.getAgentAvatar(tree.reception.agentId) ?? null" :name="agentNameOf(tree.reception.agentId)" :size="16" /></span>
          <span class="rc-leaf-name">判定会话<span class="rc-leaf-dim"> · {{ agentNameOf(tree.reception.agentId) }}</span></span>
          <span v-if="total === 0 && leadTotal === 0 && !disabled" class="rc-leaf-dim">暂无票</span>
        </button>
        <template v-for="root in tree.roots" :key="root.key">
          <div class="rc-root" :class="{ 'is-collapsed': collapsed(root.key) }" role="button" tabindex="0" :title="'通道 ' + root.channel + (root.running ? '' : '（未运行）')" @click="toggleRoot(root.key)" @keydown.enter.prevent="toggleRoot(root.key)">
            <span class="rc-root-ic"><Icon :name="collapsed(root.key) ? 'folder' : 'folder-open'" :size="15" /></span>
            <span class="rc-root-name">{{ root.label }}</span>
            <span v-if="root.waiting > 0" class="ui-badge warn">{{ root.waiting }}</span>
            <span class="rc-root-count" :title="'等人 ' + root.waiting + ' · 共 ' + root.tickets.length + ' 件'">{{ root.waiting }}<span class="rc-root-sep">/</span>{{ root.tickets.length }}</span>
          </div>
          <ReceptionBuckets
            v-show="!collapsed(root.key)"
            :buckets="root.buckets"
            :active-id="activeId"
            :busy-id="busyId"
            :rpc-present="rpc !== null"
            @activate="onLeafActivate"
            @stop="doStop"
            @retry="doRetry"
          />
        </template>
        <!-- 「Agent 任务」根（cr-1979）：lead 票按发起 Agent 分组、只读；排在通道根之后；空 / 读面不可用不画 -->
        <template v-if="tree.leads.length > 0">
          <div class="rc-root" :class="{ 'is-collapsed': collapsed(LEAD_ROOT_KEY) }" role="button" tabindex="0" :title="LEAD_ROOT_TITLE" @click="toggleRoot(LEAD_ROOT_KEY)" @keydown.enter.prevent="toggleRoot(LEAD_ROOT_KEY)">
            <span class="rc-root-ic"><Icon :name="collapsed(LEAD_ROOT_KEY) ? 'folder' : 'folder-open'" :size="15" /></span>
            <span class="rc-root-name">Agent 任务</span>
            <span v-if="leadWaiting > 0" class="ui-badge warn">{{ leadWaiting }}</span>
            <span class="rc-root-count" :title="'等人 ' + leadWaiting + ' · 共 ' + leadTotal + ' 件'">{{ leadWaiting }}<span class="rc-root-sep">/</span>{{ leadTotal }}</span>
          </div>
          <template v-for="g in tree.leads" :key="g.key">
            <div v-show="!collapsed(LEAD_ROOT_KEY)" class="rc-root rc-lead" :class="{ 'is-collapsed': collapsed(g.key) }" role="button" tabindex="0" :title="'Agent 任务 · ' + agentNameOf(g.leadId) + '（只读：撤回 / 续投由该 Agent 收口）'" @click="toggleRoot(g.key)" @keydown.enter.prevent="toggleRoot(g.key)">
              <span class="rc-lead-avatar"><Avatar :src="roster?.getAgentAvatar(g.leadId) ?? null" :name="agentNameOf(g.leadId)" :size="16" /></span>
              <span class="rc-root-name">{{ agentNameOf(g.leadId) }}</span>
              <span v-if="g.waiting > 0" class="ui-badge warn">{{ g.waiting }}</span>
              <span class="rc-root-count" :title="'等人 ' + g.waiting + ' · 共 ' + g.tickets.length + ' 件'">{{ g.waiting }}<span class="rc-root-sep">/</span>{{ g.tickets.length }}</span>
            </div>
            <ReceptionBuckets
              v-show="!collapsed(LEAD_ROOT_KEY) && !collapsed(g.key)"
              nested
              readonly
              account="lead"
              :buckets="g.buckets"
              :active-id="activeId"
              :busy-id="null"
              :rpc-present="false"
              @activate="onLeafActivate"
            />
          </template>
        </template>
      </div>
      <div v-if="total > 0 || leadTotal > 0" class="rc-foot">
        <span class="rc-dot" :class="{ warn: waitingCount > 0 }" aria-hidden="true" />
        <template v-if="total > 0">{{ total }} 件 · 等人 {{ waitingCount }} · {{ relativeAge(latestAt) }}</template>
        <template v-if="leadTotal > 0">{{ total > 0 ? ' · ' : '' }}Agent 任务 {{ leadTotal }} 件<template v-if="leadWaiting > 0">（等人 {{ leadWaiting }}）</template></template>
        <span v-if="omitted > 0" class="rc-foot-more">（另有 {{ omitted }} 件未列出）</span>
      </div>
    </template>

    <DrillMenu
      v-if="drillOpen && drillTicket"
      :ticket="drillTicket"
      :style="drillStyle"
      :label-of="drillLabelOf"
      @pick="onDrillPick"
    />
  </div>
</template>

<style scoped>
.rc-panel {
  /* flex:1 —— 主侧栏 wrapper（AppFrame .primary-sidebar-wrapper，display:flex，
     宽 = ui.primaryWidth）的直接 flex 项（SlotOutlet 零包裹平铺）：须填满拖拽宽度，
     否则按内容宽自撑、拖把手只变主区（cr-1901；.session-list/.agent-list/.runs-panel
     同配方） */
  display: flex; flex-direction: column;
  flex: 1; min-width: 0;
  height: 100%; overflow: hidden;
}

.rc-head {
  display: flex; align-items: center; gap: 6px;
  height: var(--layout-header-height, 48px); padding: 0 12px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.rc-title { font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); flex-shrink: 0; }
.rc-sub { flex: 1; min-width: 0; font-size: var(--fs-2xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-notice { margin: 8px 12px 0; }
.rc-state { display: flex; align-items: center; justify-content: center; gap: 6px; margin: 8px 6px; padding: 10px 12px; font-size: var(--fs-sm); color: var(--text-3); line-height: 1.6; }
.rc-note {
  margin: 8px 6px 0; padding: 10px 12px;
  font-size: var(--fs-xs); color: var(--text-3); line-height: 1.6;
  border: 1px dashed var(--line-strong); border-radius: var(--r-md);
}
.rc-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 6px 6px 16px; }
.rc-foot {
  display: flex; align-items: center; gap: 6px;
  padding: 6px 12px 10px; border-top: 1px solid var(--line);
  font-size: var(--fs-2xs); color: var(--text-3); flex-shrink: 0;
}
.rc-foot-more { margin-left: auto; }
.rc-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); flex-shrink: 0; }
.rc-dot.warn { background: var(--warn-status); }

/* 根：SessionList .ws-node 同配方（30px 文件夹行） */
.rc-root {
  display: flex; align-items: center; gap: 8px;
  height: 30px; padding: 0 8px; margin-bottom: var(--space-1);
  border: 1px solid transparent; border-radius: var(--r-md);
  color: var(--text-2); font-size: var(--fs-md); cursor: pointer; user-select: none;
  transition: background var(--dur-fast);
}
.rc-root:hover { background: var(--bg-hover); }
.rc-root:focus-visible { border-color: var(--primary); }
.rc-root-ic { display: flex; align-items: center; justify-content: center; color: var(--text-3); flex-shrink: 0; }
.rc-root-name { flex: 1; min-width: 0; font-weight: 600; color: var(--text-1); line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-root-count {
  flex-shrink: 0; padding: 0 6px; line-height: 16px; border-radius: var(--r-full);
  font-family: var(--font-mono); font-size: 10.5px; font-weight: 500;
  color: var(--text-3); background: var(--bg-inset);
}
.rc-root-sep { margin: 0 2px; opacity: 0.5; }

/* 置顶判定会话行：.rc-leaf 同款（ReceptionLeaf 样式在子件 scoped——此处补叶壳） */
.rc-reception {
  /* 置顶于树之上（cr-1899）——与根行同缩进，不再作根下第一叶 */
  display: flex; align-items: center; gap: 8px;
  width: 100%; height: 30px; padding: 0 8px; margin-bottom: var(--space-1);
  border: none; border-radius: var(--r-md); background: none; text-align: left;
  color: var(--text-1); cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out);
}
.rc-reception:hover { background: var(--bg-hover); }
.rc-reception.is-selected { background: var(--role-selected-bg); }
.rc-reception-avatar { display: inline-flex; flex-shrink: 0; }
.rc-reception .rc-leaf-name { flex: 1; min-width: 0; font-size: var(--fs-md); font-weight: 500; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-reception .rc-leaf-dim { font-size: var(--fs-2xs); color: var(--text-3); font-weight: 400; white-space: nowrap; }

/* lead 组头（cr-1979）：根行同配方，缩进一级；头像位 = 发起 Agent 身份 */
.rc-lead { margin-left: var(--space-3); }
.rc-lead-avatar { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
</style>
