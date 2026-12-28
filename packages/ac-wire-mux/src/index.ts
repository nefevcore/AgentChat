// ============================================================
// ac-wire-mux —— 移动端传输协议分层纯库（cr-2152 / cr-2153）
// Carrier / RpcLayer / MuxLayer / MuxClient + 大载荷分片与 Range 工具。
// ============================================================
export {
  CarrierError, RpcRemoteError,
  type CallOptions, type LinkFrame, type MuxLink, type Carrier,
} from './types.ts';
export { RpcLayer, unwrapRpcReply } from './rpc.ts';
export {
  MuxLayer, MuxStream, MUX_PROTOCOL_VERSION, MUX_READY_TIMEOUT_MS,
  type MuxReady, type MuxStreamOptions,
} from './mux.ts';
export { MuxClient, type FollowHandle } from './client.ts';
export {
  MuxServer,
  type MuxServerOptions, type MuxStreamContext, type MuxStreamHandler,
} from './server.ts';
export {
  DEFAULT_CHUNK_SIZE, MAX_CHUNK_BYTES,
  bytesToBase64Url, base64UrlToBytes, encodeChunks, ChunkAssembler,
  parseRangeHeader, formatRangeHeader, planResume, pullChunkedStream,
  type ParsedRange, type ChunkStreamHandle, type PullChunkedOptions,
} from './chunk.ts';
