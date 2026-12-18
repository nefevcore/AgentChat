// AgentChat — 运行跟踪面板（aux 选区 tracking：辅助侧边栏监视面；窄屏抽屉
// 经 primary-sidebar:domain 复用同一组件）
//
// 布局对齐会话列表（SessionList）的工作区树形态，自上而下：
//   1. 标题栏（文本「运行跟踪」）+ 行尾「矩阵快照」IconAction（打开/关闭主区
//      矩阵快照——cr-1849 自树内首行叶节点降级：纯快照入口不该压过实时状态）
//   2. 运行中（树节点）→ 运行中会话叶节点（点击进入对应会话 = 主区由侧边栏
//      选择驱动；viewer 参与的 1v1 → 直答聊天，Agent↔Agent/自会话 → pair
//      只读视角——矩阵格子同款入口，运行中流式实时可见）；紧随两组同形节点
//      （cr-1614，数据 = runs/snapshot 的 activity[]：run 缺席的会话桶）——
//      「排队中」（消息已投、run 未起）/「等人中」（会话有未答复提问 / 审批：
//      等人是会话的待办事实，不是 run 的状态；点击进会话回答）
//   3. 后台任务（树节点）→ bash 后台等任务清单：运行中（时长 + 终止）
//      + 最近终态（DSH job_list 同款；ctx.jobBoard 帧驱动刷新）
//   4. 子Agent 调用（树节点）→ subagent 委派清单（ctx.subagentBoard 域
//      投影——持久化注册表主源：subagents/list RPC + subagents/updated 帧
//      驱动，跨重启完整，对齐 singles 取值链）。运行中行（displayStatus=
//      running）带 stop；其余按 updatedAt 取最近一段。点击行 → 主区子
//      Agent 会话只读视角（ui.openSubagentView——subagent-session-view-plan
//      §3.5）。
//
// 节点出现规则（cr-1849 统一）：运行中节点常驻（空态行「没有正在运行的会话」
// = 面板的核心陈述）；排队中 / 等人中 / 后台任务 / 子Agent 四节点零条即隐藏
// ——全局面只陈述「有事发生」，会话头 chip 已承担本会话的常驻可见性。
// 终态历史首批 SETTLED_PAGE 条，尾部「展开更多」追加一页（会话树分页同款）。
//
// 两区与会话头 chip 的分工（全局面 ≠ 会话面）：后台任务区是跨会话 +
// 无会话归属任务（conversationId 缺席——jobsForConversation 不收）的唯一
// 清单；子Agent 区是跨重启全量 + 跨会话 + kind=task 任务会话（cr-1534 起不
// 进用户会话列表）的唯一浏览入口。
//
// 数据：运行/会话树与主区矩阵视图共用 runview 域投影（ctx.runs 单一轮询）；
// 后台任务清单走 jobs 域投影（ctx.jobBoard：job/started · job/settled 帧驱动，无轮询）；
// 子Agent 清单走 subagent 域投影（ctx.subagentBoard：subagents/updated 帧驱动，无轮询）。

<script setup lang="ts">
import { computed, ref, onMounted, inject } from 'vue';
import { Icon, IconAction, StarAvatar, Tooltip } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useChatStore } from 'ac-client-ui-conversation/client/api';
import { useThemeStore } from 'ac-client-ui-theme/client/api';
import { VIEWER_ID } from 'ac-client-ui-conversation/client/api';
import { formatDurationMs, starColor } from '@agentchat/webui-kit';
import { traceSwitch } from 'ac-client-ui-conversation/client/api';
import { interruptRun, jumpTargetOf } from './index.ts';
import type { JumpTarget, RunsPendingEntry, RunsQueuedEntry, RunsRunningEntry } from './index.ts';
// ctx.subagentBoard 类型身份（声明合并 type-only——运行时零依赖；本面板
// 子Agent 区数据源，2026-09-22 持久化清单主源化）
import type {} from 'ac-client-ui-subagent/client/api';
import RunDuration from './RunDuration.vue';
import {
  jobIsSubagent,
  jobOutputPreview,
  jobStatusLabel as statusLabel,
  jobStatusIcon as statusIcon,
  splitJobs,
  subStatusLabel,
  type WireJob,
} from 'ac-client-ui-jobs/client';

// 窄屏导航（cr-29）：跳转目标 = push 页（宽屏 no-op）
const pushMainIfNarrow = inject<() => void>('pushMainIfNarrow', () => {});

// runs/runview 域投影（M27 S2）：跨域消费走客户端服务面（ctx.runs）——
// 域件未装载/已摘除 → undefined → 空态渲染（可摘除性，D19）
const runSvc = useClientContext()?.runs;
// jobs 域投影（M27 S2）：跨域消费走客户端服务面（ctx.jobBoard）——
// 域件未装载/已摘除 → undefined → 空态渲染（可摘除性，D19）
const jobBoard = useClientContext()?.jobBoard;
// subagent 域投影（2026-09-22 持久化清单主源化）：子Agent 区数据源——
// subagents/list RPC + subagents/updated 帧驱动（对齐 singles 取值链；
// jobBoard 不再作子Agent 清单源）
const subBoard = useClientContext()?.subagentBoard;
// group 域投影（M27 S2）：群会话跳转入口用（ctx.groups）
const groupSvc = useClientContext()?.groups;
const groups = computed(() => groupSvc?.groups.value ?? []);
const EMPTY_SET = new Set<string>();
const ui = useUiStore();
const roster = useRosterCore();
const singlesBoard = useClientContext()?.singleBoard;
// rpc 契约面（宿主 'rpc' 服务——软中断经此）
const rpc = useClientContext()?.rpc ?? null;
const chatStore = useChatStore();
const themeStore = useThemeStore();

const snapshot = computed(() => runSvc?.snapshot.value ?? null);
const loadError = computed(() => runSvc?.loadError.value ?? '');
const running = computed<RunsRunningEntry[]>(() =>
  [...(snapshot.value?.running ?? [])].sort((a, b) => a.startedAt - b.startedAt));
// cr-1614：排队中 / 等人中——run 缺席的会话桶（分桶一贯到载荷），按最早时刻升序。
// 时长不走 RunDuration 秒针（秒针只在 running 非空时走表）：渲染时现算，随每次
// 快照刷新（事件驱动 / 兜底轮询）更新
const queued = computed<RunsQueuedEntry[]>(() =>
  [...(snapshot.value?.queued ?? [])].sort((a, b) => a.since - b.since));
const pending = computed<RunsPendingEntry[]>(() =>
  [...(snapshot.value?.pending ?? [])].sort((a, b) => a.since - b.since));
const ageOf = (since: number): string => formatDurationMs(Math.max(0, Date.now() - since));
/** 等人交互种类词（tooltip 用） */
const kindWord = (k: 'ask' | 'approval'): string => (k === 'ask' ? '提问' : '审批');
const coverage = computed(() => snapshot.value?.coverage);
/** 会话引用（三组条目的公共面：视图键 + 分类 + Agent） */
type ConvRef = Pick<RunsRunningEntry, 'convKey' | 'kind' | 'agentId'>;

// ── 后台任务清单（ctx.jobBoard 域投影：job/started·settled 帧驱动——
//    子Agent 调用已迁 subagentBoard 主源，本区只渲染 bash 后台任务）──
/** 终态历史分页：首批与「展开更多」步长同值（服务端登记全保留，这里只展开最近一段） */
const SETTLED_PAGE = 5;
/** 终态历史可见窗口：已展开页数 → 条数（会话树「展开更多」渐进追加同款） */
function settledWindow(all: { length: number }, pages: number): number {
  return Math.min(all.length, SETTLED_PAGE * pages);
}

const allJobs = computed<WireJob[]>(() => jobBoard?.jobs.value ?? []);
const killingIds = computed<Set<string>>(() => jobBoard?.killing.value ?? EMPTY_SET);
const jobsSplit = computed(() => splitJobs(allJobs.value));
const bgRunning = computed(() => jobsSplit.value.running.filter((j) => !jobIsSubagent(j)));
const bgSettledAll = computed(() => jobsSplit.value.settled.filter((j) => !jobIsSubagent(j)));
const bgPages = ref(1);
const bgSettled = computed(() => bgSettledAll.value.slice(0, settledWindow(bgSettledAll.value, bgPages.value)));

// ── 子Agent 调用清单（ctx.subagentBoard 域投影——持久化注册表主源：
//    subagents/list RPC + subagents/updated 帧驱动刷新，跨重启完整；
//    对齐 singles 取值链，2026-09-22 起 jobBoard 不再作子Agent 清单源）──
/** 运行中条目（displayStatus=running；实时时长 + stop。墓碑防御性排除——
 *  remove 会先停 run，正常流不会出现 deleted+running） */
const subRunning = computed(() =>
  (subBoard?.subs.value ?? []).filter((s) => s.displayStatus === 'running' && !s.deleted),
);
/** 其余条目（done/error/timeout/stopped/idle/deleted——墓碑行保留入口，
 *  会话文件可读、点击仍可看历史；按 updatedAt 降序） */
const subSettledAll = computed(() =>
  (subBoard?.subs.value ?? [])
    .filter((s) => s.displayStatus !== 'running' || s.deleted)
    .sort((a, b) => b.updatedAt - a.updatedAt),
);
const subPages = ref(1);
const subSettled = computed(() => subSettledAll.value.slice(0, settledWindow(subSettledAll.value, subPages.value)));
type SubEntry = (typeof subRunning.value)[number];
// cr-1369 B5（D3/D4 统一登记面）：清单两类分组——存量子 Agent（kind='child'）
// 与任务会话（kind='task'，既有端点开的 uuid session）。老宿主不带 kind → 存量子。
/** 子Agent 分组（单一段模板按组渲染；只有两组并存时才画组名——单类不额外缩进） */
const subGroups = computed(() => {
  const groups: Array<{ key: string; fallbackName: string; stopTitle: string; running: SubEntry[]; settled: SubEntry[] }> = [
    { key: 'child', fallbackName: '子 Agent', stopTitle: '请求终止（abort 子 Agent）', running: [], settled: [] },
    { key: 'task', fallbackName: '任务会话', stopTitle: '请求终止（中断服务方 run）', running: [], settled: [] },
  ];
  for (const s of subRunning.value) (s.kind === 'task' ? groups[1] : groups[0]).running.push(s);
  for (const s of subSettled.value) (s.kind === 'task' ? groups[1] : groups[0]).settled.push(s);
  return groups.filter((g) => g.running.length + g.settled.length > 0);
});
const stoppingSubs = computed<Set<string>>(() => subBoard?.stopping.value ?? EMPTY_SET);

/** 停止子 Agent 当前推理（subagents/stop RPC；实体保留可续聊） */
function doStopSub(id: string): void {
  void subBoard?.stop(id);
}

/** 子Agent 徽章词汇（deleted 墓碑优先；余同 displayStatus） */
function subBadgeWord(s: { displayStatus: string; deleted: boolean }): string {
  return s.deleted ? 'deleted' : s.displayStatus;
}

/** 子Agent 徽章色类（词 → st-<词>；文案经 subStatusLabel 单源） */
function subStatusClass(word: string): string {
  return 'st-' + word;
}

/** 点击子Agent 行（jobBoard 运行/终态 + 历史-only）→ 主区只读会话视角 */
function openSubagent(subId: string | undefined, name?: string, parentId?: string): void {
  if (!subId) return;
  traceSwitch('open-subagent', subId.slice(-8));
  ui.openSubagentView(subId, name, parentId);
}

/** 任务状态 → 色类（st-<status>；图标/文案共享 ac-client-ui-jobs/client 词汇） */
function statusClass(s: WireJob['status']): string {
  return `st-${s}`;
}

/** 后台任务行 tooltip：命令 + 身份 + 终态/输出预览 */
function jobTitle(j: WireJob): string {
  // label = 意图优先的展示标签（bash 后台 description 传入）；meta.command
  // = 原始命令——label 与命令不同（意图形态）时补一行完整命令
  const command = typeof j.meta?.command === 'string' ? j.meta.command : '';
  const head = command && command !== j.label ? `${j.label}\n命令：${command}` : j.label;
  const lines = [head, `${j.id} · ${j.kind}${j.ownerAgentId ? ` · 归属 ${memberName(j.ownerAgentId)}` : ''}`];
  if (j.status !== 'running' && j.status !== 'stopping') {
    lines.push(`${statusLabel(j.status)}${j.detail ? `：${j.detail}` : ''}`);
    const preview = jobOutputPreview(j);
    if (preview) lines.push(`输出：${preview}`);
  }
  return lines.join('\n');
}

/** 子Agent 行 tooltip：名称/父 + 任务 + 终态徽章 */
function subTitle(s: { name?: string; parentId?: string; task: string; displayStatus: string; runs: number; deleted: boolean }): string {
  const lines = [
    `${s.name ?? '子 Agent'} · 父 ${memberName(s.parentId ?? '')}`,
    `任务：${s.task || '（无任务摘要）'}`,
    `${subStatusLabel(s.deleted ? 'deleted' : s.displayStatus)} · 已跑 ${s.runs} 轮`,
  ];
  return lines.join('\n');
}

/** 终止任务（运行中可见的 stop 按钮；killing 态由域投影管理） */
function doKill(id: string) {
  void jobBoard?.kill(id);
}

function colorOf(id: string) { return starColor(id, themeStore.theme === 'dark' ? 'nebula' : 'aurora'); }

function memberName(id: string): string {
  const m = snapshot.value?.members.find(x => x.id === id);
  if (m && m.name !== id && !m.name.includes(id)) return m.name;
  return roster.getAgentName(id) || id;
}

function memberAvatar(id: string): string | null {
  return roster.getAgentAvatar(id);
}

function sessionTitle(r: ConvRef): string {
  if (r.kind === 'chat') {
    const seg = r.convKey.split('~').slice(1);
    const other = seg.filter(s => s !== r.agentId)[0] ?? r.agentId;
    return other === r.agentId
      ? `${memberName(r.agentId)}（自会话）`
      : `${memberName(r.agentId)} ↔ ${memberName(other)}`;
  }
  if (r.kind === 'group') {
    const gid = r.convKey.split('~')[1] ?? '';
    return `${memberName(r.agentId)} @ ${memberName(gid)}`;
  }
  // single 会话标题：singles 域投影（singleBoard.singles——含自动生成
  // 标题，singles/updated 帧驱动刷新；矩阵域 RunsSnapshot.singles 在客户端
  // 投影恒空，不参与）。无标题时与会话列表 titleOf 同款回落（新会话 /
  // Agent · 创建时间），不再拿路由预设名（"标准模式"等模式名）冒充会话
  // 名——2026-09-15 反馈：运行跟踪应显示具体会话标题。
  const sid = r.convKey.split('~')[1] ?? '';
  const single = singlesBoard?.singles.value.find(s => s.id === sid);
  if (single) {
    if (single.title) return single.title;
    return single.agentId
      ? `${memberName(single.agentId)} · ${new Date(single.createdAt).toLocaleString()}`
      : '新会话';
  }
  return memberName(r.agentId) || sid.slice(0, 8);
}

/** 该运行会话能否在主区打开（jumpTargetOf 纯函数——single 分支按 singles
 *  清单 presence 判用户会话，cr-1534：子 Agent / Agent 间任务会话的 uuid 运行
 *  行不走 single 视角；清单未就绪 / 域件缺席 = 放行，与未读门控同语义）。 */
function jumpTarget(r: ConvRef): JumpTarget | null {
  return jumpTargetOf(r, VIEWER_ID.value, (sid) => {
    const board = singlesBoard;
    return board === undefined || !board.loaded.value || board.singles.value.some((s) => s.id === sid);
  });
}

/** 点击运行中会话 → 主区切换到该会话（显式导航互斥：进入即收矩阵）。
 *  agent 分支 = 导航语义：不 toggle（selectAgent 同 id 反选成空会让主区毫无
 *  变化），并补齐矩阵 cell 同款导航仪式（清未读 + 加载历史 + 订阅流式——
 *  此前面板跳转只切选中不加载，跳到从未打开过的 Agent 是空白会话）。
 *  pair 分支（Agent↔Agent/自会话）= 矩阵格子同款：openPairView 单点
 *  互斥（收矩阵 + 清 subagent 视角），无返回联动。 */
async function jumpTo(r: ConvRef) {
  const t = jumpTarget(r);
  if (!t) return;
  if (t.kind === 'pair') {
    traceSwitch('click-panel', `pair:${t.a.slice(-8)}|${t.b.slice(-8)}`);
    ui.openPairView(t.a, t.b);
    return;
  }
  traceSwitch('click-panel', `${t.kind}:${t.kind === 'single' ? t.id.slice(-8) : t.id}`);
  if (t.kind === 'single') {
    roster.activeAgentId.value = '';
    groupSvc?.deselectGroup();
    if (!(singlesBoard?.loaded.value ?? false)) await singlesBoard?.refresh();
    singlesBoard?.selectSingle(t.id);
  } else if (t.kind === 'group') {
    roster.activeAgentId.value = '';
    singlesBoard?.deselectSingle();
    if (!groups.value.some(g => g.group_id === t.id)) await groupSvc?.init();
    groupSvc?.selectGroup(t.id);
  } else {
    groupSvc?.deselectGroup();
    singlesBoard?.deselectSingle();
    if (roster.activeAgentId.value !== t.id) roster.selectAgent(t.id);
    chatStore.loadHistory(VIEWER_ID.value, t.id);
    const a = roster.agents.value.find(x => x.id === t.id);
    if (a?.hasActiveSession) chatStore.subscribeAgent(t.id);
  }
  // 进入会话：收矩阵 + 清视角（同值重选时选中三元组不变，让位 watch 不触发）
  ui.exitOverlays();
  pushMainIfNarrow(); // 窄屏：push 会话页（cr-29）
}

const interrupting = ref(new Set<string>());

async function doInterrupt(convKey: string) {
  const next = new Set(interrupting.value);
  next.add(convKey);
  interrupting.value = next;
  try { if (rpc) await interruptRun(convKey, rpc); } catch { /* 下轮轮询可见结果 */ }
  finally {
    const done = new Set(interrupting.value);
    done.delete(convKey);
    interrupting.value = done;
  }
}

// ── 树展开/收起（默认全展开；记 fold 集合。折叠态跨节点隐藏/再现保留——
//    收起「后台任务」后新任务到来，节点再现时仍是收起态）──
const collapsed = ref(new Set<string>());

function toggleNode(key: string) {
  const next = new Set(collapsed.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  collapsed.value = next;
}

/** 运行矩阵入口（标题栏 IconAction）：打开主区大画布（已打开时再点 = 关闭回聊天） */
function toggleMatrix() {
  if (ui.trackingViewVisible) ui.closeTrackingView();
  else ui.openTrackingView();
}

/** 矩阵快照入口 tooltip（kit Tooltip——IconAction 原生 title 抑制，防双显） */
const matrixTip = computed(() =>
  `矩阵快照：会话对 ${coverage.value?.pairSessions ?? 0} · 运行中 ${coverage.value?.runningTotal ?? 0}（点击${ui.trackingViewVisible ? '关闭' : '打开'}）`,
);

onMounted(() => {
  runSvc?.ensurePolling(); // 域件未装载 → 静默跳过（空态渲染）
  jobBoard?.ensureStarted(); // 域件未装载 → 静默跳过（空态渲染）
  roster.requestAgents();
  // single 会话标题数据源（会话列表未开过时此处兜底拉取；后续
  // singles/updated 帧驱动刷新——自动标题生成后即时上屏）
  if (!(singlesBoard?.loaded.value ?? false)) void singlesBoard?.refresh();
  // 子Agent 清单主源（subagentBoard：首拉 + subagents/updated 帧驱动
  // 刷新——域件未装载 → 静默跳过，空态渲染）
  subBoard?.ensureStarted();
});
</script>

<template>
  <div class="runs-panel">
    <!-- 1. 标题栏：文本 + 行尾矩阵快照入口（cr-1849 自树内首行降级——
         纯快照入口不该压过实时状态；Tooltip 供视觉提示、IconAction 抑制原生
         title 防双显；on = 矩阵打开态） -->
    <div class="panel-toolbar">
      <span class="toolbar-label">运行跟踪</span>
      <Tooltip :text="matrixTip" placement="bottom">
        <IconAction icon="grid-3x3" label="矩阵快照" :size="14" suppress-title
          :class="{ on: ui.trackingViewVisible }" @click="toggleMatrix" />
      </Tooltip>
    </div>
    <div v-if="loadError" class="load-error">快照拉取失败：{{ loadError }}</div>

    <!-- 2~4. 树列表 -->
    <div class="tree-scroll sb-hide">
      <!-- 2. 运行中（常驻节点——空态行是面板的核心陈述） -->
      <div class="tree-node ui-row" @click="toggleNode('running')">
        <span class="node-icon"><Icon :name="collapsed.has('running') ? 'chevron-right' : 'chevron-down'" :size="14" /></span>
        <span class="node-icon kind-running"><Icon name="zap" :size="14" /></span>
        <span class="node-name">运行中</span>
        <span v-if="running.length > 0" class="ui-badge info node-badge">{{ running.length }}</span>
      </div>
      <div v-if="!collapsed.has('running')" class="node-children">
        <div v-if="running.length === 0" class="tree-leaf stat dim-leaf">没有正在运行的会话</div>
        <div v-for="r in running" :key="r.convKey" class="tree-leaf run ui-row"
          :class="{ jumpable: !!jumpTarget(r) }"
          :title="jumpTarget(r) ? `${sessionTitle(r)}\n${r.convKey}\n点击进入会话` : `${sessionTitle(r)}\n${r.convKey}`"
          @click="jumpTo(r)">
          <div class="leaf-avatar"><StarAvatar :src="memberAvatar(r.agentId)" :name="memberName(r.agentId)" :size="15" :color="colorOf(r.agentId)" fallback-icon="bot" :running="true" /></div>
          <span class="leaf-name">{{ sessionTitle(r) }}</span>
          <span class="leaf-dur"><RunDuration :started-at="r.startedAt" /></span>
          <button class="leaf-stop" :disabled="interrupting.has(r.convKey)" title="中断该 run（软中断）" @click.stop="doInterrupt(r.convKey)">
            <Icon name="stop" :size="10" />
          </button>
        </div>
      </div>

      <!-- 2b. 排队中（cr-1614：消息已投、run 未起——会话桶 queue 面；
           cr-1849：零条整节点隐藏） -->
      <template v-if="queued.length > 0">
      <div class="tree-node ui-row" @click="toggleNode('queued')">
        <span class="node-icon"><Icon :name="collapsed.has('queued') ? 'chevron-right' : 'chevron-down'" :size="14" /></span>
        <span class="node-icon kind-queued"><Icon name="clock" :size="14" /></span>
        <span class="node-name">排队中</span>
        <span v-if="queued.length > 0" class="ui-badge info node-badge">{{ queued.length }}</span>
      </div>
      <div v-if="!collapsed.has('queued')" class="node-children">
        <div v-for="q in queued" :key="q.convKey" class="tree-leaf jumpable ui-row"
          :title="`${sessionTitle(q)}\n${q.convKey}\n排队 ${q.count} 条（run 未起）· 点击进入会话`"
          @click="jumpTo(q)">
          <div class="leaf-avatar"><StarAvatar :src="memberAvatar(q.agentId)" :name="memberName(q.agentId)" :size="15" :color="colorOf(q.agentId)" fallback-icon="bot" /></div>
          <span class="leaf-name">{{ sessionTitle(q) }}</span>
          <span class="leaf-dur">{{ ageOf(q.since) }}</span>
          <span class="leaf-status st-queued">排队 {{ q.count }}</span>
        </div>
      </div>
      </template>

      <!-- 2c. 等人中（cr-1614：会话有未答复提问 / 审批——等人是会话的待办事实，
           不是 run 的状态；点击进会话回答。cr-1849：零条整节点隐藏） -->
      <template v-if="pending.length > 0">
      <div class="tree-node ui-row" @click="toggleNode('pending')">
        <span class="node-icon"><Icon :name="collapsed.has('pending') ? 'chevron-right' : 'chevron-down'" :size="14" /></span>
        <span class="node-icon kind-pending"><Icon name="help-circle" :size="14" /></span>
        <span class="node-name">等人中</span>
        <span v-if="pending.length > 0" class="ui-badge info node-badge">{{ pending.length }}</span>
      </div>
      <div v-if="!collapsed.has('pending')" class="node-children">
        <div v-for="p in pending" :key="p.convKey" class="tree-leaf jumpable ui-row"
          :title="`${sessionTitle(p)}\n${p.convKey}\n等待回答 ${p.count} 项（${p.kinds.map(kindWord).join(' / ')}）· 点击进入会话回答`"
          @click="jumpTo(p)">
          <div class="leaf-avatar"><StarAvatar :src="memberAvatar(p.agentId)" :name="memberName(p.agentId)" :size="15" :color="colorOf(p.agentId)" fallback-icon="bot" /></div>
          <span class="leaf-name">{{ sessionTitle(p) }}</span>
          <span class="leaf-dur">{{ ageOf(p.since) }}</span>
          <span class="leaf-status st-pending">等人 {{ p.count }}</span>
        </div>
      </div>
      </template>

      <!-- 3. 后台任务（bash 后台等；运行中 + 最近终态。cr-1849：零条整节点
           隐藏——本会话的常驻可见性由会话头任务 chip 承担，全局面只陈述
           跨会话 / 无会话归属的任务） -->
      <template v-if="bgRunning.length + bgSettledAll.length > 0">
      <div class="tree-node ui-row" @click="toggleNode('jobs')">
        <span class="node-icon"><Icon :name="collapsed.has('jobs') ? 'chevron-right' : 'chevron-down'" :size="14" /></span>
        <span class="node-icon kind-job"><Icon name="terminal" :size="14" /></span>
        <span class="node-name">后台任务</span>
        <span v-if="bgRunning.length > 0" class="ui-badge info node-badge">{{ bgRunning.length }}</span>
      </div>
      <div v-if="!collapsed.has('jobs')" class="node-children">
        <div v-for="j in bgRunning" :key="j.id" class="tree-leaf ui-row" :title="jobTitle(j)">
          <span class="leaf-icon" :class="statusClass(j.status)"><Icon :name="statusIcon(j.status)" :size="13" /></span>
          <span class="leaf-name">{{ j.label }}</span>
          <span class="leaf-dur"><RunDuration :started-at="j.startedAt" /></span>
          <button class="leaf-stop" :disabled="killingIds.has(j.id)" title="请求终止（settle 为 killed）" @click.stop="doKill(j.id)">
            <Icon name="stop" :size="10" />
          </button>
        </div>
        <div v-for="j in bgSettled" :key="j.id" class="tree-leaf ui-row" :title="jobTitle(j)">
          <span class="leaf-icon" :class="statusClass(j.status)"><Icon :name="statusIcon(j.status)" :size="13" /></span>
          <span class="leaf-name dim">{{ j.label }}</span>
          <span class="leaf-status" :class="statusClass(j.status)">{{ statusLabel(j.status) }}</span>
        </div>
      </div>
      <!-- 终态历史分页闸门（kit .ui-expand-more，cr-1850 并源）：追加一页；
           已展开超首批时钮前带「收起」 -->
      <div v-if="!collapsed.has('jobs') && bgSettledAll.length > SETTLED_PAGE" class="expand-row">
        <button v-if="bgPages > 1" class="ui-expand-collapse" type="button" title="收起终态历史（回到最近一页）" @click.stop="bgPages = 1">收起</button>
        <button v-if="bgSettled.length < bgSettledAll.length" class="ui-expand-more" type="button"
          :title="`再展开 ${Math.min(SETTLED_PAGE, bgSettledAll.length - bgSettled.length)} 条`"
          @click.stop="bgPages++">
          <span class="ui-expand-dots">···</span>
          <span>展开更多（{{ bgSettledAll.length - bgSettled.length }}）</span>
        </button>
      </div>
      </template>

      <!-- 4. 子Agent 调用（ctx.subagentBoard 域投影——持久化注册表主源：
           跨重启完整，subagents/updated 帧驱动刷新。运行中行 = displayStatus
           running（stop 按钮 + 实时时长）；其余按 updatedAt 取最近一段。
           行点击 → 主区子 Agent 会话只读视角。cr-1849：零条整节点隐藏——
           本会话的常驻可见性由会话头子Agent chip 承担，全局面只陈述跨会话 /
           跨重启 / 任务会话；按 kind 分组单段模板渲染） -->
      <template v-if="subRunning.length + subSettledAll.length > 0">
      <div class="tree-node ui-row" @click="toggleNode('subs')">
        <span class="node-icon"><Icon :name="collapsed.has('subs') ? 'chevron-right' : 'chevron-down'" :size="14" /></span>
        <span class="node-icon kind-sub"><Icon name="bot" :size="14" /></span>
        <span class="node-name">子Agent 调用</span>
        <span v-if="subRunning.length > 0" class="ui-badge info node-badge">{{ subRunning.length }}</span>
      </div>
      <div v-if="!collapsed.has('subs')" class="node-children">
        <!-- cr-1369 B5：按 kind 分组——子 Agent（我的下属）/ 任务会话（我派给既有
             端点的活）。仅两类并存时显示小标题（单类不额外缩进）。 -->
        <template v-for="g in subGroups" :key="g.key">
          <div v-if="subGroups.length > 1" class="tree-leaf stat dim-leaf group-label">{{ g.fallbackName }}</div>
          <div v-for="s in g.running" :key="s.subId" class="tree-leaf jumpable ui-row"
            :title="`${subTitle(s)}\n点击查看会话`"
            @click="openSubagent(s.subId, s.name, s.parentId)">
            <div class="leaf-avatar"><StarAvatar :src="memberAvatar(s.parentId ?? '')" :name="memberName(s.parentId ?? '')" :size="15" :color="colorOf(s.parentId ?? '')" fallback-icon="bot" :running="true" /></div>
            <span class="leaf-name">{{ s.name ?? g.fallbackName }}<span class="dim"> · {{ memberName(s.parentId ?? '') }}</span></span>
            <span class="leaf-dur">运行中</span>
            <button class="leaf-stop" :disabled="stoppingSubs.has(s.subId)" :title="g.stopTitle" @click.stop="doStopSub(s.subId)">
              <Icon name="stop" :size="10" />
            </button>
          </div>
          <div v-for="s in g.settled" :key="s.subId" class="tree-leaf jumpable ui-row"
            :title="`${subTitle(s)}\n点击查看会话`"
            @click="openSubagent(s.subId, s.name, s.parentId)">
            <div class="leaf-avatar"><StarAvatar :src="memberAvatar(s.parentId ?? '')" :name="memberName(s.parentId ?? '')" :size="15" :color="colorOf(s.parentId ?? '')" fallback-icon="bot" /></div>
            <span class="leaf-name dim">{{ s.name ?? g.fallbackName }}<span class="dim"> · {{ memberName(s.parentId ?? '') }}</span></span>
            <span class="leaf-status" :class="subStatusClass(subBadgeWord(s))">{{ subStatusLabel(subBadgeWord(s)) }}</span>
          </div>
        </template>
      </div>
      <!-- 终态历史分页闸门（与后台任务区同款） -->
      <div v-if="!collapsed.has('subs') && subSettledAll.length > SETTLED_PAGE" class="expand-row">
        <button v-if="subPages > 1" class="ui-expand-collapse" type="button" title="收起终态历史（回到最近一页）" @click.stop="subPages = 1">收起</button>
        <button v-if="subSettled.length < subSettledAll.length" class="ui-expand-more" type="button"
          :title="`再展开 ${Math.min(SETTLED_PAGE, subSettledAll.length - subSettled.length)} 条`"
          @click.stop="subPages++">
          <span class="ui-expand-dots">···</span>
          <span>展开更多（{{ subSettledAll.length - subSettled.length }}）</span>
        </button>
      </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例，cr-230 / cr-1735）：自身透明——底色归宿主 aux
   容器；右缘分界由布局骨架 ResizeHandle 细线担当。cr-1849：抽屉时代残留
   z-index / transform 过渡 / position 退役（样式块内无 transform 规则，
   全仓无其他选择器命中 .runs-panel） */
.runs-panel{flex:1;min-width:0;display:flex;flex-direction:column}

/* 1. 标题栏（aux 选区面板工具条形态：内边距 10/14/6、标签 12px·600·字距
   0.5·text-3——TimersPanel 同款；右内边距 10 = 滚动区内边距 4 + 行内边距
   8 → 行尾 IconAction 与条目徽章右缘对齐） */
.panel-toolbar{display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);padding:10px 10px 6px 14px;flex-shrink:0}
.toolbar-label{font-size:var(--fs-sm);font-weight:600;letter-spacing:.5px;color:var(--text-3);user-select:none}
/* 矩阵快照入口打开态（IconAction 宿主态——FileEditsPanel 换行钮 on 同配方） */
.panel-toolbar :deep(.ui-icon-action.on){color:var(--primary);background:var(--primary-light)}
.load-error{padding:var(--space-1) var(--space-3) var(--space-2);font-size:var(--fs-xs);color:var(--err);flex-shrink:0}

/* 树滚动区（对齐 SessionList 的 tree-scroll）；滚动条隐藏走 kit .sb-hide（cr-1773） */
.tree-scroll{flex:1;min-height:0;overflow-y:auto;padding:var(--space-1)}

/* 树节点（cr-127）：行语言归 L0 .ui-row——hover 只亮底（无边框、无微影）；
   本地只留几何与文字修饰（30px 行高 / 内距 / 6px 间距） */
.tree-node{height:30px;padding:0 var(--space-2);margin-bottom:var(--space-1);gap:6px;color:var(--text-2);font-size:var(--fs-md);cursor:pointer;user-select:none}
.node-icon{display:flex;align-items:center;justify-content:center;color:var(--text-3);flex-shrink:0}
/* 节点分类色（cr-1849 中性化，对齐全站「中性底 + 语义色点缀」）：只有两个
   语义位着色——运行中 = 主色（与 kit StatusDot running / 运行光环同轴）、
   等人中 = 警示档（需人回应，与 gated 开关同语义）；排队中 / 后台任务 /
   子Agent 的分类不承载状态语义，归 text-3（原五色分类板退役） */
.node-icon.kind-running{color:var(--primary)}
.node-icon.kind-pending{color:var(--warn-status)}
.node-name{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-1);line-height:20px}
/* 计数徽章（运行中数）：形态归 L0 .ui-badge info（cr-127；原自建红底胶囊退役——
   计数非错误态，红只留给阻断/错误）；本地只留行尾不收缩 + 等宽数字 */
.node-badge{flex-shrink:0;font-variant-numeric:tabular-nums}

/* 叶节点（对齐 SessionList 的 list-item：30px + 缩进；行语言归 .ui-row，cr-127） */
.node-children .tree-leaf{height:30px;padding:0 var(--space-2) 0 28px;margin-bottom:var(--space-1);gap:var(--space-2);cursor:default}
.node-children .tree-leaf.jumpable{cursor:pointer}
.leaf-icon{display:flex;align-items:center;justify-content:center;color:var(--text-3);flex-shrink:0}
.leaf-name{flex:1;min-width:0;font-size:var(--fs-md);font-weight:500;line-height:20px;color:var(--text-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.leaf-avatar{position:relative;flex-shrink:0}
.leaf-dur{font-size:var(--fs-xs);font-weight:600;color:var(--text-1);font-variant-numeric:tabular-nums;flex-shrink:0}
.dim-leaf{color:var(--text-3);font-size:var(--fs-sm)}
/* 子Agent 分组小标题（两类并存时）：弱化标签、不占行高交互 */
.group-label{height:22px;font-size:var(--fs-xs);font-weight:600;letter-spacing:.5px}
.dim{color:var(--text-3)}

/* 状态位取色（cr-1849 按 kit 三档口径归位）：图标 → 状态档（*-status，
   3.0 线）；状态小字 → 墨色档（--ok/--warn/--err，4.5 线——原小字取状态档
   在亮色底仅 3.16:1）。词表与 ac-client-ui-jobs 共享（st-<status> /
   st-<displayStatus>） */
.leaf-icon.st-running{color:var(--primary)}
.leaf-icon.st-completed{color:var(--ok-status)}
.leaf-icon.st-failed{color:var(--err-status)}
.leaf-icon.st-stopping,.leaf-icon.st-killed{color:var(--text-3)}
.leaf-status{font-size:var(--fs-xs);font-weight:600;flex-shrink:0}
.st-completed,.st-done{color:var(--ok)}
.st-failed,.st-error{color:var(--err)}
.st-timeout{color:var(--warn)}
.st-running{color:var(--warn)}
.st-stopping,.st-killed,.st-stopped,.st-idle{color:var(--text-3)}
/* 排队中 / 等人中（cr-1614）：排队 = 中性等待；等人 = 需人回应（墨色档） */
.st-queued{color:var(--text-3)}
.st-pending{color:var(--warn)}
.st-deleted{color:var(--text-3);text-decoration:line-through}

/* 终态历史分页闸门：钮形态归 kit .ui-expand-more / .ui-expand-collapse
   （cr-1850 与 SessionList 并源）；本地只留容器几何——与叶行同缩进（28px） */
.expand-row{display:flex;align-items:center;gap:var(--space-2);height:24px;margin:0 var(--space-1) var(--space-1);padding:0 var(--space-2) 0 28px}
.expand-row .ui-expand-more{--expand-more-px:0}

/* 中断按钮：hover 浮现（20px 视觉；命中区由行高 30 承担） */
.leaf-stop{display:flex;align-items:center;justify-content:center;width:20px;height:20px;border:none;border-radius:var(--r-sm);background:none;color:var(--err);cursor:pointer;flex-shrink:0;opacity:0;transition:opacity calc(var(--dur-fast) * var(--motion-scale)) var(--ease-out)}
.tree-leaf:hover .leaf-stop{opacity:1}
.leaf-stop:hover:not(:disabled){background:rgba(var(--err-rgb), 0.1)}
.leaf-stop:disabled{opacity:.4;cursor:wait}
</style>
