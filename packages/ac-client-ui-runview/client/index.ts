/// <reference lib="dom" />
// ============================================================
// ac-client-ui-runview/client/index.ts —— runview client 半边（M27 S3）
//
// 装载形态（D7/D19）：经 boot graph 动态装载（dev 期 vite 直服本源码 /
// prod 期构建为行 client 模块块）；经 ctx.rpc 调宿主 RPC（不 import
// webui 内部模块——行 client 半边只依赖 ac-client-runtime 契约面）。
// 依赖一律 inject 声明（D6）：rpc + slots。
//
// 快照刷新主通道 = WS 事件驱动（2026-09-19 起）；兜底轮询缺省 60s
//（running 非空时缩至 1/10），非 3s——见 RunsClientService。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, clientRuntime, resyncRetry, type ClientContext, type RpcClientFace } from 'ac-client-runtime';
import { defineAsyncComponent, ref, watch, type Ref } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B4）
import type { MainViewDef } from 'ac-client-ui-layout/client/api';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';

// pair 视角组件（静态跨包引用——经 conversation 的 client/api 公开面取
// ConversationView 组件：v3 构建期外部化为 require，物化期命中壳种子表
// 单例〔cr-1642：共享面由提供方声明〕；vitest 全局 vue 插件下 node 求值
// 安全。会话区重构 A 路线并入：原 PairDialogView 独立组件退役，pair = 内核
// readonly 形态（a/b 端点 + readonly:true——仅阅读消息，禁止编辑类操作；
// 与 talk/group/single 同组件原地切换，语义统一）
import { ConversationView } from 'ac-client-ui-conversation/client/api';
// 运行矩阵大画布 + 运行跟踪面板（M28 P1-3 随域迁入；异步——node 环境
// 消费本模块不求值 .vue 视图链）
const RunTrackingAsync = defineAsyncComponent(() => import('./RunTracking.vue'));
const RunTrackingPanelAsync = defineAsyncComponent(() => import('./RunTrackingPanel.vue'));
// tracking aux 选区宿主（A5：自主侧边栏第三面板迁辅助侧边栏）
const RunTrackingSidebarHostAsync = defineAsyncComponent(() => import('./RunTrackingSidebarHost.vue'));

/** pair 视角状态读取（ui.pairView——防御式：pinia 未装配的求值上下文
 *  返回 null = 视角不激活，不抛错〔测试族裸 boot 场景〕） */
function pairViewState(): { a: string; b: string } | null {
  try {
    return useUiStore().pairView;
  } catch {
    return null;
  }
}

/** 矩阵快照主区视图激活判定（壳零域知识——状态随 owning 行）：
 *  只看开关（单一事实源——显式导航互斥下 pair/subagent 视角进入即收矩阵，
 *  开关不再反向受视角影响）。防御式同 pairViewState（pinia 未装配 = 不激活）。 */
function trackingActive(): boolean {
  try {
    return useUiStore().trackingViewVisible;
  } catch {
    return false;
  }
}

// ---- src 视图契约（RunTracking 消费形状；原 webui api/runs 门面已退役〔M28 §4.2〕——
// 契约随行走：S3 行包双半边同包，server 半边亦可复用） ----

export interface RunsMember {
  id: string;
  name: string;
  // 三形态：agent / virtual（行轴 = agents 名册 ∪ user）+ group（cr-2025 列轴专用——
  // 在册群，id = 群 id 原样〔含 g- 前缀〕；presets 不入轴，system/unknown 端点已无供数源）
  kind: 'agent' | 'virtual' | 'group';
  /** 群成员数（仅 kind group 携带——列头 title） */
  memberCount?: number;
}

export interface WindowCounts { h1: number; d1: number; d3: number; d7: number; d30: number }

/** 账本行（cr-1854 双账本：对桶会话 a~b 在 a 域与 b 域各有一份账本——矩阵格
 *  (行=a, 列=b) = a 账本中的该会话统计，(b, a) = b 账本；两端各记各的，上下三角不对称）。
 *  群成员流（cr-2025）同形入列：g-<gid>~<member> 在成员域一份账本——格 (行=成员, 列=群) */
export interface RunsLedger {
  /** 会话桶键：对桶 = chat~<cid>（两端账本共用同一会话，导航按会话寻址）；
   *  群成员流 = group~<gid>（列端点 = 群；矩阵账本索引按此前缀分列类别——见 RunTracking cellKey） */
  key: string;
  /** 账本持有人（矩阵行端点；群成员流 = 成员） */
  owner: string;
  /** 对端（矩阵列端点；群成员流 = 群 id） */
  peer: string;
  messageCount: number;
  lastActivity: number;
  bytes: number;
  /** 热力时间窗计数（h1/dN 消息量）；无面 → 缺省（UI 回退总量色阶） */
  windows?: WindowCounts;
  /** 活跃代上下文估算 / 持有人 Agent 的归档预算上限（cr-1855 上下文热力度量）。
   *  缺席 = 索引未入账 / 行摘除 / user 镜像账本（无 LLM 上下文）——该格留空不算占比 */
  contextTokens?: number;
  maxContextTokens?: number;
}

export interface RunsRunningEntry {
  convKey: string;
  kind: 'chat' | 'group' | 'single';
  agentId: string;
  startedAt: number;
}

/** 排队中会话（cr-1614：消息已投、run 未起——会话桶 queue 面；一个会话桶只归一组） */
export interface RunsQueuedEntry {
  convKey: string;
  kind: 'chat' | 'group' | 'single';
  agentId: string;
  /** 最早入队时刻 */
  since: number;
  /** 排队条数 */
  count: number;
}

/** 等人中会话（cr-1614：等人是会话的待办事实，不是 run 的状态——会话桶 pending 面） */
export interface RunsPendingEntry {
  convKey: string;
  kind: 'chat' | 'group' | 'single';
  agentId: string;
  /** 最早发起时刻 */
  since: number;
  /** 未答复交互数 */
  count: number;
  /** 交互种类（ask / approval 去重） */
  kinds: Array<'ask' | 'approval'>;
}

export interface RunsSnapshot {
  generatedAt: string;
  /** 行轴：Agent 名册 ∪ user（群无自有账本——不进行轴） */
  members: RunsMember[];
  /** 列轴专用群成员（cr-2025）：全部在册群（kind group，id = 群 id 原样）——轴稳定不随
   *  数据闪：无成员流的群也占列（与 Agent 行轴「名册全员」同原则） */
  groups: RunsMember[];
  /** 对桶会话账本行 + 群成员流账本行（每会话每持有人域一行——cr-1854 / cr-2025） */
  ledgers: RunsLedger[];
  running: RunsRunningEntry[];
  // cr-1614：运行 / 排队 / 等人三组同源于 runs/snapshot 的 activity[]（分桶一贯
  // 到底）——run 在场 = 运行中；run 缺席时等人优先于排队（提问挡住了后面的
  // 消息），会话桶只归一组
  queued: RunsQueuedEntry[];
  pending: RunsPendingEntry[];
  // 覆盖面统计（矩阵视图与面板入口 tooltip 消费）：pairSessions 只数对桶会话（会话数，
  // 非账本行数——群成员流 cr-2025 入矩阵但不计，群数看 groups）；runningTotal = run 在场
  // 的会话数（真实统计）。
  coverage: { pairSessions: number; runningTotal: number };
}

// ---- 宿主 RPC 原始形状（preview 形）+ 域投影合成管线 ----

/** runs/snapshot 原始载荷（宿主 preview 形状）。cr-1854：账本行 ledgers[]（对桶会话 ×
 * 账本持有人域；cr-2025 起并含在册群成员流 g-<gid>~<member> × 成员域）；messageCount =
 * 该域账本发言行数（sessionIndex SQL 口径）；windows 缺失 = 索引未入账 / 行摘除（UI 回退
 * 总量色阶）。旧宿主无 ledgers 字段 = 矩阵空态（不镜像不猜）。 */
export interface PRunsSnapshot {
  ledgers?: Array<{
    conversationId: string;
    domain: string;
    messageCount?: number;
    size?: number;
    updatedAt?: number;
    /** 热力时间窗（后端按记录时间戳统计；缺失 = 未入账，UI 回退总量色阶） */
    windows?: WindowCounts;
    /** 上下文热力（cr-1855；缺失 = 未入账 / user 镜像账本） */
    contextTokens?: number;
    maxContextTokens?: number;
  }>;
  /** 会话活动桶（cr-1614 取代 running[]：run / queue / pending 三面同形透传） */
  activity: Array<{
    agentId: string;
    conversationId: string;
    handle: string;
    run?: { runId: string | null; startedAt: number; phase?: 'thinking' | 'acting'; since?: number; step?: number; tools?: Array<{ name: string; startedAt: number }> };
    queue: Array<{ id: string; enqueuedAt: number; source: string }>;
    pending: Array<{ id: string; kind: 'ask' | 'approval'; since: number }>;
  }>;
  /** 在册群（cr-579）——cr-2025：全体进矩阵列轴（投影只读 id / name） */
  groups: Array<{ groupId: string; name: string; memberCount: number }>;
}

/** agents/list 行内最小视图（名册聚合只取身份面三字段） */
export interface RosterAgentView {
  id: string;
  name?: string;
  description?: string;
}

/** 会话桶 → 视图分类（M19）：群 gid → group~gid；对桶 'a~b'（含 user~agent 与
 *  a~a）→ chat~<桶名>；其余（独立会话 sid）→ single~sid。运行中 / 排队中 /
 *  等人中三组共用（cr-1614）。 */
function classifyConversation(conversationId: string, agentId: string, groupIds: ReadonlySet<string>): { convKey: string; kind: 'chat' | 'group' | 'single' } {
  const isGroup = groupIds.has(conversationId);
  // 键词法单源（cr-1238 B4）；src convKey（chat~/group~/single~）是前端
  // 视图命名空间（表 A 注记），前缀解析局部保留 parseConvKey
  const isPair = !isGroup && parseKey(conversationId).shape === 'pair';
  const kind: 'chat' | 'group' | 'single' = isGroup ? 'group' : isPair ? 'chat' : 'single';
  const convKey = isGroup
    ? `group~${conversationId}${agentId && agentId !== conversationId ? `~${agentId}` : ''}`
    : isPair
      ? `chat~${conversationId}`
      : `single~${conversationId}`;
  return { convKey, kind };
}

/**
 * preview snapshot + 名册 → 矩阵视图（域投影管线——契约随行走自
 * webui api/runs 迁入）。成员去重：agents 名册已含 'user' 时不再合成
 * 占位 user——否则矩阵出现两行同 id。M19 对桶统一：全部 'a~b' 键按同
 * 一规则进矩阵——user 只是端点之一，无 user 特判。cr-1854 双账本：宿主
 * 账本行（会话 × 持有人域）有向落格——(owner, peer) 与 (peer, owner) 各一份。
 * cr-2025 列轴加群：在册群全体进 groups（轴稳定）；账本行 left 命中在册群的
 * 成员流 g-<gid>~<member> → 格 (行 = 成员, 列 = 群)。
 */
export function toRunsSnapshot(s: PRunsSnapshot, agents: RosterAgentView[]): RunsSnapshot {
  const agentMembers = agents.map((a) => ({ id: a.id, name: a.name ?? a.description ?? a.id, kind: 'agent' as const }));
  const agentIds = new Set(agentMembers.map((m) => m.id));
  const groupIds = new Set(s.groups.map((g) => g.groupId));
  const hasUser = agentMembers.some((m) => m.id === 'user');
  // 会话桶分类（M19 / cr-2025）：对桶 'a~b'（两端都是注册端点）→ 账本行；left 命中在册群的
  // 成员流 → 群格账本行；独立会话 sid 不进矩阵（singles 维持矩阵外独立降级）
  const pairOf = (cid: string): { a: string; b: string } | null => {
    if (groupIds.has(cid)) return null;
    const sp = parseKey(cid);
    if (sp.shape !== 'pair') return null;
    return agentIds.has(sp.left) && agentIds.has(sp.right) ? { a: sp.left, b: sp.right } : null;
  };
  /** 群成员流（g-<gid>~<member>）→ { 群 id, 成员 }；left 非在册群（孤儿流 / 对桶）= null */
  const memberStreamOf = (cid: string): { gid: string; member: string } | null => {
    const sp = parseKey(cid);
    return sp.shape === 'pair' && groupIds.has(sp.left) ? { gid: sp.left, member: sp.right } : null;
  };
  const row = (key: string, owner: string, peer: string, l: NonNullable<PRunsSnapshot['ledgers']>[number]): RunsLedger => ({
    key, owner, peer,
    messageCount: l.messageCount ?? 0,
    lastActivity: l.updatedAt ?? 0,
    bytes: l.size ?? 0,
    ...(l.windows ? { windows: l.windows } : {}),
    ...(l.maxContextTokens === undefined ? {} : { maxContextTokens: l.maxContextTokens }),
    ...(l.contextTokens === undefined ? {} : { contextTokens: l.contextTokens }),
  });
  const pairSessions = new Set<string>();
  const ledgers: RunsLedger[] = [];
  for (const l of s.ledgers ?? []) {
    const ms = memberStreamOf(l.conversationId);
    if (ms !== null) {
      // 成员流账本持有人 = 右段成员（行端点）：他域投递行 / 非名册成员无行可落
      if (l.domain === ms.member && agentIds.has(l.domain)) ledgers.push(row(`group~${ms.gid}`, l.domain, ms.gid, l));
      continue;
    }
    const p = pairOf(l.conversationId);
    if (p === null) continue;
    pairSessions.add(l.conversationId);
    // 账本持有人 = 行端点（user 镜像域对 agent⇄agent 任务会话也有投递行——非端点域无格可落）
    if (l.domain !== p.a && l.domain !== p.b) continue;
    // 对桶已排序（pairKey 构造时 sort）——chat~ 前缀 + 桶名即会话键
    ledgers.push(row(`chat~${l.conversationId}`, l.domain, l.domain === p.a ? p.b : p.a, l));
  }
  const activity = projectActivity(s.activity, groupIds);
  return {
    generatedAt: new Date().toISOString(),
    members: [
      // agents 已含 user（显示名如实）则直接用；否则合成占位（虚拟端点）。
      // 群不进行轴（群无自有账本——cr-2025 只占列轴）、system 无对桶——
      // 行轴 = Agent 端点（含 user）。
      ...(hasUser ? [] : [{ id: 'user', name: 'user', kind: 'virtual' as const }]),
      ...agentMembers,
    ],
    // 列轴群成员：在册群全体（无成员流的群也占列——轴不随数据闪）
    groups: s.groups.map((g) => ({ id: g.groupId, name: g.name, kind: 'group' as const, memberCount: g.memberCount })),
    ledgers,
    running: activity.running,
    queued: activity.queued,
    pending: activity.pending,
    coverage: {
      pairSessions: pairSessions.size, // 只数对桶会话（会话数，非账本行数）——群成员流不计（cr-2025）

      runningTotal: activity.running.length, // 口径不变：run 在场的会话数
    },
  };
}

/** activity[] → 运行中 / 排队中 / 等人中三组（cr-1614；旧宿主无 activity = 三组皆空） */
function projectActivity(activity: PRunsSnapshot['activity'] | undefined, groupIds: ReadonlySet<string>): Pick<RunsSnapshot, 'running' | 'queued' | 'pending'> {
  const running: RunsRunningEntry[] = [];
  const queued: RunsQueuedEntry[] = [];
  const pending: RunsPendingEntry[] = [];
  for (const a of activity ?? []) {
    const view = classifyConversation(a.conversationId, a.agentId, groupIds);
    if (a.run !== undefined) {
      running.push({ ...view, agentId: a.agentId, startedAt: a.run.startedAt });
    } else if (a.pending.length > 0) {
      // 等人优先于排队：提问挡住了后面的消息——会话桶只归一组
      pending.push({ ...view, agentId: a.agentId, since: Math.min(...a.pending.map((p) => p.since)), count: a.pending.length, kinds: [...new Set(a.pending.map((p) => p.kind))] });
    } else if (a.queue.length > 0) {
      queued.push({ ...view, agentId: a.agentId, since: Math.min(...a.queue.map((q) => q.enqueuedAt)), count: a.queue.length });
    }
  }
  return { running, queued, pending };
}

/** 有事发生的会话数（cr-1851 rail 徽章口径）：运行中 + 排队中 + 等人中三桶
 *  求和——projectActivity 已按 run > pending > queue 把每个会话分到唯一桶，
 *  和即会话数；后台任务 / 子Agent 是 run / 实体态不是会话态，不计。 */
export function sessionActivityCount(
  snap: Pick<RunsSnapshot, 'running' | 'queued' | 'pending'> | null | undefined,
): number {
  return (snap?.running.length ?? 0) + (snap?.queued.length ?? 0) + (snap?.pending.length ?? 0);
}

/** 运行中条目 → 主区跳转目标（RunTrackingPanel 消费）：single / 群 / 1v1
 *  （viewer 参与 → 直答；其余 1v1（Agent↔Agent / 自会话）→ pair 只读视角，
 *  矩阵格子同款）。cr-1534：single 分支加用户会话门控——uuid 键三态同形，
 *  子 Agent / Agent 间任务会话的运行行不在 singles 清单（入口在子Agent /
 *  任务小节的只读视角），isUserSingle 判否 = 不可跳（null，行不亮 jumpable）。 */
export type JumpTarget =
  | { kind: 'single' | 'group' | 'agent'; id: string }
  | { kind: 'pair'; a: string; b: string };

export function jumpTargetOf(r: Pick<RunsRunningEntry, 'convKey' | 'kind'>, viewer: string, isUserSingle: (sid: string) => boolean): JumpTarget | null {
  if (r.kind === 'single') {
    const sid = convKeyToId(r.convKey);
    return isUserSingle(sid) ? { kind: 'single', id: sid } : null;
  }
  if (r.kind === 'group') return { kind: 'group', id: convKeyToId(r.convKey) };
  const seg = r.convKey.split('~').slice(1);
  if (seg.length === 2 && seg[0] && seg[1]) {
    if (seg.includes(viewer)) {
      return { kind: 'agent', id: seg.find((s) => s !== viewer) ?? viewer };
    }
    // Agent↔Agent / 自会话：无 viewer 端点 → pair 只读视角
    return { kind: 'pair', a: seg[0], b: seg[1] };
  }
  return null;
}

// 兜底轮询间隔（ms）：事件驱动已是主通道，轮询只防 WS 断连漏帧
//（feed-core 同款考量；断连期间的变化由 onOpen 重连即刷补齐）。
// running 非空时缩至 1/10（运行中面板的时长/进度仍需走表刷新）。
const POLL_MS = 60_000;

export class RunsClientService extends Service {
  /** rpc 依赖声明（D6：fiber 等待 + own-fiber store 填充——构造期可安全访问） */
  static inject = ['rpc'] as const;

  readonly snapshot: Ref<RunsSnapshot | null> = ref(null);
  readonly loadError: Ref<string> = ref('');
  readonly loading: Ref<boolean> = ref(false);
  /** 本地时钟秒针（运行时长递增显示；轮询启动才走表） */
  readonly now: Ref<number> = ref(Date.now());

  /** 构造期 ctx = 本域插件 fiber（轮询定时器绑定于此——卸载即回收） */
  private readonly own: ClientContext;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  /** 上一轮快照 digest（服务端短路判等；空 = 首轮/旧后端，请求不带） */
  private digest = '';

  constructor(ctx: Context) {
    super(ctx, 'runs');
    this.own = ctx as ClientContext;
    // ---- 事件驱动刷新（2026-09-19 改造主通道）----
    // 快照内容的变化源 = run 生命周期（running/queued 面）+ 消息入站（stats/
    // last 面）。WS 帧到达即刷（去抖 500ms——多帧连发合并一次拉取；run 结束
    // 的收束行落盘在 after-run 帧之前，到达时数据已 durable）。rpc.onEvent
    // 可选成员（测试桩可能缺省）——缺席时退化纯兜底轮询。
    const triggerEvents = ['loop/run-started', 'run/settled', 'router/message-received'];
    let refreshDebounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleEventRefresh = (): void => {
      if (refreshDebounce !== null) clearTimeout(refreshDebounce);
      refreshDebounce = setTimeout(() => {
        refreshDebounce = null;
        void this.refresh();
      }, 500);
      if (typeof refreshDebounce.unref === 'function') refreshDebounce.unref();
    };
    // 重连恢复（cr-948）：失败退避重试——restart_host 后首连撞 boot 早期
    // 窗口的一次性 refresh 会静默失败，矩阵投影停在断连时刻。
    const resilientRefresh = (): void => {
      resyncRetry('runs.reconnect', () => this.refresh());
    };
    this.ctx.fiber.effect(() => {
      // 单 handler 判事件名集合（每帧只过一次——三个订阅各挂一个会让每帧
      // 被判三遍）；onEvent 可选（测试桩可能缺省）——缺席退化纯兜底轮询
      const off = this.own.rpc.onEvent((type) => {
        if (triggerEvents.includes(type)) scheduleEventRefresh();
      });
      // 重连即刷：断连期间丢失的帧由 onOpen 补齐（feed-core 同款恢复位）；
      // 换代重启（onEpoch）同链全刷（cr-948）
      const offOpen = this.own.rpc.onOpen?.(() => resilientRefresh()) ?? (() => {});
      const offEpoch = this.own.rpc.onEpoch?.(() => resilientRefresh()) ?? (() => {});
      // 前台化即刷：兜底 tick 的相位不随可见性变化——切回后下一 tick
      // 最坏还要等一个 interval（空闲态 60s）。visible 立即刷新消死区；
      // 刷后首个 tick 由顺延逻辑（ensurePolling）把相位锚回前台时刻。
      // 轮询未启动（无视图消费者）时不刷。
      const onVis = (): void => {
        if (document.visibilityState === 'visible' && this.pollTimer) void this.refresh();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
      return () => {
        off(); offOpen(); offEpoch();
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      };
    }, 'runs.event-refresh');
  }

  /**
   * 拉取快照。**内容未变化时保留原对象引用**（只更新 generatedAt）——
   * 轮询若每次都替换对象，会触发矩阵 400+ 格子的 computed 级联重算与
   * 全量 patch；引用不变则派生全部短路，零渲染。两级防线：
   *   1. digest 短路（服务端）：请求带上一轮 digest，内容未变 → 后端回
   *      unchanged 轻载荷，零序列化/零投影（比下级更省——连投影重算
   *      都省了）；此时 snapshot 引用不动，只刷新 generatedAt；
   *   2. signature 短路（客户端兜底）：后端 digest 缺席（旧后端）或误判
   *      时，投影后对比内容签名，相同保留引用。
   */
  async refresh(): Promise<void> {
    if (this.inFlight) return; // 慢响应乱序防护（回滚防线）
    this.inFlight = true;
    this.loading.value = true;
    try {
      // 域投影管线：snapshot + agents/list 双 RPC 聚合 → 矩阵视图合成
      //（并源 fetchRuns——同款聚合单份，服务轮询与按需拉取同源）
      const r = await fetchRuns(this.own.rpc, this.digest || undefined);
      this.loadError.value = '';
      if (r.digest) this.digest = r.digest;
      if (r.unchanged) {
        const cur = this.snapshot.value;
        if (cur) cur.generatedAt = new Date().toISOString(); // 仅时间戳（快照时间显示）
        return;
      }
      const cur = this.snapshot.value;
      if (cur && RunsClientService.signature(cur) === RunsClientService.signature(r.snapshot)) {
        cur.generatedAt = r.snapshot.generatedAt; // 仅时间戳变化（快照时间显示的小更新）
        return;
      }
      this.snapshot.value = r.snapshot;
    } catch (err: unknown) {
      this.loadError.value = (err as { message?: string }).message ?? String(err);
    } finally {
      this.inFlight = false;
      this.loading.value = false;
    }
  }

  /**
   * 首次使用时启动轮询（幂等）；定时器随本域 fiber 卸载回收。
   * 秒针（now）按需启停：仅在有运行中会话时走表——时长显示（tooltip/
   * 面板行）只在 running 非空时有意义；零运行时秒针每秒打点驱动所有
   * 消费组件 re-render 是纯基底负载。running 变空 → 停表；再非空 → 复表。
   */
  ensurePolling(): void {
    if (this.pollTimer) return;
    void this.refresh();
    this.own.fiber.effect(() => {
      // 兜底轮询（动态间隔）：空闲 = pollMs（缺省 60s——事件驱动已是主通道，
      // 兜底只防 WS 断连漏帧）；running 非空 = pollMs/10（运行中面板的时长/
      // 进度仍需走表）。间隔切换 = 重建定时器（低频事件，成本可忽略）。
      // 后台顺延：hidden 期间 tick 扑空不清 timer（保 interval 节奏），visible
      // 的第一 tick 即刷 + 把下一轮重排到 interval 之后——消除"切回后要等满
      // 一个 interval（空闲态最坏 60s）"的死区（浏览器后台节流只影响 tick
      // 密度，顺延逻辑对此无假设）。
      const schedule = (): void => {
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        const interval = (this.snapshot.value?.running.length ?? 0) > 0 ? Math.max(1_000, POLL_MS / 10) : POLL_MS;
        this.pollTimer = setInterval(() => {
          if (document.visibilityState === 'visible') {
            void this.refresh();
            if (hadHiddenTick) { hadHiddenTick = false; schedule(); }
          } else {
            hadHiddenTick = true;
          }
        }, interval);
      };
      let hadHiddenTick = false;
      schedule();
      const stopResched = watch(
        () => (this.snapshot.value?.running.length ?? 0) > 0,
        () => schedule(),
      );
      // 秒针启停随快照 running 数（watch 不进 effect 清理——定时器自身管理）
      const stopTick = watch(
        () => this.snapshot.value?.running.length ?? 0,
        (n) => {
          if (n > 0 && !this.tickTimer) {
            this.now.value = Date.now();
            this.tickTimer = setInterval(() => { this.now.value = Date.now(); }, 1000);
          } else if (n === 0 && this.tickTimer) {
            clearInterval(this.tickTimer);
            this.tickTimer = null;
          }
        },
        { immediate: true },
      );
      return () => { stopResched(); stopTick(); this.stopPolling(); };
    }, 'runs.polling');
  }

  stopPolling(): void {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
  }

  /** 快照内容签名（剔除每次必变的 generatedAt） */
  private static signature(s: RunsSnapshot): string {
    const { generatedAt: _drop, ...rest } = s;
    return JSON.stringify(rest);
  }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** runview 域投影（ac-client-ui-runview client 半边提供）：snapshot/now + refresh/ensurePolling */
    runs: RunsClientService;
  }
}

/** runview 域插件（boot graph 装载；host 半边见 src/index.ts） */
export const runviewClientPlugin = clientPlugin({
  name: 'ac-client-ui-runview.client',
  inject: ['rpc', 'slots'],
  async apply(ctx: ClientContext) {
    await ctx.plugin(RunsClientService);
    // 徽章数据源常驻：tracking rail 按钮的运行中徽章不依赖面板展开——
    // 行装载即启动快照轮询（幂等；面板挂载处的 ensurePolling 同函数短路），
    // fiber 卸载随 RunsClientService 定时器一并回收。经根 runtime 解析
    //（runs 由本行子 fiber 提供，本 fiber 未 inject——直访会抛；同下方
    // 让位 watch 的 clientRuntime() 姿势，裸 boot 测试 = undefined 静默跳过）。
    (clientRuntime()?.runs as { ensurePolling: () => void } | undefined)?.ensurePolling();
    // 运行矩阵主区视图（main 席位 keyed 选举贡献——2026-09-11 主区语义
    // 纯化：原 main:tracking 专座收编为 main 选举条目）：active 谓词
    // 自带让位协议（见 trackingActive）；volatile（缺省）——离开即卸载，
    // runs 轮询随卸载停。「矩阵行缺席 → 条目不在 → 兜底 chat 直显」
    // 内在于选举（原壳内 useSeatOccupancy 门控退役）。
    ctx.slots.inject('main', () =>
      ctx.slots.register('main', {
        id: 'webui-domain-runview.matrix',
        component: RunTrackingAsync,
        order: 50,
        meta: {
          def: {
            id: 'tracking', order: 50,
            active: trackingActive,
            component: RunTrackingAsync,
          } satisfies MainViewDef,
        },
      }),
    );

    // ── 主区让位兜底 watch（2026-09-11 自 AppFrame 迁入——owning 行自理，
    //    壳零域知识）：选中 Agent/群/独立会话（来自任何列表面板）→
    //    矩阵/pair 让位回聊天。只在选中（非空变化）时收起：清空选择回到
    //    talk 视角不打断矩阵浏览；同值重选与 toggle 反选不触发。列表与
    //    运行面板的导航入口（AgentList/SessionList/RunTrackingPanel）已
    //    各自显式收起（closeTrackingView/openPairView 单点互斥），本
    //    watch 是快路径兜底。三元组经根 runtime 上下文可选探测（本件
    //    fiber 未 inject groups/singles——自身 ctx 属性访问会抛，M28
    //    P0.2 事故同款；root ctx 经 ?. 探测 = 缺席 undefined 不抛）。 ──
    ctx.effect(() => {
      const stop = watch(
        () => {
          // 域行运行时可缺席（根 runtime 可选探测——augment 必填仅表「装载后」）
          const rt = clientRuntime() as
            | { roster?: { core: { activeAgentId: { value: string } } }; groups?: { activeGroupId: { value: string } }; singleBoard?: { activeSingleId: { value: string } } }
            | undefined;
          return [
            rt?.roster?.core.activeAgentId.value ?? '',
            rt?.groups?.activeGroupId.value ?? '',
            rt?.singleBoard?.activeSingleId.value ?? '',
          ] as const;
        },
        (cur, prev) => {
          const selected = cur.some((v, i) => v && v !== prev[i]);
          if (!selected) return;
          try {
            useUiStore().exitOverlays(); // 收矩阵 + 清 pair（进入会话的完整意图）
          } catch { /* pinia 未装配（裸 boot 测试）——静默 */ }
        },
      );
      return () => stop();
    });
    // 运行跟踪面板（primary-sidebar:domain 选举席贡献，meta.panel 选举键——
    // 壳 PrimarySidebarHost 按 ui.primaryPanel 三选一，P0-3；行卸载 → tracking
    // 面板页空态。A5 起桌面主入口 = aux 选区（下），此贡献保留：①窄屏
    // 抽屉形态消费；②旧 ui.primaryPanel 值 'tracking' 回落兜底）
    ctx.slots.inject('primary-sidebar:domain', () =>
      ctx.slots.register('primary-sidebar:domain', {
        id: 'webui-domain-runview.panel',
        component: RunTrackingPanelAsync,
        meta: { panel: 'tracking' },
      }),
    );
    // 运行跟踪 aux 选区（A5：桌面主入口——监视类归右栏，主侧边栏回归
    // 纯导航；组件复用 RunTrackingPanel，数据/轮询/跳转行为不变）
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-runview.sidebar',
        component: RunTrackingSidebarHostAsync,
        meta: {
          def: {
            id: 'tracking',
            order: 10, // rail 序：会话运行时组首位（cr-1962 三层分组：运行时 10-14 / 资源监视 20-22 / 配置 30 / 参考 40+）
            keepAlive: true, // 清单/轮询状态常驻
            active: () => {
              try { return useUiStore().auxPanel === 'tracking'; } catch { return false; }
            },
            component: RunTrackingSidebarHostAsync,
            rail: {
              icon: 'activity',
              title: '运行跟踪',
              activate: () => { /* 意图通道路径自理（auxOpenTracking） */ },
              // 徽章 = 有事发生的会话数（cr-1851）：运行中 + 排队中 + 等人中
              // 三桶求和——三者在 projectActivity 按优先级互斥分桶，和即
              // 会话数；后台任务 / 子Agent 是 run / 实体态不是会话态，不计
              // （用户裁决）。原只计运行中——「等人中」这个最需要人回应的
              // 状态在 rail 上不可见。rail 按钮常驻可见——数字随 runs 轮询
              // 更新；0 = 不渲染。轮询随本行装载启动〔见 apply 首〕，收起
              // 面板不丢徽章数据源。runs 经根 runtime 解析——本 fiber 未
              // inject，闭包直访 ctx.runs 会抛，被壳安全求值吞掉。
              badge: () => sessionActivityCount(
                (clientRuntime()?.runs as { snapshot: { value: RunsSnapshot | null } } | undefined)?.snapshot.value,
              ),
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
    // pair 视角出厂贡献（M28 P0-2/T6：矩阵格子进入的只读会话对视角；
    // order 10 = 居 talk(20) 之前——pair 激活期间覆盖 talk，原 AppFrame
    // 注册序语义保持；行卸载 → pair 视角消失）。会话区重构 A 路线：
    // 组件 = ConversationView 内核 readonly 形态（props 携 a/b 端点 +
    // readonly:true——slot-tree §5.10 readonlyContextAllowed 声明的
    // 消费侧）。经 slots.inject 声明存活期效应落位：席位在场即注册
    //（domain 批次恒已声明）、缺席即等待（裸 client 测试不炸）、
    // 声明塌缩/本行卸载即回收。
    ctx.slots.inject('main:perspective', () =>
      ctx.slots.register('main:perspective', {
        id: 'pair',
        component: ConversationView,
        order: 10,
        meta: {
          def: {
            id: 'pair', label: '会话对', icon: 'message-circle', order: 10,
            active: () => !!pairViewState(),
            component: ConversationView,
            props: () => {
              const p = pairViewState();
              return { a: p?.a ?? '', b: p?.b ?? '', readonly: true };
            },
          },
        },
      }),
    );
  },
});

export default runviewClientPlugin;

// ---- 运行动作面（M27.2-2 sidebar 面板壳随件迁自 webui api/runs.ts） ----

/** src convKey（chat~a~b / group~g~a / single~s）→ preview conversationId（M19：
 *  chat 对键双向保留——'chat~a~b' → 'a~b'，不再剥 user 特判）。
 *  注：chat~/group~/single~ 是前端视图命名空间前缀，非会话键族（B1 表 A
 *  注记——键库不收编，本函数即其局部单源）。 */
export function convKeyToId(convKey: string): string {
  if (convKey.startsWith('single~')) return convKey.slice('single~'.length);
  if (convKey.startsWith('group~')) return convKey.split('~')[1] ?? convKey;
  if (convKey.startsWith('chat~')) return convKey.slice('chat~'.length);
  return convKey;
}

/** 中断指定会话键的运行中 run（软中断：run 走完 runEnd 落盘后退出） */
export async function interruptRun(
  convKey: string,
  rpc: Pick<RpcClientFace, 'call'>,
): Promise<{ success: boolean; error?: string }> {
  const r = await rpc.call<{ aborted?: number }>('runs/interrupt', { conversationId: convKeyToId(convKey) });
  return { success: (r.aborted ?? 0) > 0 };
}

/** 宿主 preview 快照载荷（完整形 / digest 短路轻载荷的联合） */
export type PRunsSnapshotResult = PRunsSnapshot & { digest?: string; unchanged?: boolean };

/** 运行跟踪快照（snapshot + agents/list 双 RPC 聚合——M28 §4.2 自
 *  webui api/runs.ts 归位：rpc 必传）。
 *  digest 短路：带上一轮 digest 请求，后端内容未变 → { unchanged: true }
 *  轻载荷（零序列化/零传输/零投影重算），此时跳过 agents/list 直接
 *  返回 unchanged 标记（调用方保留旧快照引用，仅刷新时间戳）。
 *  旧后端（无 digest 字段）恒返回完整载荷——路径自然兼容。 */
export async function fetchRuns(
  rpc: Pick<RpcClientFace, 'call'>,
  digest?: string,
): Promise<{ snapshot: RunsSnapshot; unchanged: boolean; digest?: string }> {
  const raw = await rpc.call<PRunsSnapshotResult>('runs/snapshot', digest ? { digest } : undefined);
  if (raw.unchanged && digest) return { snapshot: null as never, unchanged: true, digest };
  const agentsR = await rpc.call<{ agents?: RosterAgentView[] }>('agents/list');
  return { snapshot: toRunsSnapshot(raw, agentsR.agents ?? []), unchanged: false, digest: raw.digest };
}

