// ============================================================
// ac-client-runtime/src/rpc.ts —— 客户端 RPC 契约面
//
// 行 client 半边调宿主 RPC 的统一面（契约归属：接口住运行时包，
// 实现由 webui 宿主装载——wireRpc 单例的薄壳服务）。行 client 不
// import webui 内部模块，只依赖本契约 + inject 声明。
// ============================================================

/** 宿主 RPC 调用面（webui 宿主实现：'rpc' 服务） */
export interface RpcClientFace {
  /**
   * 调用宿主 RPC 方法（与 wireRpc.call 同语义：等连接 + 60s 缺省超时）。
   * requestId/timeoutMs 可选透传（长 run 专属超时——conversation/deliver
   * 整轮收束语义；最小桩实现可忽略）。
   */
  call<T>(method: string, params?: unknown, requestId?: string, timeoutMs?: number): Promise<T>;
  /**
   * 订阅宿主事件帧（线帧直转，type = 事件名、args = 参数序——行 client
   * 域投影的刷新时机面；事件词汇 cordis 化留待后续分层）。
   * @returns 撤销订阅的 disposer
   */
  onEvent(handler: (type: string, args: unknown[]) => void): () => void;
  /**
   * 连接建立回调（conversation 核心的 wire 生命周期面——
   * 重连后的恢复链；可选成员：最小桩实现（测试 rpcStub）无需提供）。
   * @returns 撤销订阅的 disposer（实现无 disposer 时可返回 noop）
   */
  onOpen?(handler: () => void): () => void;
  /**
   * RPC ack 帧回调（conversation 核心的在途请求对账面；
   * 可选成员：最小桩实现无需提供）。载荷 = 线 ack 帧（requestId/kind/info）。
   * @returns 撤销订阅的 disposer
   */
  onAck?(handler: (ack: { requestId: string; kind: string; info?: Record<string, unknown> }) => void): () => void;
  /**
   * 当前连接态（conversation 视图半边：连接条初值——纯事件回调
   * 永不回放「已开」现态，注册顺序竞态防线）。可选成员：桩可省略——
   * 缺省按已连接处理（离线桩不误显断连条）。
   */
  connected?(): boolean;
  /**
   * 连接断开回调（与 onOpen 对偶；可选成员——最小桩实现无需提供）。
   * @returns 撤销订阅的 disposer
   */
  onClose?(handler: () => void): () => void;
  /**
   * 全量对账回调（宿主换代重启：WS_READY epoch 变化的重连——区别于
   * 普通 onOpen；断连窗口的帧全部不可追，订阅方须全量对账而非增量 resync）。
   * 同面也承载页内人工刷新（reconcile）——回调须幂等全量重拉，
   * 不得假设宿主已重启。可选成员（桩实现无需提供）。
   * @returns 撤销订阅的 disposer
   */
  onEpoch?(handler: () => void): () => void;
  /**
   * 页内全量对账请求（会话页刷新钮 / 右键菜单项）：触发 onEpoch
   * 订阅面——与宿主换代同一条恢复链，各域幂等重拉。不触发 onOpen：重连的
   * 直播断供收口（feed 关流式占位等）不适用于 run 在途的人工刷新。可选成员。
   */
  reconcile?(): void;
  /**
   * 单向上行（无应答语义）：宿主侧按 RPC method 'type' 收（线形 rpc/call，params
   * = { args }；实现自铸每拍不同的 requestId 且不登记应答——回执静默丢弃）。
   * 消费面 = 周期性软态上报（cr-2120 panel/presence 面板在场回报——丢一拍由
   * 下一拍补齐）。实现语义：未连接即静默丢弃，不入重连队列。可选成员（桩
   * 实现可省略——省略 = 该上报面不存在，消费方不得依赖送达）。
   */
  notify?(type: string, args: unknown[]): void;
}

declare module './context.ts' {
  interface ClientContext {
    /** 宿主 RPC 调用面（webui 宿主提供；行 client 半边 inject 消费） */
    rpc: RpcClientFace;
  }
}
