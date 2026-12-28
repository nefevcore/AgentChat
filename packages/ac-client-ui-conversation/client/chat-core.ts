// ============================================================
// ac-client-ui-conversation/client/chat-core.ts —— 会话动作核心
//
// 业务动作（发送/中断/排队/交互/预览/压缩反馈）+ 非消息状态；委托
// feed 核心（发送/中断/排队归 conversation 服务，interaction/compress
// 段随域走）。rpc 传输参数化（RpcClientFace 契约面注入——webui 门面
// 传 wireRpc，ConversationService 传 ctx.rpc；deliver 长超时经可选
// requestId/timeoutMs 透传）。
// ============================================================
import { ref, computed, toRefs } from 'vue';
import { clientRuntime, type RpcClientFace } from 'ac-client-runtime';
import type { ChatMessage } from './types.ts';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import type { RosterCore } from 'ac-client-ui-agents/client';
import { logger } from 'ac-client-ui-renderer/client/api';
import { VIEWER_ID } from './viewer.ts';
import { toToolDefs, chatPresence, pickPending, uid, type AskQuestionsUiState, type ApprovalUiState, type FormUiState, type PanelApi, type PanelToolResult, type PanelUiState, type PendingUiState } from './chatOps.ts';
import type { FormAnswerUi } from './types.ts';
import { directDialog, singleDialog, bucketKey, pairConversationKey, parseDialogId, splitAttachmentLines, pairPartnerOf, type DialogId } from './feed.ts';
import { isImageRef } from './media.ts';
import { agentInFlight } from './runStatus.ts';
import { FollowGuard, parseResyncSignal } from 'ac-wire-format';
import type { FeedView } from './feed-core.ts';

/** deliver RPC 等整轮 run 收束才返回（web-api 语义）——长 run 专属超时
 *  （普通 RPC 缺省 60s；工具密集的 run 轻松超过，60s 会把"运行中"误报成
 *  "发送失败：rpc conversation/deliver 超时"） */
const DELIVER_RPC_TIMEOUT_MS = 10 * 60_000;

/**
 * 会话上下文（ChatContext 抽象）：
 *   pair = 用户↔Agent 一对一
 *   single = 独立会话（sessionId 决定历史/投递维度；agentId 仍是消息路由目标）
 * 动作层统一经 resolveContext() 取上下文：WS 载荷带 session、feed 分区用
 * single dialog。
 */
interface ChatContext {
  kind: 'pair' | 'single';
  /** 消息路由目标 Agent（single 场景 = session.json 的 agentId；空会话回退默认预设） */
  agentId: string;
  /** 独立会话 id（仅 single） */
  sessionId?: string;
  /** 会话级模型覆盖（仅 single；singles 引用语义——投递时随信封透传 router） */
  model?: string;
}

/** 会话动作核心工厂（feed 依赖注入：pinia store 或 reactive(core) 同构；
 *  rpc = 宿主传输面——webui 门面传 wireRpc，ConversationService 传
 *  ctx.rpc；roster = 名册核心取用器（惰性解析，缺省 useRosterCore——
 *  app 内 ctx.roster.core，单测可显式注入隔离实例） */
/** system-prompt 预览段：与宿主 SystemPromptPreview.sections 同形——
 *  owner = 注册行 id（CALLER 前缀 / 快照冻结段为 null） */
export interface SystemPromptSection {
  name: string;
  order: number;
  owner: string | null;
  text: string;
}

export function createChatCore(feed: FeedView, rpc: RpcClientFace, roster: () => RosterCore = useRosterCore) {

  const activeAgent = () => roster().activeAgentId.value;

  /** 当前会话上下文：显式 single 激活优先；否则当前 Agent（pair，现状语义） */
  function resolveContext(): ChatContext | null {
    if (feed.activeSingleId) {
      // single：agentId/model 由调用方在激活时经 setSingleContext 声明（feed 只存 sessionId）
      const meta = singleMeta.get(feed.activeSingleId);
      if (meta) {
        return {
          kind: 'single',
          agentId: meta.agentId,
          sessionId: feed.activeSingleId,
          ...(meta.model ? { model: meta.model } : {}),
        };
      }
    }
    const agentId = activeAgent();
    return agentId ? { kind: 'pair', agentId } : null;
  }

  /** single 会话元信息（agentId/模型覆盖等；激活时登记） */
  const singleMeta = new Map<string, { agentId: string; model?: string }>();

  /** 激活独立会话上下文（页面路由用；agentId/model 来自 session 元数据，feed 据此登记消息身份） */
  function setSingleContext(sessionId: string, agentId: string, model?: string) {
    singleMeta.set(sessionId, { agentId, ...(model ? { model } : {}) });
    feed.setActiveSingle(sessionId, agentId);
    // 刷新/切换恢复：查询该会话的活跃快照（带 session 精确匹配——同一 Agent
    // 多个 single 会话并存时按 agentId 匹配会拿到别的会话的快照，恢复即串台；
    // 运行中 → 合成最小 active 快照恢复当前轮；空闲 → active:false 无害忽略）
    if (agentId) void subscribeResume(agentId, sessionId);
  }
  /** 退出独立会话上下文（回到 pair） */
  function clearSingleContext() {
    feed.clearActiveSingle();
  }

  /**
   * conversation/stats → resume 恢复（刷新/切回时的运行中会话）。
   * 命中 running → 先拉一次 session/history（journal 活投影已带回全部
   * 已完成步——若只合成 steps:[] 空壳快照，历史 RPC 慢/失败时界面 =
   * 空会话 + 转圈）。历史响应经 feed.onHistory 常规管线（journal 步行
   * 展开 + resume 快照补合），失败回落最小空壳快照（保底：至少点亮流式
   * 占位与忙态）。空闲 → active:false。
   * 拉壳窗（仅 spawning 命中）：run 尚未诞生、无帧可并——不定罪也不造
   * 空快照，本地 streaming 已撑住「正在启动 Agent 壳」显示；壳起来
   * run-started 直播帧自然接管。定活口径 = agentInFlight（唯一定源）。
   */
  /** 子/任务会话 presence 首拉：一次性——页面刷新后已知 id 册从空开始，
   *  靠本拉取补齐（此后由 subagents/updated 帧维护）。失败静默（presence
   *  就绪前窗口仍可能漏，就绪后正常路由——与 knownSingles 同款）。
   *  清单源 = subagentBoard 投影（RunTrackingPanel / SubagentConversationView
   *  同页已拉同一清单，refresh 在途合并 = 多消费方共一次 RPC，不独立
   *  发 subagents/list）。board 行缺席（无 runtime / 行未装，结构子集经 cast
   *  取——跨行不引用对方类型）→ RPC 自取，语义同前。 */
  let childrenPresenceFetched = false;
  async function ensureChildrenPresence(): Promise<void> {
    if (childrenPresenceFetched) return;
    childrenPresenceFetched = true;
    try {
      const board = (clientRuntime() as { subagentBoard?: { refresh(): Promise<void>; subs: { value: Array<{ subId: string }> | null } } } | undefined)?.subagentBoard;
      if (board !== undefined) {
        await board.refresh();
        for (const s of board.subs.value ?? []) chatPresence.knownChildren.add(s.subId);
        return;
      }
      const r = await rpc.call<{ subs?: Array<{ id?: unknown }> }>('subagents/list', { limit: 100 });
      for (const s of r.subs ?? []) {
        if (typeof s.id === 'string' && s.id !== '') chatPresence.knownChildren.add(s.id);
      }
    } catch { /* 行未装/断连——静默（帧面随后补齐） */ }
  }
  void ensureChildrenPresence();

  async function subscribeResume(agentId: string, session?: string): Promise<void> {
    try {
      const stats = await rpc.call<{ running?: Array<{ agentId: string; conversationId: string }>; spawning?: string[] }>('conversation/stats');
      const conv = session ?? bucketKey(VIEWER_ID.value, agentId);
      const hit = (stats.running ?? []).find((r) => r.agentId === agentId && r.conversationId === conv);
      if (!hit) {
        if (agentInFlight(stats, agentId, conv)) return; // 拉壳在飞：无事可恢复，等帧
        feed.handleResume({ active: false, agentId, ...(session ? { session } : {}) });
        return;
      }
      // 真实数据源：feed.loadHistory（session/history + subcalls 投影 +
      // onHistory 路由 + journal 步行展开 + resume 快照补合——与切会话
      // 完全同管线）。到达序两种都正确：先快照后历史 →
      // onSessionResume 挂起、onHistory 首屏后补合；先历史后快照 → 直接合并。
      const dialogId = session ? singleDialog(session) : directDialog(agentId);
      feed.loadHistory(dialogId, VIEWER_ID.value, agentId, session);
      feed.handleResume({
        active: true, agentId, ...(session ? { session } : {}),
        phase: 'message', content: '', thinking: '', label: '', toolCallId: '', toolName: '',
        steps: [], userMessages: [],
      });
    } catch { /* stats 失败静默（刷新恢复是尽力而为） */ }
  }

  /** ctx → feed 分区键（pair = direct dialog；single = single dialog） */
  function ctxDialog(ctx: ChatContext): DialogId {
    return ctx.kind === 'single' && ctx.sessionId
      ? singleDialog(ctx.sessionId)
      : directDialog(ctx.agentId);
  }
  /**
   * 当前会话上下文是否生成中（per-dialog 流式态）。全局 turnInProgress 会被
   * 任何会话的运行点亮——用它驱动输入框会让别的会话流式时当前会话误显
   * 「打断并发送」，且发送前的自动打断会误杀其他会话的运行（隔离缺陷）。
   * 无活跃会话时（activeDialogId = null——移动端导航态/选中被清空）恒 false：
   * 没有可归属的生成目标；否则别的会话的 run 会把主按钮点亮成「停止」，
   * 点它走 interruptGeneration 而非 send，消息发不出去。发送走 send，忙态
   * 由壳侧 lane 决策兜底。
   */
  const contextBusy = computed(() => {
    const id = feed.activeDialogId;
    if (!id) return false;
    return feed.getDialog(id)?.streaming === true;
  });

  // ══ 视图状态（委托 feed，storeToRefs 保持响应式引用）══
  const {
    activeDialogId, turnInProgress,
    loadingHistory, hasMoreHistory, lastStepEndAt, lastRunSettledAt, archivePending,
  } = toRefs(feed);

  // ══ 归档 / 记忆整理反馈（非消息状态；tone 语义态 → FeedbackNotice 派生图标/配色）══
  // 编排层术语统一 archive 族（compress* 态名与 archive 同指归档整理）。
  const compressPending = ref(false);
  /** 手工归档进行中的会话键（conversationId）——完成帧按它精确复位
   *  pending（后台自动归档的完成帧不误清手工进行中的状态） */
  const pendingArchiveConv = ref('');
  const compressFeedback = ref('');
  const compressTone = ref<'info' | 'ok' | 'error'>('info');
  /** 归档完成时刻（当前 Agent）——token 仪表等"无步终值也会变"的派生
   *  数据在归档 compact 后需要重取（lastStepEndAt 不覆盖该时刻） */
  const sessionArchivedAt = ref(0);
  let compressFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  function setCompressFeedback(text: string, tone: 'info' | 'ok' | 'error' = 'info') {
    compressFeedback.value = text;
    compressTone.value = tone;
  }

  /** 投递反馈（ack busy / 发送失败等；tone 语义态 → FeedbackNotice 派生） */
  const busyFeedback = ref('');
  const busyTone = ref<'info' | 'error'>('info');
  let busyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  function setBusyFeedback(text: string, tone: 'info' | 'error' = 'info') {
    busyFeedback.value = text;
    busyTone.value = tone;
  }

  // ══ 待答交互（durable interaction 按 kind 一列：ask_questions / approval / …）══
  /** 全部待答交互（恒按 created_at 升序）。live opened 帧与 interaction/list
   *  恢复记录共同维护——多个 Agent（或同一 Agent 多会话）并发时各有各的作答
   *  入口，互不覆盖；作答/超时/别处已答按 id 移除。各 kind 的当前条目经
   *  currentOf 路由，dock 卡各读自己 kind。 */
  const pendingByKind = ref<PendingUiState[]>([]);

  /**
   * 当前上下文的待答条目池（升序）：会话键路由（pair = viewer 对桶 / single =
   * sid，与 interaction record 的 key 同词表）精确匹配优先；旧载荷无 key 回落
   * agent 匹配（无 agent_id 放行——兼容）。切到哪个会话就答哪个会话的，别家
   * 更新的条目不占槽遮挡。pick 决定取哪个 kind（面板族按 kind 归一词取）。
   */
  function poolOf<T extends PendingUiState>(pick: (it: PendingUiState) => it is T): T[] {
    const ctx = resolveContext();
    if (!ctx) return [];
    const convKey = ctx.kind === 'single' && ctx.sessionId
      ? ctx.sessionId
      : bucketKey(VIEWER_ID.value, ctx.agentId);
    const mine = pendingByKind.value.filter(pick);
    const keyed = mine.filter((it) => it.key === convKey);
    return keyed.length > 0
      ? keyed
      : mine.filter((it) => !it.key && (!it.agent_id || it.agent_id === ctx.agentId));
  }
  /** 当前上下文某 kind 的待答条目：newest = 取最新（审批：后到的先批），缺省取最早
   *  （提问 / 表单：先问先答） */
  function currentOf<T extends PendingUiState>(kind: string, newest = false): T | null {
    const pool = poolOf((it): it is T => it.kind === kind);
    return pool.length > 0 ? pool[newest ? pool.length - 1 : 0] : null;
  }
  /** 当前上下文的待答提问（ask_questions dock 卡数据面） */
  const interaction = computed(() => currentOf<AskQuestionsUiState>('ask_questions'));
  /** 当前上下文的待审批（approval dock 卡数据面：base+有人桶的询问提权） */
  const approval = computed(() => currentOf<ApprovalUiState>('approval', true));
  /** 当前上下文的待填表单（form dock 卡数据面：先发起先填） */
  const form = computed(() => currentOf<FormUiState>('form'));
  /**
   * 当前上下文的自定义面板（cr-2120；升序，跨 type 混排——dock 卡取首张、
   * 同会话其余排队计数）。kind 归一为 'panel'，类型在 panelType。
   */
  const panels = computed(() => poolOf((it): it is PanelUiState => it.kind === 'panel'));
  /** 当前上下文某类型的面板（域行按 type 取自己的卡；先发起先答） */
  function panelOf(type: string): PanelUiState | null {
    return panels.value.find((p) => p.panelType === type) ?? null;
  }
  /** ask 专属视图（升序）——会话列表徽标 / 提问卡排队计数的消费面 */
  const pendingInteractions = computed(() => pendingByKind.value.filter((it): it is AskQuestionsUiState => it.kind === 'ask_questions'));
  /** 某 kind 的全部待答条目（升序） */
  function pendingOf(kind: string): PendingUiState[] {
    return pendingByKind.value.filter((it) => it.kind === kind);
  }

  /** 载荷入列（live 帧 / 恢复记录两形归一见 chat-ops pickPending）：按
   *  interaction_id upsert（同 id 重放仅刷新剩余倒计时），列表恒升序（先问先答
   *  ——多条并存时旧条目优先展示，新条目排队队尾，不打断正在作答的卡）。 */
  function applyPending(r: Record<string, unknown> | null | undefined, opts: { quiet?: boolean; cause?: 'updated' | 'acted' } = {}): void {
    const state = pickPending(r);
    if (!state) return;
    if (opts.cause) Object.assign(state, { last_event: opts.cause });
    pendingByKind.value = [
      ...pendingByKind.value.filter((it) => it.interaction_id !== state.interaction_id),
      state,
    ].sort((a, b) => a.created_at - b.created_at);
    // quiet（cr-2119 updated / acted 帧）：同 id 原位换身只刷新规格 / rev，不点亮忙态
    if (!opts.quiet) turnInProgress.value = true;
  }

  /** 按 id 移除（作答提交 / 本端关闭 / 别处已答 replied / 后端超时 closed） */
  function removePending(id: string): void {
    pendingByKind.value = pendingByKind.value.filter((it) => it.interaction_id !== id);
  }

  /** 提交审批：approved=true 时 scope 选档（'call' 仅本次 = 原语义；
   *  'run' 本轮全部——本会话本轮 run 内后续 needPermission 调用免再询问，
   *  run 收束自动失效）；false = 拒绝。answer 形状见后端 parseApprovalAnswer。 */
  function respondApproval(approved: boolean, scope: 'call' | 'run' = 'call'): void {
    const current = approval.value;
    if (!current) return;
    const answer = approved ? { approved: true, scope } : false;
    void rpc.call<{ status?: string; answer?: unknown }>('interaction/reply', {
      id: current.interaction_id,
      answer,
    }).then((outcome) => {
      // 多端竞态：duplicate 且已落盘答案与本端不同源 = 其他端已先
      // 批/先拒——如实提示（先答者赢是 store 状态机保证，此处只补反馈面）。
      if (outcome.status === 'duplicate' && JSON.stringify(outcome.answer) !== JSON.stringify(answer)) {
        setBusyFeedback('该审批已在其他端处理，本端操作未生效');
        if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
        busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 8_000);
      }
    }).catch(() => undefined);
    removePending(current.interaction_id);
  }

  /** pending 恢复在途共享：onOpen / 首屏 init / remote/resync 多路
   *  同拍只发一趟 interaction/list——落定即释放（重连后的恢复是新航班）。 */
  let restoreFlight: Promise<void> | null = null;

  /** 刷新/重连恢复：一次拉取全部 pending 交互，按 kind 各归其卡（每条各有会话
   *  归属，按上下文路由展示；一列共用同一份载荷，只发一次 RPC）。opened 事件
   *  只在工具调用时刻广播一次——页面刷新后无人重推；write-ahead store 是唯一
   *  恢复源。对账语义：快照是 pending 真源——发出请求时已在本地、快照里却没有
   *  的条目 = 离线期间已被答/关闭（事件错过），剔除；请求在途期间新到的 live
   *  opened（不在快照）保留。 */
  function restorePending(): Promise<void> {
    restoreFlight ??= (async (): Promise<void> => {
      try {
        const before = new Set(pendingByKind.value.map((it) => it.interaction_id));
        const r = await rpc.call<{ interactions?: Array<Record<string, unknown>> }>('interaction/list', { state: 'pending' });
        const restored = (r.interactions ?? [])
          .map((it) => pickPending(it))
          .filter((s): s is PendingUiState => !!s);
        const restoredIds = new Set(restored.map((s) => s.interaction_id));
        pendingByKind.value = [
          ...restored,
          ...pendingByKind.value.filter((it) => !before.has(it.interaction_id) && !restoredIds.has(it.interaction_id)),
        ].sort((a, b) => a.created_at - b.created_at);
      } catch { /* 恢复尽力而为（后端不可达/旧后端无该 RPC） */ }
    })().finally(() => { restoreFlight = null; });
    return restoreFlight;
  }

  //（onWireOpen 订阅与首次恢复随 init() 执行——见文件尾幂等守卫块）

  // ══ System Prompt 预览 ══
  const systemPromptLoading = ref(false);
  const systemPromptContent = ref('');
  /** 段清单：agents/system-prompt 回执 sections——面板按段折叠 /
   *  标来源行 / 算占比的构成面。拦截链整体改写或旧宿主回执时为空（按单块终值呈现）。 */
  const systemPromptSections = ref<SystemPromptSection[]>([]);
  const systemPromptError = ref('');

  // ══ 工具定义（Token 弹层固定开销估算用；工具面的预览/编辑走 Agent 配置的插件工具面）══
  const toolDefsLoading = ref(false);
  const toolDefs = ref<any[]>([]);

  /** 固定开销面请求代：迟到响应按号丢弃——快速切换时旧会话的
   *  systemPrompt/toolDefs 不得回写覆盖新的。两面各用独立序号轴：TokenGauge
   *  弹层打开时两请求连发，共享一轴会让 system-prompt 的响应恒被 toolDefs
   *  抬号丢弃 → loading 卡 true、无锚态分子恒少算系统提示词。 */
  let systemPromptSeq = 0;
  let toolDefsSeq = 0;


  // ══ 会话工具调用模式快照 ══
  /** 当前会话的工具调用模式覆盖（''=跟随；ChatInput 写口 conv-settings
   *  成功后同步 bump——system-prompt 预览/Token 估算面据此得知装配面
   *  已变，重取反映程序化 SDK 投影块/收窄后的工具 schema）。 */
  const convToolMode = ref<'' | 'tc-base' | 'tc-programmatic' | 'tc-none'>('');
  function setConvToolMode(v: '' | 'tc-base' | 'tc-programmatic' | 'tc-none') {
    convToolMode.value = v;
  }

  /** 当前会话的浏览器档覆盖（''=跟随；ChatInput 写口成功后 bump——browser
   *  进/出工具面 → Token 估算固定开销重取，同 convToolMode 口径）。 */
  const convBrowserTier = ref<'' | 'observe' | 'manipulate' | 'inject' | 'disabled'>('');
  function setConvBrowserTier(v: '' | 'observe' | 'manipulate' | 'inject' | 'disabled') {
    convBrowserTier.value = v;
  }

  // ── Actions ──

  /** 发送后流式态看门狗：后端重启/事件丢失时无 stepStart/stepEnd/chatEnd，
   *  分区 streaming 永真 → contextBusy 永久卡"停止"态。到期检查：
   *  分区里已无任何流式占位仍标记 streaming → 先问权威（本地静默不单独
   *  定罪——spawning/慢 run 由 stats 澄清）；权威也说不在跑才回落并提示；
   *  RPC 失败（后端不可达与死行不可区分）不定罪——重新武装下一轮（悬挂
   *  探针/Dock 对账同口径；真死 run 由探针 3min + Dock 20s 静默判死兜底
   *  收敛）。在途判据含未闭合工具行（content 空）：streaming 升格 run 级后，
   *  工具执行窗口（after-step 已关占位、结果未回）run 仍活着——长工具不误报。 */
  function armSendWatchdog(dialogId: DialogId) {
    setTimeout(() => void (async () => {
      const d = feed.getDialog(dialogId);
      if (!d || !d.streaming) return;
      const hasLive = d.rawMessages.some(m => m.isStreaming || (m.role === 'tool' && !m.content));
      if (!hasLive) {
        const { kind, key } = parseDialogId(dialogId);
        // single 权威键 = 激活时登记的目标 Agent（agentKeyOf 同口径）。若回落
        // feed.activeAgentId || key 会依赖 roster 选中——进入独立会话时选中被
        // 显式清空（SessionList.selectSingle），回落 sessionId 匹配 stats 的
        // agentId 恒 miss → 步边界空窗采样必误杀。
        const agent = kind === 'single' ? (singleMeta.get(key)?.agentId ?? key) : pairPartnerOf(key);
        const conv = kind === 'single' ? key : pairConversationKey(key);
        try {
          const stats = await rpc.call<{ running?: Array<{ agentId: string; conversationId: string }>; spawning?: string[] }>('conversation/stats');
          if (agentInFlight(stats, agent, conv)) {
            armSendWatchdog(dialogId); // 权威说在跑（含拉壳窗）——重新武装下一轮
            return;
          }
        } catch {
          // 后端不可达与死行不可区分——不定罪（悬挂探针/Dock 对账同口径），
          // 重新武装下一轮（网络瞬断若按断链杀会闪红条）。
          armSendWatchdog(dialogId);
          return;
        }
        d.streaming = false;
        turnInProgress.value = false;
        // 收敛：看门狗触发 = 事件链断裂确证——关停已由上文 streaming=false
        // 完成，此处再拉权威首屏替换本地猜测（run 实际已在别处收束/被中断
        // 的窗口，临时态由服务端真相拉直）。
        feed.convergeDialog(dialogId, true);
        setBusyFeedback('发送后长时间无响应（连接可能已中断），请重试或检查后端状态', 'error');
        if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
        busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 6000);
      }
    })(), 30_000);
  }

  /** 投递（Port B）：requestId 直达传输层幂等键（重连 flush 重发同 id → 后端
   *  deduped ack）。直答路径前端透传——会话键（pairKey(viewer, agent)）与
   *  sender 由后端 web-api 边界显式计算；single 显式传 sid。
   *  delivery（与后端同名）：'queue' = 排队等本轮结束后独立 run 投递；
   *  'steer' = 立即注入活跃 run 的下一步；undefined = 空闲普通发送（后端
   *  缺省 queue）。 */
  async function deliver(
    ctx: ChatContext | null,
    target: string,
    content: string,
    files: import('./types.ts').FileAttachment[] | undefined,
    requestId?: string,
    delivery?: 'queue' | 'steer',
  ): Promise<void> {
    const composed = composeContent(content, files);
    const attachments = imageAttachmentsOf(files);
    if (requestId) deliverTargets.set(requestId, target);
    void rpc.call('conversation/deliver', {
      agentId: target,
      message: composed,
      ...(attachments ? { attachments } : {}),
      ...(requestId ? { requestId } : {}),
      ...(delivery !== undefined ? { delivery } : {}),
      ...(ctx && ctx.kind === 'single' && ctx.sessionId
        ? { conversationId: ctx.sessionId, ...(ctx.model ? { model: ctx.model } : {}) }
        : {}),
    }, requestId, DELIVER_RPC_TIMEOUT_MS).catch((err: unknown) => {
      // 投递失败：红条反馈（feed 流式态由 watchdog 兜底回落）。驻留 12s
      //（6s 一闪而过来不及看清/截图；完整错误恒在控制台——
      // logger.warn '[ChatStore] 投递失败'）。
      // 超时降级：deliver RPC 等整轮 run 收束才返回
      //（web-api 语义），工具密集的长 run 轻松超过缺省 60s——超时≠失败：
      // 会话流式态仍活着（分区 streaming / 全局 turnInProgress）说明 run
      // 正常进行，只记日志不打扰用户；流式已死才是真失败。
      const msg = err instanceof Error ? err.message : String(err);
      const dialogId = ctx && ctx.kind === 'single' && ctx.sessionId
        ? singleDialog(ctx.sessionId)
        : directDialog(target);
      const streamAlive = feed.getDialog(dialogId)?.streaming || turnInProgress.value;
      if (/超时$/.test(msg) && streamAlive) {
        logger.warn('[ChatStore] deliver RPC 超时但会话流式仍在进行（长 run），忽略', { target });
        return;
      }
      logger.warn('[ChatStore] 投递失败', err);
      // 排队发送失败：回显不会到来——回退登记（防同文后续回显经登记
      // 命中误补重复气泡）
      if (delivery === 'queue') {
        feed.dropQueuedSend(
          dialogId,
          splitAttachmentLines(composed).content,
        );
      }
      setBusyFeedback(`发送失败：${msg}`, 'error');
      if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
      busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 12_000);
    });
  }

  /** 附件行合成：上传指纹 → workspace 路径（agent 可 read）；无记录降级文件名 */
  function composeContent(content: string, files: import('./types.ts').FileAttachment[] | undefined): string {
    if (!files?.length) return content;
    const lines = files.map((f) => {
      // 第三层回退 f.text（上传返回的 absPath 随附件对象携带）——刷新后
      // chatPresence 内存登记丢失时不至于只剩「路径未记录」降级行、断掉
      // read 工具路径（与 imageAttachmentsOf 同款三层回退口径）。
      const path = chatPresence.uploadPaths.get(f.hash) ?? chatPresence.uploadPaths.get(f.filename) ?? (f.text || '');
      return path ? `[附件] ${path}` : `[附件] ${f.filename}（已上传，路径未记录）`;
    });
    return `${content}\n${lines.join('\n')}`.trim();
  }

  /**
   * 图片附件 → 多模态引用（多模态一期）：仅图片文件、且能解析出 workspace
   * 路径（hash/filename 登记或 text 即路径）才携带；后端按目标模型物化/
   * 剥离。文本附件不产生引用（`[附件]` 路径行 + read 工具路径不变）。
   * 上限 50 与后端 deliver 校验对齐（超出截断并告警）。图片判定单源
   * utils/media（与输入框预览/气泡缩略图同款正则）。
   */
  function imageAttachmentsOf(files: import('./types.ts').FileAttachment[] | undefined):
    | Array<{ kind: 'image'; ref: string; filename?: string }>
    | undefined {
    if (!files?.length) return undefined;
    const out: Array<{ kind: 'image'; ref: string; filename?: string }> = [];
    for (const f of files) {
      if (out.length >= 50) {
        logger.warn('[ChatStore] 图片附件超出 50 上限，多余部分仅作文件路径文本附带', { count: files.length });
        break;
      }
      const name = f.filename;
      const path = chatPresence.uploadPaths.get(f.hash) ?? chatPresence.uploadPaths.get(f.filename) ?? (f.text || '');
      if (!isImageRef(name, path)) continue;
      if (!path) continue;
      out.push({ kind: 'image', ref: path, ...(name ? { filename: name } : {}) });
    }
    return out.length > 0 ? out : undefined;
  }

  function sendMessage(content: string, to?: string, options?: {
    deepThink?: boolean; reasoningEffort?: 'low' | 'high' | 'max'; files?: import('./types.ts').FileAttachment[];
    /** 忙态投递方式（DSH 语义）：缺省 = 运行中排队（next-turn 队列，
     *  本轮结束后独立投递——不打断在途 run）；'steer' = 立即注入
     *  活跃 run 下一步。空闲时两者等价（普通发送）。 */
    mode?: 'steer';
  }) {
    const ctx = resolveContext();
    const target = to ?? ctx?.agentId;
    if (!target || (!content.trim() && !options?.files?.length)) return;
    const dialogId = to || !ctx ? directDialog(target) : ctxDialog(ctx);
    // DSH 忙态决策点：目标会话流式中 → 排队/插话（先于 streaming 置位
    // 判定——sendMessage 自己会点亮 streaming）。此处不 interrupt：
    // 停止是停止按钮的唯一职责（发送不隐式打断在途 run）。
    const busy = feed.getDialog(dialogId)?.streaming === true;
    const delivery = busy ? (options?.mode === 'steer' ? 'steer' : 'queue') : undefined;
    // requestId 先铸后用（本地行出生带键）：本地乐观行 id = requestId =
    // 落盘 message_id（客户端铸造单源）；turnId = 同值——用户行分组键与
    // fold 投影同语义（run 收束重拉后同值恒等，mergeHistory 双键去重直接
    // 互认，不依赖启发拆轮兜底）。刻意不设 persistedMsgId：本地行无权威
    // 边界（deliver 失败不该带分支按钮等操作面）。
    const rid = uid('send');
    if (delivery === 'queue') {
      // 排队路径本地不上屏：消息只住 QueueDock——立即 append 会造成"既在
      // 队列又在会话流"双现，插在在途回复中间渲染顺序错乱。登记回显待补：
      // 消费投递（本轮结束后独立 run）
      // 的 router/message-received 回显按登记补气泡（feed.showOwnEcho）。
      feed.registerQueuedSend(
        dialogId,
        splitAttachmentLines(composeContent(content, options?.files)).content,
      );
    } else {
      feed.append(dialogId, {
        id: rid, role: 'agent', content, timestamp: Date.now(),
        files: options?.files, agent_id: 'user', turnId: rid,
      });
    }
    // 发送即置当前分区流式态（step-started 到达前 contextBusy 已生效；
    // after-step/after-run 会正常回落，避免残留）
    feed.ensureById(dialogId).streaming = true;
    armSendWatchdog(dialogId);
    if (!to && ctx?.kind !== 'single') roster().bumpAgent(VIEWER_ID.value, content);
    turnInProgress.value = true;
    // 异步——失败已在 deliver 内部收敛为红条反馈，不抛
    void deliver(to || !ctx ? null : ctx, target, content, options?.files, rid, delivery);
  }

  /** 内部用：直接发送消息（不添加 user 气泡），用于重新推理/编辑重发。 */
  function _sendRaw(ctx: ChatContext, content: string, files: import('./types.ts').FileAttachment[]) {
    turnInProgress.value = true;
    void deliver(ctx, ctx.agentId, content, files, uid('send'), undefined);
  }

  /** 插话本地上屏（QueueDock 行级 steer 成功后调用）：conversation/steered
   *  帧对 viewer 自己的发送跳过（本地已上屏语义），排队消息没有本地气泡
   *  ——补一条 user 气泡让插话在会话流可见。仅活跃会话（dock 只在活跃
   *  会话渲染）。插话走 steer 通道入账（无 message-received 回显）——
   *  同步回退排队登记，防同文后续回显误补重复气泡。 */
  function appendOwnSteered(content: string) {
    const ctx = resolveContext();
    if (!ctx) return;
    const dialogId = ctxDialog(ctx);
    // 与排队回显/历史同规格：尾部 [附件] 行剥回 chips（preview 是发送时
    // 合成的组合正文）
    const split = splitAttachmentLines(content);
    feed.dropQueuedSend(dialogId, split.content);
    feed.append(dialogId, {
      id: uid('user'), role: 'agent', content: split.content, timestamp: Date.now(),
      agent_id: VIEWER_ID.value,
      ...(split.files ? { files: split.files } : {}),
    });
  }

  /** 停止当前生成：中断 Agent 正在运行的 LLM/工具执行。
   *  single 上下文带 session（后端会话级精确中断，不牵连同 Agent 的其他会话）；
   *  直答 = viewer 对桶键 */
  function interruptGeneration() {
    const ctx = resolveContext();
    if (!ctx) return;
    void rpc.call('conversation/interrupt', {
      agentId: ctx.agentId,
      conversationId: ctx.kind === 'single' && ctx.sessionId ? ctx.sessionId : bucketKey(VIEWER_ID.value, ctx.agentId),
    }).catch(() => undefined);
  }

  /**
   * 重新推理：删除该 assistant 回复及其触发消息，保留更早历史，重发原消息
   * （含附件）。
   *   · 持久层：单次 session/truncate（服务端原子重写——段行/注入行/
   *     injected 行同 run 成组被清；逐条 delete-message 既非原子，且 single
   *     会话删错对桶键、pair 会话删不掉段行——刷新后旧回复复活）；
   *   · 前端：feed.truncateAfter(userIdx) 对齐（旧行手动 setRaw 保留 idx
   *     之后消息，与新回复错位交叠）；
   *   · 无 persistedMsgId（直播行/本地行）→ 只动前端（历史权威态以
   *     settlement 重拉为准）。
   */
  function regenerateMessage(msgId: string) {
    if (turnInProgress.value) return;
    const ctx = resolveContext();
    if (!ctx) return;
    const target = ctx.agentId;
    const dialogId = ctxDialog(ctx);
    const msgs = feed.getRaw(dialogId);

    const idx = msgs.findIndex(m => m.id === msgId);
    if (idx === -1) return;
    const oldMsg = msgs[idx];

    // 找到前方最近的 viewer 消息（触发本次回复的 user 行；单源 VIEWER_ID）
    let userIdx = -1;
    for (let i = idx - 1; i >= 0; i--) {
      if (msgs[i].agent_id === VIEWER_ID.value) { userIdx = i; break; }
    }
    if (userIdx === -1) return;
    const userMsg = msgs[userIdx];

    // 持久层截断：从触发消息（含）起清（服务端按 run 键成组清理段行/注入行）
    const conversationId = ctx.kind === 'single' && ctx.sessionId
      ? ctx.sessionId
      : bucketKey(VIEWER_ID.value, target);
    if (userMsg.persistedMsgId) {
      void rpc.call('session/truncate', { conversationId, messageId: userMsg.persistedMsgId })
        .catch((err: unknown) => logger.warn('[ChatStore] 重新推理截断失败', err));
    }
    void oldMsg; // 锚点即用户触发行，assistant 收束行随截断清除

    // 前端对齐：清触发消息起的本地行，补新 user 气泡（重发附件渲染）
    const newUserMsg: ChatMessage = {
      id: uid('user'),
      role: 'agent',
      content: userMsg.content,
      timestamp: Date.now(),
      files: userMsg.files,
      agent_id: VIEWER_ID.value,
    };
    feed.setRaw(dialogId, [...msgs.slice(0, userIdx), newUserMsg]);
    if (ctx.kind !== 'single') roster().bumpAgent(VIEWER_ID.value, userMsg.content);

    _sendRaw(ctx, userMsg.content, userMsg.files ?? []);
  }

  /**
   * 删除消息：仅删除指定气泡（assistant/user），持久层按会话形态算键
   * （single = sid——按 pair 恒算会删错 viewer 对桶键，等于永远删不到）。
   */
  function deleteMessage(msgId: string) {
    if (turnInProgress.value) return;
    const ctx = resolveContext();
    if (!ctx) return;
    const dialogId = ctxDialog(ctx);
    const msg = feed.getRaw(dialogId).find(m => m.id === msgId);
    if (!msg) return;

    // 持久化删除（有锚点才可删；无锚点 = 直播行/本地行，只动前端）
    if (msg.persistedMsgId) {
      const conversationId = ctx.kind === 'single' && ctx.sessionId
        ? ctx.sessionId
        : bucketKey(VIEWER_ID.value, ctx.agentId);
      void rpc.call('session/delete-message', { conversationId, messageId: msg.persistedMsgId })
        .catch((err: unknown) => logger.warn('[ChatStore] 删除消息失败', err));
    }
    feed.removeMessage(dialogId, msgId);
  }

  /**
   * 修改用户消息：更新内容，删除该消息及其后全部记录，重发（含原附件）。
   *   · 持久层：单次 session/truncate（编辑 = 删其后重发；逐条
   *     delete-message 是 N 次原子重写）；
   *   · 前端：replaceMessage + truncateAfter。
   */
  function editMessage(msgId: string, newContent: string) {
    if (turnInProgress.value) return;
    const ctx = resolveContext();
    if (!ctx) return;
    const dialogId = ctxDialog(ctx);
    const msgs = feed.getRaw(dialogId);

    const idx = msgs.findIndex(m => m.id === msgId);
    if (idx === -1) return;
    const msg = msgs[idx];

    // 持久层截断：该消息（含）起清（服务端原子，段行/注入行成组清理）
    const conversationId = ctx.kind === 'single' && ctx.sessionId
      ? ctx.sessionId
      : bucketKey(VIEWER_ID.value, ctx.agentId);
    if (msg.persistedMsgId) {
      void rpc.call('session/truncate', { conversationId, messageId: msg.persistedMsgId })
        .catch((err: unknown) => logger.warn('[ChatStore] 编辑截断失败', err));
    }

    feed.replaceMessage(dialogId, msgId, { content: newContent });
    feed.truncateAfter(dialogId, idx);

    // 原附件随重发保留（编辑只改文本；附件编辑 = 删了重传的产品语义）
    _sendRaw(ctx, newContent, msg.files ?? []);
  }

  function loadHistory(from: string, to: string, session?: string) {
    if (session) feed.loadHistory(singleDialog(session), from, to, session);
    else feed.loadHistory(directDialog(to), from, to);
  }

  function loadMoreHistory() {
    const dialogId = feed.activeDialogId;
    if (!dialogId || loadingHistory.value || !hasMoreHistory.value) return;
    feed.loadMoreHistory(dialogId);
  }

  /** 手工归档入口 */
  function archiveSession() {
    const ctx = resolveContext();
    // 1v1 与独立会话均可触发（/archive 快捷命令同一入口）：single 的会话键
    // = sid（与 deliver/历史同口径），agentId 显式透传（sid 无 ~ 段，
    // 服务端 agentOfPair 推导不了承载 Agent）
    if (!ctx || compressPending.value) return;
    compressPending.value = true;
    setCompressFeedback('正在归档整理记忆…');
    const conversationId = ctx.kind === 'single' && ctx.sessionId
      ? ctx.sessionId
      : bucketKey(VIEWER_ID.value, ctx.agentId);
    pendingArchiveConv.value = conversationId;
    void rpc.call('session/archive', { conversationId, agentId: ctx.agentId })
      .then(() => onSessionCompressed({}))
      .catch((err: unknown) => {
        compressPending.value = false;
        pendingArchiveConv.value = '';
        setCompressFeedback(`归档触发失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      });
  }

  // ── ask_questions 交互 ──
  /** 作答投递重试间隔（ws 断连窗口期——rpc.call 会 reject，静默吞 = 答案蒸发） */
  const REPLY_RETRY_MS = 1500;
  /** 作答投递重试上限（约 30s——超过后提示重试，不静默丢失） */
  const REPLY_RETRY_MAX = 20;
  /**
   * 提交回答：answers 与 questions 对齐（未答/跳过的题传 null——工具结果如实
   * 呈现"用户跳过"，Agent 自行决断）；单题提交场景传 [choice]。多选题的
   * 答案为勾选项数组（answer 侧 JsonValue 原样落账，Agent 侧数组呈现）。
   * 可靠投递：成功后才出列；失败重试（后端 reply 幂等——duplicate 语义，
   * 重试无副作用）；超上限提示重试——弹窗未出列，用户作答入口不失联。
   * （fire-and-forget + catch 吞错 + 提交即出列在 ws 断连/后端重启窗口期
   * 会让作答被静默丢弃：弹窗已关、后端 pending 永久残留、Agent 永久等待。）
   * id 由调用点传入（绑定用户看到并作答的那张卡）：提交瞬间全局 interaction
   * computed 可能已被新到达的提问顶换（同会话双 ask 场景），取现值会把
   * 答案提交到另一条 interaction 上——「后续提问被前面回答直接回复」的根因。
   */
  function replyInteraction(id: string, answer: unknown, texts: { duplicate: string; failed: string }) {
    let attempts = 0;
    const attempt = () => {
      attempts++;
      rpc.call<{ status?: string; answer?: unknown }>('interaction/reply', { id, answer })
        .then((outcome) => {
          // 多端竞态：先答者赢在 store 状态机已是结构保证——answered
          // 不覆盖、不发事件。本端迟到时 outcome.status = 'duplicate'：
          // · 已落盘答案与本端提交同源（深比对）= 自己先前送达的重试 → 成功；
          // · 不同源 = 其他端已先答 → 如实提示，不冒充成功。
          if (outcome.status === 'duplicate' && !answersMatch(outcome.answer, answer)) {
            setBusyFeedback(texts.duplicate);
            if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
            busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 8_000);
          }
          removePending(id);
        })
        .catch(() => {
          if (attempts >= REPLY_RETRY_MAX) {
            setBusyFeedback(texts.failed, 'error');
            if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
            busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 8_000);
            return;
          }
          setTimeout(attempt, REPLY_RETRY_MS);
        });
    };
    attempt();
  }
  /** ask_questions 作答（answers 与 questions 对齐，未答/跳过传 null） */
  function respondInteraction(id: string, answers: Array<string | string[] | null>) {
    replyInteraction(id, { answers }, {
      duplicate: '该提问已在其他端回答，本端回复未生效',
      failed: '回答未送达（连接不可用），请稍后重新提交',
    });
  }
  /** 表单作答（三态：submitted 携 values / declined / cancelled 可携部分草稿） */
  function respondForm(id: string, answer: FormAnswerUi) {
    replyInteraction(id, answer, {
      duplicate: '该表单已在其他端处理，本端操作未生效',
      failed: '表单未送达（连接不可用），请稍后重新提交',
    });
  }
  /**
   * 用户动作钮（cr-2119 act 写口；表单 / 自定义面板共用）：记录仍开着，Agent 被
   * 唤醒；actionId 幂等键由调用点给（同钮同 rev 重放 = duplicate 不重投），
   * expectedRev 落后 = stale（Agent 刚改过内容——提示用户按最新内容重试）。
   * noun = 反馈文案的主语（表单 / 面板）。
   */
  function actInteraction(id: string, action: unknown, actionId: string, expectedRev: number | undefined, noun = '表单'): Promise<{ status?: string }> {
    return rpc.call<{ status?: string }>('interaction/act', {
      id, action, actionId,
      ...(expectedRev !== undefined ? { expectedRev } : {}),
    }).then((outcome) => {
      const status = outcome.status;
      if (status === 'stale') setBusyFeedback(`${noun}刚被 Agent 更新，已按最新内容刷新——请再点一次`, 'error');
      else if (status === 'forbidden') setBusyFeedback(`该${noun}不支持此动作`, 'error');
      else if (status === 'closed' || status === 'answered') setBusyFeedback(`${noun}已结束，动作未送达`, 'error');
      if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
      busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 8_000);
      return outcome;
    }).catch((err: unknown) => {
      setBusyFeedback('动作未送达（连接不可用），请稍后重试', 'error');
      if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
      busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 8_000);
      throw err;
    });
  }

  // ── 自定义面板（cr-2120 P3）：反向调工具 + 窄化桥 ──

  /**
   * 反向调工具（宿主 RPC panel/tool-call → 壳 admin op）：三级门控全在宿主 /
   * 权限门（L1 直调 / L2 恒弹卡 / L3 不开直调——跨域被拒时组件改走 followUp）；
   * 结果回组件、不进模型上下文（I5）。失败 reject（错误文案由组件自呈现）。
   */
  function callPanelTool(interactionId: string, panelType: string, name: string, args?: Record<string, unknown>): Promise<PanelToolResult> {
    return rpc.call<PanelToolResult>('panel/tool-call', {
      interactionId, panelType, name, ...(args !== undefined ? { args } : {}),
    });
  }

  /** 动作键提取：字符串动作原样 / {key} 对象取 key / 其余 JSON 序列化（幂等键与按钮语义对齐） */
  function actionKeyOf(action: unknown): string {
    if (typeof action === 'string') return action;
    if (action && typeof action === 'object' && typeof (action as { key?: unknown }).key === 'string') {
      return (action as { key: string }).key;
    }
    // JSON.stringify(undefined) 运行时返 undefined（lib 类型未标）——显式标注再回落
    try { return (JSON.stringify(action) as string | undefined) ?? 'act'; } catch { return 'act'; }
  }

  /**
   * 面板组件的窄化桥：四个写口全部绑死本 interaction id（act 的 expectedRev
   * 取调用时刻的现值——updated 帧换身后不拿陈旧 rev）；followUp 以用户身份
   * 在当前会话发消息（复用 sendMessage：本地气泡 / 排队决策 / 失败反馈同一
   * 路径，不另造投递）。
   */
  function panelApi(state: PanelUiState): PanelApi {
    const id = state.interaction_id;
    return {
      reply: (answer) => replyInteraction(id, answer, {
        duplicate: '该面板已在其他端处理，本端操作未生效',
        failed: '面板作答未送达（连接不可用），请稍后重新提交',
      }),
      act: (action, actionId) => {
        // expectedRev 取现值：面板经 updated 帧换身（props 补丁）后 rev 已进
        const cur = pendingByKind.value.find((it) => it.interaction_id === id) as PanelUiState | undefined;
        const rev = cur?.rev;
        return actInteraction(id, action, actionId ?? `${actionKeyOf(action)}@${rev ?? 0}`, rev, '面板');
      },
      callTool: (name, args) => callPanelTool(id, state.panelType, name, args),
      followUp: (text) => sendMessage(text),
    };
  }

  /** answer 同源深比对：区分「自己的重试」与「他端先答」 */
  function answersMatch(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  function dismissInteraction() {
    const current = interaction.value;
    if (current) removePending(current.interaction_id);
  }

  // ── System Prompt 预览 ──
  /** 预览请求（Port B 直连）：agents/system-prompt RPC → 直接填状态。
   *  single 会话透传 sessionId——后端按真实会话键装配（模型覆盖/挂载
   *  工作区白名单/工作区技能组/记忆桶按 sid 解析）；pair 场景不传（服务端
   *  落 viewer 对桶键，与 deliver 边界同口径）。
   *  options.conversationId（群视角）：显式会话键——群 gid 下后端按
   *  群成员视角装配（记忆归人格时间线，会话键只影响装配上下文），
   *  不回落 viewer 对桶死键。 */
  function requestSystemPrompt(agentId?: string, options?: { conversationId?: string }) {
    const ctx = resolveContext();
    const target = agentId ?? (ctx?.kind === 'single' ? ctx.agentId : activeAgent());
    if (!target) return;
    const sessionId = options?.conversationId ?? (ctx?.kind === 'single' ? ctx.sessionId : undefined);
    const seq = ++systemPromptSeq; // 竞态守卫（见 systemPromptSeq 声明）
    systemPromptLoading.value = true;
    systemPromptContent.value = '';
    systemPromptSections.value = [];
    systemPromptError.value = '';
    void rpc.call<{ systemPrompt?: string; sections?: SystemPromptSection[] }>('agents/system-prompt', {
      agentId: target,
      ...(sessionId ? { conversationId: sessionId } : {}),
    })
      .then((r) => {
        if (seq !== systemPromptSeq) return; // 已清面/新请求接管——迟到响应丢弃
        systemPromptLoading.value = false;
        systemPromptContent.value = r.systemPrompt ?? '';
        // 旧宿主回执无 sections = 空数组 → 面板按单块终值呈现
        systemPromptSections.value = Array.isArray(r.sections) ? r.sections : [];
      })
      .catch((err: unknown) => {
        if (seq !== systemPromptSeq) return;
        systemPromptLoading.value = false;
        systemPromptError.value = err instanceof Error ? err.message : '获取 System Prompt 失败';
      });
  }
  function clearSystemPrompt() {
    systemPromptContent.value = '';
    systemPromptSections.value = [];
    systemPromptError.value = '';
  }

  // ── 工具定义（Token 弹层固定开销估算）──
  /** 工具定义请求（target 推导同 requestSystemPrompt：显式 agentId 优先，
   *  否则当前会话上下文——single = 会话引用 Agent，pair = 激活 Agent）。
   *  独立会话引用 Agent ≠ 全局激活 Agent 时，缺省取错会污染固定开销估算。
   *  conversationId：透传会话键 → 后端按「会话
   *  覆盖（conv-settings toolMode）?? Agent tags」收窄生效集——与 router
   *  真实 run 的 LLM 可见面同口径（程序化会话仅 run_code、tc-none 空）。 */
  function requestToolDefs(agentId?: string, options?: { conversationId?: string }) {
    const ctx = resolveContext();
    const target = agentId ?? (ctx?.kind === 'single' ? ctx.agentId : activeAgent());
    if (!target) return;
    const sessionId = options?.conversationId ?? (ctx?.kind === 'single' ? ctx.sessionId : undefined);
    const seq = ++toolDefsSeq; // 竞态守卫（见 toolDefsSeq 声明）
    toolDefsLoading.value = true;
    toolDefs.value = [];
    void rpc.call<{ defs?: Array<{ name: string; description: string; parameters: Record<string, unknown> }> }>('agents/tool-defs', { agentId: target, ...(sessionId ? { conversationId: sessionId } : {}) })
      .then((r) => {
        if (seq !== toolDefsSeq) return; // 已清面/新请求接管——迟到响应丢弃
        toolDefsLoading.value = false;
        toolDefs.value = toToolDefs(r.defs ?? []) as never;
      })
      .catch(() => {
        // 估算尽力而为：失败仅收敛 loading（弹层工具行显示 ≈ 0）
        if (seq !== toolDefsSeq) return;
        toolDefsLoading.value = false;
      });
  }

  // ── 非消息类事件（Port B：wire 事件 + ack 直连） ──
  function onAgentListResponse(agents: Array<Record<string, unknown>>, hasActiveIds?: Set<string>) {
    void hasActiveIds;
    roster().setAgents(agents as never);
    const restored = roster().tryRestoreLastAgent();
    if (restored) {
      feed.resetDialog(directDialog(restored));
      loadHistory(VIEWER_ID.value, restored);
      const agent = roster().agents.value.find(a => a.id === restored);
      if (agent?.hasActiveSession) {
        void subscribeResume(restored);
      }
    }
  }

  /** 归档触发回执——异步流程已启动，等待归档完成 */
  function onSessionCompressed(_d?: unknown) {
    setCompressFeedback('已触发归档，Agent 正在整理记忆…');
    if (compressFeedbackTimer) clearTimeout(compressFeedbackTimer);
    compressFeedbackTimer = setTimeout(() => { compressFeedback.value = ''; }, 5000);
  }

  /** 归档完成（archive/completed 广播）——重置状态并重载会话。
   *  archived 条数区分反馈：0 条 = 未超尾部保留水位（仅完成整理，
   *  会话流无变化——不误报"已归档"）。
   *  会话关联按载荷 conversationId 判定（1v1 对桶键 / 独立会话 sid）：
   *  single 视图 activeAgent 恒空，按 agent 对齐会恒早退——完成帧丢失
   *  即 compressPending 永不复位（全 app 归档入口锁死）且 single 分区
   *  不刷新；切走视图后完成的（仍在途的）归档按 pendingArchiveConv
   *  精确复位，后台自动归档（非手工触发）不误清。 */
  function onSessionArchived(payload: { agentId?: string; conversationId?: string; archived?: number; kept?: number; reason?: string } | undefined) {
    const agent = String(payload?.agentId ?? '');
    const conv = String(payload?.conversationId ?? '');
    const ctx = resolveContext();
    const current = activeAgent();
    // 当前视图关联：载荷命中本视图会话键（single sid / 1v1 对桶键）；
    // 旧载荷缺 conversationId 时回落 agent 对齐（向后兼容）
    const ctxConv = ctx
      ? (ctx.kind === 'single' && ctx.sessionId ? ctx.sessionId : bucketKey(VIEWER_ID.value, ctx.agentId))
      : '';
    const mine = ctx !== null
      ? (conv ? conv === ctxConv : agent === current || agent === 'user')
      : false;
    // 手工触发的在途归档：即使已切走视图也要复位 pending（后台自动
    // 归档的完成帧不做此复位——不该误清无关状态）
    const minePending = conv !== '' && conv === pendingArchiveConv.value;
    if (!mine && !minePending) return;
    if (minePending) pendingArchiveConv.value = '';
    compressPending.value = false;
    const archived = payload?.archived;
    // reason 区分「归档发生（含 0 条移出）」与「归档未发生」——后者是异常态，
    // 若与「未超保留水位」同报「记忆整理完成」，整理轮失败 / 未提交对用户不可见
    const reason = payload?.reason;
    const notArchived = reason === 'no-summary'
      ? '归档未完成：整理轮未提交总结，会话未压缩（下次收束点会重试）'
      : reason === 'review-failed'
        ? '归档未完成：整理轮失败，会话未压缩（下次收束点会重试）'
        : null;
    if (mine) {
      setCompressFeedback(
        notArchived
          ?? (archived === 0
            ? '记忆整理完成（会话未超保留水位，0 条移出）'
            : typeof archived === 'number'
              ? `记忆已整理，已归档 ${archived} 条早期消息`
              : '记忆已整理，会话已归档'),
        notArchived !== null ? 'error' : 'ok',
      );
      if (compressFeedbackTimer) clearTimeout(compressFeedbackTimer);
      compressFeedbackTimer = setTimeout(() => { compressFeedback.value = ''; }, 4000);
      feed.resetDialog(ctxDialog(ctx!));
      loadHistory(VIEWER_ID.value, ctx!.agentId, ctx!.kind === 'single' ? ctx!.sessionId : undefined);
      sessionArchivedAt.value = Date.now(); // 仪表重取信号（compact 后估算已回落）
    }
  }

  /** 投递回执（ws/ack + deliver outcome）：busy 排队/插话提示 / deduped 重连恢复 */
  function onDeliverAck(kind: 'busy' | 'deduped' | string, info: Record<string, unknown> | undefined, requestId: string) {
    void requestId;
    if (kind === 'busy') {
      const to = String(info?.agentId ?? '');
      const name = roster().agents.value.find((a: any) => a.id === to)?.name || to || '对方';
      // busy 分流（DSH 语义）：queued = 已排队等本轮结束；否则 = 已插话
      // 注入活跃 run（deliver outcome steered 的 ack 形态）
      setBusyFeedback(info?.queued
        ? `${name} 正忙，消息已排队，本轮结束后投递`
        : `已插入 ${name} 的当前运行（下一步生效）`);
      if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
      busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 4000);
      return;
    }
    if (kind === 'deduped') {
      // 同一 requestId 已被后端处理（WS 重连 flush 场景）：结束本地进行中态，
      // 并重拉历史把已投递/已落盘的消息恢复出来，避免"页面无响应"卡死。
      turnInProgress.value = false;
      setBusyFeedback('这条消息刚刚已投递，正在恢复对话…');
      if (busyFeedbackTimer) clearTimeout(busyFeedbackTimer);
      busyFeedbackTimer = setTimeout(() => { busyFeedback.value = ''; }, 3000);
      const to = deliverTargets.get(requestId);
      if (to) setTimeout(() => loadHistory(VIEWER_ID.value, to), 250);
    }
  }

  /** deliver 发起时登记 requestId → to（deduped ack 恢复历史用） */
  const deliverTargets = new Map<string, string>();
  /** follow/resync 世代守卫（cr-2151）：结构化 remote/resync 去旧世代/计数上限 */
  const resyncGuard = new FollowGuard();

  /** Init（幂等守卫）：wire 订阅 + 名册启动链——工厂期不执行；
   *  门面在 store 创建时调用（旧行为原样）；服务面经 ConversationService.init() */
  let initialized = false;
  function init() {
    if (initialized) return;
    initialized = true;
    // 交互恢复：断线重连重放 + 首次加载兜底（socket 已开错过 onWireOpen 时
    // call 自带等连接语义；失败静默——恢复尽力而为；首屏两路同拍经
    // restoreFlight 只发一趟）
    rpc.onOpen?.(() => { void restorePending(); });
    // 页内全量对账同走恢复链：右键刷新 / 刷新钮后关闭过的问卡入口
    // 重挂——与 F5 同义；换代时与 onOpen 同拍，restoreFlight 合一
    rpc.onEpoch?.(() => { void restorePending(); });
    void restorePending();
    // ── Init：wire 订阅（Port B 单一入口） ──
    feed.init(); // 统一信息流（消息类事件，wire 帧分发）
    // 启动名册链：fetchAgents 汇聚 → 恢复上次选中（resetDialog + 首屏历史 + resume）
    roster().requestAgents((list) => onAgentListResponse(list as never));
  rpc.onEvent((type, args) => {
    if (type === 'remote/resync') {
      // 链路重同步信令：relay 链路重握手成功——离线期间可能丢失
      // 问卡/审批卡帧，对账拉取恢复（WS 本身没断，onOpen 恢复钩子不会触发）。
      // 补全对账面：链路死窗期 boot 的页面（刷新撞上后台杀链）历史拉取静默
      // 失败后无重试——当前分区强制收敛（禁指纹短路，必拿权威行），其余
      // 分区按需重拉由用户切入时触发；名册一并重取（boot 期 agents/list 同样
      // 可能落在死窗内静默失败——侧栏空直到重启的姊妹症状）。
      // cr-2151：结构化信令走 FollowGuard 世代守卫（旧世代/重复信令丢弃）；
      // 旧核心端空载荷按 legacy 兼容照常收敛。
      const signal = parseResyncSignal(args[0]);
      if (!signal.legacy) {
        const verdict = resyncGuard.onResync(signal);
        if (verdict.decision === 'stale-generation') return;
      }
      void restorePending();
      const active = feed.activeDialogId;

      if (active) {
        const { kind, key } = parseDialogId(active);
        if (kind === 'group') feed.loadGroupHistory(active, key);
        else feed.convergeDialog(active, true);
      }
      roster().requestAgents((list) => onAgentListResponse(list as never));
      return;
    }
    if (type === 'agents/updated') {
      roster().requestAgents();
      return;
    }
    // 宿主名册 warm-up 补齐完成（冷启动首轮缺口填充后广播）——冷态首拉过的
    // 名册重拉拿全量（零轮询：纯事件驱动的收口帧）。
    if (type === 'session/roster-warmed') {
      roster().requestAgents();
      return;
    }
    if (type === 'archive/completed') {
      onSessionArchived(args[0] as { agentId?: string; conversationId?: string; archived?: number; kept?: number });
      return;
    }
    if (type === 'system/restarting') {
      compressPending.value = false;
      pendingArchiveConv.value = '';
      setCompressFeedback('后端正在重启，稍后自动重连…');
      if (compressFeedbackTimer) clearTimeout(compressFeedbackTimer);
      compressFeedbackTimer = setTimeout(() => { compressFeedback.value = ''; }, 3000);
      return;
    }
    if (type === 'durable-interaction/opened') {
      applyPending(args[0] as Record<string, unknown>);
      return;
    }
    if (type === 'durable-interaction/updated' || type === 'durable-interaction/acted') {
      // 多轮写口（cr-2119）：Agent 补丁 / 用户动作——记录仍 pending，同 id 原位换身
      // （规格 / rev / 事件流刷新；不点亮忙态）。acted 的回投链在壳侧（relayReply）
      applyPending(args[0] as Record<string, unknown>, { quiet: true, cause: type.endsWith('/updated') ? 'updated' : 'acted' });
      return;
    }
    if (type === 'durable-interaction/replied' || type === 'durable-interaction/closed') {
      // 本端或其他端已作答/后端超时关闭：按 id 出列（作答提交已本地移除；
      // 这里覆盖"别处回答/后端超时"场景——弹窗不悬空，同会话下一条 pending
      // 自然接棒）
      const id = String((args[0] as Record<string, unknown> | undefined)?.id ?? '');
      if (id) removePending(id);
      return;
    }
    if (type === 'subagents/updated') {
      // 子/任务会话 presence（routeDialog 兜底闸的数据源）
      const [info, action] = args as [Record<string, unknown> | undefined, string];
      if (typeof info?.id === 'string' && info.id !== '') {
        if (action === 'removed') chatPresence.knownChildren.delete(info.id);
        else chatPresence.knownChildren.add(info.id);
      }
      return;
    }
    if (type === 'singles/updated') {
      const [meta, action] = args as [Record<string, unknown> | undefined, string];
      if (typeof meta?.id === 'string') {
        if (action === 'removed') chatPresence.knownSingles.delete(meta.id);
        else chatPresence.knownSingles.add(meta.id);
      }
      return;
    }
    if (type === 'group/created' || type === 'group/deleted') {
      const id = type === 'group/created' ? String((args[0] as Record<string, unknown>).id ?? '') : String(args[0] ?? '');
      if (id) {
        if (type === 'group/created') chatPresence.knownGroups.add(id);
        else chatPresence.knownGroups.delete(id);
      }
      return;
    }
  });
  rpc.onAck?.((ack: { requestId: string; kind: string; info?: Record<string, unknown> }) => {
    onDeliverAck(ack.kind, ack.info, ack.requestId);
  });
  }

  return {
    // 视图状态
    contextBusy,
    /** 分区状态只读访问（TokenGauge run 中在途行估算读 rawMessages） */
    getDialog: feed.getDialog,
    turnInProgress, loadingHistory, hasMoreHistory, lastStepEndAt, lastRunSettledAt, archivePending,
    // 压缩/反馈（tone 语义态随文案设置——FeedbackNotice 派生图标/配色）
    compressPending, compressFeedback, compressTone, busyFeedback, busyTone,
    sessionArchivedAt,
    // 交互
    interaction,
    // ask 专属待答视图（升序；会话列表徽标 / 提问卡排队计数的消费面）
    pendingInteractions,
    // 某 kind 的全部待答条目（dock 卡排队计数等按 kind 取）
    pendingOf,
    // 表单面板（FormPanel dock 卡消费面；三态作答）
    form,
    respondForm,
    // 自定义面板（PanelDock / panel:view 贡献组件消费面，cr-2120）：当前会话面板列、
    // 按 type 取卡、窄化桥、反向调工具；followUp = 以用户身份发消息（与 sendMessage
    // 同一路径——别名只为组件契约可读，不是第二条投递链）
    panels, panelOf, panelApi, callPanelTool,
    followUp: sendMessage,
    // 提权审批（access-tier 消费面）
    approval,
    respondApproval,
    // 预览
    systemPromptLoading, systemPromptContent, systemPromptSections, systemPromptError,
    // 工具定义（Token 弹层固定开销估算）
    toolDefsLoading, toolDefs,
    // 会话工具调用模式快照（ChatInput 写口 bump；预览/估算面 watch 重取）
    convToolMode, setConvToolMode,
    convBrowserTier, setConvBrowserTier,
    // Actions
    sendMessage, interruptGeneration, regenerateMessage, deleteMessage, editMessage, actInteraction,
    appendOwnSteered,
    loadHistory, loadMoreHistory, archiveSession,
    respondInteraction, dismissInteraction,
    // 附件合成（群聊等非 store 投递路径复用：文本行 + 图片引用同构）
    composeContent, imageAttachmentsOf,
    requestSystemPrompt, clearSystemPrompt,
    requestToolDefs,
    /** 运行中 Agent 的 resume 订阅（列表点击运行项跳转等场景） */
    subscribeAgent: subscribeResume,
    // 会话上下文（single；pair 场景零影响）
    resolveContext, setSingleContext, clearSingleContext,
    // 生命周期（幂等）：wire 订阅 + 名册启动链（门面创建时调用/服务面显式）
    init,
  };
}

export type ChatCore = ReturnType<typeof createChatCore>;
