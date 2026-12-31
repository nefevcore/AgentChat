// ============================================================
// ac-alerts/src/policy.ts —— 分级 / 阈值 / 出口裁断（纯函数，方案 B）
//
// 规则：
//   · upstream（上游瞬时）：缺省 silent；聚合键 upstream|provider|sig，30min 聚合窗
//     （也是安静窗）；窗内累计 ≥ digestThreshold(3) → judge-digest 一封聚合摘要；
//     ≥ escalateThreshold(10) → escalate（升级需人介入）。providerOverrides.silentTransient
//     （缺省 zai-coding-cn）→ 全程 silent（只记账计数）。
//   · account（额度 / 凭据）：operator（告知运营者），actionable。
//   · platform：run-error(platform) / shell-crash(非熔断) → judge-digest（warn）；
//     circuit-broken → escalate（actionable）。
//   · 显式 settings.alerts.routes[kind] 覆盖上述裁断（旧值 judge/notify-only 已归一）。
// ============================================================
import type {
  AlertExit, AlertOccurrence, AlertRecord, AlertSeverity, AlertSignal, AlertsConfig, ProviderOverride,
} from './contract.ts';

/** 聚合卷保留的最近发生记录条数（环形缓冲上限） */
export const MAX_OCCURRENCES = 8;
/** 聚合卷记录的影响会话上限 */
export const MAX_CONVS = 16;

/** 信号 → 一次发生记录（只收在场字段） */
export function occurrenceOf(signal: AlertSignal, now: number): AlertOccurrence {
  return {
    ts: now,
    ...(signal.agentId !== undefined ? { agentId: signal.agentId } : {}),
    ...(signal.conv !== undefined ? { conv: signal.conv } : {}),
    ...(signal.run !== undefined ? { run: signal.run } : {}),
    ...(signal.provider !== undefined ? { provider: signal.provider } : {}),
    ...(signal.detail !== undefined ? { detail: signal.detail } : {}),
  };
}

export function appendOccurrence(prev: readonly AlertOccurrence[] | undefined, occ: AlertOccurrence): AlertOccurrence[] {
  const list = [...(prev ?? []), occ];
  return list.length > MAX_OCCURRENCES ? list.slice(list.length - MAX_OCCURRENCES) : list;
}

export function appendConv(prev: readonly string[] | undefined, conv: string | undefined): string[] {
  const list = [...(prev ?? [])];
  if (conv !== undefined && conv !== '' && !list.includes(conv)) list.push(conv);
  return list.length > MAX_CONVS ? list.slice(list.length - MAX_CONVS) : list;
}

export function providerOverrideOf(cfg: AlertsConfig, provider: string | undefined): ProviderOverride | undefined {
  return provider === undefined ? undefined : cfg.providerOverrides[provider];
}

/** upstream 聚合 / 安静窗（provider 覆盖优先） */
export function upstreamQuietMs(cfg: AlertsConfig, provider: string | undefined): number {
  return providerOverrideOf(cfg, provider)?.upstreamWindowMs ?? cfg.rules.upstreamWindowMs;
}

/** 卷的安静窗：upstream 按 provider 窗；其余 platforms/account 按 platformQuietMs */
export function quietMsOf(record: Pick<AlertRecord, 'origin' | 'subject'>, cfg: AlertsConfig): number {
  if (record.origin === 'upstream') return upstreamQuietMs(cfg, record.subject);
  return cfg.rules.platformQuietMs;
}

/** 闭卷后同键复现 reopen 窗 */
export function reopenMsOf(cfg: AlertsConfig): number {
  return cfg.rules.reopenWindowMs;
}

/** upstream 处置档：0 silent / 1 judge-digest / 2 escalate（provider silentTransient 恒 0） */
export function upstreamTier(count: number, cfg: AlertsConfig, provider: string | undefined): 0 | 1 | 2 {
  const o = providerOverrideOf(cfg, provider);
  if (o?.silentTransient === true) return 0;
  const digest = o?.digestThreshold ?? cfg.rules.digestThreshold;
  const escalate = Math.max(o?.escalateThreshold ?? cfg.rules.escalateThreshold, digest);
  if (count >= escalate) return 2;
  if (count >= digest) return 1;
  return 0;
}

export function exitOfTier(tier: 0 | 1 | 2): AlertExit {
  return tier === 2 ? 'escalate' : tier === 1 ? 'judge-digest' : 'silent';
}

export function severityOfTier(tier: 0 | 1 | 2): AlertSeverity {
  return tier === 2 ? 'actionable' : tier === 1 ? 'warn' : 'info';
}

/** 非 upstream（platform / account）基础出口与分级 */
export function baseExitOf(record: Pick<AlertRecord, 'kind' | 'sig'>): { exit: AlertExit; severity: AlertSeverity } {
  if (record.kind === 'quota' || record.kind === 'auth') return { exit: 'operator', severity: 'actionable' };
  if (record.kind === 'shell-crash') {
    return record.sig === 'CIRCUIT_BROKEN'
      ? { exit: 'escalate', severity: 'actionable' }
      : { exit: 'judge-digest', severity: 'warn' };
  }
  if (record.kind === 'rate-limit') return { exit: 'silent', severity: 'info' };
  // 旁路源 timer-health：平台侧定时面断档，缺省只入账（与持久观测面共用账本与统计）
  if (record.kind === 'timer-health') return { exit: 'silent', severity: 'info' };
  return { exit: 'judge-digest', severity: 'warn' };
}
