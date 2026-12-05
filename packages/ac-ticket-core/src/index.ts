// ============================================================
// ac-ticket-core —— 任务账纯库（零 cordis 依赖）
//
// cr-1598 2026-12-05 任务账 B0（设计：docs/design/platform/
// superagent-architecture.md §4.1 Ticket 形状 / §4.2 账怎么管，实现规格
// superagent-tickets-plan.md §三）：reception 的第二本账——配对表管消息，
// 任务账管任务。任务有自己的身份（ticketId）与生命周期，跨消息 / 跨会话 /
// 跨轮次之后仍被当作一件事；摘掉本账，IM 链路分毫不变（P8）。
// 纯库——不含任何 cordis / IO，机制状态恒在宿主，本库只出 toJSON / fromJSON：
//   · Ticket —— 一件事：scope（通道 + 用户，不透明字符串）/ 五态 / 轮次 /
//     decision（判定摘要）/ dispatches[]（边是派活不是会话）/ blockers[]
//   · TicketTable —— 状态唯一写入口 = 事件表（计划档 §3.1）：
//       register（铸新 / 续投）· observe（inferred 触发）    显式写
//       onRunStarted · onRunSettled · onInteraction          帧与交互分流
//       reconcile（回读补结局）· settle（投递失败 / 看护）
//       cancel（人撤回）
//     四路结局（收束帧 / 显式 settle / 对账 / 取消）全部经同一结算单点落五态；
//     forScope 出判定输入投影，chainPending 派生派活序（I14）。
// 装配行、持久化（meta/inbound-tickets.json）、开关与 inbound/tickets RPC
// 在 ac-inbound-row（B1 起）。
// ============================================================

import { randomUUID } from 'node:crypto';

// ============================================================
// 实体（架构档 §4.1 Ticket 形状）
// ============================================================

/** 任务范围：通道 + 远程用户。不透明字符串——任务账不解其语义，只做相等比较与投影过滤 */
export interface TicketScope {
  readonly channel: string;
  readonly openid: string;
}

/**
 * 票面五态。cancelled 是存储态（人撤回即终态，不复活）；其余四态全部由
 * 派活事实派生（TicketTable 结算单点）：
 *   observed    只登记、未升 explicit（无派活）
 *   working     有在飞派活
 *   recoverable 无在飞，本轮有 failed
 *   done        无在飞，本轮全部 ok
 */
export type TicketStatus = 'observed' | 'working' | 'recoverable' | 'done' | 'cancelled';

/**
 * 派活结局（架构档 §4.2 #4）：ok ⇔ run 自然收束；interrupted / error 与
 * 显式 settle（投递失败 / 超时 / 通道停用）记 failed；cancelled 是人撤回，
 * 与 failed 分列——被撤回不算办砸。
 */
export type DispatchOutcome = 'ok' | 'failed' | 'cancelled';

/**
 * run 收束词——帧 run/settled 的 finish 词表（ac-wire-format
 * ledger-projection finishOf：账本 run-end 行 completed → 帧 stop）。
 * 架构档 §4.2 #4「ok ⇔ finish = stop」在本词表上成立。loop 侧的 max-steps /
 * veto 到不了本账：ac-shell-conversation 落账时已把它们折进 ok / completed
 * （settle 前的 finish 归一），故本账看到的步数耗尽 / 拦截收束与自然收束
 * 同形，记 ok。
 */
export type RunFinish = 'stop' | 'interrupted' | 'error';

/** 会话账本 run-end 行的 finish 词表（ac-ledger writer.runEnd / settle）——reconcile 回读面 */
export type RunEndFinish = 'completed' | 'interrupted' | 'error';

/**
 * 派活 = 票 → 会话的边（两层 N:M：成员关系从 dispatches[] 派生；收束帧只带
 * (conversationId, runId)，归属靠条目上的 runId 反查）。
 */
export interface TicketDispatch {
  /** 配对表主键（dispatch 的 requestId——两账唯一关联键） */
  readonly requestId: string;
  readonly conversationId: string;
  /** 投递方式（queue / steer…）——账不解其语义，原样留存供诊断 */
  readonly delivery: string;
  /** 所属轮次（= 登记时的票面 round） */
  readonly round: number;
  /** run-started 帧绑定后填入；未起 / 帧未到 = 缺席 */
  runId?: string;
  /** run 收束词（帧 / 对账回读）；显式 settle 与取消无 */
  finish?: RunFinish;
  /** 缺席 = 在飞 */
  outcome?: DispatchOutcome;
  /** 显式 settle 的原因（投递失败 / 超时 / 通道停用…）——帧结算无 */
  reason?: string;
}

/** 等人事实：在飞派活上未关闭的 interaction（不参与结算，只投影置顶） */
export interface TicketBlocker {
  readonly interactionId: string;
  /** 归属的派活（按 key = conversationId 查「在飞且已绑 run」的派活） */
  readonly requestId: string;
}

export interface Ticket {
  /** 任务账铸造 */
  readonly ticketId: string;
  readonly scope: TicketScope;
  status: TicketStatus;
  /** 轮次：铸新 1 / observed 票 0（尚未派活）；无在飞时续投 +1，有在飞续投同轮扇出 */
  round: number;
  /** 触发 / 续投它的来源 requestId（入站消息 / 事件）——只增、去重 */
  origin: string[];
  /** 判定摘要（兼一句话任务描述——判定者理解「这件事是什么」的唯一线索）；续投带则覆写 */
  decision: string;
  dispatches: TicketDispatch[];
  /** 在飞派活上未关闭的 interaction */
  blockers: TicketBlocker[];
  readonly createdAt: number;
  /** 离开在飞（done / recoverable / cancelled）的时刻——保留策略的裁剪锚；续投开新轮清空 */
  endedAt?: number;
}

// ============================================================
// 入参与帧（行侧分流面——纯数据，账不解帧的其余字段）
// ============================================================

/** register 入参（dispatch 行内执行体——三闸之后调用；三闸拒不登记） */
export interface RegisterInput {
  /** 所属票；缺省 = 铸新，带而未知（已裁剪 / 编造）亦按铸新——宁可多开，不可错并 */
  ticketId?: string;
  scope: TicketScope;
  /** 本次派活的 requestId（配对表主键；全账唯一，重复 fail-loud） */
  requestId: string;
  conversationId: string;
  delivery: string;
  /** 判定摘要：铸新必给；续投可省（沿用票面），给则覆写 */
  decision?: string;
  /** 触发 / 续投它的来源 requestId（入站消息 / 事件） */
  origin?: string;
}

/** observe 入参（inbound 强度 Gate：inferred 触发——无 run 的事实，只登记） */
export interface ObserveInput {
  scope: TicketScope;
  /** 所见事实的一句话描述 */
  decision: string;
  origin?: string;
}

/** run-started 帧（runMeta.ticketId 在场才分流到本账）：填派活 runId、建索引 */
export interface RunStartedFrame {
  conversationId: string;
  runId: string;
  /** runMeta.ticketId */
  ticketId: string;
  /** runMeta.inboundRequestId——在场即按它精确命中派活 */
  requestId?: string;
}

/** run/settled 帧：索引命中才结算（未命中 = 不是本账的 run） */
export interface RunSettledFrame {
  conversationId: string;
  runId: string;
  finish: RunFinish;
}

/** 结算产物：行据此投结束通知（判定会话一封信：ticketId + 结局）或告警 */
export interface DispatchSettled {
  ticketId: string;
  requestId: string;
  outcome: DispatchOutcome;
  /** run 收束词；显式 settle / 取消无 */
  finish?: RunFinish;
  /** 结算后的票面状态 */
  status: TicketStatus;
}

/** interaction 开 / 关（durable-interaction/opened · closed 的分流） */
export interface InteractionEvent {
  /** opened = 记 blocker；closed = 出账 */
  phase: 'opened' | 'closed';
  interactionId: string;
  /** DurableInteraction.key（= conversationId）——开时按它找「该会话在飞且已绑 run 的派活」；关时按 interactionId 出账，可省 */
  key?: string;
}

/** 会话账本 run-end 行的最小面（reconcile 回读） */
export interface RunEndRow {
  finish: RunEndFinish;
}

/** 回读器：run 仍在飞 / 读不到 → undefined（对账只补已落盘的收束，不猜） */
export type RunEndReader = (conversationId: string, runId: string) => RunEndRow | undefined;

/** 判定输入的单派活行：会话键末 8 位 · 状态 · 轮次 */
export interface DispatchLine {
  conversation: string;
  state: DispatchOutcome | 'in-flight';
  round: number;
}

/** 判定输入投影（计划档 §3.4）：decision 不截断、等人置顶、chainPending 标注 */
export interface TicketProjection {
  ticketId: string;
  status: TicketStatus;
  round: number;
  decision: string;
  /** 等人 = working ∧ blockers 非空 */
  waiting: boolean;
  /** 同票有在飞且已绑 run 的派活——续投到该会话将排在其后（「不可续投」） */
  chainPending: boolean;
  dispatches: DispatchLine[];
}

export interface ScopeProjection {
  tickets: TicketProjection[];
  /** 超出上限省略的任务数 */
  omitted: number;
}

/** register 的语义拒绝（非账内故障）：调用方据此区分「判定者给错了票」与「账坏了」——后者才走 P8 的照投兜底 */
export class TicketRejectedError extends Error {
  readonly reason: 'cancelled' | 'scope-mismatch';
  constructor(reason: 'cancelled' | 'scope-mismatch', message: string) {
    super(message);
    this.name = 'TicketRejectedError';
    this.reason = reason;
  }
}

export interface TicketTableOptions {
  /** 时钟注入（单测定点；行用缺省墙钟） */
  now?: () => number;
  /** ticketId 铸造（单测定点；缺省 UUIDv4） */
  issueId?: () => string;
}

// ============================================================
// TicketTable —— 任务账（状态唯一写入口）
// ============================================================

const TICKET_STATUS_SET = new Set<string>(['observed', 'working', 'recoverable', 'done', 'cancelled']);
const OUTCOME_SET = new Set<string>(['ok', 'failed', 'cancelled']);
const RUN_FINISH_SET = new Set<string>(['stop', 'interrupted', 'error']);

/** 结局口径（架构档 §4.2 #4）：ok ⇔ 自然收束；其余一律 failed */
function outcomeOf(finish: RunFinish): DispatchOutcome {
  return finish === 'stop' ? 'ok' : 'failed';
}

/** run 索引键的分隔符：NUL 不在会话键 / runId 词汇表内（fromCharCode 表达——源码可安全嵌入模板串） */
const RUN_KEY_SEP = String.fromCharCode(0);

function runKey(conversationId: string, runId: string): string {
  return conversationId + RUN_KEY_SEP + runId;
}

function sameScope(a: TicketScope, b: TicketScope): boolean {
  return a.channel === b.channel && a.openid === b.openid;
}

function snapshotOf(ticket: Ticket): Ticket {
  return {
    ...ticket,
    scope: { ...ticket.scope },
    origin: [...ticket.origin],
    dispatches: ticket.dispatches.map((d) => ({ ...d })),
    blockers: ticket.blockers.map((b) => ({ ...b })),
  };
}

export class TicketTable {
  private readonly tickets = new Map<string, Ticket>();
  /** (conversationId, runId) → 派活：收束帧的命中索引——只含在飞且已绑 run 的派活，插入序 = 绑定序 */
  private readonly runIndex = new Map<string, { ticket: Ticket; dispatch: TicketDispatch }>();
  private readonly now: () => number;
  private readonly issueId: () => string;

  constructor(options: TicketTableOptions = {}) {
    this.now = options.now ?? Date.now;
    this.issueId = options.issueId ?? randomUUID;
  }

  /**
   * dispatch 行内登记（计划档 §3.0：铸会话之后、配对登记之前）。不带
   * ticketId = 铸新 + 首派；带则续投：scope 须一致、cancelled 拒、未知按
   * 铸新（宁可多开，不可错并）；observed 即升 explicit（首个派活落地）；
   * done / recoverable 开新轮；有在飞派活时同轮扇出。
   * 语义拒绝抛 TicketRejectedError；主键重复抛 Error（上游 bug 信号）。
   */
  register(input: RegisterInput): Ticket {
    const existing = input.ticketId !== undefined ? this.tickets.get(input.ticketId) : undefined;
    if (existing !== undefined) {
      if (existing.status === 'cancelled') {
        throw new TicketRejectedError('cancelled', '票已撤回，不可续投：' + existing.ticketId);
      }
      if (!sameScope(existing.scope, input.scope)) {
        throw new TicketRejectedError('scope-mismatch', '续投 scope 与票不一致：' + existing.ticketId);
      }
    }
    const decision = input.decision?.trim() ?? '';
    if (existing === undefined && decision === '') throw new Error('铸新票缺判定摘要：' + input.requestId);
    if (this.dispatchOf(input.requestId) !== undefined) throw new Error('派活 requestId 重复：' + input.requestId);

    const at = this.now();
    const ticket = existing ?? this.mint(input.scope, decision, input.origin, at);
    // 轮次：无在飞（observed / 已收束）→ 开新轮；有在飞 → 同轮扇出
    if (!ticket.dispatches.some((d) => this.inFlight(ticket, d))) ticket.round += 1;
    if (decision !== '') ticket.decision = decision;
    if (input.origin !== undefined && !ticket.origin.includes(input.origin)) ticket.origin.push(input.origin);
    ticket.dispatches.push({
      requestId: input.requestId,
      conversationId: input.conversationId,
      delivery: input.delivery,
      round: ticket.round,
    });
    this.settleStatus(ticket, at);
    return snapshotOf(ticket);
  }

  /**
   * inferred 触发登记（inbound 强度 Gate）：铸 observed 票——只登记、不升
   * explicit。不去重（宁可多开，不可错并）；判定随后续投同票即升 explicit。
   */
  observe(input: ObserveInput): Ticket {
    if (input.decision.trim() === '') throw new Error('observe 缺所见描述');
    return snapshotOf(this.mint(input.scope, input.decision, input.origin, this.now()));
  }

  /**
   * run 绑定步（run-started 帧）：票内「在飞未绑 ∧ 会话一致」的派活填
   * runId、建索引；requestId 在场再精确命中。未知票 / 已绑（幂等不覆盖）/
   * 无匹配 → false 不绑（绑定前竞态窗内的外来 run 不带该键即不绑）。
   */
  onRunStarted(frame: RunStartedFrame): boolean {
    const ticket = this.tickets.get(frame.ticketId);
    if (ticket === undefined) return false;
    const dispatch = ticket.dispatches.find((d) =>
      this.inFlight(ticket, d)
      && d.runId === undefined
      && d.conversationId === frame.conversationId
      && (frame.requestId === undefined || d.requestId === frame.requestId));
    if (dispatch === undefined) return false;
    dispatch.runId = frame.runId;
    this.runIndex.set(runKey(frame.conversationId, frame.runId), { ticket, dispatch });
    return true;
  }

  /**
   * run 收束（run/settled 帧）：按 (conversationId, runId) 查索引——未命中
   * = 不是本账的 run（或帧迟到于结算 / 取消），返回 null 静默。帧是通知
   * 不是账本（无重放）：丢帧由 reconcile 补，不在这里猜。
   */
  onRunSettled(frame: RunSettledFrame): DispatchSettled | null {
    const hit = this.runIndex.get(runKey(frame.conversationId, frame.runId));
    if (hit === undefined) return null;
    return this.settleDispatch(hit.ticket, hit.dispatch, outcomeOf(frame.finish), frame.finish);
  }

  /**
   * interaction 开 / 关：开 → 按 key 找「该会话在飞且已绑 run 的派活」记
   * blocker（与配对表转发问题是同一个归属函数）；无主（run 未绑 / 会话
   * 未知）→ false 不记。关 → 按 interactionId 出账。不参与结算——等人只
   * 影响投影置顶，不动五态。
   */
  onInteraction(event: InteractionEvent): boolean {
    if (event.phase === 'closed') {
      let removed = false;
      for (const ticket of this.tickets.values()) {
        const before = ticket.blockers.length;
        ticket.blockers = ticket.blockers.filter((b) => b.interactionId !== event.interactionId);
        if (ticket.blockers.length !== before) removed = true;
      }
      return removed;
    }
    if (event.key === undefined) return false;
    const hit = this.attribute(event.key);
    if (hit === undefined) return false;
    if (!hit.ticket.blockers.some((b) => b.interactionId === event.interactionId)) {
      hit.ticket.blockers.push({ interactionId: event.interactionId, requestId: hit.dispatch.requestId });
    }
    return true;
  }

  /**
   * 对账（启动恢复 / 看护停滞嫌疑）：在飞且已绑 run 的派活逐个回读会话
   * 账本 run-end 行，已收束 → 补结局（与收束帧同一结算单点）。读不到 =
   * 仍在飞，不动——先对账确认仍在飞才介入（架构档 §4.2 #1），否则会 cancel
   * 一个已成功的任务。未绑 run 的派活无从回读，跳过。返回补上的结局。
   */
  reconcile(readEnd: RunEndReader): DispatchSettled[] {
    const out: DispatchSettled[] = [];
    for (const ticket of this.tickets.values()) {
      for (const dispatch of ticket.dispatches) {
        if (dispatch.runId === undefined || !this.inFlight(ticket, dispatch)) continue;
        const row = readEnd(dispatch.conversationId, dispatch.runId);
        if (row === undefined) continue;
        // 账本行词表 → 帧词表（completed → stop）：条目上的 finish 单一词表
        const finish: RunFinish = row.finish === 'completed' ? 'stop' : row.finish;
        out.push(this.settleDispatch(ticket, dispatch, outcomeOf(finish), finish));
      }
    }
    return out;
  }

  /**
   * 显式结算（投递失败 / 看护超时、通道停用）：记 failed + 原因。ok 只能
   * 来自 run 自然收束（结局口径），故本面不收 ok。未知 / 已有结局 → null。
   */
  settle(requestId: string, reason: string): DispatchSettled | null {
    const hit = this.dispatchOf(requestId);
    if (hit === undefined || !this.inFlight(hit.ticket, hit.dispatch)) return null;
    return this.settleDispatch(hit.ticket, hit.dispatch, 'failed', undefined, reason);
  }

  /**
   * steer 并入派活随主收束（cr-1600）：steer 形态没有独立 run（注入活跃 run，永无
   * run-started 帧），配对表以「随主同生共死」级联——本账镜像同一语义：行把配对表
   * cascade 产物的派活 requestId 交来，结局与收束词随主，同一结算单点。未知 / 已有
   * 结局跳过，返回实际结算的条目。
   */
  settleMerged(requestIds: readonly string[], outcome: DispatchOutcome, finish?: RunFinish): DispatchSettled[] {
    const out: DispatchSettled[] = [];
    for (const requestId of requestIds) {
      const hit = this.dispatchOf(requestId);
      if (hit === undefined || !this.inFlight(hit.ticket, hit.dispatch)) continue;
      out.push(this.settleDispatch(hit.ticket, hit.dispatch, outcome, finish));
    }
    return out;
  }

  /**
   * 人撤回（inbound/tickets RPC / 看护）：票 → cancelled（终态，此后
   * register 一律拒），在飞派活落 outcome=cancelled、等人出账。返回待作废
   * 的派活 requestId——行据此查配对表：未起 → removeQueued；已绑 run →
   * 是会话当前 run 才 stop（尽力）。未知票 → null；已撤回再撤 → []（幂等）。
   */
  cancel(ticketId: string): string[] | null {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined) return null;
    const pending = ticket.dispatches.filter((d) => this.inFlight(ticket, d));
    if (ticket.status === 'cancelled') return [];
    ticket.status = 'cancelled';
    for (const dispatch of pending) {
      this.settleDispatch(ticket, dispatch, 'cancelled');
    }
    ticket.blockers = [];
    ticket.endedAt = this.now();
    return pending.map((d) => d.requestId);
  }

  /**
   * 派活序派生（I14）：同票有在飞且已绑 run 的派活 ⇒ true——续投到该会话
   * 将排在其后（判定输入注「不可续投」）。只派生不放行不拦截：有序由
   * conversation 的 queue 保证。未知票 → false。
   */
  chainPending(ticketId: string): boolean {
    const ticket = this.tickets.get(ticketId);
    return ticket !== undefined && this.hasChainPending(ticket);
  }

  /**
   * 判定输入投影（计划档 §3.4）：只给本通道 ∧ 本 openid（userIsolation
   * 时）；等人置顶，其余新→旧（按任务数截断时保住最近的任务——铸账序截断会只留
   * 最老的；同刻保持铸账序）；每派活一行（会话键末 8 位 · 状态 · 轮次）；decision
   * 不截断；limit = 按任务数截断，omitted 计省略数。
   */
  forScope(channel?: string, openid?: string, limit?: number): ScopeProjection {
    const matched = [...this.tickets.values()]
      .filter((t) => (channel === undefined || t.scope.channel === channel)
        && (openid === undefined || t.scope.openid === openid))
      .sort((a, b) => Number(this.isWaiting(b)) - Number(this.isWaiting(a)) || b.createdAt - a.createdAt);
    const shown = limit === undefined ? matched : matched.slice(0, Math.max(limit, 0));
    return {
      tickets: shown.map((t) => ({
        ticketId: t.ticketId,
        status: t.status,
        round: t.round,
        decision: t.decision,
        waiting: this.isWaiting(t),
        chainPending: this.hasChainPending(t),
        dispatches: t.dispatches.map((d) => ({
          conversation: d.conversationId.slice(-8),
          state: d.outcome ?? 'in-flight',
          round: d.round,
        })),
      })),
      omitted: matched.length - shown.length,
    };
  }

  get(ticketId: string): Ticket | undefined {
    const ticket = this.tickets.get(ticketId);
    return ticket === undefined ? undefined : snapshotOf(ticket);
  }

  /** 持久化面（行负责 meta/inbound-tickets.json 的 tmp + rename 原子写） */
  toJSON(): Ticket[] {
    return [...this.tickets.values()].map(snapshotOf);
  }

  /**
   * 载入：坏载荷 fail-loud 抛错——行按「坏文件 = 空表 + 告警」兜底，不阻断
   * 通道行启动。在飞且已绑 run 的派活重建 run 索引：重启窗口内收束的 run
   * 帧已丢，后续帧 / 对账仍要能命中。
   */
  static fromJSON(data: unknown, options: TicketTableOptions = {}): TicketTable {
    if (!Array.isArray(data)) throw new Error('任务账反序列化失败：载荷非数组');
    const table = new TicketTable(options);
    for (const raw of data) {
      const ticket = parseTicket(raw, table.now());
      if (table.tickets.has(ticket.ticketId)) throw new Error('任务账反序列化失败：重复主键 ' + ticket.ticketId);
      table.tickets.set(ticket.ticketId, ticket);
      for (const dispatch of ticket.dispatches) {
        if (dispatch.runId !== undefined && table.inFlight(ticket, dispatch)) {
          table.runIndex.set(runKey(dispatch.conversationId, dispatch.runId), { ticket, dispatch });
        }
      }
    }
    return table;
  }

  /** 铸新票（round 0 = 尚未派活；首个派活落地即升 explicit、进第 1 轮） */
  private mint(scope: TicketScope, decision: string, origin: string | undefined, at: number): Ticket {
    const ticket: Ticket = {
      ticketId: this.issueId(),
      scope: { channel: scope.channel, openid: scope.openid },
      status: 'observed',
      round: 0,
      origin: origin !== undefined ? [origin] : [],
      decision,
      dispatches: [],
      blockers: [],
      createdAt: at,
    };
    this.tickets.set(ticket.ticketId, ticket);
    return ticket;
  }

  /** 在飞派活 = 无 outcome ∧ 票未 cancelled（任务账自持，不查配对表） */
  private inFlight(ticket: Ticket, dispatch: TicketDispatch): boolean {
    return dispatch.outcome === undefined && ticket.status !== 'cancelled';
  }

  private hasChainPending(ticket: Ticket): boolean {
    return ticket.dispatches.some((d) => this.inFlight(ticket, d) && d.runId !== undefined);
  }

  /** 等人 = working ∧ blockers 非空 */
  private isWaiting(ticket: Ticket): boolean {
    return ticket.status === 'working' && ticket.blockers.length > 0;
  }

  /** 按 requestId 找派活（全账唯一——register 把关）；在飞与否由调用方判 */
  private dispatchOf(requestId: string): { ticket: Ticket; dispatch: TicketDispatch } | undefined {
    for (const ticket of this.tickets.values()) {
      const dispatch = ticket.dispatches.find((d) => d.requestId === requestId);
      if (dispatch !== undefined) return { ticket, dispatch };
    }
    return undefined;
  }

  /**
   * 等人归属函数：该会话在飞且已绑 run 的派活。索引只含在飞已绑派活、
   * 插入序 = 绑定序——同会话多候选（上一 run 的收束帧丢失、下一 run 已起）
   * 取最近绑定者：交互属于当前 run。
   */
  private attribute(key: string): { ticket: Ticket; dispatch: TicketDispatch } | undefined {
    let hit: { ticket: Ticket; dispatch: TicketDispatch } | undefined;
    for (const entry of this.runIndex.values()) {
      if (entry.dispatch.conversationId !== key || !this.inFlight(entry.ticket, entry.dispatch)) continue;
      hit = entry;
    }
    return hit;
  }

  /**
   * 结算单点：派活落结局 → 该派活的未关闭 interaction 出账 → 撤 run 索引
   * → 票面五态收口。四路结局（收束帧 / 显式 settle / 对账 / 取消）全部经此。
   */
  private settleDispatch(
    ticket: Ticket,
    dispatch: TicketDispatch,
    outcome: DispatchOutcome,
    finish?: RunFinish,
    reason?: string,
  ): DispatchSettled {
    dispatch.outcome = outcome;
    if (finish !== undefined) dispatch.finish = finish;
    if (reason !== undefined) dispatch.reason = reason;
    ticket.blockers = ticket.blockers.filter((b) => b.requestId !== dispatch.requestId);
    if (dispatch.runId !== undefined) this.runIndex.delete(runKey(dispatch.conversationId, dispatch.runId));
    this.settleStatus(ticket, this.now());
    return {
      ticketId: ticket.ticketId,
      requestId: dispatch.requestId,
      outcome,
      ...(finish !== undefined ? { finish } : {}),
      status: ticket.status,
    };
  }

  /**
   * 五态收口：cancelled 终态不复活；有在飞 → working（续投开新轮即回在飞，
   * 裁剪锚随之清空）；无派活 → observed；本轮有 failed → recoverable，否则
   * done（扇出多派活全 ok 才 done）。离开在飞记 endedAt。
   */
  private settleStatus(ticket: Ticket, at: number): void {
    if (ticket.status === 'cancelled') return;
    if (ticket.dispatches.some((d) => this.inFlight(ticket, d))) {
      ticket.status = 'working';
      delete ticket.endedAt;
      return;
    }
    if (ticket.dispatches.length === 0) {
      ticket.status = 'observed';
      return;
    }
    const failed = ticket.dispatches.some((d) => d.round === ticket.round && d.outcome === 'failed');
    ticket.status = failed ? 'recoverable' : 'done';
    ticket.endedAt = at;
  }
}

// ============================================================
// 反序列化（fail-loud：形状不对即抛，坏文件交行按空表兜底）
// ============================================================

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function bad(what: string, id: string): never {
  throw new Error('任务账反序列化失败：' + what + '（' + id + '）');
}

function strArray(v: unknown, what: string, id: string): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) bad(what, id);
  return v as string[];
}

function enumOf<T extends string>(v: unknown, set: Set<string>, what: string, id: string): T {
  if (typeof v !== 'string' || !set.has(v)) bad(what + ' ' + String(v), id);
  return v as T;
}

function parseDispatch(raw: unknown, id: string): TicketDispatch {
  if (typeof raw !== 'object' || raw === null) bad('派活非对象', id);
  const d = raw as Record<string, unknown>;
  const dispatch: TicketDispatch = {
    requestId: str(d.requestId) ?? bad('派活缺 requestId', id),
    conversationId: str(d.conversationId) ?? bad('派活缺 conversationId', id),
    delivery: str(d.delivery) ?? bad('派活缺 delivery', id),
    round: typeof d.round === 'number' ? d.round : bad('派活缺 round', id),
  };
  const runId = str(d.runId);
  if (runId !== undefined) dispatch.runId = runId;
  if (d.finish !== undefined) dispatch.finish = enumOf<RunFinish>(d.finish, RUN_FINISH_SET, '未知 finish', id);
  if (d.outcome !== undefined) dispatch.outcome = enumOf<DispatchOutcome>(d.outcome, OUTCOME_SET, '未知 outcome', id);
  const reason = str(d.reason);
  if (reason !== undefined) dispatch.reason = reason;
  return dispatch;
}

function parseBlocker(raw: unknown, id: string): TicketBlocker {
  const b = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : bad('blocker 非对象', id);
  return {
    interactionId: str(b.interactionId) ?? bad('blocker 缺 interactionId', id),
    requestId: str(b.requestId) ?? bad('blocker 缺 requestId', id),
  };
}

function parseTicket(raw: unknown, now: number): Ticket {
  if (typeof raw !== 'object' || raw === null) bad('条目非对象', String(raw));
  const r = raw as Record<string, unknown>;
  const id = str(r.ticketId) ?? bad('条目缺 ticketId', String(r.ticketId));
  const scope = typeof r.scope === 'object' && r.scope !== null ? (r.scope as Record<string, unknown>) : undefined;
  const channel = scope === undefined ? undefined : str(scope.channel);
  const openid = scope === undefined ? undefined : str(scope.openid);
  if (channel === undefined || openid === undefined) bad('scope 缺失', id);
  const ticket: Ticket = {
    ticketId: id,
    scope: { channel, openid },
    status: enumOf<TicketStatus>(r.status, TICKET_STATUS_SET, '未知状态', id),
    round: typeof r.round === 'number' ? r.round : bad('缺 round', id),
    origin: strArray(r.origin, 'origin 非字符串数组', id),
    decision: str(r.decision) ?? bad('缺 decision', id),
    dispatches: (Array.isArray(r.dispatches) ? r.dispatches : bad('dispatches 非数组', id))
      .map((d) => parseDispatch(d, id)),
    blockers: (Array.isArray(r.blockers) ? r.blockers : bad('blockers 非数组', id))
      .map((b) => parseBlocker(b, id)),
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
  };
  if (typeof r.endedAt === 'number') ticket.endedAt = r.endedAt;
  return ticket;
}
