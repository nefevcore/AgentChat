// ============================================================
// ac-wire-mux/src/rpc.ts —— RpcLayer（cr-2152）
//
// 在 Carrier 之上提供显式错误分类：
//   · 传输故障 → CarrierError（code: disconnected/timeout/refused/protocol）；
//   · 业务失败 → RpcRemoteError（code/message）；
//   · 服务端若返回 {ok, value | error:{code,message}} 信封则统一解包（兼容
//     老路径直接返回结果值）。
// ============================================================
import { CarrierError, RpcRemoteError, type CallOptions, type Carrier } from './types.ts';

/** 解包 RPC 应答信封：{ok:true,value} / {ok:false,error:{code,message}} / 原值直通 */
export function unwrapRpcReply(reply: unknown): unknown {
  if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) return reply;
  const o = reply as Record<string, unknown>;
  if (typeof o.ok !== 'boolean') return reply;
  if (o.ok) {
    if ('value' in o) return o.value;
    if ('result' in o) return o.result;
    return reply;
  }
  const err = o.error;
  if (err !== null && typeof err === 'object') {
    const e = err as { code?: unknown; message?: unknown };
    throw new RpcRemoteError(
      typeof e.code === 'string' && e.code !== '' ? e.code : 'error',
      typeof e.message === 'string' && e.message !== '' ? e.message : 'rpc failed',
    );
  }
  throw new RpcRemoteError('error', typeof err === 'string' && err !== '' ? err : 'rpc failed');
}

export class RpcLayer {
  private readonly carrier: Carrier;

  constructor(carrier: Carrier) {
    this.carrier = carrier;
  }

  /** 一元请求：统一错误分类（业务错/传输错不混淆） */
  async call(endpoint: string, payload?: unknown, opts?: CallOptions): Promise<unknown> {
    let reply: unknown;
    try {
      reply = await this.carrier.call(endpoint, payload, opts);
    } catch (err) {
      if (err instanceof CarrierError || err instanceof RpcRemoteError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new CarrierError('disconnected', msg);
    }
    return unwrapRpcReply(reply);
  }
}
