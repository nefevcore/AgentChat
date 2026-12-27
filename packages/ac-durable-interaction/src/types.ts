// ============================================================
// ac-durable-interaction/src/types.ts —— 通用持久化交互契约
//
// 语义（durable suspension / resumable interaction 模式）：
//   · open 先落盘意图，再允许发生外部可见动作（弹窗/回调/审批）
//   · reply 先落盘回答，再允许推进执行
//   · 恢复方按 state 对账：pending 继续等 / answered 幂等续跑 / closed 已终止
// ============================================================

/** 无损 JSON 值（store 只接受可 JSON 序列化的 payload/answer） */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** 交互生命周期状态机：pending → answered → closed */
export type DurableInteractionState = 'pending' | 'answered' | 'closed';

/**
 * 无人场景无回音兜底超时（毫秒）：approval 侧 open 时记入
 * payload.noReplyDeadlineMs，等待轮询超龄即 close('timeout')，由 closed 支线
 * 按拒处（fail-closed：无人 = 不执行）。期间任何作答先到先得（reply 落盘即
 * answered，超时 close 对 answered 幂等空操作）。ask 侧不使用（提问后 run
 * 收束、等人无期限）。
 */
export const NO_REPLY_TIMEOUT_MS = 10 * 60 * 1000;

/** 打开一个持久化暂停点时提供的意图信息 */
export interface DurableInteractionInput {
  /** 路由/会话身份（业务方自己定义，如 conversationId / orderId / workflowId） */
  key: string;
  /** 交互种类（如 ask_questions / approval / webhook；恢复方据此选择处理方式） */
  kind: string;
  /** 展示/处理所需的完整数据（问题、选项、回调参数等） */
  payload: JsonValue;
  /** 与执行点关联的稳定关联键（如 toolCallId / stepId）；恢复对账用 */
  correlationId?: string;
  /** 发起方/属主（如 agentId / userId；可选，便于路由与广播） */
  owner?: string;
  /** 截止时间（epoch ms）；缺省 = 永久等待 */
  deadline?: number;
  /** 确定性测试或跨写者协同时指定 id；缺省自动生成 */
  id?: string;
  /**
   * 本 kind 声明的核写口（cr-2119）：'update' = Agent 侧 payload 补丁、'act' = 用户侧
   * 中途动作。缺省空 = 只许 reply（ask / approval / form 的既有语义不变）。
   */
  writes?: DurableInteractionWrite[];
}

/** 核写口词汇 */
export type DurableInteractionWrite = 'update' | 'act';

/** JSON Patch 操作（RFC 6902 子集：add · replace · remove；/arr/- 追加）——update 写口的补丁形 */
export interface DurableInteractionPatchOp {
  op: 'add' | 'replace' | 'remove';
  path: string;
  value?: JsonValue;
}

/** 事件流（append-only）：open → update* / act*（可交错）→ reply → close */
export type DurableInteractionEventType = 'open' | 'update' | 'act' | 'reply' | 'close';

export interface DurableInteractionEvent {
  type: DurableInteractionEventType;
  /** 单调版本：open = 1，其后每个事件 +1（观看端据此判新旧 / 丢弃迟到帧） */
  rev: number;
  at: number;
  /** update：Agent 侧补丁（作用于 payload 投影） */
  patch?: DurableInteractionPatchOp[];
  /** act：用户侧动作（不改 state；经 relayReply 同链回投——唯一进模型的用户动作） */
  action?: JsonValue;
  /** act 幂等键（同 actionId 重放 = duplicate） */
  actionId?: string;
  /** reply：终态回答 */
  answer?: JsonValue;
  /** close：原因 */
  reason?: string;
}

/** update / act 写口的结果（幂等语义） */
export type WriteStatus = 'ok' | 'duplicate' | 'not-found' | 'closed' | 'answered' | 'forbidden' | 'stale';

export interface WriteOutcome {
  status: WriteStatus;
  interaction?: DurableInteraction;
  /** ok 后的最新 rev */
  rev?: number;
}

export interface ActInput {
  action: JsonValue;
  /** 幂等键（缺省不判重） */
  actionId?: string;
  /** 观看端依据的 rev（乐观并发：落后于记录当前 rev 即 stale——先刷新再重放） */
  expectedRev?: number;
}

/** 一条持久化交互记录（append-only store 的投影） */
export interface DurableInteraction {
  id: string;
  key: string;
  kind: string;
  payload: JsonValue;
  state: DurableInteractionState;
  correlationId?: string;
  owner?: string;
  deadline?: number;
  /** 回答内容（state=answered 时存在） */
  answer?: JsonValue;
  /** 关闭原因（state=closed 时存在，如 timeout / aborted / consumed） */
  closedReason?: string;
  createdAt: number;
  updatedAt: number;
  /** 本 kind 声明的核写口（open 时定；存量记录缺席 = 只许 reply） */
  writes?: DurableInteractionWrite[];
  /** 事件流投影（新记录恒含 open 事件；存量旧行缺席 = 事件流前的记录，reply/close 不补写） */
  events?: DurableInteractionEvent[];
  /** 最新事件 rev（= events.at(-1).rev；存量旧行缺席） */
  rev?: number;
}

/** reply 的结果（幂等语义） */
export type ReplyStatus = 'ok' | 'duplicate' | 'not-found' | 'closed';

export interface ReplyOutcome {
  status: ReplyStatus;
  interaction?: DurableInteraction;
  /** duplicate 时返回此前已落盘的回答 */
  answer?: JsonValue;
}

/** list 过滤条件（全部可选） */
export interface DurableInteractionFilter {
  key?: string;
  kind?: string;
  owner?: string;
  correlationId?: string;
  state?: DurableInteractionState;
}

/**
 * 持久化交互 store 最小契约。
 * 实现需保证：
 *   1. open 返回前记录已持久（write-ahead）
 *   2. reply/close 返回前状态已持久
 *   3. 同 id 的 reply 幂等（返回 duplicate + 原回答）
 *   4. 崩溃后重新构造 store 可恢复相同投影
 */
export interface DurableInteractionStore {
  open(input: DurableInteractionInput): DurableInteraction;
  reply(id: string, answer: JsonValue): ReplyOutcome;
  close(id: string, reason?: string): boolean;
  /** Agent 侧 payload 补丁（kind 须声明 'update'；仅 pending；先落盘再返回） */
  update(id: string, patch: DurableInteractionPatchOp[], options?: { expectedRev?: number }): WriteOutcome;
  /** 用户侧中途动作（kind 须声明 'act'；不改 state；actionId 幂等） */
  act(id: string, input: ActInput): WriteOutcome;
  get(id: string): DurableInteraction | undefined;
  list(filter?: DurableInteractionFilter): DurableInteraction[];
  listOpen(filter?: DurableInteractionFilter): DurableInteraction[];
  /**
   * 按保留期清理过期终态记录并折叠持久文件（jsonl 后端提供；
   * pending 永不清理）。memory 后端无持久化，可不实现。
   * 返回被清理的记录数。
   */
  sweep?(now?: number): number;
  dispose(): void;
}

/** 打开失败：id 已存在 */
export class DurableInteractionConflictError extends Error {
  id: string;
  constructor(id: string) {
    super(`durable interaction "${id}" already exists`);
    this.name = 'DurableInteractionConflictError';
    this.id = id;
  }
}

/** 数据不可 JSON 序列化 */
export class DurableInteractionSerializationError extends Error {
  field: string;
  constructor(field: string) {
    super(`durable interaction ${field} is not a lossless JSON value`);
    this.name = 'DurableInteractionSerializationError';
    this.field = field;
  }
}

/** 补丁不可应用（路径不存在 / 目标类型不符 / 非法 op）——落盘前拒绝 */
export class DurableInteractionPatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DurableInteractionPatchError';
  }
}

/** 持久文件损坏（非 torn tail 的重复/非法前缀） */
export class DurableInteractionCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DurableInteractionCorruptionError';
  }
}

/** 深拷贝 + JSON 无损校验 */
export function cloneJson(value: JsonValue, field: string): JsonValue {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new DurableInteractionSerializationError(field);
  }
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    throw new DurableInteractionSerializationError(field);
  }
}

/**
 * JSON Patch（RFC 6902 子集）作用于 JSON 值：不可变（入参不动，产出新值）。
 * add / replace 同义（路径不存在即创建）；remove 要求路径存在；数组下标 / '-' 追加；
 * 根路径（''）= 整体替换。任何不满足即抛 DurableInteractionPatchError（写口落盘前拒绝）。
 */
export function applyPatchJson(target: JsonValue, ops: DurableInteractionPatchOp[], field = 'patch'): JsonValue {
  // eslint-disable-next-line no-restricted-syntax -- 投影是 JSON 无损数据（store 契约），JSON 克隆即深拷贝
  let root = JSON.parse(JSON.stringify(target ?? null)) as JsonValue;
  for (const raw of ops) {
    // 运行时形状校验（RPC 入参不受类型约束）：op / path 非法即整条补丁拒绝
    const op = raw as unknown as { op?: unknown; path?: unknown; value?: unknown };
    if (op.op !== 'add' && op.op !== 'replace' && op.op !== 'remove') {
      throw new DurableInteractionPatchError(`${field}: unknown op "${String(op.op)}"`);
    }
    if (typeof op.path !== 'string') throw new DurableInteractionPatchError(`${field}: path must be a string`);
    const segs = (op.path as string).split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    const isRemove = op.op === 'remove';
    if (segs.length === 0) {
      if (isRemove) throw new DurableInteractionPatchError(`${field}: cannot remove root`);
      root = op.value === undefined ? null : cloneJson(op.value as JsonValue, field);
      continue;
    }
    let node: JsonValue = root;
    for (let i = 0; i < segs.length - 1; i++) {
      const next = (node as { [k: string]: JsonValue } | null)?.[segs[i]!];
      if (next === null || next === undefined) throw new DurableInteractionPatchError(`${field}: path "${op.path}" not found`);
      node = next;
    }
    const last = segs[segs.length - 1]!;
    if (Array.isArray(node)) {
      if (op.op === 'remove') {
        const idx = Number(last);
        if (!Number.isInteger(idx) || idx < 0 || idx >= node.length) throw new DurableInteractionPatchError(`${field}: remove index out of range "${op.path}"`);
        node.splice(idx, 1);
      } else if (last === '-') {
        node.push(op.value === undefined ? null : cloneJson(op.value as JsonValue, field));
      } else {
        const idx = Number(last);
        if (!Number.isInteger(idx) || idx < 0 || idx > node.length) throw new DurableInteractionPatchError(`${field}: index out of range "${op.path}"`);
        node[idx] = op.value === undefined ? null : cloneJson(op.value as JsonValue, field);
      }
    } else if (node !== null && typeof node === 'object') {
      const obj = node as { [k: string]: JsonValue };
      if (op.op === 'remove') {
        if (!(last in obj)) throw new DurableInteractionPatchError(`${field}: path "${op.path}" not found`);
        delete obj[last];
      } else {
        obj[last] = op.value === undefined ? null : cloneJson(op.value as JsonValue, field);
      }
    } else {
      throw new DurableInteractionPatchError(`${field}: path "${op.path}" not found`);
    }
  }
  return root;
}

/** 生成稳定唯一的 interaction id */
export function makeInteractionId(): string {
  const suffix = Math.random().toString(36).slice(2, 10);
  return `dur-${Date.now().toString(36)}-${suffix}`;
}

/** 按过滤条件匹配 */
export function matchesFilter(record: DurableInteraction, filter?: DurableInteractionFilter): boolean {
  if (!filter) return true;
  if (filter.key !== undefined && record.key !== filter.key) return false;
  if (filter.kind !== undefined && record.kind !== filter.kind) return false;
  if (filter.owner !== undefined && record.owner !== filter.owner) return false;
  if (filter.correlationId !== undefined && record.correlationId !== filter.correlationId) return false;
  if (filter.state !== undefined && record.state !== filter.state) return false;
  return true;
}
