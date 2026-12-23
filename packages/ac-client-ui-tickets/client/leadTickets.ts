// ============================================================
// ac-client-ui-tickets/client/leadTickets.ts —— lead 票读面契约（cr-1979 2026-12-24）
//
// lead 票 = Agent 自己的任务账（agents/<leadId>/tickets/——壳 TicketStore 单写者），
// 与 inbound 账（ticketsApi.ts fetchTickets）是两本账：面板并列呈现、不合并。
// 读面 = 宿主 RPC tasks/list（cr-1976：盘直读、零控制帧、壳不在场 100% 可答）：
//   {leadId?, conversation?, status?, waiting?, active?, limit?, digest?}
//     → {tasks: TaskView[], total, activeCount, waitingCount, omitted, digest, generatedAt}
//     | {unchanged: true, digest, generatedAt}（digest 相等——保留上一轮快照引用）
// TaskView = ac-ticket-core Ticket JSON + {leadId, updatedAt, waiting}。本面板不带
// leadId（跨 lead 一次回，避免 N+1）、不带 status（词表外 fail-loud——「全部」即缺席）、
// limit 取宿主上限；waiting 谓词不取票面字段——面板按 waitingOf(account) 自判，与分桶
// 同源。RPC 失败 → null（读面未注册 / 行缺席 = 根不画，不抛）。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';
import { asTicket, recordOf, type WireTicket } from './ticketsApi.ts';

/** lead 票面 = 票面 + 归属 lead + 盘面时刻 */
export interface WireLeadTicket extends WireTicket {
  /** 派活的 lead Agent（= 票目录 agents/<leadId>/tickets/ 的目录名） */
  readonly leadId: string;
  /** 盘面更新时刻 = 票文件 mtimeMs（票面无 updatedAt；壳每次账面变更整文件重写） */
  readonly updatedAt: number;
}

export interface LeadSnapshot {
  tickets: WireLeadTicket[];
  /** 超出单次上限省略的票数 */
  omitted: number;
  /** 回执指纹（下一轮请求带上——宿主相等即 unchanged，快照引用不动、派生零重算）；'' = 宿主未给 */
  digest: string;
}

/** 读面上限（宿主 TASK_LIST_LIMIT_MAX 同值——缺省 50 对注意力面板偏小） */
export const LEAD_LIST_LIMIT = 100;

/** 单票窄化：票面经 asTicket（两账共用）+ leadId / updatedAt 必填（目录归属是分组键） */
function asLeadTicket(x: unknown): WireLeadTicket | null {
  const base = asTicket(x);
  if (base === null) return null;
  const t = x as Record<string, unknown>;
  if (typeof t.leadId !== 'string' || t.leadId === '' || typeof t.updatedAt !== 'number') return null;
  return { ...base, leadId: t.leadId, updatedAt: t.updatedAt };
}

export function asLeadTickets(v: unknown): WireLeadTicket[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const t = asLeadTicket(x);
    return t === null ? [] : [t];
  });
}

/**
 * 拉 lead 票（两源并联的另一源——ticketsStore 同一 refresh 调）。previous = 上一轮快照：
 * 带其 digest 请求，宿主回 unchanged 即原样返回 previous（引用不变 → 面板 computed 短路）。
 */
export async function fetchLeadTickets(
  rpc: Pick<RpcClientFace, 'call'>,
  previous: LeadSnapshot | null = null,
): Promise<LeadSnapshot | null> {
  try {
    const r = recordOf(await rpc.call<unknown>('tasks/list', {
      limit: LEAD_LIST_LIMIT,
      ...(previous !== null && previous.digest !== '' ? { digest: previous.digest } : {}),
    }));
    if (r.unchanged === true && previous !== null) return previous;
    return {
      tickets: asLeadTickets(r.tasks),
      omitted: typeof r.omitted === 'number' && r.omitted > 0 ? Math.floor(r.omitted) : 0,
      digest: typeof r.digest === 'string' ? r.digest : '',
    };
  } catch {
    return null; // 读面未注册 / 行缺席 / 网络断：根不画，不抛
  }
}
