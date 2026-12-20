// ============================================================
// ac-client-ui-tickets/client/ticketsStore.ts —— 任务账前端常驻态（cr-1890）
//
// 注意力面板时代的「挂载即拉 + 15s 轮询」只服务面板自身；前台入口把等人中
// 计数顶到活动栏徽章（面板未挂载也要在场）——读面随本行装载常驻轮询（仅
// 页面可见时），面板 / 徽章 / 身份 chip / 输入 chip 共读同一份快照。
// 行卸载即停轮询；RPC 面不可用（后端行缺席）= 快照 null，各消费面空态降级。
// ============================================================
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { RpcClientFace } from 'ac-client-runtime';
import { fetchTickets, isWaiting, type TicketsSnapshot, type WireTicket } from './ticketsApi.ts';

export const TICKETS_POLL_MS = 15_000;

export interface TicketsStore {
  /** 最近一次读面快照（null = 行缺席 / RPC 未响应 / 尚未首拉） */
  snapshot: Ref<TicketsSnapshot | null>;
  /** 首拉完成（true 后 null 才读作「不可用」而非「加载中」） */
  loaded: Ref<boolean>;
  refreshing: Ref<boolean>;
  refresh(): Promise<void>;
  /** 启动可见期轮询；返回停止函数（行卸载调用） */
  start(rpc: Pick<RpcClientFace, 'call'>): () => void;
  tickets: ComputedRef<WireTicket[]>;
  /** 等人中票数（活动栏徽章源） */
  waitingCount: ComputedRef<number>;
  /** 会话 → 票（身份 chip / 输入 chip：该会话属于哪张票） */
  ticketOf(conversationId: string): WireTicket | undefined;
  /** 会话 → 判定会话索引项（前台树 / 身份 chip 判「这是判定会话」） */
  receptionOf(conversationId: string): TicketsSnapshot['reception'][number] | undefined;
}

export function createTicketsStore(): TicketsStore {
  const snapshot = ref<TicketsSnapshot | null>(null);
  const loaded = ref(false);
  const refreshing = ref(false);
  let inFlight: Promise<void> | null = null;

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
        snapshot.value = await fetchTickets(rpc);
      } finally {
        refreshing.value = false;
        loaded.value = true;
        inFlight = null;
      }
    })();
    return inFlight;
  };

  const tickets = computed(() => snapshot.value?.tickets ?? []);
  const waitingCount = computed(() => tickets.value.filter(isWaiting).length);
  const ticketByConv = computed(() => {
    const map = new Map<string, WireTicket>();
    for (const t of tickets.value) {
      for (const d of t.dispatches) if (!map.has(d.conversationId)) map.set(d.conversationId, t);
    }
    return map;
  });

  let currentRpc: Pick<RpcClientFace, 'call'> | null = null;

  return {
    snapshot, loaded, refreshing, refresh, tickets, waitingCount,
    ticketOf: (conversationId) => ticketByConv.value.get(conversationId),
    receptionOf: (conversationId) => snapshot.value?.reception.find((r) => r.conversationId === conversationId),
    start(rpc) {
      currentRpc = rpc;
      void refresh();
      const timer = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') void refresh();
      }, TICKETS_POLL_MS);
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') void refresh();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
      return () => {
        clearInterval(timer);
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  };
}

/** 行级单例（面板 / 徽章 / chip 共读；随插件 apply 创建——同会话多实例无意义） */
let store: TicketsStore | null = null;
export function ticketsStore(): TicketsStore {
  if (store === null) store = createTicketsStore();
  return store;
}
