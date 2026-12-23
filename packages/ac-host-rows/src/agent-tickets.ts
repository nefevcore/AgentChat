// ============================================================
// agent-tickets.ts —— lead 票宿主侧只读面（cr-1976 2026-12-24 通用任务账第二批 B）
//
// truth 在盘：agents/<leadId>/tickets/<ticketId>.json（壳 TicketStore 单写者，tmp + rename）。
// 宿主按读面搬迁判例（cr-824「truth 住在哪」）盘直读——不立行、不建镜像；解析经 ac-ticket-core
// parseTicket 单源（face-shell 头注：投影禁重写第二份）。RPC 编排（digest 短路 / 参数归一）住
// ac-host-webui/face-shell.ts；未来若立 ctx.tasks 行，本模块零搬运。
//   · ticketFilesOf —— agents/<id>/tickets/ 枚举（leadId 给定只扫一域）；跳过 '.' 开头（.anchors.json
//     注入水位锚）与非 .json（在途 .tmp）；目录缺席 = 空
//   · readTicketAt —— 单文件直读 + (size, mtimeMs) 指纹缓存（face-shell taskSnapCache 同款）；
//     JSON 撕裂 / 形状不对 → null（单票坏不殃及整面——壳 boot 装表已告警）
//   · listAgentTickets —— by leadId / by worker（dispatches[].conversationId）/ 全局；status /
//     waiting / active 过滤；等人置顶、新→旧（排序键 = 文件 mtimeMs，票面无 updatedAt）；limit + omitted；digest
//   · readAgentTicket —— tasks/get：全 id 精确 / 末段唯一 / 多义报错列 id（壳 resolve 同口径）
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { agentDir } from 'ac-agents-core';
import { isTicketActive, parseTicket, TICKET_STATUSES, type Ticket, type TicketStatus } from 'ac-ticket-core';

/** 票的宿主侧读面视图：Ticket 原字段 + 归属 lead + 盘面时刻 + 等人谓词 */
export interface TaskView extends Ticket {
  /** 派活的 lead Agent（= 票目录 agents/<leadId>/tickets/ 的目录名） */
  leadId: string;
  /** 盘面更新时刻 = 票文件 mtimeMs（票面无 updatedAt；壳每次账面变更整文件重写） */
  updatedAt: number;
  /** 等人：blockers 非空且未撤回 */
  waiting: boolean;
}

export interface TaskListFilter {
  /** 只扫该 lead 的票目录 */
  leadId?: string;
  /** 派活会话键：dispatches[].conversationId 命中（subagents/list conversation 过滤同形，cr-1846） */
  conversation?: string;
  status?: TicketStatus;
  /** true = 只看等人票；false = 只看非等人票 */
  waiting?: boolean;
  /** true = 只看在飞 / 等人票（isTicketActive）；false = 只看其余 */
  active?: boolean;
  /** 截断条数（缺省 50，上限 100——subagents/list 同款；非正 / 非数按缺省）；超出的计入 omitted */
  limit?: number;
}

export interface TaskListResult {
  tasks: TaskView[];
  /** 过滤后（截断前）总数 */
  total: number;
  /** 过滤后（截断前）在飞 / 等人票数 */
  activeCount: number;
  /** 过滤后（截断前）等人票数 */
  waitingCount: number;
  omitted: number;
  /** 回执指纹（digest 短路用）：票面任一字段 / 盘面时刻 / 计数变化即变 */
  digest: string;
}

/** 票文件定位（leadId = 目录名；file = 路径） */
export interface TicketFileRef {
  leadId: string;
  file: string;
}

/** limit 缺省与上限（subagents/list 同值） */
const TASK_LIST_LIMIT = 50;
const TASK_LIST_LIMIT_MAX = 100;

/** 等人票：blockers 非空且未撤回（壳 active() 同口径——cr-1973 L3 记档的两账分叉：done 也算等人） */
export function isTicketWaiting(t: Ticket): boolean {
  return t.status !== 'cancelled' && t.blockers.length > 0;
}

/** 在飞 / 等人票谓词并源 ac-ticket-core（cr-1976 验收 Info-2）：壳 TicketStore.active() 同一份——面板「活跃」与 lead 看到的一致 */
export { isTicketActive };

/** tasks/list 的 status 入参归一：缺席 → undefined；词表外 → 抛错（词表单源 ac-ticket-core） */
export function ticketStatusOf(raw: unknown): TicketStatus | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !(TICKET_STATUSES as readonly string[]).includes(raw)) {
    throw new Error('参数 status 不在词表（' + TICKET_STATUSES.join(' / ') + '）：' + String(raw));
  }
  return raw as TicketStatus;
}

/** 票目录（壳 TicketStore 同路径；agents-core agentDir：leadId 含路径组件 fail-loud） */
function ticketsDirOf(dataRoot: string, leadId: string): string {
  return path.join(agentDir(dataRoot, leadId), 'tickets');
}

/** 票文件枚举（leadId 给定只扫一域，否则 agents/<id>/ 全局）：跳过 '.' 开头与非 .json；目录缺席 = 空 */
export function ticketFilesOf(dataRoot: string, leadId?: string): TicketFileRef[] {
  const out: TicketFileRef[] = [];
  const collect = (lead: string): void => {
    const dir = ticketsDirOf(dataRoot, lead);
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } // 目录缺席 = 该 lead 无票
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.json') || e.name.startsWith('.')) continue;
      out.push({ leadId: lead, file: path.join(dir, e.name) });
    }
  };
  if (leadId !== undefined) {
    collect(leadId);
    return out;
  }
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true }); } catch { return out; }
  for (const a of agents) if (a.isDirectory()) collect(a.name);
  return out;
}

/** 票文件读缓存（face-shell taskSnapCache 同款）：键 = 文件路径，指纹 = (size, mtimeMs)；ticket = null 表示
 *  坏文件，同样按指纹缓存（免得每拍重解析）。全局清单扫完清掉本轮未见键（按 leadId 的窄查不清） */
const ticketCache = new Map<string, { size: number; mtimeMs: number; ticket: Ticket | null }>();

/** 单文件直读（指纹缓存命中不重读）：坏文件（JSON 撕裂 / 形状不对）/ 不可达 → null */
export function readTicketAt(file: string): { ticket: Ticket; updatedAt: number } | null {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return null; } // 删除竞态 / 不可达
  const hit = ticketCache.get(file);
  if (hit !== undefined && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    return hit.ticket === null ? null : { ticket: hit.ticket, updatedAt: hit.mtimeMs };
  }
  let ticket: Ticket | null = null;
  try {
    // now 只补 createdAt 缺失——取文件 mtimeMs（盘面唯一可知的时刻），不取墙钟（每次读都会变）
    ticket = parseTicket(JSON.parse(fs.readFileSync(file, 'utf-8')), st.mtimeMs);
  } catch { /* 撕裂 / 形状不对——按坏文件跳过（壳 boot 装表时已告警） */ }
  ticketCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, ticket });
  return ticket === null ? null : { ticket, updatedAt: st.mtimeMs };
}

export function ticketViewOf(ticket: Ticket, leadId: string, updatedAt: number): TaskView {
  return { ...ticket, leadId, updatedAt, waiting: isTicketWaiting(ticket) };
}

/** 回执指纹（digest 短路语义同 runs/snapshot）：截断页 + 计数的 sha1 前 16 位 */
export function digestOf(tasks: readonly TaskView[], counts: { total: number; activeCount: number; waitingCount: number }): string {
  return createHash('sha1').update(JSON.stringify([tasks, counts.total, counts.activeCount, counts.waitingCount])).digest('hex').slice(0, 16);
}

export function listAgentTickets(dataRoot: string, filter: TaskListFilter = {}): TaskListResult {
  const files = ticketFilesOf(dataRoot, filter.leadId);
  const tasks: TaskView[] = [];
  for (const { leadId, file } of files) {
    const hit = readTicketAt(file);
    if (hit === null) continue;
    const view = ticketViewOf(hit.ticket, leadId, hit.updatedAt);
    if (filter.conversation !== undefined && !view.dispatches.some((d) => d.conversationId === filter.conversation)) continue;
    if (filter.status !== undefined && view.status !== filter.status) continue;
    if (filter.waiting !== undefined && view.waiting !== filter.waiting) continue;
    if (filter.active !== undefined && isTicketActive(view) !== filter.active) continue;
    tasks.push(view);
  }
  if (filter.leadId === undefined) {
    const seen = new Set(files.map((f) => f.file));
    for (const key of ticketCache.keys()) if (!seen.has(key)) ticketCache.delete(key);
  }
  // 等人置顶，其余按盘面时刻新→旧
  tasks.sort((a, b) => Number(b.waiting) - Number(a.waiting) || b.updatedAt - a.updatedAt);
  // 非正（0 / 负 / NaN）按缺省——与 subagents/list 的 > 0 守卫同款（验收 Low-1：负值经 || 漏网会成 slice 负截断）
  const asked = Math.floor(filter.limit ?? TASK_LIST_LIMIT);
  const limit = asked > 0 ? Math.min(asked, TASK_LIST_LIMIT_MAX) : TASK_LIST_LIMIT;
  const page = tasks.slice(0, limit);
  const counts = {
    total: tasks.length,
    activeCount: tasks.filter((t) => isTicketActive(t)).length,
    waitingCount: tasks.filter((t) => t.waiting).length,
  };
  return { tasks: page, ...counts, omitted: tasks.length - page.length, digest: digestOf(page, counts) };
}

/**
 * tasks/get（壳 resolve + unknownTicket 同口径）：全 id 精确 → 末段唯一命中；末段多义 → 抛错列 id（要全 id）；
 * 未命中 → 抛错。匹配按票面 ticketId（非文件名——不拿入参拼路径）；leadId 含路径组件 → agentDir fail-loud。
 */
export function readAgentTicket(dataRoot: string, leadId: string, ref: string): TaskView {
  if (ref === '') throw new Error('票 id 不得为空');
  const suffixHits: TaskView[] = [];
  for (const { file } of ticketFilesOf(dataRoot, leadId)) {
    const hit = readTicketAt(file);
    if (hit === null) continue;
    if (hit.ticket.ticketId === ref) return ticketViewOf(hit.ticket, leadId, hit.updatedAt);
    if (hit.ticket.ticketId.endsWith(ref)) suffixHits.push(ticketViewOf(hit.ticket, leadId, hit.updatedAt));
  }
  if (suffixHits.length === 1) return suffixHits[0]!;
  if (suffixHits.length > 1) {
    throw new Error('末段 ' + ref + ' 匹配多张票：' + suffixHits.map((t) => t.ticketId).sort().join('、') + '——给全 id');
  }
  throw new Error('票不存在（' + leadId + '）：' + ref);
}
