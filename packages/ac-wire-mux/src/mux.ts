// ============================================================
// ac-wire-mux/src/mux.ts —— MuxLayer（单链路多逻辑流 + 世代 + 取消，cr-2152）
//
// 帧协议（与旧 rpc/call 共存，按 type 分流）：
//   client → server: mux/open {streamId, endpoint, payload}
//                    mux/item {streamId, payload}
//                    mux/end  {streamId}
//                    mux/cancel {streamId, reason?}
//   server → client: mux/ready {protocol, clientId, generation, caps?}
//                    mux/item {streamId, payload, seq?}
//                    mux/end  {streamId}
//                    mux/error {streamId, code, message}
// 不变量：
//   · 每条新 link 首帧必须是 mux/ready（超时默认 15s → CarrierError timeout）；
//   · 新世代建立后旧世代（frame.generation < 当前）帧一律丢弃；
//   · link 关闭/换代 → 全部在途流以 transient 错误收束（不静默挂死）；
//   · 逻辑流支持取消（mux/cancel 上行 + 本地等待者立即拒绝）。
// ============================================================
import { CarrierError, type LinkFrame, type MuxLink } from './types.ts';

export const MUX_PROTOCOL_VERSION = 1;
export const MUX_READY_TIMEOUT_MS = 15_000;

export interface MuxReady {
  protocol: number;
  clientId: string;
  generation: number;
  caps: string[];
}

export interface MuxStreamOptions {
  /** 等待首个 item/end 的超时（缺省不设；ready 另计） */
  timeoutMs?: number;
}

type ItemListener = (payload: unknown) => void;
type EndListener = () => void;
type ErrorListener = (err: CarrierError) => void;

/**
 * 逻辑流：服务端 item 推送 → 事件监听 / 异步迭代；支持上行 item/end 与取消。
 */
export class MuxStream {
  readonly streamId: string;
  readonly endpoint: string;
  private readonly send: (frame: LinkFrame) => void;
  private readonly generation: number;
  private queue: unknown[] = [];
  private ended = false;
  private failure: CarrierError | null = null;
  private waiters: Array<{ resolve: (v: IteratorResult<unknown>) => void; reject: (e: unknown) => void }> = [];
  private itemListeners = new Set<ItemListener>();
  private endListeners = new Set<EndListener>();
  private errorListeners = new Set<ErrorListener>();
  private onFirstResponse: (() => void) | null = null;
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    streamId: string,
    endpoint: string,
    generation: number,
    send: (frame: LinkFrame) => void,
    opts: MuxStreamOptions = {},
  ) {
    this.streamId = streamId;
    this.endpoint = endpoint;
    this.generation = generation;
    this.send = send;
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      this.firstTimer = setTimeout(() => {
        this.firstTimer = null;
        if (!this.ended && this.failure === null && this.queue.length === 0) {
          this.fail(new CarrierError('timeout', `mux stream timeout: ${endpoint}`));
        }
      }, opts.timeoutMs);
    }
  }

  /** 内部：挂首个响应回调（由 MuxLayer.openStream 等待） */
  setFirstResponse(cb: () => void): void {
    this.onFirstResponse = cb;
  }

  private firstSeen(): void {
    if (this.firstTimer !== null) {
      clearTimeout(this.firstTimer);
      this.firstTimer = null;
    }
    const cb = this.onFirstResponse;
    this.onFirstResponse = null;
    cb?.();
  }

  onItem(fn: ItemListener): () => void {
    this.itemListeners.add(fn);
    return () => { this.itemListeners.delete(fn); };
  }

  onEnd(fn: EndListener): () => void {
    this.endListeners.add(fn);
    return () => { this.endListeners.delete(fn); };
  }

  onError(fn: ErrorListener): () => void {
    this.errorListeners.add(fn);
    return () => { this.errorListeners.delete(fn); };
  }

  /** 服务端下行 item（由 MuxLayer 路由） */
  pushItem(payload: unknown): void {
    if (this.ended || this.failure !== null) return;
    this.firstSeen();
    this.queue.push(payload);
    for (const fn of [...this.itemListeners]) {
      try { fn(payload); } catch { /* 监听者异常不殃及流 */ }
    }
    this.flushWaiters();
  }

  /** 服务端 end（由 MuxLayer 路由） */
  pushEnd(): void {
    if (this.ended || this.failure !== null) return;
    this.firstSeen();
    this.ended = true;
    for (const fn of [...this.endListeners]) {
      try { fn(); } catch { /* ignore */ }
    }
    this.flushWaiters();
  }

  /** 服务端 error / link 关闭（由 MuxLayer 路由） */
  fail(err: CarrierError): void {
    if (this.ended || this.failure !== null) return;
    this.firstSeen();
    this.failure = err;
    if (this.firstTimer !== null) { clearTimeout(this.firstTimer); this.firstTimer = null; }
    for (const fn of [...this.errorListeners]) {
      try { fn(err); } catch { /* ignore */ }
    }
    for (const w of this.waiters.splice(0)) w.reject(err);
    this.waiters = [];
  }

  private flushWaiters(): void {
    while (this.waiters.length > 0) {
      const w = this.waiters[0];
      if (this.queue.length > 0) {
        this.waiters.shift();
        w.resolve({ value: this.queue.shift(), done: false });
      } else if (this.ended) {
        this.waiters.shift();
        w.resolve({ value: undefined, done: true });
      } else if (this.failure) {
        this.waiters.shift();
        w.reject(this.failure);
      } else {
        break;
      }
    }
  }

  /** 上行一条 item（客户端 → 服务端） */
  sendItem(payload: unknown): void {
    if (this.closed || this.ended) throw new CarrierError('disconnected', 'mux stream closed');
    this.send({ type: 'mux/item', generation: this.generation, data: { streamId: this.streamId, payload } });
  }

  /** 上行半关闭 */
  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.send({ type: 'mux/end', generation: this.generation, data: { streamId: this.streamId } });
  }

  /** 取消流（上行 mux/cancel + 本地立即失败） */
  cancel(reason = 'cancelled'): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.send({ type: 'mux/cancel', generation: this.generation, data: { streamId: this.streamId, reason } });
    } catch { /* 链路已断 */ }
    this.fail(new CarrierError('disconnected', `mux stream cancelled: ${reason}`));
  }

  /** 收集全部 item 直到 end（支持超时/取消） */
  async collect(timeoutMs?: number): Promise<unknown[]> {
    const out: unknown[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const iter = this[Symbol.asyncIterator]();
    try {
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => this.cancel('collect-timeout'), timeoutMs);
      }
      for (;;) {
        const r = await iter.next();
        if (r.done) break;
        out.push(r.value);
      }
      return out;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<unknown> {
    for (;;) {
      if (this.queue.length > 0) {
        yield this.queue.shift();
        continue;
      }
      if (this.failure !== null) throw this.failure;
      if (this.ended) return;
      const next = await new Promise<IteratorResult<unknown>>((resolve, reject) => {
        this.waiters.push({ resolve, reject });
      });
      if (next.done) return;
      yield next.value;
    }
  }
}

export class MuxLayer {
  private link: MuxLink;
  private readonly readyTimeoutMs: number;
  private seq = 0;
  private readyInfo: MuxReady | null = null;
  private readyPromise: Promise<MuxReady>;
  private resolveReady!: (r: MuxReady) => void;
  private rejectReady!: (e: unknown) => void;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private streams = new Map<string, MuxStream>();
  private unsubs: Array<() => void> = [];
  private closed = false;
  private linkAlive = true;
  /** 单调递增世代（重连换代） */
  private generationCounter = 0;

  constructor(link: MuxLink, opts: { readyTimeoutMs?: number } = {}) {
    this.link = link;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? MUX_READY_TIMEOUT_MS;
    this.readyPromise = new Promise<MuxReady>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.attach(link);
  }

  private attach(link: MuxLink): void {
    this.linkAlive = true;
    this.unsubs.push(link.onMessage((frame) => this.onFrame(frame)));
    this.unsubs.push(link.onClose((reason) => this.onLinkClose(reason)));
    if (this.readyTimer !== null) clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.readyInfo === null) {
        this.rejectReady(new CarrierError('timeout', 'mux ready timeout'));
      }
    }, this.readyTimeoutMs);
  }

  /** 等待首帧 mux/ready（世代/timeout 不变量） */
  ready(): Promise<MuxReady> {
    return this.readyPromise;
  }

  get readyInfoOrNull(): MuxReady | null {
    return this.readyInfo;
  }

  get generation(): number {
    return this.readyInfo?.generation ?? 0;
  }

  private onFrame(frame: LinkFrame): void {
    if (frame.type === 'mux/ready') {
      if (this.readyInfo !== null) return;
      const d = frame.data ?? {};
      const protocol = typeof d.protocol === 'number' ? d.protocol : 0;
      if (protocol !== MUX_PROTOCOL_VERSION) {
        this.rejectReady(new CarrierError('protocol', `unsupported mux protocol: ${protocol}`));
        return;
      }
      const generation = typeof d.generation === 'number' ? d.generation : ++this.generationCounter;
      const caps = Array.isArray(d.caps) ? d.caps.filter((c): c is string => typeof c === 'string') : [];
      this.readyInfo = {
        protocol,
        clientId: typeof d.clientId === 'string' ? d.clientId : '',
        generation,
        caps,
      };
      if (this.readyTimer !== null) { clearTimeout(this.readyTimer); this.readyTimer = null; }
      this.generationCounter = Math.max(this.generationCounter, generation);
      this.resolveReady(this.readyInfo);
      return;
    }
    // 世代守卫：旧世代帧一律丢弃（ready 前无当前世代 → 丢弃控制/数据帧）
    if (this.readyInfo === null) return;
    if (frame.generation !== undefined && frame.generation < this.readyInfo.generation) return;
    const data = frame.data ?? {};
    const streamId = typeof data.streamId === 'string' ? data.streamId : '';
    if (frame.type === 'mux/item') {
      this.streams.get(streamId)?.pushItem(data.payload);
    } else if (frame.type === 'mux/end') {
      this.streams.get(streamId)?.pushEnd();
      this.streams.delete(streamId);
    } else if (frame.type === 'mux/error') {
      const code = typeof data.code === 'string' ? data.code : 'protocol';
      const msg = typeof data.message === 'string' ? data.message : 'mux stream error';
      const err = new CarrierError(code === 'refused' ? 'refused' : 'protocol', msg, false);
      this.streams.get(streamId)?.fail(err);
      this.streams.delete(streamId);
    }
  }

  private onLinkClose(reason: string): void {
    if (this.closed) return;
    this.linkAlive = false;
    const err = new CarrierError('disconnected', `mux link closed: ${reason}`);
    if (this.readyInfo === null) this.rejectReady(err);
    for (const s of this.streams.values()) s.fail(err);
    this.streams.clear();
  }

  /** 打开逻辑流（ready 之前调用会等待就绪） */
  async openStream(endpoint: string, payload?: unknown, opts: MuxStreamOptions = {}): Promise<MuxStream> {
    if (this.closed || !this.linkAlive) throw new CarrierError('disconnected', 'mux link closed');
    const ready = await this.ready();
    const streamId = `s${++this.seq}-${Date.now().toString(36)}`;
    const stream = new MuxStream(
      streamId,
      endpoint,
      ready.generation,
      (frame) => this.link.send(frame),
      opts,
    );
    this.streams.set(streamId, stream);
    this.link.send({
      type: 'mux/open',
      generation: ready.generation,
      data: { streamId, endpoint, ...(payload !== undefined ? { payload } : {}) },
    });
    return stream;
  }

  /**
   * 换代重连：接入新 link，等待新 ready（若 link 已发送 ready 则同步完成），
   * 旧世代在途流统一以 transient 错误收束。
   */
  async reconnect(newLink: MuxLink): Promise<MuxReady> {
    for (const s of this.streams.values()) {
      s.fail(new CarrierError('disconnected', 'mux reconnect: generation superseded', true));
    }
    this.streams.clear();
    for (const u of this.unsubs.splice(0)) {
      try { u(); } catch { /* ignore */ }
    }
    this.readyInfo = null;
    this.readyPromise = new Promise<MuxReady>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.link = newLink;
    this.attach(newLink);
    return this.readyPromise;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const u of this.unsubs.splice(0)) {
      try { u(); } catch { /* ignore */ }
    }
    if (this.readyTimer !== null) { clearTimeout(this.readyTimer); this.readyTimer = null; }
    for (const s of this.streams.values()) s.fail(new CarrierError('disconnected', 'mux layer closed'));
    this.streams.clear();
    try { this.link.close(); } catch { /* ignore */ }
  }

  openStreamCount(): number {
    return this.streams.size;
  }
}
