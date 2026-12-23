// ============================================================
// ac-client-ui-tickets/client/ticketsStore.ts —— 任务账前端常驻态（cr-1890；cr-1979 两源 + 事件触发）
//
// 注意力面板时代的「挂载即拉 + 15s 轮询」只服务面板自身；前台入口把等人中
// 计数顶到活动栏徽章（面板未挂载也要在场）——读面随本行装载常驻（仅页面可见时），
// 面板 / 徽章 / 输入 chip 共读同一份快照。
// 两本账两源并联（cr-1979）：inbound 账（inbound/tickets）+ lead 账（tasks/list——
// Agent 自己的任务账）同一 refresh 并联拉取、共享在途航班；账不合并——快照分两个
// ref，等人计数（活动栏徽章源）只计 inbound（裁决 D-3：lead 票等人是 lead Agent 的事）。
// 刷新时机 = 事件触发重拉（帧只当触发器，清单以 RPC 权威快照为准：subagents/updated
// ∪ durable-interaction/* ∪ tasks/updated，去抖 500ms——runview 同款）+ 重连 / 换代
// 恢复（onOpen / onEpoch；两源皆不可用经 resyncRetry 退避重试）+ 兜底轮询 60s（丢帧 /
// 无帧覆盖的修正由它兜）。lead 源带上一轮 digest（宿主相等即 unchanged——快照引用不动）。
// 行卸载即停；RPC 面不可用 = 对应 ref null，消费面各自降级。
// ============================================================
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { resyncRetry, type ResyncRetryHandle, type RpcClientFace } from 'ac-client-runtime';
import { fetchTickets, isWaiting, type TicketsSnapshot, type WireTicket } from './ticketsApi.ts';
import { fetchLeadTickets, type LeadSnapshot } from './leadTickets.ts';

/** 兜底轮询周期（cr-1979 D-6：15s → 60s——事件触发已覆盖绝大多数账面变化） */
export const TICKETS_POLL_MS = 60_000;
/** 事件去抖窗口（多帧连发合并一次拉取） */
export const TICKETS_EVENT_DEBOUNCE_MS = 500;
/** 触发重拉的帧（载荷不解释——权威值恒在 RPC） */
export const TICKETS_TRIGGER_EVENTS: ReadonlySet<string> = new Set([
  'subagents/updated',
  'tasks/updated',
  'durable-interaction/opened',
  'durable-interaction/replied',
  'durable-interaction/closed',
]);

/** 行 client 半边用的 rpc 面（onOpen / onEpoch 可选成员——桩缺席时跳过） */
export type TicketsRpc = Pick<RpcClientFace, 'call' | 'onEvent' | 'onOpen' | 'onEpoch'>;

export interface TicketsStore {
  /** inbound 账快照（null = 行缺席 / RPC 未响应 / 尚未首拉） */
  snapshot: Ref<TicketsSnapshot | null>;
  /** lead 账快照（null = 读面未注册 / RPC 未响应 / 尚未首拉；空表 ≠ 不可用——面板据此不画根） */
  leads: Ref<LeadSnapshot | null>;
  /** 首拉完成（true 后 null 才读作「不可用」而非「加载中」） */
  loaded: Ref<boolean>;
  refreshing: Ref<boolean>;
  refresh(): Promise<void>;
  /** 启动常驻（事件触发 + 兜底轮询）；返回停止函数（行卸载调用） */
  start(rpc: TicketsRpc): () => void;
  tickets: ComputedRef<WireTicket[]>;
  /** inbound 等人中票数（活动栏徽章源——只计 inbound，cr-1979 D-3） */
  waitingCount: ComputedRef<number>;
  /** 会话 → 票（两账并查：输入 chip / 入口策略 / 叶选中态——派活会话唯一归属一张票） */
  ticketOf(conversationId: string): WireTicket | undefined;
}

export function createTicketsStore(): TicketsStore {
  const snapshot = ref<TicketsSnapshot | null>(null);
  const leads = ref<LeadSnapshot | null>(null);
  const loaded = ref(false);
  const refreshing = ref(false);
  let inFlight: Promise<void> | null = null;
  let currentRpc: TicketsRpc | null = null;

  const refresh = (): Promise<void> => {
    if (inFlight !== null) return inFlight;
    const rpc = currentRpc;
    if (rpc === null) {
      // 行装配期 rpc 尚未就位：按不可用处理（loaded 置位，下一次轮询再试）
      loaded.value = true;
      return Promise.resolve();
    }
    refreshing.value = true;
    inFlight = (async () => {
      try {
        const [inbound, lead] = await Promise.all([fetchTickets(rpc), fetchLeadTickets(rpc, leads.value)]);
        snapshot.value = inbound;
        leads.value = lead;
      } finally {
        refreshing.value = false;
        loaded.value = true;
        inFlight = null;
      }
    })();
    return inFlight;
  };

  // 重连 / 换代恢复：两源皆不可用视为失败（resyncRetry 只认 reject——退避 2/4/8s；
  // restart_host 首连常撞宿主 boot 早期窗口）；单源缺席是合法拓扑（行可摘除），不重试
  // 退避链句柄留存（cr-1979 验收 L-1）：stop 时取消——否则卸载后 ≤3 次重试仍用陈旧 rpc
  const resyncHandles = new Set<ResyncRetryHandle>();
  const resync = (): void => {
    resyncHandles.add(resyncRetry('tickets.reconnect', async () => {
      await refresh();
      if (snapshot.value === null && leads.value === null) throw new Error('tasks unavailable');
    }));
  };

  const tickets = computed(() => snapshot.value?.tickets ?? []);
  const waitingCount = computed(() => tickets.value.filter(isWaiting).length);
  const ticketByConv = computed(() => {
    const map = new Map<string, WireTicket>();
    for (const t of [...tickets.value, ...(leads.value?.tickets ?? [])]) {
      for (const d of t.dispatches) if (!map.has(d.conversationId)) map.set(d.conversationId, t);
    }
    return map;
  });

  return {
    snapshot, leads, loaded, refreshing, refresh, tickets, waitingCount,
    ticketOf: (conversationId) => ticketByConv.value.get(conversationId),
    start(rpc) {
      currentRpc = rpc;
      void refresh();
      let debounce: ReturnType<typeof setTimeout> | null = null;
      const schedule = (): void => {
        if (debounce !== null) clearTimeout(debounce);
        debounce = setTimeout(() => {
          debounce = null;
          void refresh();
        }, TICKETS_EVENT_DEBOUNCE_MS);
        if (typeof debounce.unref === 'function') debounce.unref();
      };
      const offEvent = rpc.onEvent((type) => {
        if (TICKETS_TRIGGER_EVENTS.has(type)) schedule();
      });
      const offOpen = rpc.onOpen?.(resync) ?? ((): void => {});
      const offEpoch = rpc.onEpoch?.(resync) ?? ((): void => {});
      const timer = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') void refresh();
      }, TICKETS_POLL_MS);
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') void refresh();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
      return () => {
        clearInterval(timer);
        offEvent();
        offOpen();
        offEpoch();
        for (const h of resyncHandles) h.cancel();
        resyncHandles.clear();
        currentRpc = null;
        if (debounce !== null) {
          clearTimeout(debounce);
          debounce = null;
        }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  };
}

/** 行级单例（面板 / 徽章 / 入口策略共读；随插件 apply 创建——同会话多实例无意义） */
let store: TicketsStore | null = null;
export function ticketsStore(): TicketsStore {
  if (store === null) store = createTicketsStore();
  return store;
}
