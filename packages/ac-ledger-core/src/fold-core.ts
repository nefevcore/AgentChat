// ============================================================
// fold-core.ts —— 会话折叠纯核（自 ac-ledger fold.ts 拆入）
//
// 解释权单源的纯半边：SessionFold 合并模型（facts 合入——fs 枚举归
// ac-ledger foldSession 壳）、压缩边界谓词族（rowShadowedBy/foldSummaryOf/
// foldDigestOf）、步投影（foldStepsOf）、user 终稿层投影（foldUserReplay）、
// 子调用卡注入（injectSubcallCards）。零 fs 零 cordis。
// ============================================================
import { injectSubcallCards } from './reader-core.ts';
import type { DomainFacts, RunFactsV2, SpeechEvent, ContextEvent, CompactionFacts } from './events-core.ts';
import type { JournalToolResult, ProjectedStep } from './records.ts';
import type { UserReplayRow } from './user-core.ts';

// —— steps 重建（相位事件 → ProjectedStep；聚合轨迹直通） ——

interface StepAcc {
  order: number;
  content: string[];
  reasoning: string[];
  reasoningMs?: number;
  textMs?: number;
  calls: Array<{ id: string; name: string; arguments: string }>;
  firstContentAt?: number;
  firstCallAt?: number;
  meter?: StepMeter;
  stepId?: string;
  /** 段序（0 = 原段；续跑新段 > 0——步身份键加缀） */
  seg: number;
  firstTs?: number;
  firstSeq?: number;
}
import type { StepMeter } from './events-core.ts';

/**
 * 步桶键派生（foldStepsOf / resumeFromFacts 共用）。同 runId 原地续跑时
 * loop 的步计数从 0 重起 → 同 run 内 step 序号回落/重复，按序号归桶会把
 * 两段并成一步（续跑终稿埋进旧步正文、末步变中断前口述——前端按「末步
 * 正文 = 终稿」取值即丢终稿）。步序回落（step < 段内已见最大）或同步号
 * 异步时刻 = 新段开桶。键 = 段序:步序。时刻判据依赖写面不变量「同一步
 * 相位行恒同 timestamp」——step/* 行全部写方保证：journalStep 单次调用
 * 单戳、segment-normalize 按步取 at、eventToV2Row 保原戳；缺戳归 0 不拆。
 * 有态：按事件序逐个调用；同一事件流的两遍遍历须各用独立实例或定档复用。
 */
export function stepBucketKeyer(): (ev: { step: number; timestamp?: number }) => string {
  let seg = 0;
  let max = -1;
  let maxTs: number | undefined;
  return (ev) => {
    if (ev.step < max || (ev.step === max && maxTs !== undefined && ev.timestamp !== undefined && ev.timestamp !== maxTs)) {
      seg += 1;
      max = -1;
    }
    if (ev.step > max) {
      max = ev.step;
      maxTs = ev.timestamp;
    }
    return `${seg}:${ev.step}`;
  };
}

/** run 步投影（v1 stepsOfRun/stepsOfLedger 的 fold 统一形态） */
export function foldStepsOf(f: RunFactsV2, subcalls: JournalToolResult[]): { steps: ProjectedStep[]; partial: boolean } | null {
  // 聚合轨迹优先（v1 物化段行——journal 收束即清后的 steps 事实源）
  if (f.aggregated !== undefined) {
    const steps = f.aggregated.map((s) => ({ ...s, ...(s.toolCalls !== undefined ? { toolCalls: s.toolCalls.map((tc) => ({ ...tc })) } : {}) }));
    injectSubcallCards(steps, subcalls);
    return { steps, partial: false };
  }
  const results = new Map<string, { ok: boolean; output?: unknown; error?: string }>();
  const durations = new Map<string, number>();
  const subcallKids: Array<{ toolCallId: string; name?: string; arguments?: string; result: unknown; seq?: number }> = [];
  const acc = new Map<string, StepAcc>();
  const keyOf = stepBucketKeyer(); // 同 runId 续跑新段开桶
  let order = 0;
  for (const ev of f.events) {
    if (ev.kind === 'inject') continue;
    if (ev.kind === 'tool-call-result') {
      results.set(ev.toolCallId, ev.result);
      if (ev.durationMs !== undefined) durations.set(ev.toolCallId, ev.durationMs);
      if (ev.subcall === true) subcallKids.push({ toolCallId: ev.toolCallId, ...(ev.name !== undefined ? { name: ev.name } : {}), ...(ev.arguments !== undefined ? { arguments: ev.arguments } : {}), result: ev.result, ...(ev.seq !== undefined ? { seq: ev.seq } : {}) });
      continue;
    }
    const meter = f.meters.get(ev.step);
    const key = keyOf(ev);
    let s = acc.get(key);
    if (s === undefined) {
      s = { order: order++, content: [], reasoning: [], calls: [], ...(meter !== undefined ? { meter } : {}), ...(ev.stepId !== undefined ? { stepId: ev.stepId } : {}), seg: Number(key.slice(0, key.indexOf(':'))), firstTs: ev.timestamp, ...(ev.seq !== undefined ? { firstSeq: ev.seq } : {}) };
      acc.set(key, s);
    }
    if (meter !== undefined) s.meter = meter;
    if (ev.stepId !== undefined && s.stepId === undefined) s.stepId = ev.stepId;
    if (ev.kind === 'reasoning') {
      s.reasoning.push(ev.text);
      if (ev.reasoningMs !== undefined) s.reasoningMs = ev.reasoningMs;
    } else if (ev.kind === 'content') {
      s.content.push(ev.text);
      if (s.firstContentAt === undefined) s.firstContentAt = ev.seq ?? ev.timestamp;
    } else {
      s.calls.push({ id: ev.toolCallId, name: ev.name, arguments: ev.arguments });
      if (s.firstCallAt === undefined) s.firstCallAt = ev.seq ?? ev.timestamp;
    }
  }
  if (acc.size === 0) return null;
  // 子调用按宿主卡分组（宿主 toolCallId 首段——runFacts 同款）
  const kidsByHost = new Map<string, typeof subcallKids>();
  for (const k of subcallKids) {
    const hash = k.toolCallId.indexOf('#');
    if (hash <= 0) continue;
    const host = k.toolCallId.slice(0, hash);
    const bucket = kidsByHost.get(host);
    if (bucket !== undefined) bucket.push(k);
    else kidsByHost.set(host, [k]);
  }
  const finish = f.end?.finish;
  const steps: ProjectedStep[] = [...acc.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([, s]) => {
      const content = s.content.join('');
      const reasoning = s.reasoning.join('');
      const calls = s.calls.map((tc) => {
        // 中止/错误步同判：aborted = 流不完整（中止或中途失败），
        // 调用从未开始；interrupted/error 收束下的完整步 = 结果未知
        const synth = finish !== undefined && finish !== 'completed'
          ? (s.meter?.aborted === true ? { ok: false, error: 'TOOL_NOT_STARTED' } : { ok: false, error: 'TOOL_OUTCOME_UNKNOWN' })
          : { ok: true };
        const result = results.get(tc.id) ?? (f.end !== undefined ? synth : null);
        const dur = durations.get(tc.id);
        const hostCard: { id: string; name: string; arguments: string; result: unknown; subcall?: boolean; durationMs?: number } = { id: tc.id, name: tc.name, arguments: tc.arguments, result, ...(dur !== undefined ? { durationMs: dur } : {}) };
        const kids = kidsByHost.get(tc.id);
        if (kids === undefined) return [hostCard];
        kids.sort((a, b) => (a.seq ?? idTailSeq(a.toolCallId)) - (b.seq ?? idTailSeq(b.toolCallId)));
        return [hostCard, ...kids.map((k) => ({ id: k.toolCallId, name: k.name ?? '(unknown)', arguments: k.arguments ?? '{}', result: k.result, subcall: true as const }))];
      }).flat();
      return {
        content,
        // 续跑新段步身份键加段缀——同 run 内与原段同号步不撞（前端键控配对）
        ...(s.stepId !== undefined ? { stepId: s.seg > 0 ? `${s.stepId}~${s.seg}` : s.stepId } : {}),
        ...(s.firstTs !== undefined ? { ts: s.firstTs } : {}),
        ...(s.firstSeq !== undefined ? { seq: s.firstSeq } : {}),
        ...(reasoning !== '' ? { reasoning } : {}),
        // 步内相位序（渲染契约保留；由事件序推导，写面不落盘）
        ...(s.firstContentAt !== undefined && s.firstCallAt !== undefined && s.firstContentAt < s.firstCallAt ? { textBeforeTools: true } : {}),
        ...(s.meter?.aborted === true ? { aborted: true } : {}),
        ...(s.reasoningMs !== undefined ? { reasoningMs: s.reasoningMs } : {}),
        ...(s.meter?.textMs !== undefined ? { textMs: s.meter.textMs } : {}),
        ...(s.meter?.elapsedMs !== undefined ? { elapsedMs: s.meter.elapsedMs } : {}),
        ...(s.meter?.usage !== undefined ? { usage: s.meter.usage } : {}),
        ...(s.meter?.stopReason !== undefined ? { stopReason: s.meter.stopReason } : {}),
        ...(calls.length > 0 ? { toolCalls: calls } : {}),
      } satisfies ProjectedStep;
    });
  return { steps, partial: f.end === undefined };
}

function idTailSeq(toolCallId: string): number {
  const hash = toolCallId.lastIndexOf('#');
  const tail = hash > 0 ? Number(toolCallId.slice(hash + 1)) : NaN;
  return Number.isFinite(tail) ? tail : 0;
}

// —— 会话折叠模型 ——

/** 跨域合并的会话折叠模型（fold 单源的中间形态） */
export interface SessionFold {
  domains: string[];
  /** 域 → 事实（未合并面） */
  factsOf: Map<string, DomainFacts>;
  speech: SpeechEvent[];
  contexts: ContextEvent[];
  /** run → 事实（对桶 participants 并域合并——run 键不相交无重） */
  runs: Map<string, RunFactsV2 & { domain: string }>;
  version: number;
  /** 最新压缩事实（多域取边界最大者——对桶跨域压缩的保守归并；兼容面） */
  compaction?: CompactionFacts;
  /** 全部压缩代（多轮边界叠加——按域并入，代序 = 各域入列序；
   *  rowShadowedBy 谓词的事实源） */
  compactions: CompactionFacts[];
}

/**
 * facts 合入 fold（自 foldSession 抽纯核——fs 枚举归 ac-ledger foldSession
 * 壳：shell 传 [dir] 单域，宿主传 conversationDirs 全域序）。
 */
export function foldFromFacts(fold: SessionFold, facts: DomainFacts): void {
  const domain = facts.domain;
  if (domain === 'viewer') return;
  fold.domains.push(domain);
  fold.factsOf.set(domain, facts);
  fold.version = Math.max(fold.version, facts.version);
  fold.compactions.push(...facts.compactions);
  if (facts.compaction !== undefined
    && (fold.compaction === undefined || facts.compaction.boundarySeq > fold.compaction.boundarySeq)) {
    fold.compaction = facts.compaction;
  }
  fold.speech.push(...facts.speech);
  fold.contexts.push(...facts.contexts);
  for (const [run, rf] of facts.runs) fold.runs.set(run, { ...rf, domain });
}

/** 空 fold（foldSession 壳的初始形态） */
export function emptyFold(): SessionFold {
  return { domains: [], factsOf: new Map(), speech: [], contexts: [], runs: new Map(), version: 1, compactions: [] };
}

/**
 * 行是否被压缩边界 shadow（三级裁决谓词——单源）：
 *  ⓪ 时刻放行前置（不变量）：行落账时刻晚于压缩收束时刻 → 恒 kept
 *    （物理重写后 writer 重启小 seq 空间，seq 比较只对事件前 shadowed 前缀
 *    负责；位置维判定前先放行事件后落账行）；
 *  ① 位置维（行有 seq）：seq ≤ boundarySeq → shadowed；
 *  ② 时刻维（行无 seq、行有数字 timestamp）：timestamp ≤ endTs → shadowed；
 *  ③ 文件位置维（v1 无 seq 无数字 ts 行的兜底）：调用方已知该行在文件中
 *     出现于 compaction 事件行之前（beforeEvent = true）→ shadowed；
 *     未给 → kept（保守放行——与既有口径等价）。
 *
 * 整理轮残留（row.residue）：落在压缩收束时刻之前 → shadowed。
 * 带 seq 的行只按 seq 判，而残留（归档整理请求行 + 整理轮自身的行）在
 * 时间线末尾、seq 恒大于边界——边界取自归档集，残留在保留尾部——按 seq
 * 判永不出清，压缩后仍占活跃上下文。残留是压缩的机制材料，随它触发的
 * 那一代出清（时刻放行前置照旧：超窗兜底时仍在途的整理轮，事件后落账的
 * 后半属下一代语境）。 */
export function rowShadowedBy(
  row: { seq?: number; timestamp?: number; residue?: boolean },
  boundary: { boundarySeq: number; endTs: number },
  beforeEvent?: boolean,
): boolean {
  if (typeof row.timestamp === 'number' && boundary.endTs > 0 && row.timestamp > boundary.endTs) return false;
  if (row.residue === true && typeof row.timestamp === 'number' && boundary.endTs > 0) return true;
  if (typeof row.seq === 'number') return row.seq <= boundary.boundarySeq;
  if (typeof row.timestamp === 'number' && boundary.endTs > 0) return row.timestamp <= boundary.endTs;
  return beforeEvent === true;
}
/** 任一代边界命中即 shadow（多轮叠加判定的组合口——inject 行 / 伪行步过滤的公共形） */
export function shadowedByAny(row: { seq?: number; timestamp?: number }, boundaries: CompactionFacts[]): boolean {
  return boundaries.some((b) => rowShadowedBy(row, b));
}

/** 步事件归集：run 事件流按步号**首见序**归集——相位行 + 经 toolCallId
 *  归位的 host tool-call-result（子调用卡不进回放，不参与）。trajectoryOfFacts 槽位序、
 *  foldStepsOf 开桶序、估算侧伪行 steps 序三者同此首见序——步级过滤按它对齐。 */
function stepEventsOf(rf: RunFactsV2): Map<number, Array<{ seq?: number; timestamp?: number }>> {
  const byStep = new Map<number, Array<{ seq?: number; timestamp?: number }>>();
  const stepOfCall = new Map<string, number>();
  for (const ev of rf.events) {
    if (ev.kind === 'inject') continue;
    if (ev.kind === 'tool-call-result') {
      if (ev.subcall === true) continue;
      const step = stepOfCall.get(ev.toolCallId);
      if (step !== undefined) byStep.get(step)!.push(ev);
      continue;
    }
    if (ev.kind === 'tool-call') stepOfCall.set(ev.toolCallId, ev.step);
    const list = byStep.get(ev.step);
    if (list !== undefined) list.push(ev);
    else byStep.set(ev.step, [ev]);
  }
  return byStep;
}

/** 步首见序：伪行 steps 与事件槽位的对齐键（foldStepsOf 跳过 inject/result 后按首见开桶） */
export function firstSeenStepOrderOf(rf: RunFactsV2): number[] {
  return [...stepEventsOf(rf).keys()];
}

/**
 * 步级 shadow 判定：步是最小出清单元——相位行与其 tool-call-result 的
 * seq / 时刻全部落在同一边界内才整步出清；边界落在步中间（tool-call 已过界、result
 * 未过）= 整步保留，不拆 tool 对（回放与物理回收同判）。返回 step → 是否出清（缺席 =
 * 保留；无 seq 无时刻的 v1 事件经 rowShadowedBy 保守放行）。
 *
 * 跨压缩代的 run（终稿在边界后、起步在边界前）由此兑现「前半由摘要承载、后半由
 * 轨迹承载」（「轨迹必须完整」的真正约束：在飞 run 行若被物理回收会致伪行缺步
 * ——由回收集排除在飞 run 解，不在回放侧整轮放行）；整 run 在边界前的仍由
 * runShadowedOf / 槽位 seq 整轮出清。
 */
export function stepShadowMapOf(rf: RunFactsV2, boundaries: CompactionFacts[]): Map<number, boolean> {
  const out = new Map<number, boolean>();
  if (boundaries.length === 0) return out;
  for (const [step, events] of stepEventsOf(rf)) {
    out.set(step, boundaries.some((b) => events.every((e) => rowShadowedBy(
      { ...(e.seq !== undefined ? { seq: e.seq } : {}), ...(e.timestamp !== undefined ? { timestamp: e.timestamp } : {}) },
      b,
    )))); // 同一代盖过整步才出清——与 shadowedByAny 逐行判在单调边界下等价，此处取「同代」语义更显
  }
  return out;
}

/**
 * 边界对齐步末：行级切点落在某步中间（min ≤ boundary < max）→ 退到该步
 * 首行之前——整步保留，与 stepShadowMapOf 同判；物理回收集 = seq ≤ boundary 的行，
 * 搬走半个步会在事实面拆散 tool 对。在飞 run 的末步 result 尚未落账——视为无上界
 * （此刻任何切进它的切点都在步中间）。多 run / 交错行：循环回退直到不再切任何步
 * （boundary 单调递减、下界 0，必有界）。
 */
export function snapBoundaryToStep(boundary: number, facts: Pick<DomainFacts, 'runs'>): number {
  let b = boundary;
  for (;;) {
    let moved = false;
    for (const rf of facts.runs.values()) {
      const steps = [...stepEventsOf(rf).values()];
      for (let i = 0; i < steps.length; i++) {
        const seqs = steps[i]!.flatMap((e) => (typeof e.seq === 'number' ? [e.seq] : []));
        if (seqs.length === 0) continue;
        const min = Math.min(...seqs);
        const max = rf.end === undefined && i === steps.length - 1 ? Number.POSITIVE_INFINITY : Math.max(...seqs);
        if (b >= min && b < max) {
          b = min - 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  return Math.max(0, b);
}

/** 归档摘要行 source 词——archive-summary context 行判别键 */
export const ARCHIVE_SUMMARY_SOURCE = 'archive-summary';

/** 归档整理请求行 source 词——archive-review-request context 行判别键 */
export const ARCHIVE_REVIEW_REQUEST_SOURCE = 'archive-review-request';

/** 整理轮机制信封 requestId 前缀（archive 行生成——run 键 = 'run-' + requestId） */
export const ARCHIVE_REVIEW_REQUEST_PREFIX = 'archive-run-';

/** 整理轮 runId 前缀（'run-' + 机制信封 requestId 前缀——由前者派生，防两处字面量走散） */
export const ARCHIVE_REVIEW_RUN_PREFIX = 'run-' + ARCHIVE_REVIEW_REQUEST_PREFIX;

/**
 * 归档整理轮残留：请求注入行 + 整理轮自身的行（步事件 / 终稿 /
 * run-end / 轨迹伪行）。它们是压缩的机制材料——产物只有摘要行，回放与计量
 * 随它触发的那一代压缩出清：请求行走 rowShadowedBy 的 residue 标记，整理轮
 * 走 archiveReviewRunShadowed 整轮判。
 */
export function isArchiveReviewResidue(x: { source?: unknown; run?: unknown }): boolean {
  return x.source === ARCHIVE_REVIEW_REQUEST_SOURCE
    || (typeof x.run === 'string' && x.run.startsWith(ARCHIVE_REVIEW_RUN_PREFIX));
}

/**
 * 压缩合成 run 的 runId 中缀（词汇单源）：archive 行落 compaction 事件时
 * 同刻收束的占位 run——`<ts>-compaction-<uuid>`（ts = 归档请求时刻）。它是账本的
 * 机制材料（事件 / 回放代际标记），不是会话内容。
 */
export const COMPACTION_RUN_INFIX = '-compaction-';

/**
 * 压缩合成 run 判别：宿主未读计数不计它——机制维护面，与整理轮
 *（isArchiveReviewResidue）同族。前缀必须是时间戳：普通 run 的 requestId 来自
 * 调用方，含同形中缀不算。
 */
export function isCompactionRun(run: unknown): boolean {
  if (typeof run !== 'string') return false;
  const i = run.indexOf(COMPACTION_RUN_INFIX);
  return i > 0 && /^\d+$/.test(run.slice(0, i));
}

/**
 * 整理轮 run 级出清判据：起步时刻不晚于某代压缩收束时刻 → 整轮
 * 随该代出清。起步时刻 = 首条带时刻的非结果事实 / 聚合步 ts；步事件已随
 * 归档段搬走时（主日志只剩终稿与 run-end）回落收束时刻——收束早于压缩
 * 收束，起步必然更早。不按末事实判：整理轮若在压缩收束后仍有落账（超窗
 * 兜底时仍在途），其后半不该留在下一代回放里——产物（摘要行）另有单源，
 * 轨迹只是提交过程。非整理轮的 run 仍按末事实判整轮出清；跨压缩代的 run
 * 按步级出清（stepShadowMapOf——前半由摘要承载、后半由轨迹承载），不经过本判据。
 */
export function archiveReviewRunShadowed(rf: RunFactsV2, boundaries: CompactionFacts[]): boolean {
  let firstTs: number | undefined = rf.end?.timestamp;
  for (const ev of rf.events) {
    if (ev.kind === 'tool-call-result' || ev.timestamp === undefined) continue;
    if (firstTs === undefined || ev.timestamp < firstTs) firstTs = ev.timestamp;
  }
  for (const s of rf.aggregated ?? []) {
    if (typeof s.ts === 'number' && (firstTs === undefined || s.ts < firstTs)) firstTs = s.ts;
  }
  return firstTs !== undefined && boundaries.some((b) => b.endTs > 0 && firstTs <= b.endTs);
}

/**
 * 会话最新摘要文本（单一事实源）：最新未被任一压缩代
 * shadow 的 archive-summary 行；全部 shadow / 无行 → null（调用方回落
 * foldSummaryOf〔v2 存量代〕或 summaryTextOf〔v1 存量〕）。
 * 摘要行落在自身代边界之后（落账序：压缩轮事实 → 摘要行 → compaction
 * 事件），本轮永不被 shadow；下轮压缩把它划入旧代——新一代摘要行接替。
 */
export function foldDigestOf(fold: SessionFold): string | null {
  let best: { text: string; at: number } | null = null;
  for (const c of fold.contexts) {
    if (c.source !== ARCHIVE_SUMMARY_SOURCE || c.content.trim() === '') continue;
    const shadowed = fold.compactions.some((b) => rowShadowedBy(
      { ...(c.seq !== undefined ? { seq: c.seq } : {}), timestamp: c.timestamp },
      b,
    ));
    if (shadowed) continue;
    if (best === null || c.timestamp >= best.at) best = { text: c.content, at: c.timestamp };
  }
  return best?.text ?? null;
}

// —— 投影一：user 终稿层（projectUserReplay 谓词原样） ——

/** 投影排序键：送达时刻优先，其余行回落发言时刻 */
export function orderKeyOf(r: { deliveredAt?: number; timestamp: number }): number {
  return r.deliveredAt ?? r.timestamp;
}

export function foldUserReplay(fold: SessionFold): UserReplayRow[] {
  const out: Array<UserReplayRow & { ord: number }> = [];
  const seen = new Set<string>();
  const runsWithFinal = new Set<string>();
  // 送达时刻按**消息键**归集（跨域取在场值）——排队信的两份副本里
  // 只有接收方（agent 域入站行）带 deliveredAt（消费点落账），而下面两遍循环
  // 保留的可能是 user 域出站行（无该键）。不归集则去重把消费时刻丢掉、
  // 投影又按发送时刻排回原错位。
  const deliveredAtOf = new Map<string, number>();
  for (const r of fold.speech) {
    if (r.deliveredAt === undefined) continue;
    const key = r.requestId ?? r.messageId;
    if (!key) continue;
    const prev = deliveredAtOf.get(key);
    if (prev === undefined || r.deliveredAt > prev) deliveredAtOf.set(key, r.deliveredAt);
  }
  /** 消息键 → 送达时刻（跨域归集值优先，其次行自身） */
  const deliveredAtOfRow = (r: SpeechEvent): number | undefined => deliveredAtOf.get(r.requestId ?? r.messageId) ?? r.deliveredAt;
  // 接收方消费事实（requestId 键）：agent 域入站发言行（run / 排队消费点落账）
  // 或注入记录（steer 并入无入站行——账本记录归 journal-inject 与 settle 物化的
  // inject 行）。投递契约出站行（expectsInbound——user 域 send() 先 durable 后
  // 投递）尚无消费事实 = 在途（排队中 / 队列已删）：消息还没进入这边的会话，
  // 终稿层不投影——刷新 / 对账重拉不得把它投成已发言（与 QueueDock 双现）。
  const consumed = new Set<string>();
  for (const r of fold.speech) {
    if (r.domain !== 'user' && r.requestId !== undefined) consumed.add(r.requestId);
  }
  for (const c of fold.contexts) {
    if (c.domain !== 'user' && c.requestId !== undefined) consumed.add(c.requestId);
  }
  for (const rf of fold.runs.values()) {
    for (const ev of rf.events) if (ev.kind === 'inject' && ev.requestId !== undefined) consumed.add(ev.requestId);
  }
  for (const r of fold.speech) {
    if (r.agentId !== 'user') continue;
    if (r.domain === 'user' && r.expectsInbound === true && r.requestId !== undefined && !consumed.has(r.requestId)) continue;
    // 去重键缺席（手写夹具 / 极端存量的 undefined / 空串）不互吞——
    // 否则 seen.add(缺值) 会把后续全部无 id 行互吞
    if (r.messageId && seen.has(r.requestId ?? r.messageId)) continue;
    if (r.requestId !== undefined) seen.add(r.requestId);
    if (r.messageId) seen.add(r.messageId);
    // messageId 透出（主投影 turnId 打点源；亦使 ViewRow.message_id 与
    // peer 行对齐，anchor 派生受益同源）
    const at = deliveredAtOfRow(r);
    out.push({ role: 'user', agentId: 'user', content: r.content, ...(r.requestId !== undefined ? { requestId: r.requestId } : {}), timestamp: r.timestamp, ...(r.seq !== undefined ? { seq: r.seq } : {}), ...(at !== undefined ? { deliveredAt: at } : {}), ...(r.messageId ? { messageId: r.messageId } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), ...(r.payload !== undefined ? { payload: r.payload } : {}), ord: out.length });
  }
  // 第二循环两遍：先 user 域 agent 行（入站行 agent_id=sender——user 收到的
  // 投递事实，同键去重优先于 sender 域的出站/settle 行——跨会话发起会双写
  // sender 域出站行，同键在此被吞（UI 单份）；settle 同键并发亦由此兜住），
  // 再 agent 域自著行（agent_id=domain——终稿/通知）。user 域行不剔空文本
  // （run 键行语义——错误收束空回信是 user 的既得事实；IM 档空正文由
  // imStripSteps 自然滤）。
  const pushPeer = (r: SpeechEvent): void => {
    if (r.agentId === 'user') return; // user 行（通知行已归一 context——fold.speech 内不再混入）
    if (r.messageId && seen.has(r.requestId ?? r.messageId)) return;
    const run = r.run ?? r.sourceRun;
    if (run !== undefined && runsWithFinal.has(run)) return;
    if (r.requestId !== undefined) seen.add(r.requestId);
    if (r.messageId) seen.add(r.messageId);
    if (run !== undefined) runsWithFinal.add(run);
    // messageId 透出——主投影发言行携带 message_id（anchor 派生的锚目标；
    // 前端按 persistedMsgId 对锚）。
    const at = deliveredAtOfRow(r);
    out.push({ role: 'peer', agentId: r.agentId, content: r.content, ...(run !== undefined ? { run } : {}), ...(r.runMs !== undefined ? { runMs: r.runMs } : {}), ...(r.requestId !== undefined ? { requestId: r.requestId } : {}), timestamp: r.timestamp, ...(r.seq !== undefined ? { seq: r.seq } : {}), ...(at !== undefined ? { deliveredAt: at } : {}), ...(r.messageId ? { messageId: r.messageId } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), ord: out.length });
  };
  for (const r of fold.speech) {
    if (r.domain !== 'user') continue;
    pushPeer(r);
  }
  for (const r of fold.speech) {
    if (r.domain === 'user') continue;
    if (r.content.trim() === '') continue;
    pushPeer(r);
  }
  // 排序键 = 送达时刻优先（orderKeyOf——deliveredAt ?? 发言时刻）。只按
  // timestamp 排会把排队信（run 在途时发出、消费点落账）抬到在途 run 的
  // 终稿之前：展示序 ≠ 落账序，LLM 回放里「问二」跑到「答一」之前（答一被
  // 读成对问二的回答）。稳定：同刻 user 先于 peer（收集序）。
  return out
    .sort((a, b) => orderKeyOf(a) - orderKeyOf(b) || a.ord - b.ord)
    .map(({ ord: _ord, ...row }) => { void _ord; return row; });
}

// —— 会话文本回放（轻量视图——foldTextReplay 语义） ——

/** 文本投影（viewer 视角 role 变换；空 content/段行/注入行不入——归一化已滤） */
export function foldTextReplay(fold: SessionFold, viewer: string): Array<{ role: 'assistant' | 'user'; content: string }> {
  return fold.speech
    .filter((r) => r.content.trim() !== '')
    .map((r) => ({ role: r.agentId === viewer ? 'assistant' as const : 'user' as const, content: r.content }));
}
