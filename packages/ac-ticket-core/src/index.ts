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
//       settle（投递失败 / 超时 / 通道停用）
//       cancel（人撤回）
//     cr-1602 线程键（B6）：票诞生即继承来源消息的 thread，byThread 找所属票（结构化直通）；
//     cr-1603 看护（B4）：派活 usage 随结算落条目（ticketUsage 跨轮累计 = 预算面）、
//       interventions[] append-only（recordIntervention 三级阶梯）、boundRun / inFlightDispatches
//       （帧面归属与停滞扫候选）；cr-1601 seenOrigin（强度 Gate 幂等）。
//     三路结局（收束帧 / 显式 settle / 取消）全部经同一结算单点落五态；丢帧的收束由行侧对账
//     按帧同形重放进 onRunSettled（cr-1622——本库不读账本）；
//     forScope 出判定输入投影，chainPending 派生派活序（I14）。
// 装配行、持久化（meta/inbound-tickets.json）、开关与 inbound/tickets RPC
// 在 ac-inbound-row（B1 起）。
// cr-1970 2026-12-23 通用任务账第一步：同一张表装 Agent 自己派的活（ac-shell-subagent 装配，
// scope = {channel:'agent', openid:<leadId>}——账不解语义）；Ticket 加可选 parent（lineage：
// 来处是 inbound 票还是另一张 agent 票）与 updates[]（执行会话中途登记型 submit 的时间线，
// appendUpdate 写）——两键缺席即省略，inbound 行不写、存量盘面零迁移。
// cr-1973 2026-12-23：parent.kind 词 'inbound' 退役为 'external'（上游票不在本账——可能是 inbound 票 /
// 他 Agent 票 / 已裁剪票，本账不校验其存在故不谎称来源）；盘面存量 'inbound' 宽进映射（parseTicket）。
// cr-1976 2026-12-24 通用任务账第二批 B：parseTicket / TICKET_STATUSES 导出——宿主侧 lead 票读面
//（ac-host-rows agent-tickets）盘直读经同一解析，不重写第二份。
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
 * run 收束词（cr-1616 全链同一词表：循环结果 / 账本 run-end 行 / 收束帧 / 本账
 * 同拼写，契约见 docs/design/session/run-finish-vocabulary.md）。纯库零依赖，字面量与
 * ac-ledger-core RunFinish 并存，由用例对拍。只陈述循环为何停下：架构档 §4.2 #4
 * 的结局口径是它的函数（outcomeOf）——ok ⇔ completed，其余四词一律 failed。
 */
export type RunFinish = 'completed' | 'max-steps' | 'veto' | 'error' | 'interrupted';

/** 收束词全集（行侧归一帧词 / 对账回读词共用） */
export const RUN_FINISH_WORDS: ReadonlySet<string> = new Set<RunFinish>(['completed', 'max-steps', 'veto', 'error', 'interrupted']);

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
  /** run 收束时的用量（帧 usage / 对账回读；cr-1603）——预算看护的累计面 */
  usage?: TicketUsage;
}

/** 等人事实：派活所在会话上未关闭的 interaction（cr-1613：等人是会话的待办事实，run 收束不出账；不参与结算，只投影置顶） */
export interface TicketBlocker {
  readonly interactionId: string;
  /** 归属的派活（按 key = conversationId 查「该会话最近的派活」） */
  readonly requestId: string;
}

/**
 * 派活用量（cr-1603 2026-12-05 B4 预算看护）：会话账本 run-end 行 usage（LoopRunUsage）的累加轨
 * 投影——收束时落条目，票的累计 = 各派活之和（跨轮累计，计划档 §3.5 预算判据）。
 */
export interface TicketUsage {
  /** 全部步 prompt 之和 */
  promptAccumulated: number;
  /** 补全输出 token（累加） */
  completion: number;
  /** 全部步 total 之和；缺席时累计按 promptAccumulated + completion 计 */
  totalAccumulated?: number;
  /** ReAct 步数 */
  steps: number;
}

/** 看护检测种类（计划档 §3.5）：循环（tool/result 帧）/ 停滞（定时扫）/ 预算（收束对账） */
export type CustodyKind = 'loop' | 'stall' | 'budget';

/** 介入三级（计划档 §3.5）：nudge 执行会话 → escalate 判定会话 → stop（级别词沿用账面历史；cr-1612 起三级只通知不撤回） */
export type CustodyLevel = 'nudge' | 'escalate' | 'stop';

/**
 * 介入记录（append-only，按 ticketId 键——计划档 §3.5）：level 由本轮此前介入次数派生
 * （阶梯按轮计——续投开新轮即重置，判定者决定续投 = 新一轮尝试从 nudge 起）。
 */
export interface TicketIntervention {
  readonly level: CustodyLevel;
  readonly kind: CustodyKind;
  /** 介入时的票面轮次 */
  readonly round: number;
  readonly at: number;
  /** 事实摘要（重复的错误 / 停顿时长 / 累计用量） */
  readonly detail: string;
}

/** 票的来处（cr-1970 lineage）：另一张 agent 票（子开孙），或 external——上游票不在本账（判定派活带来的
 *  inbound 票 / 他 Agent 的票 / 已裁剪票；本账不读别账、不校验其存在，故用中性词——cr-1973） */
export interface TicketParent {
  readonly ticketId: string;
  readonly kind: 'external' | 'agent';
}

/** 更新种类（cr-1970）：note 进展 / milestone 阶段产出（带 artifacts）/ blocked 受阻 */
export type TicketUpdateKind = 'note' | 'milestone' | 'blocked';

/**
 * 票面更新（cr-1970 2026-12-23 通用任务账第一步）：执行会话**中途**的登记型 submit 写成
 * 一条时间线（appendUpdate；上限 TICKET_UPDATES_CAP，到顶丢最旧 note——milestone / blocked
 * 不丢）。from = 写它的派活会话键；artifacts = 产出物坐标。inbound 行不写本字段。
 */
export interface TicketUpdate {
  readonly at: number;
  readonly from: string;
  readonly kind: TicketUpdateKind;
  readonly summary: string;
  readonly artifacts?: string[];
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
  /** 未关闭的 interaction（按会话归「该会话最近的派活」，cr-1613；只投影置顶，不参与结算） */
  blockers: TicketBlocker[];
  /** 看护介入记录（cr-1603 B4）：append-only，只经 recordIntervention 写 */
  interventions: TicketIntervention[];
  /**
   * 线程键（cr-1602 B6 结构化直通，架构档 G3）：触发它的入站消息带来的平台结构化关联键
   * （话题 / PR / issue…，不透明）。票诞生即继承（续投补缺、不覆写）；同键后续消息命中本票
   * 即直通续投、不经判定（行侧 byThread）。
   */
  thread?: string;
  /** 来处（cr-1970）：铸新即定、续投只补缺；inbound 行不写 */
  parent?: TicketParent;
  /** 时间线（cr-1970）：登记型 submit 中途写票；缺席 = 从未更新 */
  updates?: TicketUpdate[];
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
  /** 来源入站消息的线程键：铸新即继承；续投只在票面缺键时补（不覆写） */
  thread?: string;
  /** 来处（cr-1970）：铸新即定；续投只在票面缺键时补（不覆写） */
  parent?: TicketParent;
}

/** observe 入参（inbound 强度 Gate：inferred 触发——无 run 的事实，只登记） */
export interface ObserveInput {
  scope: TicketScope;
  /** 所见事实的一句话描述 */
  decision: string;
  origin?: string;
  thread?: string;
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
  /** 帧 usage（run-end 行计量，cr-1603）；缺席 / 形状不对 = 不计 */
  usage?: TicketUsage;
}

/** 结算产物：行据此投结束通知（判定会话一封信：ticketId + 结局）或告警 */
export interface DispatchSettled {
  ticketId: string;
  requestId: string;
  outcome: DispatchOutcome;
  /** run 收束词；显式 settle / 取消无 */
  finish?: RunFinish;
  /** 显式 settle 的原因（投递失败 / 超时 / 通道停用…）；帧结算 / 取消无——结束通知写明失败原因的数据源 */
  reason?: string;
  /** 结算后的票面状态 */
  status: TicketStatus;
}

/** interaction 开 / 关（durable-interaction/opened · closed 的分流） */
export interface InteractionEvent {
  /** opened = 记 blocker；closed = 出账 */
  phase: 'opened' | 'closed';
  interactionId: string;
  /** DurableInteraction.key（= conversationId）——开时按它找「该会话最近的派活」；关时按 interactionId 出账，可省 */
  key?: string;
}

/** 判定输入的单派活行：会话键末 8 位 · 状态 · 轮次 */
export interface DispatchLine {
  conversation: string;
  state: DispatchOutcome | 'in-flight';
  round: number;
}

/** 判定输入投影（计划档 §3.4）：decision 不截断、等人置顶、chainPending 标注 */
export interface TicketProjection {
  ticketId: string;
  /** 来源通道（cr-1899 全局判定会话：投影全量，票行带通道标签） */
  channel: string;
  status: TicketStatus;
  round: number;
  decision: string;
  /** 等人 = working ∧ blockers 非空 */
  waiting: boolean;
  /** 同票有在飞且已绑 run 的派活——续投到该会话将排在其后（「不可续投」） */
  chainPending: boolean;
  /** 线程键在场才投影（判定者据它把同线程的消息归到本票） */
  thread?: string;
  /** 看护介入总次数（cr-1603；>0 即票曾被看护盯上——判定者据它决定是否续投） */
  interventions: number;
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

/** 票面五态词表（cr-1976 导出：宿主读面 tasks/list 的 status 入参按它校验——词表单源，读面不抄第二份） */
export const TICKET_STATUSES: readonly TicketStatus[] = ['observed', 'working', 'recoverable', 'done', 'cancelled'];

/** 在飞 / 等人票（<active_tickets> 候选集）：working / recoverable，或收束后仍等人（blockers 非空——等人是会话的待办事实，run 收束不出账）。壳 TicketStore.active() 与宿主读面同一份（cr-1976 并源） */
export function isTicketActive(t: Ticket): boolean {
  return t.status !== 'cancelled' && (t.status === 'working' || t.status === 'recoverable' || t.blockers.length > 0);
}
const TICKET_STATUS_SET = new Set<string>(TICKET_STATUSES);
const OUTCOME_SET = new Set<string>(['ok', 'failed', 'cancelled']);
/** 介入级别的高低序（recordIntervention 的 floor 抬升用） */
const LEVEL_RANK: Record<CustodyLevel, number> = { nudge: 0, escalate: 1, stop: 2 };
const UPDATE_KIND_SET = new Set<string>(['note', 'milestone', 'blocked']);
/** 时间线上限（cr-1970）：到顶先丢最旧 note；milestone / blocked 不丢（全是阶段产出时允许超限——不丢事实） */
export const TICKET_UPDATES_CAP = 20;

/** 结局口径（架构档 §4.2 #4）：ok ⇔ 自然收束（completed）；其余四词一律 failed */
function outcomeOf(finish: RunFinish): DispatchOutcome {
  return finish === 'completed' ? 'ok' : 'failed';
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
    interventions: ticket.interventions.map((i) => ({ ...i })),
    ...(ticket.parent !== undefined ? { parent: { ...ticket.parent } } : {}),
    ...(ticket.updates !== undefined ? { updates: ticket.updates.map(copyUpdate) } : {}),
  };
}

function copyUpdate(u: TicketUpdate): TicketUpdate {
  return { ...u, ...(u.artifacts !== undefined ? { artifacts: [...u.artifacts] } : {}) };
}

export class TicketTable {
  private readonly tickets = new Map<string, Ticket>();
  /** (conversationId, runId) → 派活：收束帧的命中索引——只含在飞且已绑 run 的派活，插入序 = 绑定序 */
  private readonly runIndex = new Map<string, { ticket: Ticket; dispatch: TicketDispatch }>();
  /** 来源 requestId 全集（register / observe 的 origin）——强度 Gate 的幂等判据（cr-1601：bot 消息不登记配对，配对表去重对它失明） */
  private readonly originIndex = new Set<string>();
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
    // 线程键：铸新即继承；续投只补缺不覆写（线程身份在诞生时确立）
    if (input.thread !== undefined && ticket.thread === undefined) ticket.thread = input.thread;
    // 来处（cr-1970）：与线程键同规则——铸新即定、续投只补缺
    if (input.parent !== undefined && ticket.parent === undefined) ticket.parent = { ...input.parent };
    // 轮次：无在飞（observed / 已收束）→ 开新轮；有在飞 → 同轮扇出
    if (!ticket.dispatches.some((d) => this.inFlight(ticket, d))) ticket.round += 1;
    if (decision !== '') ticket.decision = decision;
    if (input.origin !== undefined) {
      this.originIndex.add(input.origin);
      if (!ticket.origin.includes(input.origin)) ticket.origin.push(input.origin);
    }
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
    if (input.origin !== undefined) this.originIndex.add(input.origin);
    const ticket = this.mint(input.scope, input.decision, input.origin, this.now());
    if (input.thread !== undefined) ticket.thread = input.thread;
    return snapshotOf(ticket);
  }

  /**
   * 线程归属（cr-1602 B6 结构化直通）：scope 内带该线程键、且有派活（explicit——有会话可续投）
   * 的最新一张票（同刻取后铸的）。observed 票（只登记、无会话）不算归属；已撤回的照样返回——
   * 调用方据 status 回落判定（register 拒 cancelled 票）。未知 → undefined。
   */
  byThread(thread: string, channel?: string, openid?: string): Ticket | undefined {
    let hit: Ticket | undefined;
    for (const ticket of this.tickets.values()) {
      if (ticket.thread !== thread || ticket.dispatches.length === 0) continue;
      if (channel !== undefined && ticket.scope.channel !== channel) continue;
      if (openid !== undefined && ticket.scope.openid !== openid) continue;
      if (hit === undefined || ticket.createdAt >= hit.createdAt) hit = ticket;
    }
    return hit === undefined ? undefined : snapshotOf(hit);
  }

  /**
   * 来源 requestId 是否已进过账（register / observe 的 origin）——inbound 强度 Gate 据此对
   * bot 消息幂等（cr-1601：它不登记配对，配对表的去重对它失明）。
   */
  seenOrigin(requestId: string): boolean {
    return this.originIndex.has(requestId);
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
   * = 不是本账的 run（或帧迟到于结算 / 取消），返回 null 静默。帧是通知不是
   * 账本（无重放）：丢帧由行侧对账按帧同形重放补（cr-1622），不在这里猜。
   */
  onRunSettled(frame: RunSettledFrame): DispatchSettled | null {
    const hit = this.runIndex.get(runKey(frame.conversationId, frame.runId));
    if (hit === undefined) return null;
    return this.settleDispatch(hit.ticket, hit.dispatch, outcomeOf(frame.finish), frame.finish, undefined, frame.usage);
  }

  /**
   * interaction 开 / 关：开 → 按 key 找「该会话最近的派活」记 blocker（cr-1613：
   * 等人是会话的待办事实——run 收束后等人仍在，提问可由收束后的新 run 发起）；无主
   * （会话无派活 / 票已撤回）→ false 不记。关 → 按 interactionId 出账。不参与结算
   * ——等人只影响投影置顶，不动五态；派活结算不清账（出账只随交互关闭 / 票撤回）。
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
   * 看护介入登记（cr-1603 B4，计划档 §3.5 介入三级）：append-only 落一条，level 由本轮此前介入
   * 次数派生——第 1 次 nudge 执行会话、第 2 次 escalate 判定会话、第 3 次起 stop（cr-1612 起只投升级信，不转移 cancel）；
   * 预算记录恒 escalate 且不占阶梯（cr-1608 起只作观测记录，不派生任何介入动作；去重由调用方按轮判）。
   * floor = 调用方给的下限（cr-1613：排队超时直升判定会话——nudge 对排队中的派活无目标）。
   * 未知票 → null。
   */
  recordIntervention(ticketId: string, kind: CustodyKind, detail: string, floor: CustodyLevel = 'nudge'): TicketIntervention | null {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined) return null;
    const prior = ticket.interventions.filter((i) => i.round === ticket.round && i.kind !== 'budget').length; // 预算不占阶梯
    const derived: CustodyLevel = kind === 'budget' ? 'escalate' : prior === 0 ? 'nudge' : prior === 1 ? 'escalate' : 'stop';
    const level: CustodyLevel = LEVEL_RANK[derived] >= LEVEL_RANK[floor] ? derived : floor;
    const record: TicketIntervention = { level, kind, round: ticket.round, at: this.now(), detail };
    ticket.interventions.push(record);
    return { ...record };
  }

  /**
   * 时间线追加（cr-1970）：append-only 落一条；到顶（TICKET_UPDATES_CAP）先丢最旧的 note，
   * milestone / blocked 不丢（全是阶段产出 / 受阻时允许超限）。未知票 / 已撤回 → undefined。
   */
  appendUpdate(ticketId: string, update: Omit<TicketUpdate, 'at'>): TicketUpdate | undefined {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined || ticket.status === 'cancelled') return undefined;
    ticket.updates ??= [];
    if (ticket.updates.length >= TICKET_UPDATES_CAP) {
      const oldestNote = ticket.updates.findIndex((u) => u.kind === 'note');
      if (oldestNote >= 0) ticket.updates.splice(oldestNote, 1);
    }
    const entry: TicketUpdate = copyUpdate({ at: this.now(), ...update });
    ticket.updates.push(entry);
    return copyUpdate(entry);
  }

  /** 票的累计用量（跨轮：各派活之和，totalAccumulated 缺席按 prompt + completion 计；cr-1603） */
  ticketUsage(ticketId: string): number {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined) return 0;
    let total = 0;
    for (const d of ticket.dispatches) {
      if (d.usage === undefined) continue;
      total += d.usage.totalAccumulated ?? (d.usage.promptAccumulated + d.usage.completion);
    }
    return total;
  }

  /**
   * 按 (conversationId, runId) 找在飞已绑派活（看护的帧面归属：tool/result 帧只带这两个键，
   * cr-1603）；不是本账的 run → undefined。
   */
  boundRun(conversationId: string, runId: string): { ticket: Ticket; dispatch: TicketDispatch } | undefined {
    const hit = this.runIndex.get(runKey(conversationId, runId));
    return hit === undefined ? undefined : { ticket: snapshotOf(hit.ticket), dispatch: { ...hit.dispatch } };
  }

  /**
   * 在飞派活全集（看护相位扫的候选集，cr-1613）：含未绑 run 的（排队判据）与已绑的（相位判据）；
   * 票序 × 派活登记序。 */
  inFlightDispatches(): Array<{ ticket: Ticket; dispatch: TicketDispatch }> {
    const out: Array<{ ticket: Ticket; dispatch: TicketDispatch }> = [];
    for (const ticket of this.tickets.values()) {
      for (const dispatch of ticket.dispatches) {
        if (this.inFlight(ticket, dispatch)) out.push({ ticket: snapshotOf(ticket), dispatch: { ...dispatch } });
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
   * 判定输入投影（计划档 §3.4）：范围过滤（channel / openid / thread 缺席 = 不筛——
   * 判定会话全局一条后判定输入取全量，cr-1899；行带 channel 供标签）；等人置顶，
   * 其余新→旧（按任务数截断时保住最近的任务——铸账序截断会只留最老的；同刻保持
   * 铸账序）；每派活一行（会话键末 8 位 · 状态 · 轮次）；decision 不截断；limit =
   * 按任务数截断，omitted 计省略数。
   */
  forScope(channel?: string, openid?: string, limit?: number, thread?: string): ScopeProjection {
    const matched = [...this.tickets.values()]
      .filter((t) => (channel === undefined || t.scope.channel === channel)
        && (openid === undefined || t.scope.openid === openid)
        && (thread === undefined || t.thread === thread))
      .sort((a, b) => Number(this.isWaiting(b)) - Number(this.isWaiting(a)) || b.createdAt - a.createdAt);
    const shown = limit === undefined ? matched : matched.slice(0, Math.max(limit, 0));
    return {
      tickets: shown.map((t) => ({
        ticketId: t.ticketId,
        channel: t.scope.channel,
        status: t.status,
        round: t.round,
        decision: t.decision,
        waiting: this.isWaiting(t),
        chainPending: this.hasChainPending(t),
        ...(t.thread !== undefined ? { thread: t.thread } : {}),
        interventions: t.interventions.length,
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
      for (const origin of ticket.origin) table.originIndex.add(origin);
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
      interventions: [],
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
   * 等人归属函数（cr-1613）：该会话**最近**的派活——不再要求在飞且已绑 run（等人是会话的
   * 待办事实：run 收束后等人仍在，提问可由收束后的新 run 发起）。票已撤回 / 派活已撤回的
   * 不算（撤回即等人出账）。同会话多候选取后登记的。
   */
  private attribute(key: string): { ticket: Ticket; dispatch: TicketDispatch } | undefined {
    let hit: { ticket: Ticket; dispatch: TicketDispatch } | undefined;
    for (const ticket of this.tickets.values()) {
      if (ticket.status === 'cancelled') continue;
      for (const dispatch of ticket.dispatches) {
        if (dispatch.conversationId !== key || dispatch.outcome === 'cancelled') continue;
        hit = { ticket, dispatch };
      }
    }
    return hit;
  }

  /**
   * 结算单点：派活落结局 → 撤 run 索引 → 票面五态收口；等人不出账（cr-1613）。
   * 三路结局（收束帧〔含行侧对账按帧同形重放〕/ 显式 settle / 取消）全部经此。
   */
  private settleDispatch(
    ticket: Ticket,
    dispatch: TicketDispatch,
    outcome: DispatchOutcome,
    finish?: RunFinish,
    reason?: string,
    usage?: TicketUsage,
  ): DispatchSettled {
    dispatch.outcome = outcome;
    // 词外表不落盘（cr-1616）：落了即 poisoned——下次载入枚举校验抛错，整账按坏文件清空
    const word = finish !== undefined && RUN_FINISH_WORDS.has(finish) ? finish : undefined;
    if (word !== undefined) dispatch.finish = word;
    if (reason !== undefined) dispatch.reason = reason;
    if (usage !== undefined) dispatch.usage = { ...usage };
    // 等人不出账（cr-1613）：run 收束不等于提问已答——blockers 只随交互关闭 / 票撤回清
    if (dispatch.runId !== undefined) this.runIndex.delete(runKey(dispatch.conversationId, dispatch.runId));
    this.settleStatus(ticket, this.now());
    return {
      ticketId: ticket.ticketId,
      requestId: dispatch.requestId,
      outcome,
      ...(word !== undefined ? { finish: word } : {}),
      ...(reason !== undefined ? { reason } : {}),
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

function enumOf<T extends string>(v: unknown, set: ReadonlySet<string>, what: string, id: string): T {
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
  if (d.finish !== undefined) dispatch.finish = enumOf<RunFinish>(d.finish, RUN_FINISH_WORDS, '未知 finish', id);
  if (d.outcome !== undefined) dispatch.outcome = enumOf<DispatchOutcome>(d.outcome, OUTCOME_SET, '未知 outcome', id);
  const reason = str(d.reason);
  if (reason !== undefined) dispatch.reason = reason;
  if (d.usage !== undefined) dispatch.usage = parseUsage(d.usage, id);
  return dispatch;
}

/** run-end 行 usage（LoopRunUsage 累加轨）→ 票面投影；形状不对（非对象 / 计数非有限数）→ undefined（不计，不猜） */
export function usageOf(raw: unknown): TicketUsage | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!num(u.promptAccumulated) || !num(u.completion) || !num(u.steps)) return undefined;
  return {
    promptAccumulated: u.promptAccumulated,
    completion: u.completion,
    ...(num(u.totalAccumulated) ? { totalAccumulated: u.totalAccumulated } : {}),
    steps: u.steps,
  };
}

function parseUsage(raw: unknown, id: string): TicketUsage {
  if (raw === null || typeof raw !== 'object') bad('usage 非对象', id);
  const u = usageOf(raw);
  if (u === undefined) bad('usage 形状不对', id);
  return u!;
}

function parseIntervention(raw: unknown, id: string): TicketIntervention {
  const i = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : bad('介入记录非对象', id);
  if (i.level !== 'nudge' && i.level !== 'escalate' && i.level !== 'stop') bad('未知介入级别 ' + String(i.level), id);
  if (i.kind !== 'loop' && i.kind !== 'stall' && i.kind !== 'budget') bad('未知介入种类 ' + String(i.kind), id);
  return {
    level: i.level,
    kind: i.kind,
    round: typeof i.round === 'number' ? i.round : bad('介入记录缺 round', id),
    at: typeof i.at === 'number' ? i.at : bad('介入记录缺 at', id),
    detail: str(i.detail) ?? bad('介入记录缺 detail', id),
  };
}

function parseUpdate(raw: unknown, id: string): TicketUpdate {
  const u = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : bad('时间线条目非对象', id);
  const artifacts = u.artifacts === undefined ? undefined : strArray(u.artifacts, 'artifacts 非字符串数组', id);
  return {
    at: typeof u.at === 'number' ? u.at : bad('时间线条目缺 at', id),
    from: str(u.from) ?? bad('时间线条目缺 from', id),
    kind: enumOf<TicketUpdateKind>(u.kind, UPDATE_KIND_SET, '未知更新种类', id),
    summary: str(u.summary) ?? bad('时间线条目缺 summary', id),
    ...(artifacts !== undefined ? { artifacts } : {}),
  };
}

function parseBlocker(raw: unknown, id: string): TicketBlocker {
  const b = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : bad('blocker 非对象', id);
  return {
    interactionId: str(b.interactionId) ?? bad('blocker 缺 interactionId', id),
    requestId: str(b.requestId) ?? bad('blocker 缺 requestId', id),
  };
}

/**
 * 单票解析（cr-1976 导出：宿主侧 lead 票读面经本函数盘直读——与 TicketTable.fromJSON 同一解析，
 * 读面不重写第二份）。now 只用于 createdAt 缺失的补值；坏形状抛错（fail-loud）。
 */
export function parseTicket(raw: unknown, now: number): Ticket {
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
    // cr-1603：介入记录可选（存量盘面无此键 = 从未介入）
    interventions: Array.isArray(r.interventions) ? r.interventions.map((i) => parseIntervention(i, id)) : [],
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
  };
  if (typeof r.endedAt === 'number') ticket.endedAt = r.endedAt;
  // cr-1602：线程键可选（存量盘面无此键）
  const thread = str(r.thread);
  if (thread !== undefined) ticket.thread = thread;
  // cr-1970：来处与时间线可选（inbound 行存量盘面无此键）
  if (r.parent !== undefined) {
    const p = typeof r.parent === 'object' && r.parent !== null ? (r.parent as Record<string, unknown>) : undefined;
    // cr-1973：'inbound' 是 cr-1970 落的旧词——宽进映射到 external（存量票不因改名变坏文件）
    const parentKind = p?.kind === 'external' || p?.kind === 'agent' ? p.kind : p?.kind === 'inbound' ? 'external' : undefined;
    const parentId = p !== undefined ? str(p.ticketId) : undefined;
    if (parentId === undefined || parentKind === undefined) bad('parent 形状不对', id);
    ticket.parent = { ticketId: parentId, kind: parentKind };
  }
  // 在场须是数组（与 parent 同严：坏形状 fail-loud，不静默丢弃——验收跟进 L2）
  if (r.updates !== undefined) ticket.updates = (Array.isArray(r.updates) ? r.updates : bad('updates 非数组', id)).map((u) => parseUpdate(u, id));
  return ticket;
}
