// ============================================================
// estimate.ts —— 回放口径估算的壳侧组合口（账本读面 → 投影 → 计量）
//
// 归档阈值 / 自主压缩回执 / system_status context 仪表三处同一口径：
// readLedger 行面 + readDomainFacts 域事实 → ac-archive-core replayProjection
//（shadow 过滤 + v2 步伪行合成）→ replayTokensFor。任一处另写一份估算必然
// 走散（cr-2178 实锤：system_status 只数 role=agent 发言行，20 万 token 的
// 会话报 1.5 千——Agent 据此判断「值不值压缩」等于盲判）。
// 摘要头恒 null：archive-summary 行正文在 picked 内计量，头不另发防双计。
// ============================================================
import { replayProjection, replayTokensFor } from 'ac-archive-core';
import { readDomainFacts, readLedger, type DomainFacts, type LedgerRow } from 'ac-ledger';

export interface ReplayEstimateOptions {
  /** 只计活跃代——被任一压缩代边界 shadow 的行 / 步伪行剔除 */
  activeOnly?: boolean;
  /** 调用方已读过的账本行面 / 域事实直传（一次读面供多处计量共用） */
  rows?: LedgerRow[];
  facts?: DomainFacts;
}

/** 会话回放口径 token 估算（viewer = 本 agent） */
export function replayTokensOfDir(dir: string, agentId: string, opts: ReplayEstimateOptions = {}): number {
  const rows = opts.rows ?? readLedger(dir).rows;
  const facts = opts.facts ?? readDomainFacts(dir, agentId);
  return replayTokensFor(replayProjection(rows, facts, null, { activeOnly: opts.activeOnly, viewer: agentId }), agentId);
}
