// ============================================================
// ac-wire-mux/src/server.ts —— MuxLayer 服务端（核心端路由，cr-2158）
//
// 与 client 侧 MuxLayer 同帧形（mux/ready|open|item|end|cancel|error）：
//   · 连接上线时 emitReady() 下发 mux/ready（世代号由调用方单调递增）；
//   · 上行 mux/open {streamId, endpoint, payload} → handle 处理器逐条
//     ctx.item 推送，完成自动 mux/end；异常回 mux/error；
//   · mux/cancel 立即 abort 处理器并丢弃后续 item（不发帧）；
//   · 旧世代帧（frame.generation < 本世代）一律丢弃；
//   · 并发流上限 maxStreams（超限回 mux/error code='refused'）。
// 纯类零依赖（不碰网络/不碰 cordis）——可独立单测；链路收发由调用方注入。
// ============================================================
import type { LinkFrame } from './types.ts';
import { MUX_PROTOCOL_VERSION } from './mux.ts';

/** 服务端逻辑流上下文（处理器经它推送 item / 观察取消） */
export interface MuxStreamContext {
  readonly streamId: string;
  readonly endpoint: string;
  readonly signal: AbortSignal;
  /** 已取消或已收束——后续 item 调用被忽略 */
  readonly aborted: boolean;
  /** 推送一条 item（取消后静默忽略；返回是否实际发送） */
  item(payload: unknown): boolean;
}

export type MuxStreamHandler = (payload: unknown, ctx: MuxStreamContext) => Promise<void> | void;

export interface MuxServerOptions {
  /** 下发一帧（调用方负责加密/线路投递；发送失败应静默吞） */
  send: (frame: LinkFrame) => void;
  /** mux/open 的路由处理器（按 endpoint 分发） */
  handle: MuxStreamHandler;
  /** 连接世代号（每次上线/重连由调用方单调递增） */
  generation: number;
  clientId?: string;
  caps?: string[];
  /** 并发逻辑流上限（缺省 16） */
  maxStreams?: number;
}

interface ActiveStream {
  closed: boolean;
  controller: AbortController;
}

const DEFAULT_MAX_STREAMS = 16;

export class MuxServer {
  private readonly sendFrame: (frame: LinkFrame) => void;
  private readonly handler: MuxStreamHandler;
  private readonly generation: number;
  private readonly clientId: string;
  private readonly caps: string[];
  private readonly maxStreams: number;
  private readonly streams = new Map<string, ActiveStream>();
  private readySent = false;

  constructor(opts: MuxServerOptions) {
    this.sendFrame = opts.send;
    this.handler = opts.handle;
    this.generation = opts.generation;
    this.clientId = opts.clientId ?? 'core';
    this.caps = opts.caps ?? ['stream', 'follow'];
    this.maxStreams = opts.maxStreams ?? DEFAULT_MAX_STREAMS;
  }

  /** 下发 mux/ready（连接上线时调用；重复调用幂等） */
  emitReady(): void {
    if (this.readySent) return;
    this.readySent = true;
    this.sendFrame({
      type: 'mux/ready',
      generation: this.generation,
      data: {
        protocol: MUX_PROTOCOL_VERSION,
        clientId: this.clientId,
        generation: this.generation,
        caps: [...this.caps],
      },
    });
  }

  /** 处理一条上行帧；返回 true = 属于 mux 命名空间且已消费 */
  handleFrame(frame: LinkFrame): boolean {
    if (!frame.type.startsWith('mux/')) return false;
    // 客户端不发 ready / item 上行——当前服务端处理器模型不消费客户端上行数据
    if (frame.type !== 'mux/open' && frame.type !== 'mux/cancel') return true;
    if (frame.generation !== undefined && frame.generation < this.generation) return true;
    const data = frame.data ?? {};
    const streamId = typeof data.streamId === 'string' ? data.streamId : '';
    if (!streamId) return true;
    if (frame.type === 'mux/cancel') {
      this.cancelStream(streamId);
      return true;
    }
    // 帧竞态早于 emitReady：先补发 ready 保持首帧不变量
    if (!this.readySent) this.emitReady();
    if (this.streams.has(streamId)) {
      this.sendError(streamId, 'protocol', 'duplicate streamId');
      return true;
    }
    if (this.streams.size >= this.maxStreams) {
      this.sendError(streamId, 'refused', 'too many concurrent streams');
      return true;
    }
    const endpoint = typeof data.endpoint === 'string' ? data.endpoint : '';
    this.openStream(streamId, endpoint, data.payload);
    return true;
  }

  private openStream(streamId: string, endpoint: string, payload: unknown): void {
    const controller = new AbortController();
    const state: ActiveStream = { closed: false, controller };
    this.streams.set(streamId, state);
    const ctx: MuxStreamContext = {
      streamId,
      endpoint,
      signal: controller.signal,
      get aborted() { return state.closed || controller.signal.aborted; },
      item: (p: unknown) => {
        if (state.closed || controller.signal.aborted) return false;
        this.sendFrame({
          type: 'mux/item',
          generation: this.generation,
          data: { streamId, payload: p },
        });
        return true;
      },
    };
    void Promise.resolve()
      .then(() => this.handler(payload, ctx))
      .then(() => {
        if (state.closed) return;
        state.closed = true;
        this.streams.delete(streamId);
        this.sendFrame({ type: 'mux/end', generation: this.generation, data: { streamId } });
      })
      .catch((err: unknown) => {
        if (state.closed) return;
        state.closed = true;
        this.streams.delete(streamId);
        const msg = err instanceof Error ? err.message : String(err);
        this.sendError(streamId, 'protocol', msg);
      });
  }

  private sendError(streamId: string, code: string, message: string): void {
    this.sendFrame({
      type: 'mux/error',
      generation: this.generation,
      data: { streamId, code, message },
    });
  }

  private cancelStream(streamId: string): void {
    const s = this.streams.get(streamId);
    if (!s) return;
    s.closed = true;
    this.streams.delete(streamId);
    s.controller.abort();
  }

  /** 链路关闭：取消全部在途流（不发帧——链路已断） */
  close(): void {
    for (const s of this.streams.values()) {
      s.closed = true;
      s.controller.abort();
    }
    this.streams.clear();
  }

  activeCount(): number {
    return this.streams.size;
  }

  get gen(): number {
    return this.generation;
  }
}
