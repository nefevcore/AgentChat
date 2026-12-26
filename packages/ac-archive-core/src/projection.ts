// ============================================================
// projection.ts —— 回放口径投影单源
//
// 计量 = 回放口径的构造性统一：shadow 过滤（rowShadowedBy）+ 伪行合成
//（v2 事件行 → v1 段行同形——估算器只见 role 行）+ 摘要头选择（digest
// 单源 → v2 存量代 → v1 兼容窗）。本文件是唯一实现，消费方只传 facts 与
// 目录编排参数——估算与注入两份管线各写一份必然走散，故不留第二份。
// 依赖方向：ac-archive-core → ac-ledger-core（纯库 → 纯库）。
// ============================================================
import { estimateReplayTokens, type ArchiveMessage } from './index.ts';
import { rowShadowedBy, foldStepsOf, foldDigestOf, isArchiveReviewResidue, archiveReviewRunShadowed, firstSeenStepOrderOf, stepShadowMapOf, shadowedByAny, type SessionFold, type DomainFacts, type CompactionFacts } from 'ac-ledger-core';
import type { LedgerRow, ProjectedStep } from 'ac-ledger-core';

/**
 * 伪行合成输入：v2 会话步级事实 = 事件行（无 role——估算器只见 role 行），
 * 折叠出 steps 合成 v1 段行同形伪行。版本判据 = 行面而非头行：混合会话
 * 头行 version=1 永不重写，行面已是 v2 事件行——按头行守门会让伪行整代
 * 缺席（估算 12.7 万 vs 真实 105 万）。
 */
export function hasV2RowFace(rows: LedgerRow[]): boolean {
  return (rows as unknown as Array<Record<string, unknown>>).some(
    (r) => r.type !== undefined || r.seq !== undefined,
  );
}

/** 行时刻（账本行 timestamp = epoch ms——索引与估算同谓词） */
export function rowTsOf(r: { timestamp?: unknown }): number | undefined {
  return typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) ? r.timestamp : undefined;
}

/**
 * run 级 shadow 判定：有步事件 = 每步整步出清 ∧ 每条 inject 出清（与
 * trajectoryOfFacts 同判）；无步事件回落末事实 seq + 末时刻（事件 timestamp + 步 ts 并入）——
 * 整 run 属压缩前代则伪行不计。
 * 整理轮残留例外：archiveReviewRunShadowed 整轮判——起步不
 * 晚于某代压缩收束时刻即随该代出清，不看末事实（与 foldLlmReplay 同口径）。
 */
export function runShadowedOf(rf: DomainFacts['runs'] extends Map<string, infer R> ? R : never, run: string, boundaries: CompactionFacts[]): boolean {
  if (boundaries.length === 0) return false;
  if (isArchiveReviewResidue({ run })) return archiveReviewRunShadowed(rf, boundaries);
  // 有步事件时整 run 出清 = 每步整步出清 ∧ 每条 inject 出清（与 trajectoryOfFacts
  // 步级过滤同判）——按末非结果事实判会在末步 result 过界（边界落在步中间）时估算丢整轮、
  // 回放却保留该步（估算 ≠ 注入口径）。无步事件（聚合轨迹兜底 / 步事件已搬走）走末事实判。
  const stepShadow = stepShadowMapOf(rf, boundaries);
  if (stepShadow.size > 0) {
    if ([...stepShadow.values()].some((s) => !s)) return false;
    const injectOf = (ev: { seq?: number; timestamp?: number }): boolean => shadowedByAny(
      { ...(ev.seq !== undefined ? { seq: ev.seq } : {}), ...(ev.timestamp !== undefined ? { timestamp: ev.timestamp } : {}) },
      boundaries,
    );
    return rf.events.every((ev) => (ev.kind !== 'inject' ? true : injectOf(ev)));
  }
  let runSeq: number | undefined;
  let runTs: number | undefined;
  for (const ev of rf.events) {
    if (ev.kind === 'tool-call-result') continue;
    if (ev.seq !== undefined && (runSeq === undefined || ev.seq > runSeq)) runSeq = ev.seq;
    if (ev.timestamp !== undefined && (runTs === undefined || ev.timestamp > runTs)) runTs = ev.timestamp;
  }
  for (const s of rf.aggregated ?? []) {
    if (typeof s.ts === 'number' && (runTs === undefined || s.ts > runTs)) runTs = s.ts;
  }
  return boundaries.some((b) => rowShadowedBy(
    { ...(runSeq !== undefined ? { seq: runSeq } : {}), ...(runTs !== undefined ? { timestamp: runTs } : {}) },
    b,
  ));
}

/**
 * 回放投影（shadow 过滤 + 伪行合成 + 摘要头选择——三段公共核）。
 * summaryHead：digest 单源（V3 摘要行）在场时其正文已在 picked 内，
 * 调用方传 null 防双计；否则 v2 存量代（foldSummaryOf）或调用方自备
 * 的 v1 兼容窗文本。
 */
export interface ReplayProjection {
  /** shadow 过滤后的真行（activeOnly=false 时 = 原样全量） */
  picked: LedgerRow[];
  /** v2 run 轨迹伪行（估算器消费——role=agent 空 content 带 steps） */
  pseudo: ArchiveMessage[];
  /** 概要头（estimateReplayTokens opts.summary 取值；null = 不计） */
  summary: string | null;
}

export function replayProjection(
  rows: LedgerRow[],
  facts: DomainFacts,
  foldSummary: string | null,
  opts: { activeOnly?: boolean; viewer: string } = { viewer: '' },
): ReplayProjection {
  const boundaries = opts.activeOnly === true ? facts.compactions : [];
  // 整理轮残留随本代压缩出清，与 foldLlmReplay 同口径（估算 = 注入
  // 口径）——请求行带 residue 标记按时刻判；整理轮的行随 run 级判定整轮出清
  const residueRuns = new Set<string>();
  if (boundaries.length > 0) {
    for (const [run, rf] of facts.runs) {
      if (isArchiveReviewResidue({ run }) && runShadowedOf(rf, run, boundaries)) residueRuns.add(run);
    }
  }
  const shadowed = (r: LedgerRow): boolean => residueRuns.has(String(r.run)) || boundaries.some((b) => rowShadowedBy({
    ...(typeof r.seq === 'number' ? { seq: r.seq } : {}),
    ...(rowTsOf(r) !== undefined ? { timestamp: rowTsOf(r)! } : {}),
    residue: isArchiveReviewResidue({ source: r.source }),
  }, b));
  const pseudo: ArchiveMessage[] = [];
  if (facts.version >= 2 || hasV2RowFace(rows)) {
    for (const [run, rf] of facts.runs) {
      const steps = foldStepsOf(rf, facts.subcallArchive.filter((s) => s.run === run))?.steps ?? [];
      if (steps.length === 0) continue;
      if (boundaries.length > 0 && runShadowedOf(rf, run, boundaries)) continue;
      // 跨边界 run 按步过滤——与 foldLlmReplay.trajectoryOfFacts 同判（估算 = 注入口径；
      // 伪行整轮计、回放按步丢 → tokensAfter 失真）。首见序与 steps 长度不齐（聚合轨迹兜底 /
      // 步事件已搬走）= 无法对齐 → 保守全计。
      let kept = steps;
      if (boundaries.length > 0) {
        const order = firstSeenStepOrderOf(rf);
        if (order.length === steps.length) {
          const shadow = stepShadowMapOf(rf, boundaries);
          kept = steps.filter((_, i) => shadow.get(order[i]!) !== true);
        }
      }
      if (kept.length === 0) continue;
      pseudo.push({ role: 'agent', content: '', agent_id: facts.domain, steps: kept as unknown as ArchiveMessage['steps'], message_id: 'v2-' + run });
    }
  }
  const picked = boundaries.length > 0
    ? rows.filter((r) => !shadowed(r))
    : rows;
  return { picked, pseudo, summary: foldSummary };
}

/** 计量组合口：投影 → 回放口径估算值（归档阈值/水位判断唯一口径） */
export function replayTokensFor(proj: ReplayProjection, viewer: string): number {
  return estimateReplayTokens(
    [...proj.picked, ...proj.pseudo] as ArchiveMessage[],
    viewer,
    proj.summary !== null && proj.summary !== '' ? { summary: proj.summary } : {},
  );
}
