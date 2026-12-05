// ============================================================
// ac-client-ui-tickets/client/ticketsApi.ts —— 任务账 RPC 前端契约
//
// B5（cr-1605）读面与控面，与 ac-inbound-row 的注册面一一对应
// （superagent-tickets-plan §3.7 / §9）：
//   {action:'list', channel?, openid?, thread?, limit?}
//     → {disabled, tickets, omitted}
//   {action:'stop'|'retry', ticketId}
//     → {ok, revoked?} / {ok:false, error}
//
// 票面 = ac-ticket-core Ticket 的 JSON（读面整票回传）；本文件只取展示与
// 控面需要的字段，多余字段原样留存不解释。RPC 失败 → null（面板按不可用
// 空态降级——前端行与后端行双向可摘除，不抛错）。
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

/** 读面快照；disabled = 通道配置关掉了任务账（§3.7 开关） */
export interface TicketsSnapshot {
  disabled: boolean;
  tickets: WireTicket[];
  /** 超出单次上限省略的任务数 */
  omitted: number;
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

/** RPC 回执按记录读（call<T> 的 T 由调用方声明；此处以 unknown 收再窄化） */
function recordOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? v as Record<string, unknown> : {};
}

/** 拉取本 scope 的票（scope 过滤由宿主 read 面承接；本面板缺省取全量） */
export async function fetchTickets(
  rpc: Pick<RpcClientFace, 'call'>,
  params: { channel?: string; openid?: string; thread?: string; limit?: number } = {},
): Promise<TicketsSnapshot | null> {
  try {
    const r = recordOf(await rpc.call<unknown>('inbound/tickets', { action: 'list', ...params }));
    if (r.disabled === true) return { disabled: true, tickets: [], omitted: 0 };
    const omitted = typeof r.omitted === 'number' && r.omitted > 0 ? Math.floor(r.omitted) : 0;
    return { disabled: false, tickets: asTickets(r.tickets), omitted };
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

/** 票面出现过的通道（过滤器选项；升序） */
export function channelsOf(list: readonly WireTicket[]): string[] {
  return [...new Set(list.map((t) => t.scope.channel))].sort((a, b) => a.localeCompare(b));
}

/** 远程用户 id 尾部（展示用——完整值只进 title） */
export function openidTail(openid: string, chars = 8): string {
  return openid.length <= chars ? openid : '…' + openid.slice(-chars);
}

/** 可撤回：进行中 / 仅登记（已收束或已撤回的票无可撤对象） */
export function canStop(t: WireTicket): boolean {
  return t.status === 'observed' || t.status === 'working';
}

/** 可重试：recoverable / done（宿主侧同判据，其余返回错误） */
export function canRetry(t: WireTicket): boolean {
  return t.status === 'recoverable' || t.status === 'done';
}

/** 派活结局词（面板一行摘要用） */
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
