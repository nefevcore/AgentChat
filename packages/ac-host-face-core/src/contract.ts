// ============================================================
// ac-host-face-core/src/contract.ts —— 宿主能力面契约词汇
//
// 宿主声明能力（facts/tools/sections），壳 boot 时 discover 按契约装配
// 本地代理（MCP 同构：宿主 = server，壳 = client）。
// 契约内容 = HostFaceRegistry 注册面聚合（贡献行在宿主 apply 内自报
// tools/sections/executor，host-face 行不持有工具清单）；本包只存协议词汇，
// boot 静态面 = 宿主写的契约缓存。
//
// 帧协议复用 ac-envelope-core ipc（长度前缀 JSON），端点 = socketPathFor
// (dataRoot, 'host-face')。帧分四类（kind 判别）：
//   discover   壳→宿主：请求完整契约（响应同 corrId，kind=contract）
//   execute    壳→宿主：远程工具执行请求（响应同 corrId，kind=exec-result）
//   invalidate 宿主→壳：单向通知契约已变（壳收到后重拉 discover）
//   ping       壳→宿主：活性探测（响应 kind=pong）
//   ---- 连接名额机制帧：不是模型工具、不进契约 / 工具路由，宿主行内直接
//   处理（SlotArbiter）。并发的真实约束在提供商侧且额度跨壳共享，壳内本地闸只管
//   本进程——取名额在宿主仲裁才是准确的总量；宿主不可达时壳回落本地闸（fail-open）----
//   slot-acquire  壳→宿主：取连接名额（长挂到准许；响应 kind=slot-result 带 leaseId，
//                 排队中被撤销则 cancelled）
//   slot-release  壳→宿主：归还名额（单向，无回帧；陈旧 leaseId 不在账 = no-op）
//   slot-cancel   壳→宿主：撤销排队（单向——排队中被调用方中止）
//   slot-limit    壳→宿主：连接额度变更（null = 解除）→ 宿主侧按新额度放行排队者
// 多路复用：每帧携带 corrId（壳侧生成，单调递增 + 随机前缀防重启撞号），
// client 按 corrId 分发回帧——同连接可并发多在途请求（IpcClient 单飞语义
// 不满足工具 execute 并发面，故 client 直连 socket 自管分发）。
// ============================================================

/** 远程工具声明（壳侧注册代理的完整参数——与 ToolDefinition 注册面同形） */
export interface HostFaceToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  requiredTags?: string[];
  needPermission?: boolean;
  /**
   * 参数值免卡分流（needPermission:true 时生效；可序列化的 risk 声明——契约
   * 跨 IPC 只传数据不传函数，壳侧 tools-row 据此合成 ToolDefinition.risk）：
   * args[arg] ∈ values 的调用自评 'allow'，其余（缺参 / 未知值）'ask'
   *（fail-closed）。不声明 = 恒 ask（存量等价映射不变）。读写同工具按 action
   * 分流用（schedule：status 免卡，declare/clear 仍审批）。
   */
  allowWhen?: { arg: string; values: string[] };
  /**
   * 声明式门控：`agents` 在场即只对这些 Agent 注册——
   * 否则工具会进每个壳的工具面（host-face-client 在骨架行，全员可见）。
   * 典型场景 = 入向通道四工具只该给判定 Agent。
   */
  gate?: { agents?: string[] };
}

/** 远程段贡献：核心惯例名可缺省 order（回落 SECTION_ORDER 惯例表值）；动态段名须自报 order */
export interface HostFaceSectionSpec {
  /** 段名（缺省 order 回落 SECTION_ORDER 惯例表值、显式 order 优先——与本地段同序；任意名须配 order；注册面内唯一。宿主注册面 contribute 源头校验 boot 期 throw，壳侧拒装为第二道防线） */
  name: string;
  /** 段位（核心惯例名可缺省；动态段必填——[0,900)） */
  order?: number;
  /** 静态文本（段主体）；门控逻辑以 gate 声明式表达 */
  text: string;
  /**
   * 承诺面段：恒真静态文本标记——可安全进壳 boot 静态面
   * （宿主写契约缓存只收 promise 段）。非 promise 段（可能与壳内本地段
   * 撞名的补位段，如 TERMINOLOGY）仅经 discover 活拉——boot 占位会饿死
   * 本地 owner 的 fail-loud 注册（注册须在 boot 期暴露冲突）。
   */
  promise?: boolean;
  /** 声明式门控（AND 语义；缺省 = 恒注入） */
  gate?: {
    /** 全部在场才注入（widenToolsForGating 展开面判定——壳侧执行） */
    toolsAll?: string[];
    /** 任一在场才注入 */
    toolsAny?: string[];
    /** 独立会话不注入（多 Agent 会话知识类；壳侧 singles 判定） */
    notSingle?: boolean;
    /** 只对这些 Agent 注入（判定者专属段——防全员被注入） */
    agents?: string[];
  };
}

/**
 * 执行身份：runId / meta 供入向通道工具锚定（dispatch 读 meta.inboundRequestId
 * 登记配对；reply 按 (conv, runId) 反查）。字段皆可选——存量消费者零改动。
 */
export interface HostToolIdentity {
  agentId?: string;
  conversationId?: string;
  runId?: string;
  meta?: Record<string, unknown>;
}

/**
 * 远程工具执行器（宿主侧贡献行注册形状）：registry 按 tool 名路由到贡献行
 * executor（ctx 用 unknown——core 零 cordis 依赖，宿主行装配时窄化为 cordis
 * Context；身份透传供宿主闸复查）。
 */
export type HostToolExecutor = (
  ctx: unknown,
  args: Record<string, unknown>,
  identity: HostToolIdentity,
) => { ok: boolean; result?: unknown; error?: string } | Promise<{ ok: boolean; result?: unknown; error?: string }>;

/** 宿主能力契约（discover 响应载荷） */
export interface HostFaceContract {
  /** 契约版本（非法结构壳侧拒装并 warn） */
  version: 1;
  /** 远程工具（壳注册代理：schema 原样，execute 转发） */
  tools: HostFaceToolSpec[];
  /** 远程段（壳按具名位注册） */
  sections: HostFaceSectionSpec[];
  /** facts 能力声明：宿主提供 singles/group 注册表查询（壳装配 Shim） */
  facts: Array<'singles' | 'group'>;
}

// ---- 帧形状 ----

export type HostFaceFrame =
  | { kind: 'discover'; corrId: string }
  | { kind: 'execute'; corrId: string; tool: string; args: Record<string, unknown>; agentId?: string; conversationId?: string; runId?: string; meta?: Record<string, unknown> }
  | { kind: 'ping'; corrId: string }
  | { kind: 'invalidate' }
  | { kind: 'contract'; corrId: string; contract: HostFaceContract }
  | { kind: 'exec-result'; corrId: string; ok: boolean; result?: unknown; error?: string }
  | { kind: 'pong'; corrId: string }
  // ---- 连接名额机制帧（见文件头）----
  | { kind: 'slot-acquire'; corrId: string; connection: string; max: number; waiterId: string }
  | { kind: 'slot-result'; corrId: string; leaseId?: string; cancelled?: true }
  | { kind: 'slot-release'; leaseId: string }
  | { kind: 'slot-cancel'; waiterId: string }
  | { kind: 'slot-limit'; connection: string; max: number | null };

/** 帧类别判定（协议面小词表——非法 kind 帧丢弃并计数） */
export function isHostFaceFrame(v: unknown): v is HostFaceFrame {
  if (v === null || typeof v !== 'object') return false;
  const k = (v as { kind?: unknown }).kind;
  return typeof k === 'string' && ['discover', 'execute', 'ping', 'invalidate', 'contract', 'exec-result', 'pong', 'slot-acquire', 'slot-result', 'slot-release', 'slot-cancel', 'slot-limit'].includes(k);
}

/** 回帧的 corrId 提取（invalidate 与 slot-* 单向帧无 corrId → ''；宿主侧回帧构造 / 壳侧分发共用） */
export function corrIdOf(frame: HostFaceFrame): string {
  return 'corrId' in frame ? frame.corrId : '';
}