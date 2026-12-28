// ============================================================
// ac-wire-format/src/follow-guard.ts —— follow/resync 协议不变量（cr-2151）
//
// 借鉴 dsh-go 的强不变量（只吸收结构思路，不复制代码）：
//   · 连接世代 generation：新世代首帧必须是 snapshot（携带 cursor/latestSeq），
//     旧世代帧一律丢弃；
//   · 事件 seq 严格连续：seq <= lastSeq 丢弃（重复），seq > lastSeq+1 = 缺口
//     （调用方按历史分页补齐，不以缺口帧推进游标）；
//   · assistant 流式 revision 严格连续：跳号触发 resync；
//   · 连续 resync 上限（缺省 6）：超限交调用方降级/终止，防风暴；
//   · 结构化 remote/resync 载荷解析（generation/issuedAt/snapshot/reason），
//     空载荷旧帧按 legacy 兼容（永不判过期）。
//
// 纯状态机零依赖——宿主/前端/单测同源，行为可独立单测。
// ============================================================

export const MAX_CONSECUTIVE_RESYNCS = 6;

export interface FollowSnapshot {
  /** 账本游标（通常 = 最新 seq） */
  cursor?: number;
  /** 最新已落盘事件序号 */
  latestSeq?: number;
  /** 未决交互 id 列表（快照对账面） */
  pending?: string[];
}

export interface FollowEvent {
  generation?: number;
  seq?: number;
  revision?: number;
  type?: string;
}

export type FollowVerdict =
  | 'apply'
  | 'duplicate'
  | 'stale-generation'
  | 'needs-history'
  | 'needs-snapshot'
  | 'needs-resync';

export interface ResyncSignal {
  /** 旧核心端空载荷/缺 generation 帧（兼容路径） */
  legacy: boolean;
  generation: number;
  issuedAt: number;
  snapshot?: FollowSnapshot;
  reason?: string;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function finiteNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** 解析 remote/resync 载荷（旧空载荷 → legacy:true，永不判过期） */
export function parseResyncSignal(raw: unknown): ResyncSignal {
  const o = asObj(raw);
  if (!o) return { legacy: true, generation: 0, issuedAt: 0 };
  const generation = finiteNum(o.generation) ?? 0;
  const issuedAt = finiteNum(o.issuedAt) ?? 0;
  const reason = typeof o.reason === 'string' && o.reason !== '' ? o.reason : undefined;
  const snapRaw = asObj(o.snapshot);
  let snapshot: FollowSnapshot | undefined;
  if (snapRaw) {
    snapshot = {};
    const cursor = finiteNum(snapRaw.cursor);
    const latestSeq = finiteNum(snapRaw.latestSeq);
    if (cursor !== undefined) snapshot.cursor = cursor;
    if (latestSeq !== undefined) snapshot.latestSeq = latestSeq;
    if (Array.isArray(snapRaw.pending)) {
      snapshot.pending = snapRaw.pending.filter((x): x is string => typeof x === 'string');
    }
  }
  return {
    legacy: generation <= 0,
    generation: Math.max(0, generation),
    issuedAt,
    ...(snapshot ? { snapshot } : {}),
    ...(reason ? { reason } : {}),
  };
}

export interface FollowGuardState {
  generation: number;
  lastSeq: number | null;
  cursor: number | undefined;
  lastRevision: number | null;
  consecutiveResyncs: number;
}

/**
 * follow 流状态守卫（纯状态机）。
 * 用法：beginGeneration(gen, snapshot) → acceptEvent(evt) / acceptAssistantRevision(rev)；
 * verdict 为 'needs-history' 时调用方拉历史分页并调用 applyHistoryPage 补齐。
 */
export class FollowGuard {
  private _generation = 0;
  private _lastSeq: number | null = null;
  private _cursor: number | undefined;
  private _lastRevision: number | null = null;
  private _consecutiveResyncs = 0;
  private readonly maxResyncs: number;

  constructor(maxResyncs: number = MAX_CONSECUTIVE_RESYNCS) {
    this.maxResyncs = Math.max(1, maxResyncs);
  }

  state(): FollowGuardState {
    return {
      generation: this._generation,
      lastSeq: this._lastSeq,
      cursor: this._cursor,
      lastRevision: this._lastRevision,
      consecutiveResyncs: this._consecutiveResyncs,
    };
  }

  /**
   * 新连接世代就位（generation 严格递增；旧世代返回 stale-generation）。
   * snapshot 是首帧约束：缺 snapshot 且无既有游标时返回 needs-snapshot（调用方等快照）；
   * snapshot 落定后重置 revision 连续性并更新游标/序号。
   */
  beginGeneration(generation: number, snapshot?: FollowSnapshot): FollowVerdict {
    if (generation < this._generation) return 'stale-generation';
    if (generation === this._generation) {
      if (snapshot === undefined) {
        return this._lastSeq === null ? 'needs-snapshot' : 'duplicate';
      }
    } else {
      // 新世代：旧 seq/revision 连续性作废（snapshot 未到前不得应用事件）
      this._generation = generation;
      this._lastRevision = null;
      this._cursor = undefined;
      this._lastSeq = null;
      if (snapshot === undefined) return 'needs-snapshot';
    }
    {
      const snap = snapshot as FollowSnapshot;
      const base = snap.latestSeq ?? snap.cursor;
      if (base !== undefined) this._lastSeq = base;
      if (snap.cursor !== undefined) this._cursor = snap.cursor;
      else if (base !== undefined) this._cursor = base;
    }
    return 'apply';
  }

  /** 应用一个事件帧（校验 generation + seq 严格递增） */
  acceptEvent(evt: FollowEvent): FollowVerdict {
    if (evt.generation !== undefined) {
      if (evt.generation < this._generation) return 'stale-generation';
      if (evt.generation > this._generation) return 'needs-snapshot';
    }
    const seq = evt.seq;
    if (seq === undefined) return 'apply';
    if (!Number.isFinite(seq)) return 'apply';
    // 尚无基线：第一条事件从 seq 起算基线（允许 1 起）
    if (this._lastSeq === null) {
      this._lastSeq = seq;
      this._cursor = Math.max(this._cursor ?? 0, seq);
      return 'apply';
    }
    if (seq <= this._lastSeq) return 'duplicate';
    if (seq > this._lastSeq + 1) return 'needs-history';
    this._lastSeq = seq;
    this._cursor = Math.max(this._cursor ?? 0, seq);
    return 'apply';
  }

  /**
   * 历史分页补齐（升序）：过滤 <= lastSeq 的重复项；命中缺口才推进；
   * 返回应按序应用的帧（空数组 = 全重复/乱序）。
   */
  acceptHistoryPage(events: FollowEvent[]): FollowEvent[] {
    const sorted = events
      .filter((e) => e.seq !== undefined && Number.isFinite(e.seq))
      .sort((a, b) => (a.seq as number) - (b.seq as number));
    const out: FollowEvent[] = [];
    for (const e of sorted) {
      const seq = e.seq as number;
      if (this._lastSeq === null || seq > this._lastSeq) {
        // 补齐页内允许连续推进；若页内自身有缺口则跳过断点后的帧
        if (this._lastSeq === null || seq === this._lastSeq + 1) {
          this._lastSeq = seq;
          this._cursor = Math.max(this._cursor ?? 0, seq);
          out.push(e);
        }
      }
    }
    return out;
  }

  /** assistant 流式 revision 连续性（下一帧必须是当前 revision+1，否则 needs-resync） */
  acceptAssistantRevision(revision: number, generation?: number): FollowVerdict {
    if (generation !== undefined) {
      if (generation < this._generation) return 'stale-generation';
      if (generation > this._generation) return 'needs-snapshot';
    }
    if (!Number.isFinite(revision)) return 'apply';
    if (this._lastRevision === null) {
      this._lastRevision = revision;
      return 'apply';
    }
    if (revision <= this._lastRevision) return 'duplicate';
    if (revision > this._lastRevision + 1) return 'needs-resync';
    this._lastRevision = revision;
    return 'apply';
  }

  /** 收到 remote/resync 信令：旧世代忽略；连续超限返回 resync-limit（调用方降级） */
  onResync(signal: ResyncSignal): { decision: 'apply' | 'stale-generation' | 'resync-limit'; consecutive: number } {
    if (!signal.legacy && signal.generation < this._generation) {
      return { decision: 'stale-generation', consecutive: this._consecutiveResyncs };
    }
    if (!signal.legacy && signal.generation > this._generation) {
      this._generation = signal.generation;
    }
    this._consecutiveResyncs += 1;
    if (this._consecutiveResyncs > this.maxResyncs) {
      return { decision: 'resync-limit', consecutive: this._consecutiveResyncs };
    }
    if (signal.snapshot) {
      const base = signal.snapshot.latestSeq ?? signal.snapshot.cursor;
      if (base !== undefined) this._lastSeq = base;
      if (signal.snapshot.cursor !== undefined) this._cursor = signal.snapshot.cursor;
    }
    this._lastRevision = null;
    return { decision: 'apply', consecutive: this._consecutiveResyncs };
  }

  /** 收到权威终态/成功对账后复位连续 resync 计数（防长期累计误触上限） */
  resetResyncBudget(): void {
    this._consecutiveResyncs = 0;
  }
}
