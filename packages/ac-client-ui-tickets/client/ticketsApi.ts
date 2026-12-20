// ============================================================
// ac-client-ui-tickets/client/ticketsApi.ts —— 任务账 RPC 前端契约
//
// 读面与控面，与 ac-inbound-row 的注册面一一对应（superagent-tickets-plan
// §3.7 / §9；cr-1890 前台会话入口）：
//   {action:'list', channel?, openid?, thread?, limit?}
//     → {disabled, tickets, omitted, reception[], channels[]}
//   {action:'stop'|'retry', ticketId}
//     → {ok, revoked?} / {ok:false, error}
//
// 票面 = ac-ticket-core Ticket 的 JSON（读面整票回传；派活条目由宿主补执行者
// agentId——注册表 meta 反查，账面不存）；reception[] = 判定会话索引（前台树
// 第一叶）；channels[] = 通道索引（树根）。本文件只取展示与控面需要的字段，
// 多余字段原样留存不解释。RPC 失败 → null（面板按不可用空态降级——前端行与
// 后端行双向可摘除，不抛错）。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';

export type TicketStatus = 'observed' | 'working' | 'recoverable' | 'done' | 'cancelled';
export type DispatchOutcome = 'ok' | 'failed' | 'cancelled';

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
  /** 执行者（宿主读侧补：注册表 meta 的 agentId；不可辨 = 缺席） */
  agentId?: string;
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
}

/** 判定会话索引项（key = channel 或 channel:openid——userIsolation） */
export interface WireReception {
  readonly key: string;
  readonly conversationId: string;
  readonly agentId: string;
  readonly channel: string;
  readonly openid?: string;
}

/** 通道索引项（在场运行时通道） */
export interface WireChannel {
  readonly id: string;
  readonly adapter: string;
  readonly running: boolean;
  readonly receptionAgentId: string;
  readonly userIsolation?: boolean;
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

/** 派活条目窄化：缺主键的条目丢弃（渲染只依赖 requestId / conversationId） */
function asDispatches(v: unknown): WireDispatch[] {
  if (!Array.isArray(v)) return [];
  const out: WireDispatch[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
    const d = x as Record<string, unknown>;
    if (typeof d.requestId !== 'string' || typeof d.conversationId !== 'string') continue;
    out.push({
      requestId: d.requestId,
      conversationId: d.conversationId,
      delivery: typeof d.delivery === 'string' ? d.delivery : '',
      round: typeof d.round === 'number' ? d.round : 0,
      ...(typeof d.runId === 'string' ? { runId: d.runId } : {}),
      ...(typeof d.finish === 'string' ? { finish: d.finish } : {}),
      ...(d.outcome === 'ok' || d.outcome === 'failed' || d.outcome === 'cancelled' ? { outcome: d.outcome } : {}),
      ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
      ...(typeof d.agentId === 'string' && d.agentId !== '' ? { agentId: d.agentId } : {}),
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

/** 票面形状窄化（坏载荷按无票处理，不让渲染崩；缺失的后加字段给安全缺省） */
function asTickets(v: unknown): WireTicket[] {
  if (!Array.isArray(v)) return [];
  const out: WireTicket[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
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
      || !Array.isArray(t.blockers)) continue;
    out.push({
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
      createdAt: t.createdAt,
      ...(typeof t.endedAt === 'number' ? { endedAt: t.endedAt } : {}),
    });
  }
  return out;
}

/** 判定会话索引窄化（缺主键 / 词形不符的条目丢弃——树根不凭空捏造） */
function asReception(v: unknown): WireReception[] {
  if (!Array.isArray(v)) return [];
  const out: WireReception[] = [];
  for (const x of v) {
    if (x === null || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    if (typeof r.key !== 'string' || r.key === ''
      || typeof r.conversationId !== 'string' || r.conversationId === ''
      || typeof r.agentId !== 'string' || r.agentId === ''
      || typeof r.channel !== 'string' || r.channel === '') continue;
    out.push({
      key: r.key,
      conversationId: r.conversationId,
      agentId: r.agentId,
      channel: r.channel,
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
      receptionAgentId: typeof c.receptionAgentId === 'string' ? c.receptionAgentId : '',
      ...(c.userIsolation === true ? { userIsolation: true } : {}),
    });
  }
  return out;
}

/** RPC 回执按记录读（call<T> 的 T 由调用方声明；此处以 unknown 收再窄化） */
function recordOf(v: unknown): Record<string, unknown> {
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

/** 等人 = working ∧ blockers 非空（与 ac-ticket-core isWaiting 同义） */
export function isWaiting(t: WireTicket): boolean {
  return t.status === 'working' && t.blockers.length > 0;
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

/** 等人置顶，其余新→旧（与宿主 forScope 同序——面板与判定输入读同一秩序） */
export function sortTickets(list: readonly WireTicket[]): WireTicket[] {
  return [...list].sort((a, b) => Number(isWaiting(b)) - Number(isWaiting(a)) || b.createdAt - a.createdAt);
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

/** 分桶：等人（working ∧ blockers）> working > recoverable > 其余收束（done / cancelled / observed） */
export function bucketOf(t: WireTicket): TicketBucket {
  if (isWaiting(t)) return 'waiting';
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

/** 树根 = 前台（通道；userIsolation 时每 channel:openid 一棵） */
export interface ReceptionRoot {
  /** 前台键（= reception.key 或 scope 合成键） */
  key: string;
  channel: string;
  openid?: string;
  /** 根名：通道 id（隔离态带 openid 尾） */
  label: string;
  adapter?: string;
  /** 通道在运行（索引面在场） */
  running: boolean;
  /** 判定会话（第一叶；scope 有票但无判定会话索引时缺席——只画票） */
  reception?: WireReception;
  tickets: WireTicket[];
  buckets: Array<{ bucket: TicketBucket; tickets: WireTicket[] }>;
  waiting: number;
}

/** 树 = 根清单（reception[] 的每个判定会话都是一棵根——无票的通道也画根 + 判定会话叶） */
export type ReceptionTree = ReceptionRoot[];

function scopeKeyOf(channel: string, openid: string | undefined): string {
  return openid === undefined ? channel : channel + ':' + openid;
}

/**
 * 前台树：根 = reception[] 索引项（按 key 序）∪ 票面 scope 合成根（索引缺席的
 * 通道——账在、通道索引未到）；票按 scope 挂根（隔离根优先：channel:openid 命中
 * 即归它，否则归共享根 channel）；每根内分桶（桶序 BUCKET_ORDER，桶内
 * sortTickets——等人置顶新→旧）。
 */
export function buildReceptionTree(snap: TicketsSnapshot): ReceptionTree {
  const roots = new Map<string, ReceptionRoot>();
  for (const r of snap.reception) {
    const root: ReceptionRoot = {
      key: r.key, channel: r.channel, ...(r.openid !== undefined ? { openid: r.openid } : {}),
      label: r.openid !== undefined ? r.channel + ' · ' + openidTail(r.openid) : r.channel,
      running: false, reception: r, tickets: [], buckets: [], waiting: 0,
    };
    roots.set(r.key, root);
  }
  for (const c of snap.channels) {
    // 通道适配器 / 运行态挂到该通道的全部根（共享根 + 隔离根）；运营者前台根名不写通道 id
    for (const root of roots.values()) {
      if (root.channel !== c.id) continue;
      root.adapter = c.adapter;
      root.running = c.running;
      if (c.adapter === WEBUI_ADAPTER) root.label = '运营者前台' + (root.openid !== undefined ? ' · ' + openidTail(root.openid) : '');
    }
  }
  for (const t of snap.tickets) {
    const isolatedKey = scopeKeyOf(t.scope.channel, t.scope.openid);
    const key = roots.has(isolatedKey) ? isolatedKey : t.scope.channel;
    let root = roots.get(key);
    if (root === undefined) {
      root = {
        key, channel: t.scope.channel, tickets: [], buckets: [], waiting: 0,
        label: key === isolatedKey ? t.scope.channel + ' · ' + openidTail(t.scope.openid) : t.scope.channel,
        running: false,
      };
      roots.set(key, root);
    }
    root.tickets.push(t);
    if (isWaiting(t)) root.waiting += 1;
  }
  // 运营者前台置顶（运营者自己的入口），其余按通道序
  const webui = webuiChannelIdOf(snap);
  const ordered = [...roots.values()].sort((a, b) => Number(b.channel === webui) - Number(a.channel === webui) || a.channel.localeCompare(b.channel) || a.key.localeCompare(b.key));
  for (const root of ordered) {
    for (const bucket of BUCKET_ORDER) {
      const tickets = sortTickets(root.tickets.filter((t) => bucketOf(t) === bucket));
      if (tickets.length > 0) root.buckets.push({ bucket, tickets });
    }
  }
  return ordered;
}

/** 钻取条目（= 一个派活会话；同会话多轮去重后取最近一轮的结局） */
export interface DrillItem {
  conversationId: string;
  agentId?: string;
  outcome?: DispatchOutcome;
  round: number;
}

/** 钻取目标：单派活 → 直接打开该会话；多派活 → 浮层列会话；零派活 → null（叶不可钻） */
export type DrillTarget =
  | { kind: 'single'; conversationId: string; agentId?: string }
  | { kind: 'multi'; items: DrillItem[] };

/** 可钻的派活（同会话多轮去重——按会话取最近一条派活的结局 / 轮次） */
export function dispatchesOf(t: WireTicket): DrillItem[] {
  const byConv = new Map<string, DrillItem>();
  for (const d of t.dispatches) {
    const prev = byConv.get(d.conversationId);
    if (prev === undefined || d.round >= prev.round) {
      byConv.set(d.conversationId, { conversationId: d.conversationId, ...(d.agentId !== undefined ? { agentId: d.agentId } : {}), ...(d.outcome !== undefined ? { outcome: d.outcome } : {}), round: d.round });
    }
  }
  return [...byConv.values()];
}

export function drillTargetOf(t: WireTicket): DrillTarget | null {
  const items = dispatchesOf(t);
  if (items.length === 0) return null;
  if (items.length === 1) {
    const it = items[0]!;
    return { kind: 'single', conversationId: it.conversationId, ...(it.agentId !== undefined ? { agentId: it.agentId } : {}) };
  }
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
