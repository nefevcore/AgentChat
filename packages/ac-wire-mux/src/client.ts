// ============================================================
// ac-wire-mux/src/client.ts —— MuxClient 高层业务门面（cr-2152）
//
// 把 Carrier + RpcLayer + MuxLayer 组合成业务客户端：业务层只依赖
// MuxClient（不感知传输是回环/Relay/SSH/LAN）。
// ============================================================
import { RpcLayer } from './rpc.ts';
import { MuxLayer, type MuxStream, type MuxStreamOptions } from './mux.ts';
import type { CallOptions, Carrier } from './types.ts';

export interface FollowHandle {
  stream: MuxStream;
  /** 首帧快照（session/follow 的首 item） */
  snapshot: Promise<unknown>;
}

export class MuxClient {
  readonly rpc: RpcLayer;
  readonly mux: MuxLayer;

  constructor(carrier: Carrier, mux: MuxLayer) {
    this.rpc = new RpcLayer(carrier);
    this.mux = mux;
  }

  /** 连接一门 Carrier：开链路 → 等 mux ready → 返回客户端 */
  static async connect(carrier: Carrier, opts: { readyTimeoutMs?: number } = {}): Promise<{ client: MuxClient; ready: Awaited<ReturnType<MuxLayer['ready']>> }> {
    const link = await carrier.openLink();
    const mux = new MuxLayer(link, opts);
    const ready = await mux.ready();
    return { client: new MuxClient(carrier, mux), ready };
  }

  call(endpoint: string, payload?: unknown, opts?: CallOptions): Promise<unknown> {
    return this.rpc.call(endpoint, payload, opts);
  }

  openStream(endpoint: string, payload?: unknown, opts?: MuxStreamOptions): Promise<MuxStream> {
    return this.mux.openStream(endpoint, payload, opts);
  }

  /** 收集一条逻辑流的全部 item（大载荷分块/流式结果便捷面） */
  async collectStream(endpoint: string, payload?: unknown, opts?: MuxStreamOptions & { timeoutMs?: number }): Promise<unknown[]> {
    const stream = await this.openStream(endpoint, payload, opts);
    return stream.collect(opts?.timeoutMs);
  }

  /**
   * session/follow：打开 follow 流并取首帧 snapshot（协议约束：首帧必须是
   * snapshot，携带 cursor/latestSeq；后续 item 按 seq 连续应用，校验交 FollowGuard）。
   */
  async follow(sessionId: string, opts?: MuxStreamOptions): Promise<FollowHandle> {
    const stream = await this.openStream('session/follow', { sessionId }, opts);
    const snapshot = new Promise<unknown>((resolve, reject) => {
      const offItem = stream.onItem((payload) => {
        offItem();
        offEnd();
        offErr();
        resolve(payload);
      });
      const offEnd = stream.onEnd(() => {
        offItem();
        offEnd();
        offErr();
        reject(new Error('session/follow ended before snapshot'));
      });
      const offErr = stream.onError((err) => {
        offItem();
        offEnd();
        offErr();
        reject(err);
      });
    });
    return { stream, snapshot };
  }

  close(): void {
    this.mux.close();
  }
}
