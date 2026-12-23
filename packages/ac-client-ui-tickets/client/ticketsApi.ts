// ============================================================
// ac-client-ui-tickets/client/ticketsApi.ts —— 任务账 RPC 前端契约 + 前台树派生
//
// 读面与控面，与 ac-inbound-row 的注册面一一对应（superagent-tickets-plan
// §3.7 / §9；cr-1890 前台会话入口；cr-1899 判定会话全局一条）：
//   {action:'list', channel?, openid?, thread?, limit?}
//     → {disabled, tickets, omitted, reception[], channels[]}
//   {action:'stop'|'retry', ticketId}
//     → {ok, revoked?} / {ok:false, error}
//
// 票面 = ac-ticket-core Ticket 的 JSON（读面整票回传；两账同源——lead 票读面
// tasks/list 住 leadTickets.ts，复用本文件的票面窄化 asTicket）；reception[] = 判定会话
// 索引（恒 ≤ 1 条——置顶于树之上）；channels[] = 通道索引（树根）。本文件只取展示
// 与控面需要的字段，多余字段原样留存不解释。RPC 失败 → null（面板按不可用空态降级
// ——前端行与后端行双向可摘除，不抛错）。
//
// cr-1979：前台树两源建树 buildReceptionTree(snap, leads)——inbound 通道根 + lead 票
// 「Agent 任务」根按 lead 子组；两本账不合并成一个列表再切，账的边界在签名上可见。
// 等人口径按账显式分叉（waitingOf：inbound = working ∧ blockers；lead = ¬cancelled ∧
// blockers——宿主 isTicketWaiting 同式；与 isTicketActive 的差集 = done/recoverable ∧ blockers，done 仍等人可见）。派活条目的执行者
// agentId 不再窄化（I15 死字段收口：面板无显示消费方，cr-1892 起票叶不画执行者名）。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';
import type { LeadSnapshot, WireLeadTicket } from './leadTickets.ts';

export type TicketStatus = 'observed' | 'working' | 'recoverable' | 'done' | 'cancelled';
export type DispatchOutcome = 'ok' | 'failed' | 'cancelled';

/** 派活用量（run 收束落条目；预算看护的累计面——面板只透传不解释） */
export interface WireUsage {
  readonly promptAccumulated: number;
  readonly completion: number;
  readonly totalAccumulated?: number;
  readonly steps: number;
}

/** 派活边（票 → 会话）——只取展示字段 */
export interface WireDispatch {
  readonly requestId: string;
  readonly conversationId: string;
  readonly delivery: string;
  readonly round: number;
  /** run-started 帧绑定后填入；缺席 = 未起或帧未到 */
  runId?: string;
  finish?: string;
  /** 缺席 = 在飞 */
  outcome?: DispatchOutcome;
  reason?: string;
  usage?: WireUsage;
}

/** 等人事实：在飞派活上未关闭的 interaction */
export interface WireBlocker {
  readonly interactionId: string;
  readonly requestId: string;
}

/** 看护介入记录（append-only；面板只计数与标注） */
export interface WireIntervention {
  readonly level: string;
  readonly kind: string;
  readonly round: number;
  readonly at: number;
  readonly detail: string;
}

/** 票面（= Ticket JSON 的展示面） */
export interface WireTicket {
  readonly ticketId: string;
  readonly scope: { readonly channel: string; readonly openid: string };
  status: TicketStatus;
  /** 轮次：铸新 1 / observed 0；无在飞时续投 +1 */
  round: number;
  origin: string[];
  /** 判定摘要（一句话任务描述） */
  decision: string;
  dispatches: WireDispatch[];
  blockers: WireBlocker[];
  interventions: WireIntervention[];
  /** 线程键（结构化直通）——在场即展示 */
  thread?: string;
  readonly createdAt: number;
  endedAt?: number;
  /** 来处（cr-1970 lineage）：另一张 agent 票 / external——面板不消费（并列呈现，不嵌套），契约整票同形故窄化 */
  parent?: WireTicketParent;
  /** 时间线（cr-1970）：执行会话中途登记型 submit；缺席 = 从未更新（叶 title 取末条） */
  updates?: WireTicketUpdate[];
}

/** 票的来处（external = 上游不在本账 / agent = 子开孙） */
export interface WireTicketParent {
  readonly ticketId: string;
  readonly kind: 'external' | 'agent';
}

export type TicketUpdateKind = 'note' | 'milestone' | 'blocked';

/** 票面更新（append-only 时间线条目） */
export interface WireTicketUpdate {
  readonly at: number;
  readonly from: string;
  readonly kind: TicketUpdateKind;
  readonly summary: string;
  readonly artifacts?: string[];
}

/**
 * 判定会话索引项（cr-1899 全局一条：key 恒 'global'）。
channel / openid 是旧宿主
 * （每通道 / channel:openid 一条时代）的词形——可选只读兼容，树不再按它分根。
 */
export interface WireReception {
  readonly key: string;
  readonly conversationId: string;
  readonly agentId: string;
  readonly channel?: string;
  readonly openid?: string;
}

/** 通道索引项（在场运行时通道——入口属性；判定者住全局块不在通道上，cr-1899） */
export interface WireChannel {
  readonly id: string;
  readonly adapter: string;
  readonly running: boolean;
}

/** 读面快照；disabled = 通道配置关掉了任务账（§3.7 开关）——索引面恒带 */
export interface TicketsSnapshot {
  disabled: boolean;
  tickets: WireTicket[];
  /** 超出单次上限省略的任务数 */
  omitted: number;
  reception: WireReception[];
  channels: WireChannel[];
}

export interface TicketActionResult {
  ok: boolean;
  error?: string;
  /** stop 的作废派活 requestId（账面已撤回；壳侧作废尽力异步） */
  revoked?: string[];
}

/** 派活用量窄化（形状不对整条缺席——面板只透传） */
function asUsage(v: unknown): WireUsage | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const u = v as Record<string, unknown>;
  if (typeof u.promptAccumulated !== 'number' || typeof u.completion !== 'number' || typeof u.steps !== 'number') return undefined;
  return {
    promptAccumulated: u.promptAccumulated,
    completion: u.completion,
    ...(typeof u.totalAccumulated === 'number' ? { totalAccumulated: u.totalAccumulated } : {}),
    steps: u.steps,
  };
}

/** 派活条目窄化：缺主键的条目丢弃（渲染只依赖 requestId / conversationId） */
function asDispatches(v: unknown): WireDispatch[] {
  if (!Array.isArray(v)) return [];
  const out: WireDispatch[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
    const d = x as Record<string, unknown>;
    if (typeof d.requestId !== 'string' || typeof d.conversationId !== 'string') continue;
    const usage = asUsage(d.usage);
    out.push({
      requestId: d.requestId,
      conversationId: d.conversationId,
      delivery: typeof d.delivery === 'string' ? d.delivery : '',
      round: typeof d.round === 'number' ? d.round : 0,
      ...(typeof d.runId === 'string' ? { runId: d.runId } : {}),
      ...(typeof d.finish === 'string' ? { finish: d.finish } : {}),
      ...(d.outcome === 'ok' || d.outcome === 'failed' || d.outcome === 'cancelled' ? { outcome: d.outcome } : {}),
      ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
      ...(usage !== undefined ? { usage } : {}),
    });
  }
  return out;
}

/** 等人事实窄化（面板只用计数，仍校验主键避免脏载荷击穿投影） */
function asBlockers(v: unknown): WireBlocker[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is WireBlocker => {
    if (x === null || typeof x !== 'object') return false;
    const b = x as Record<string, unknown>;
    return typeof b.interactionId === 'string' && typeof b.requestId === 'string';
  });
}

/** 看护介入窄化（B4 前的宿主不返回该字段 → 按空表——面板可摘除降级） */
function asInterventions(v: unknown): WireIntervention[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is WireIntervention => {
    if (x === null || typeof x !== 'object') return false;
    const i = x as Record<string, unknown>;
    return typeof i.level === 'string'
      && typeof i.kind === 'string'
      && typeof i.round === 'number'
      && typeof i.at === 'number'
      && typeof i.detail === 'string';
  });
}

/** 票的来处窄化（两键皆合法才带） */
function asParent(v: unknown): WireTicketParent | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const p = v as Record<string, unknown>;
  if (typeof p.ticketId !== 'string' || (p.kind !== 'external' && p.kind !== 'agent')) return undefined;
  return { ticketId: p.ticketId, kind: p.kind };
}

/** 时间线窄化（缺主键 / 词形不符的条目丢弃；非数组 = 字段缺席） */
function asUpdates(v: unknown): WireTicketUpdate[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.flatMap((x): WireTicketUpdate[] => {
    if (x === null || typeof x !== 'object') return [];
    const u = x as Record<string, unknown>;
    if (typeof u.at !== 'number' || typeof u.from !== 'string' || typeof u.summary !== 'string') return [];
    if (u.kind !== 'note' && u.kind !== 'milestone' && u.kind !== 'blocked') return [];
    return [{
      at: u.at,
      from: u.from,
      kind: u.kind,
      summary: u.summary,
      ...(Array.isArray(u.artifacts) ? { artifacts: u.artifacts.filter((a): a is string => typeof a === 'string') } : {}),
    }];
  });
}

/** 单票形状窄化（两账共用：inbound 读面 + lead 读面 leadTickets.ts）；坏载荷 → null，缺失的后加字段给安全缺省 */
export function asTicket(x: unknown): WireTicket | null {
  if (x === null || typeof x !== 'object') return null;
  const t = x as Record<string, unknown>;
  const scope = t.scope as Record<string, unknown> | null | undefined;
  if (typeof t.ticketId !== 'string'
    || scope === null || typeof scope !== 'object'
    || typeof scope.channel !== 'string'
    || typeof scope.openid !== 'string'
    || typeof t.status !== 'string'
    || typeof t.round !== 'number'
    || typeof t.decision !== 'string'
    || typeof t.createdAt !== 'number'
    || !Array.isArray(t.dispatches)
    || !Array.isArray(t.blockers)) return null;
  const parent = asParent(t.parent);
  const updates = asUpdates(t.updates);
  return {
    ticketId: t.ticketId,
    scope: { channel: scope.channel, openid: scope.openid },
    status: t.status as TicketStatus,
    round: t.round,
    origin: Array.isArray(t.origin) ? t.origin.filter((o): o is string => typeof o === 'string') : [],
    decision: t.decision,
    dispatches: asDispatches(t.dispatches),
    blockers: asBlockers(t.blockers),
    interventions: asInterventions(t.interventions),
    ...(typeof t.thread === 'string' ? { thread: t.thread } : {}),
    ...(parent !== undefined ? { parent } : {}),
    ...(updates !== undefined ? { updates } : {}),
    createdAt: t.createdAt,
    ...(typeof t.endedAt === 'number' ? { endedAt: t.endedAt } : {}),
  };
}

/** 票面列表窄化（坏载荷按无票处理，不让渲染崩） */
function asTickets(v: unknown): WireTicket[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const t = asTicket(x);
    return t === null ? [] : [t];
  });
}


/** 判定会话索引窄化（缺主键 / 词形不符的条目丢弃——置顶叶不凭空捏造；channel 可选兼容旧宿主） */
function asReception(v: unknown): WireReception[] {
  if (!Array.isArray(v)) return [];
  const out: WireReception[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    if (typeof r.key !== 'string' || r.key === ''
      || typeof r.conversationId !== 'string' || r.conversationId === ''
      || typeof r.agentId !== 'string' || r.agentId === '') continue;
    out.push({
      key: r.key,
      conversationId: r.conversationId,
      agentId: r.agentId,
      ...(typeof r.channel === 'string' && r.channel !== '' ? { channel: r.channel } : {}),
      ...(typeof r.openid === 'string' && r.openid !== '' ? { openid: r.openid } : {}),
    });
  }
  return out;
}

function asChannels(v: unknown): WireChannel[] {
  if (!Array.isArray(v)) return [];
  const out: WireChannel[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
    const c = x as Record<string, unknown>;
    if (typeof c.id !== 'string' || c.id === '') continue;
    out.push({
      id: c.id,
      adapter: typeof c.adapter === 'string' ? c.adapter : '',
      running: c.running === true,
    });
  }
  return out;
}

/** RPC 回执按记录读（call<T> 的 T 由调用方声明；此处以 unknown 收再窄化；lead 读面同用） */
export function recordOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? v as Record<string, unknown> : {};
}

/** 拉取本 scope 的票（scope 过滤由宿主 read 面承接；前台树缺省取全量） */
export async function fetchTickets(
  rpc: Pick<RpcClientFace, 'call'>,
  params: { channel?: string; openid?: string; thread?: string; limit?: number } = {},
): Promise<TicketsSnapshot | null> {
  try {
    const r = recordOf(await rpc.call<unknown>('inbound/tickets', { action: 'list', ...params }));
    const index = { reception: asReception(r.reception), channels: asChannels(r.channels) };
    if (r.disabled === true) return { disabled: true, tickets: [], omitted: 0, ...index };
    const omitted = typeof r.omitted === 'number' && r.omitted > 0 ? Math.floor(r.omitted) : 0;
    return { disabled: false, tickets: asTickets(r.tickets), omitted, ...index };
  } catch {
    return null; // 行缺席 / RPC 未注册 / 网络断：面板空态，不抛
  }
}

async function act(
  rpc: Pick<RpcClientFace, 'call'>,
  action: 'stop' | 'retry',
  ticketId: string,
): Promise<TicketActionResult> {
  try {
    const r = recordOf(await rpc.call<unknown>('inbound/tickets', { action, ticketId }));
    const revoked = Array.isArray(r.revoked) ? r.revoked.filter((x): x is string => typeof x === 'string') : undefined;
    return r.ok === true
      ? { ok: true, ...(revoked !== undefined ? { revoked } : {}) }
      : { ok: false, error: typeof r.error === 'string' ? r.error : action + ' 失败' };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 撤回（票 → cancelled；未起派活作废 + 在飞 run 尽力中断，§3.2） */
export function stopTicket(rpc: Pick<RpcClientFace, 'call'>, ticketId: string): Promise<TicketActionResult> {
  return act(rpc, 'stop', ticketId);
}

/** 重试：请判定者续投（账面零写入；仅 recoverable / done 可重试） */
export function retryTicket(rpc: Pick<RpcClientFace, 'call'>, ticketId: string): Promise<TicketActionResult> {
  return act(rpc, 'retry', ticketId);
}

// ---------------- 展示派生（纯函数，单测覆盖） ----------------

export const STATUS_LABEL: Record<TicketStatus, string> = {
  observed: '仅登记',
  working: '进行中',
  recoverable: '待续投',
  done: '已完成',
  cancelled: '已撤回',
};

/** 五态中文标签（未知态原样透传：容未来扩展） */
export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string | undefined>)[status] ?? status;
}

/** 五态徽章色档（.ui-badge 词：ok/warn/info/dim） */
export function statusBadgeTone(status: string): 'ok' | 'warn' | 'info' | 'dim' {
  if (status === 'done') return 'ok';
  if (status === 'recoverable') return 'warn';
  if (status === 'working') return 'info';
  return 'dim';
}

/** 两本账（面板按源分叉的口径维度——账的边界在签名上可见，不合并成一个列表再切） */
export type TicketAccount = 'inbound' | 'lead';

/** inbound 票等人 = working ∧ blockers 非空（与 ac-ticket-core isWaiting 同义） */
export function isWaiting(t: WireTicket): boolean {
  return t.status === 'working' && t.blockers.length > 0;
}

/** lead 票等人 = ¬cancelled ∧ blockers 非空（宿主 isTicketWaiting 同式——ac-host-rows agent-tickets.ts；与 isTicketActive 的差集 = done/recoverable ∧ blockers，done 仍等人要可见，cr-1973 分叉） */
export function isLeadWaiting(t: WireTicket): boolean {
  return t.status !== 'cancelled' && t.blockers.length > 0;
}

/** 等人谓词按账分叉（cr-1979 R4）：两账对「等人」定义不同，面板不统一口径 */
export function waitingOf(account: TicketAccount, t: WireTicket): boolean {
  return account === 'lead' ? isLeadWaiting(t) : isWaiting(t);
}

/** 在飞派活（票未撤回 ∧ 无 outcome） */
export function inflightCount(t: WireTicket): number {
  if (t.status === 'cancelled') return 0;
  return t.dispatches.filter((d) => d.outcome === undefined).length;
}

/** 不可续投：同票有在飞且已绑 run 的派活（I14 / chainPending 派生） */
export function isChainPending(t: WireTicket): boolean {
  if (t.status === 'cancelled') return false;
  return t.dispatches.some((d) => d.outcome === undefined && d.runId !== undefined);
}

/** 等人置顶，其余新→旧（与宿主 forScope 同序——面板与判定输入读同一秩序）；等人按账口径 */
export function sortTickets(list: readonly WireTicket[], account: TicketAccount = 'inbound'): WireTicket[] {
  return [...list].sort((a, b) => Number(waitingOf(account, b)) - Number(waitingOf(account, a)) || b.createdAt - a.createdAt);
}

/** 票面出现过的通道（升序） */
export function channelsOf(list: readonly WireTicket[]): string[] {
  return [...new Set(list.map((t) => t.scope.channel))].sort((a, b) => a.localeCompare(b));
}

/** 远程用户 id 尾部（展示用——完整值只进 title） */
export function openidTail(openid: string, chars = 8): string {
  return openid.length <= chars ? openid : '…' + openid.slice(-chars);
}

/** 会话 id 尾部（钻取浮层 / 叶行第二行） */
export function convTail(conversationId: string, chars = 4): string {
  return conversationId.length <= chars ? conversationId : '…' + conversationId.slice(-chars);
}

/** 可撤回：进行中 / 仅登记（已收束或已撤回的票无可撤对象） */
export function canStop(t: WireTicket): boolean {
  return t.status === 'observed' || t.status === 'working' || t.status === 'recoverable';
}

/** 可重试：recoverable / done（宿主侧同判据，其余返回错误） */
export function canRetry(t: WireTicket): boolean {
  return t.status === 'recoverable' || t.status === 'done';
}

/** 派活结局词（钻取浮层条目 / 叶行摘要用） */
export function dispatchStateLabel(outcome: DispatchOutcome | undefined): string {
  if (outcome === 'ok') return '完成';
  if (outcome === 'failed') return '失败';
  if (outcome === 'cancelled') return '已撤回';
  return '在飞';
}

const UPDATE_LABEL: Record<TicketUpdateKind, string> = { note: '进展', milestone: '里程碑', blocked: '受阻' };

/** 时间线末条（cr-1979：lead 票叶 title 追加——kind · summary；无更新 → undefined） */
export function lastUpdateOf(t: WireTicket): string | undefined {
  const last = t.updates?.at(-1);
  return last === undefined ? undefined : UPDATE_LABEL[last.kind] + ' · ' + last.summary;
}

/** 相对时间（面板行尾；列表刷新即重算） */
export function relativeAge(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + ' 小时前';
  return Math.floor(hour / 24) + ' 天前';
}

// ---------------- 前台树派生（cr-1890） ----------------

/** 桶：等人中（唯一强调段——人的注意力是一等事实）/ 进行中 / 待续投 / 已收束 */
export type TicketBucket = 'waiting' | 'working' | 'recoverable' | 'closed';

export const BUCKET_ORDER: readonly TicketBucket[] = ['waiting', 'working', 'recoverable', 'closed'];

export const BUCKET_LABEL: Record<TicketBucket, string> = {
  waiting: '等人中',
  working: '进行中',
  recoverable: '待续投',
  closed: '已收束',
};

/** 已收束桶缺省折叠（done 可续投开新轮，但不占注意力）；其余缺省展开 */
export function bucketDefaultOpen(bucket: TicketBucket): boolean {
  return bucket !== 'closed';
}

/** 分桶：等人（按账口径 waitingOf）> working > recoverable > 其余收束（done / cancelled / observed） */
export function bucketOf(t: WireTicket, account: TicketAccount = 'inbound'): TicketBucket {
  if (waitingOf(account, t)) return 'waiting';
  if (t.status === 'working') return 'working';
  if (t.status === 'recoverable') return 'recoverable';
  return 'closed';
}

/** WebUI 运营者前台的适配器 id（cr-1898 channel:webui——config inbound.channels[].adapter） */
export const WEBUI_ADAPTER = 'webui';

/** 运营者前台通道 id（在场通道里 adapter = webui 的那条；未配置 → undefined） */
export function webuiChannelIdOf(snap: Pick<TicketsSnapshot, 'channels'>): string | undefined {
  return snap.channels.find((c) => c.adapter === WEBUI_ADAPTER)?.id;
}

/** 分桶结果（通道根 / lead 组共用形；空桶不列） */
export interface TicketBuckets {
  bucket: TicketBucket;
  tickets: WireTicket[];
}

/** 通道根（入口）：在场通道 ∪ 票面出现但不在场的 scope.channel；票按 scope.channel 归根 */
export interface ReceptionRoot {
  key: string;
  channel: string;
  /** 根名：通道 id（运营者前台根名不写通道 id） */
  label: string;
  adapter?: string;
  /** 通道在运行（索引面在场） */
  running: boolean;
  tickets: WireTicket[];
  buckets: TicketBuckets[];
  waiting: number;
}

/** lead 票组（cr-1979）：「Agent 任务」根之下按发起 Agent 分组；组名 / 头像经名册解析，面板画 */
export interface LeadGroup {
  /** = leadId（折叠态键同用） */
  key: string;
  leadId: string;
  tickets: WireLeadTicket[];
  buckets: TicketBuckets[];
  /** 等人票数（lead 口径：done 仍算） */
  waiting: number;
}

/**
 * 前台树（cr-1899 / cr-1979）：判定会话固定置顶于树之上（全局一条——reception[]
 * 恒 ≤ 1 条；职位不可用 / 行缺席 → 缺席，只画通道根）+ 通道根 + lead 根。根 = channels[]
 * （在场运行时）∪ 票面出现但不在场的 scope.channel（running:false——通道已删 / 未启的
 * 票有根可归）；票按 scope.channel 归根。lead 票（第二源，与通道根并列不嵌套）按
 * leadId 分组（leads 缺席 / 不可用 = 空组——面板据此不画根）。每根 / 组内分桶（桶序
 * BUCKET_ORDER，桶内 sortTickets——等人置顶新→旧；等人按账口径）。
 */
export interface ReceptionTree {
  reception?: WireReception;
  roots: ReceptionRoot[];
  leads: LeadGroup[];
}

/** 分桶 + 桶内排序（空桶不列）；等人口径按账 */
function bucketize(tickets: readonly WireTicket[], account: TicketAccount): TicketBuckets[] {
  const out: TicketBuckets[] = [];
  for (const bucket of BUCKET_ORDER) {
    const list = sortTickets(tickets.filter((t) => bucketOf(t, account) === bucket), account);
    if (list.length > 0) out.push({ bucket, tickets: list });
  }
  return out;
}

export function buildReceptionTree(snap: TicketsSnapshot, leads: LeadSnapshot | null = null): ReceptionTree {
  const roots = new Map<string, ReceptionRoot>();
  const rootOf = (channel: string): ReceptionRoot => {
    let root = roots.get(channel);
    if (root === undefined) {
      root = { key: channel, channel, label: channel, running: false, tickets: [], buckets: [], waiting: 0 };
      roots.set(channel, root);
    }
    return root;
  };
  for (const c of snap.channels) {
    const root = rootOf(c.id);
    root.adapter = c.adapter;
    root.running = c.running;
    if (c.adapter === WEBUI_ADAPTER) root.label = '运营者前台';
  }
  for (const t of snap.tickets) {
    const root = rootOf(t.scope.channel);
    root.tickets.push(t);
    if (isWaiting(t)) root.waiting += 1;
  }
  // 运营者前台置顶（运营者自己的入口），其余按通道序
  const webui = webuiChannelIdOf(snap);
  const ordered = [...roots.values()].sort((a, b) => Number(b.channel === webui) - Number(a.channel === webui) || a.channel.localeCompare(b.channel));
  for (const root of ordered) root.buckets = bucketize(root.tickets, 'inbound');
  // lead 票按 leadId 分组（第二源）：等人多的组置顶，其余按 lead id
  const groups = new Map<string, LeadGroup>();
  for (const t of leads?.tickets ?? []) {
    let group = groups.get(t.leadId);
    if (group === undefined) {
      group = { key: t.leadId, leadId: t.leadId, tickets: [], buckets: [], waiting: 0 };
      groups.set(t.leadId, group);
    }
    group.tickets.push(t);
    if (isLeadWaiting(t)) group.waiting += 1;
  }
  const leadGroups = [...groups.values()].sort((a, b) => b.waiting - a.waiting || a.key.localeCompare(b.key));
  for (const g of leadGroups) g.buckets = bucketize(g.tickets, 'lead');
  return { reception: snap.reception.at(0), roots: ordered, leads: leadGroups };
}

/** 钻取条目（= 一个派活会话；同会话多轮去重后取最近一轮的结局） */
export interface DrillItem {
  conversationId: string;
  outcome?: DispatchOutcome;
  round: number;
}

/** 钻取目标：单派活 → 直接打开该会话；多派活 → 浮层列会话；零派活 → null（叶不可钻） */
export type DrillTarget =
  | { kind: 'single'; conversationId: string }
  | { kind: 'multi'; items: DrillItem[] };

/** 可钻的派活（同会话多轮去重——按会话取最近一条派活的结局 / 轮次） */
export function dispatchesOf(t: WireTicket): DrillItem[] {
  const byConv = new Map<string, DrillItem>();
  for (const d of t.dispatches) {
    const prev = byConv.get(d.conversationId);
    if (prev === undefined || d.round >= prev.round) {
      byConv.set(d.conversationId, { conversationId: d.conversationId, ...(d.outcome !== undefined ? { outcome: d.outcome } : {}), round: d.round });
    }
  }
  return [...byConv.values()];
}

export function drillTargetOf(t: WireTicket): DrillTarget | null {
  const items = dispatchesOf(t);
  if (items.length === 0) return null;
  if (items.length === 1) return { kind: 'single', conversationId: items[0]!.conversationId };
  return { kind: 'multi', items };
}

/** 票 id 短形（header chip / 输入 chip / 钻取浮层标题用）：uuid 票 → 首段尾 3 +
 *  次段首 3（0320e735-144a-… → 735-144）；tk-xxx 形 → 前缀 + 首段尾 3 */
export function ticketShortId(ticketId: string): string {
  const uuid = /^([0-9a-f]{8})-([0-9a-f]{4})/.exec(ticketId);
  if (uuid !== null) return uuid[1]!.slice(-3) + '-' + uuid[2]!.slice(0, 3);
  const parts = ticketId.split('-');
  return parts.length >= 2 ? parts[0]! + '-' + parts[1]!.slice(0, 3) : ticketId.slice(0, 8);
}
