// ============================================================
// ac-client-ui-conversation/client/feed-core.ts —— 统一信息流核心
//
// per-dialog 分区（scope 键 = conversationId 形态的 DialogId）+ 流式
// ingest 状态机 + 历史分页投影管线。归属 conversation 基础件
//（ConversationService.ctx.sessions.feed）；双模门面
//（webui stores/feed.ts）回落独立实例供既有测试族（传 wireRpc）。
// rpc 传输参数化（RpcClientFace 契约面注入——包不 import webui wire
// 胶水；onOpen 可选面 = 重连恢复链）。
// ============================================================
import { ref, computed, type ComputedRef, type Ref } from 'vue';
import { resyncRetry, type RpcClientFace } from 'ac-client-runtime';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源
import type { ChatMessage, Turn } from './types.ts';
import { mergePanelFrame, type PanelFrame } from './panelFrame.ts';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import type { RosterCore } from 'ac-client-ui-agents/client';
import { logger } from 'ac-client-ui-renderer/client/api';
import { VIEWER_ID } from './viewer.ts';
import { fetchGroupHistory, fetchPairHistory, parseToolArgs, toHistoryMessages } from './historyApi.ts';
import { probeHit, readFallbackProbes } from './fallback-probes.ts';
import { frameStats, markActivity } from './frameScheduler.ts';
import {
  routeDialog, isUserConversation, streamOf, parseArgs, stringifyToolResult, errText,
  chatPresence, extractPartialJsonString, uid,
  type StreamState,
} from './chatOps.ts';
import { agentInFlight } from './runStatus.ts';
import { notifyUser, pageHidden } from './notifyBridge.ts';
import { traceSwitch, histReqSentAt } from './switchTrace.ts';
import {
  type DialogId, type DialogKind, directDialog, groupDialog, singleDialog, parseDialogId, pairDialog,
  pairPartnerOf, pairHasViewer, pairConversationKey, bucketKey, fmtElapsed,
  mergeHistoryPage, olderPrefixOf, mergeTimeOrdered, deriveTurns, type TurnsState, lastStreaming, closeAllStreaming, closeRunningToolCalls, freezeMsg,
  historyRowToChatMessage, attachmentFilesOf, splitAttachmentLines, type HistoryRow,
} from './feed.ts';

const HISTORY_PAGE_SIZE = 5;
const GROUP_HISTORY_PAGE_SIZE = 50;
const TURN_DONE_DELAY = 300;

/**
 * 入站卡回显身份：webui 运营者前台的发言不经 user 域落
 * 账，服务端形态是判定会话通信卷的 im-inbound context 行，
 * 其 payload.platformMessageId = 前端 requestId（web-api 透传
 * msgId）= 本地乐观行 id。返回该 id 供 mergeHistory 锚保护按身份互认；非入站
 * 卡 / 无平台消息 id（旧形行、IM 通道真实消息 id 与本地行无关联）→ undefined。
 */
function inboundEchoIdOf(m: ChatMessage): string | undefined {
  if (m.role !== 'event' || m.source?.kind !== 'im-inbound') return undefined;
  const id = (m.payload as { platformMessageId?: unknown } | undefined)?.platformMessageId;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** 单个对话分区的完整状态 */
interface DialogFeed {
  id: DialogId;
  kind: DialogKind;
  /** pair: 对端 agentId（viewer 相对；group: null） */
  partner: string | null;
  /**
   * 流式帧的 run 目标 Agent：非 viewer 对桶（a|b）没有确定的对端
   * 身份，按最近一次帧的 agentId 记录（占位气泡/头像身份源）；
   * viewer 对桶用 pairPartnerOf 即可，本字段仅兜底。
   */
  streamAgent?: string;
  /** 唯一真相源（append-only；流式消息原地更新对象） */
  rawMessages: ChatMessage[];
  // 历史分页。三态见 loadingHistory 投影注释
  status: 'idle' | 'loading' | 'converging' | 'ready';
  hasMore: boolean;
  offset: number;
  /**
   * 首屏历史的会话文件指纹（size:mtimeMs）：
   * 服务端 session/history 首屏响应携带。切换会话重入时带上——文件未变
   * → 服务端 unchanged 短路（零读零序列化），前端保留现有渲染。分区
   * resetDialog/归档重载时清空（强制全量）。
   */
  historyFingerprint?: string;
  /**
   * 已见行级 seq 水位：mergeHistory 时取页内 max(seq) 维护——多域
   * seq 空间各自单调（单会话域固定），max 跨域取最大恒安全（只增不减）。
   * 帧携带 runId+seq 后作重放帧过滤水位；resetDialog/淘汰时清零。
   */
  historySeqHigh?: number;
  // 元数据（供列表/社区流/星图）
  lastActivity: number;
  lastMessage: { role: string; content: string; agentId: string; ts: number } | null;
  streaming: boolean;
  /**
   * 本 run 计时状态（run 级——每轮 run 独立，重置于
   * run-started。多轮会话不得从会话首条消息起算）：
   *   runStartAt         前端起点（run-started 帧到达时刻；过渡期计时源，
   *                      step-started 建占位时转驻消息）
   *   runAnchorMs        权威锚（截至最近步收束的整轮耗时；首步 = 前端
   *                      计时定格，后续步 = 前锚 + 相邻两步 step.ts 差分——
   *                      纯后端时钟域，客户端时钟偏差在差分中抵消）
   *   runAnchorBackendTs 锚对应的后端步收束时刻（step.ts；区间差分基准）
   */
  runStartAt?: number;
  runAnchorMs?: number;
  runAnchorBackendTs?: number;
  /**
   * 最近一次分区活动时刻（悬挂流探针基线；bump 刷新）：streaming
   * 分区静默超阈（STREAM_STALE_PROBE_MS）→ 查 conversation/stats 权威
   * 判死活——防收尾帧永远缺席的悬挂 run 把占位/忙态无限期残留
   * （「临时态等收束」体系的逃生口）。
   */
  lastStreamAt?: number;
  /**
   * 消息 id → rawMessages 槽位索引（keyed store）：push 与
   * 结构性替换时维护；reviseMsg 换身后同步刷新。id 唯一性 = 现行约定
   * （渲染 key / mergeHistoryPage 双键去重同源）。
   */
  slotOf: Map<string, number>;
  /**
   * 视图档：'trace' 缺省 = 轨迹视图（run 因果——
   * 现状 UI）；'im' = IM 视图（投递事实流——fold im 档：终稿剥 steps、
   * 剔注入卡/在途步）。切换 = 重拉历史（行键族同源，双视图行身份恒同）。
   */
  viewMode: ViewMode;
  /** 首屏请求收口计数：merged / unchanged / 失败皆 +1——视图侧
   *  「被在途窗口挡下的上翻意图」据此补判顶部阈值。续拉落地不计（那由滚动
   *  补偿接管，重触发会与空页响应成环）。 */
  firstPageSettleCount: number;
  /**
   * 相位戳：IM 档直播帧不建行——载体判据（占位
   * content/thinking/toolCalls）在 IM 档无源，deriveRunStatus 退化恒显
   * calling。相位信号载体与渲染行解耦：路由层帧到达即记（viewMode 无关，
   * trace 档 carrier 优先、此字段只在无载体时接管）；步收束/工具终值/
   * run 边界清。缺省缺席 = 无更细相位（calling 缺省）。
   */
  phase?: 'thinking' | 'tooling' | 'replying';
}

/** 分区视图档词汇（导出供头部视图选择器与 feed 同源取型） */
export type ViewMode = 'trace' | 'im';

function blankDialog(id: DialogId, kind: DialogKind, partner: string | null): DialogFeed {
  return {
    id, kind, partner,
    rawMessages: [],
    slotOf: new Map(),
    status: 'idle', hasMore: false, offset: 0,
    lastActivity: 0, lastMessage: null, streaming: false,
    viewMode: 'trace',
    firstPageSettleCount: 0,
  };
}

/** createFeedCore 可选面 */
export interface FeedCoreOptions {
  /** 热集 LRU 上限（缺省 30 个非空分区）——测试可注入小值 */
  lruMaxDialogs?: number;
  /** 热集字节预算（缺省 ~30MB，按 rawMessages 内容长度估算） */
  lruByteBudget?: number;
}

/** 信息流核心工厂（每次调用 = 独立状态实例；rpc = 宿主传输面——webui
 * 门面传 wireRpc，ConversationService 传 ctx.rpc；roster = 名册核心
 * 取用器（惰性解析——app 内 ctx.roster.core，缺省 useRosterCore；
 * 单测可显式注入 () => roster 隔离状态） */
export function createFeedCore(
  rpc: RpcClientFace,
  roster: () => RosterCore = useRosterCore,
  options: FeedCoreOptions = {},
) {
  const lruMaxDialogs = options.lruMaxDialogs ?? 30;
  const lruByteBudget = options.lruByteBudget ?? 30 * 1024 * 1024;
  // ── State ──
  const dialogs = ref<Partial<Record<DialogId, DialogFeed>>>({});
  /** 热集 LRU 新鲜度序（须声明早于任何 ensureById 调用） */
  const _lru = new Map<DialogId, void>();
  /** 版本号：rawMessages 变更时 bump，驱动派生 turns 重算。
   *  per-dialog 独立 ref：单一 Record ref 时 bump 整对象替换会
   *  把依赖「整本 _version」的所有分区 turns computed 一并弄脏——多会话
   *  并行流式时，后台会话每个 delta 都触发活跃视图全列表签名重算（跨分区
   *  放大 = 多开会话前端卡顿的根因）。字典化后 bump 只失效本分区。 */
  const _version = new Map<DialogId, Ref<number>>();
  function versionOf(id: DialogId): Ref<number> {
    let v = _version.get(id);
    if (!v) { v = ref(0); _version.set(id, v); }
    return v;
  }

  // ── 相位旁带──
  /** 工具在途集（toolCallId → started 时刻）：并行工具各自独立在飞，
   * 全部闭合才退出 tooling——单帧序不可靠（result 乱序/并行交错）。
   * per-dialog Map 非 reactive 载体：内容变更经 notePhase/clearRunPhase
   * 的 bump 代办重算（同 lastStreamAt 依赖锚模式）。 */
  const _toolActive = new Map<DialogId, Map<string, number>>();
  function toolActiveOf(id: DialogId): Map<string, number> {
    let m = _toolActive.get(id);
    if (!m) { m = new Map(); _toolActive.set(id, m); }
    return m;
  }
  /** 记相位戳（帧路由层调用——IM 早退处与 trace 路径共用）。值未变时
   * 跳过 bump：高频 delta 帧不放大重算，只有相位跃迁才通知。run 边界
   * （run-started 重置 / 收束 / 判死）走 clearRunPhase 整清。 */
  function notePhase(id: DialogId, kind: 'thinking' | 'tooling' | 'replying' | undefined): void {
    const d = dialogs.value[id];
    if (!d) return;
    if (d.phase === kind) return;
    d.phase = kind;
    bump(id);
  }
  /** 工具在途登记（tool/started·delta-end 双全）：集合非空 → tooling。 */
  function toolStarted(id: DialogId, toolCallId: string): void {
    toolActiveOf(id).set(toolCallId, Date.now());
    notePhase(id, 'tooling');
  }
  /** 工具闭合（tool/result 终值）：移除后集合空 → 相位回落 undefined
   * （等下一帧——通常是下一步 reasoning/delta；窗口内读 calling 是真话）。 */
  function toolSettled(id: DialogId, toolCallId: string): void {
    const m = _toolActive.get(id);
    if (!m) return;
    m.delete(toolCallId);
    if (m.size === 0) notePhase(id, undefined);
  }
  /** run 级重置/收口（run-started 新轮重置；收束/判死清陈旧相位）——
   * 在途集整清（收尾帧丢失的 started 残留不跨轮）。 */
  function clearRunPhase(id: DialogId): void {
    _toolActive.delete(id);
    const d = dialogs.value[id];
    if (d && d.phase !== undefined) {
      d.phase = undefined;
      bump(id);
    }
  }

  // ── 未读面不由本模块承载──
  //   服务端权威源消费（session/unread 批量对账 / mark-read 读位写穿 /
  //   首屏旁带）与前端锚定计数徽章对账面性能影响过大，待重新设计。
  //   重设计原料保留在 ac-core-utils/unread.ts 与 ac-session-index 谓词列。

  const _turnsCache = new Map<DialogId, ComputedRef<Turn[]>>();
  /** 派生 turns 状态（引用 diff）：完成轮次复用对象身份，避免每个 token 全列表重渲染 */
  const _turnsMemo = new Map<DialogId, TurnsState>();

  // ── keyed store 不可变化身基建──
  /** 入位：push + 冻结 + 槽位登记（一切新增消息的唯一入口） */
  function pushMsg(d: DialogFeed, m: ChatMessage): void {
    d.rawMessages.push(freezeMsg(m));
    d.slotOf.set(m.id, d.rawMessages.length - 1);
  }
  /** 入位（中间插入）：冻结 + 槽位重建（splice 位后索引全移位） */
  function insertMsg(d: DialogFeed, at: number, m: ChatMessage): void {
    d.rawMessages.splice(at, 0, freezeMsg(m));
    rebuildSlots(d);
  }
  /** 槽位索引重建（结构性替换后调用：整体替换 / 过滤 / 截断 / 换名） */
  function rebuildSlots(d: DialogFeed): void {
    d.slotOf.clear();
    for (let i = 0; i < d.rawMessages.length; i++) d.slotOf.set(d.rawMessages[i].id, i);
  }
  /**
   * 换身变异（不可变化身 keyed store 的唯一写口）：draft 草稿修改 → 新对象
   * 写回同槽。同 id 连续 revise 各自成新身（不合并）——调用方逐帧调用。
   */
  function reviseMsg(d: DialogId, id: string, draft: (m: ChatMessage) => ChatMessage): ChatMessage | null {
    const dd = dialogs.value[d];
    if (!dd) return null;
    const slot = dd.slotOf.get(id);
    if (slot === undefined || slot >= dd.rawMessages.length || dd.rawMessages[slot].id !== id) return null;
    const next = freezeMsg(draft(dd.rawMessages[slot]));
    dd.rawMessages[slot] = next;
    return next;
  }
  /** 已落地的续拉页游标（轮），按 history 目标键（session ?? agentId）。请求
   *  时刻不预推进：续拉页合并落地才写（onHistory），首屏整体替换
   *  落地归零（mergeHistory），清场归零（resetDialog）——请求时刻预推进会在
   *  响应被丢弃 / 失败时页未合并而游标已跳，下一页跳段。在途请求的首屏/续拉
   *  身份另记（onHistory 的 firstPage 标记），不借游标兼任。 */
  const _historyOffset: Record<string, number> = {};


  /** 全局指示器（UI 兼容 chat store 的对应状态） */
  const turnInProgress = ref(false);
  /**
   * 活跃会话最近一次步终值时刻（loop/after-step——工具步先于工具执行，
   * 长工具运行中即触发派生数据重取；挂 after-run 则 token 仪表
   * 刷新要等整轮收束）。仅活跃 Agent 的 run 置位；多工具 run 每步
   * 各置一次（幂等 bump，驱动 watch 重取）。
   */
  const lastStepEndAt = ref(0);
  /**
   * 活跃会话最近一次 run 收束时刻（run/settled）：token 仪表
   * 锚点采样的重取信号。usage 自报信（lastRunPrompt 更新）经邮局异步
   * 到达宿主聚合面——收束帧先到、计量桶后落，消费方需双拍重取。
   */
  const lastRunSettledAt = ref(0);
  /**
   * 归档整理进行中的对话：压缩轮 = 会话内可见的普通 run，"正在整理"态
   * 驱动源 = 请求注入卡（session/context-injected 帧
   * source=archive-review-request——archive 行落请求行时发射）——
   * archive/completed 帧收口。archivePending 供输入框占位与会话头状态条点亮。
   */
  const archiveReviewing = ref<ReadonlySet<DialogId>>(new Set());
  const archivePending = computed(() => {
    const id = activeDialogId.value;
    return id !== null && archiveReviewing.value.has(id);
  });

  /** 归档整理请求注入源词（对齐 ac-shell-rows archive 行 §2.3） */
  const ARCHIVE_REVIEW_REQUEST_SOURCE = 'archive-review-request';

  /** 自会话桶判定（a~a 对角线——机制 run 的隐藏面；与 ws-bridge 同口径） */
  function isSelfPairConversation(conversationId: string | undefined): boolean {
    if (conversationId === undefined) return false;
    const s = parseKey(conversationId);
    return s.shape === 'pair' && s.left === s.right;
  }

  /** 整理轮 run 键登记（cr-2176 2026-12-29）：请求帧带 run（= 整理轮 id）时按
   *  分区登记——「正在整理」只在整理轮自身收束（run/settled.run 同键）或
   *  archive/completed 熄灭。此前任意 run 收束都熄灭：收束点触发的归档，请求
   *  帧之后紧跟触发 run 自己的 run/settled（ms 级）——点亮即熄灭、状态从未可见
   *（请求帧此前根本不发，更是从未点亮）。帧无 run 键（旧后端）维持任意收束熄灭。 */
  const archiveReviewRunOf = new Map<DialogId, string>();

  /** 归档整理态登记（边界帧驱动；不可变替换保响应） */
  function markArchiveReview(id: DialogId, on: boolean): void {
    const cur = archiveReviewing.value;
    if (on === cur.has(id)) return;
    const next = new Set(cur);
    if (on) next.add(id);
    else next.delete(id);
    archiveReviewing.value = next;
  }

  let resumeSnapshot: any = null;
  /** resume 快照已合并的 dialog：防重复 subscribe 二次追加；历史首屏重载
   *  （mergeHistory isFirstPage 整体替换）时清除，允许重载后按最新快照重新合并 */
  const resumeMerged = new Set<DialogId>();
  let pendingDoneTimer: ReturnType<typeof setTimeout> | null = null;

  // ── 当前活跃对话（pair 由 agents store 派生；group/single 由 App 显式设置，优先）──
  const activeGroupId = ref('');
  const activeSingleId = ref('');
  /** single 会话 → 目标 Agent（消息 agent_id 的正确身份源；激活 / 帧路由两源经
   *  registerSingleAgent 登记） */
  const _singleAgent: Record<string, string> = {};
  const activeDialogId = computed<DialogId | null>(() => {
    if (activeSingleId.value) return singleDialog(activeSingleId.value);
    if (activeGroupId.value) return groupDialog(activeGroupId.value);
    const a = roster().activeAgentId.value;
    return a ? directDialog(a) : null;
  });
  const activeDialog = computed<DialogFeed | null>(() =>
    activeDialogId.value ? dialogs.value[activeDialogId.value] ?? null : null
  );
  const activeAgentId = computed(() => roster().activeAgentId.value);

  /**
   * dialog → 消息归属 Agent id（流式占位/活动记录的身份源）。
   * pair = 对端（viewer 相对另一端；非 viewer 对用 streamAgent 兜底）；
   * single = 登记身份（帧路由 / 激活，见 registerSingleAgent）；group = key（gid）。
   * single 末位回落 key（session uuid）仅剩「帧不带 agent 且从未登记」一域——
   * 首个身份落定时由 registerSingleAgent 就地改写。
   */
  function agentKeyOf(id: DialogId): string {
    const { kind, key } = parseDialogId(id);
    if (kind === 'single') return _singleAgent[key] ?? key;
    if (kind === 'pair') {
      const d = dialogs.value[id];
      if (d?.streamAgent) return d.streamAgent;
      return pairPartnerOf(key);
    }
    return key;
  }

  /**
   * Agent 显示名（通知标题用）：名册命中取 name；缺席（未拉到/测试）
   * 回落 id 原文——通知标题宁可显示 id 也不弃发。
   */
  function agentDisplayName(agentId: string | undefined): string {
    if (!agentId) return 'Agent';
    return roster().agents.value.find((a) => a.id === agentId)?.name ?? agentId;
  }

  /** 流式帧路由入站：登记 run 目标身份（非 viewer 对桶的身份源）。single 分区
   *  的帧携带权威 agentId——与激活登记同口回填（后台 run 流进尚未打开的会话
   *  时激活登记缺席，占位只能回落 session key）。 */
  function noteStreamAgent(keys: { dialogId: DialogId; agentId?: string }): void {
    if (!keys.agentId) return;
    const d = ensureById(keys.dialogId);
    d.streamAgent = keys.agentId;
    const { kind, key } = parseDialogId(keys.dialogId);
    if (kind === 'single') registerSingleAgent(key, keys.agentId);
  }

  /** 激活群聊对话（与 direct/single 互斥）。调用方 ui-group selectGroup
   *  三路径共用：列表点击/创建后自动选中/上次上下文恢复。 */
  function setActiveGroup(groupId: string) {
    activeGroupId.value = groupId;
    activeSingleId.value = '';
  }
  /** 取消群聊激活（回到 direct） */
  function clearActiveGroup() {
    activeGroupId.value = '';
  }
  /**
   * single 会话身份登记（激活 / 帧路由两源同口）：身份落定即把误打
   * session key 的本地行就地改写。泄漏面 = 登记缺席窗口期建的直播占位 / 收束兜底
   * 行（agentKeyOf 末位回落）——名册查不到即原样显示 uuid，与后来正确行在
   * buildTurns 按 agent_id 裂成两组；mergeHistory 在途保留 streamingTail，页内
   * 刷新换不掉它们。只改写 agent_id === 会话 key 的行（真实 agent
   * id 不等于会话 key——命中即误标，无误伤面）。同身份重登记 O(1) 早退（帧热
   * 路径零扫描）。
   */
  function registerSingleAgent(sessionId: string, agentId: string | undefined): void {
    if (!agentId || _singleAgent[sessionId] === agentId) return;
    _singleAgent[sessionId] = agentId;
    const d = dialogs.value[singleDialog(sessionId)];
    if (!d) return;
    let restamped = false;
    for (const m of d.rawMessages) {
      if (m.agent_id !== sessionId) continue;
      reviseMsg(d.id, m.id, (x) => ({ ...x, agent_id: agentId }));
      restamped = true;
    }
    if (restamped) bump(d.id);
  }
  /** 激活独立会话对话（与 direct/group 互斥；agentId = 消息身份源，激活时登记） */
  function setActiveSingle(sessionId: string, agentId?: string) {
    activeSingleId.value = sessionId;
    activeGroupId.value = '';
    registerSingleAgent(sessionId, agentId);
  }
  /** 取消独立会话激活（回到 direct） */
  function clearActiveSingle() {
    activeSingleId.value = '';
  }

  // ── Dialog 基础工具 ──
  function ensureById(id: DialogId): DialogFeed {
    noteLru(id); // 热集新鲜度（访问 = 最近使用）
    if (!dialogs.value[id]) {
      const { kind, key } = parseDialogId(id);
      dialogs.value = {
        ...dialogs.value,
        [id]: blankDialog(id, kind, kind === 'pair' ? pairPartnerOf(key) : null),
      };
    }
    return dialogs.value[id]!;
  }
  function bump(id: DialogId) {
    noteLru(id); // 热集新鲜度（变更 = 最近使用；每 delta O(1) 重插）
    versionOf(id).value += 1;
    // ingest 活动打点：一切 rawMessages 变更经本函数——
    // 调度器静默判据据此感知「本帧仍在流」（markdown idle-commit 共用）
    markActivity();
    // 活动 ↔ 存活信号（悬挂流探针）：分区任何变更刷新基线；流式中
    // 的分区顺手挂探针（懒启动——每分区至多一个在途，fire 后按需重排）。
    // 在途判据与 runInFlight 同口径：占位在场即 run 在途——
    // 单押 d.streaming 会漏「run-started 丢失但 delta 已建占位」的分区
    //（该形态探针不挂，收尾帧再丢即永悬）。
    const d = dialogs.value[id];
    if (d) {
      d.lastStreamAt = Date.now();
      if (d.streaming || d.rawMessages.some(m => m.isStreaming)) scheduleStaleProbe(id);
    }
    // 新帧到达 = 权威 miss 的死行标记作废（本地帧重新自治）
    if (authoritativeRuns.value[id] === false) {
      delete authoritativeRuns.value[id];
    }
  }
  /** 结构性变更（增删/替换/截断/整体替换）→ 失效增量 turns memo，下次派生全量重建 */
  function touch(id: DialogId, agentId: string, content: string, ts: number) {
    const d = dialogs.value[id];
    if (!d) return;
    if (ts > d.lastActivity) d.lastActivity = ts;
    d.lastMessage = { role: 'agent', content: content.slice(0, 80), agentId, ts };
  }  
  // ── 热集 LRU + 字节预算 ──
  // dialogs 字典多会话保留（切走不清空）但无上界——多开长会话时 rawMessages
  // + turns memo 无限增长。淘汰策略：
  //   · 新鲜度：ensureById / bump 时 delete+set 重插（Map 迭代序 = LRU 序）；
  //   · 触发：非空分区数 > lruMaxDialogs 或热集估算字节 > lruByteBudget；
  //   · 永不淘汰：活跃分区、流式中分区（streaming / 占位在场）、加载中分区
  //     （loading / converging——在途响应的 merge 需要落点）；
  //   · 淘汰 = resetDialog（清 rawMessages/水位/指纹，保留 lastMessage
  //     壳——徽章/列表元数据不丢）+ 丢弃 _version / _turnsCache / _turnsMemo
  //     派生态。切回走正常首载（指纹已清 → 全量，fingerprint 短路不误命中）。
  function noteLru(id: DialogId): void {
    _lru.delete(id);
    _lru.set(id, undefined);
  }
  /** 分区驻留字节估算：内容长度求和 ×2（对象化开销近似；量级对齐
   *  rawMessages 对象化 ×1.5 + turns memo +10-20% 的保守上界）。 */
  function estimateDialogBytes(d: DialogFeed): number {
    let n = 0;
    for (const m of d.rawMessages) {
      n += m.content.length;
      n += (m as { thinking?: string }).thinking?.length ?? 0;
      n += (m as { reasoning_content?: string }).reasoning_content?.length ?? 0;
    }
    return n * 2;
  }
  /** 淘汰单个分区（壳保留，内容/水位/派生态全弃） */
  function evictDialog(id: DialogId): number {
    const d = dialogs.value[id];
    if (!d) return 0;
    const freed = estimateDialogBytes(d);
    resetDialog(id);          // 清 rawMessages/水位/指纹（lastMessage 壳保留）
    _turnsCache.delete(id);   // 派生 computed 弃置——下次 getTurns 重建
    _turnsMemo.delete(id);
    _version.delete(id);      // 版本 ref 弃置（仍被引用的旧 computed 自洽存活）
    return freed;
  }
  /** 热集对账：超限（条数/字节）时从 LRU 最冷端逐个淘汰可淘汰分区。 */
  function maybeEvict(): void {
    const active = activeDialogId.value;
    const candidates: DialogId[] = [];
    let nonEmpty = 0;
    let totalBytes = 0;
    for (const id of Object.keys(dialogs.value) as DialogId[]) {
      const d = dialogs.value[id];
      if (!d || d.rawMessages.length === 0) continue;
      nonEmpty++;
      totalBytes += estimateDialogBytes(d);
      if (id === active) continue; // 活跃分区永不淘汰
      if (d.streaming || d.status === 'loading' || d.status === 'converging') continue;
      if (d.rawMessages.some(m => m.isStreaming)) continue; // 占位在场 = run 可能仍在途
      candidates.push(id);
    }
    if (nonEmpty <= lruMaxDialogs && totalBytes <= lruByteBudget) return;
    // LRU 序：按 _lru 迭代序（最冷在前）过滤候选
    const ordered = [..._lru.keys()].filter(id => candidates.includes(id));
    const fallback = candidates.filter(id => !ordered.includes(id)); // 未登记（理论不达）兜底
    for (const id of [...ordered, ...fallback]) {
      if (nonEmpty <= lruMaxDialogs && totalBytes <= lruByteBudget) break;
      const before = dialogs.value[id]?.rawMessages.length ?? 0;
      totalBytes -= evictDialog(id);
      if (before > 0) nonEmpty--;
    }
  }

  // ── 派生 turns（memo：仅该 dialog 版本变化时重算；增量复用完成轮次对象身份）──
  function getTurns(id: DialogId): ComputedRef<Turn[]> {
    let c = _turnsCache.get(id);
    if (!c) {
      c = computed<Turn[]>(() => {
        void versionOf(id).value; // 依赖登记：仅本分区版本（跨分区 bump 不失效）
        const d = dialogs.value[id];
        if (!d) return [];
        // run 级流式态参与派生（d.streaming 跨步边界不熄灭，覆盖步间
        // 静默窗口——上一步 after-step 关闭消息级标记后、下一步
        // step-started 前的整个 LLM API 往返期，final 仍须悬置）。
        // 引用 diff 派生：前缀消息引用相同 ⇒ 复用旧 Turn 对象
        const state = deriveTurns(_turnsMemo.get(id) ?? null, d.rawMessages, d.streaming);
        _turnsMemo.set(id, state);
        return state.turns;
      });
      _turnsCache.set(id, c);
    }
    return c;
  }
  function getRaw(id: DialogId): ChatMessage[] {
    return dialogs.value[id]?.rawMessages ?? [];
  }
  function getDialog(id: DialogId): DialogFeed | null {
    return dialogs.value[id] ?? null;
  }

  // ── 消息操作原语 ──
  function append(id: DialogId, msg: ChatMessage) {
    const d = ensureById(id);
    pushMsg(d, msg);
    touch(id, msg.agent_id || '', msg.content || '', msg.timestamp || Date.now());
    bump(id);
    return d;
  }
  function removeMessage(id: DialogId, msgId: string) {
    const d = dialogs.value[id];
    if (!d) return;
    d.rawMessages = d.rawMessages.filter(m => m.id !== msgId);
    rebuildSlots(d);
    bump(id);
  }
  function replaceMessage(id: DialogId, msgId: string, patch: Partial<ChatMessage>) {
    const d = dialogs.value[id];
    if (!d) return;
    const idx = d.rawMessages.findIndex(m => m.id === msgId);
    if (idx === -1) return;
    d.rawMessages[idx] = freezeMsg({ ...d.rawMessages[idx], ...patch });
    rebuildSlots(d);
    bump(id);
  }
  function truncateAfter(id: DialogId, index: number) {
    const d = dialogs.value[id];
    if (!d) return;
    d.rawMessages = d.rawMessages.slice(0, index + 1);
    rebuildSlots(d);
    bump(id);
  }
  function resetDialog(id: DialogId) {
    const d = dialogs.value[id];
    if (!d) return;
    d.rawMessages = [];
    d.slotOf.clear();
    d.hasMore = false;
    d.offset = 0;
    _historyOffset[historyKeyOf(id)] = 0; // 轮游标同清：空分区的落地游标必为 0
    d.status = 'idle';
    d.streaming = false;
    d.historyFingerprint = undefined; // 重置（归档 compact/编辑后）：下次首屏强制全量
    d.historySeqHigh = undefined; // seq 水位同清（compact 重写后 seq 空间可能重排）
    clearRunPhase(id); // 切档/淘汰清场：相位旁带走
    bump(id);
  }
  /** 整体替换 rawMessages（编辑/重新推理等场景） */
  function setRaw(id: DialogId, msgs: ChatMessage[]) {
    const d = ensureById(id);
    d.rawMessages = msgs.map(freezeMsg);
    rebuildSlots(d);
    bump(id);
  }

  // ── 历史分页 ──
  /** 每个 history 目标（session ?? agentId）最新发出的 requestId：响应回显后
   *  与之比对，不匹配即在途旧请求的迟到响应（快速切换/大历史量时响应到达序
   *  ≠ 发送序）——直接丢弃，防止旧分页被当作首屏合并进刚重置的分区。
   *  键并入视图档（slotKey）——两档行集不同，单槽会让切档前在途的
   *  异档响应顶掉新档 reqId，新档响应反被 stale 守卫丢弃（分区卡 loading /
   *  异档行集合并进本档）。 */
  const _historyReq: Record<string, string> = {};
  /** reqId → 请求时的视图档：响应按档位与分区现档比对，不符即弃。
   *  只靠 slotKey 分槽仍不够——同档旧请求迟到（切走再切回）也要拦。 */
  const histReqView = new Map<string, 'trace' | 'im'>();
  /** 历史请求槽键：视图档是行集维度，参与请求身份 */
  function slotKey(to: string, view: 'trace' | 'im'): string {
    return view === 'im' ? to + '#im' : to;
  }
  /** 分区当前视图档（无分区 = trace 缺省） */
  function viewOf(dialogId: DialogId): 'trace' | 'im' {
    return dialogs.value[dialogId]?.viewMode === 'im' ? 'im' : 'trace';
  }
  /** 分区 → history 请求目标键（session ?? 裸 agentId），与 loadHistory 的
   *  寻址同词表。direct 分区的 parsed.key 是对桶键
   *  （alpha|user）：直传会把 conversationId 叠成 bucketKey(viewer, 对桶键)，
   *  且响应路由 directDialog(对桶键) 落进不存在的分区 → mergeHistory 早退，
   *  原分区 status 永久 'loading'——上翻卡「加载历史消息中…」根因（single
   *  的 parsed.key 恰与 session 同值，未受影响）。 */
  function historyKeyOf(dialogId: DialogId): string {
    const { kind, key } = parseDialogId(dialogId);
    return kind === 'single' ? key : agentKeyOf(dialogId);
  }
  /** 首屏请求收口：merged / unchanged / 失败皆计——视图侧补判
   *  顶部阈值的信号（见 DialogFeed.firstPageSettleCount）。 */
  function noteFirstPageSettled(d: DialogFeed | undefined): void {
    if (d) d.firstPageSettleCount += 1;
  }
  /** 收束 → 重拉首屏（收敛协议）：
   *  · session/run-settled 事件（settlement durable 落盘后端确证）→ 即时
   *    重拉——构造保证下无赌窗；
   *  · 注入正文不走重拉（cr-2225：context/journaled 落盘确证帧按锚补入）；
   *    用户点开载入中的注入卡 → loadInjectBodies 立即强制重拉（cr-2164，
   *    丢帧兜底）。
   *  期间新 run 开跑也无害——合并自带 live-wins 对齐。矩阵 pair（不含
   *  viewer）走 loadPairHistory（对桶两端寻址），直答/single 走常规
   *  loadHistory。 */
  // 无条件重拉（各驱动同覆盖面）：一直开着的会话直播行未经历过历史合并，
  // 不重拉就永远换不成权威收束行（persistedMsgId 缺失 → 分支/编辑/删除
  // 按钮要刷新页面才出现）。
  //
  // 两个调用方（cr-2164 2026-12-29 校准；cr-2225 2026-12-30 注入帧路径退役）：
  // run-settled durable 确证；用户点开载入卡的手势重拉。注入帧的 500ms 去抖
  // 重拉曾挂着一道「durable 驱动 2s 内跳过」守卫（服务已退役的 after-run 兜底，
  // 对注入路径纯属误伤）——整条路径连守卫一起退役。
  //
  // 分区相关性门控：重拉只对【已落过首屏】的分区生效。后台会话
  //（定时/子 Agent/别的 Agent 自会话）的收束帧同样广播到前端——无条件
  // 为它重拉首屏会把用户从未打开的分区灌入全量历史（某定时会话
  // messages 2.6MB、每次收束拉 100–200KB，随后台 run 频率线性发生，与用户
  // 操作无关）。判据 = 空壳分区（status 仍为 blankDialog 的 idle：从未发过首屏
  // 请求）→ 本地只有直播帧建的行，权威行由用户切入时的首屏请求自然换取，
  // 无需在此预拉。不用 historyFingerprint 判「落过首屏」——它还合取了「服务端
  // 支持指纹」（旧后端 / 桩下首屏落了也为空）。发过首屏的分区不跳（含失败
  // 回落 ready 的）：在途首屏可能早于收束行落盘读文件，重拉顶掉它才能补
  // persistedMsgId（见上方无条件重拉）。
  function runSettlementReload(dialogId: DialogId, conversationId: string | undefined, force = false): void {
    const { kind, key } = parseDialogId(dialogId);
    if (kind === 'group') return;
    const sp = conversationId !== undefined ? parseKey(conversationId) : undefined;
    if (kind === 'pair' && !pairHasViewer(key) && sp?.shape === 'pair') {
      void loadPairHistory(dialogId, sp.left, sp.right, true);
      return;
    }
    loadHistory(dialogId, VIEWER_ID.value, agentKeyOf(dialogId), kind === 'single' ? key : undefined, force, true);
  }
  // 收束重拉入口（分区相关性门控在此：空壳分区不预拉）。cr-2225 2026-12-30 起
  // 注入帧不再经此路径（正文由 context/journaled 落盘确证帧按锚补入），500ms
  // 去抖定时器随之退役。
  function scheduleSettlementReload(dialogId: DialogId, conversationId: string | undefined) {
    const target = dialogs.value[dialogId];
    if (target !== undefined && target.status === 'idle') return;
    runSettlementReload(dialogId, conversationId);
  }
  /** 注入卡正文按需拉取（cr-2164）：载入窗口（直播帧已到、context/journaled
   *  落盘确证帧未到 / 丢失）内卡无正文；用户点开载入中的卡 → 不受指纹短路，
   *  立即强制重拉该分区首屏，同锚吸收 contextContent 后展开体自然到位
   *  （journal 落账先于用户反应，权威行已在）。cr-2225 后 = 丢帧兜底。 */
  function loadInjectBodies(agent: string | undefined, conversationId: string | undefined): void {
    const rk = routeDialog(frameAgentId(agent), conversationId);
    if (!rk) return;
    runSettlementReload(rk.dialogId, conversationId, true);
  }

  /** 收敛指定分区到服务端权威（切回重拉与探针判死收敛共用写口）：force =
   *  禁用指纹短路（判死收敛必须拿到权威行；普通切回由 live 判定自动全量）。 */
  function convergeDialog(id: DialogId, force = false): void {
    const { kind, key } = parseDialogId(id);
    if (kind === 'group') return; // 群分区内容源 = post 行，无 run 临时态
    if (kind === 'pair' && !pairHasViewer(key)) {
      const [a, b] = key.split('|');
      void loadPairHistory(id, a, b, true); // 只读矩阵视角：直接重拉（无写口）
      return;
    }
    loadHistory(id, VIEWER_ID.value, agentKeyOf(id), kind === 'single' ? key : undefined, force, true);
  }

  // ── 悬挂流探针（「临时态等收束」体系的逃生口）──
  // 体系内大量「先临时、后权威」过渡由 after-run / run-settled 重拉收口——
  // 收尾帧永远缺席的悬挂 run（进程重启丢簿记 / 帧丢失无重连信号）会让占位
  // 与忙态无限期残留（发送看门狗只救「无占位」形态，有占位恒判活）。
  // 探针语义：streaming 分区静默超阈 → 查串行化门权威（conversation/stats
  // 的 runs 登记表）。计时器只触发、不定罪：判活（慢 run）刷新基线顺延再
  // 探；判死（登记表无此 run）关停全部临时态 + 强制收敛；RPC 失败不定罪
  // （后端不可达与悬挂不可区分，恢复归重连链路）。single 分会依赖激活时
  // 登记的目标 Agent（setSingleContext）——未登记键匹配不到至多误判死，
  // 代价仅一次收敛重拉（下一步边界自愈）。
  const STREAM_STALE_PROBE_MS = 180_000;
  const _staleProbe = new Map<DialogId, ReturnType<typeof setTimeout>>();

  function scheduleStaleProbe(id: DialogId): void {
    if (_staleProbe.has(id)) return;
    const timer = setTimeout(() => void onStaleProbeFire(id), STREAM_STALE_PROBE_MS);
    (timer as unknown as { unref?: () => void }).unref?.(); // node 下不阻塞进程退出
    _staleProbe.set(id, timer);
  }

  async function onStaleProbeFire(id: DialogId): Promise<void> {
    _staleProbe.delete(id);
    const d = dialogs.value[id];
    // 在途判据与挂载同口径：占位在场即探——run-started 丢失但
    // delta 已建占位的分区若在此早退，探针白挂。
    if (!d || !(d.streaming || d.rawMessages.some(m => m.isStreaming))) return;
    // 排程后又有活动（bump 刷新基线）→ 顺延到活动点起算的满阈值
    const idleFor = Date.now() - (d.lastStreamAt ?? 0);
    if (idleFor < STREAM_STALE_PROBE_MS) {
      const timer = setTimeout(() => void onStaleProbeFire(id), STREAM_STALE_PROBE_MS - idleFor);
      (timer as unknown as { unref?: () => void }).unref?.();
      _staleProbe.set(id, timer);
      return;
    }
    if (!isViewerDialog(id)) return; // 只读矩阵视角不探（无写口，刷新自愈）
    const baseline = d.lastStreamAt; // stats 往返期间新活动 → 放弃本次定罪
    let live = false;
    try {
      const stats = await rpc.call<{ running?: Array<{ agentId: string; conversationId: string }>; spawning?: string[] }>('conversation/stats');
      const { kind, key } = parseDialogId(id);
      const conv = kind === 'single' ? key : pairConversationKey(key); // 对桶 tilde 形
      // 定活口径单源：running ∪ spawning——超长拉壳窗不被探针补刀
      live = agentInFlight(stats, agentKeyOf(id), conv);
    } catch {
      return; // 后端不可达：不定罪（悬挂与断网不可区分，重连链 owns 恢复）
    }
    const dd = dialogs.value[id];
    if (!dd || !(dd.streaming || dd.rawMessages.some(m => m.isStreaming)) || dd.lastStreamAt !== baseline) return; // 等待期间已收尾/已新活动
    if (live) {
      dd.lastStreamAt = Date.now(); // 慢而活：基线重置，继续静默监听
      scheduleStaleProbe(id);
      return;
    }
    // 权威判死：关停全部临时态（消息级占位 + toolCalls 运行标记——探针
    // 判死后该分区一切运行态都是死行）+ 强制收敛到服务端真相
    closeAllStreaming(dd.rawMessages);
    closeRunningToolCalls(dd.rawMessages);
    dd.streaming = false;
    bump(id);
    convergeDialog(id, true);
  }
  /** 历史加载（Port B 直连）：session/history RPC + 轮次 offset → 消息游标换算；
   *  响应处理复用 onHistory（stale 判定/首屏合并/resume 补合全保留）。
   *  直答会话键 = pairKey(viewer, to)（与后端边界同款推导）；single = sid。 */
  function requestHistoryPage(to: string, session: string | undefined, srcOffset: number, reqId: string, force = false) {
    // 轮级分页直传：srcOffset 单位 = 用户轮（服务端 pageByTurns
    // 同口径）——不把轮 offset 换算成行 offset（limit=50 行 + 已服务行数
    // 游标）：那会让大 run 一页可能只含 1 轮、短回复一页 30 轮，页大小
    // 语义漂移；由服务端按轮精确切页。
    const conversationId = session ?? bucketKey(VIEWER_ID.value, to);
    // 视图档：im 档请求投递事实流（服务端 fold im 投影——
    // 终稿剥 steps/剔注入卡）；trace 缺省不带 view（chat 档——现状行为）
    const fpDialogId = session ? singleDialog(session) : directDialog(to);
    const viewKind = viewOf(fpDialogId) === 'im' ? 'im' : undefined;
    // 档位随 reqId 登记（响应侧校验；调用方已登记则同值幂等）
    histReqView.set(reqId, viewKind ?? 'trace');
    // fingerprint 短路：首屏请求带分区现有指纹——文件未变时
    // 服务端 unchanged 轻载荷，本地分区原样保留（内容仍是最新：切走期间的
    // 新消息经 WS 直播帧持续路由进分区，不依赖历史通道）。
    // 两条禁用短路：
    //   · live 分区（流式中/占位/未闭合工具行）——unchanged 会原样保留可能
    //     帧丢失的临时态（重连窗口漏扫/多端竞态），live 重入一律全量：切回
    //     时点 = 确定性收敛点，服务端真相覆盖本地（对齐合并归 mergeHistory）；
    //   · force（watchdog/悬挂探针判死后的收敛）——收敛请求必拿权威行。
    const fpd = srcOffset === 0 ? dialogs.value[fpDialogId] : undefined;
    const livePartition = !!fpd && (fpd.streaming
      || fpd.rawMessages.some(m => m.isStreaming || (m.role === 'tool' && !m.content)));
    const fp = fpd !== undefined && !force && !livePartition ? fpd.historyFingerprint : undefined;
    void rpc.call<{ records?: unknown[]; hasMore?: boolean; unchanged?: boolean; fingerprint?: string }>('session/history', {
      conversationId,
      turns: HISTORY_PAGE_SIZE,
      turnOffset: srcOffset,
      // 步摘要档：收起态只要小字段；展开链栏时按 run 懒加载全量
      steps: 'summary',
      ...(fp !== undefined ? { fingerprint: fp } : {}),
      ...(viewKind !== undefined ? { view: viewKind } : {}),
    })
      .then((r) => {
        // 档位校验：响应档位 ≠ 分区现档（切档前发出 / 切走后迟到）→
        // 整响应弃用。同档行集不同档互不兼容——错档合并会把轨迹行写进 IM
        // 分区（双视图切换的脏数据根因）；分区状态由新档请求自身收口。
        const reqView = histReqView.get(reqId) ?? 'trace';
        histReqView.delete(reqId);
        if (reqView !== viewOf(fpDialogId)) {
          histReqSentAt.delete(reqId);
          traceSwitch('resp-drop', `${fpDialogId} 档位不符（${reqView} ≠ ${viewOf(fpDialogId)}）reqId=${reqId.slice(-6)}`);
          return;
        }
        // 指纹命中：分区已是最新（status 回 ready；rawMessages 与分页状态原样
        // 保留——首屏在途期间它们本就未动）。迟到的旧首屏（同槽已有
        // 更新的在途请求——重入的 loadHistory）不碰分区：置 ready 会提前解开
        // 新请求的互斥，状态归新请求收口。
        if (r.unchanged === true) {
          histReqSentAt.delete(reqId);
          if (_historyReq[slotKey(session ?? to, reqView)] !== reqId) return;
          const d = dialogs.value[fpDialogId];
          if (d && (d.status === 'loading' || d.status === 'converging')) d.status = 'ready';
          if (d && typeof r.fingerprint === 'string') d.historyFingerprint = r.fingerprint;
          noteFirstPageSettled(d);
          return;
        }
        const records = (r.records ?? []) as Array<Record<string, unknown>>;
        // 首屏指纹入库（下此重入短路用；服务端旧版无指纹字段则保持 undefined
        // ——重入退化为普通全量，行为不变）
        if (srcOffset === 0 && typeof r.fingerprint === 'string') {
          const d = dialogs.value[fpDialogId];
          if (d) d.historyFingerprint = r.fingerprint;
        }
        onHistory({
          messages: toHistoryMessages(records as never, conversationId),
          agentId: to,
          ...(session ? { session } : {}),
          requestId: reqId,
          // 首屏/续拉身份 + 轮游标随请求显式携带（轮游标在途期间不预清，
          // 不能借「=== 0」兼任首屏判据）
          firstPage: srcOffset === 0,
          turnOffset: srcOffset,
          // 服务端分页回显：hasMore = offset+limit < total（原始记录
          // 口径，精确）。透传给 mergeHistory 优先于页内 viewer 消息数
          // 启发式——single 机制驱动会话（timer/goal/子 Agent 接力）尾部
          // 整页可无 viewer 消息，启发式误判「没有更早历史」→ 上翻续拉
          // 被 hasMore 守卫挡死（single 会话只见尾部消息）。
          ...(typeof r.hasMore === 'boolean' ? { serverHasMore: r.hasMore } : {}),
        });
      })
      .catch((err: unknown) => {
        logger.warn('[FeedStore] 历史加载失败', err);
        const reqView = histReqView.get(reqId) ?? 'trace';
        histReqView.delete(reqId); // 失败路径同清档位表
        const dialogId = session ? singleDialog(session) : directDialog(to);
        // 被更新的在途请求顶掉的旧请求失败：不碰分区（置 ready 会提前解开新
        // 请求的互斥），状态归新请求收口。本地行与分页状态在途期间未动，失败
        // 无需回滚
        const d = dialogs.value[dialogId];
        if (_historyReq[slotKey(session ?? to, reqView)] === reqId) {
          if (d && (d.status === 'loading' || d.status === 'converging')) d.status = 'ready';
          if (srcOffset === 0) noteFirstPageSettled(d);
        }
        // 首屏失败重试一次：静默 ready + 空会话 = 刷新后
        // 「没回放前面 steps」的主要形态（run 进行中 journal 回放全依赖此
        // 请求）。重试复用同 reqId（stale 守卫天然放行）；再失败维持静默
        // ——切会话/收束 settlement 会再拉。
        if (srcOffset === 0) {
          setTimeout(() => {
            const dd = dialogs.value[dialogId];
            if (dd && dd.status !== 'loading') requestHistoryPage(to, session, 0, reqId);
          }, 800);
        }
      });
  }

  /** 首屏装载入口（切会话 / 重连对账 / 收束收敛共用）。分页状态（hasMore /
   *  轮游标）在途期间不动：
   *  它们是落地状态，由应答结局定稿——整体替换落地归零（mergeHistory）、
   *  更早页保留时原样、unchanged / 失败时本地行未动故状态亦不动。在途互斥
   *  由 status 挡（loadMoreHistory 不与对账竞写）。 */
  function loadHistory(dialogId: DialogId, from: string, to: string, session?: string, force = false, silent = false) {
    const d = ensureById(dialogId);
    d.status = silent ? 'converging' : 'loading';
    const key = session ?? to;
    const reqId = uid('histreq');
    // 请求身份含视图档（slotKey）——异档在途请求不互踩
    const vk = viewOf(dialogId);
    _historyReq[slotKey(key, vk)] = reqId;
    histReqView.set(reqId, vk);
    histReqSentAt.set(reqId, performance.now());
    traceSwitch('req', `首屏 ${dialogId} reqId=${reqId.slice(-6)}${force ? '（强制）' : ''}`);
    requestHistoryPage(to, session, 0, reqId, force);
  }

  /**
   * 步懒加载：链栏展开时按 run 拉全量 steps，换身该 run 的摘要
   * 行（stepsLazy 标记——服务端 steps:'summary' 投影展开）。匹配键：
   * assistant 行 = stepId（v2 步恒带；缺席按 run 内步序兜底）；tool 行 =
   * tool_call_id。换身面：assistant 行 content/thinking/toolCalls[].arguments；
   * tool 行 content（= tc.result——buildTurns 回填到 assistant.toolCalls）
   * + arguments。清 stepsLazy。同 run 重复展开：已无 stepsLazy 行即短路。
   */
  async function loadRunSteps(run: string): Promise<void> {
    // 按 run 扫分区定位（同一 run 只在一个分区——UI 层不持分区键，只传 run）
    let hit: { dialogId: DialogId; d: DialogFeed; lazyIds: string[] } | undefined;
    for (const [id, dd] of Object.entries(dialogs.value) as Array<[DialogId, DialogFeed | undefined]>) {
      if (dd === undefined) continue;
      const ids = dd.rawMessages.filter((m) => m.runId === run && m.stepsLazy === true).map((m) => m.id);
      if (ids.length > 0) { hit = { dialogId: id, d: dd, lazyIds: ids }; break; }
    }
    if (hit === undefined) return;
    const { dialogId, d } = hit;
    const lazyIds = hit.lazyIds;
    // 会话键推导与 requestHistoryPage 同词表（single = session 键 / direct = 对桶键）
    const parsed = parseDialogId(dialogId);
    const conversationId = parsed.kind === 'single' ? parsed.key : bucketKey(VIEWER_ID.value, agentKeyOf(dialogId));
    const r = await rpc.call<{ steps?: Array<{ stepId?: string; content?: string; reasoning?: string; toolCalls?: Array<{ id?: string; arguments?: string; result?: unknown }> }> }>('session/steps', { conversationId, run });
    const steps = r.steps ?? [];
    if (steps.length === 0) return;
    const byStepId = new Map<string, number>();
    steps.forEach((s, i) => { if (s.stepId) byStepId.set(s.stepId, i); });
    const tcOf = new Map<string, { arguments?: string; result?: unknown }>();
    for (const s of steps) for (const tc of s.toolCalls ?? []) if (tc.id) tcOf.set(tc.id, tc);
    let stepCursor = 0;
    for (const id of lazyIds) {
      const slot = d.slotOf.get(id);
      if (slot === undefined || slot >= d.rawMessages.length) continue; // 槽位漂移防御（revise 换身不改 id，正常不达）
      const m = d.rawMessages[slot];
      if (m.id !== id) continue;
      if (m.role === 'tool') {
        const tc = m.tool_call_id !== undefined ? tcOf.get(m.tool_call_id) : undefined;
        if (tc === undefined) continue;
        // content 与 historyRowToChatMessage 同款 string 化（对象 result → JSON
        // 文本——ToolMessage parseToolResult 读字符串）
        const resultText = typeof tc.result === 'string' ? tc.result : tc.result == null ? '' : JSON.stringify(tc.result);
        reviseMsg(dialogId, id, (x) => ({ ...x, content: resultText, arguments: tc.arguments !== undefined ? parseToolArgs(tc.arguments) : x.arguments, stepsLazy: undefined }));
        continue;
      }
      const idx = m.stepId !== undefined ? byStepId.get(m.stepId) : stepCursor;
      const s = idx !== undefined ? steps[idx] : undefined;
      if (m.stepId === undefined) stepCursor++;
      if (s === undefined) continue;
      reviseMsg(dialogId, id, (x) => ({
        ...x,
        content: s.content ?? x.content,
        thinking: s.reasoning || undefined,
        reasoning_content: s.reasoning || undefined,
        // toolCalls 只换 arguments（契约形 OpenAI：function.arguments——result
        // 不在此字段：历史 tool 行 content = tc.result，buildTurns 回填到
        // assistant.toolCalls）
        toolCalls: (x.toolCalls ?? []).map((tc) => {
          const full = tcOf.get(tc.id);
          if (full === undefined) return tc;
          return { ...tc, function: { ...tc.function, arguments: full.arguments ?? tc.function.arguments } };
        }),
        stepsLazy: undefined,
      }));
    }
  }

  /** 视图档设置（显式目标档——头部视图选择器按值派发，同档重选 no-op）：
   *  trace（轨迹——run 因果，现状 UI）/ im（投递事实流——fold im 档）。
   *  换档 = 重拉首屏（行键族同源：im 行与 trace 行同 turnId/run——
   *  mergeHistory 双键去重换血，直播行不动）。仅 pair/single 分区
   *  （group 分区内容源 = post 行，IM 即现状）。 */
  function setViewMode(dialogId: DialogId, mode: ViewMode): void {
    const { kind, key } = parseDialogId(dialogId);
    if (kind === 'group') return;
    const d = dialogs.value[dialogId];
    if (!d || d.viewMode === mode) return;
    d.viewMode = mode;
    d.historyFingerprint = undefined; // 换档必全量——指纹是 chat 档行的指纹
    // 换投影 = 换血：首屏只拉 HISTORY_PAGE_SIZE 条，其余靠 mergeHistory
    // 保留本地行——不先清场会让轨迹档的带 steps 行残留在 IM 档（「思考过程 · N 步」
    // 折叠链照显）。resetDialog 清空后首屏重建，两档各自纯净。
    // 换档只换内容投影，不改「run 是否在途」——resetDialog 会连带
    // 清 streaming/相位戳/工具在途集（那是给淘汰/归档清场用的），切档后现场
    // 态必须原样恢复，否则 dock 在切档瞬间熄灭、且若落在长工具窗口（只有
    // progress 帧）会持续熄灭到下一步。
    const live = { streaming: d.streaming, phase: d.phase, tools: _toolActive.get(dialogId) };
    resetDialog(dialogId);
    d.streaming = live.streaming;
    d.phase = live.phase;
    if (live.tools) _toolActive.set(dialogId, live.tools);
    if (kind === 'pair' && !pairHasViewer(key)) {
      void loadPairHistory(dialogId, key.split('|')[0], key.split('|')[1], true);
      return;
    }
    loadHistory(dialogId, VIEWER_ID.value, agentKeyOf(dialogId), kind === 'single' ? key : undefined, true);
  }
  function loadMoreHistory(dialogId: DialogId) {
    const d = dialogs.value[dialogId];
    if (!d || d.status === 'loading' || d.status === 'converging' || !d.hasMore) return;
    // 寻址与 loadHistory 同词表（historyKeyOf）
    const to = historyKeyOf(dialogId);
    const session = parseDialogId(dialogId).kind === 'single' ? to : undefined;
    d.status = 'loading';
    const reqId = uid('histreq');
    const vk = viewOf(dialogId);
    _historyReq[slotKey(to, vk)] = reqId;
    histReqView.set(reqId, vk);
    histReqSentAt.set(reqId, performance.now());
    // 下一页起点现算：游标 = 已落地页，合并落地才推进（onHistory）
    const turnOffset = (_historyOffset[to] || 0) + HISTORY_PAGE_SIZE;
    traceSwitch('req-more', `offset=${turnOffset} ${dialogId} reqId=${reqId.slice(-6)}`);
    requestHistoryPage(to, session, turnOffset, reqId);
  }
  function mergeHistory(dialogId: DialogId, msgs: ChatMessage[], isFirstPage: boolean, serverHasMore?: boolean): DialogFeed | null {
    const d = dialogs.value[dialogId];
    if (!d) return null;
    const mergeT0 = performance.now();
    d.status = 'ready';
    // 更早页保留：首屏只换首屏区间——已上翻续拉加载的更早页行原位
    // 保留（run 收束重拉 / 重连对账 / 切回重入若整体替换：「上翻阅读中收束
    // → 历史塌回最近一页」）。连续性判据见 olderPrefixOf；无重叠 = 无法对齐 →
    // 整体替换。
    const older = isFirstPage ? olderPrefixOf(msgs, d.rawMessages) : [];
    if (older.length === 0) {
      // hasMore 判定：服务端回显（轮级分页 hasMore，精确）优先；旧后端无回显
      // 时回落页内 viewer 消息数启发式（≥5 条 = 可能还有）。
      d.hasMore = serverHasMore !== undefined
        ? serverHasMore
        : msgs.filter(m => m.agent_id === VIEWER_ID.value).length >= HISTORY_PAGE_SIZE;
      // 首屏整体替换 = 分区重建：轮游标归零（落地时定稿）
      if (isFirstPage) _historyOffset[historyKeyOf(dialogId)] = 0;
    }
    // older 在场（首屏重载 + 更早页保留）：分页状态原样——游标 / hasMore 描述
    // 「已加载的全部页」，首屏重载不改变；新轮追加造成的页界漂移由续拉页的
    // 重叠去重吸收。
    // 首屏整体替换前，保留活跃 run 的直播行。直播行是工具结果的【唯一】载体
    // ——后端 run 进行中只落 partial 检查点行（result 恒 null，结果在收束行
    // 才落盘），整体替换若丢直播行：已完成步的工具卡永久转圈、续流新步正常
    // OK——同名工具连排时视觉即"同一调用两张卡"。
    // 保留范围 = 本 run 全部直播行（最后一条 viewer 消息之后，不只流式占位
    // ——已完成步的直播结果同样只在内存里）；历史页中同 run 的行按键识别
    // 剔除，防同一调用两张卡。
    let streamingTail: ChatMessage[] = [];
    let strayAnchored: ChatMessage[] = []; // 有锚直播事件行：不在直播尾、历史也无同锚（cr-2223）
    if (isFirstPage) {
      // run 进行中判定：分区流式标志或任何流式占位/未闭合工具行（onStepEnd
      // 在步间短暂置 false——工具执行窗口内靠占位兜住）
      const inFlight = d.streaming
        || d.rawMessages.some(m => m.isStreaming || (m.role === 'tool' && !m.content));
      if (inFlight) {
        let lastUserIdx = -1;
        for (let i = d.rawMessages.length - 1; i >= 0; i--) {
          if (d.rawMessages[i].agent_id === VIEWER_ID.value) { lastUserIdx = i; break; }
        }
        // 直播尾整体保留，不按 run 键剔注入卡（cr-2222 撤销 cr-2221 过滤）：帧先于
        // 落盘，重拉时直播卡可能是唯一载体——权威行可见后同锚吸收；在途登记键有损
        //（切档 / 恢复快照 / 隐藏轮覆盖），按它剔卡即吞卡。宁重不丢。
        streamingTail = d.rawMessages.slice(lastUserIdx + 1);
        // ── 键控单机制：直播/历史合并对齐只认身份键 ──
        // 键族 = 注入行 injectionId（→persistedMsgId 同锚）/ 工具行
        // tool_call_id / agent 步行 stepId（absorbLongerInto 长度取胜回写保
        // 全内容）。缺键历史行不猜——保留至收束（run/settled delay=0）重拉换
        // 权威行（宁重不丢）。
        const liveIds = new Set(streamingTail.map(m => m.tool_call_id).filter((x): x is string => !!x));
        const liveStepIds = new Map<string, ChatMessage>();
        for (const m of streamingTail) {
          if (m.role === 'agent' && typeof m.stepId === 'string' && m.stepId) liveStepIds.set(m.stepId, m);
        }
        // 长度取胜回写（换身式）：journal 全量比直播占位长（断线
        // 丢帧）时把完整内容搬进占位——占位是唯一流式载体（后续 delta 只认
        // 它），历史行丢弃后其内容必须在此保全，否则本步只剩部分内容。
        // 返回新身（不可变消息），调用方经 reviseMsg 写回分区并刷新索引。
        const absorbLongerInto = (hit: ChatMessage, hist: ChatMessage): ChatMessage => {
          const histThinking = hist.thinking ?? hist.reasoning_content ?? '';
          let next = hit;
          if (histThinking.length > (hit.thinking ?? hit.reasoning_content ?? '').length) {
            next = { ...next, thinking: histThinking || hit.thinking, reasoning_content: histThinking || hit.reasoning_content };
          }
          if (hist.content.length > hit.content.length) next = { ...next, content: hist.content };
          return next;
        };
        // 同锚注入行吸收（换身式）：注入行正文的唯一载体 = 历史
        // 行（直播帧按瘦身纪律不广播 contextContent）——同锚命中不能只丢历
        // 史行，须先把 contextContent 补进直播行（否则 run 存续期间注入卡裸
        // label、点击无反应）。
        const liveEventById = new Map<string, ChatMessage>();
        for (const m of streamingTail) {
          if (m.role === 'event' && m.persistedMsgId) liveEventById.set(m.persistedMsgId, m);
        }
        // 同锚无键终稿行不丢弃——宁重不丢。
        msgs = msgs.filter(m => {
          // 注入行：injectionId 贯通——同锚即同一份注入事实，直播行承载位
          // 次，历史行丢弃；正文吸收先行（历史值不回卷直播值）。
          if (m.role === 'event' && m.persistedMsgId && liveEventById.has(m.persistedMsgId)) {
            const live = liveEventById.get(m.persistedMsgId);
            // 附件同吸收（注入卡图片面——历史行是附件唯一载体，同 contextContent）
            if (live && ((m.contextContent !== undefined && live.contextContent === undefined) || (m.files !== undefined && live.files === undefined))) {
              const swapped = reviseMsg(dialogId, live.id, (x) => ({
                ...x,
                ...(x.contextContent === undefined && m.contextContent !== undefined ? { contextContent: m.contextContent } : {}),
                ...(x.files === undefined && m.files !== undefined ? { files: m.files } : {}),
              }));
              if (swapped) liveEventById.set(m.persistedMsgId, swapped);
            }
            return false;
          }
          if (m.role === 'tool' && m.tool_call_id && liveIds.has(m.tool_call_id)) return false;
          if (m.role === 'agent' && Array.isArray(m.toolCalls)
            && (m.toolCalls as any[]).some(tc => tc?.id && liveIds.has(tc.id))) return false;
          // 步行：stepId 同键 = 同一步的 journal 投影，直播载体续流——直接
          // 丢弃历史行（absorbLongerInto 保全内容）。
          if (m.role === 'agent' && m.stepId && liveStepIds.has(m.stepId)) {
            const live = liveStepIds.get(m.stepId)!;
            const swapped = reviseMsg(dialogId, live.id, (x) => absorbLongerInto(x, m));
            if (swapped) liveStepIds.set(m.stepId, swapped);
            return false;
          }
          // 缺键历史行：不猜——保留（收束重拉 delay=0 兜底换权威行）。
          return true;
        });
      }
      // 有锚直播事件行的保留不以 run 在途为门（cr-2223）：帧先于落盘，非在途
      // 重拉（兄弟 run 收束 delay=0 / 探针收敛 / 切回）可能落在权威行可见之前——
      // 按锚判：同锚历史行到场即让位（历史行自带正文；在途分支已吸收），否则
      // 保留（唯一载体）。尾部之外（更早轮）的同类行同口径。
      const tailIds = new Set(streamingTail.map((m) => m.id));
      const incomingAnchors = new Set<string>();
      for (const m of msgs) if (m.role === 'event' && m.persistedMsgId) incomingAnchors.add(m.persistedMsgId);
      strayAnchored = d.rawMessages.filter((m) => m.role === 'event' && m.persistedMsgId !== undefined
        && !incomingAnchors.has(m.persistedMsgId) && !tailIds.has(m.id));
    }
    // 首屏未落盘 viewer 消息保护（新会话发送后切走再切回，用户消息会丢失）：
    // 本地已上屏的 viewer 气泡若 incoming 中无同内容行
    // （后端 record+flushBestEffort 异步——首次 flush 前 records() 读不到），
    // 整体替换会把它吃掉，直到收束 settlement 重拉才回来——中途整段缺失。
    // 保护范围 = streamingTail 锚点（最后一条 viewer 消息）本身：run 进行中
    // 它必然是本 run 的触发消息；run 空闲时（切回快于落盘的窗口）同样以
    // 内容比对为准。比对规格与 showOwnEcho/mergeResumeSnapshot 一致：
    // splitAttachmentLines 剥 [附件] 行后的正文。
    // 只保护本地行（persistedMsgId 缺席——chatStore 发送时刻意不设）：带服务端
    // 锚的行来自历史页 = 已落盘，不在首屏只因分页（切走期间追加整页以上的轮，
    // 页界漂移把它挤出首屏）——复制保护会在整体替换后留下一条无锚副本，上翻
    // 到它真正的页时双现。
    // 身份互认：webui 运营者前台的发言经入站链落账，服务端恒无 viewer 行
    // ——同一事实的形态是通信卷 im-inbound 卡（payload.platformMessageId
    // = 本地行 id）。只认 viewer 行会让判定会话里本地「介入」气泡被保护拷贝、
    // 与入站卡双现。入站卡已在页内 = 已落盘，同样不拷贝。
    if (isFirstPage) {
      let anchor: ChatMessage | null = null;
      for (let i = d.rawMessages.length - 1; i >= 0; i--) {
        if (d.rawMessages[i].agent_id === VIEWER_ID.value) { anchor = d.rawMessages[i]; break; }
      }
      if (anchor && anchor.persistedMsgId === undefined) {
        const anchorText = splitAttachmentLines(anchor.content).content;
        const anchorId = anchor.id;
        const inIncoming = msgs.some(m =>
          (m.agent_id === VIEWER_ID.value
            && splitAttachmentLines(m.content).content === anchorText)
          || inboundEchoIdOf(m) === anchorId);
        if (!inIncoming) {
          const copy = { ...anchor };
          (copy as any).persistedMsgId = undefined; // 本地行无服务端 id：防与后续历史行去重互吞
          // 按 timestamp 插入正确位置（防首条消息错位）：run 进行中
          // 保护拷贝其后接 streamingTail，尾部即正确；run 空闲时（streamingTail
          // 空、后端 flush 延迟窗口的首屏合并）incoming 里可能已有更晚的行
          //（agent 收束行已落盘而 viewer 行 flush 未完成）——无条件追加尾部
          // 会把「首条 user 消息」渲染到会话末尾。找首条晚于 anchor 的消息
          // 插到其前；都更早（anchor 最新）→ 尾部。
          const anchorTs = (anchor as any).timestamp ?? 0;
          let insertAt = msgs.length;
          for (let i = 0; i < msgs.length; i++) {
            const ts = (msgs[i] as any).timestamp ?? 0;
            if (ts > anchorTs) { insertAt = i; break; }
          }
          msgs = [...msgs.slice(0, insertAt), copy, ...msgs.slice(insertAt)];
        }
      }
    }
    // 更早页保留时按续拉语义并集（首屏在前、更早页在后，去重 + 时序排序）
    const deduped = mergeHistoryPage(msgs, older.length > 0 ? older : d.rawMessages, isFirstPage && older.length === 0);
    // 直播尾重取：filter 期间的吸收换身写进了分区槽位——
    // streamingTail 是换身前的旧引用切片，须按 id 重取新身防吸收丢失
    const tailFresh = streamingTail.map((m) => d.rawMessages[d.slotOf.get(m.id) ?? -1]?.id === m.id
      ? d.rawMessages[d.slotOf.get(m.id)!] : m);
    // 首屏：历史块 + 活跃 run 直播尾按**时间序**归并——原样拼接会把
    // 直播期已上屏的注入行整体押到历史块之后（注入卡「始终在最下方」的根因）
    const tailKept = isFirstPage && tailFresh.length > 0 && !deduped.some(m => m.isStreaming)
      ? mergeTimeOrdered(deduped, tailFresh)
      : deduped;
    // 有锚直播事件行（cr-2223）不受在途门约束：按时刻归并进结果，同锚历史行到场即让位
    const nextRaw = isFirstPage && strayAnchored.length > 0 ? mergeTimeOrdered(tailKept, strayAnchored) : tailKept;
    d.rawMessages = nextRaw.map(freezeMsg);
    rebuildSlots(d);
    // 行级 seq 水位维护：页内 max(seq) 只增不减（重放/回退页不拉低水位）
    for (const m of nextRaw) {
      if (typeof (m as { seq?: unknown }).seq === 'number') {
        const s = (m as { seq: number }).seq;
        if (d.historySeqHigh === undefined || s > d.historySeqHigh) d.historySeqHigh = s;
      }
    }
    // 首屏落地：重置 resume 合并标记（切走再切回/刷新竞态后允许按快照重新
    // 合并）+ 收口计数（视图侧补判顶部阈值）
    if (isFirstPage) {
      resumeMerged.delete(dialogId);
      noteFirstPageSettled(d);
    }
    bump(dialogId);
    maybeEvict(); // 热集增长主路径——首屏/续拉合并后对账淘汰
    traceSwitch('merge', `${dialogId} ${isFirstPage ? '首屏' : '续拉'}${older.length > 0 ? `（保留更早页 ${older.length} 条）` : ''} → ${nextRaw.length} 条，merge 耗时 ${(performance.now() - mergeT0).toFixed(1)}ms`);
    return d;
  }

  /** 对外单值：当前活跃 dialog 的加载态（兼容旧接口）。加载态三档：
   *  'loading'     = 用户可见加载（切会话首屏装载/上翻分页）——点亮「加载历史消息」
   *                 指示器与装载 watch；
   *  'converging'  = 后台静默收敛——run 收束/settlement/重连/链路重同步
   *                 的首屏重拉对账。此时消息内容已在屏上，对用户而言没有「正在
   *                 加载」的事实：不点亮指示器、不触发滚底/自动续拉，行为与
   *                 ready 等价。互斥锁语义保留（≠'ready' 即挡 loadMoreHistory），
   *                 收敛在途时上翻分页不与后台对账竞写 offset。
   *  'idle'/'ready' = 无在途请求。 */
  const loadingHistory = computed(() => activeDialog.value?.status === 'loading');
  const hasMoreHistory = computed<boolean>(() => activeDialog.value?.hasMore ?? false);

  // ── 群组历史（REST /api/groups/:id/history，分页：最新 50 + 上翻更早）──
  async function loadGroupHistory(dialogId: DialogId, groupId: string) {
    const d = ensureById(dialogId);
    d.status = 'loading';
    // 记录 fetch 起点：期间到达的实时消息（WS group.message push）在整体替换时
    // 会被旧快照吞掉（凭空消失）——摘出活尾部追加到新页之后
    const preLen = d.rawMessages.length;
    try {
      const data = await fetchGroupHistory(groupId, 0, 50, rpc);
      const msgs = data.messages.map(m => historyRowToChatMessage(m, { idPrefix: 'grp' }));
      const liveTail = d.rawMessages.slice(preLen);
      // 更早页保留（同 mergeHistory）：已上翻加载的更早页不随首屏重载丢弃
      const older = olderPrefixOf(msgs, d.rawMessages);
      // 活尾部与新页双键去重后时序归并（群行历史/直播同键 =
      // requestId——fetch 窗口内已上屏且已落账的行不双显）
      d.rawMessages = mergeHistoryPage(msgs.map(freezeMsg), [...older, ...liveTail], false);
      rebuildSlots(d);
      d.offset = older.length + msgs.length; // 已加载行数（含保留的更早页）
      if (older.length === 0) {
        // 只有拉满一页才可能还有更早历史；空群聊/短群聊 hasMore=false，
        // 避免 direct 自动续拉逻辑在群聊空态无限递归（ConversationView 已另加守卫）。
        d.hasMore = msgs.length >= GROUP_HISTORY_PAGE_SIZE;
      }
      d.status = 'ready';
      bump(dialogId);
      maybeEvict(); // 群历史整页装载同样计入热集
    } catch {
      d.status = 'ready';
    }
    noteFirstPageSettled(d);
  }

  /** 上翻加载更早群组历史：前插并返回新增消息（调用方负责保持滚动位置） */
  async function loadOlderGroupHistory(dialogId: DialogId, groupId: string): Promise<ChatMessage[] | null> {
    const d = dialogs.value[dialogId];
    if (!d || d.status === 'loading' || !d.hasMore) return null;
    try {
      const data = await fetchGroupHistory(groupId, d.offset, 50, rpc);
      const older = data.messages.map(m => historyRowToChatMessage(m, { idPrefix: 'grp' }));
      if (older.length > 0) {
        d.rawMessages = [...older.map(freezeMsg), ...d.rawMessages];
        rebuildSlots(d);
        d.offset += older.length;
        bump(dialogId);
      }
      return older;
    } catch {
      return null;
    }
  }

  // ── pair（Agent 会话对只读视角）：REST /api/history 分页灌入分区 ──
  const PAIR_HISTORY_PAGE_SIZE = 50;

  /** 加载会话对历史（首屏：整体替换；a/b 端点任意顺序；im 档透传）。
   *  member 流形态（对话键 = gid~member 原序——键库规格 member 恒最右，
   *  不能过 sort 重排）经 convKey 直传寻址。 */
  async function loadPairHistory(dialogId: DialogId, a: string, b: string, silent = false, convKey?: string) {
    const d = ensureById(dialogId);
    d.status = silent ? 'converging' : 'loading';
    // 请求时档位快照——响应落地前再比对（首屏是整体替换，异档
    // 响应会整段覆盖本档行集；pair 面与 single/direct 面同款竞态）
    const reqView = d.viewMode;
    try {
      const data = await fetchPairHistory(a, b, PAIR_HISTORY_PAGE_SIZE, 0, rpc, d.viewMode === 'im' ? 'im' : undefined, convKey);
      if (viewOf(dialogId) !== reqView) return; // 档位已变：整响应弃用
      const msgs = data.messages.map(m => historyRowToChatMessage(m, { idPrefix: 'pair', fallbackAgentId: a }));
      // 更早页保留（同 mergeHistory）：已上翻加载的更早页不随首屏重载丢弃
      const older = olderPrefixOf(msgs, d.rawMessages);
      d.rawMessages = older.length > 0
        ? mergeHistoryPage(msgs.map(freezeMsg), older, false)
        : msgs.map(freezeMsg);
      rebuildSlots(d);
      d.offset = older.length + msgs.length; // 已加载行数（含保留的更早页）
      if (older.length === 0) d.hasMore = msgs.length >= PAIR_HISTORY_PAGE_SIZE;
      d.status = 'ready';
      bump(dialogId);
    } catch {
      d.status = 'ready';
    }
    noteFirstPageSettled(d);
  }

  /** 上翻加载更早会话对历史：前插并返回新增消息（调用方保持滚动位置）；
   *  convKey = 成员流原序键透传 */
  async function loadOlderPairHistory(dialogId: DialogId, a: string, b: string, convKey?: string): Promise<ChatMessage[] | null> {
    const d = dialogs.value[dialogId];
    if (!d || d.status === 'loading' || d.status === 'converging' || !d.hasMore) return null;
    const reqView = d.viewMode; // 档位快照（同 loadPairHistory）
    try {
      const data = await fetchPairHistory(a, b, PAIR_HISTORY_PAGE_SIZE, d.offset, rpc, d.viewMode === 'im' ? 'im' : undefined, convKey);
      if (viewOf(dialogId) !== reqView) return null;
      const older = data.messages.map(m => historyRowToChatMessage(m, { idPrefix: 'pair', fallbackAgentId: a }));
      if (older.length > 0) {
        d.rawMessages = [...older.map(freezeMsg), ...d.rawMessages];
        rebuildSlots(d);
        d.offset += older.length;
        bump(dialogId);
      }
      return older;
    } catch {
      return null;
    }
  }

  /** 群成员轨迹下钻：开 pair 只读视角承载成员流（gid~member
   *  原序键——键库规格 member 恒最右，sort 重排会指错目录）。分区键 =
   *  pairDialog(gid, member)——g- 前缀与真实 agent 对桶不撞（键库 group
   *  词形）。渲染复用 pair 只读面（思维链/工具卡/折叠栏全套）。 */
  async function openMemberStream(gid: string, member: string): Promise<void> {
    const dialogId = pairDialog(gid, member);
    await loadPairHistory(dialogId, gid, member, false, gid + '~' + member);
  }

  // ── 流式内部助手 ──
  function newAssistant(agentId: string): ChatMessage {
    return { id: uid('asst'), role: 'agent', content: '', isStreaming: true, timestamp: Date.now(), agent_id: agentId };
  }
  function markActive() { turnInProgress.value = true; }
  function scheduleDone(msgs: ChatMessage[]) {
    if (pendingDoneTimer) clearTimeout(pendingDoneTimer);
    pendingDoneTimer = setTimeout(() => {
      pendingDoneTimer = null;
      if (!lastStreaming(msgs, 'agent')) turnInProgress.value = false;
    }, TURN_DONE_DELAY);
  }

  // ── 流式事件处理（操作 rawMessages，派生自动反映）──
  // active 参数 = 事件是否属于当前查看的 Agent：仅门控【全局 UI 信号】
  // （turnInProgress / lastRunEndAt / archivePending）；dialog 分区状态
  // （streaming 标志 / 流式占位 / 收尾关闭）必须与查看上下文无关地处理——
  // 生命周期开/关事件若按"当前查看的 Agent"门控，用户在运行中途切换会话后
  // 谓词结果改变，stepEnd/chatEnd 被跳过 → 分区 streaming 永远为 true
  // （表现为列表头像光环不熄灭）。
  /** 身份贯通：run/step 身份键对（事件 meta / carrier 索引的公共形状；缺键 = 旧后端帧） */
  type StepKeys = { runId?: string; stepId?: string };

  function onStepStart(id: DialogId | null, active: boolean, stepKeys?: StepKeys) {
    if (!id) return;
    if (active) markActive();
    const d = ensureById(id);
    d.streaming = true;
    // 重复 step.start（WS 重连重放/事件重发）不追加第二个空占位——
    // 空占位叠加即"测/测试双气泡"问题的另一入口
    const msgs = d.rawMessages;
    const last = msgs.at(-1);
    let asst: ChatMessage;
    if (last && last.role === 'agent' && last.isStreaming && !last.content && !(last.thinking || last.reasoning_content)) {
      asst = last; // 复用既有空占位（重放）
    } else {
      asst = newAssistant(agentKeyOf(id));
      // run 前端起点转驻消息（run-started 已设分区态；占位 timestamp 被
      // 校准差分复用为「轮首」——用 runStartAt 而非建占位时刻，吸收
      // run-started → step-started 的投递间隔）
      asst.runStartAt = d.runStartAt;
      pushMsg(d, asst);
    }
    // 身份贯通：stepId 驻留载体 + carrier 索引登记（后续 delta 帧 O(1) 直达，
    // 不走 lastStreaming 位置扫描）。同一 run 的多步各自独立条目；重放
    //（同 stepId 已登记）保持原对象不换。
    if (stepKeys?.stepId) {
      if (!asst.stepId) asst = reviseMsg(id, asst.id, (x) => ({ ...x, stepId: stepKeys.stepId })) ?? asst;
      // runId 驻留载体（步帧 meta 恒带——stepId 前缀的显式形）。驻留后
      // buildTurns runsInWindow/lastTurn.runId 直读命中——直播窗口的 run
      // 键挂靠与同 run 拆轮豁免不依赖历史合并后的键补；turnId 派生 = run
      //（fold 投影同语义：run 承载行 = run）。
      if (stepKeys.runId && !asst.runId) {
        asst = reviseMsg(id, asst.id, (x) => ({ ...x, runId: stepKeys.runId, turnId: stepKeys.runId })) ?? asst;
      }
      const st = streamOf(streams, id);
      // 相位标志按步重置：StreamState 寿命延至 run 收束（delta-end 不丢弃
      // ——carrier 要活到步收束），sawReasoning/sawText/sawToolCall 若
      // 不在此清零，第二步起思考计时起点与 textBeforeTools 自判全部失效
      //（改造前每步全新 state 天然重置；同 stepId 重放不重置——相位沿用）
      if (st.phaseStepId !== stepKeys.stepId) {
        st.phaseStepId = stepKeys.stepId;
        st.sawReasoning = false;
        st.reasoningClosed = false;
        st.sawText = false;
        st.sawToolCall = false;
        st.reasoningStartAt = 0;
      }
      st.carrier.set(stepKeys.stepId, asst);
    }
    bump(id);
  }
  function onStepEnd(id: DialogId | null, data: any, active: boolean, stepKeys?: StepKeys) {
    if (!id) return;
    const d = ensureById(id);
    // 步终值 = 全量替换语义：最短转圈的延迟关闭须先强制收口，
    // 否则 onMessageEnd 的步终正文与本步工具卡关停不同帧
    flushSpinHolds(id);
    const msgs = d.rawMessages;
    // 身份贯通：优先按本步 stepId 定位载体（收束的就是发出它的那一步）；
    // miss 回落 lastStreaming（旧后端帧）。步收束即从 carrier 索引摘除
    // ——后续帧（下一步）不命中本条
    const st = streams.get(id);
    const asst = (stepKeys?.stepId && st?.carrier.get(stepKeys.stepId)) || lastStreaming(msgs, 'agent');
    if (asst) reviseMsg(id, asst.id, (x) => ({ ...x, isStreaming: false }));
    if (stepKeys?.stepId && st?.carrier) st.carrier.delete(stepKeys.stepId);
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'tool' && msgs[i].isStreaming) reviseMsg(id, msgs[i].id, (x) => ({ ...x, isStreaming: false }));
    }
    // streaming 是 run 级信号（忙态投递/停止按钮/光环）：本步带工具调用
    // → 工具即将执行、下一步必来，run 仍在途中不熄灭。后端 after-step
    // 先于工具执行——步边界熄灭会让整个工具执行窗口被判空闲（忙时
    // Enter 直插 next-step）。熄灭点 = 自然收束步（无工具调用）/ after-run
    // / 中断 / 错误——run 终止路径恒有边界帧兜底。
    if (!Array.isArray(data?.toolCalls) || data.toolCalls.length === 0) d.streaming = false;
    bump(id);
    if (data.interrupted) onInterrupted(id, active);
    if (active) scheduleDone(msgs);
  }
  /** 身份贯通：流式帧 meta → stepKeys（缺键返回 undefined——回落启发式路径） */
  function stepKeysOf(m: any): StepKeys | undefined {
    const sid = typeof m?.stepId === 'string' && m.stepId ? m.stepId : '';
    if (!sid) return undefined;
    const rid = typeof m?.runId === 'string' && m.runId ? m.runId : undefined;
    return { runId: rid, stepId: sid };
  }
  /** 身份贯通：按键取步载体——命中 O(1)；miss（step-started 丢失/旧后端帧）
   *  回落 lastStreaming 并把键补登记（后续帧恢复快路径）。 */
  function carrierOf(id: DialogId, st: StreamState | undefined, stepId: string | undefined): ChatMessage | null {
    const msgs = dialogs.value[id]?.rawMessages;
    if (!msgs) return null;
    if (stepId && st?.carrier) {
      const hit = st.carrier.get(stepId);
      if (hit) return hit;
    }
    const fallback = lastStreaming(msgs, 'agent');
    // 跨步冒领防护：回落命中【驻留了别步 stepId】的载体 = 步边界
    // 乱序形态（上一步收束帧 step/journaled 丢失/迟到，下一步 delta 已另
    // 立载体在流）——不冒领不登记：终值帧（onMessageEnd）打到他步载体上
    // 会以全量替换把两个步的内容一并抹掉（「思考+正文消失、只剩工具卡」
    // 根因），增量帧会把本步内容追加进上一步气泡。返回 null 让调用方按
    // 无载体处理；残留载体的收口定格归 delta 前沿路径（惰性建卡处），
    // 此处不动在流的载体。无驻留键的载体（旧式流）仍可认领——无身份冲突。
    if (fallback && stepId && fallback.stepId !== undefined && fallback.stepId !== stepId) {
      return null;
    }
    if (fallback && stepId && st) {
      // 补登记：step-started 帧晚到/丢失时，首个 delta 把现有流式载体认作
      // 本步载体（与旧路径同判定面），后续帧走快路径
      const swapped = fallback.stepId ? fallback : reviseMsg(id, fallback.id, (x) => ({ ...x, stepId }));
      st.carrier.set(stepId, swapped ?? fallback);
      return swapped ?? fallback;
    }
    return fallback;
  }

  function onThinkingStart(id: DialogId | null, data: any, active = true, st?: StreamState, stepKeys?: StepKeys) {
    if (!id) return;
    // 全局 turnInProgress 只由当前查看会话的事件点亮（全局忙态指示：停止
    // 按钮/输入手势等；思维链折叠已不随流式收束翻转，与该信号无关）
    if (active) markActive();
    const msgs = ensureById(id).rawMessages;
    let asst = carrierOf(id, st, stepKeys?.stepId);
    if (asst && ((asst.thinking || asst.reasoning_content || '').trim())) {
      // 双 thinking.start（重连重放）：先关闭旧占位再开新占位——旧占位残留
      // isStreaming=true 会让派生 step 恒流式（思考消息恒「思考中」、dots 不灭）
      reviseMsg(id, asst.id, (x) => ({ ...x, isStreaming: false }));
      asst = newAssistant(agentKeyOf(id));
      pushMsg(ensureById(id), asst);
      if (stepKeys?.stepId && st) st.carrier.set(stepKeys.stepId, asst);
    }
    if (asst && data.label) reviseMsg(id, asst.id, (x) => ({ ...x, label: data.label }));
    bump(id);
  }
  function onThinkingUpdate(id: DialogId | null, data: any, st?: StreamState, stepKeys?: StepKeys) {
    if (!id) return;
    const asst = carrierOf(id, st, stepKeys?.stepId);
    if (asst) {
      const dd = data.delta ?? '';
      reviseMsg(id, asst.id, (x) => ({ ...x, thinking: (x.thinking ?? '') + dd, reasoning_content: (x.reasoning_content ?? '') + dd }));
    }
    bump(id);
  }
  function onThinkingEnd(id: DialogId | null, data: any, st?: StreamState, stepKeys?: StepKeys) {
    if (!id) return;
    const asst = carrierOf(id, st, stepKeys?.stepId);
    if (asst) reviseMsg(id, asst.id, (x) => ({ ...x, label: data.label || undefined }));
    bump(id);
  }
  /** 思考收束：按流内记录的思考相位起点（首个 reasoning 片到达时刻）定格
   *  「已思考 · XmYs」label 写到消息上——耗时随消息驻留分区 rawMessages，
   *  跨步重建/组件重挂载不丢失；无起点（WS 重连重放等）或不足 1s → 清空
   *  label（组件回落「已思考」）。收束时机 = 首个非 reasoning 片（正文/
   *  工具调用）或 delta-end。 */
  function closeThinking(id: DialogId | null, st: StreamState, stepKeys?: StepKeys) {
    st.reasoningClosed = true;
    const startAt = st.reasoningStartAt;
    st.reasoningStartAt = 0;
    const elapsedMs = startAt ? Date.now() - startAt : 0;
    onThinkingEnd(id, {
      label: elapsedMs >= 1000 ? `已思考 · ${fmtElapsed(elapsedMs / 1000)}` : undefined,
    }, st, stepKeys);
  }
  function onMessageUpdate(id: DialogId | null, data: any, st?: StreamState, stepKeys?: StepKeys) {
    if (!id) return;
    const asst = carrierOf(id, st, stepKeys?.stepId);
    if (asst) reviseMsg(id, asst.id, (x) => ({ ...x, content: x.content + (data.delta ?? '') }));
    bump(id);
  }
  function onMessageEnd(id: DialogId | null, data: any, st?: StreamState, stepKeys?: StepKeys) {
    if (!id) return;
    // carrierOf 内置 lastStreaming 回落与补登记——无需二次兜底
    const asst = carrierOf(id, st, stepKeys?.stepId);
    if (!asst) return;
    // 身份贯通驻留：步终值把 stepId 盖到载体上——settlement 重拉时
    // 历史行（steps[].stepId 展开）与本条直播行按键互认（mergeHistory 键控）
    // 步终值全量替换 = 单次换身（draft 内取 x 现值兜底）
    // runId/turnId 同驻（终值帧带键时补——onStepStart 未驻留的场景：
    // journal 兜底建卡路径 / 旧载体复用）。
    const bumpPreview = reviseMsg(id, asst.id, (x) => ({
      ...x,
      ...(stepKeys?.stepId ? { stepId: stepKeys.stepId } : {}),
      ...(stepKeys?.runId && !x.runId ? { runId: stepKeys.runId, turnId: stepKeys.runId } : {}),
      content: data.content ?? x.content,
      thinking: data.reasoning ?? x.thinking,
      reasoning_content: data.reasoning ?? x.reasoning_content,
      ...((data as { aborted?: boolean }).aborted === true ? { aborted: true } : {}),
      ...(data.tool_calls != null ? { toolCalls: data.tool_calls } : {}),
      // 步级 API 计时/补全 token（after-step 透传）：链头速率（Σcompletion/Σms）
      // 的逐步数据源——随消息驻留分区 rawMessages，跨步重建不丢
      ...(typeof data.apiMs === 'number' && data.apiMs >= 0 ? { apiMs: data.apiMs } : {}),
      ...(typeof data.apiCompletion === 'number' && data.apiCompletion >= 0 ? { apiCompletion: data.apiCompletion } : {}),
      // 链栏耗时校准对（after-step 透传）：后端权威的「截至本步收束」整轮
      // 耗时锚——每步收束覆盖，前端计时在其上续跑
      ...(typeof data.runCalibMs === 'number' && data.runCalibMs >= 0 ? { runCalibMs: data.runCalibMs, runCalibAt: Date.now() } : {}),
    }));
    const nextAsst = bumpPreview ?? asst;
    // bump 目标 = 事件所属 Agent（bumpAgent 固定打给"当前激活 Agent"，
    // 后台 Agent 流式完成时会把别人的回复写进激活项的列表预览/排序）。
    // 仅 viewer 参与会话：agent 对/自会话（矩阵格）不进 agent⇋viewer 名册
    if (nextAsst.content && isViewerDialog(id)) {
      roster().bumpAgentById(agentKeyOf(id), 'assistant', nextAsst.content);
    }
    bump(id);
  }
  function onMessageError(id: DialogId | null, data: any, active: boolean) {
    if (active) turnInProgress.value = false;
    if (!id) return;
    flushSpinHolds(id); // 错误路径：延迟关闭立即收口（错误分隔符上屏前）
    const errMsg = data?.content || data?.payload || 'LLM 调用失败';
    // 分区流式态回落（sendMessage 发送即置位；run 失败无 stepEnd 时防止 contextBusy 卡死）
    const d = dialogs.value[id];
    if (d) {
      d.streaming = false;
      // 同步关闭流式占位：run 硬失败没有后续 stepEnd/chatEnd 收尾，
      // 占位 isStreaming 残留会让打字动画常转、增量 turns 无法落定
      const msgs = d.rawMessages;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m.role === 'agent' && m.isStreaming) {
          reviseMsg(id, m.id, (x) => ({ ...x, isStreaming: false, ...(x.content.trim() ? {} : { content: '(生成失败)' }) }));
        }
      }
      closeAllStreaming(msgs);
      clearRunPhase(id); // 错误路径 = run 边界：相位旁带整清
    }
    // 与持久化统一：role='error' 走红色错误分隔符（buildTurns 独立 system turn）
    append(id, {
      id: `error-${Date.now()}`, role: 'error', content: errMsg,
      isStreaming: false, timestamp: Date.now(),
    });
  }
  // ── 工具占位（preparing）与最短转圈 ──
  //
  // 问题形态：「前端不存在工具消息的 running 等待状态，只有工具执行完才
  // 出现」。running 态机制上存在，但可见窗口极窄——
  //   ① llm/delta 工具分片阶段（模型流式生成参数，通常数秒——一个 step
  //     的大头）若只累积不建卡：思考已闭合、正文常为空 → 界面纯静默；
  //   ② 本地快工具（read/glob/math 等）执行毫秒级，delta-end → after-execute
  //     几乎同批到达，Vue 同一渲染批次提交「建占位 + 写终态」——首帧
  //     paint 出来就是已完成，dots 中间态在 paint 层面从未存在过。
  //
  // 对策（两件）：
  //   A. 参数阶段占位：首个工具分片到达即建 preparing 卡（preparing 升级
  //     按 name 匹配最后一条流式 tool 会抢错同名并行调用；占位本身按 index
  //     建/升级。id 判定累积式（对齐 chat() 聚合器）：id/name 分片各自到达
  //     即记，双全才建卡——provider 拆片（id 先于 name 到达或反之）也能
  //     建卡，幻影分片（id/name 空冲洗片）不建卡。分片已带 provider 真 id
  //     时卡片直接用真 id（无"prep 占位 → delta-end 升级"窗口）；占位 id
  //     仅作无早期 id provider 的兜底，升级按 id 精确配对优先、name 配对
  //     兜底）；
  //   B. 最短转圈：onToolEnd 若距占位建立不足 TOOL_MIN_SPIN_MS 则延迟关闭
  //      （保证 dots 至少可见一瞬——快工具的终态不会瞬间吞掉运行态）。
  //      数据先落（content/running 即写），只延迟视觉关停；after-step /
  //      after-run / 中断 / 重连等边界事件强制 flush，防止 300ms 悬挂
  //      破坏「步终值全量替换」与收束重拉的时序假设。

  /** 最短转圈时长：快工具终态延迟关停，让 running dots 至少可见一瞬 */
  const TOOL_MIN_SPIN_MS = 300;
  /** 延迟关闭登记：tool_call_id → 目标时刻（边界事件 flush / 到点执行） */
  const _spinHold = new Map<string, number>();

  /**
   * 参数流式占位卡建立（llm/delta 工具分片首见时调用）。
   * 按 index 去重（st.preps）：同一调用的重复分片/重连重放不建第二张卡。
   * label = "正在调用工具: X"（显式 label 优先，展示层 toolDisplayLabel
   * 认它）；isStreaming = true → 转圈 dots 立即可见。
   */
  function prepareToolCall(id: DialogId, st: StreamState, idx: number, name: string, realId?: string) {
    if (st.preps.has(idx)) return;
    markActive();
    const d = ensureById(id);
    const msgs = d.rawMessages;
    const asst = lastStreaming(msgs, 'agent');
    if (!asst) return; // 无流式载体（step-started 丢失等）：不标记，后续分片重试
    st.preps.add(idx);
    // provider 真 id 全链路已到前端（mapChunk → llm/delta chunk.toolCalls[].id
    // → ws-bridge 原样转发）：分片带 id 时卡片直接用真 id——onToolEnd /
    // onToolUpdate 的 tool_call_id 精确匹配立即命中，无占位升级窗口；
    // prep- 占位 id 仅作无早期 id provider 的兜底路径。
    const prepId = realId || `prep-${idx}-${Date.now()}`;
    reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: [...(x.toolCalls ?? []), {
      id: prepId, name, arguments: {}, result: '',
      label: `正在调用工具: ${name}`, preparing: true, running: true, startTime: Date.now(),
    } as any] }));
    pushMsg(d, {
      id: `tool-${prepId}`, role: 'tool', content: '',
      name, toolName: name, tool_call_id: prepId, arguments: {},
      label: `正在调用工具: ${name}`, isStreaming: true, timestamp: Date.now(),
    });
    bump(id);
  }

  /**
   * 最短转圈 flush：立即关闭指定（或全部）延迟关闭的占位。
   * 语义同直接关闭路径（m.isStreaming=false）——边界事件（after-step /
   * after-run / 中断 / 重连 / chat-error）到达时强制收口，防止悬挂的
   * 300ms 计时器破坏步终值全量替换与收束重拉的时序假设。
   */
  function flushSpinHolds(id: DialogId, only?: string) {
    if (_spinHold.size === 0) return;
    const targetIds = [..._spinHold.keys()].filter((tcid) => !only || tcid === only);
    if (!targetIds.length) return;
    for (const tcid of targetIds) _spinHold.delete(tcid);
    const d = dialogs.value[id];
    if (!d) return;
    const closeSet = new Set(targetIds);
    const msgs = d.rawMessages;
    let changed = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.role === 'tool' && m.isStreaming && closeSet.has(m.tool_call_id ?? '')) {
        reviseMsg(id, m.id, (x) => ({ ...x, isStreaming: false }));
        changed = true;
      }
    }
    if (changed) bump(id);
  }

  function onToolStart(id: DialogId | null, data: any) {
    markActive();
    if (!id) return;
    const d = ensureById(id);
    const msgs = d.rawMessages;
    const asst = lastStreaming(msgs, 'agent');
    /** 换身改写宿主步 toolCalls（数组级重建） */
    const withToolCalls = (mut: (tcs: any[]) => any[]) => {
      if (!asst) return;
      reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: mut([...(x.toolCalls ?? [])]) }));
    };
    // 升级 prepareToolCall 建立的占位（参数流式阶段已显示"正在调用工具"）：
    // 同名并行只认【未被认领】的 preparing 条目（find 不回头）——已被升级的
    // 条目 preparing=false，不会二次认领（旧按 name 全查会抢已升级的）。
    // 真 id 占位按 id 精确配对优先——同名并行调用不靠 name 也能对上；
    // name 配对仅作 prep- 占位（无早期 id provider）的兜底。
    const tcsPrep = (asst?.toolCalls ?? []) as any[];
    const prep = tcsPrep.find((tc: any) => tc.preparing && tc.id === data.tool_call_id)
      ?? tcsPrep.find((tc: any) => tc.preparing && tc.name === data.tool_name);
    if (prep) {
      const prepRowId = prep.id; // prep-… 原始占位 id（重命名前捕获——占位行按它精确配对）
      withToolCalls((tcs) => tcs.map((tc) => tc.id === prepRowId
        ? { ...tc, id: data.tool_call_id, preparing: false, arguments: data.arguments, label: data.label || data.tool_name }
        : tc));
      // 占位行按 prepRowId 精确配对（不能用 lastStreaming——并行多占位时
      // 最后一条流式 tool 可能是别的调用的占位，位置匹配会漏升级本行）
      const prepRow = [...msgs].reverse().find(m => m.role === 'tool' && m.tool_call_id === prepRowId);
      if (prepRow) {
        reviseMsg(id, prepRow.id, (x) => ({ ...x, id: `tool-${data.tool_call_id}`, tool_call_id: data.tool_call_id, label: data.label || data.tool_name, arguments: data.arguments }));
      }
      bump(id);
      return;
    }
    // 占位复用仅限【同一调用重放】（tool_call_id 相同）：按名字匹配会把同名
    // 并行调用的前一个占位抢走（如并行建两个 destination——第一个调用的
    // 结果再无落点，卡片永久转圈——"只有最后一个 OK"）。
    const existing = lastStreaming(msgs, 'tool');
    if (existing && existing.tool_call_id === data.tool_call_id) {
      reviseMsg(id, existing.id, (x) => ({ ...x, id: `tool-${data.tool_call_id}`, label: data.label || data.tool_name, name: data.tool_name, toolName: data.tool_name, tool_call_id: data.tool_call_id, arguments: data.arguments }));
      withToolCalls((tcs) => {
        const found = tcs.find((x: any) => x.id === data.tool_call_id);
        if (found) return tcs.map((x) => (x.id === data.tool_call_id ? { ...x, label: data.label || data.tool_name } : x));
        return [...tcs, { id: data.tool_call_id, name: data.tool_name, arguments: data.arguments, result: '', label: data.label || data.tool_name, running: true, startTime: Date.now() }];
      });
    } else {
      pushMsg(d, {
        id: `tool-${data.tool_call_id}`, role: 'tool', content: '',
        name: data.tool_name, toolName: data.tool_name,
        tool_call_id: data.tool_call_id, arguments: data.arguments,
        label: data.label || data.tool_name, isStreaming: true, timestamp: Date.now(),
      });
      withToolCalls((tcs) => [...tcs, { id: data.tool_call_id, name: data.tool_name, arguments: data.arguments, result: '', label: data.label || data.tool_name, running: true, startTime: Date.now() }]);
    }
    bump(id);
  }
  /** 身份贯通：按 runId 找宿主步载体——stepId 前缀 = runId 的消息（直播
   *  行驻留键）；run_code 执行期宿主步已收口（isStreaming=false），不能走
   *  lastStreaming。miss（旧后端帧无 runId）回落调用方给的启发式。 */
  function hostByRunId(id: DialogId, runId: string | undefined, msgs: ChatMessage[]): ChatMessage | null {
    if (!runId) return subcallHostFallback(msgs);
    // 尾向扫描命中前缀即宿主步（runId 全局唯一——多 run 不会同键）
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.role === 'agent' && typeof m.stepId === 'string' && m.stepId.startsWith(runId + ':')) return m;
    }
    return subcallHostFallback(msgs);
  }

  /** subcall 宿主启发式回落（runId 缺席/未命中时）：当前流式 agent 步优先——
   *  run_code 执行期步已收口（lastStreaming 为空），回退最后一条带 toolCalls
   *  的 agent 消息 = 宿主 run_code 调用所在的步。 */
  function subcallHostFallback(msgs: ChatMessage[]): ChatMessage | null {
    return lastStreaming(msgs, 'agent')
      ?? [...msgs].reverse().find((m: any) => m.role === 'agent' && m.toolCalls?.length)
      ?? null;
  }

  /**
   * run_code 子调用开始占位：tool/started（before-execute 放行后 emit）到达
   * 即建 running 平铺卡——若终值到达才建卡（onSubcallEnd
   * 直接终态），串行链阻塞（approval 等待/长工具/checkpoint veto）时后续
   * 子调用无卡无状态，视觉即「堆积在 run_code 卡下不动」。占位语义与
   * onSubcallEnd 完全同构（同 tool_call_id upsert——先到建立、后到填值，
   * 帧丢失/乱序不双卡）；running=true → ToolMessage 行首旋转环。
   */
  function onSubcallStart(id: DialogId, data: { tool_call_id: string; tool_name: string; arguments?: unknown; runId?: string }) {
    const d = ensureById(id);
    const msgs = d.rawMessages;
    // 载体定位：runId 精确匹配宿主步；miss 回落启发式
    const asst = hostByRunId(id, data.runId, msgs);
    if (!asst) return; // 无 agent 载体（异常时序）：丢弃——不破坏消息流形状
    const tc = (asst.toolCalls ?? []) as any[];
    const existing = tc.find((x: any) => x.id === data.tool_call_id);
    reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: (() => {
      const tcs = [...(x.toolCalls ?? [])] as any[];
      const hit = tcs.find((e: any) => e.id === data.tool_call_id);
      if (hit) {
        // 已在场（started 重放 / end 先到）：仅补 running 标记，不覆盖已有 result
        tcs[tcs.indexOf(hit)] = {
          ...hit,
          running: hit.result === undefined || hit.result === '' ? true : hit.running,
          ...(data.arguments !== undefined && (!hit.arguments || (typeof hit.arguments === 'object' && Object.keys(hit.arguments as object).length === 0))
            ? { arguments: data.arguments } : {}),
        };
      } else {
        tcs.push({ id: data.tool_call_id, name: data.tool_name || '(subcall)', arguments: data.arguments ?? {}, result: '', subcall: true, running: true, startTime: Date.now() });
      }
      return tcs;
    })() }));
    const row = msgs.find((m: any) => m.role === 'tool' && m.tool_call_id === data.tool_call_id);
    if (row) {
      if (row.isStreaming !== true && !row.content) reviseMsg(id, row.id, (x) => ({ ...x, isStreaming: true })); // 终值未到才回 running（重放防回卷）
    } else {
      pushMsg(d, {
        id: 'tool-' + data.tool_call_id, role: 'tool', content: '',
        name: data.tool_name, toolName: data.tool_name,
        tool_call_id: data.tool_call_id, arguments: data.arguments ?? {},
        subcall: true, isStreaming: true, timestamp: Date.now(),
      } as any);
    }
    bump(id);
  }
  /**
   * run_code 子调用平铺落卡：程序内调用的结果到达
   * 即建独立 tool 消息（subcall 标记）+ 追加进当前流式 agent 步的
   * toolCalls（fileEdits 等追踪层扫 toolCalls 收录——diff 追踪修复）。
   * 与 onToolEnd 的差别：无占位可匹配（toolCallId 无模型侧 id），恒建
   * 新条目；直接终态（run_code 桥接逐个 await 子调用——结果到达即完成，
   * 无独立 running 窗口）。onSubcallStart 占位在场时原地
   * 填终值关停——同 tool_call_id upsert，帧乱序不双卡。
   */
  function onSubcallEnd(id: DialogId, data: { tool_call_id: string; tool_name: string; arguments: unknown; result: string; runId?: string }) {
    const d = ensureById(id);
    const msgs = d.rawMessages;
    // 身份贯通：runId 精确匹配宿主步（与 onSubcallStart 同源）；miss 回落启发式
    const asst = hostByRunId(id, data.runId, msgs);
    if (!asst) return; // 无 agent 载体（异常时序）：丢弃——不破坏消息流形状
    reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: (() => {
      const tcs = [...(x.toolCalls ?? [])] as any[];
      const hit = tcs.find((e: any) => e.id === data.tool_call_id);
      if (hit) {
        // 占位在场（tool/started 先到）：填终值
        tcs[tcs.indexOf(hit)] = { ...hit, result: data.result, running: false, ...(data.arguments !== undefined ? { arguments: data.arguments } : {}) };
      } else if (!tcs.some((e: any) => e.id === data.tool_call_id)) {
        tcs.push({ id: data.tool_call_id, name: data.tool_name || '(subcall)', arguments: data.arguments ?? {}, result: data.result, subcall: true, running: false, startTime: Date.now() });
      }
      return tcs;
    })() }));
    const row = msgs.find((m: any) => m.role === 'tool' && m.tool_call_id === data.tool_call_id);
    if (row) {
      reviseMsg(id, row.id, (x) => ({ ...x, content: data.result, arguments: data.arguments ?? x.arguments, isStreaming: false })); // 占位在场：关停 running（最短转圈不适用——占位本身即长等待信号）
    } else {
      pushMsg(d, {
        id: 'tool-' + data.tool_call_id, role: 'tool', content: data.result,
        name: data.tool_name, toolName: data.tool_name,
        tool_call_id: data.tool_call_id, arguments: data.arguments ?? {},
        subcall: true, isStreaming: false, timestamp: Date.now(),
      } as any);
    }
    bump(id);
  }
  function onToolEnd(id: DialogId | null, data: any) {
    if (!id) return;
    const d = ensureById(id);
    const msgs = d.rawMessages;
    // 精确按 tool_call_id 匹配占位：并行工具调用时"最后一条流式 tool"可能
    // 是另一个调用——按位置关闭会把 X 的 result 写进 Y 的占位（Y 永远 running）
    let closedById = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.role === 'tool' && m.tool_call_id === data.tool_call_id) {
        reviseMsg(id, m.id, (x) => ({ ...x, content: data.result ?? '' })); closedById = true; break;
      }
    }
    void closedById; // 精确匹配 miss = 结果行无占位（已被历史合并吸收）——不回退位置匹配（事件恒带 id）
    const asst = subcallHostFallback(msgs);
    const tc = ((asst?.toolCalls ?? []) as any[]).find((x: any) => x.id === data.tool_call_id);
    if (asst && tc) reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: (x.toolCalls as any[]).map((e: any) => e.id === data.tool_call_id ? { ...e, running: false, result: data.result ?? '' } : e) }));
    // 最短转圈：数据已落（content/result 上面即写），视觉关停延至占位建立
    // 后满 TOOL_MIN_SPIN_MS——快工具的终态不会同帧吞掉 running dots。
    // 边界事件（步终/收束/中断/重连）经 flushSpinHolds 强制收口。
    const row = msgs.find((m) => m.role === 'tool' && m.tool_call_id === data.tool_call_id && m.isStreaming);
    if (row) {
      const spin = (tc as any)?.startTime ?? row.timestamp ?? Date.now();
      const hold = TOOL_MIN_SPIN_MS - (Date.now() - spin);
      if (hold > 0) {
        const deadline = Date.now() + hold;
        _spinHold.set(data.tool_call_id, deadline);
        const dialogId = id;
        setTimeout(() => {
          // 到点：仅当登记未被边界事件 flush 或重放覆盖（deadline 一致）时关闭
          if (_spinHold.get(data.tool_call_id) === deadline && dialogs.value[dialogId]) {
            flushSpinHolds(dialogId, data.tool_call_id);
          }
        }, hold);
      } else {
        reviseMsg(id, row.id, (x) => ({ ...x, isStreaming: false }));
      }
    }
    bump(id);
  }
  function onToolUpdate(id: DialogId | null, data: any) {
    if (!id) return;
    const d = ensureById(id);
    const msgs = d.rawMessages;
    // 优先按 tool_call_id 精确匹配（并行工具调用时位置匹配会写错目标）
    let existing: ChatMessage | null = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'tool' && msgs[i].tool_call_id === data.tool_call_id) { existing = msgs[i]; break; }
    }
    if (!existing && !data.tool_call_id) existing = lastStreaming(msgs, 'tool');
    if (existing) reviseMsg(id, existing.id, (x) => ({ ...x, content: x.content + (data.delta ?? '') }));
    // 同步 toolCalls 的 result —— turns 派生的 ToolMessage 内容来自 assistant.toolCalls
    const asst = lastStreaming(msgs, 'agent');
    const tc = ((asst?.toolCalls ?? []) as any[]).find((x: any) => x.id === data.tool_call_id);
    if (asst && tc) reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: (x.toolCalls as any[]).map((e: any) => e.id === data.tool_call_id ? { ...e, result: (e.result || '') + (data.delta ?? '') } : e) }));
    bump(id);
  }
  /** 工具结构化面板帧（cr-2118）：按 tool_call_id 定位工具行，mergePanelFrame 按 rev 合并到 panel 字段 */
  function onToolPanel(id: DialogId | null, data: { tool_call_id: string; frame: PanelFrame }) {
    if (!id) return;
    const d = ensureById(id);
    const msgs = d.rawMessages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'tool' && msgs[i].tool_call_id === data.tool_call_id) {
        const target = msgs[i];
        const next = mergePanelFrame(target.panel, data.frame);
        reviseMsg(id, target.id, (x) => ({ ...x, panel: mergePanelFrame(x.panel, data.frame) }));
        // 同步宿主步 toolCalls 条目——turns 派生的 ToolMessage（子调用平铺卡）
        // 内容来自 assistant.toolCalls，不同步则卡上读不到 panel（与 onToolUpdate 同口径）
        const asst = [...msgs].reverse().find((m) => m.role === 'agent' && (m.toolCalls as any[] | undefined)?.some((tc: any) => tc.id === data.tool_call_id));
        if (asst) reviseMsg(id, asst.id, (x) => ({ ...x, toolCalls: (x.toolCalls as any[]).map((tc: any) => tc.id === data.tool_call_id ? { ...tc, panel: next } : tc) }));
        bump(id);
        return;
      }
    }
    // 工具行尚未建（帧早于占位）：丢弃——面板生命期 = 调用生命期，终值随结果重建
  }
  function onInterrupted(id: DialogId | null, active: boolean) {
    if (!id) return;
    flushSpinHolds(id); // 延迟关闭立即收口——中断语义 = 全部占位定格
    const d = ensureById(id);
    const msgs = d.rawMessages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.role === 'agent' && m.isStreaming) {
        reviseMsg(id, m.id, (x) => ({ ...x, isStreaming: false, ...(x.content.trim() ? {} : { content: '\u23F8\uFE0F (已被中断)' }) }));
      }
    }
    closeAllStreaming(msgs);
    d.streaming = false;
    clearRunPhase(id); // 中断 = run 边界：相位旁带整清
    bump(id);
    if (active) scheduleDone(msgs);
  }
  function onChatEnd(id: DialogId | null, data: any, active: boolean) {
    if (!id) return;
    const d = ensureById(id);
    flushSpinHolds(id); // run 收束：延迟关闭立即收口（收束重拉的前提）
    const content = typeof data?.content === 'string' ? data.content : '';
    let fallbackAdded = false;

    // 兜底：chat.message.* 增量事件丢失时，用 chat.end 携带的最终内容补出回复，
    // 避免「发送后无流式回复、刷新后才能看到」。
    // IM 视图档不建内容载体（与 llm/delta / subcall 直播帧同口径）
    // ——IM 只投影 user 账本行（出站/入站投递事实；终稿归轨迹档）；
    // 权威行由收束重拉补（下方 scheduleSettlementReload）。
    if (content && d.viewMode !== 'im') {
      const msgs = d.rawMessages;
      const streaming = lastStreaming(msgs, 'agent');
      const alreadyHas = msgs.some((m) => m.role === 'agent' && m.content === content && !m.isStreaming);
      if (streaming && !streaming.content.trim()) {
        reviseMsg(id, streaming.id, (x) => ({ ...x, content, isStreaming: false }));
        fallbackAdded = true;
      } else if (!alreadyHas) {
        pushMsg(d, {
          id: uid('final'),
          role: 'agent',
          content,
          agent_id: agentKeyOf(id),
          isStreaming: false,
          timestamp: Date.now(),
        });
        fallbackAdded = true;
      }
    }

    d.streaming = false;
    closeAllStreaming(d.rawMessages);
    clearRunPhase(id); // run 收束：相位旁带整清（与 streaming 同拍）
    bump(id);
    if (fallbackAdded && isViewerDialog(id)) {
      const agentId = agentKeyOf(id);
      roster().bumpAgentById(agentId, 'assistant', content);
    }
    if (active) scheduleDone(d.rawMessages);
  }

  // ── 会话恢复 ──
  function onSessionResume(d: any) {
    if (!d.active) return;
    resumeSnapshot = d;
    // 快照带 session id（chat.subscribe data.session 的回显）：精确路由到该
    // single 分区——同 Agent 多个 single 会话并存时按 agentId 猜会把 A 会话
    // 的流式快照并进 B 会话（串台）；历史未到时先挂起，由 onHistory 首屏补合。
    if (d.session) {
      const sid = String(d.session);
      const dialogId = singleDialog(sid);
      const raw = dialogs.value[dialogId]?.rawMessages;
      if (raw && raw.length > 0) {
        turnInProgress.value = true;
        mergeResumeSnapshot(d, dialogId);
      }
      return;
    }
    // 旧载荷（无 session id）：按激活上下文 _singleAgent 路由（best effort）
    const sid = activeSingleId.value;
    if (sid && (_singleAgent[sid] ?? '') === d.agentId) {
      turnInProgress.value = true;
      const dialogId = singleDialog(sid);
      const raw = dialogs.value[dialogId]?.rawMessages;
      if (raw && raw.length > 0) mergeResumeSnapshot(d, dialogId);
      return;
    }
    if (d.agentId === activeAgentId.value) {
      turnInProgress.value = true;
      const dialogId = directDialog(d.agentId);
      const raw = dialogs.value[dialogId]?.rawMessages;
      if (raw && raw.length > 0) {
        mergeResumeSnapshot(d, dialogId);
      }
    }
  }
  /** 将 resume 快照（未落盘的当前轮）追加进 rawMessages（turns 由派生自动生成）。
   *  target：目标分区（single 恢复传 singleDialog(sid)；缺省 direct）。
   *
   *  与已落盘前缀对齐（去重）：run 进行中时已完成的步骤会实时 checkpoint 到
   *  messages.jsonl（toolExecutionStart/stepEnd），刷新后 history 首屏会带回
   *  这些消息，快照里同一段不能重复追加：
   *    ① userMessages：同内容 viewer 消息已存在 → 跳过；
   *    ② steps（仅已归档步骤）：当前轮已落盘 assistant 数 k，前 min(k, steps.length)
   *       个步骤已在历史 → 跳过；
   *    ③ 进行中部分（由顶层 content/thinking/phase/toolCallId 承载）：分区里已有
   *       流式载体（直播占位/已落盘前缀）→ 原地续流（长度取胜，不回卷直播已
   *       渗出的内容）；否则新建占位。绝不新建第二个占位——旧占位会冻结在
   *       部分内容，表现为「测 / 测试」双气泡堆叠。
   *  兼容：旧后端载荷把进行中步骤并入 steps 尾部（与顶层 content/thinking
   *  同源同值）——按镜像特征剔除，双端版本错位时不破。 */
  function mergeResumeSnapshot(d: any, target?: DialogId) {
    resumeSnapshot = null;
    turnInProgress.value = true;
    const dialogId = target ?? directDialog(d.agentId);
    if (resumeMerged.has(dialogId)) return;
    resumeMerged.add(dialogId);
    const msgs = ensureById(dialogId).rawMessages;

    // 当前轮在 raw 中已落盘的范围：最后一条 viewer 消息之后
    let lastViewerIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].agent_id === VIEWER_ID.value) { lastViewerIdx = i; break; }
    }
    const turnMsgs = lastViewerIdx >= 0 ? msgs.slice(lastViewerIdx + 1) : [];
    let lastTurnAsst: ChatMessage | null = null;
    for (const m of turnMsgs) {
      if (m.role === 'agent' && m.agent_id === d.agentId) lastTurnAsst = m;
    }
    const persistedAssistants = turnMsgs.filter(m => m.role === 'agent' && m.agent_id === d.agentId).length;

    // ① 当前轮用户消息（postHook 前未落盘）：同内容已落盘则跳过
    const userMsgs = (d.userMessages && d.userMessages.length > 0)
      ? d.userMessages
      : (d.userMessage ? [{ content: d.userMessage, ts: d.userMessageTs || Date.now() }] : []);
    const viewerTexts = new Set(msgs.filter(m => m.agent_id === VIEWER_ID.value).map(m => m.content));
    for (const um of userMsgs) {
      // [附件] 行剥离：快照正文是发送时的合成形（含路径行），历史行已剥
      // 离——同走剥离后比较/上屏，去重不失效、气泡与历史同形
      const split = splitAttachmentLines(String(um.content ?? ''));
      if (viewerTexts.has(split.content)) continue;
      // 按 timestamp 定位插入（防用户消息掉底）：快照补合时历史页可能
      // 只带回 journal 活投影步（user 行 flush 延迟未落盘）——无锚（分区无
      // viewer 行）时盲 push 尾部会把首条 user 消息压到已完成步之后渲染
      //（[steps, user, 续流步] 错序形态）。与 mergeHistory 首屏 anchor 保护
      // 同语义：插在首条晚于 um.ts 的消息之前，都更早 → 尾部。
      const umTs = um.ts || Date.now();
      let insertAt = msgs.length;
      for (let i = 0; i < msgs.length; i++) {
        const ts = (msgs[i] as any).timestamp ?? 0;
        if (ts > umTs) { insertAt = i; break; }
      }
      insertMsg(ensureById(dialogId), insertAt, {
        id: uid('user'), role: 'agent', content: split.content,
        timestamp: umTs, agent_id: VIEWER_ID.value,
        ...(split.files ? { files: split.files } : {}),
      } as ChatMessage);
    }

    // ② 已完成的 ReAct 步骤（跳过已落盘部分；载荷 steps 恒为已完成步骤）。
    const steps: any[] = (d.steps || []).map((s: any) => ({
      thinking: s.thinking || '',
      label: s.label || '',
      tool_calls: (s.tool_calls || []).map((tc: any) => ({
        id: tc.id, name: tc.name || '', arguments: tc.arguments || {}, result: tc.result || '', label: tc.label || tc.name || '',
      })),
      content: s.content || '',
      ts: s.ts || Date.now(),
    }));
    const skipSteps = Math.min(persistedAssistants, steps.length);
    for (const s of steps.slice(skipSteps)) {
      if (s.content || s.thinking || s.tool_calls?.length) {
        const stepMsgId = uid('asst');
        const dd2 = ensureById(dialogId);
        pushMsg(dd2, {
          id: stepMsgId, role: 'agent', content: s.content || '',
          thinking: s.thinking, reasoning_content: s.thinking, label: s.label,
          toolCalls: s.tool_calls as any, timestamp: s.ts || Date.now(), agent_id: d.agentId,
        });
        for (const tc of s.tool_calls || []) {
          pushMsg(dd2, {
            id: `tool-${tc.id}`, role: 'tool', content: tc.result || '',
            name: tc.name, toolName: tc.name, tool_call_id: tc.id,
            label: tc.label || tc.name || '', timestamp: s.ts || Date.now(),
          });
        }
      }
    }

    // ③ 进行中的 assistant（当前正在流式的部分）：优先复用已有载体
    // 复用 = 换身合并（长度取胜——subscribe 往返期间直播 delta
    // 可能已渗出更长的内容，按快照整体覆盖会"回卷"）。
    let asst: ChatMessage;
    const dd3 = ensureById(dialogId);
    const mergeLonger = (x: ChatMessage): ChatMessage => ({
      ...x,
      isStreaming: true,
      content: (d.content || '').length > x.content.length ? d.content : x.content,
      thinking: (d.thinking || '').length > (x.thinking ?? x.reasoning_content ?? '').length ? d.thinking : x.thinking,
      reasoning_content: (d.thinking || '').length > (x.thinking ?? x.reasoning_content ?? '').length ? d.thinking : x.reasoning_content,
      ...(d.label ? { label: d.label } : {}),
    });
    if (persistedAssistants > steps.length && lastTurnAsst) {
      // 最后一条落盘 assistant = currentStep 的已落盘前缀：换身续流
      asst = reviseMsg(dialogId, lastTurnAsst.id, mergeLonger) ?? lastTurnAsst;
    } else {
      // 直播分区已有流式占位（切回运行中的 Agent 的即时合并路径）：复用它，
      // 不得新建第二个占位——旧占位会冻结在部分内容（堆叠根因）。
      let live: ChatMessage | null = null;
      for (let i = turnMsgs.length - 1; i >= 0; i--) {
        const m = turnMsgs[i];
        if (m.role === 'agent' && m.agent_id === d.agentId && m.isStreaming) { live = m; break; }
      }
      if (live) {
        asst = reviseMsg(dialogId, live.id, mergeLonger) ?? live;
      } else {
        asst = newAssistant(d.agentId);
        asst.thinking = d.thinking || undefined;
        asst.reasoning_content = d.thinking || undefined;
        asst.content = d.content || '';
        asst.label = d.label || undefined;
        // run 起点兜底（刷新恢复：无 run-started 帧；快照步 ts = 本 run
        // 已知最早后端时刻，比 Date.now()（=恢复时刻）更接近真实起点）
        const firstStepTs = steps.length > 0 ? steps[0].ts : undefined;
        asst.runStartAt = firstStepTs ?? Date.now();
        pushMsg(dd3, asst);
      }
    }
    if (d.phase === 'tool' && d.toolCallId) {
      // 复用落盘前缀时 toolCalls 里已有该调用（含真实 id）：只标记 running，避免重复条目
      reviseMsg(dialogId, asst.id, (x) => ({ ...x, toolCalls: (() => {
        const tcs = [...(x.toolCalls ?? [])] as any[];
        const hit = tcs.find((tc: any) => tc.id === d.toolCallId);
        if (hit) tcs[tcs.indexOf(hit)] = { ...hit, running: true, ...(d.label && !hit.label ? { label: d.label } : {}) };
        else tcs.push({ id: d.toolCallId, name: d.toolName || '', arguments: {}, result: '', label: d.label || d.toolName || '', running: true, startTime: Date.now() });
        return tcs;
      })() }));
      if (!msgs.some(m => m.role === 'tool' && m.tool_call_id === d.toolCallId)) {
        pushMsg(dd3, {
          id: `tool-${d.toolCallId}`, role: 'tool', content: '',
          name: d.toolName, toolName: d.toolName,
          label: d.label || d.toolName,
          isStreaming: true, timestamp: Date.now(),
        });
      }
    }
    bump(dialogId);
    logger.info(`[FeedStore] 已恢复 ${d.agentId} 的活跃会话（${dialogId}，phase=${d.phase}, steps=${steps.length}（跳过已落盘 ${skipSteps}）, content=${(d.content || '').length}chars）`);
  }

  // ── 历史响应 ──
  /** 在途旧请求的迟到响应（requestId 与该目标最新发出的不一致）→ 丢弃。
   *  旧后端响应无 requestId 回显时放行（兼容，仅失去该保护）。
   *  丢弃后分区状态可能停留在 loading，由更新请求自己的响应负责回落。 */
  function isStaleHistoryResponse(key: string, data: any): boolean {
    if (!data?.requestId) return false;
    // 槽键含视图档后缀，按 requestId 反查其所属槽——仍是最新即放行
    // （异档响应由 requestHistoryPage 的档位校验拦截，不在此处误伤）；
    // 已不在表中 = 被同槽新请求顶掉 → stale。槽数极少（每会话 ≤2），线性扫无成本。
    const rid = String(data.requestId);
    for (const k of Object.keys(_historyReq)) {
      if (_historyReq[k] === rid) return false;
    }
    return Object.keys(_historyReq).some(k => k === key || k.startsWith(key + '#'));
  }

  /** 历史页落地：合并 + 续拉游标推进（游标 = 已落地页，不随请求
   *  预推进；首屏/续拉身份由请求携带，见 requestHistoryPage 的 firstPage） */
  function landHistoryPage(key: string, dialogId: DialogId, msgs: ChatMessage[], data: any): boolean {
    const isFirstPage = data.firstPage === true;
    mergeHistory(dialogId, msgs, isFirstPage, typeof data.serverHasMore === 'boolean' ? data.serverHasMore : undefined);
    if (!isFirstPage && typeof data.turnOffset === 'number') _historyOffset[key] = data.turnOffset;
    return isFirstPage;
  }

  function onHistory(data: any) {
    // 追踪：响应到达时刻 + 往返耗时（req 发出 → resp 到达）+ stale 判定
    const reqId = data?.requestId ? String(data.requestId) : '';
    const sentAt = reqId ? histReqSentAt.get(reqId) : undefined;
    const rtt = sentAt !== undefined ? `往返 ${(performance.now() - sentAt).toFixed(0)}ms` : '无发出时刻（旧后端无回显）';
    histReqSentAt.delete(reqId);
    // 独立会话历史（后端回显 session）：路由到 single dialog（offset 按 session 维度）
    if (data.session) {
      const sid = String(data.session);
      if (isStaleHistoryResponse(sid, data)) {
        traceSwitch('resp-stale', `single:${sid.slice(-8)} reqId=${reqId.slice(-6)} 丢弃（${rtt}）`);
        return;
      }
      const dialogId = singleDialog(sid);
      const msgs = (data.messages ?? []).map((m: HistoryRow) => historyRowToChatMessage(m));
      traceSwitch('resp', `single:${sid.slice(-8)} ${msgs.length} 条，${rtt}`);
      const isFirstPage = landHistoryPage(sid, dialogId, msgs, data);
      // 首屏加载后合并 resume 快照（single 当前轮未落盘部分；
      // 订阅响应先于历史到达时在此补合，与 direct 路径对齐）。
      // 快照带 session id 时精确匹配；旧载荷回退 agentId 比对
      if (isFirstPage && resumeSnapshot) {
        const snapSid = resumeSnapshot.session ? String(resumeSnapshot.session) : null;
        const matched = snapSid !== null
          ? snapSid === sid
          : (_singleAgent[sid] ?? '') === resumeSnapshot.agentId;
        if (matched) mergeResumeSnapshot(resumeSnapshot, dialogId);
      }
      return;
    }
    const target = data.agentId || activeAgentId.value;
    if (!target) return;
    if (isStaleHistoryResponse(target, data)) {
      traceSwitch('resp-stale', `${target} reqId=${reqId.slice(-6)} 丢弃（${rtt}）`);
      return;
    }
    const dialogId = directDialog(target);
    const msgs = (data.messages ?? []).map((m: HistoryRow) => historyRowToChatMessage(m));
    traceSwitch('resp', `${target} ${msgs.length} 条，${rtt}`);
    const isFirstPage = landHistoryPage(target, dialogId, msgs, data);
    // 初次加载完成后，合并 resume 快照（当前轮未落盘消息）
    if (isFirstPage && resumeSnapshot && resumeSnapshot.agentId === target) {
      mergeResumeSnapshot(resumeSnapshot);
    }
  }

  // ── 事件路由 ──
  function eventAgentId(d: any): string { return d?.agentId || d?.agent || ''; }
  /** 流式输出处理门控：viewer 发起的 run（sender=viewer）照常；
   *  非 viewer 对桶（矩阵格子视角）的流式帧是本分区内容，同样放行——
   *  其余（他人发起且落 viewer 会话的帧）拦截，防推理结果串台。
   *  机制唤醒豁免：source='event' 的 run（ask_questions
   *  late-reply 回投 / timer 定点等）由后端 ws-bridge 判定落在用户可见
   *  会话才广播（自会话桶 a~a 与归档整理仍隐藏）——即本会话内容而非
   *  串台，此处放行。按 sender 一刀切拦截会表现为回执（系统事件行）
   *  可见但整轮隐形、收束瞬间终稿一次性弹出，中途思考与分步正文全部
   *  丢失。 */
  function isForCurrentUser(d: any): boolean {
    if (!d?.sender || d.sender === VIEWER_ID.value) return true;
    if (d?.source === 'event') return true;
    const id = d?.dialogId as DialogId | undefined;
    if (id) {
      const { kind, key } = parseDialogId(id);
      if (kind === 'pair' && !pairHasViewer(key)) return true;
    }
    return false;
  }
  /** 分区是否为 viewer 参与会话（名册条目/活动记录的归属面）：
   *  pair 不含 viewer = agent⇄agent 委托或 a~a 自会话（矩阵格）——其消息
   *  只进该只读分区，不 bump 名册（AgentList 条目即 agent⇋viewer 会话，
   *  自会话回复曾以 lastMessage 形式"串"进用户会话列表）。group/single
   *  均为 viewer 表面。 */
  function isViewerDialog(id: DialogId | null | undefined): boolean {
    if (!id) return false;
    const { kind, key } = parseDialogId(id);
    if (kind !== 'pair') return true;
    return pairHasViewer(key);
  }
  /** 门控 Agent（UI 信号用）：single 视角 = 该会话登记的目标 Agent（而非 direct
   *  列表选中项——旧逻辑用 direct 选中项门控，用户先选过别的 Agent 再进 single
   *  会话时 stepStart 被跳过 → 分区里没有流式占位 → 正文增量全部丢弃，
   *  表现为「前端不识别流式输出」，回复一次性弹出或完全不显示）；
   *  direct 视角 = 列表选中 Agent；未知（未登记）= 不门控（放行）。 */
  const gatingAgentId = computed<string | null>(() => {
    const sid = activeSingleId.value;
    if (sid) return _singleAgent[sid] ?? null;
    return roster().activeAgentId.value;
  });
  /** UI 信号门控：仅当前查看会话的运行更新全局指示器（turnInProgress/
   *  archivePending/lastRunEndAt）。两重判定：
   *  ① 分区级：帧路由到的 dialog ≠ 激活 dialog → 不算——同
   *  Agent 的自会话（a~a）/委托（a~b）run 点亮 viewer 会话的"生成中"即
   *  串台；无 dialogId 的载荷退回 ②。
   *  ② Agent 级（原判定）：事件 Agent = 激活上下文 Agent。
   *  注意：只门控全局信号——dialog 分区状态（streaming/流式占位/收尾）
   *  必须上下文无关地处理，否则运行中途切换会话会导致开/关事件失去
   *  配对（光环卡死，见 onStepStart 注释）。 */
  function isForActiveAgent(d: any): boolean {
    const id = d?.dialogId as DialogId | null | undefined;
    const active = activeDialogId.value;
    if (id && active && id !== active) return false;
    const a = gatingAgentId.value;
    if (!a) return true;
    const eventAgent = d?.agentId || d?.agent;
    if (!eventAgent) return true;
    return eventAgent === a;
  }

  /** 会话归属判定（Port B：preview 帧载荷）：群会话键（gid~agent 或 gid）
   *  的过程流不进 1v1——群正式消息走 group/message-posted；其余放行。 */
  function frameAgentId(a: unknown): string | undefined {
    return typeof a === 'string' && a ? a : undefined;
  }

  /**
   * preview 事件帧 → 分区路由与状态机分发（阶段二第六梯换血：
   * 原FEED_HANDLERS 的 src chat.* 词汇全部替换为 preview 事件名，
   * 载荷提取经 api/chat-ops 的 routeDialog/工具累积/字符串化；
   * 状态机处理函数（onStepStart 等）与三关语义原样保留）。
   */
  const streams = new Map<string, StreamState>();

  // ── busy 排队发送的回显登记 ──
  // DSH queue 语义：Agent 运行中发送 → 消息进 next-turn 队列，本地【不上屏】
  // （立即 append 会造成"既在 QueueDock 又在会话流"的双现，插在在途回复
  // 中间渲染顺序错乱）；消息只住排队
  // dock，消费投递（当前 run 结束后作为独立 run 经 router.send）时的
  // router/message-received 回显才落会话流——位置恰在新 run 流式之前。
  // 登记键 = 剥离 [附件] 行后的正文（与回显侧同规格化）；计数制——同文
  // 排队多条时每条回显各消费一次（内容查重无法区分同文多条）。
  const queuedEchoPending = new Map<DialogId, Map<string, number>>();

  /** busy 排队发送登记（sendMessage 排队路径调用；回显到来时补气泡） */
  function registerQueuedSend(id: DialogId, content: string): void {
    let m = queuedEchoPending.get(id);
    if (!m) {
      m = new Map();
      queuedEchoPending.set(id, m);
    }
    m.set(content, (m.get(content) ?? 0) + 1);
  }
  /** 消费一条登记（命中即减计）；未登记返回 false */
  function takeQueuedSend(id: DialogId, content: string): boolean {
    const m = queuedEchoPending.get(id);
    const n = m?.get(content) ?? 0;
    if (n <= 0) return false;
    if (n <= 1) m!.delete(content);
    else m!.set(content, n - 1);
    return true;
  }
  /** 回退登记：投递失败 / 排队条目被插话或删除（回显不会到来），防同文
   *  后续回显经登记命中误补重复气泡 */
  function dropQueuedSend(id: DialogId, content: string): void {
    takeQueuedSend(id, content);
  }

  /** viewer 自己的发送回显上屏（busy 排队消息消费投递时刻）：
   *  · 排队登记命中 → 上屏（同文多次排队各补各的）；
   *  · 未登记但同文 viewer 气泡已在场 → 本地已上屏（普通发送/重新推理/
   *    编辑路径），跳过——登记优先于在场判定：登记对应"确有一条未上屏
   *    的已投递消息"，与在场气泡不互斥；
   *  · 两者皆否（刷新后登记丢失 / 别处 tab 同账号发送）→ 上屏。
   *  正文与历史/快照同规格：尾部 [附件] 行剥回 chips。 */
  function showOwnEcho(
    dialogId: DialogId,
    message: { content?: unknown; attachments?: unknown },
    payload: string,
  ): void {
    const split = splitAttachmentLines(
      payload,
      attachmentFilesOf(message.attachments as Array<{ kind?: string; ref?: string; filename?: string }> | undefined),
    );
    const already = (dialogs.value[dialogId]?.rawMessages ?? []).some((m) =>
      m.agent_id === VIEWER_ID.value
      && splitAttachmentLines(m.content).content === split.content);
    if (!takeQueuedSend(dialogId, split.content) && already) return;
    append(dialogId, {
      id: uid('user'), role: 'agent', content: split.content,
      timestamp: Date.now(), agent_id: VIEWER_ID.value,
      ...(split.files ? { files: split.files } : {}),
    });
  }

  /** 入站消息上屏（router/message-received 与 conversation/steered 共用）：
   *  viewer 自己的发送：普通发送/插话本地已上屏 → 跳过；busy 排队消息
   *  本地不上屏（只住 QueueDock）——消费投递的回显在 showOwnEcho 补气泡。
   *  其余（Agent→viewer 私信 / agent⇄agent 委托或注入）按对桶路由进对应
   *  pair 分区实时显示 + 未读。 */
  function showInbound(
    agent: string | undefined,
    message: { content?: unknown; name?: unknown; attachments?: unknown },
    conversationId: string | undefined,
    from: string,
  ): void {
    if (!from) return;
    const keys = routeDialog(agent, conversationId, from);
    if (!keys) return;
    // 群分区唯一内容源 = group/message-posted 的 post 行——入站帧不进群
    // 视图（否则等待群回复时逐成员 hint 信封会渲染成 N-1 条
    // 「<msg …>…</msg>\n[当前时间]」幽灵消息，刷新即消失——与落盘历史
    // 无对应；服务端桥接面已同口径过滤，此处为前端兜底）
    if (parseDialogId(keys.dialogId).kind === 'group') return;
    const payload = String(message.content);
    const dialogId = keys.dialogId;
    if (from === VIEWER_ID.value) {
      showOwnEcho(dialogId, message, payload);
      return;
    }
    const d = ensureById(dialogId);
    // 出生带键：入站帧携带 message_id（= requestId 落盘锚——
    // user-stub 私信路径已带）时行身份直采——run 收束重拉后与历史行同值互认
    //（mergeHistoryPage 双键去重生效，不依赖首屏整体替换的内容比对兜底）。
    // 缺席（agent⇄agent 委托/旧后端）回落 uid 随机形——judges 兜底到换身。
    const mid = typeof (message as { message_id?: unknown }).message_id === 'string' && (message as { message_id?: string }).message_id
      ? (message as { message_id: string }).message_id
      : undefined;
    // 幂等（邮局重投/WS 重连重放同帧——uid 随机 id 天然免疫，带 mid 后
    // 同帧重投双条，须在场即弃）
    if (mid !== undefined && d.rawMessages.some(m => m.id === mid)) return;
    pushMsg(d, {
      ...(mid !== undefined ? { id: mid, turnId: mid } : { id: uid('msg') }),
      role: 'agent', content: payload, agent_id: from, timestamp: Date.now(),
    });
    touch(dialogId, from, payload, Date.now());
    bump(dialogId);
    // 名册 bump 仅对 viewer 参与的对桶有意义（agent 对分区无列表入口；
    // 矩阵视角的实时性由本分区直接承载）
    const viewerRelevant =
      parseDialogId(dialogId).kind === 'pair' && pairHasViewer(parseDialogId(dialogId).key);
    if (viewerRelevant && dialogId !== activeDialogId.value) {
      roster().bumpAgentById(from, 'assistant', payload);
      // 后台唤回：页面隐藏时的 Agent 私信弹系统通知（前台切走
      // 只看别的会话 = 会话内容自身可见，不弹）
      if (pageHidden()) {
        notifyUser({
          title: agentDisplayName(from),
          body: payload.slice(0, 80),
          tag: dialogId,
        });
      }
    }
  }

  /** 机制通知上屏（source='event' 入站——message-received 空闲路径与
   *  steered 忙路径共用）：系统事件行（分隔符渲染），与落盘 role:'event' /
   *  刷新历史同形。群分区同样不进（内容源 = post 行；群历史无 event 行）。
   *  contextContent = 小体积正文随帧（cr-2188）：直播行到帧即有展开体；超阈值
   *  由 context/journaled 落盘确证帧按锚补入（cr-2225），重拉只剩兜底。 */
  function showEventNotice(agent: string | undefined, conversationId: string | undefined, content: string, anchor?: string, injectSource?: string, injectBytes?: number, payload?: { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string }, runId?: string, origin?: string, delivery?: 'steer' | 'queue' | 'silent', contextContent?: string): void {
    // anchor（injectionId）双重职责：消息行去重键 + 未读幂等锚
    const keys = routeDialog(agent, conversationId, agent);
    if (!keys) return;
    const dialogId = keys.dialogId;
    if (parseDialogId(dialogId).kind === 'group') return; // 群分区唯一内容源 = post 行
    const d = ensureById(dialogId);
    pushMsg(d, {
      // 注入身份键（injectionId）贯通：直播行带服务端锚点——与刷新后的
      // 活投影行/提升行同 message_id，mergeHistoryPage 双键去重直接生效
      //（防运行中切换会话回视时 context 行双现）；缺席（旧后端）回落本地 id
      // agent_id 真值(注入目标)——群聊挂轮归属匹配生效;缺席回落 'system'(= 不代表归属,feed 特赦口径)
        id: anchor ?? uid('msg'), role: 'event', content, agent_id: agent || 'system', timestamp: Date.now(),
      ...(anchor !== undefined ? { persistedMsgId: anchor } : {}),
      // 注入型行（source 非机制词）挂 source meta：useTurnDisplayItems 读
      // kind 判卡片化 + 挂轮；bytes/payload 随行（载入态与问答卡数据面）
      ...(injectSource !== undefined ? { source: { kind: injectSource, summary: '' } } : {}),
      ...(injectBytes !== undefined ? { injectBytes } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(contextContent !== undefined ? { contextContent } : {}),
      // run 归口键：直播注入卡与刷新投影行同键挂靠
      ...(runId !== undefined ? { runId } : {}),
      // 成因词 + 投递方式（事件行注入卡 kind / silent 便签判定）
      ...(origin !== undefined ? { origin } : {}),
      ...(delivery !== undefined ? { delivery } : {}),
    });
    touch(dialogId, 'system', content, Date.now());
    bump(dialogId);
    // 机制注入行（memory/skill/resume/ask 答案等）只做 roster 活动刷新
    // （列表预览仍反映会话动静）。
    if (isViewerDialog(dialogId) && dialogId !== activeDialogId.value) {
      roster().bumpAgentById(agentKeyOf(dialogId), 'assistant', content);
    }
  }

  function handleFrame(type: string, args: unknown[]): void {
    switch (type) {
      case 'loop/run-started': {
        // 边界帧（run-started/after-run）对隐藏 run 也恒转发：
        //   · 可见 run → 点亮分区 streaming（run 级忙态信号：忙时 Enter
        //     排队/插话手势、停止按钮、头像光环的判定源）。后端 after-step
        //     先于工具执行，若 streaming 只在步内点亮，工具执行窗口
        //     （agentic run 的主要耗时）会被判空闲——忙态投递不带 lane，
        //     后端缺省 next-step+steer 直接插话进运行中 run（消息队列
        //     形同虚设）。run 边界恒广播，故以 run 为粒度点亮。
        //   · 归档整理轮 = 普通 run（可见，照常点亮）；"正在整理"态由
        //     请求注入卡驱动（context-injected 分支）。
        const [request] = args as [any];
        const agent = frameAgentId(request?.agent);
        if (!isUserConversation(agent, request?.conversationId)) return;
        const keys = routeDialog(agent, request?.conversationId, request?.sender, request?.source);
        if (!keys) return;
        // 自会话桶（a~a）机制 run：桥接面隐藏其流式帧——不点亮 busy
        //（与 ws-bridge isHiddenRun 同口径）
        if (isSelfPairConversation(request?.conversationId)) return;
        const d = ensureById(keys.dialogId);
        if (!d.streaming) {
          d.streaming = true;
          bump(keys.dialogId);
        }
        // 本 run 计时状态重置（每轮 run 独立计时——严禁沿用上一轮锚；
        // run-started 先于首步 step-started/首个 delta 到达）。相位旁带
        // 同拍整清：上一轮残留相位/在途集不跨轮。
        d.runStartAt = Date.now();
        d.runAnchorMs = undefined;
        d.runAnchorBackendTs = undefined;
        clearRunPhase(keys.dialogId);
        return;
      }
      case 'llm/delta': {
        const [input, chunk, meta] = args as [any, any, any];
        const agent = frameAgentId(meta?.agent ?? input?.meta?.agent);
        const conv = meta?.conversationId ?? input?.meta?.conversationId;
        if (!isUserConversation(agent, conv)) return;
        const keys = routeDialog(agent, conv, meta?.sender ?? input?.meta?.sender, meta?.source ?? input?.meta?.source);
        if (!keys || !isForCurrentUser(keys)) return;
        noteStreamAgent(keys);
        // IM 视图档：过程帧不建行——口述/思考/工具卡是轨迹面事实，
        // IM 只消费投递事实（终稿——run/settled 重拉补权威行）。streaming
        // 态照常点亮（忙信号/排队手势依赖），仅跳过内容载体。
        // 相位旁带：按 chunk 形状记相位（与载体判据同语义——IM 档
        // 载体无源，这是 dock 状态机的相位来源）。notePhase 值不变跳 bump。
        if (viewOf(keys.dialogId) === 'im') {
          const d = ensureById(keys.dialogId);
          if (!d.streaming) { d.streaming = true; bump(keys.dialogId); }
          if (typeof chunk?.reasoning === 'string' && chunk.reasoning) notePhase(keys.dialogId, 'thinking');
          else if (Array.isArray(chunk?.toolCalls) && chunk.toolCalls.length > 0) notePhase(keys.dialogId, 'tooling');
          else if (typeof chunk?.delta === 'string' && chunk.delta) notePhase(keys.dialogId, 'replying');
          return;
        }
        const st = streamOf(streams, keys.dialogId);
        // 身份贯通：stepId/runId 提取（旧后端帧缺席 → undefined，回落启发式）
        const stepKeys = stepKeysOf({
          runId: meta?.runId ?? input?.meta?.runId,
          stepId: meta?.stepId ?? input?.meta?.stepId,
        });
        // 步级 seq 配对去重：帧携带 meta.seq 且 stepId 在场时按步记水位
        //（st.lastStepSeq）——同 stepId 的回退帧（seq < 已见：重放/迟到旧批）
        // 整帧丢弃（重放不回退），且先于下方 streaming 重点亮（过期帧不得
        // 复活光环）。stepId 前缀已含 runId——水位天然按 run 分段，跨 run
        // 永不混比。帧无 seq（旧后端）不记不丢，行为与现状完全一致（缺席
        // 回落）。
        const frameSeq = meta?.seq ?? input?.meta?.seq;
        if (typeof frameSeq === 'number' && stepKeys?.stepId !== undefined) {
          if (st.lastStepSeq === undefined) st.lastStepSeq = new Map();
          const seen = st.lastStepSeq.get(stepKeys.stepId);
          if (seen !== undefined && frameSeq < seen) return;
          st.lastStepSeq.set(stepKeys.stepId, frameSeq);
        }
        // 步载体惰性创建（无 step-started 帧）：首个携带 stepId 的 delta
        // 到达即建载体并登记 carrier 索引——流时序帧先行，durable 步事实
        //（step/journaled）随后收束。缺席回落启发式路径不变（carrierOf 的
        // lastStreaming 兜底与补登记仍在职）。
        // 乱序收口：lastStreaming 在场但驻留【别步 stepId】= 上一步
        // 收束帧丢失/迟到的残留载体——先定格收口（isStreaming=false，内容
        // 原样保留：步事实已在账本，settlement 重拉/收敛对账补权威行），再为
        // 本步建新载体。若因「有 lastStreaming」跳过建卡 → carrierOf 回落
        // 冒领 → 两步内容并轨一个气泡 + 终值全量替换抹空（「思考+正文消失
        // 只剩工具卡」根因链第二环）。
        if (stepKeys?.stepId !== undefined && !st.carrier.get(stepKeys.stepId)) {
          const stale = lastStreaming(dialogs.value[keys.dialogId]?.rawMessages ?? [], 'agent');
          if (stale === null
            || (stale.stepId !== undefined && stale.stepId !== stepKeys.stepId)) {
            // 残留他步载体：定格收口（内容原样保留——步事实在账本，重拉对账
            // 补权威行）后必须建本步新载体——只收不建会让本步首个 delta 被
            // carrierOf 回落判无载体而丢弃。
            if (stale !== null) reviseMsg(keys.dialogId, stale.id, (x) => ({ ...x, isStreaming: false }));
            onStepStart(keys.dialogId, isForActiveAgent(keys), stepKeys);
          }
          // stale 无驻留键/同键：carrierOf 回落认领（补登记）——不建第二卡
        }
        // run 级流式态重点亮（防光环偶发消失）：delta 到达 = run 确凿在流。
        // 断连 onOpen 清场 / 前端刷新撞边界帧丢失 / 发送看门狗误判回落之后，
        // 若只等 run-started/step-started 重建分区态——run 边界旁带为瞬态
        // 语义，边界帧一丢即无帧可落，光环熄到收束。delta 是最高频最确凿的
        // 在场证据，路由成功即点亮（幂等）；收束仍归自然收束步/after-run/
        // onOpen——边界语义不变。
        const d = ensureById(keys.dialogId);
        if (!d.streaming) {
          d.streaming = true;
          bump(keys.dialogId);
        }
        // 相位旁带（trace 档也记）：本档判据是载体，旁带不参与显示，
        // 但切档/重连要把相位快照带到 IM 档——不记则切档瞬间相位源断档，
        // dock 闪一下「唤醒中」。值未变时 notePhase 不 bump，高频帧零额外重算。
        if (typeof chunk?.reasoning === 'string' && chunk.reasoning) notePhase(keys.dialogId, 'thinking');
        else if (Array.isArray(chunk?.toolCalls) && chunk.toolCalls.length > 0) notePhase(keys.dialogId, 'tooling');
        else if (typeof chunk?.delta === 'string' && chunk.delta) notePhase(keys.dialogId, 'replying');
        const reasoning = typeof chunk?.reasoning === 'string' ? chunk.reasoning : '';
        if (reasoning) {
          if (!st.sawReasoning) {
            st.sawReasoning = true;
            // 思考相位起点：收束时定格「已思考 · XmYs」用
            st.reasoningStartAt = Date.now();
            // 思考消息 label 由组件按思考相位派生（思考中/已思考），不写占位 label
            onThinkingStart(keys.dialogId, {}, isForActiveAgent(keys), st, stepKeys);
            // 起点驻留消息：「思考中 · Xs」实时计时与收束
            // label 共用同源起点——组件重挂载/跨步重建不丢，收束不倒跳
            const liveAsst = carrierOf(keys.dialogId, st, stepKeys?.stepId);
            if (liveAsst && liveAsst.reasoningStartAt === undefined && st.reasoningStartAt) {
              reviseMsg(keys.dialogId, liveAsst.id, (x) => ({ ...x, reasoningStartAt: st.reasoningStartAt }));
            }
          }
          onThinkingUpdate(keys.dialogId, { delta: reasoning }, st, stepKeys);
        }
        const delta = typeof chunk?.delta === 'string' ? chunk.delta : '';
        if (delta) {
          if (st.sawReasoning && !st.reasoningClosed) closeThinking(keys.dialogId, st, stepKeys);
          // 步内相位序自判（textBeforeTools 的直播源）：首个正文 delta 到达
          // 时本步尚未见过工具分片 → 正文先行，标记到载体（思考过程卡片的
          // 步内渲染序依据；工具先行步不标，保持缺省序）。仅首次判定——
          // 后续 delta 不改写（相位已定）。
          if (!st.sawText) {
            st.sawText = true;
            if (!st.sawToolCall) {
              const asst = carrierOf(keys.dialogId, st, stepKeys?.stepId);
              if (asst) reviseMsg(keys.dialogId, asst.id, (x) => ({ ...x, textBeforeTools: true }));
            }
          }
          onMessageUpdate(keys.dialogId, { delta }, st, stepKeys);
        }
        if (Array.isArray(chunk?.toolCalls)) {
          st.sawToolCall = true;
          // 工具调用分片到场 = 模型离开思考相位（reasoning → tool_calls）
          if (st.sawReasoning && !st.reasoningClosed) closeThinking(keys.dialogId, st, stepKeys);
          for (const tc of chunk.toolCalls) {
            const idx = typeof tc?.index === 'number' ? tc.index : 0;
            // 累积式判定（对齐 chat() 聚合器的 if (frag.id) acc.id = frag.id）：
            // id/name 分片各自到达即记、双全才建卡——消灭"provider 拆片则
            // 永不建卡"的脆弱点。provider 的空冲洗片（"" id/name）不成为调用。
            if (!st.tools.has(idx)) st.tools.set(idx, { buf: '' });
            const acc = st.tools.get(idx)!;
            if (typeof tc?.id === 'string' && tc.id && !acc.id) acc.id = tc.id;
            if (typeof tc?.name === 'string' && tc.name && !acc.name) acc.name = tc.name;
            if (typeof tc?.argumentsDelta === 'string') acc.buf += tc.argumentsDelta;
            // 参数流式阶段即建 preparing 占位卡（只累积不建卡则模型打参数的
            // 数秒里界面纯静默）。按 index 去重（st.preps）；
            // 双全（id+name）即建；分片带真 id 时卡片直接用真 id，
            // 无占位升级窗口。
            if (acc.id && acc.name) {
              prepareToolCall(keys.dialogId, st, idx, acc.name, acc.id);
            }
            // run_code 参数草稿：code 字段可达数 KB，
            // 参数流式全程（数十秒）占位卡只有裸 spinner——粗提取已生成部分
            // 同步进 prep 条目与占位行，程序卡边生成边可见。终值由 delta-end
            // 的全量 arguments 覆盖。
            // vars（纯文本段串）同款粗提取——vars 常是整份文件正文、体量大于
            // code，不提取则参数阶段 vars 区空白。只增长才更新（两字段独立
            // 比较，避免每 delta 重建消息）。
            if (acc.name === 'run_code') {
              const codeDraft = extractPartialJsonString(acc.buf, 'code');
              const varsDraft = extractPartialJsonString(acc.buf, 'vars');
              const msgs2 = dialogs.value[keys.dialogId]?.rawMessages;
              const prep2 = msgs2 ? (() => {
                const asst2 = carrierOf(keys.dialogId, st, stepKeys?.stepId);
                return asst2 ? ((asst2.toolCalls ?? []) as any[]).find((x: any) => x.preparing && x.name === 'run_code') : undefined;
              })() : undefined;
              const patch: Record<string, string> = {};
              if (prep2) {
                const prev = (prep2.arguments ?? {}) as Record<string, unknown>;
                if (codeDraft !== undefined && codeDraft.length > (typeof prev.code === 'string' ? prev.code.length : 0)) patch.code = codeDraft;
                if (varsDraft !== undefined && varsDraft.length > (typeof prev.vars === 'string' ? prev.vars.length : 0)) patch.vars = varsDraft;
              }
              if (prep2 && Object.keys(patch).length > 0) {
                const nextArgs = { ...(prep2.arguments as object), ...patch };
                const asst2 = carrierOf(keys.dialogId, st, stepKeys?.stepId);
                if (asst2) reviseMsg(keys.dialogId, asst2.id, (x) => ({ ...x, toolCalls: (x.toolCalls as any[]).map((e: any) => (e.preparing && e.name === 'run_code') ? { ...e, arguments: nextArgs } : e) }));
                const row2 = [...msgs2!].reverse().find((m: any) => m.role === 'tool' && m.tool_call_id === prep2.id);
                if (row2) reviseMsg(keys.dialogId, row2.id, (x) => ({ ...x, arguments: nextArgs }));
                bump(keys.dialogId);
              }
            }
          }
        }
        return;
      }
      case 'llm/delta-end': {
        const [input, meta] = args as [any, any];
        const agent = frameAgentId(meta?.agent ?? input?.meta?.agent);
        const conv = meta?.conversationId ?? input?.meta?.conversationId;
        if (!isUserConversation(agent, conv)) return;
        const keys = routeDialog(agent, conv, meta?.sender ?? input?.meta?.sender, meta?.source ?? input?.meta?.source);
        if (!keys) return;
        noteStreamAgent(keys);
        // IM 档不建工具卡（本帧经 onToolStart 升级占位——过程面事实）
        if (viewOf(keys.dialogId) === 'im') return;
        const st = streamOf(streams, keys.dialogId);
        // 身份贯通：StreamState 不随 delta-end 丢弃——carrier 索引
        // 要活到步收束（after-step 按 stepId 定位载体收束 + 摘除索引）与
        // run 收束（工具事件经 call.runId 归宿）。参数累积态照旧清空。
        const toolAccs = [...st.tools.entries()].sort((x, y) => x[0] - y[0]);
        st.tools.clear();
        st.preps.clear();
        // 工具参数完成 → tool_execution.start 语义（升级 preparing 占位为真 id；
        // 累积式判定下 id/name 未双全的是幻影/中断残片，跳过不升级）
        for (const [, acc] of toolAccs) {
          if (!acc.id || !acc.name) continue;
          onToolStart(keys.dialogId, {
            tool_call_id: acc.id, tool_name: acc.name,
            arguments: parseArgs(acc.buf), label: acc.name,
          });
        }
        if (st.sawReasoning && !st.reasoningClosed) closeThinking(keys.dialogId, st, stepKeysOf(meta ?? input?.meta));
        return;
      }
      case 'tool/progress': {
        const [call, chunk] = args as [any, string];
        const agent = frameAgentId(call?.agentId);
        if (!isUserConversation(agent, call?.conversationId)) return;
        const keys = routeDialog(agent, call?.conversationId);
        if (!keys || typeof call?.toolCallId !== 'string' || !isForCurrentUser(keys)) return;
        // IM 档无工具载体——进度增量无处落，跳过。但进度帧是长工具窗口里
        // 唯一的在途证据（模型侧无 delta、工具侧只有 progress）——记 tooling
        // 相位并点亮 streaming，切档/重连窗口据此恢复 dock。
        if (viewOf(keys.dialogId) === 'im') {
          const d = ensureById(keys.dialogId);
          if (!d.streaming) { d.streaming = true; bump(keys.dialogId); }
          notePhase(keys.dialogId, 'tooling');
          return;
        }
        // trace 档同记（进度帧是刷新后长工具窗口的唯一相位证据——started/
        // delta 都在刷新前，只余 progress 时切档不至于落到「唤醒中」）
        notePhase(keys.dialogId, 'tooling');
        onToolUpdate(keys.dialogId, { tool_call_id: call.toolCallId, delta: String(chunk) });
        return;
      }
      case 'tool/panel': {
        // 结构化面板帧（cr-2118）：与 progress 同路由口径；IM 档无工具载体不落
        const [call, frame] = args as [any, PanelFrame | undefined];
        const agent = frameAgentId(call?.agentId);
        if (!isUserConversation(agent, call?.conversationId)) return;
        const keys = routeDialog(agent, call?.conversationId);
        if (!keys || typeof call?.toolCallId !== 'string' || !isForCurrentUser(keys)) return;
        if (viewOf(keys.dialogId) === 'im') return;
        if (!frame || typeof frame.rev !== 'number') return;
        notePhase(keys.dialogId, 'tooling');
        onToolPanel(keys.dialogId, { tool_call_id: call.toolCallId, frame });
        return;
      }
      case 'tool/started': {
        // 工具开始执行（before-execute 放行后 emit）：
        // run_code 子调用据此建 running 占位卡——终值前串行链阻塞可见。
        // 模型直调工具有模型侧占位（preparing/真 id 升级链），不在此建卡
        // （防与 onToolStart 双卡）；非 subcall 帧忽略。
        const [call] = args as [any];
        const agent = frameAgentId(call?.agentId);
        if (!isUserConversation(agent, call?.conversationId)) return;
        const keys = routeDialog(agent, call?.conversationId);
        if (!keys || typeof call?.toolCallId !== 'string' || !call.toolCallId) return;
        // IM 视图档：subcall 占位卡是过程面事实——不建（终值帧
        // 亦不消费，收束重拉补权威行）。相位旁带：工具在途登记照做
        // （ac-tools 放行后必发——模型直调与 subcall 全覆盖，并行工具各自
        // 独立计数）；终值 tool/result 闭合。trace 档不记——载体判据在职。
        if (viewOf(keys.dialogId) === 'im') {
          const d = ensureById(keys.dialogId);
          if (!d.streaming) { d.streaming = true; bump(keys.dialogId); }
          toolStarted(keys.dialogId, call.toolCallId);
          return;
        }
        // 执行窗口的相位快照（切档带去 IM 档——本档显示仍归载体）
        notePhase(keys.dialogId, 'tooling');
        if (call?.runCodeSubcall === true) {
          onSubcallStart(keys.dialogId, {
            tool_call_id: call.toolCallId,
            tool_name: typeof call?.name === 'string' ? call.name : '',
            arguments: call?.args,
            ...(typeof call?.runId === 'string' && call.runId ? { runId: call.runId } : {}),
          });
        }
        return;
      }
      case 'tool/result': {
        // 工具终值 = durable 事实投影（step/tool-call-result 行 → seq 锚直通；
        // 帧身份 = 事件身份）。subcall 标记/名/参随行内联（全文入主日志，
        // 投影随行）；result 已是 {ok,output?,error?} 形（落账面组装），
        // stringify 与 after-execute 帧同源。
        const [p] = args as [{ agent?: string; conversationId?: string; run?: string; toolCallId?: string; result?: any; subcall?: boolean; name?: string; arguments?: string; seq?: number } | undefined];
        const agent = frameAgentId(p?.agent);
        if (!isUserConversation(agent, p?.conversationId)) return;
        const keys = routeDialog(agent, p?.conversationId);
        // toolCallId 须非空：空 id 是聚合层的幻影调用（unknown tool 错误），
        // 放行会经位置回退把错误结果写进别的工具占位
        if (!keys || typeof p?.toolCallId !== 'string' || !p.toolCallId || !isForCurrentUser(keys)) return;
        // IM 档工具终值是过程面事实——IM 只消费投递事实（历史面由收束重拉
        // 补权威行）；trace 档维持既有行为。相位旁带：闭合在途工具（集合空
        // → 相位回落，等下一帧）。
        if (viewOf(keys.dialogId) === 'im') {
          const d = ensureById(keys.dialogId);
          if (!d.streaming) { d.streaming = true; bump(keys.dialogId); }
          toolSettled(keys.dialogId, p.toolCallId);
          return;
        }
        if (p.subcall === true) {
          onSubcallEnd(keys.dialogId, {
            tool_call_id: p.toolCallId,
            tool_name: typeof p.name === 'string' ? p.name : '',
            arguments: parseArgs(typeof p.arguments === 'string' ? p.arguments : ''),
            result: stringifyToolResult(p.result, undefined),
            ...(typeof p.run === 'string' && p.run ? { runId: p.run } : {}),
          });
          return;
        }
        onToolEnd(keys.dialogId, { tool_call_id: p.toolCallId, result: stringifyToolResult(p.result, undefined) });
        return;
      }
      case 'llm/chat-error': {
        const [input, error] = args as [any, unknown];
        const agent = frameAgentId(input?.meta?.agent);
        const conv = input?.meta?.conversationId;
        if (!isUserConversation(agent, conv)) return;
        const keys = routeDialog(agent, conv, input?.meta?.sender, input?.meta?.source);
        if (!keys) return;
        // IM 档 error 红条不建——与终稿/error 行同门控口径（服务端 im 投影
        // 不投该行，直播建行会在收束重拉后闪没）
        if (viewOf(keys.dialogId) === 'im') return;
        onMessageError(keys.dialogId, { content: errText(error) }, isForActiveAgent(keys));
        return;
      }
      case 'step/journaled': {
        // 步相位行批（journalStep 落账切片）的投影帧——行序即步内序，聚合
        // 归前端（reasoning → 正文/工具调用）；步末计量挂末行。并承载
        // ledger/step-journaled 锚帧职责：seq 水位补记 + 直播行 seq 身份锚。
        const [p] = args as [{ agent?: string; conversationId?: string; run?: string; step?: number; stepId?: string; seq?: number; rows?: Array<Record<string, unknown>> } | undefined];
        const agent = frameAgentId(p?.agent);
        if (!isUserConversation(agent, p?.conversationId)) return;
        const keys = routeDialog(agent, p?.conversationId);
        if (!keys) return;
        noteStreamAgent(keys);
        // IM 档不消费步相位帧（思考/正文/工具卡都是轨迹面事实）——不拦则
        // 活跃 run 期间 IM 视图仍建步行（「思考过程 · N 步」链栏），收束重拉
        // 才消失——直播与历史两套口径不一致（闪变）。
        if (viewOf(keys.dialogId) === 'im') return;
        const rows = Array.isArray(p?.rows) ? p.rows : [];
        if (rows.length === 0) return;
        const stepId = typeof p?.stepId === 'string' && p.stepId ? p.stepId : undefined;
        const st = streamOf(streams, keys.dialogId);
        // 相位行聚合 → 步终值记录（原 after-step 帧的 step 终值同形）
        let text = '';
        let reasoning = '';
        let reasoningMs: number | undefined;
        let elapsedMs: number | undefined;
        let usage: any;
        let lastTs: number | undefined;
        let aborted = false;
        const toolCalls: any[] = [];
        for (const r of rows) {
          const t = r.type;
          if (t === 'step/reasoning') {
            reasoning += String(r.text ?? '');
            if (typeof r.reasoningMs === 'number') reasoningMs = r.reasoningMs;
          } else if (t === 'step/content') {
            text += String(r.text ?? '');
          } else if (t === 'step/tool-call') {
            toolCalls.push({ id: r.toolCallId, name: r.name, arguments: r.arguments });
          }
          if (typeof r.timestamp === 'number') lastTs = r.timestamp;
          if (r.usage !== undefined) usage = r.usage;
          if (typeof r.elapsedMs === 'number') elapsedMs = r.elapsedMs;
          if (r.aborted === true) aborted = true;
        }
        const step: any = {
          index: typeof p?.step === 'number' ? p.step : 0,
          ...(stepId !== undefined ? { stepId } : {}),
          text, reasoning, toolCalls,
          ...(aborted ? { aborted: true } : {}),
          ...(reasoningMs !== undefined ? { reasoningMs } : {}),
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
          ...(usage !== undefined ? { usage } : {}),
          ...(lastTs !== undefined ? { ts: lastTs } : {}),
        };
        // 载体缺席（delta 全丢/重放窗口）→ 惰性建卡后落终值（无 step-started
        // 帧时的兜底创建面——与 delta 路径同一 onStepStart）。
        // 乱序收口（与 delta 前沿同款判定）：lastStreaming 驻留别步
        // stepId = 残留载体——同样先定格收口再建本步新卡（迟到收束帧补投
        // 到已流一步的分区即此形态）；同步收尾依赖（后到 carrier 定位后
        // onStepEnd 只关尾扫 isStreaming——收口在此先行无冲突）。
        if (stepId !== undefined && !st.carrier.get(stepId)) {
          const staleJ = lastStreaming(dialogs.value[keys.dialogId]?.rawMessages ?? [], 'agent');
          if (staleJ === null
            || (staleJ.stepId !== undefined && staleJ.stepId !== stepId)) {
            // 与 delta 前沿同款收口+建卡：残留他步载体定格后建本步
            // 新卡（终值随 onMessageEnd 落进新卡）；无驻留键/同键留给下方
            // carrier 定位（onStepStart 复用空占位逻辑也在职）。
            if (staleJ !== null) reviseMsg(keys.dialogId, staleJ.id, (x) => ({ ...x, isStreaming: false }));
            onStepStart(keys.dialogId, isForActiveAgent(keys), { runId: p?.run, stepId });
          }
        }
        // B2 seq 水位（只进不退）+ 载体锚（先查索引、再按 stepId 扫消息尾）。
        // 顺序在建卡之后：载体缺席窗口（delta 全丢/重放）到达的首帧，建卡
        // 在此同步补锚——seq 不因建卡时序静默丢失。
        if (typeof p?.seq === 'number' && stepId !== undefined) {
          if (st.lastStepSeq === undefined) st.lastStepSeq = new Map();
          const seen = st.lastStepSeq.get(stepId);
          if (seen === undefined || p.seq > seen) st.lastStepSeq.set(stepId, p.seq);
          const anchored = st.carrier.get(stepId)
            ?? [...dialogs.value[keys.dialogId]?.rawMessages ?? []].reverse().find((m: any) => m.stepId === stepId);
          if (anchored) reviseMsg(keys.dialogId, anchored.id, (x) => ({ ...x, seq: p.seq }));
        }
        const stKeys = stepKeysOf({ runId: p?.run, stepId });
        // 步终值：message.end（全量替换语义）+ step.end（关闭占位；
        // toolCalls 透传 = run 是否继续的判定依据——见 onStepEnd）
        if (isForCurrentUser(keys)) {
          // 链栏耗时校准：每轮 run 独立计时，锚推进 = 前锚 + 相邻两步 step.ts
          // 差分（后端时钟域——客户端/服务器时钟偏差在差分中抵消；首步无
          // 前锚 → 前端计时定格，帧传播延迟在首次校准即被吸收）。锚驻分区
          // run 级状态（run-started 重置），随步驻留消息（跨组件重挂载/切走
          // 切回不丢）
          const dCal = dialogs.value[keys.dialogId];
          let calibMs: number | undefined;
          if (typeof step?.ts === 'number' && dCal) {
            const prevTs = dCal.runAnchorBackendTs;
            if (prevTs !== undefined) {
              calibMs = (dCal.runAnchorMs ?? 0) + Math.max(0, step.ts - prevTs);
            } else {
              const t0 = dCal.runStartAt ?? lastStreaming(dCal.rawMessages, 'agent')?.runStartAt;
              calibMs = t0 !== undefined ? Math.max(0, Date.now() - t0) : undefined;
            }
            if (calibMs !== undefined) {
              dCal.runAnchorMs = calibMs;
              dCal.runAnchorBackendTs = step.ts;
            }
          }
          onMessageEnd(keys.dialogId, {
            content: String(step?.text ?? ''), reasoning: String(step?.reasoning ?? ''),
            // 中止步标记：中断态渲染依据——直播与历史同形
            ...(step?.aborted === true ? { aborted: true } : {}),
            // 思考耗时（后端权威 reasoningMs——与直播 closeThinking 同源定义）：
            // 覆盖前端推定的「已思考 · XmYs」label，消除流式帧延迟误差；
            // 中止步追加「已中断」段（与历史展开同款构造）
            ...(typeof step?.reasoningMs === 'number' && step.reasoningMs >= 1000
              ? { label: `已思考 · ${fmtElapsed(step.reasoningMs / 1000)}` + (step?.aborted === true ? ' · 已中断' : '') }
              : step?.aborted === true ? { label: '已中断' } : {}),
            // 步级 API 计时（loop 步记录 elapsedMs = dispatch 纯流时间）+
            // 步补全 token（usage.completion——输出口径，见 types.ts 注释）
            ...(typeof step?.elapsedMs === 'number' && step.elapsedMs >= 0 ? { apiMs: step.elapsedMs } : {}),
            ...(typeof step?.usage?.completion === 'number' && step.usage.completion >= 0 ? { apiCompletion: step.usage.completion } : {}),
            ...(calibMs !== undefined ? { runCalibMs: calibMs } : {}),
          }, streams.get(keys.dialogId), stKeys);
        }
        onStepEnd(keys.dialogId, { interrupted: false, toolCalls: step?.toolCalls }, isForActiveAgent(keys), stKeys);
        // 步终值时刻：仅活跃 Agent 的 run 置位（TokenGauge 等派生数据重取
        // 驱动——工具步在工具执行前到达，长工具运行中仪表即可刷新占用）
        if (isForActiveAgent(keys)) { lastStepEndAt.value = Date.now(); }
        return;
      }
      case 'run/settled': {
        // run 收束 = run-end 行 durable 落盘的投影（「落盘通知」与「重拉
        // 权威」合为一条因果链，无第二触发源）。
        // finish = 账本 run-end 行的收束词原样（五词：completed / max-steps /
        // veto / error / interrupted）；text = 同批终稿 message 行（对账补投
        // 形缺席 = ''，终稿以重拉权威行为准）。
        const [p] = args as [{ agent?: string; conversationId?: string; run?: string; seq?: number; finish?: string; text?: string; error?: string } | undefined];
        const agent = frameAgentId(p?.agent);
        if (!isUserConversation(agent, p?.conversationId)) return;
        const keys = routeDialog(agent, p?.conversationId);
        if (!keys) return;
        noteStreamAgent(keys);
        // 整理轮收尾清"正在整理"标记：请求帧登记了整理轮 run 键 → 只认该 run 的
        // 收束（收束点触发的归档，请求帧之后紧跟触发 run 自己的收束帧——不能被它
        // 熄灭）；无登记（旧后端帧）维持任意收束熄灭。archive/completed 兜底收口；
        // 非整理分区本无标记，等价。
        const reviewRun = archiveReviewRunOf.get(keys.dialogId);
        if (reviewRun === undefined || reviewRun === p?.run) {
          markArchiveReview(keys.dialogId, false);
          archiveReviewRunOf.delete(keys.dialogId);
        }
        const finish = String(p?.finish ?? 'error'); // 缺席不猜成成功（收束帧恒带 finish）
        if (finish === 'interrupted') {
          onInterrupted(keys.dialogId, isForActiveAgent(keys));
        } else if (finish === 'error') {
          onMessageError(keys.dialogId, { content: `生成失败：${errText(p?.error)}` }, isForActiveAgent(keys));
        }
        const active = isForActiveAgent(keys);
        // 终稿文本对 completed / max-steps / veto 照显示（末步文本、拦截说明都是可读事实）；
        // error / interrupted 已有各自的红条 / 中断收口，不重复落终稿
        onChatEnd(keys.dialogId, { content: finish === 'error' || finish === 'interrupted' ? '' : String(p?.text ?? '') }, active);
        // 收束信号（活跃会话）——token 仪表锚点采样重取驱动
        if (active) lastRunSettledAt.value = Date.now();
        // run 收束后台唤回：独立会话/直答的长任务在后台跑完——
        // 页面隐藏且不在该会话时弹系统通知（错误/中断已有红条反馈，只在
        // 正常完成时唤回；正在看的会话直播已可见，不打扰）。「正看该会话」
        // 用 activeDialogId 直比——isForActiveAgent 是 UI 信号门控语义，无激活
        // 上下文恒 true，不表达「用户是否在看」
        if (finish === 'completed' && keys.dialogId !== activeDialogId.value && pageHidden()) {
          const text = String(p?.text ?? '');
          notifyUser({
            title: `${agentDisplayName(agent)} · 已完成`,
            body: (text || '（无输出）').slice(0, 80),
            tag: keys.dialogId,
          });
        }
        // 收束后即时重拉首屏（delay=0，durable 确证；可达性保险归重连对账
        // 重拉 + 悬挂探针 + 发送 watchdog）：权威收束行替换 partial 检查点行
        // 与直播行，补 persistedMsgId 供分支/编辑/删除定位——不止覆盖「run 中
        // 做过历史合并」的分区（一直开着的会话同样需要换权威行）
        scheduleSettlementReload(keys.dialogId, p?.conversationId);
        return;
      }
      case 'session/context-injected': {
        // 流式运行期 context 注入可见性：技能注入等 context 行落账即通知——
        // 渲染为事件分隔行（与刷新后的 context 行同渲染位）。正文按阈值随帧
        //（cr-2188：小体积即到、卡到帧即可展开；超阈值不随直播帧，由紧随其后
        // 的 context/journaled 落盘确证帧按锚补入——cr-2225）
        // ——文案 = label 直出，与刷新后 toHistoryMessages 的
        // r.label ?? r.content 同源同形（label 已是完整文案，不拼前缀）；
        // label 缺席回落摘要词。
        const [conversationId, agentId, meta] = args as [string | undefined, string | undefined, { source?: unknown; label?: unknown; injectionId?: unknown; run?: unknown; bytes?: unknown; content?: unknown; payload?: unknown; origin?: unknown; delivery?: unknown } | undefined];
        if (!conversationId) return;
        const source = typeof meta?.source === 'string' ? meta.source : '';
        const label = typeof meta?.label === 'string' && meta.label ? meta.label : '';
        // 成因词 + 投递方式（silent 便签 / steer 忙路径事件的卡 kind）
        const frameOrigin = typeof meta?.origin === 'string' && meta.origin ? meta.origin : undefined;
        const frameDelivery = meta?.delivery === 'steer' || meta?.delivery === 'queue' || meta?.delivery === 'silent' ? meta.delivery : undefined;
        // 轻量 meta：bytes = 载入态显示；payload = 问答卡数据面
        const injectBytes = typeof meta?.bytes === 'number' && meta.bytes > 0 ? meta.bytes : undefined;
        // 小体积正文随帧（cr-2188）：壳侧已按阈值裁——在场即直落直播行
        const frameContent = typeof meta?.content === 'string' && meta.content ? meta.content : undefined;
        const payload = (meta?.payload && typeof meta.payload === 'object' ? meta.payload : undefined) as { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string } | undefined;
        const text = label || '已注入上下文';
        // injectionId（注入身份键）：直播行带锚——与刷新后的活投影行/提升行
        // 同 message_id，历史合并去重恒等生效；缺席（旧后端帧）回落本地 id
        const anchor = typeof meta?.injectionId === 'string' && meta.injectionId ? meta.injectionId : undefined;
        // run 归口键：帧携带（recordContext 发射时查活 run）——
        // run 死窗口注入缺席，直播行回落位置启发（与直落投影行同形）
        const injectRun = typeof meta?.run === 'string' && meta.run ? meta.run : undefined;
        // 注入型行（source 非机制词）带 source 挂直播行：
        // 挂轮判定读 source.kind；超阈值正文不广播（瘦身纪律——延迟重拉补；
        // 否则 run 存续期间直播卡恒裸 label 无从展开，收束重拉对长 run 迟到）。
        // IM 档不建注入卡（服务端 im 投影剔 context 行——直播建行会在收束
        // 重拉后闪没）；「正在整理」态照常点亮（下方逻辑不受此门影响）。
        const imView = viewOf((routeDialog(frameAgentId(agentId), conversationId) ?? { dialogId: '' as DialogId }).dialogId);
        if (imView !== 'im') showEventNotice(frameAgentId(agentId), conversationId, text, anchor, source || undefined, injectBytes, payload, injectRun, frameOrigin, frameDelivery, frameContent);
        // 正文 / 附件由 context/journaled 帧按锚补入（落盘确证，cr-2225）——此处
        // 不再调度 500ms 去抖重拉：账本变化的感知不再靠猜的常数 + 全量首屏 RPC；
        // 丢帧兜底 = 点开载入卡 loadInjectBodies 强制重拉 / 收束重拉。
        // 归档整理请求卡 = "正在整理"态点亮源；archive/completed 帧收口。
        if (source === ARCHIVE_REVIEW_REQUEST_SOURCE) {
          const rk0 = routeDialog(frameAgentId(agentId), conversationId);
          if (rk0) {
            markArchiveReview(rk0.dialogId, true);
            // 整理轮 run 键登记（熄灭只认它——见 archiveReviewRunOf）；帧无键则清登记
            if (injectRun !== undefined) archiveReviewRunOf.set(rk0.dialogId, injectRun);
            else archiveReviewRunOf.delete(rk0.dialogId);
          }
        }
        return;
      }
      case 'context/journaled': {
        // 注入 / 会话级 context 行落盘确证（ledger/event-appended 投影，cr-2225
        // 2026-12-30）：直播卡与账本行是同一份事实的两次更新——全文 / 附件随帧
        // 按锚原位补入，不等定时重拉。只吸收不建行：未命中直播行 = IM 档不建卡
        // / 帧丢失 / 分区未落首屏，历史重拉覆盖；直播值不回卷（历史值不覆盖）。
        const [p] = args as [{ agent?: string; conversationId?: string; anchor?: string; content?: string; attachments?: unknown } | undefined];
        const agent = frameAgentId(p?.agent);
        if (!isUserConversation(agent, p?.conversationId)) return;
        const keys = routeDialog(agent, p?.conversationId);
        if (!keys || typeof p?.anchor !== 'string' || !p.anchor) return;
        const live = dialogs.value[keys.dialogId]?.rawMessages.find((m) => m.role === 'event' && m.persistedMsgId === p.anchor);
        if (live === undefined) return;
        const files = attachmentFilesOf(p.attachments as Array<{ kind?: string; ref?: string; filename?: string }> | undefined);
        if (live.contextContent !== undefined && (live.files !== undefined || files === undefined)) return;
        reviseMsg(keys.dialogId, live.id, (x) => ({
          ...x,
          ...(x.contextContent === undefined && typeof p.content === 'string' ? { contextContent: p.content } : {}),
          ...(x.files === undefined && files !== undefined ? { files } : {}),
        }));
        bump(keys.dialogId);
        return;
      }
      case 'system/restarting': {
        // 后端重启：在途整理 run 的 after-run 不会再来——集合清空防悬挂
        if (archiveReviewing.value.size > 0) archiveReviewing.value = new Set();
        archiveReviewRunOf.clear();
        return;
      }
      case 'archive/completed': {
        // 归档完成 → 「正在整理」收口（cr-2176）：整理轮缺席形态（载体缺席 /
        // 投递失败直接落边界）没有 run/settled 可熄——此前该态只能靠任意 run
        // 收束兜底误打误撞清掉；chat-core 的 onSessionArchived 只管手工压缩
        // 反馈态，不碰 feed 的 archiveReviewing。
        const [p] = args as [{ agentId?: string; conversationId?: string } | undefined];
        const rk = routeDialog(frameAgentId(p?.agentId), p?.conversationId);
        if (rk) {
          markArchiveReview(rk.dialogId, false);
          archiveReviewRunOf.delete(rk.dialogId);
        }
        return;
      }
      case 'group/message-posted': {
        const [groupId, message] = args as [string, any];
        if (!groupId || !message) return;
        const from = String(message.from ?? '');
        const gDialog = groupDialog(groupId);
        const gd = ensureById(gDialog);
        // 行身份直采：帧 message.id = 行 requestId（宿主群行 /
        // user 桩桥接面两源恒带）——与历史行同键（刷新重拉双键去重、重投帧
        // 在场即弃）+ 轮身份键（同发言人连续帧不并轮——并轮即吞行）
        const mid = typeof message.id === 'string' && message.id ? message.id : undefined;
        if (mid !== undefined && gd.rawMessages.some(m => m.id === mid)) return;
        // [附件] 行剥离：群发正文由发送端合成（composeContent），live 帧
        // 也按 chips 呈现——与刷新后的群历史同形
        const posted = splitAttachmentLines(String(message.content ?? ''), attachmentFilesOf(message.attachments));
        pushMsg(gd, {
          ...(mid !== undefined ? { id: mid, turnId: mid, persistedMsgId: mid } : { id: uid('msg') }),
          role: 'agent', content: posted.content, agent_id: from, timestamp: Date.now(),
          ...(posted.files ? { files: posted.files } : {}),
        });
        touch(gDialog, from, posted.content, Date.now());
        bump(gDialog);
        return;
      }
      case 'router/message-received': {
        // 统一路由：说话人 = sender 端点 id。viewer 自己的发送（本地已上屏）
        // 跳过；其余（Agent→viewer 私信 / agent⇄agent 委托入站）按对桶路由
        // 进对应 pair 分区实时显示 + 未读。
        // source='event'（机制通知，空闲路径）不上屏：通知面由 ac-session 在
        // 事件行落账时发 session/context-injected（带注入身份锚 injectionId
        // ——直播行与刷新行同锚去重）；此处再渲染会双份。
        const [agentId, message, conversationId, sender, source] = args as
          [string, any, string, string?, string?, ...unknown[]];
        if (source === 'event') return;
        const from =
          typeof sender === 'string' && sender
            ? sender
            : typeof message?.name === 'string' && message.name
              ? message.name
              : '';
        showInbound(frameAgentId(agentId), message, conversationId, from);
        return;
      }
      case 'conversation/steered': {
        // 会话忙时注入活跃 run 的消息（busy 发送 / 机制通知的 steer 通道）
        // ——不经 router/message-received（busy 时无该帧），需在此上屏：
        //  · viewer 自己的发送（busy 排队）本地已上屏 → 跳过；
        //  · source='event'（如后台任务完成通知）不上屏：通知面由 ac-session
        //    在事件行落账/stash 时发 session/context-injected（带注入身份锚）；
        //    此处再渲染会双份。
        //  · 其余（agent⇄agent 注入）与 message-received 同款 agent 行。
        const [agentId, message, conversationId, , sender, source] = args as
          [string, any, string, string, string?, string?, ...unknown[]];
        const from = typeof sender === 'string' && sender ? sender : '';
        if (from === VIEWER_ID.value) return;
        const content = String(message?.content ?? '');
        if (!content) return;
        if (source === 'event') return;
        showInbound(frameAgentId(agentId), message, conversationId, from);
        return;
      }
      default:
        return; // 其余事件（agents/updated、archive/completed、plugin/* 等）由各自 store 订阅
    }
  }

  /** 测试/诊断入口：直接喂 preview 事件帧（参数序同事件目录） */
  function ingestFrame(type: string, args: unknown[]) {
    handleFrame(type, args);
  }

  // ── 订阅 wire 事件（单一分发点）──
  let initialized = false;
  function init() {
    if (initialized) return; // 重入守卫（chat-core init 幂等语义对齐）
    initialized = true;
    rpc.onEvent(handleFrame);
    // 重连后清理：断线期间发出的 history 请求已作废（status 残留 'loading'
    // 永久堵死分页）；断线中丢失收尾帧的分区也要关闭残留流式占位
    rpc.onOpen?.(() => {
      // 重连 = 直播帧断供：延迟关闭全部作废（计时器到点查表扑空）
      _spinHold.clear();
      // 全局忙态复位：收束帧（run-settled/after-run）在断线窗口
      // 丢失时无事件可落、忙态指示死锁——历史对账后由真实新帧重新点亮
      turnInProgress.value = false;
      for (const d of Object.values(dialogs.value)) {
        if (!d) continue;
        if (d.status === 'loading' || d.status === 'converging') d.status = 'ready';
        // 工具卡收口：断连窗口丢失 after-execute 帧的运行中卡片
        // 在此停转（无论分区是否 streaming——工具执行窗口分区可能尚未置位）
        closeRunningToolCalls(d.rawMessages);
        // 占位收口不以 d.streaming 为前提：run-started 帧在冷启动/
        // 刷新窗口丢失时分区 streaming 未置位而占位在场——按 streaming 门控
        // 则该形态的占位/工具行永不被收口（转圈不死）。重连 = 直播帧断供的
        // 确定性事实，任何 isStreaming 残留都是死行；真在跑的 run 由后续新帧
        //（delta/step-started 原地重建）或 resume 快照自然恢复。
        const wasStreaming = d.streaming || d.rawMessages.some(m => m.isStreaming);
        if (wasStreaming) {
          d.streaming = false;
          closeAllStreaming(d.rawMessages);
          bump(d.id);
        }
      }
      // 断线期间整理 run 的 after-run 帧丢失——"正在整理"态一并回落
      if (archiveReviewing.value.size > 0) archiveReviewing.value = new Set();
      archiveReviewRunOf.clear();
      // 历史对账：断线窗口丢失的帧只能
      // 靠兜底轮询（最坏一个 interval）或用户切会话补回——重连成功的这一
      // 刻是唯一确定性补偿时机。与切会话同管线（loadHistory 签名零改写），
      // requestId 时序守卫天然防乱序合并；首屏 fingerprint 短路服务端
      // unchanged 轻载荷（文件未变时成本 = 一次 RPC 往返）。只重拉当前
      // 活跃对话（不在视图的分区缺帧本就只有未读语义，下次进入自然全量）。
      const resume = activeDialogId.value;
      if (resume) {
        const { kind, key } = parseDialogId(resume);
        // resyncRetry：restart_host 后首连常撞宿主 boot 早期窗口，
        // 一次性拉取失败即静默——历史对账失败退避重试（loadGroupHistory 自带
        //  requestId 守卫，重复触发安全）
        if (kind === 'single') resyncRetry('feed.reconnect', () => { loadHistory(resume, VIEWER_ID.value, key, key); return Promise.resolve(); });
        else if (kind === 'group') resyncRetry('feed.reconnect', () => loadGroupHistory(resume, key));
        else if (pairHasViewer(key)) resyncRetry('feed.reconnect', () => { loadHistory(resume, VIEWER_ID.value, pairPartnerOf(key)); return Promise.resolve(); });
        // 非 viewer 对桶（只读视角）无写口——重连恢复只覆盖 viewer 主路径
      }
    });
  }

  /** 权威在途登记表：dialogId → true（shell conversation/stats
   *  确认在跑）/ false（权威判死——本地帧残留为死行）。写口归消费方轮询
   *  （RunStatusDockHost）；读口 runInFlight 优先权威 miss 判死（20s 静默
   *  豁免窗对齐悬挂探针 STREAM_STALE_PROBE_MS 口径），无记录 = 本地帧自治。
   *  判死联动消息行收口：settleDeadDialog 由 Dock 在「权威 miss +
   *  静默超窗」确证时调用——状态卡 hidden 之外，把该分区消息行的运行态
   *  一并收口（只收状态卡会留工具卡 running 残留 = 「状态条消失、卡片还在
   *  转」的割裂形态）。 */
  const authoritativeRuns = ref<Record<DialogId, boolean>>({});

  /** 权威判死联动消息行收口：分区死行的一切运行态关停（幂等）。
   *  与 onStaleProbeFire 判死路径同款双收口；不做 convergeDialog（重拉由
   *  探针/切回路径负责，本原语只管关停——避免 Dock 轮询触发额外 RPC 放大）。 */
  function settleDeadDialog(id: DialogId): void {
    const d = dialogs.value[id];
    if (!d) return;
    const hadLive = d.streaming || d.rawMessages.some(m => m.isStreaming)
      || (d.rawMessages as any[]).some(m => (m.toolCalls ?? []).some?.((tc: any) => tc.running === true));
    if (!hadLive) return;
    closeAllStreaming(d.rawMessages);
    closeRunningToolCalls(d.rawMessages);
    d.streaming = false;
    clearRunPhase(id); // 权威判死：相位旁带整清（死行运行态全收口）
    bump(id);
  }

  // 观察窗读面接线：dev 控制台暴露 readFallbackProbes。计数器模块级、页面级
  // 生命周期（刷新清零）——观察语义即「本页面会话累计」。非浏览器（Node
  // 测试进程）无 window，typeof 守卫跳过；非安全边界（module-system 同款
  // 定界——仅诊断面）。
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>)['__AC_FALLBACK_PROBES__'] = readFallbackProbes;
    // 帧调度器统计挂 window——「每帧恰一次提交」等口径经 CDP/控制台可观测
    //（frameStats 只读快照，复位走 resetFrameScheduler——诊断面，同
    // FALLBACK_PROBES 定界）。
    (window as unknown as Record<string, unknown>)['__AC_FRAME_STATS__'] = frameStats;
  }

  return {
    // state / 派生
    dialogs, activeDialogId, activeDialog, activeAgentId, activeGroupId, activeSingleId,
    authoritativeRuns, settleDeadDialog,
    setActiveGroup, clearActiveGroup, setActiveSingle, clearActiveSingle,
    turnInProgress, lastStepEndAt, lastRunSettledAt, archivePending,
    loadingHistory, hasMoreHistory,
    getDialog, getRaw, getTurns,
    // 原语
    ensureById, append, removeMessage, replaceMessage, truncateAfter, resetDialog, setRaw,
    maybeEvict, // 热集对账（测试面显式调用）
    // busy 排队发送回显登记（chat store 排队路径专用）
    registerQueuedSend, dropQueuedSend,
    // 历史
    loadHistory, loadMoreHistory, mergeHistory, convergeDialog,
    loadGroupHistory, loadOlderGroupHistory, loadPairHistory, loadOlderPairHistory,
    // 视图档（dual-view 显式目标档）
    setViewMode,
    // 步懒加载：链栏展开时按 run 拉全量 steps 换身摘要行
    loadRunSteps,
    // 注入卡正文按需拉取（点开载入中的卡 → 立即强制重拉该分区）
    loadInjectBodies,
    // 群成员轨迹下钻
    openMemberStream,
    // 事件
    ingestFrame, init, handleResume: onSessionResume,
    // 传输面（消费方轮询 RPC 用——权威对账；测试独立实例 = offlineRpc）
    rpc,
  };
}

export type FeedCore = ReturnType<typeof createFeedCore>;
/** ref 自动解包视图（pinia store / reactive(core) 同构访问面） */
export type FeedView = { [K in keyof FeedCore]: import('vue').UnwrapRef<FeedCore[K]> };
