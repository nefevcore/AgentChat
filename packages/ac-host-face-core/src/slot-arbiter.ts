// ============================================================
// ac-host-face-core/src/slot-arbiter.ts —— 连接名额仲裁（cr-2009）
//
// 宿主进程内的跨壳信号量：同一连接（提供商 / 账号）的模型并发额度只有一份，而
// 各壳进程内的本地闸（ac-llm LlmService）各自计——总量 = Σ各壳（cr-2008 的显式
// 缩水）。本仲裁器按连接记在途与排队（FIFO），壳经 host-face 机制帧取 / 还名额；
// peer = 壳连接（socket），断连即回收它的全部在途名额与排队——壳硬死不会把连接
// 永久占满。纯库：零 cordis / 零 net 依赖，peer 泛型由宿主行传入。
// 不变量：在途数或额度每次变化后 drain（与 ac-llm 本地闸同款）——被唤醒者的在途
// 由 drain 记（自己不加，避免双计）。内存态：宿主换代即清零（壳的陈旧 release 不在
// 账 = no-op；换代窗口内在途流不受宿主计——短暂超额由 429 退避兜底）。
// ============================================================

interface SlotWaiter<Peer> {
  peer: Peer;
  waiterId: string;
  resolve: (leaseId: string | null) => void;
}

interface SlotState<Peer> {
  /** 连接额度（undefined = 不限）；最新视角胜——acquire 携带的 max 与 slot-limit 帧同一写口 */
  max: number | undefined;
  inflight: number;
  queue: Array<SlotWaiter<Peer>>;
}

export class SlotArbiter<Peer = unknown> {
  private readonly states = new Map<string, SlotState<Peer>>();
  private readonly leases = new Map<string, { connection: string; peer: Peer }>();
  private readonly cancels = new Map<string, () => void>();
  private seq = 0;
  /** 名额 id 的实例随机前缀——宿主换代后不与旧代撞号 */
  private readonly nonce = Math.random().toString(36).slice(2, 8);

  /**
   * 取名额：未超额即准（resolve leaseId）；超额排队直到释放 / 调额度后 drain 准许，
   * 或被 cancel / peer 回收（resolve null）。max 为正整数时刷新连接额度（先按新额度
   * 放行既有排队者，再判本请求——FIFO 不被后来者插队）。
   */
  acquire(connection: string, max: number | undefined, peer: Peer, waiterId: string): Promise<string | null> {
    const st = this.stateOf(connection);
    if (typeof max === 'number' && Number.isInteger(max) && max > 0 && st.max !== max) {
      st.max = max;
      this.drain(connection);
    }
    if (st.max === undefined || st.inflight < st.max) return Promise.resolve(this.issue(connection, peer));
    return new Promise((resolve) => {
      const waiter: SlotWaiter<Peer> = { peer, waiterId, resolve };
      st.queue.push(waiter);
      this.cancels.set(waiterId, () => {
        const i = st.queue.indexOf(waiter);
        if (i < 0) return;
        st.queue.splice(i, 1);
        this.cancels.delete(waiterId);
        resolve(null);
      });
    });
  }

  /** 归还名额（陈旧 leaseId = no-op）→ 释放即放行队首 */
  release(leaseId: string): void {
    const lease = this.leases.get(leaseId);
    if (lease === undefined) return;
    this.leases.delete(leaseId);
    this.shrink(lease.connection);
    this.drain(lease.connection);
  }

  /** 撤销排队（排队中被调用方中止） */
  cancel(waiterId: string): void {
    this.cancels.get(waiterId)?.();
  }

  /** 连接额度变更（undefined = 解除）→ 按新额度放行排队者 */
  setLimit(connection: string, max: number | undefined): void {
    this.stateOf(connection).max = max;
    this.drain(connection);
  }

  /** peer 断连：回收它的全部在途名额、撤销它的排队（resolve null），再按各连接额度放行他人 */
  dropPeer(peer: Peer): void {
    const touched = new Set<string>();
    for (const [leaseId, lease] of this.leases) {
      if (lease.peer !== peer) continue;
      this.leases.delete(leaseId);
      this.shrink(lease.connection);
      touched.add(lease.connection);
    }
    for (const [connection, st] of this.states) {
      const mine = st.queue.filter((w) => w.peer === peer);
      if (mine.length === 0) continue;
      st.queue = st.queue.filter((w) => w.peer !== peer);
      for (const w of mine) {
        this.cancels.delete(w.waiterId);
        w.resolve(null);
      }
      touched.add(connection);
    }
    for (const connection of touched) this.drain(connection);
  }

  private stateOf(connection: string): SlotState<Peer> {
    let st = this.states.get(connection);
    if (st === undefined) {
      st = { max: undefined, inflight: 0, queue: [] };
      this.states.set(connection, st);
    }
    return st;
  }

  /** 签发名额（在途 +1） */
  private issue(connection: string, peer: Peer): string {
    const leaseId = 'slot-' + this.nonce + '-' + (++this.seq).toString(36);
    this.stateOf(connection).inflight += 1;
    this.leases.set(leaseId, { connection, peer });
    return leaseId;
  }

  private shrink(connection: string): void {
    const st = this.states.get(connection);
    if (st !== undefined) st.inflight = Math.max(0, st.inflight - 1);
  }

  /** 按当前额度放行排队者（额度解除 = 全放） */
  private drain(connection: string): void {
    const st = this.states.get(connection);
    if (st === undefined) return;
    while (st.queue.length > 0 && (st.max === undefined || st.inflight < st.max)) {
      const w = st.queue.shift()!;
      this.cancels.delete(w.waiterId);
      w.resolve(this.issue(connection, w.peer));
    }
  }
}
