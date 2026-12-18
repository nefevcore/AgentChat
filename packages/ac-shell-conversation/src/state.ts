// ============================================================
// state.ts —— 会话状态机（M3.4；D2/D4 语义平移）
//
// 串行化门（handle）：单参与者串行——busy 时入站按投递方式（delivery，
// cr-1542）分流：steer = 注入活跃 run 的下一个步边界（落空转队列）；
// queue = 跨 run 队列（turnQueue，QueueDock 可拔出 / 删）；silent = 只落账
// 不进 inbox。投递方式由**信封携带**（发信方声明意图、收方状态机决策）——
// 机器不自持计数：per-conversation 内存态在壳换代/restart/idle 收割后归零，
// 信封位才是跨代稳定的承重字段。防自激预算 budget 已退役（cr-1542）：
// 真实靴带 = replyTargetOf 自回环判定 + completion 标记 + 引导文案。
// ============================================================

import type { LoopSource } from 'ac-agent-loop';
import type { Delivery } from 'ac-envelope-core';

/** queue 队列条目（排队 UI 数据面 + 链跑消费双载体；steer 注入以 preview 为原文） */
export interface QueuedTurn {
  requestId: string;
  /** 会话键（排队时已知——队列快照按会话过滤 / steer 寻址用） */
  conversationId?: string;
  /** 消息预览（steer 注入与 UI 展示的原文载体） */
  preview: string;
  sender: string;
  /** 来源词（user / agent / event——展示面） */
  source?: string;
  queuedAt: number;
}

/**
 * 队列快照行（conversation/queue-changed 载荷——排队 UI 数据面的线上形状）。
 * cr-1680 自主线 ac-conversation 契约归位（该包退役删除）。与 QueuedTurn 的差异：
 * source 必填且收窄为拓扑词、不携带 conversationId（快照按会话发，会话键在帧上）。
 */
export interface ConversationQueuedItem {
  /** 稳定条目 id（删除/插话操作的寻址键） */
  id: string;
  /** 单行预览（消息正文） */
  preview: string;
  /** 发送方端点 id */
  sender: string;
  /** 发送方拓扑类 */
  source: LoopSource;
  /** 入队时间（epoch ms） */
  queuedAt: number;
}

/** 会话状态快照（listRunning / 诊断面） */
export interface ConversationState {
  /** 串行化门地址（runAddress：agentId 或群 gid~agentId） */
  handle: string;
  busy: boolean;
  currentRun: string | null;
  queuedTurns: number;
}

/** 投递决策结果（deliver 的纯计算半边——IO 归调用方） */
export type DeliverPlan =
  | { action: 'run' }
  | { action: 'steer'; runId: string }
  | { action: 'queue' }
  | { action: 'ledger-only'; reason: 'silent' | 'control' | 'child-completion' }
  | { action: 'deduped' };

/** 会话机（纯状态——无 IO；持久化经 ledger writer 由调用方接线） */
export class ConversationMachine {
  private busy = false;
  private currentRun: string | null = null;
  private readonly turnQueue: QueuedTurn[] = [];
  private readonly handle: string;

  constructor(handle: string) {
    this.handle = handle;
  }

  state(): ConversationState {
    return {
      handle: this.handle,
      busy: this.busy,
      currentRun: this.currentRun,
      queuedTurns: this.turnQueue.length,
    };
  }

  /**
   * 入站投递决策（决策点 = 门，M8.2 并发缝修复）：
   *   · deduped（admitted=false）→ 不落账不激活
   *   · delivery='silent' → ledger-only（不开 run、不进 inbox——它等的是
   *     「任意下一封信」触发的 run，复读靠 historyFor；cr-1542 §2.3）
   *   · grant / revoke 控制面 → ledger-only（A4）
   *   · idle → run（占门）
   *   · busy + steer → steer（落空 → 调用方转 turnQueue，cr-627/cr-746 语义不变）
   *   · busy + queue → queue（turnQueue 入队；priority → 入队头，cr-1858）
   * run 决策即占门（busy 同步置位——plan 与 runStarted 之间的 await
   * 窗口无并发缝；两封并发入站恒一 run 一 steer/queue）。
   */
  plan(input: {
    /** 'event' = 事件信封（cr-1520）：无 sender——不走控制面判 ledger-only */
    kind: 'message' | 'grant' | 'revoke' | 'event';
    /** 发送方端点（话语信封）；事件信封无发送方——队列快照位由调用方填目标端点 */
    sender: string;
    requestId: string;
    admitted: boolean;
    /** 投递方式（cr-1542；调用方传解析后的值——话语 payload.delivery / 事件
     *  本体字段，缺省 queue） */
    delivery: Delivery;
    /** 会话键 + 预览（queue 入队时随行——队列快照/steer 数据面） */
    conversationId?: string;
    preview?: string;
    source?: string;
    /** 插队头（cr-1858）：busy 排队时入队头而非队尾——轮间让位的机制信
     *（归档整理轮）须先于已排队的下一轮起跑 */
    priority?: boolean;
  }): DeliverPlan {
    if (!input.admitted) return { action: 'deduped' };
    if (input.kind !== 'message' && input.kind !== 'event') {
      return { action: 'ledger-only', reason: 'control' };
    }
    if (input.delivery === 'silent') return { action: 'ledger-only', reason: 'silent' };
    if (this.busy) {
      if (input.delivery === 'steer') return { action: 'steer', runId: this.currentRun! };
      const turn: QueuedTurn = {
        requestId: input.requestId,
        ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
        preview: input.preview ?? '',
        sender: input.sender,
        ...(input.source !== undefined ? { source: input.source } : {}),
        queuedAt: Date.now(),
      };
      if (input.priority === true) this.turnQueue.unshift(turn);
      else this.turnQueue.push(turn);
      return { action: 'queue' };
    }
    this.busy = true; // 决策即占门（同步）；runId 由调用方随后 runStarted 补登
    this.currentRun = null;
    return { action: 'run' };
  }

  /** run 开始（runId 补登——busy 已在 plan 决策点置位；直调方未过 plan
   * 而占门时保持原冲突断言语义） */
  runStarted(runId: string): void {
    if (this.busy && this.currentRun !== null) {
      throw new Error('串行化门冲突：handle=' + this.handle + ' 已有 run ' + this.currentRun);
    }
    this.busy = true;
    this.currentRun = runId;
  }

  /** run 收束：清门；队列有货 → true（下轮 run 信号，取件归 takeBatch）。 */
  runSettled(): boolean {
    this.busy = false;
    this.currentRun = null;
    return this.turnQueue.length > 0;
  }

  /**
   * 清门不动队列（cr-685）：runSettled 会 shift 队头——收束点链跑消费它；
   * 但 finally 收口等「早退或非链跑」路径若调 runSettled，
   * 移位即静默丢弃一条排队 turn（实锤：creator 2 排队 turn 全蒸发）。这些
   * 路径只清 busy/currentRun，队列留给后续链跑/恢复面消费。
   */
  releaseGate(): void {
    this.busy = false;
    this.currentRun = null;
  }

  // —— queue 队列读写（排队 UI 数据面——主线 queue/removeQueued/steerQueued 同语义） ——

  /** 排队快照（id = requestId；conversationId 给定时按会话过滤） */
  queued(conversationId?: string): Array<{ id: string; preview: string; sender: string; queuedAt: number; source?: string; conversationId?: string }> {
    return this.turnQueue
      .filter((t) => conversationId === undefined || t.conversationId === conversationId)
      .map((t) => ({
        id: t.requestId,
        preview: t.preview,
        sender: t.sender,
        queuedAt: t.queuedAt,
        ...(t.source !== undefined ? { source: t.source } : {}),
        ...(t.conversationId !== undefined ? { conversationId: t.conversationId } : {}),
      }));
  }

  /** 删除一条排队消息（返回被删条目——调用方据此清 inbox durable；未命中 → null） */
  removeQueued(id: string): QueuedTurn | null {
    const idx = this.turnQueue.findIndex((t) => t.requestId === id);
    if (idx < 0) return null;
    const [item] = this.turnQueue.splice(idx, 1);
    return item;
  }

  /** steer 取件（出队原子半边——注入失败由 steerRestore 原位放回） */
  steerTake(id: string): { item: QueuedTurn; index: number } | null {
    const index = this.turnQueue.findIndex((t) => t.requestId === id);
    if (index < 0) return null;
    const [item] = this.turnQueue.splice(index, 1);
    return { item, index };
  }

  /** steer 放回（窗口已关——原位插回不丢消息） */
  steerRestore(item: QueuedTurn, index: number): void {
    this.turnQueue.splice(Math.min(index, this.turnQueue.length), 0, item);
  }

  /** 清空队列（死信出队——cr-1543 批量取信的伴生面；可跑条目走 removeQueued 逐条） */
  drainQueue(): void {
    this.turnQueue.length = 0;
  }

  /**
   * 补入队尾（cr-627）：busy 期 steer 决策落空（活跃 run 已收束封口——
   * per-门 busy 判定与注入窗口之间的缝）的信封转投 queue 队列，当前 run
   * 收束点链跑消费。与 plan 入队同形（queuedAt = now）。
   */
  requeue(item: Omit<QueuedTurn, 'queuedAt'>): void {
    this.turnQueue.push({ ...item, queuedAt: Date.now() });
  }
}
