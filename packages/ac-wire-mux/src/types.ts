// ============================================================
// ac-wire-mux/src/types.ts —— 传输分层契约（cr-2152）
//
// 借鉴 dsh-go 的结构（不复制代码）：
//   Carrier（物理传输抽象：一元 call + openLink）
//     → RpcLayer（业务错误 RpcRemoteError vs 传输错误 CarrierError）
//     → MuxLayer（一条链路多逻辑流：open/item/end/cancel + ready 世代）
//     → MuxClient（高层业务门面）
// 本机回环 / Relay 隧道 / 未来 SSH/LAN 都实现同一个 Carrier，业务层不感知传输。
// ============================================================

/** 传输错误（管道故障：断连/超时/拒绝/协议破坏）——与业务错误分离 */
export class CarrierError extends Error {
  readonly code: 'disconnected' | 'timeout' | 'refused' | 'protocol';
  /** 可重试（瞬时管道故障） */
  readonly transient: boolean;
  constructor(code: CarrierError['code'], message: string, transient?: boolean) {
    super(message);
    this.name = 'CarrierError';
    this.code = code;
    this.transient = transient ?? (code === 'timeout' || code === 'disconnected');
  }
}

/** 业务错误（对端返回 {ok:false,error:{code,message}}） */
export class RpcRemoteError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RpcRemoteError';
    this.code = code;
  }
}

export interface CallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LinkFrame {
  type: string;
  data?: Record<string, unknown>;
  /** 可选世代号（与 ready 世代比较，旧世代帧丢弃） */
  generation?: number;
}

/** 物理链路（Mux 在其上复用逻辑流） */
export interface MuxLink {
  send(frame: LinkFrame): void;
  close(): void;
  onMessage(handler: (frame: LinkFrame) => void): () => void;
  onClose(handler: (reason: string) => void): () => void;
}

/** 物理传输抽象：本机/Relay/SSH/LAN 同接口 */
export interface Carrier {
  /** 一元请求（返回业务值；传输失败抛 CarrierError） */
  call(endpoint: string, payload?: unknown, opts?: CallOptions): Promise<unknown>;
  /** 打开一条可复用逻辑流链路（长连接） */
  openLink(): Promise<MuxLink>;
}
