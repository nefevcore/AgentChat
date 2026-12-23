// ============================================================
// tickets.ts —— Agent 自己的任务账（cr-1970 2026-12-23 通用任务账第一步）
//
// 账的逻辑住 ac-ticket-core TicketTable（与 inbound 行同一张纯库——复用不复制）；
// 本模块只做 IO 编排：一票一文件 agents/<leadId>/tickets/<ticketId>.json（tmp + rename
// 原子写；register / 帧绑定 / 结算 / 取消 / 时间线追加后落盘），boot 目录扫描装表
//（坏文件跳过 + 告警——不因一张票坏掉整账）。scope = {channel:'agent', openid:<leadId>}：
// 账不解语义，只是本壳全部票的相等键。inbound 行的票在另一本账（meta/inbound-tickets.json），
// 本账不读它——来处只经 parent.ticketId 引用（lineage）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  TicketTable,
  type DispatchSettled,
  type RegisterInput,
  type RunSettledFrame,
  type RunStartedFrame,
  type Ticket,
  type TicketParent,
  type TicketScope,
  type TicketUpdate,
} from 'ac-ticket-core';

/** 派活 requestId 词形：'spawn-' + 子会话 uuid（同壳任务一派活一会话；首信 deliver 的 requestId 同值——stop 整票时未起 run 的 removeQueued 以它为队列条目 id） */
export const spawnRequestId = (uuid: string): string => 'spawn-' + uuid;

export class TicketStore {
  private readonly dir: string;
  private readonly scope: TicketScope;
  private readonly warn: (message: string) => void;
  private table: TicketTable;

  constructor(dataRoot: string, leadId: string, warn: (message: string) => void) {
    this.dir = path.join(dataRoot, 'agents', leadId, 'tickets');
    this.scope = { channel: 'agent', openid: leadId };
    this.warn = warn;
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

  /** 派活会话所属的票（最近登记的那张）——续聊投递随信带 ticketId 用 */
  ticketIdOfConversation(conversationId: string): string | undefined {
    let hit: Ticket | undefined;
    for (const t of this.table.toJSON()) {
      if (t.dispatches.some((d) => d.conversationId === conversationId)) hit = t;
    }
    return hit?.ticketId;
  }

  /** 在飞票（working / recoverable）：等人置顶、新→旧——<active_tickets> 注入与通知面的候选集 */
  active(): Ticket[] {
    return this.table.forScope(this.scope.channel, this.scope.openid).tickets
      .filter((p) => p.status === 'working' || p.status === 'recoverable')
      .map((p) => this.table.get(p.ticketId)!);
  }

  register(input: Omit<RegisterInput, 'scope'>): Ticket {
    const ticket = this.table.register({ scope: this.scope, ...input });
    this.persist(ticket);
    return ticket;
  }

  onRunStarted(frame: RunStartedFrame): boolean {
    const bound = this.table.onRunStarted(frame);
    if (bound) this.persist(this.table.get(frame.ticketId)!);
    return bound;
  }

  onRunSettled(frame: RunSettledFrame): DispatchSettled | null {
    const settled = this.table.onRunSettled(frame);
    if (settled !== null) this.persist(this.table.get(settled.ticketId)!);
    return settled;
  }

  /** 取消：账面 cancelled（确定）；返回取消前的票面快照（在飞派活清单供调用方 interrupt / removeQueued）；未知票 → undefined */
  cancel(ticketId: string): Ticket | undefined {
    const before = this.table.get(ticketId);
    if (before === undefined) return undefined;
    this.table.cancel(ticketId);
    this.persist(this.table.get(ticketId)!);
    return before;
  }

  appendUpdate(ticketId: string, update: Omit<TicketUpdate, 'at'>): TicketUpdate | undefined {
    const entry = this.table.appendUpdate(ticketId, update);
    if (entry !== undefined) this.persist(this.table.get(ticketId)!);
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

  /** 一票一文件原子写（tmp + rename）；写失败告警不抛——账是增强不是依赖（架构档 P8） */
  private persist(ticket: Ticket): void {
    const file = path.join(this.dir, ticket.ticketId + '.json');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(ticket, null, 2) + '\n', 'utf-8');
      fs.renameSync(file + '.tmp', file);
    } catch (err: unknown) {
      this.warn('票落盘失败（' + ticket.ticketId + '）：' + String(err));
    }
  }
}

/** 票的来处（lineage）：run meta 带的 ticketId 是本账的票 → agent（子开孙）；否则 → inbound（判定派活带进来的） */
export function parentOf(ticketId: string, store: TicketStore): TicketParent {
  return { ticketId, kind: store.get(ticketId) !== undefined ? 'agent' : 'inbound' };
}

/** 首行（空串原样）；决策首行投影用 */
export function firstLineOf(text: string): string {
  return text.split('\n')[0] ?? '';
}

/** <active_tickets> 块（cr-1970 D）：每票一行「末 8 位 · status · decision 首行 · 在飞 / 等人」；无票 → 空串（不注入） */
export function renderActiveTickets(tickets: readonly Ticket[]): string {
  if (tickets.length === 0) return '';
  const lines = tickets.map((t) => {
    const inFlight = t.dispatches.filter((d) => d.outcome === undefined).length;
    const decision = firstLineOf(t.decision).slice(0, 80);
    return '- 票 ' + t.ticketId.slice(-8) + ' · ' + t.status + ' · ' + decision + ' · 在飞 ' + inFlight + ' / 等人 ' + t.blockers.length;
  });
  return [
    '<active_tickets>',
    '本 Agent 派出的在飞票（子会话不注入；同票其他派活与阶段产出可经 subagents({ticket}) 查询，整票取消 stop_subagent({ticket})）：',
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
