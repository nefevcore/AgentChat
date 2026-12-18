// ============================================================
// client/header/TokenGauge.vue —— 上下文占用仪表（会话头 chip）
//（会话区重构自 ConversationView 内联抽取：conversation:header-widget
//  出厂贡献 order 20——direct/single 形态的 Token 仪表：头部占用读数
//  （cr-1799：图标 + 百分比——26px 环形仪表在 32px 工具条格里读作一个大
//  控件、环心 10px 数值与同排 chip 字号不成比例，kit RingProgress 随之退役；
//  cr-1800：象形位从 gauge 图标改回 16px 内联进度环〔环内无数字〕——环编码
//  占用比例、弧色走状态档〔cr-140 图形件 3.0 线〕，数字承担读数、走墨色档）
//  + 点击详情弹层（四段堆叠条 + KV 走势，cr-231）。数据面：
//  fetchSessionTokens（agents rosterApi）+ chatStore 固定开销估算 +
//  session/kv-timeline；归档入口随弹层底部。cr-1194：idle 态 P+delta
//  外推（末 run 真实 prompt + 锚后新行估算增量）——收束点按构造连续，
//  取代 cr-1135 锚点校准比率。
//  cr-1838 实时性根修——数据拥有者驱动：usage 入账点推 usage/reported 帧
//  （run 收束 → 热面重取；步级 → 末步真实 prompt 直收），取代按 UI 信号
//  （步终值 / 收束帧 + 800ms 双拍 / 历史拉尽）猜测计量落账的旧链；run 中
//  读数 = 末步真实 prompt + 在途行本地估算（P+delta 同构，delta 搬到前端，
//  步间不再冻结）；切换会话走「刷新中」态不放旧会话的值；30s 可见态轮询
//  兜带外变化。）
// ============================================================

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { BusyRing, Tooltip, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext, VIEWER_ID } from 'ac-client-runtime';
import { fetchSessionTokens } from 'ac-client-ui-agents/client/api';
import { downsampleKvSteps, estimateTokens, fetchKvTimeline, fmtTokenCount, gaugeDialogIdOf, gaugeViewKeyOf, inflightTokensSince, type KvSample, type KvTimelinePoint } from '../tokens.ts';
import type { SingleSession } from 'ac-client-ui-singles/client';
import { useChatStore } from '../chatStore.ts';
import type { ChatMessage } from '../types.ts';

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    /** 头部目标 Agent（direct = 激活 Agent；single = 会话承载 Agent；群 = 群主） */
    agentId?: string | null;
    /** 独立会话（非空 = single 形态，会话键 = sid） */
    single?: SingleSession | null;
    /** 会话形态（direct/single 显示仪表；group 暂隐 cr-309、pair 只读——均无仪表） */
    form?: 'direct' | 'group' | 'single' | 'pair';
    /** 会话键（群 = gid——按群主视角分析） */
    conversationId?: string | null;
  };
}>();

const chatStore = useChatStore();
// rpc 契约面（宿主 'rpc' 服务——wireRpc 薄壳）
const rpc = computed(() => useClientContext()?.rpc ?? null);

// ════════════ direct/single 特有：Token 仪表盘（自内核原样迁入）════════════
interface SessionTokens {
  tokenCount: number; messageCount: number; maxContextTokens: number;
  /** P+delta 外推面（cr-1194）：prompt = 末 run 真实 prompt（含全部固定
   *  开销）；estSince = 锚（末次计量落点）后新行 est 合计。后端跨代守卫
   *  已滤——在场即有效；缺席 = 降级净估算口径。 */
  pdelta?: { prompt: number; estSince: number } | null;
  /** 压缩史（cr-1160 §2.8——弹层「压缩历史」区数据源；detail 拉取才附） */
  compactions?: Array<{ domain: string; generation: number; endTs: number; summaryLen: number | null; summaryTokens?: number | null; stats: { shadowedRows?: number; estimatedTokens?: number } | null }>;
}
const sessionTokens = ref<SessionTokens | null>(null);
/** 基线拉取中（cr-1838）：切换会话置位——chip 显「刷新中」不放旧会话的值
 *  （旧值是错值）；同会话刷新（收束帧 / 轮询）不置位（旧值只是略陈旧）。 */
const baselineLoading = ref(false);

// ── P+delta 外推（cr-1194，取代 cr-1135 锚点比率）──
// 根因：锚点机制 E×r = E×(P/E) = P 绕圈重推 P 已知的答案——它真正想解
// 的是「P 是上次 run 的值、账本又长了，如何外推」，而外推答案直接是
// P + delta：P（末 run 真实 prompt，usage 覆盖轨）天然含 system/工具
// 定义/模板/估算系数全部「固定开销」；delta 只是收束后新落的行，量小
// 估算误差小；每轮收束自动重锚，误差不累积。锚点时代的病灶（P 语义
// 漂移/E 绝对值口径分叉/三态切换跳变/cr-1191 跨代病理界）在 P+delta 下
// 全部消失——跨代守卫归后端（锚早于末代 compaction → pdelta 缺席，
// 归档回落净估算、下轮收束重锚），前端只消费有效锚。
// cr-1838：run 中把同一构造搬到前端——P = 末步真实 prompt（usage-step
// 帧），delta = 其后在途行的本地估算（applyStepPrompt / inflightDelta）。

/** 仪表会话键（session/tokens / kv-timeline / usage/reported 帧路由同源）：
 *  single = sid；群暂隐 cr-309（gid 分支随群仪表恢复再启用）；direct =
 *  viewer 对桶键。 */
const convKey = computed<string | null>(() =>
  props.data.single?.id
  ?? (props.data.form === 'group' ? props.data.conversationId : undefined)
  ?? (props.data.agentId ? [VIEWER_ID.value, props.data.agentId].sort().join('~') : null));

/** 本仪表所在分区与其行集（cr-1838：在途行估算读 rawMessages——按分区而非
 *  全局活跃会话取，别处会话的流式行不混入） */
const dialogId = computed(() => gaugeDialogIdOf(props.data));
const dialogRows = computed<ChatMessage[] | undefined>(() => {
  const id = dialogId.value;
  return id ? chatStore.getDialog(id)?.rawMessages : undefined;
});
/** 本仪表会话 run 进行中（分区级 streaming——全局 turnInProgress 会被任何
 *  会话的 run 点亮，不能拿它判本会话实时态）：实时读数与归档按钮忙态门同源
 *  （cr-1843：归档门原读全局 turnInProgress，他会话 run 一跑本会话空闲时
 *  入口也恒禁用） */
const turnActive = computed(() => {
  const id = dialogId.value;
  return id ? chatStore.getDialog(id)?.streaming === true : false;
});

async function fetchTokenBaseline(opts: { clear?: boolean; detail?: boolean } = {}) {
  // single：会话键 = sid、承载 Agent = data.agentId（元数据 agentId 空 =
  //   默认预设——不补全则后端以 sid 为 viewer 估算，占用严重偏低）；
  //   direct：data.agentId（会话键 = viewer 对桶）。agentId 未选 → 跳过。
  const agentId = props.data.agentId || '';
  // 群暂隐 cr-309：基线拉取一并停（隐藏后 watcher 仍在跑——不 gate 则每次
  // 触发空打一次 session/tokens）
  if (props.data.form === 'group' || !agentId || !rpc.value) return;
  if (opts.clear) { sessionTokens.value = null; baselineLoading.value = true; }
  const seq = ++tokenFetchSeq; // 竞态守卫：快速切换会话时 A 的迟到响应不得覆盖 B
  try {
    const data = await fetchSessionTokens(agentId, rpc.value, {
      conversationId: convKey.value ?? undefined,
      ...(opts.detail ? { detail: true } : {}),
    });
    if (seq !== tokenFetchSeq) return;
    sessionTokens.value = {
      tokenCount: data.tokenCount ?? 0,
      messageCount: data.messageCount ?? 0,
      maxContextTokens: data.maxContextTokens ?? 1_000_000,
      ...(data.pdelta ? { pdelta: data.pdelta } : {}),
      ...(data.compactions ? { compactions: data.compactions } : {}),
    };
  } catch { /* 失败保留旧值，不闪烁 */ }
  finally { if (seq === tokenFetchSeq) baselineLoading.value = false; }
}
let tokenFetchSeq = 0;

// ── run 中实时占用（cr-1838）──
/** 末步真实 prompt（usage-step 帧直收 / 无帧模型回落 KV 走势末点）：本步
 *  请求的真实上下文 token，含 system / 工具定义 / 全部历史——比任何估算准。 */
const pushedPrompt = ref<{ prompt: number; ts: number } | null>(null);
/** 在途行估算起点：上次 prompt 采样时的行数（当时存量行均已被该 prompt
 *  覆盖；之后的行 = 该步输出 / 在途流式，尚未进任何 prompt） */
const coveredLen = ref(0);
let lastLen = 0;
function resetLive(): void {
  pushedPrompt.value = null;
  coveredLen.value = 0;
  lastLen = 0;
}
/** 采样一步 prompt：起点推进到上次采样点。ts 守卫——同一步的帧与走势回落
 *  可能都到、次序不定，旧值不覆盖新值。 */
function applyStepPrompt(prompt: number, ts: number): void {
  if (pushedPrompt.value !== null && pushedPrompt.value.ts > ts) return;
  pushedPrompt.value = { prompt, ts };
  coveredLen.value = lastLen;
  lastLen = dialogRows.value?.length ?? 0;
}
// run 边界：起步记存量行数（首步 prompt 到达前的在途行不计——首步 prompt
// 本身就覆盖它们）；收束清实时态（displayTotal 回落 idle 态 P+delta）
watch(turnActive, (on) => {
  resetLive();
  if (on) lastLen = dialogRows.value?.length ?? 0;
});

// Token 弹层开关（须先于下方 immediate watch 声明：immediate 回调在注册时
// 同步执行，后置 const 会触发 TDZ ReferenceError——setup 在此中断，席位
// 条目被 EntryErrorBoundary 捕获退位，仪表整枝消失。原内核 2026-09-05
// 事故同款，随抽取迁移时须保持此声明序）
const tokenPanelOpen = ref(false);

// 重取时机（cr-1838 数据拥有者驱动）：
//   · 切换会话（Agent / single 任一变）→ 清空 + 刷新中态重取（单 watcher：
//     此前两 watcher 在 single 切换时双触发，一拍被 seq 丢弃但 RPC 已发）
//   · usage/reported 帧（会话键命中）——usage-run：热面重取（计量已落账），
//     取代 run/settled 拍 + 800ms 迟到补采：收束帧先于计量信到达，按它重取
//     先读到上一轮 P（锚已前移、delta≈0 → 读数先掉再跳回），宿主一忙 800ms
//     不够就一直停在偏低值；usage-step：末步真实 prompt 直收
//   · 步终值 → 仅 KV 走势（弹层开着 / run 中——后者兼无 usage-step 帧模型
//     的 prompt 回落源）
//   · 归档完成 → pdelta / KV 尾点先清再重取（跨代守卫语义见 watcher 内）
//   · 30s 可见态轮询 + 可见性恢复补拍 → 带外变化兜底（别端归档 / 重启后
//     索引重建 / 丢帧）
// 退役：run 收束双拍（usage-run 帧取代）、步终值基线重取（run 中读数改本地
// 外推——基线 mid-run 刷新无显示效果，收束后帧重取即够）、历史拉尽重取（估算
// 口径全在服务端与前端分页无关——客户端估算时代遗留）。
// cr-1162：切换会话时固定开销面复位（见 overheadKey 注释——本组件侧判定，
// 不碰 chatStore 全局状态：那是 TokenGauge 与 SystemPromptPanel 共用的，
// 就地清空会作废 SystemPromptPanel 正在飞的响应、让它空白且不重试）。
watch(() => [props.data.agentId, props.data.single?.id] as const, () => {
  tokenPanelOpen.value = false;
  resetLive();
  fetchTokenBaseline({ clear: true });
}, { immediate: true });
watch(() => chatStore.lastStepEndAt, () => {
  if (tokenPanelOpen.value || turnActive.value) fetchKv();
});
// 归档（cr-1194）：本地 pdelta 先清（后端跨代守卫在重取响应前不留旧代
// 外推值，回落净估算）；KV 尾点同清（cr-1191——livePrompt 倒序捞
//「最近有 prompt 的点」会捞到旧代尾点占位旧读数）
watch(() => chatStore.sessionArchivedAt, () => {
  if (sessionTokens.value) sessionTokens.value.pdelta = undefined;
  kvPoints.value = [];
  resetLive();
  fetchTokenBaseline({ detail: tokenPanelOpen.value });
});
// usage 入账帧（cr-1838）：按会话键路由——别的会话的计量不刷新本会话
let offReported: (() => void) | null = null;
const rpcNow = rpc.value;
if (rpcNow) {
  offReported = rpcNow.onEvent((type, args) => {
    if (type !== 'usage/reported') return;
    const p = args[0] as { subject?: string; conversationId?: string; prompt?: number; ts?: number } | undefined;
    if (!p || p.conversationId !== convKey.value) return;
    if (p.subject === 'usage-step') {
      if (typeof p.prompt === 'number' && p.prompt > 0 && typeof p.ts === 'number') applyStepPrompt(p.prompt, p.ts);
    } else if (p.subject === 'usage-run') {
      void fetchTokenBaseline();
      if (tokenPanelOpen.value) fetchKv();
    }
  });
}
// 带外变化兜底（cr-1838）：低频轮询仅页面可见时跑；可见性恢复补一拍（切回
// 标签页立刻对账，不等下一 tick）。热面 = 索引增量对账 + SQL，单次个位数 ms。
const POLL_MS = 30_000;
function pollIfVisible(): void {
  if (document.visibilityState === 'visible') void fetchTokenBaseline();
}
let pollTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  pollTimer = setInterval(pollIfVisible, POLL_MS);
  document.addEventListener('visibilitychange', pollIfVisible);
});
onUnmounted(() => {
  if (pollTimer !== null) clearInterval(pollTimer);
  document.removeEventListener('visibilitychange', pollIfVisible);
  offReported?.();
});
// 会话模式/浏览器档快照变化（ChatInput 写口 bump——run 间隙生效）→ 装配面
// ── 开销归属键（cr-1162：切换会话读数不跟随的根修）──
// 根因：systemPromptContent/toolDefs 是 chatStore 全局单例（还与 SystemPromptPanel
// 共用），而本组件降级态分子 = tokenCount + 系统提示 + 工具定义。切换会话后
// 旧会话的开销仍留在分子里 → ①占比不跟随（只有点开弹层 refetchOverhead 才刷）
// ②读数系统性偏高。
// 判据：记下「本组件取开销时的视图键」，与当前视图键不符即视为 0（回落既有
// 「弹层从未打开 = 比例维持会话净占用」口径）。**为什么不在切换时清全局状态**：
// 那会作废 SystemPromptPanel 正在飞的请求（它有自己的切换清空+重取，L83-88），
// 造成面板空白且不重试——本组件只判自己的读数，不动共享状态。
/** 当前视图键（判据单源 = gaugeViewKeyOf，cr-1162） */
const viewKey = computed<string | null>(() => gaugeViewKeyOf(props.data));
/** 本组件最近一次取开销时的视图键（null = 从未取过——按 0 并入，与旧口径等价） */
const overheadKey = ref<string | null>(null);
/** 开销数据是否属于当前视图（false → 视为无明细，不并入分子） */
const overheadFresh = computed(() => overheadKey.value !== null && overheadKey.value === viewKey.value);

/** 重拉固定开销构成（系统提示/工具定义——打开面板/装配面变化时：人格/
 *  记忆/生效工具集都可能变化）；群形态带 gid（记忆桶/群共享记忆按 gid
 *  装配）；single/direct 传会话键——后端按会话模式/浏览器档收窄生效集
 * （程序化会话仅 run_code），估算与真实 run 的 LLM 可见面同口径 */
function refetchOverhead() {
  if (!props.data.agentId) return;
  overheadKey.value = viewKey.value; // 标记本次开销归属（cr-1162）
  const convId = props.data.form === 'group'
    ? props.data.conversationId
    : props.data.single?.id ?? undefined;
  // direct 不传 convId（后端按 viewer 对桶键推导——requestSystemPrompt 同口径）
  if (convId) {
    chatStore.requestSystemPrompt(props.data.agentId, { conversationId: convId });
    chatStore.requestToolDefs(props.data.agentId, { conversationId: convId });
  } else {
    chatStore.requestSystemPrompt(props.data.agentId);
    chatStore.requestToolDefs(props.data.agentId);
  }
}
/** 根元素（触发器 + 面板同根——点外关闭的「自身区域」判定用） */
const rootRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside——捕获监听绕过 .stop；开别的头部
// 弹层即关本面板）。此前手写 document 冒泡监听：触发器带 .stop，点别的控件时本面板收不到
// 关闭信号，两弹层重叠。
useClickOutside(tokenPanelOpen, closeTokenPanel, (t) => !!rootRef.value?.contains(t));
function toggleTokenPanel() {
  if (!sessionTokens.value) return; // 刷新中态无可展示的基线
  tokenPanelOpen.value = !tokenPanelOpen.value;
  if (tokenPanelOpen.value) {
    refetchOverhead();
    fetchTokenBaseline({ detail: true }); // 压缩史冷面（cr-1838：热面不带）
    fetchKv();
  }
}
// 会话模式/浏览器档快照变化（ChatInput 写口 bump——run 间隙生效）→ 装配面
// 已变（工具 schema/SDK 投影块进/出）；面板开着则立即重拉固定开销构成
watch(() => [chatStore.convToolMode, chatStore.convBrowserTier] as const, () => {
  if (tokenPanelOpen.value) refetchOverhead();
});
function closeTokenPanel() { tokenPanelOpen.value = false; }

// ── 固定开销（≈ 展示口径：与后端 ac-text-budget 同款字符估算）──
// 弹层打开时经 agents/system-prompt（before-run 三档干跑——与真实 run
// 同源装配）+ agents/tool-defs（router 同口径生效集）取实值估算；未打开
// 时为 0。计数行恒示实值；占用比例按 "若有取实值，否则 0" 并入——避免
// 每步重取干跑（开销大），也不虚假抬高占用（弹层从未打开 = 用户未看过
// 明细，比例维持会话净占用）。
// cr-1162：只并入属于当前视图的开销（overheadFresh）——全局状态里可能是别的
// 会话留下的（切换后的旧值、或 SystemPromptPanel 为别的视图取的）。
const systemPromptTokens = computed(() =>
  overheadFresh.value ? estimateTokens(chatStore.systemPromptContent) : 0);
const toolDefsTokens = computed(() =>
  overheadFresh.value
    ? (chatStore.toolDefs as unknown[]).reduce<number>((n, d) => n + estimateTokens(JSON.stringify(d)), 0)
    : 0);
const overheadLoading = computed(() =>
  overheadFresh.value ? (chatStore.systemPromptLoading || chatStore.toolDefsLoading) : false);

/** 运行中实时占用（cr-761 → cr-1838 数据拥有者驱动）：末步真实 prompt
 *  （usage-step 帧直收；无帧模型回落 KV 走势末点）+ 其后在途行的本地估算
 *  （inflightTokensSince）——步间不再冻结（此前长流式 / 长工具期间无任何
 *  信号，读数停在上一步）。仅 run 进行中在场；收束后 usage-run 帧重取的
 *  盘读基线接管——按构造连续：末步 prompt + 在途行 ≈ 下一次 P + delta≈0。 */
const livePrompt = computed(() => (turnActive.value ? pushedPrompt.value : null));
const inflightDelta = computed(() => (livePrompt.value ? inflightTokensSince(dialogRows.value, coveredLen.value) : 0));
/** 展示用总占用（cr-1194 两态）：run 中实时态（末步真实 prompt + 在途
 *  估算）；idle 态 P+delta 外推（P 已含全部固定开销，delta 不再叠加估算
 *  开销防双计）；无 P 锚回落旧口径（净估算 + 固定开销实值/0——降级路径）。 */
const displayTotal = computed(() => {
  const st = sessionTokens.value;
  if (!st) return 0;
  const live = livePrompt.value;
  if (live) return live.prompt + inflightDelta.value;
  if (st.pdelta) return st.pdelta.prompt + st.pdelta.estSince;
  return st.tokenCount + systemPromptTokens.value + toolDefsTokens.value;
});
/** 会话上下文段（四段条/aria 共源）：总量减固定开销估算（clamp ≥0）——
 * P+delta/实时态总量已含真实固定开销，差值即上下文净量；无 P 锚回落
 * 盘读净估算（与旧口径恒等） */
const contextTokens = computed(() => {
  const st = sessionTokens.value;
  if (!st) return 0;
  if (livePrompt.value !== null || st.pdelta != null) {
    return Math.max(0, displayTotal.value - systemPromptTokens.value - toolDefsTokens.value);
  }
  return st.tokenCount;
});

/** 占用比例：分子 = displayTotal（cr-1194 两态：实时值 / P+delta 外推值，
 *  降级 = 净估算+固定开销）；分母 = maxContextTokens。status 阈值档与后端
 *  session/tokens 的档位判定（<75/<90）同款（cr-122 三档收敛）。 */
const usageWithOverhead = computed(() => {
  const st = sessionTokens.value;
  if (!st) return { pct: 0, status: 'normal' as const };
  const p = Math.min(100, (displayTotal.value / st.maxContextTokens) * 100);
  const s = p < 75 ? 'normal' : p < 90 ? 'high' : 'critical';
  return { pct: p, status: s };
});

/** 头部进度环几何（cr-1800）：16px 盒 / r=6 / 描边 2——弧长 = 占用比 × 周长
 *  （stroke-dasharray 的 gap 项取整周长即可，大于剩余弧长不产生第二段） */
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 6;
const gaugeArcLen = computed(() => (usageWithOverhead.value.pct / 100) * GAUGE_CIRCUMFERENCE);

/** 四段堆叠条（cr-231；cr-234 三轮反馈定案）：视觉从左到右 = 工具定义 →
 *  系统提示词 → 会话上下文 → 余量——固定开销紧贴上限一侧（装配面开销
 *  相对恒定，靠近「总量」侧与头行 ~占用/上限 的减法语义对齐）。色带取
 *  星色板（starColor nebula 档）浅淡 hex 直取——刻意脱离语义色/tt-* 体系
 *  （用户指定，非身份派生不参与哈希）；余量段透明但占位（条不满宽 =
 *  真实占比，恒 100% 会丢掉「还剩多少」的直觉）。固定开销未取实值按 0
 *  并入（与 usageWithOverhead 同口径）；微段保底 2px 可见（flex-grow 真比例
 *  + flex-basis 2px——大段正常、微段不消失）。 */
const stackSegments = computed(() => {
  const st = sessionTokens.value;
  if (!st) return [];
  // cr-1194：context 段与头行同 displayTotal 口径（contextTokens computed
  // 共源——实时/P+delta 态减固定开销估算，降级回落净估算）。
  const rest = Math.max(0, st.maxContextTokens - displayTotal.value);
  return [
    { key: 'tooldefs', label: '工具定义', tokens: toolDefsTokens.value, color: '#ecc59a' },
    { key: 'sysprompt', label: '系统提示词', tokens: systemPromptTokens.value, color: '#c9a7ec' },
    { key: 'context', label: '会话上下文', tokens: contextTokens.value, color: '#8fb8e6' },
    { key: 'rest', label: '余量', tokens: rest, color: '' },
  ];
});

// ── KV 缓存率走势（cr-231）：弹层打开时拉取，等距 run 序号 ──
const kvPoints = ref<KvTimelinePoint[]>([]);
/** 懒加载态（cr-236 #2）：开面板首拉期间转圈；完成前走势区不渲染 */
const kvLoading = ref(false);
let kvFetchSeq = 0;
async function fetchKv() {
  const convId = convKey.value;
  if (!convId || !rpc.value) { kvPoints.value = []; kvLoading.value = false; return; }
  const seq = ++kvFetchSeq;
  kvLoading.value = true;
  try {
    const points = await fetchKvTimeline(convId, rpc.value);
    if (seq !== kvFetchSeq) return; // 竞态守卫（同 tokenFetchSeq）
    kvPoints.value = points;
    // run 中：走势末点 prompt = 末步真实上下文（cr-761 实时占用源）——无
    // usage-step 帧的模型（无缓存计量）由此回落取 prompt；有帧时 ts 守卫
    // 保留更新的帧值
    if (turnActive.value) {
      for (let i = points.length - 1; i >= 0; i--) {
        const p = points[i].prompt;
        if (typeof p === 'number' && p > 0) { applyStepPrompt(p, points[i].ts); break; }
      }
    }
  } catch { /* 失败保留旧值 */ }
  finally { if (seq === kvFetchSeq) kvLoading.value = false; }
}
/** 走势代表点（cr-311 min-max 降采样）：x 定位用原始步号 i——超限降采样后
 *  横向比例仍与全量一致；hover 显示真实步号。empty = 无计量（null 不绘点）。
 *  ≤440 点直通，走势形状分毫不变。 */
const kvSamples = computed(() => downsampleKvSteps(kvPoints.value));

// sparkline 几何（等距步序号；逻辑宽 220 = 面板 min-width 248 - padding 28——
// 与容器同尺寸避免 preserveAspectRatio="none" 的非均匀拉伸歪描边）
const kvView = { W: 220, H: 44, padT: 4, padB: 4 } as const;
// x 定位基准 = 原始步号全域（kvPoints 长度，非样本数）：降采样后样本稀疏段
// 仍按真实步序落位，首末样本贴边框两端（0 与 W）
const kvCx = (i: number): number => {
  const n = kvPoints.value.length;
  if (n <= 1) return kvView.W / 2;
  return (i / (n - 1)) * kvView.W;
};
const kvCy = (rate: number): number => {
  const inner = kvView.H - kvView.padT - kvView.padB;
  return kvView.padT + (1 - rate) * inner;
};
/** 95% 健康基准虚线（cr-243：使用情况定——命中率跌破即缓存接近
 *  失效；50% 弱线已删（cr-244：太浅未察觉——信息价值低于视觉噪音）） */
const kvGridY = [{ y: kvCy(0.95) }];
/** 折线段数组：empty 样本断线——无计量的步不连线糊弄（cr-311 降采样后占位语义不变） */
const kvPolyline = computed(() => {
  const segs: string[] = [];
  let cur: string[] = [];
  kvSamples.value.forEach((s) => {
    if (s.empty) {
      if (cur.length > 1) segs.push(cur.join(' '));
      cur = [];
    } else {
      const total = s.hit + s.miss;
      cur.push(`${kvCx(s.i).toFixed(2)},${kvCy(s.hit / total).toFixed(2)}`);
    }
  });
  if (cur.length > 1) segs.push(cur.join(' '));
  return segs;
});
/** hover 样本索引（-1 = 无）：mousemove 在 svg 上捕获，按原始步号反推最近样本 */
const kvHoverIdx = ref(-1);
function onKvMove(e: MouseEvent): void {
  const svg = e.currentTarget as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const total = kvPoints.value.length;
  if (total <= 1) { kvHoverIdx.value = 0; return; }
  // 原始步号 → 样本索引：取 |x(i) - 鼠标x| 最小者（样本按 i 升序，可提前终止）
  const stepNo = frac * (total - 1);
  let best = 0, bestD = Infinity;
  for (let k = 0; k < kvSamples.value.length; k++) {
    const d = Math.abs(kvSamples.value[k].i - stepNo);
    if (d < bestD) { bestD = d; best = k; }
    if (kvSamples.value[k].i > stepNo + 1) break;
  }
  kvHoverIdx.value = best;
}
/** hover 提示文案（kit Tooltip 即显；无 hover = 引导语）。样本反查用原始步号域：
 *  kvHoverIdx(-1) 越界在 TS 索引签名上不可判空——noUncheckedIndexedAccess 关闭时
 *  索引访问恒非空，判空即 no-unnecessary-condition（cr-311 踩坑） */
const kvHoverText = computed(() => {
  if (kvHoverIdx.value < 0) return 'hover 查看各步命中率';
  const s = kvSamples.value[kvHoverIdx.value];
  const rateText = s.empty ? '无计量' : `${((s.hit / (s.hit + s.miss)) * 100).toFixed(1)}%`;
  return `步 #${s.i + 1} · ${rateText} · ${kvTimeOf(s.ts)}`;
});
function kvTimeOf(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 归档动作行文案（tooltip / aria 同源）：整理中 > 本会话回复中 > 缺省 */
const archiveActionText = computed(() => chatStore.compressPending
  ? '正在归档整理记忆…'
  : turnActive.value ? '回复进行中，结束后再归档' : '归档对话：先整理记忆，再归档早期消息');

/** 压缩对话：触发 Agent 整理记忆后裁剪消息。忙态门 = 本分区 turnActive
 *  （与 disabled / 文案同一信号，cr-1843） */
function handleCompress() {
  if (!props.data.agentId || turnActive.value || chatStore.compressPending) return;
  chatStore.archiveSession();
}

/** 形态 gate：direct/single 且（基线拉取中 或 有会话数据）时渲染（pair 只读
 *  无仪表；群暂隐 cr-309——占用/KV 走势按群主/群 gid 单视角聚合多 agent
 *  步流，展示口径待重定，想清后恢复）。cr-1838：拉取中即渲染「刷新中」态
 *  ——chip 不再随切换消失再冒出。 */
const applicable = computed(() =>
  (props.data.form === 'direct' || props.data.form === 'single')
  && !!props.data.agentId
  && (baselineLoading.value || (!!sessionTokens.value && sessionTokens.value.messageCount > 0)));
/** 读数文案（刷新中态不给 0% 的错值） */
const readoutLabel = computed(() => baselineLoading.value && !sessionTokens.value
  ? '正在读取上下文占用…'
  : `上下文占用 ${Math.round(usageWithOverhead.value.pct)}% · 点击查看详情`);
</script>

<template>
  <div
    v-if="applicable"
    ref="rootRef"
    class="session-token-gauge"
    :class="{ 'is-open': tokenPanelOpen }"
    role="button"
    tabindex="0"
    :aria-label="readoutLabel"
    :aria-expanded="tokenPanelOpen"
    @click.stop="toggleTokenPanel()"
    @keydown.enter.prevent="toggleTokenPanel()"
    @keydown.space.prevent="toggleTokenPanel()"
  >
    <!-- 占用读数（cr-1799 / cr-1800：进度环 + 百分比）：16px 环 = 与同排 lucide 图标
         同格的「仪表」象形，弧长编码占用比例、弧色走状态档（常态 primary——normal
         占用不是 ok 语义，cr-1792 裁决；high → warn / critical → err 状态档）；数字
         承担读数、走墨色档。环内不画字（26px 环心 10px 数值与同排 chip 字号不成
         比例是 cr-1799 退役环的根因——环降为图标格后字移到环外）。内联 SVG 不走
         kit RingProgress（已退役——单消费方的小定制字形不另立通用件）。
         （占用比例分子 = displayTotal 两态口径；cr-1194 P+delta 外推值已含固定开销）
         cr-1838：基线拉取中（切换会话）显转圈不放 0% 的错值——chip 盒子保持
         在场，顶栏不随切换跳动 -->
    <!-- title 挂触发区（读数）而非含弹层的根节点（cr-239：弹层内悬停会弹原生 title 与 kit Tooltip 同屏双显）；读屏语义由根节点 aria-label 承担 -->
    <span class="gauge-readout" :title="readoutLabel">
      <BusyRing v-if="baselineLoading && !sessionTokens" :size="13" label="正在读取上下文占用…" />
      <template v-else>
        <svg class="gauge-ring" :class="usageWithOverhead.status" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle class="gauge-ring-track" cx="8" cy="8" r="6" />
          <circle class="gauge-ring-arc" cx="8" cy="8" r="6" :stroke-dasharray="`${gaugeArcLen} ${GAUGE_CIRCUMFERENCE}`" />
        </svg>
        <span class="gauge-pct" :class="usageWithOverhead.status">{{ Math.round(usageWithOverhead.pct) }}%</span>
      </template>
    </span>
    <transition name="fade">
      <div v-if="tokenPanelOpen" class="token-panel" @click.stop>
        <!-- 四段水平堆叠条（cr-231；cr-232 反馈迭代）：头行 = 占用率 + 占用/上限；
             条 = 真比例 flex-grow + 微段 2px 保底；图例一例一行（数值随段色） -->
        <div class="token-panel__bar-row">
          <div class="token-bar-topline">
            <span class="token-bar-pct">上下文占用 <strong>{{ Math.round(usageWithOverhead.pct) }}%</strong></span>
            <span class="token-bar-limit">{{ livePrompt !== undefined || sessionTokens?.pdelta != null ? '' : '~' }}{{ fmtTokenCount(displayTotal) }} / {{ fmtTokenCount(sessionTokens!.maxContextTokens) }}</span>
          </div>
          <div
            class="token-stack"
            role="img"
            :aria-label="`上下文占用 ${Math.round(usageWithOverhead.pct)}%（会话上下文 ${fmtTokenCount(contextTokens)} + 系统提示词 ~${fmtTokenCount(systemPromptTokens)} + 工具定义 ~${fmtTokenCount(toolDefsTokens)} / 上限 ${fmtTokenCount(sessionTokens!.maxContextTokens)}）`"
          >
            <div
              v-for="(seg, i) in stackSegments"
              :key="seg.key"
              class="token-stack__seg"
              :class="{ 'is-rest': seg.key === 'rest', 'is-gap-before': i > 0 }"
              :style="{ flexGrow: Math.max(seg.tokens, 0.001), flexBasis: '2px', ...(seg.color ? { background: seg.color } : {}) }"
              :title="`${seg.label} ${seg.key === 'rest' ? fmtTokenCount(seg.tokens) : overheadLoading && seg.key !== 'context' ? '…' : '~ ' + fmtTokenCount(seg.tokens)}`"
            ></div>
          </div>
          <div class="token-legend">
            <div v-for="seg in stackSegments" :key="seg.key" class="token-legend__row">
              <span class="token-legend__name"><i class="token-legend__dot" :style="seg.color ? { background: seg.color } : {}"></i>{{ seg.label }}</span>
              <span class="token-legend__val">{{ seg.key === 'rest' ? fmtTokenCount(seg.tokens) : overheadLoading && seg.key !== 'context' ? '…' : `~ ${fmtTokenCount(seg.tokens)}` }}</span>
            </div>
          </div>
        </div>
        <!-- KV 缓存区（cr-232 反馈：原「最近一次」行已被走势覆盖删除）：走势 +
             本会话累计。命中部分按服务商折扣价计费。 -->
        <template v-if="kvSamples.length > 0 || kvLoading">
          <div class="token-panel__cache">
            <!-- KV 缓存率走势（cr-231/232 步粒度）：等距步序号，X = 步序，Y = 命中率；
                 hover 竖线 + 数值气泡（时间/命中率进 meta——步间隔不均，
                 序号等距避免长间隔把最近走势挤扁） -->
            <div v-if="kvLoading" class="kv-spark kv-spark--loading"><BusyRing :size="13" label="正在拉取 KV 缓存走势…" /></div>
            <div v-else-if="kvSamples.length > 0" class="kv-spark">
              <span class="kv-spark__label">KV 缓存率走势 · 全部 {{ kvPoints.length }} 步<template v-if="kvSamples.length < kvPoints.length">（{{ kvSamples.length }} 代表点）</template></span>
              <Tooltip :text="kvHoverText" placement="bottom">
                <svg
                  class="kv-spark__svg"
                  :viewBox="`0 0 ${kvView.W} ${kvView.H}`"
                  role="img"
                  aria-label="KV 缓存命中率走势（最近若干步）"
                  @mousemove="onKvMove"
                  @mouseleave="kvHoverIdx = -1"
                >
                  <line v-for="g in kvGridY" :key="g.y" class="kv-spark__grid is-base" :x1="0" :y1="g.y" :x2="kvView.W" :y2="g.y" />
                  <polyline v-for="(seg, si) in kvPolyline" :key="si" class="kv-spark__line" :points="seg" />
                  <!-- 单点圆标记：折线段需 ≥2 点，单计量步无折线可画（cr-235 删点
                       针对多步走势噪点——此处是唯一视觉表达，不属该裁决辖域） -->
                  <circle
                    v-if="kvSamples.length === 1 && !kvSamples[0].empty"
                    class="kv-spark__dot"
                    :cx="kvCx(0)"
                    :cy="kvCy(kvSamples[0].hit / (kvSamples[0].hit + kvSamples[0].miss))"
                    r="2"
                  />

                  <line v-if="kvHoverIdx >= 0 && kvSamples[kvHoverIdx]" class="kv-spark__cursor" :x1="kvCx(kvSamples[kvHoverIdx].i)" :y1="kvView.padT" :x2="kvCx(kvSamples[kvHoverIdx].i)" :y2="kvView.H - kvView.padB" />
                </svg>
              </Tooltip>
            </div>
          </div>
        </template>

        <!-- 压缩历史（cr-1160 §2.8）：每代一行——时刻/压缩前估算/shadowed 行数；
             无压缩事件的会话不渲染 -->
        <template v-if="sessionTokens?.compactions?.length">
          <div class="token-panel__compactions">
            <span class="compactions-label">压缩历史 · {{ sessionTokens.compactions.length }} 轮</span>
            <div v-for="c in sessionTokens.compactions" :key="c.domain + c.generation" class="compactions-row">
              <span class="compactions-gen">#{{ c.generation }}</span>
              <span class="compactions-at">{{ kvTimeOf(c.endTs) }}</span>
              <span class="compactions-stats">{{ c.summaryLen === null ? '概要未更新' : (c.summaryTokens != null ? '概要 ~' + fmtTokenCount(c.summaryTokens) : '') }}{{ c.stats?.shadowedRows != null ? ' · 移出 ' + c.stats.shadowedRows + ' 行' : '' }}</span>
            </div>
          </div>
        </template>

        <!-- 归档入口：占用量与归档动作同屏——超阈值时顺手整理；本会话 run 进行中
             / 整理中禁用（忙态门读分区级 turnActive——全局 turnInProgress 会被
             他会话 run 点亮，cr-1843）。群形态不显示（群归档走后端轮转：达阈值
             先给群主跑 [群归档整理] run） -->
        <Tooltip
          v-if="props.data.form !== 'group'"
          :text="archiveActionText"
          placement="top"
        >
          <button
            class="token-panel__action"
            :disabled="turnActive || chatStore.compressPending"
            :aria-label="archiveActionText"
            @click="handleCompress()"
          >
            <svg v-if="!chatStore.compressPending" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20" /><polyline points="20 10 14 10 14 4" /><line x1="14" y1="10" x2="21" y2="3" /><line x1="3" y1="21" x2="10" y2="14" /></svg>
            <BusyRing v-else :size="13" />
            {{ chatStore.compressPending ? '正在归档整理记忆…' : '归档对话' }}
          </button>
        </Tooltip>
      </div>
    </transition>
  </div>
</template>

<style scoped>
/* cr-1792：对齐头部工具条控件规格（32px 命中盒 / --r-sm / 中性文本档 + hover 亮底）；
   cr-1799：宽度随内容（图标 + 读数），不再占固定 32px 方格 */
.session-token-gauge {
  position: relative; display: inline-flex; align-items: center; justify-content: center;
  height: var(--ctl-h-md); padding: 0 8px;
  flex-shrink: 0; cursor: pointer; color: var(--text-2);
  border-radius: var(--r-sm);
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.session-token-gauge:hover, .session-token-gauge.is-open { background: var(--bg-hover); color: var(--text-1); }
/* 读数 = 进度环 + 小字（cr-1800）：环 16px / 描边 2 与同排 lucide 图标同格同笔画；
   弧色走状态档（cr-140：图形件 3.0 线）——常态主题主色（normal 占用不是 ok
   语义，cr-1792 裁决），high / critical 转琥珀 / 玫红；轨道走 --line */
.gauge-readout { display: inline-flex; align-items: center; gap: 4px; }
.gauge-ring { display: block; transform: rotate(-90deg); }
.gauge-ring-track { fill: none; stroke: var(--line); stroke-width: 2; }
.gauge-ring-arc { fill: none; stroke: var(--primary); stroke-width: 2; stroke-linecap: round; }
.gauge-ring.high .gauge-ring-arc { stroke: var(--warn-status); }
.gauge-ring.critical .gauge-ring-arc { stroke: var(--err-status); }
/* 读数小字（cr-1792：走墨色档——3.0 线状态档只给图形件）；常态同工具栏用 text-2 */
.gauge-pct { font-size: var(--fs-2xs); font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text-2); }
.gauge-pct.high { color: var(--warn); }
.gauge-pct.critical { color: var(--err); }

/* Token 详情弹层（点击仪表盘展开，悬挂于头部下方——不与相邻控件重叠） */
.token-panel {
  position: absolute; top: calc(100% + 8px); right: 0; z-index: 60;
  min-width: 248px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;
  background: var(--bg-base); border: 1px solid var(--line-strong);
  border-radius: var(--radius-md, 10px); box-shadow: var(--shadow-pop);
  cursor: default; text-align: left;
}

/* 四段堆叠条区（cr-231；cr-232 反馈迭代）：头行（11px 对齐图例字号）+ 6px 条 + 一例一行图例 */
.token-panel__bar-row { display: flex; flex-direction: column; gap: 5px; padding: 2px 0; }
.token-bar-topline { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
/* 头行（cr-235 #3）：「上下文占用」常规字重（text-2），数值 strong 加粗（text-1） */
.token-bar-pct { font-size: 11px; font-weight: 400; color: var(--text-2); font-variant-numeric: tabular-nums; }
.token-bar-pct strong { font-weight: 700; color: var(--text-1); }
.token-bar-limit { font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.token-stack { display: flex; width: 100%; height: 6px; border-radius: 3px; overflow: hidden; background: var(--bg-inset); }
/* 段 = 真比例 flex-grow（token 数）+ flex-basis 2px 微段保底；段色 = 星色板
   hex 内联（cr-234 #2：浅淡色带，用户指定脱离令牌体系）；余量段透明占位
   （底色即余量视觉）；段间 1.5px 缝（is-gap-before margin，底色透出成缝） */
.token-stack__seg { flex-shrink: 1; }
.token-stack__seg.is-rest { background: transparent !important; }
.token-stack__seg.is-gap-before { margin-left: 1.5px; }
.token-legend { display: flex; flex-direction: column; gap: 2px; }
.token-legend__row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 11px; }
.token-legend__name { color: var(--text-2); white-space: nowrap; display: inline-flex; align-items: center; gap: 5px; }
/* 数值色降一档 text-2（cr-241：与键名同档，颜色只留色点一个通道）；色点 = 段同色内联 */
.token-legend__val { color: var(--text-2); font-variant-numeric: tabular-nums; }
.token-legend__dot { width: 7px; height: 7px; border-radius: 2px; flex-shrink: 0; background: var(--bg-inset); }
.token-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 12px; }
.token-row .k { color: var(--text-2); white-space: nowrap; }
.token-row .v { color: var(--text-1); font-variant-numeric: tabular-nums; text-align: right; }
.token-row--sub .k { color: var(--text-3); padding-left: 6px; }
.token-row--sub .v { color: var(--text-2); }
/* 压缩历史区（cr-1160 §2.8——上分隔线同款） */
.token-panel__compactions { display: flex; flex-direction: column; gap: 3px; border-top: 1px solid var(--line-strong); padding-top: 8px; margin-top: 2px; }
.compactions-label { font-size: 10px; color: var(--text-3); }
.compactions-row { display: flex; align-items: baseline; gap: 8px; font-size: 11px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.compactions-gen { color: var(--text-3); min-width: 22px; }
.compactions-at { min-width: 84px; }
.compactions-stats { margin-left: auto; text-align: right; }

/* 缓存命中区（上分隔线） */
.token-panel__cache { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--line-strong); padding-top: 8px; margin-top: 2px; }
/* KV 缓存率走势（cr-231）：等距 run 序号 sparkline；线 = ok 状态档（缓存好=绿）
   与命中条同语义；50% 参考线 = 弱线 */
.kv-spark { display: flex; flex-direction: column; gap: 3px; }
.kv-spark--loading { align-items: flex-start; }
.kv-spark__label { font-size: 10px; color: var(--text-3); }
.kv-spark__svg { display: block; width: 100%; height: 44px; }
/* 95% 健康基准虚线（唯一参考线，cr-244 删 50% 弱线） */
.kv-spark__grid.is-base { stroke: var(--line-strong); stroke-width: 1; stroke-dasharray: 3 2; }
.kv-spark__line { fill: none; stroke: var(--ok-status); stroke-width: 1.5; stroke-linejoin: round; }

.kv-spark__cursor { stroke: var(--primary); stroke-width: 0.8; }
.kv-spark__dot { fill: var(--ok-status); }
/* Tooltip 根（.ui-tip inline-flex）随走势块拉满——svg 与提示锚同宽 */
.kv-spark :deep(.ui-tip) { width: 100%; }

/* 归档动作行（占用量与归档动作同屏；cr-233 #4 填满面板宽——Tooltip 根
   同步拉满，按钮 100%） */
/* 归档行上缘分割线（cr-238 #2：与走势图分隔；随归档行 v-if 同显隐） */
.token-panel :deep(.ui-tip:last-of-type) { width: 100%; margin-top: 4px; border-top: 1px solid var(--line-strong); padding-top: 8px; }
.token-panel__action {
  display: flex; align-items: center; justify-content: center; gap: 6px;
  width: 100%; padding: 6px 10px; font-size: 12px; cursor: pointer;
  border: 1px solid var(--line-strong); border-radius: var(--radius-sm, 6px);
  background: var(--bg-base); color: var(--text-2);
  transition: background .15s, color .15s;
}
.token-panel__action:hover:not(:disabled) { background: var(--bg-surface); color: var(--text-1); }
.token-panel__action:disabled { opacity: 0.55; cursor: not-allowed; }

.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
