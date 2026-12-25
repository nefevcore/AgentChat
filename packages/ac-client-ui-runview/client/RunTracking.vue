// AgentChat — 矩阵快照（主区视图：由右侧栏「运行跟踪」面板标题栏的「矩阵快照」入口打开）
//
// 头部：标题 + 日期范围筛选 + 图例（少 ■■■■■■ 多）+ 快照时间。矩阵：
//   · 轴集合（cr-2025 列轴加群）：行轴 = Agent 清单 ∪ user（2026-09-21 收窄——真实会话端点）；
//     列轴 = 行轴 ∪ 在册群——群只有列（群无自有账本），格 (成员, 群) = 该成员在群内的私有流
//     账本；在册群全体占列（轴不随数据闪）；轴标签用头像，群列 = users 群标识；
//   · 会话有方向（cr-1854 双账本）：格 (行=R, 列=C) = R 域账本中的 R~C 会话——入站 / 自著 /
//     轨迹 / 压缩史两端各记各的，上下三角不再对称（cr-1852 对称同色态随之退役）；自会话落
//     对角线；两端账本格都指向同一会话（点击同归）；
//   · 着色（量度二选一，cr-1855）：消息量 = 选中日期范围内的消息量做对数归一化 5 档；上下文 =
//     行端点账本的活跃代上下文估算 / 持有人 Agent 的归档预算上限，固定阈值 5 档（10 / 30 / 50 /
//     75%——占比有绝对语义，顶档即 TokenGauge high 档；user 镜像账本无 LLM 上下文留空）。
//     主色 α 五档递进（与 Token 用量热力图 cr-1575 同一色阶——tint 档位亮色前三档不可辨）；
//     运行态展示已退役（2026-09-18 简化）：矩阵只认落盘快照——正在发生的运行看运行面板；
//   · hover：十字聚焦分级 —— hover 格细主色描边，十字行列次高亮，其余区域置灰；tooltip
//     跟随鼠标（两端点 / 范围内与总量 / 活跃时间）；
//   · 点击格子 → 主区切到该会话（显式导航互斥：进入即收矩阵）：viewer 参与的 pair → 直接
//     对话（显式加载 direct 历史，修复从矩阵进入时空白会话的 bug）；群格 → 进群（群服务
//     selectGroup，RunTrackingPanel 跳转同款仪式）；其余 → ConversationView readonly 形态
//     （会话对只读视角：双方左气泡，视角由矩阵快照入口拥有）。

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import {
  Avatar, Icon, Segmented, Tooltip, hostZIndex, formatFileSize, formatRelativeTime,
} from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useChatStore, VIEWER_ID, traceSwitch, fmtTokenCount } from 'ac-client-ui-conversation/client/api';
import type { RunsSnapshot, RunsMember, RunsLedger, WindowCounts } from './index.ts';

const roster = useRosterCore();
const groupSvc = useClientContext()?.groups; // 群服务面：群格进群（selectGroup / 清单未载 init，cr-2025）+ 进 1v1 前 deselectGroup
const singlesBoard = useClientContext()?.singleBoard;
const ui = useUiStore();
// runview 域投影（M27 S2）：跨域消费走客户端服务面（ctx.runs）——
// 域件未装载/已摘除 → undefined → 空态渲染（可摘除性，D19）
const runSvc = useClientContext()?.runs;
const chatStore = useChatStore();

const snapshot = computed<RunsSnapshot | null>(() => runSvc?.snapshot.value ?? null);
const loading = computed(() => runSvc?.loading.value ?? false);

onMounted(() => { runSvc?.ensurePolling(); roster.requestAgents(); });

// ============================================================
// 日期范围筛选（浓度 = 范围内消息量对数归一化）
// ============================================================

type RangeId = keyof WindowCounts | 'all';
const ranges: Array<{ id: RangeId; label: string }> = [
  { id: 'h1', label: '1h' },
  { id: 'd1', label: '1天' },
  { id: 'd3', label: '3天' },
  { id: 'd7', label: '1周' },
  { id: 'd30', label: '1月' },
  { id: 'all', label: '全部' },
];
const range = ref<RangeId>('d7');
const rangeLabel = computed(() => ranges.find(r => r.id === range.value)?.label ?? '');

/** 快照是否携带窗口计数（索引未入账 / 行摘除无 windows 字段 → 浓度回退按总量，矩阵不至全白） */
const hasWindows = computed(() => (snapshot.value?.ledgers ?? []).some(l => l.windows));

/** 旧后端（无 windows）→ 强制「全部」并禁用范围按钮（避免显示与数据不符的活跃范围） */
watch(hasWindows, (ok) => { if (!ok) range.value = 'all'; }, { immediate: true });

// ============================================================
// 量度（cr-1855）：消息量（范围内发言，对数归一化）| 上下文（活跃代估算 / 归档预算上限）。
// 上下文用固定阈值而非对数刻度：占比有绝对语义（顶档 75% = TokenGauge high 档），对数刻度
// 会把 50%+ 全压进顶档且图例区间不可读。上下文无窗口维度 → 范围筛选只属消息量。
// ============================================================
type MetricId = 'volume' | 'context';
const METRICS: Array<{ id: MetricId; label: string; tip: string }> = [
  { id: 'volume', label: '消息量', tip: '浓度 = 选中范围内的发言量（对数归一化）' },
  { id: 'context', label: '上下文', tip: '浓度 = 行端点账本的活跃代上下文估算 / 持有人 Agent 的归档预算上限（估算不含系统提示词与工具定义固定开销；user 镜像账本无 LLM 上下文，留空）' },
];
/** 上下文占比分档上限（c1…c4；超过末档 = c5） */
const CTX_TIERS = [0.10, 0.30, 0.50, 0.75];
const metric = ref<MetricId>('volume');
/** 宿主是否附上下文分母（索引行摘除 / 旧宿主 → 量度项禁用并回消息量） */
const hasContext = computed(() => (snapshot.value?.ledgers ?? []).some(l => l.maxContextTokens !== undefined));
watch(hasContext, (ok) => { if (!ok) metric.value = 'volume'; }, { immediate: true });
const metricTip = computed(() => (hasContext.value
  ? (METRICS.find(m => m.id === metric.value)?.tip ?? '')
  : '会话索引未提供上下文数据（索引行摘除 / 旧宿主）—— 上下文热力不可用'));

/** 会话在选中范围内的消息量（旧后端缺窗口数据时回退总量，保持色阶可比） */
function windowValue(s: { messageCount: number; windows?: WindowCounts }): number {
  if (range.value === 'all') return s.messageCount;
  if (!s.windows) return s.messageCount;
  return s.windows[range.value];
}

/**
 * 浓度上限（固定值，按范围直觉标定）：v 封顶后 log(1+v)/log(1+CAP) 归一。
 * 固定上限的好处：① 图例区间确定（不随数据重算）；② 上限不依赖快照 →
 * 轮询时浓度分档稳定，不触发全矩阵重着色；③ 极值热点不再"吃掉"色阶。
 * 超过上限一律最深档（活跃度已饱和，精确数值看 tooltip）。
 */
const RANGE_CAP: Record<RangeId, number> = { h1: 30, d1: 100, d3: 300, d7: 600, d30: 1500, all: 3000 };

// 轴序：agent 前、user(virtual) 殿后（行轴 = 投影 members 只产此二形态）；group 只在列轴殿后
const KIND_RANK: Record<RunsMember['kind'], number> = { agent: 0, virtual: 1, group: 2 };

/** 轴成员排序：按类别分组 + 组内 id 字典序（与目录扫描/名册返回序
 *  无关——两轴同源同序，行列对角线稳定） */
const sortAxis = (ms: RunsMember[]): RunsMember[] =>
  [...ms].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.id.localeCompare(b.id, undefined, { numeric: true }));

/** 行轴 = Agent 端点（含 user）；列轴 = 行轴 ∪ 在册群（cr-2025：群只有列——群无自有账本，
 *  格 (成员, 群) = 成员在群内的私有流账本；群排末、按 id 稳定排序，前段与行轴逐位相同） */
const rowAxis = computed<RunsMember[]>(() => sortAxis(snapshot.value?.members ?? []));
const colAxis = computed<RunsMember[]>(() => [...rowAxis.value, ...sortAxis(snapshot.value?.groups ?? [])]);

interface MatrixCell {
  row: RunsMember;
  col: RunsMember;
  /** 行端点账本（cr-1854：格 = 该账本中对列端点的会话统计） */
  ledger: RunsLedger;
  /** 总消息数（tooltip 展示） */
  messageCount: number;
  lastActivity: number;
  /** 选中日期范围内的消息量（消息量浓度数据源；0 = 范围内无活动） */
  value: number;
  /** 上下文占比 = contextTokens / maxContextTokens（cr-1855；缺省 = 无 LLM 上下文 / 未入账） */
  contextRatio?: number;
}

/** 账本行索引：列类别 + owner|peer 有向键——(R,C) 与 (C,R) 各取各的账本。列类别必须入键
 *  （cr-2025）：Agent id 创建闸不拒 g- 前缀（ac-agents-core write.ts 只拒 ~ / 端点保留字 /
 *  预设词形），群 g-x 与同名 Agent 可共存——pair 账本 (a, g-x) 与群成员流账本 (a, g-x)
 *  同 owner|peer 会撞键；账本行 key 前缀（chat~ / group~）即列类别 */
function cellKey(owner: string, peer: string, group: boolean): string { return (group ? 'g|' : 'p|') + owner + '|' + peer; }

const ledgerMap = computed(() => {
  const m = new Map<string, RunsLedger>();
  for (const l of snapshot.value?.ledgers ?? []) m.set(cellKey(l.owner, l.peer, l.key.startsWith('group~')), l);
  return m;
});

function cellOf(row: RunsMember, col: RunsMember): MatrixCell | null {
  const ledger = ledgerMap.value.get(cellKey(row.id, col.id, col.kind === 'group'));
  if (!ledger) return null;
  return {
    row, col, ledger,
    messageCount: ledger.messageCount,
    lastActivity: ledger.lastActivity,
    value: windowValue(ledger),
    ...(ledger.maxContextTokens !== undefined && ledger.contextTokens !== undefined
      ? { contextRatio: ledger.contextTokens / ledger.maxContextTokens }
      : {}),
  };
}

interface CellView { col: RunsMember; cell: MatrixCell | null; diag: boolean; j: number }
interface RowView { row: RunsMember; i: number; cells: CellView[] }

const matrixRows = computed<RowView[]>(() => rowAxis.value.map((row, i) => ({
  row,
  i,
  // 有向落格：(i,j) = 行端点账本、(j,i) = 列端点账本——同一会话两份账本，色阶可不同；
  // diag 按 j === i：列轴前段与行轴逐位相同，群列永不落对角线
  cells: colAxis.value.map((col, j): CellView => ({ col, cell: cellOf(row, col), diag: j === i, j })),
})));

/**
 * 浓度分档：消息量 = 范围内 v 封顶 CAP 后 log(1+v)/log(1+CAP) 归一 5 档（v=0 无色）；
 * 上下文（cr-1855）= 占比按固定阈值 5 档（≤10 / 30 / 50 / 75%，超 = 顶档；无占比或 0 无色）。
 */
function densityClass(cell: MatrixCell | null): string {
  if (!cell) return 'heat-none';
  if (metric.value === 'context') {
    const r = cell.contextRatio;
    if (r === undefined || r <= 0) return 'heat-none';
    const i = CTX_TIERS.findIndex((t) => r <= t);
    return i < 0 ? 'c5' : 'c' + (i + 1);
  }
  const v = cell.value;
  if (v > 0) {
    const c = RANGE_CAP[range.value];
    const t = Math.log(1 + Math.min(v, c)) / Math.log(1 + c); // ∈ (0,1]
    if (t <= 0.2) return 'c1';
    if (t <= 0.4) return 'c2';
    if (t <= 0.6) return 'c3';
    if (t <= 0.8) return 'c4';
    return 'c5';
  }
  return 'heat-none';
}

/** 档位阈值（由固定 CAP 反解 v = (1+CAP)^t − 1 取整；仅依赖 range → 切范围才算） */
const thresholds = computed(() => {
  const c = RANGE_CAP[range.value];
  const L = Math.log(1 + c);
  const edge = (t: number) => Math.floor(Math.exp(t * L) - 1);
  return { t1: edge(0.2), t2: edge(0.4), t3: edge(0.6), t4: edge(0.8) };
});

/** 浓度口径短语：范围档「1周内消息量」/ 全部档「总消息量」 */
const scopeLabel = computed(() => (range.value === 'all' ? '总消息量' : `${rangeLabel.value}内消息量`));

/** 图例区间文案：消息量 = 固定上限下的确定区间（如"≤5 · 6–21 · 22–78 · 79–289 · 290+ 条"）；
 *  上下文 = 固定阈值档 */
const legendTip = computed(() => {
  if (metric.value === 'context') return '上下文占用（活跃代估算 / 归档预算上限）：≤10% · 10–30% · 30–50% · 50–75% · ≥75%';
  const th = thresholds.value;
  return `${scopeLabel.value}（对数刻度，上限 ${RANGE_CAP[range.value]} 条封顶）：`
    + `≤${th.t1} · ${th.t1 + 1}–${th.t2} · ${th.t2 + 1}–${th.t3} · ${th.t3 + 1}–${th.t4} · ${th.t4 + 1}+ 条`;
});

/** 范围筛选说明（窗口计数缺席 = 会话索引未入账 / session-index 行摘除——如实提示回退口径） */
const rangeTip = computed(() => (hasWindows.value
  ? `浓度 = ${scopeLabel.value}（对数归一化）`
  : '会话索引未提供时间窗口数据（未入账 / 索引行摘除）—— 当前按总消息量着色，范围筛选不可用'));


// ── 轴头像（名册头像通道；无图走 Avatar 首字回退）──
function memberAvatar(m: RunsMember): string | null {
  return roster.getAgentAvatar(m.id);
}

// ── hover 十字高亮 + tooltip ──
// hover 只存格子身份（ri/ci，仅进出格子时变化）；tooltip 坐标独立 ref——
// 此前每次 mousemove 都替换 hover 对象引用 → 单组件渲染作用域内全部
// 绑定（含 N² 格子的 inCross class、色带、表头高亮）每帧全量重算重 patch。
const hover = ref<{ ri: number; ci: number } | null>(null);
const tipPos = ref({ x: 0, y: 0 });
const gridEl = ref<HTMLElement>();
/** tooltip 层序：进入格子时按宿主层算一次（float.ts hostZIndex——扫祖先链，不随 mousemove 重算） */
const tipZ = ref(1100);

function onCellEnter(mr: RowView, v: CellView, e: MouseEvent) {
  hover.value = { ri: mr.i, ci: v.j };
  tipPos.value = { x: e.clientX, y: e.clientY };
  tipZ.value = hostZIndex(gridEl.value);
}
/** tooltip 跟随鼠标：rAF 合并高频 mousemove（只写 tipPos，不触碰 hover） */
let moveRaf = 0;
function onCellMove(e: MouseEvent) {
  if (moveRaf) return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    tipPos.value = { x: e.clientX, y: e.clientY };
  });
}
function clearHover() {
  if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
  hover.value = null;
}

function inCross(mr: RowView, v: CellView): boolean {
  return !!hover.value && (hover.value.ri === mr.i || hover.value.ci === v.j);
}
function headActive(kind: 'row' | 'col', idx: number): boolean {
  return !!hover.value && (kind === 'row' ? hover.value.ri === idx : hover.value.ci === idx);
}

/**
 * 十字底色带几何（整行/整列铺色方案）：
 * matrix-grid 为 CSS grid：`190px repeat(N, var(--cell))` 列 × `var(--cell) repeat(N, var(--cell))` 行
 * （列头轨高 = 格高），gap 5px。注意 gap 同样存在于表头轨道与首个格子轨道之间：
 *   格子行 i 顶边 = headH + gap + i×(cell+gap)；色带高 = cell + 2×gap（两侧各溢出一个 gap 填满空隙）
 *   → 色带 top = headH + i×(cell+gap)（恰好居中盖住本行及其上下 gap）
 * 两层绝对定位色带（横 = hover 行、纵 = hover 列）铺在格子图层之下（z-index:0，
 * 格子自身 background 不透明覆盖其上 → 浓度色不受影响）；色带只透出在格子间的 gap，
 * 十字上的无数据格（heat-none）由 .hl 规则同色点亮——十字以"底色通道"呈现。
 * 常量与样式块 mirroring：改 --cell / 列头高 / 行头宽须同步此处。
 */
const CROSS = { headW: 190, headH: 40, cell: 40, gap: 5 };
const track = computed(() => {
  const h = hover.value;
  if (!h) return null;
  const band = CROSS.cell + 2 * CROSS.gap; // 色带 = 格子 + 两侧各一个 gap（盖住格间空隙）
  return {
    // 横带（行）：top = 列头高 + 行序 × (格+gap)；left 0 → 铺满整行（含行头下方）
    row: { top: CROSS.headH + h.ri * (CROSS.cell + CROSS.gap), height: band },
    // 纵带（列）：left = 行头宽 + 列序 × (格+gap)；top 0 → 铺满整列（含列头右侧）
    col: { left: CROSS.headW + h.ci * (CROSS.cell + CROSS.gap), width: band },
  };
});

/** tooltip 数据（hover 格子） */
const tip = computed(() => {
  const h = hover.value;
  if (!h) return null;
  const mr = matrixRows.value.at(h.ri);
  const v = mr?.cells.at(h.ci);
  if (!mr || !v) return null;
  return { mr, v };
});

const tipStyle = computed(() => {
  const { x: px, y: py } = tipPos.value;
  if (!hover.value) return {};
  const W = 270;
  const x = Math.min(px + 16, window.innerWidth - W - 8);
  const y = Math.min(py + 16, window.innerHeight - 250);
  return {
    left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px`, width: `${W}px`, zIndex: tipZ.value,
  };
});

// ── 点击格子 → 主区切到该会话（两端账本格指向同一会话；群格进群）──
function openCell(mr: RowView, v: CellView) {
  if (!v.cell) return;
  const { row, col } = v.cell;

  // 群格 → 进群（RunTrackingPanel.jumpTo 群分支同款仪式）：清 Agent / 独立会话选中；
  // 群清单未载该群则先拉（init 幂等——已初始化只刷列表，选中不等拉取）；进入即收矩阵
  if (col.kind === 'group') {
    traceSwitch('click-matrix', 'group:' + col.id);
    roster.activeAgentId.value = '';
    singlesBoard?.deselectSingle();
    if (!groupSvc?.groups.value.some(g => g.group_id === col.id)) groupSvc?.init();
    groupSvc?.selectGroup(col.id);
    ui.exitOverlays();
    return;
  }

  // viewer 参与的 pair → 直接对话（右气泡 = 用户侧）。
  // 矩阵入口没有经过列表中转，必须显式加载 direct 历史 + 订阅流式
  // （此前只切 activeAgentId 不加载历史 → 进入空白会话的 bug）
  const viewer = VIEWER_ID.value;
  if (row.id === viewer || col.id === viewer) {
    const other = row.id === viewer ? col.id : row.id;
    traceSwitch('click-matrix', other);
    groupSvc?.deselectGroup();
    singlesBoard?.deselectSingle();
    if (roster.activeAgentId.value !== other) roster.selectAgent(other); // selectAgent 是 toggle，同 id 不重复调
    chatStore.loadHistory(viewer, other);
    const a = roster.agents.value.find(x => x.id === other);
    if (a?.hasActiveSession) chatStore.subscribeAgent(other);
    ui.exitOverlays();
    return;
  }

  // 其余（Agent↔Agent / 自会话）→ pair 只读视角（双方左气泡）。
  // openPairView 单点互斥：进入即收矩阵（显式导航，无返回联动）
  ui.openPairView(row.id, col.id);
}

// ── 格式化 ──
function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

const snapshotAt = computed(() => (snapshot.value ? new Date(snapshot.value.generatedAt).getTime() : 0));
const loadError = computed(() => runSvc?.loadError.value ?? '');
</script>

<template>
  <div class="run-page">
    <!-- 头部：标题 + 量度 + 范围筛选 + 图例 + 快照时间（图例住头部：成员多时矩阵高出视口，
         置于矩阵下方的图例永远在折叠线下不可见） -->
    <div class="page-header">
      <span class="page-title">矩阵快照</span>
      <span class="page-sub">格 = 行端点账本 · 上下不对称</span>
      <!-- 量度（cr-1855）：同一矩阵换着色口径；上下文无窗口维度 → 范围筛选只属消息量 -->
      <Tooltip :text="metricTip" placement="bottom">
        <Segmented
          :items="METRICS.map(m => ({ id: m.id, label: m.label, disabled: m.id === 'context' && !hasContext }))"
          :model-value="metric"
          @update:model-value="metric = $event as MetricId"
        />
      </Tooltip>
      <Tooltip v-if="metric === 'volume'" :text="rangeTip" placement="bottom">
        <Segmented
          :items="ranges.map(r => ({ id: r.id, label: r.label, disabled: !hasWindows && r.id !== 'all' }))"
          :model-value="range"
          @update:model-value="range = $event as RangeId"
        />
      </Tooltip>
      <div class="header-side">
        <Tooltip :text="legendTip" placement="bottom">
          <span class="legend">
            <span>少</span>
            <i v-for="k in 5" :key="k" class="swatch" :class="'c' + k"></i>
            <span>多</span>
          </span>
        </Tooltip>
        <Tooltip v-if="snapshot" :text="`快照生成于 ${snapshot.generatedAt}`" placement="bottom">
          <span class="snap-time" :class="{ loading }">快照 {{ fmtClock(snapshotAt) }}</span>
        </Tooltip>
      </div>
    </div>
    <div v-if="loadError" class="load-error">快照拉取失败：{{ loadError }}</div>

    <!-- ═══ 矩阵（居中；纯快照着色——运行态看运行面板）═══ -->
    <div class="tab-body">
      <div class="matrix-scroll">
        <div class="matrix-wrap" @mouseleave="clearHover" @mousemove="onCellMove">
          <div v-if="rowAxis.length === 0" class="empty">暂无成员{{ snapshot ? '' : '（加载中…）' }}</div>
          <div
            v-else
            ref="gridEl"
            class="matrix-grid"
            :class="{ 'cross-active': !!hover }"
            :style="{ gridTemplateColumns: `${CROSS.headW}px repeat(${colAxis.length}, var(--cell))` }"
          >
            <!-- 十字底色带（整行/整列铺色，画在格子图层之下：格子底色不透明，色带只透出在 gap；
                 十字上的无数据格由 .hl 同色点亮补回通道 —— 高亮不触碰浓度色；绝对定位不占 grid 单元） -->
            <div v-if="track" class="cross-track cross-row" :style="{ top: `${track.row.top}px`, height: `${track.row.height}px` }"></div>
            <div v-if="track" class="cross-track cross-col" :style="{ left: `${track.col.left}px`, width: `${track.col.width}px` }"></div>
            <!-- 列轴群段分隔线（cr-2025）：末 Agent 列与首个群列之间 gap 中央的一道竖线。坐标与 CROSS
                 色带同一系：末 Agent 格右缘 = headW + n×(cell+gap)（格 k 左缘 = headW + gap + k×(cell+gap)），
                 gap 宽 gap → 线落右缘 + floor(gap/2)；负向取值会落进末 Agent 格内被格子盖住 -->
            <div
              v-if="colAxis.length > rowAxis.length"
              class="col-sep"
              :style="{ left: `${CROSS.headW + rowAxis.length * (CROSS.cell + CROSS.gap) + Math.floor(CROSS.gap / 2)}px` }"
            ></div>
            <!-- 角 + 列头（头像，sticky 顶；hover 十字高亮；列轴末段 = 群：users 群标识 + 成员数 title） -->
            <div class="corner"></div>
            <div
              v-for="(m, j) in colAxis" :key="'c-' + m.kind + '-' + m.id"
              class="col-head" :class="{ hl: headActive('col', j) }"
              :title="m.kind === 'group' ? `${m.name}（群 · ${m.memberCount ?? 0} 人）` : `${m.name}（${m.id}）`"
            >
              <Avatar :src="memberAvatar(m)" :name="m.name" :size="26" :fallback-icon="m.kind === 'group' ? 'users' : undefined" />
            </div>
            <!-- 行头（头像 + 名称，sticky 左）+ 格子（有账本即可交互，两端账本格同归一会话） -->
            <template v-for="mr in matrixRows" :key="'r-' + mr.row.id">
              <div class="row-head" :class="{ hl: headActive('row', mr.i) }" :title="`${mr.row.name}（${mr.row.id}）`">
                <Avatar :src="memberAvatar(mr.row)" :name="mr.row.name" :size="26" />
                <span class="row-head-name">{{ mr.row.name }}</span>
              </div>
              <div
                v-for="v in mr.cells" :key="`cell-${mr.row.id}-${v.col.kind}-${v.col.id}`"
                class="cell"
                :class="[densityClass(v.cell), { diag: v.diag, hl: inCross(mr, v), 'has-data': !!v.cell }]"
                @mouseenter="onCellEnter(mr, v, $event)"
                @click="openCell(mr, v)"
              ></div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- hover tooltip（跟随鼠标，十字定位） -->
    <Teleport to="body">
      <div v-if="tip" class="mx-tip" :style="tipStyle">
        <div class="tip-head">
          <Avatar :src="memberAvatar(tip.mr.row)" :name="tip.mr.row.name" :size="22" />
          <span class="tip-name">{{ tip.mr.row.name }}</span>
          <!-- 群格（cr-2025）：行 = 成员 × 列 = 群——「群」徽章标明列端点是群而非 Agent -->
          <template v-if="tip.v.col.kind === 'group'">
            <span class="tip-x"><Icon name="x" :size="9" /></span>
            <Avatar :name="tip.v.col.name" :size="22" fallback-icon="users" />
            <span class="tip-name">{{ tip.v.col.name }}</span>
            <span class="ui-badge info">群</span>
          </template>
          <template v-else-if="!tip.v.diag">
            <span class="tip-x"><Icon name="x" :size="9" /></span>
            <Avatar :src="memberAvatar(tip.v.col)" :name="tip.v.col.name" :size="22" />
            <span class="tip-name">{{ tip.v.col.name }}</span>
          </template>
          <span v-else class="ui-badge dim">自会话</span>
        </div>
        <template v-if="tip.v.cell">
          <div class="tip-row">
            <span class="tip-k">账本</span>
            <span class="tip-v">
              <template v-if="tip.v.col.kind === 'group'">{{ tip.mr.row.name }} 在群 {{ tip.v.col.name }} 的成员流（行 = 账本持有人）</template>
              <template v-else>{{ tip.mr.row.name }} 的账本（行 = 账本持有人）</template>
            </span>
          </div>
          <div v-if="tip.v.cell.messageCount > 0" class="tip-row">
            <span class="tip-k">消息</span>
            <span class="tip-v"><template v-if="range !== 'all'">{{ rangeLabel }}内 {{ tip.v.cell.value }} 条 · </template>共 {{ tip.v.cell.messageCount }} 条 · {{ formatFileSize(tip.v.cell.ledger.bytes) }}</span>
          </div>
          <div v-if="metric === 'context'" class="tip-row">
            <span class="tip-k">上下文</span>
            <span class="tip-v">
              <template v-if="tip.v.cell.contextRatio !== undefined">{{ fmtTokenCount(tip.v.cell.ledger.contextTokens ?? 0) }} / {{ fmtTokenCount(tip.v.cell.ledger.maxContextTokens ?? 0) }} · {{ Math.round(tip.v.cell.contextRatio * 100) }}%（估算，不含系统提示与工具定义）</template>
              <template v-else-if="tip.v.cell.ledger.maxContextTokens === undefined">镜像账本，无 LLM 上下文</template>
              <template v-else>索引未入账</template>
            </span>
          </div>
          <div v-if="tip.v.cell.lastActivity > 0" class="tip-row">
            <span class="tip-k">活跃</span><span class="tip-v">{{ formatRelativeTime(tip.v.cell.lastActivity) }}</span>
          </div>

        </template>
        <div v-else class="tip-empty">无会话记录</div>
        <div v-if="tip.v.cell" class="tip-foot">{{ tip.v.col.kind === 'group' ? '点击进入群聊' : '点击进入会话' }}</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.run-page{flex:1;min-width:0;height:100%;display:flex;flex-direction:column;background:var(--bg-base);overflow:hidden;position:relative}

/* ── 头部：标题 + 范围筛选 + 图例 + 快照时间（头高 / 横内边距对齐会话头 ConversationHeader） ── */
.page-header{display:flex;align-items:center;gap:var(--space-4);height:var(--layout-header-height,48px);padding:0 var(--space-4);border-bottom:1px solid var(--line);flex-shrink:0}
.page-title{font-size:var(--fs-lg);font-weight:600;color:var(--text-1);white-space:nowrap;flex-shrink:0}
/* 方向说明（cr-1854 双账本）：紧随标题的轻说明——格子统计取自行端点账本。主区窄
 * （右栏展开）时由它吸收收缩（省略号），标题 / 范围分段器 / 图例不折行 */
.page-header > :not(.page-sub){flex-shrink:0}
.page-sub{font-size:var(--fs-xs);color:var(--text-3);white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}


/* 范围分段器 / 图例 / 快照时间三处轻提示走 kit Segmented / Tooltip（原生 title 退役） */
.header-side{margin-left:auto;display:flex;align-items:center;gap:var(--space-3)}
.snap-time{font-size:var(--fs-xs);color:var(--text-3);font-variant-numeric:tabular-nums}
.snap-time.loading{opacity:.45}
.load-error{padding:var(--space-2) var(--space-4);font-size:var(--fs-sm);color:var(--err);background:rgba(var(--err-rgb), 0.08);flex-shrink:0}

/* ── 图例：五档色带紧排成渐变条（少 → 多），区间文案在 Tooltip ── */
.legend{display:inline-flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);color:var(--text-3)}
.swatch{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:-5px}
.swatch:last-of-type{margin-right:0;border-radius:3px 4px 4px 3px}

.tab-body{flex:1;min-height:0;display:flex;flex-direction:column}

/* ── 矩阵（居中）── */
.matrix-scroll{flex:1;min-height:0;overflow:auto;display:flex}
.matrix-wrap{margin:auto;padding:var(--space-5) var(--space-6)}
.matrix-grid{--cell:40px;display:grid;gap:5px;position:relative}

/* 十字底色带：整行/整列铺色（hover 高亮的载体），铺在格子图层之下 ——
 * 只在 gap 上可见（格子底色不透明覆盖其上），十字以"底色通道"呈现。 */
.cross-track{position:absolute;z-index:0;pointer-events:none;border-radius:var(--r-md);background:var(--primary-light)}
.cross-row{left:0;right:0}
.cross-col{top:0;bottom:0}
.matrix-grid > .cell{z-index:1}
/* 列轴群段分隔线（cr-2025）：1px 竖线落在 Agent 列与首个群列之间的 gap 内，不占 grid 单元、
 * 不压格子；top/bottom 铺满整列（含列头），画在色带图层之上（DOM 序在后） */
.col-sep{position:absolute;top:0;bottom:0;width:1px;background:var(--line-strong);z-index:0;pointer-events:none}

.corner{position:sticky;top:0;left:0;z-index:5;background:var(--bg-base)}

/* 列头（sticky 顶）/ 行头（sticky 左）：头像 + 名称，底色 = 页面底（盖住底下的色带）；十字高亮 */
.col-head,.row-head{position:sticky;background:var(--bg-base);border-radius:var(--r-md);transition:background calc(var(--dur-fast) * var(--motion-scale)) var(--ease-out)}
.col-head{top:0;z-index:2;width:var(--cell);height:var(--cell);display:flex;align-items:center;justify-content:center}
.row-head{left:0;z-index:1;height:var(--cell);display:flex;align-items:center;gap:var(--space-2);padding:0 var(--space-2) 0 var(--space-1);min-width:0}
.col-head.hl,.row-head.hl{background:var(--primary-light)}
.row-head-name{font-size:var(--fs-sm);color:var(--text-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ── 格子：纯颜色浓度。无数据格 = 凹嵌底（与 Token 用量热力图 lv-0 同形）+ 无指针；
   十字聚焦 = 底色带 + 细主色描边（.hl），hover 格 = 粗主色描边（不放大、不加光晕、不改填色） ── */
.cell{width:var(--cell);height:var(--cell);border-radius:var(--r-md);position:relative;background:var(--bg-inset);transition:box-shadow calc(var(--dur-fast) * var(--motion-scale)) var(--ease-out)}
.cell.has-data{cursor:pointer}
.cell.hl{box-shadow:inset 0 0 0 1px var(--primary-border)}
/* 十字上的无数据格点亮（凹嵌底盖住了色带——以同色底补回连续的十字通道） */
.cell.heat-none.hl{background:var(--primary-light)}
.cell.has-data:hover{box-shadow:inset 0 0 0 2px var(--primary)}
.cell.has-data:active{box-shadow:inset 0 0 0 2.5px var(--primary)}
.cell.diag{outline:1px dashed var(--line-strong);outline-offset:-4px}

/* 十字聚焦：hover 时非十字区域置灰（衬托底色带十字）。
 * 只用 opacity（GPU 合成）不用 filter —— 400+ 格子上的 saturate() 会在
 * 每次 hover 切换时触发全矩阵样式重算，是滑动卡顿主因 */
.matrix-grid.cross-active .cell:not(.hl){opacity:.22}
.matrix-grid.cross-active .row-head:not(.hl),.matrix-grid.cross-active .col-head:not(.hl){opacity:.35}

/* ── 浓度色阶：主色 α 五档递进（c1 最浅 → c5；与 Token 用量热力图 cr-1575 同一 α 梯度——
   rgba(var(--primary-rgb), α) 是令牌通道允许的 tint 形态；原 tint 档位亮色前三档
   #eff3ff/#e6ecff/#dbe2ff 亮度差 <0.07 不可辨。顶档不取 1.0：纯主色块在暗底上过突兀） ── */
.c1{background:rgba(var(--primary-rgb), 0.22)}
.c2{background:rgba(var(--primary-rgb), 0.36)}
.c3{background:rgba(var(--primary-rgb), 0.50)}
.c4{background:rgba(var(--primary-rgb), 0.68)}
.c5{background:rgba(var(--primary-rgb), 0.88)}

.empty{padding:var(--space-6);text-align:center;color:var(--text-3);font-size:var(--fs-md);line-height:1.8}

@media(max-width:768px){
  .page-header{gap:var(--space-2)}
  .page-title{font-size:var(--fs-md)}
  .page-sub{display:none}
  .matrix-wrap{padding:var(--space-3)}
}
</style>

<!-- tooltip 全局样式（Teleport 到 body，不能 scoped）；盒形态对齐 usage 行 ChartTip -->
<style>
.mx-tip{position:fixed;pointer-events:none;background:var(--bg-raised);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-pop);padding:var(--space-2) var(--space-3);display:flex;flex-direction:column;gap:5px;font-size:var(--fs-sm);color:var(--text-2)}
.mx-tip .tip-head{display:flex;align-items:center;gap:6px;min-width:0;padding-bottom:6px;border-bottom:1px dashed var(--line)}
/* 名字可收缩省略（固定宽 270：自会话长名重复两遍时第二个名字曾被硬裁） */
.mx-tip .tip-name{font-size:var(--fs-md);font-weight:600;color:var(--text-1);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mx-tip .tip-x{display:inline-flex;align-items:center;color:var(--text-3);flex-shrink:0}
.mx-tip .tip-row{display:flex;align-items:flex-start;gap:var(--space-2);line-height:1.5}
.mx-tip .tip-k{flex-shrink:0;min-width:38px;font-size:var(--fs-xs);color:var(--text-3)}
.mx-tip .tip-v{min-width:0;word-break:break-word}
.mx-tip .tip-empty{font-size:var(--fs-xs);color:var(--text-3);padding:2px 0}
.mx-tip .tip-foot{margin-top:3px;padding-top:5px;border-top:1px solid var(--line);font-size:var(--fs-2xs);color:var(--text-3);text-align:center}
</style>
