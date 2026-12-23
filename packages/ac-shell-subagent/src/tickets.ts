// ============================================================
// tickets.ts —— Agent 自己的任务账（cr-1970 2026-12-23 通用任务账第一步）
//
// 账的逻辑住 ac-ticket-core TicketTable（与 inbound 行同一张纯库——复用不复制）；
// 本模块只做 IO 编排：一票一文件 agents/<leadId>/tickets/<ticketId>.json（tmp + rename
// 原子写；register / 帧绑定 / 结算 / 取消 / 时间线追加后落盘），boot 目录扫描装表
//（坏文件跳过 + 告警——不因一张票坏掉整账）。scope = {channel:'agent', openid:<leadId>}：
// 账不解语义，只是本壳全部票的相等键。inbound 行的票在另一本账（meta/inbound-tickets.json），
// 本账不读它——来处只经 parent.ticketId 引用（lineage）。
// cr-1973 2026-12-23 第二步第一批：对账补结（reconcile——帧是通知不是账本，壳重启窗口丢帧的收束按子会话
// 账本 run-end 事实补，与 inbound 行 cr-1622 同规则）、等人事实接账（onInteraction——durable-interaction
// 开 / 关分流，cr-1613 同形）、lineage 来处词 'inbound' → 'external'（上游票不在本账，不谎称来源）。
// cr-1974 2026-12-23 残余收口：等人超时出账（waitingInteractionIds——票扫按 durable-interaction 现况 close 超龄
// pending，closed 事件走既有订阅出账）。
// cr-1976 2026-12-24 第二批 B：onChange 落盘回调——persist 是全部写方法的单一落盘口，rename 成功后
// 恰一次回调（对账补结 / 等人出账等账面修正同样上报），service 据此 emit tasks/updated；写失败零回调。
// cr-1978 2026-12-24 第二批 A：等人沿链可见——读侧 lineage 派生（childrenOf / descendantsOf / downstreamBlockersOf：
// blocker 只住在等待边所在的票上，祖先视图是投影不复写；active() 置顶扩「下游等人」）；等人对账 reconcileInteractions
//（interactions.jsonl 才是等人的账本、帧是通知：盘上 pending 而票无 blocker 补开、票有 blocker 而记录非 pending 去陈，
// 走 onInteraction 同一入账函数）；停滞判定 stallCandidates / settleStalled（会话级事实判据：在飞 ∧ 无 run-end ∧
// 无 blocker ∧ 无 inbox 恢复标记 ∧ 不在飞 ∧ 票龄下界 ∧ 连续两拍 → 显式 settle failed；判据住本模块、读面经 ports
// 注入、两拍表与通知住 service；ac-ticket-core 零改动）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  RUN_FINISH_WORDS,
  TicketTable,
  isTicketActive,
  usageOf,
  type DispatchSettled,
  type InteractionEvent,
  type RegisterInput,
  type RunFinish,
  type RunSettledFrame,
  type RunStartedFrame,
  type Ticket,
  type TicketBlocker,
  type TicketDispatch,
  type TicketParent,
  type TicketScope,
  type TicketUpdate,
} from 'ac-ticket-core';

/** 票面变更种类（cr-1976 tasks/updated 载荷）：按写方法命名——对账补结的落盘与帧路径同为 settled */
export type TicketChangeKind = 'registered' | 'run-started' | 'settled' | 'interaction' | 'cancelled' | 'update';

/** 票面变更（TicketStore.onChange 载荷；service 补 leadId 后 emit tasks/updated——帧只做触发器） */
export interface TicketChange {
  ticketId: string;
  kind: TicketChangeKind;
}

/** lineage 向下遍历的深度上限（与 spawnChainDepth / leadConversationOf 同 guard 16——防坏数据成环；visited 另兜底） */
const LINEAGE_DEPTH_MAX = 16;
/** 停滞判定的票龄下界（cr-1978，与扫拍同值）：让过 deliver 异步段（register → inboxStore）；续票的新派活没有自己的时刻，该窗口由连续两拍覆盖 */
export const TICKET_STALL_MIN_AGE_MS = 60_000;

/** 下游等人：后代票上的一条 blocker 连同所在票（<active_tickets>「下游等人」与 subagents({ticket}) lineage 的投影单元） */
export type DownstreamBlocker = TicketBlocker & { ticketId: string };

/** 停滞判定的读面（service 按拍注入；任一缺席 = 未知，不判） */
export interface StallPorts {
  /** 会话是否本壳任务（非 → 不判：其余读面都是本壳会话域的） */
  isInProcessTask(conversationId: string): boolean;
  /** 会话是否在飞（conversation.isRunActive，首步之前即准）；undefined = 读面缺席 */
  isRunActive(conversationId: string): boolean | undefined;
  /** inbox 在途标记 (cid, requestId)：true = 恢复面会续跑（串行恢复可能未轮到）；undefined = 读面缺席 / 读失败 */
  inboxMarkedOf(conversationId: string, requestId: string): boolean | undefined;
  /** 账本 run-end 事实（与 reconcile 同读面）；抛错 = 读失败 */
  runEndsOf(conversationId: string): RunEndFact[];
}

/** 停滞候选（连续两拍成立后由 service 调 settleStalled 收口；本面无状态） */
export interface StallCandidate {
  ticket: Ticket;
  dispatch: TicketDispatch;
}

/** lineage 边：t 是 id 的直接子票（parent.kind 'agent' ∧ parent.ticketId === id——子开孙） */
const isChildOf = (t: Ticket, id: string): boolean => t.parent?.kind === 'agent' && t.parent.ticketId === id;

/** 快照上沿 lineage 边向下收集（按层 BFS；深度上限 LINEAGE_DEPTH_MAX + visited 防环——环 / 自指不死循环） */
function descendantsIn(all: readonly Ticket[], ticketId: string): Ticket[] {
  const out: Ticket[] = [];
  const seen = new Set<string>([ticketId]);
  let frontier: string[] = [ticketId];
  for (let depth = 0; depth < LINEAGE_DEPTH_MAX && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const t of all) {
      if (seen.has(t.ticketId) || !frontier.some((id) => isChildOf(t, id))) continue;
      seen.add(t.ticketId);
      out.push(t);
      next.push(t.ticketId);
    }
    frontier = next;
  }
  return out;
}

/** 派活 requestId 词形：'spawn-' + 子会话 uuid（同壳任务一派活一会话；首信 deliver 的 requestId 同值——stop 整票时未起 run 的 removeQueued 以它为队列条目 id） */
export const spawnRequestId = (uuid: string): string => 'spawn-' + uuid;

export class TicketStore {
  private readonly dir: string;
  private readonly scope: TicketScope;
  private readonly warn: (message: string) => void;
  /** 落盘后回调（cr-1976）：全部写方法的单一落盘口是 persist——每次 rename 成功后恰一次；写失败零回调 */
  private readonly onChange: ((change: TicketChange) => void) | undefined;
  private table: TicketTable;

  constructor(dataRoot: string, leadId: string, warn: (message: string) => void, onChange?: (change: TicketChange) => void) {
    this.dir = path.join(dataRoot, 'agents', leadId, 'tickets');
    this.scope = { channel: 'agent', openid: leadId };
    this.warn = warn;
    this.onChange = onChange;
    this.table = this.load();
  }

  get(ticketId: string): Ticket | undefined {
    return this.table.get(ticketId);
  }

  /** 末段命中的票 id（全 id；多义时调用方改报「给全 id」——验收跟进 L3） */
  suffixHits(ref: string): string[] {
    return this.ids().filter((id) => id.endsWith(ref));
  }

  /** 按 id 或末段唯一命中（lead 面只示末 8 位——模型据末段查票不必记全 id）；多义 / 未命中 → undefined */
  resolve(ref: string): Ticket | undefined {
    const exact = this.table.get(ref);
    if (exact !== undefined) return exact;
    const hits = this.suffixHits(ref);
    return hits.length === 1 ? this.table.get(hits[0]!) : undefined;
  }

  ids(): string[] {
    return this.table.toJSON().map((t) => t.ticketId);
  }

  /** 等人中的交互 id 集（全部票 blockers 并集——等人超时扫的候选，cr-1974；cancelled 票 cancel 即清 blockers） */
  waitingInteractionIds(): string[] {
    return [...new Set(this.table.toJSON().flatMap((t) => t.blockers.map((b) => b.interactionId)))];
  }

  /** 派活会话所属的票（最近登记的那张）——续聊投递随信带 ticketId 用 */
  ticketIdOfConversation(conversationId: string): string | undefined {
    let hit: Ticket | undefined;
    for (const t of this.table.toJSON()) {
      if (t.dispatches.some((d) => d.conversationId === conversationId)) hit = t;
    }
    return hit?.ticketId;
  }

  /** 直接子票（lineage 边，子开孙） */
  childrenOf(ticketId: string): Ticket[] {
    return this.table.toJSON().filter((t) => isChildOf(t, ticketId));
  }

  /** 全部后代票（子 → 孙 → …）——lead 票的下游视图，只读派生不改票文件 */
  descendantsOf(ticketId: string): Ticket[] {
    return descendantsIn(this.table.toJSON(), ticketId);
  }

  /** 下游等人 = 各后代票 blockers 的并集（带所在票 id）——等人沿链可见的派生面（cr-1978 A1） */
  downstreamBlockersOf(ticketId: string): DownstreamBlocker[] {
    return this.descendantsOf(ticketId).flatMap((t) => t.blockers.map((b) => ({ ...b, ticketId: t.ticketId })));
  }

  /** 在飞 / 等人票（<active_tickets> 注入的候选集）：working / recoverable，或收束后仍等人（blockers 非空——
   *  cr-1613 等人是会话的待办事实，run 收束不出账；子提问即收束，不计就看不到等人），或下游等人（子孙票上有
   *  blocker——sub-worker 等人的 blocker 落在子票、lead 票自身恒空，cr-1978；cancelled 仍排除）；等人（含下游）置顶、新→旧。
   *  下游计数在一份快照上派生（toJSON 是深拷贝——不为每张票再快照一次） */
  active(): Ticket[] {
    const all = this.table.toJSON();
    const downstream = new Map(all.map((t) => [t.ticketId, descendantsIn(all, t.ticketId).reduce((n, d) => n + d.blockers.length, 0)] as const));
    const waiting = (t: Ticket): boolean => t.blockers.length > 0 || (downstream.get(t.ticketId) ?? 0) > 0;
    return all
      .filter((t) => isTicketActive(t) || (t.status !== 'cancelled' && (downstream.get(t.ticketId) ?? 0) > 0)) // 在飞谓词并源 ac-ticket-core（cr-1976）
      .sort((a, b) => Number(waiting(b)) - Number(waiting(a)) || b.createdAt - a.createdAt);
  }

  register(input: Omit<RegisterInput, 'scope'>): Ticket {
    const ticket = this.table.register({ scope: this.scope, ...input });
    this.persist(ticket, 'registered');
    return ticket;
  }

  onRunStarted(frame: RunStartedFrame): boolean {
    const bound = this.table.onRunStarted(frame);
    if (bound) this.persist(this.table.get(frame.ticketId)!, 'run-started');
    return bound;
  }

  onRunSettled(frame: RunSettledFrame): DispatchSettled | null {
    const settled = this.table.onRunSettled(frame);
    if (settled !== null) this.persist(this.table.get(settled.ticketId)!, 'settled');
    return settled;
  }

  /**
   * 等人事实入账（cr-1973；cr-1613 同形）：开 → 按 key 归「该会话最近的派活」记 blocker；关 → 按 interactionId
   * 出账（可能跨票——持该 interaction 的票前后并集都落盘）。账面有变 → true；无主（key 非本账派活会话）→ false。
   */
  onInteraction(event: InteractionEvent): boolean {
    const holders = (): Set<string> => {
      const ids = new Set<string>();
      for (const t of this.table.toJSON()) if (t.blockers.some((b) => b.interactionId === event.interactionId)) ids.add(t.ticketId);
      return ids;
    };
    const dirty = holders();
    if (!this.table.onInteraction(event)) return false;
    for (const id of holders()) dirty.add(id);
    for (const id of dirty) this.persist(this.table.get(id)!, 'interaction');
    return true;
  }

  /**
   * 对账补结（cr-1973——帧是通知不是账本，与 inbound 行 cr-1622 同规则）：壳重启窗口丢帧（run-started /
   * after-run 都不来）的在飞派活按子会话账本 run-end 事实补——已绑 run 按 runId 命中；未绑派活先按驱动
   * 信封 id 结构命中、否则取派活后的最早收束（firstRunEndOf）。补结走 onRunStarted → onRunSettled 与帧路径
   * 同一结算单点（outcome 口径同函数）；是账面修正不是事件——不投 lead 通知。无 run-end / 词外 / 账本
   * 读失败 → 不动（下拍再扫）。返回本拍补结条数。
   */
  reconcile(runEndsOf: (conversationId: string) => RunEndFact[]): number {
    const endsByConv = new Map<string, RunEndFact[]>();
    const endsOf = (conversationId: string): RunEndFact[] => {
      let ends = endsByConv.get(conversationId);
      if (ends === undefined) {
        try { ends = runEndsOf(conversationId); } catch (err: unknown) {
          this.warn('账本读取跳过（' + conversationId + '）：' + String(err));
          ends = [];
        }
        endsByConv.set(conversationId, ends);
      }
      return ends;
    };
    let settled = 0;
    for (const { ticket, dispatch } of this.table.inFlightDispatches()) {
      const ends = endsOf(dispatch.conversationId);
      const end = dispatch.runId !== undefined
        ? ends.find((e) => e.run === dispatch.runId)
        : firstRunEndOf(ends, dispatch.requestId, ticket.createdAt);
      if (end === undefined || !RUN_FINISH_WORDS.has(end.finish)) continue;
      // 以现况为准（inFlightDispatches 是快照：同拍更早一条可能已收口同票）
      const live = this.table.get(ticket.ticketId);
      const liveDispatch = live?.dispatches.find((d) => d.requestId === dispatch.requestId);
      if (live === undefined || live.status === 'cancelled' || liveDispatch === undefined || liveDispatch.outcome !== undefined) continue;
      if (liveDispatch.runId === undefined) {
        this.table.onRunStarted({ conversationId: dispatch.conversationId, runId: end.run, ticketId: ticket.ticketId, requestId: dispatch.requestId });
      }
      if (this.table.onRunSettled({ conversationId: dispatch.conversationId, runId: end.run, finish: end.finish as RunFinish, usage: usageOf(end.usage) }) === null) continue;
      this.persist(this.table.get(ticket.ticketId)!, 'settled');
      settled++;
    }
    return settled;
  }

  /**
   * 等人对账（cr-1978 A2——帧是通知不是账本，interactions.jsonl 才是等人的账本）：候选会话 = 非 cancelled 票的
   * 非 cancelled 派活的会话（attribute 口径不限在飞）。对每个会话 cid：open = openOf(cid)（盘上 pending 交互 id 集；
   * undefined = durable 行缺席 / 读失败 → 不判）；have = 该会话派活持有的 blockers。加缺（open − have：硬杀落在
   * store.append 与 emit 之间 / 存量票）→ onInteraction(opened)，与帧路径同一入账函数、归属不另写；去陈（have − open：
   * 记录非 pending 或缺席——仍 pending 必在 open 里；关事件丢失后 cr-1974 扫不处理，永不自愈）→ onInteraction(closed)。
   * 账面修正不投通知（cr-1973 裁决 2 同口径）。返回本拍变更条数。
   */
  reconcileInteractions(openOf: (conversationId: string) => ReadonlySet<string> | undefined): number {
    const all = this.table.toJSON();
    const cidOf = new Map<string, string>();
    for (const t of all) for (const d of t.dispatches) cidOf.set(d.requestId, d.conversationId);
    const haveByConv = new Map<string, Set<string>>();
    for (const t of all) {
      for (const b of t.blockers) {
        const cid = cidOf.get(b.requestId);
        if (cid === undefined) continue;
        const set = haveByConv.get(cid) ?? new Set<string>();
        set.add(b.interactionId);
        haveByConv.set(cid, set);
      }
    }
    const cids = new Set<string>();
    for (const t of all) {
      if (t.status === 'cancelled') continue;
      for (const d of t.dispatches) if (d.outcome !== 'cancelled') cids.add(d.conversationId);
    }
    let changed = 0;
    for (const cid of cids) {
      const open = openOf(cid);
      if (open === undefined) continue;
      const have = haveByConv.get(cid);
      for (const interactionId of open) {
        if (!have?.has(interactionId) && this.onInteraction({ phase: 'opened', interactionId, key: cid })) changed++;
      }
      for (const interactionId of have ?? []) {
        if (!open.has(interactionId) && this.onInteraction({ phase: 'closed', interactionId })) changed++;
      }
    }
    return changed;
  }

  /**
   * 停滞候选（cr-1978——会话级事实判据，不猜）：在飞派活 ∧ 本壳任务 ∧ 该派活无 blocker（等人不是 stall）∧ 会话不在飞
   *（isRunActive false——true = 慢思考 / 长工具 / 首步前，不判）∧ inbox 无恢复标记（标记在场 = 恢复面会续跑，串行恢复
   * 可能未轮到）∧ 票龄过下界 ∧ 账本无该 run 的 run-end（有则 reconcile 已处理）。任一读面缺席（undefined）/ 读抛错
   * → 不判（宁漏不误）。两拍确认由调用方持表——本面无状态。
   */
  stallCandidates(ports: StallPorts, now: number = Date.now()): StallCandidate[] {
    const out: StallCandidate[] = [];
    for (const { ticket, dispatch } of this.table.inFlightDispatches()) {
      const cid = dispatch.conversationId;
      if (!ports.isInProcessTask(cid) || ticket.blockers.some((b) => b.requestId === dispatch.requestId)) continue;
      // 读面缺席（undefined）与「在飞」同样不判：!== false 覆盖 true / undefined
      if (ports.isRunActive(cid) !== false) continue;
      if (ports.inboxMarkedOf(cid, dispatch.requestId) !== false) continue;
      if (now - ticket.createdAt <= TICKET_STALL_MIN_AGE_MS) continue;
      let ends: RunEndFact[];
      try { ends = ports.runEndsOf(cid); } catch { continue; }
      const end = dispatch.runId !== undefined
        ? ends.find((e) => e.run === dispatch.runId)
        : firstRunEndOf(ends, dispatch.requestId, ticket.createdAt);
      if (end === undefined) out.push({ ticket, dispatch });
    }
    return out;
  }

  /** 停滞收口（cr-1978）：显式 settle failed + reason（看护超时同形）→ 票面五态收口（recoverable / 仍有在飞则 working）；已收口 → null 不落盘 */
  settleStalled(requestId: string, reason: string): DispatchSettled | null {
    const settled = this.table.settle(requestId, reason);
    if (settled !== null) this.persist(this.table.get(settled.ticketId)!, 'settled');
    return settled;
  }

  /** 取消：账面 cancelled（确定）；返回取消前的票面快照（在飞派活清单供调用方 interrupt / removeQueued）；未知票 → undefined；
   *  已撤回再撤 → 账面不变不落盘（幂等——此前无脑重写同内容，cr-1976 起零回调不发触发帧） */
  cancel(ticketId: string): Ticket | undefined {
    const before = this.table.get(ticketId);
    if (before === undefined || before.status === 'cancelled') return before;
    this.table.cancel(ticketId);
    this.persist(this.table.get(ticketId)!, 'cancelled');
    return before;
  }

  appendUpdate(ticketId: string, update: Omit<TicketUpdate, 'at'>): TicketUpdate | undefined {
    const entry = this.table.appendUpdate(ticketId, update);
    if (entry !== undefined) this.persist(this.table.get(ticketId)!, 'update');
    return entry;
  }

  /** 累计用量（跨轮各派活之和；未知票 0） */
  usageOf(ticketId: string): number {
    return this.table.ticketUsage(ticketId);
  }

  /** 盘面目录扫描装表：坏文件跳过 + 告警；表级坏（重复主键）→ 空表 + 告警 */
  private load(): TicketTable {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch {
      return new TicketTable(); // 目录缺席 = 首启
    }
    const loaded: unknown[] = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.json') || e.name.startsWith('.')) continue;
      const file = path.join(this.dir, e.name);
      try {
        loaded.push(JSON.parse(fs.readFileSync(file, 'utf-8')));
      } catch (err: unknown) {
        this.warn('票文件跳过（' + file + '）：' + String(err));
      }
    }
    try {
      return TicketTable.fromJSON(loaded);
    } catch (err: unknown) {
      this.warn('票表装载失败，按空表起步：' + String(err));
      return new TicketTable();
    }
  }

  /** 一票一文件原子写（tmp + rename）；写失败告警不抛——账是增强不是依赖（架构档 P8）。rename 成功后经
   *  onChange 报变更（cr-1976——单点：账面修正与事件性写点同一口径）；返回是否落盘成功 */
  private persist(ticket: Ticket, kind: TicketChangeKind): boolean {
    const file = path.join(this.dir, ticket.ticketId + '.json');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(ticket, null, 2) + '\n', 'utf-8');
      fs.renameSync(file + '.tmp', file);
    } catch (err: unknown) {
      this.warn('票落盘失败（' + ticket.ticketId + '）：' + String(err));
      return false;
    }
    this.onChange?.({ ticketId: ticket.ticketId, kind });
    return true;
  }
}

/** 账本 run-end 事实（对账回读面——readDomainFacts(dir).runs 的 end 投影，cr-1973） */
export interface RunEndFact {
  run: string;
  finish: string;
  usage?: unknown;
  /** 驱动信封 id（cr-1618）——未绑派活的结构命中键：首信 deliver 定形 'spawn-<uuid>' = 派活 requestId */
  envelopeId?: string;
  /** 收束时刻（epoch ms） */
  timestamp: number;
}

/**
 * 未绑派活的收束命中（cr-1973）：驱动信封 id = 派活 requestId 优先（结构键）；行缺该键时取派活时刻起的
 * 最早一条——派活条目无自身时刻，以票 createdAt 为下界（一派活一会话，该会话首 run 即派活的 run；
 * 续聊 run 不绑账，与帧路径同形）。无命中 → undefined。
 */
export function firstRunEndOf(ends: readonly RunEndFact[], requestId: string, since: number): RunEndFact | undefined {
  const structural = ends.find((e) => e.envelopeId === requestId);
  if (structural !== undefined) return structural;
  let earliest: RunEndFact | undefined;
  for (const e of ends) if (e.timestamp >= since && (earliest === undefined || e.timestamp < earliest.timestamp)) earliest = e;
  return earliest;
}

/** 票的来处（lineage）：run meta 带的 ticketId 是本账的票 → agent（子开孙）；否则 → external（上游票不在本账——
 *  判定派活带来的 inbound 票 / 他 Agent 的票 / 已裁剪票，本账不校验，不谎称来源；cr-1973 起 'inbound' 词退役） */
export function parentOf(ticketId: string, store: TicketStore): TicketParent {
  return { ticketId, kind: store.get(ticketId) !== undefined ? 'agent' : 'external' };
}

/** 首行（空串原样）；决策首行投影用 */
export function firstLineOf(text: string): string {
  return text.split('\n')[0] ?? '';
}

/** 停滞原因（票面 reason + 通知正文，「停滞：」起）：已绑 → 该 run 未闭合且不可续跑；未绑 → 派活未起 run 且信封不在恢复面 */
export function stallReasonOf(candidate: StallCandidate): string {
  const runId = candidate.dispatch.runId;
  return runId !== undefined
    ? '停滞：run ' + runId + ' 未闭合且不可续跑（会话不在飞、无恢复标记、无待人）'
    : '停滞：派活未起 run 且信封不在恢复面（会话不在飞、无恢复标记）';
}

/** <active_tickets> 块（cr-1970 D）：每票一行「末 8 位 · status · decision 首行 · 在飞 / 等人」（等人 = 该票派活
 *  会话上未关闭的提问，cr-1973 接账），尾注按需（cr-1978）：子票「↑ 票 <末 8 位>」来处；「下游等人 N（子票 …）」
 *  = 后代票上的待答提问（downstreamBlockersOf 注入，缺省不派生）；recoverable「最近结局 failed（reason ?? finish
 *  前 80 字）」——不按 reason 前缀特判。无在飞 / 等人票 → 空串（不注入） */
export function renderActiveTickets(tickets: readonly Ticket[], downstreamBlockersOf?: (ticketId: string) => readonly DownstreamBlocker[]): string {
  if (tickets.length === 0) return '';
  const tail8 = (id: string): string => id.slice(-8);
  const lines = tickets.map((t) => {
    const inFlight = t.dispatches.filter((d) => d.outcome === undefined).length;
    const decision = firstLineOf(t.decision).slice(0, 80);
    const downstream = downstreamBlockersOf?.(t.ticketId) ?? [];
    const failed = t.status === 'recoverable' ? t.dispatches.filter((d) => d.round === t.round && d.outcome === 'failed').at(-1) : undefined;
    const why = failed?.reason ?? failed?.finish;
    return '- 票 ' + tail8(t.ticketId) + ' · ' + t.status + ' · ' + decision + ' · 在飞 ' + inFlight + ' / 等人 ' + t.blockers.length
      + (t.parent?.kind === 'agent' ? ' · ↑ 票 ' + tail8(t.parent.ticketId) : '')
      + (downstream.length > 0 ? ' · 下游等人 ' + downstream.length + '（子票 ' + [...new Set(downstream.map((b) => tail8(b.ticketId)))].join('、') + '）' : '')
      + (why !== undefined ? ' · 最近结局 failed（' + why.slice(0, 80) + '）' : '');
  });
  return [
    '<active_tickets>',
    '本 Agent 派出的在飞 / 等人票（子会话不注入；等人 = 派活会话有提问待答——subagents({subagent_id}) 看提问、send_subagent（answers）代答；等人也可能在子 / 孙票上——行尾「↑ 票」是来处、「下游等人 N」是子孙票上的待答提问，沿 ↑ 找到发起提问的子会话用 send_subagent({subagent_id, answers}) 代答；同票其他派活与阶段产出可经 subagents({ticket}) 查询，整票取消 stop_subagent({ticket})）：',
    ...lines,
    '</active_tickets>',
  ].join('\n');
}

/** 块指纹（注入水位锚的值）：sha1 前 16 位——注入物变才重注 */
export function hash16(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/**
 * 注入水位锚文件（cr-1970 内联，cr-1972 并源 ac-core-utils anchor-map）：
 * agents/<leadId>/tickets/.anchors.json——conversationId → 上次注入的块指纹，
 * 与 ac-skill / executors 的目录锚同形（坏文件视为变化）；读写经 readAnchorMap / writeAnchorMap。
 */
export function ticketAnchorFile(dataRoot: string, leadId: string): string {
  return path.join(dataRoot, 'agents', leadId, 'tickets', '.anchors.json');
}
