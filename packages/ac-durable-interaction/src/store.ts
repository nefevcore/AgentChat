// ============================================================
// ac-durable-interaction/src/store.ts —— 内存 / JSONL 后端
//
// 两条实现共享同一状态机与幂等语义：
//   · MemoryDurableInteractionStore：测试、嵌入式单进程
//   · JsonlDurableInteractionStore：append-only JSONL，每次变更
//     追加完整记录行；加载时按行序折叠（last-write-wins），
//     忽略物理 torn tail（最后一行不完整），保证崩溃恢复。
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DurableInteractionConflictError,
  DurableInteractionCorruptionError,
  applyPatchJson,
  cloneJson,
  makeInteractionId,
  matchesFilter,
  type ActInput,
  type DurableInteraction,
  type DurableInteractionEvent,
  type DurableInteractionFilter,
  type DurableInteractionInput,
  type DurableInteractionPatchOp,
  type DurableInteractionStore,
  type JsonValue,
  type ReplyOutcome,
  type WriteOutcome,
} from './types.ts';

/** 单调时钟：同毫秒连续 open 也保持 createdAt 严格递增——created_at
 *  语义 = 发生顺序（store 升序列出 / 前端「最新优先」路由都依赖它区分
 *  同步快速发出的多条交互；Date.now() 毫秒精度在单 step 双 ask_questions
 *  场景下会撞值，排序退化为插入序）。 */
let lastStamp = 0;
function nextStamp(): number {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

/** 共享状态机：按输入构造一条 pending 记录 */
function makeRecord(input: DurableInteractionInput): DurableInteraction {
  const now = nextStamp();
  return {
    id: input.id ?? makeInteractionId(),
    key: input.key,
    kind: input.kind,
    payload: cloneJson(input.payload, 'payload'),
    state: 'pending',
    ...(input.correlationId !== undefined ? { correlationId: input.correlationId } : {}),
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
    ...(input.deadline !== undefined ? { deadline: input.deadline } : {}),
    createdAt: now,
    updatedAt: now,
    ...(input.writes !== undefined && input.writes.length > 0 ? { writes: [...input.writes] } : {}),
    // 事件流投影（cr-2119）：新记录恒含 open 事件；存量旧行无 events = 事件流前的记录
    events: [{ type: 'open', rev: 1, at: now }],
    rev: 1,
  };
}

/** 事件追加（纯函数）：无事件流的存量记录返回 undefined（调用方走旧语义不补写） */
function appendEvent(record: DurableInteraction, event: Omit<DurableInteractionEvent, 'rev' | 'at'> & { at?: number }): DurableInteraction {
  if (!record.events) return record;
  const rev = (record.rev ?? record.events.at(-1)?.rev ?? 0) + 1;
  const evt: DurableInteractionEvent = { ...event, rev, at: event.at ?? Date.now() } as DurableInteractionEvent;
  return { ...record, events: [...record.events, evt], rev };
}

/** 共享状态机：update 写口（Agent 侧 payload 补丁；仅 pending + kind 声明 'update'） */
function applyUpdate(record: DurableInteraction, patch: DurableInteractionPatchOp[], options?: { expectedRev?: number }): WriteOutcome {
  if (record.state === 'closed') return { status: 'closed', interaction: record };
  if (record.state === 'answered') return { status: 'answered', interaction: record };
  if (!record.writes?.includes('update')) return { status: 'forbidden', interaction: record };
  if (!Array.isArray(patch) || patch.length === 0) return { status: 'ok', interaction: record, rev: record.rev };
  if (options?.expectedRev !== undefined && record.rev !== undefined && options.expectedRev !== record.rev) return { status: 'stale', interaction: record, rev: record.rev };
  // 落盘前校验：补丁不可应用即拒绝（投影不变）
  const nextPayload = applyPatchJson(record.payload, patch);
  const withEvent = appendEvent(record, { type: 'update', patch: cloneJson(patch as unknown as JsonValue, 'patch') as unknown as DurableInteractionPatchOp[] });
  return { status: 'ok', interaction: { ...withEvent, payload: nextPayload, updatedAt: Date.now() }, rev: withEvent.rev };
}

/** 共享状态机：act 写口（用户侧中途动作；不改 state；actionId 幂等 + expectedRev 乐观并发） */
function applyAct(record: DurableInteraction, input: ActInput): WriteOutcome {
  if (record.state === 'closed') return { status: 'closed', interaction: record };
  if (record.state === 'answered') return { status: 'answered', interaction: record };
  if (!record.writes?.includes('act')) return { status: 'forbidden', interaction: record };
  if (input.actionId !== undefined && record.events?.some((e) => e.type === 'act' && e.actionId === input.actionId)) {
    return { status: 'duplicate', interaction: record, rev: record.rev };
  }
  if (input.expectedRev !== undefined && record.rev !== undefined && input.expectedRev !== record.rev) return { status: 'stale', interaction: record, rev: record.rev };
  const next = appendEvent(record, { type: 'act', action: cloneJson(input.action, 'action'), ...(input.actionId !== undefined ? { actionId: input.actionId } : {}) });
  return { status: 'ok', interaction: { ...next, updatedAt: Date.now() }, rev: next.rev };
}

/** 共享状态机：对某条记录执行 reply 语义（纯函数，不持久化） */
function applyReply(record: DurableInteraction, answer: JsonValue): ReplyOutcome {
  if (record.state === 'closed') {
    return { status: 'closed', interaction: record };
  }
  if (record.state === 'answered') {
    return { status: 'duplicate', interaction: record, answer: record.answer };
  }
  const base: DurableInteraction = {
    ...record,
    state: 'answered',
    answer: cloneJson(answer, 'answer'),
    updatedAt: Date.now(),
  };
  // 事件流记录：reply 亦入流（观看端按事件序重放）；存量无事件流记录不补写
  const next = record.events ? appendEvent(base, { type: 'reply', answer: base.answer }) : base;
  return { status: 'ok', interaction: next };
}

/** 共享状态机：对某条记录执行 close 语义（纯函数，不持久化） */
function applyClose(record: DurableInteraction, reason?: string): DurableInteraction | undefined {
  if (record.state === 'closed') return undefined;
  const base: DurableInteraction = {
    ...record,
    state: 'closed',
    closedReason: reason,
    updatedAt: Date.now(),
  };
  return record.events ? appendEvent(base, { type: 'close', ...(reason !== undefined ? { reason } : {}) }) : base;
}

// ============================================================
// 内存后端
// ============================================================

export class MemoryDurableInteractionStore implements DurableInteractionStore {
  private records = new Map<string, DurableInteraction>();

  open(input: DurableInteractionInput): DurableInteraction {
    const record = makeRecord(input);
    if (this.records.has(record.id)) throw new DurableInteractionConflictError(record.id);
    this.records.set(record.id, record);
    return { ...record, payload: cloneJson(record.payload, 'payload') };
  }

  reply(id: string, answer: JsonValue): ReplyOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyReply(current, answer);
    if (outcome.status === 'ok' && outcome.interaction) {
      this.records.set(id, outcome.interaction);
    }
    return outcome;
  }

  close(id: string, reason?: string): boolean {
    const current = this.records.get(id);
    if (!current) return false;
    const next = applyClose(current, reason);
    if (!next) return false;
    this.records.set(id, next);
    return true;
  }

  update(id: string, patch: DurableInteractionPatchOp[], options?: { expectedRev?: number }): WriteOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyUpdate(current, patch, options);
    if (outcome.status === 'ok' && outcome.interaction && outcome.interaction !== current) this.records.set(id, outcome.interaction);
    return outcome;
  }

  act(id: string, input: ActInput): WriteOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyAct(current, input);
    if (outcome.status === 'ok' && outcome.interaction) this.records.set(id, outcome.interaction);
    return outcome;
  }

  get(id: string): DurableInteraction | undefined {
    const record = this.records.get(id);
    return record ? { ...record, payload: cloneJson(record.payload, 'payload'), events: record.events?.map((e) => ({ ...e })) } : undefined;
  }

  list(filter?: DurableInteractionFilter): DurableInteraction[] {
    return [...this.records.values()]
      .filter((record) => matchesFilter(record, filter))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  listOpen(filter?: DurableInteractionFilter): DurableInteraction[] {
    return this.list({ ...filter, state: 'pending' });
  }

  dispose(): void {
    this.records.clear();
  }
}

// ============================================================
// JSONL 后端
// ============================================================

/**
 * 只读盘读形态：宿主 RPC 读面（interaction/list）经
 * 它读壳侧落盘的 interactions.jsonl——零写面（不 sweep、不 compact、不动
 * 文件），构造即读（与写侧 store 同一折叠语义：按行序 last-write-wins、
 * 忽略 torn tail），盘上无文件 = 空投影。文件锁态对读侧只影响一致性瞬态
 * （rename 窗口读到旧文件），不构成失败。
 */
export class ReadOnlyJsonlDurableInteractionStore {
  private readonly records = new Map<string, DurableInteraction>();

  constructor(file: string) {
    if (!fs.existsSync(file)) return;
    let text: string;
    try { text = fs.readFileSync(file, 'utf-8'); } catch { return; }
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let record: DurableInteraction;
      try { record = JSON.parse(line) as DurableInteraction; } catch { continue; }
      if (typeof record.id !== 'string' || record.id === '') continue;
      const previous = this.records.get(record.id);
      if (previous !== undefined && previous.updatedAt > record.updatedAt) continue;
      this.records.set(record.id, record);
    }
  }

  /** 过滤清单（createdAt 升序——写侧 store.list 同口径） */
  list(filter?: DurableInteractionFilter): DurableInteraction[] {
    return [...this.records.values()]
      .filter((record) => matchesFilter(record, filter))
      .sort((a, b) => a.createdAt - b.createdAt);
  }
}

export interface JsonlDurableInteractionStoreOptions {
  /** 每次 append 后 fsync；缺省 true（崩溃安全的等待语义） */
  fsync?: boolean;
  /**
   * 终态记录保留期（毫秒）。sweep 时删除 updatedAt 早于 now - retentionMs
   * 的 answered/closed 记录（pending 永不清理——write-ahead 恢复源）。
   * 缺省不清理（纯 append-only，历史全留）。
   */
  retentionMs?: number;
}

export class JsonlDurableInteractionStore implements DurableInteractionStore {
  private records = new Map<string, DurableInteraction>();
  private readonly fsyncOnAppend: boolean;
  private readonly retentionMs?: number;
  /** reload 时盘上非空物理行数（sweep 判断文件是否需要折叠重写） */
  private physicalLines = 0;
  /** 持久化文件路径 */
  private readonly file: string;

  constructor(
    file: string,
    options: JsonlDurableInteractionStoreOptions = {},
  ) {
    this.file = file;
    this.fsyncOnAppend = options.fsync ?? true;
    this.retentionMs = options.retentionMs;
    this.reload();
    this.sweep();
  }

  open(input: DurableInteractionInput): DurableInteraction {
    const record = makeRecord(input);
    if (this.records.has(record.id)) throw new DurableInteractionConflictError(record.id);
    this.append(record);
    this.records.set(record.id, record);
    return { ...record, payload: cloneJson(record.payload, 'payload') };
  }

  reply(id: string, answer: JsonValue): ReplyOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyReply(current, answer);
    if (outcome.status === 'ok' && outcome.interaction) {
      this.append(outcome.interaction);
      this.records.set(id, outcome.interaction);
    }
    return outcome;
  }

  close(id: string, reason?: string): boolean {
    const current = this.records.get(id);
    if (!current) return false;
    const next = applyClose(current, reason);
    if (!next) return false;
    this.append(next);
    this.records.set(id, next);
    return true;
  }

  update(id: string, patch: DurableInteractionPatchOp[], options?: { expectedRev?: number }): WriteOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyUpdate(current, patch, options);
    if (outcome.status === 'ok' && outcome.interaction && outcome.interaction !== current) {
      this.append(outcome.interaction);
      this.records.set(id, outcome.interaction);
    }
    return outcome;
  }

  act(id: string, input: ActInput): WriteOutcome {
    const current = this.records.get(id);
    if (!current) return { status: 'not-found' };
    const outcome = applyAct(current, input);
    if (outcome.status === 'ok' && outcome.interaction) {
      this.append(outcome.interaction);
      this.records.set(id, outcome.interaction);
    }
    return outcome;
  }

  get(id: string): DurableInteraction | undefined {
    const record = this.records.get(id);
    return record ? { ...record, payload: cloneJson(record.payload, 'payload'), events: record.events?.map((e) => ({ ...e })) } : undefined;
  }

  list(filter?: DurableInteractionFilter): DurableInteraction[] {
    return [...this.records.values()]
      .filter((record) => matchesFilter(record, filter))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  listOpen(filter?: DurableInteractionFilter): DurableInteraction[] {
    return this.list({ ...filter, state: 'pending' });
  }

  dispose(): void {
    this.records.clear();
  }

  /**
   * 清理过期终态记录并折叠文件。保留：
   *   · 全部 pending（write-ahead 恢复源，永不清理）
   *   · 保留期内（updatedAt > now - retentionMs）的终态记录
   *   · retentionMs 未配置 = 只折叠不去重（多代行合并，仍全量保留）
   * 重写采用 rename 原子替换（Windows 兼容：先删旧名再 rename）。
   * 返回被清理的记录数；文件不存在或无需变化时为 0。
   */
  sweep(now = Date.now()): number {
    if (!fs.existsSync(this.file)) return 0;
    const cutoff = this.retentionMs === undefined ? -Infinity : now - this.retentionMs;
    let removed = 0;
    for (const [id, record] of this.records) {
      if (record.state !== 'pending' && record.updatedAt <= cutoff) {
        this.records.delete(id);
        removed++;
      }
    }
    // 干净文件（无删除且每 id 恰一行）跳过重写——启动路径只读不写
    if (removed > 0 || this.physicalLines !== this.records.size) {
      this.compact();
      this.physicalLines = this.records.size;
    }
    return removed;
  }

  /**
   * 把当前内存投影（每 id 一行）原子重写回文件。
   * 无写入则不触碰文件（防构造时把 torn-tail-only 文件误建出来）。
   */
  private compact(): void {
    if (this.records.size === 0 && !fs.existsSync(this.file)) return;
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.compact-${process.pid}`;
    const text = [...this.records.values()]
      .map((record) => JSON.stringify(record))
      .join('\n');
    const lines = this.records.size === 0 ? '' : `${text}\n`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, lines);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      // Windows：旧文件被外部短暂持有（读侧）——rename 会失败，保留
      // 原文件走 append 老路（折叠效果推迟到下次 sweep，无损）
    }
    try {
      fs.renameSync(tmp, this.file);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // 清理残片失败只留孤儿 tmp，无碍
      }
    }
  }

  /** 重读文件（崩溃恢复：按行序折叠，last-write-wins） */
  private reload(): void {
    this.records.clear();
    this.physicalLines = 0;
    if (!fs.existsSync(this.file)) return;

    const text = fs.readFileSync(this.file, 'utf-8');
    const lines = text.split('\n');
    for (const line of lines) {
      if (line.trim() === '') continue;
      this.physicalLines++;
      let record: DurableInteraction;
      try {
        record = JSON.parse(line) as DurableInteraction;
      } catch {
        // torn tail（最后一行未写完整）：忽略，不影响已提交前缀
        continue;
      }
      this.validate(record);
      const previous = this.records.get(record.id);
      if (previous && previous.updatedAt > record.updatedAt) {
        // append-only 顺序异常：保留较新的投影
        continue;
      }
      this.records.set(record.id, record);
    }
  }

  private append(record: DurableInteraction): void {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const line = `${JSON.stringify(record)}\n`;
    const fd = fs.openSync(this.file, 'a');
    try {
      fs.writeSync(fd, line, null, 'utf-8');
      if (this.fsyncOnAppend) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.physicalLines++;
  }

  private validate(record: DurableInteraction): void {
    if (typeof record.id !== 'string' || record.id.length === 0) {
      throw new DurableInteractionCorruptionError(`durable-interaction 文件包含非法记录 id: ${this.file}`);
    }
    const state: unknown = record.state;
    if (state !== 'pending' && state !== 'answered' && state !== 'closed') {
      throw new DurableInteractionCorruptionError(`durable-interaction 文件包含非法状态: ${String(record.state)}`);
    }
  }
}
