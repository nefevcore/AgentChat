// ============================================================
// ac-alerts/src/contract.ts —— 内部告警域契约（方案 B：分级 / 聚合 / 四出口）
//
// 定位：宿主侧单枢轴——告警源（run/settled 投影行文案分类 + 监护事件）→
// origin/sig 分类 + 聚合键（upstream|provider|sig；其余 kind|subject）+ 安静窗 /
// reopen 同 id + 阈值分级 → 四出口 routing（silent / judge-digest / operator /
// escalate）→ 记账 meta/alerts.jsonl（append-only，宿主单写者）。
// 系统只记账不拆解：解释与处置归判定者及其分派出的会话；修复边界 = 只读诊断 +
// 通知 + resolve_alert 登记处置（不自动重启 / 不切 provider）。
// ============================================================
import * as path from 'node:path';

/**
 * 告警类（五源）：额度类三词主体 = provider；run-error / shell-crash 主体 = agentId
 *（upstream 的 run-error 主体 = provider）；timer-health 旁路源主体 = 'timer'。
 */
export type AlertKind = 'quota' | 'auth' | 'rate-limit' | 'run-error' | 'shell-crash' | 'timer-health';

/** 归属：upstream 上游/网络/模型服务侧；platform 平台内部；account 账号级（额度 / 凭据） */
export type AlertOrigin = 'upstream' | 'platform' | 'account';

/** 分级（要不要打扰人）：info 只记账 / warn 聚合摘要给判定者 / actionable 需运营者或人介入 */
export type AlertSeverity = 'info' | 'warn' | 'actionable';

/**
 * 四出口（账行 route 字段 = 实际走的出口）：
 *   · silent        只记账 + alert/raised 帧，不上行
 *   · judge-digest  聚合摘要经入向通道进判定会话（判定者默认静默闭卷，不推运营者）
 *   · operator      告知运营者（判定信指示 send_reply 一句告知运营者后闭卷）
 *   · escalate      升级需人介入（判定信指示 send_reply + 视情 dispatch_task 分派诊断）
 */
export type AlertExit = 'silent' | 'judge-digest' | 'operator' | 'escalate';

/** 历史名沿用：账行 / 判定信 / 面板消费四出口 */
export type AlertRoute = AlertExit;

/** 账行事件（alerts.jsonl 每行一个；折叠 = 同 alertId 末行胜出，resolved 闭卷） */
export type AlertEvent =
  | 'raised'       // 开卷：首次告警
  | 'repeat'       // 聚合窗内复现：count++ / lastAt 前移，不处置
  | 'escalated'    // 阈值进位 / 冷却过期后复现：阶梯进位，再处置一次
  | 'reopened'     // 闭卷后 reopen 窗内同键复现：同 alertId 续卷（不换新 id）
  | 'degraded'     // 判定会话上由本告警点火的 run 撞 QUOTA/AUTH → judgeDegraded，此后本卷只 silent
  | 'resolved';    // 闭卷：健康信号 / 安静窗 / 判定者登记处置

/** 聚合卷里的一次发生记录（环形缓冲，最多 MAX_OCCURRENCES 条） */
export interface AlertOccurrence {
  ts: number;
  agentId?: string;
  conv?: string;
  run?: string;
  provider?: string;
  detail?: string;
}

/** 告警账行（alerts.jsonl wire 形 = 折叠态 = alert/raised 帧载荷） */
export interface AlertRecord {
  /** 文件内单调序号（1 起） */
  seq: number;
  /** 事件时刻（纪元毫秒） */
  ts: number;
  event: AlertEvent;
  /** 开卷 id（一次告警周期内恒定；reopen 同 id；闭卷超过 reopen 窗后同键再开卷新 id） */
  alertId: string;
  kind: AlertKind;
  /** 去重主体：额度类 = provider id；run-error(upstream) = provider；其余 = agentId */
  subject: string;
  /** 累计复现次数（开卷 1 起，reopen 续计） */
  count: number;
  firstAt: number;
  lastAt: number;
  /** 阶梯位（upstream = 处置档 0/1/2；非 upstream = 已处置次数——下一次冷却取 ladder[min(level, 末位)]） */
  level: number;
  /** 本条事件实际走的出口（被 maxPerHour / 降级 / 入向通道缺席截流时为 silent） */
  route: AlertRoute;
  /** 归属 / 错误签名 / 分级（方案 B；旧账行可缺省） */
  origin?: AlertOrigin;
  sig?: string;
  severity?: AlertSeverity;
  /** 最近发生记录（聚合卷的现场时间线，最多 MAX_OCCURRENCES 条） */
  occurrences?: AlertOccurrence[];
  /** 影响会话（去重列表，最多 MAX_CONVS 个） */
  convs?: string[];
  /** 上次处置时刻（raised / escalated / reopened 处置时落；repeat 不前移它） */
  dispatchedAt?: number;
  agentId?: string;
  conv?: string;
  run?: string;
  provider?: string;
  /** 现场文案（errorMessage ≤ 500 字 / 监护事件摘要） */
  detail?: string;
  judgeDegraded?: boolean;
  /** resolved 行：闭卷缘由（healthy 健康复位 / judge 判定者登记 / quiet 安静窗） */
  reason?: 'healthy' | 'judge' | 'quiet';
}

/** 告警源信号（采集点归类后的最小事实——去重 / 记账 / 处置都按它） */
export interface AlertSignal {
  kind: AlertKind;
  subject: string;
  /** 归属（upstream / platform / account） */
  origin: AlertOrigin;
  /** 错误签名（ETIMEDOUT / ECONNRESET / LLM_TIMEOUT / STREAM_ERROR / HTTP_5XX / HTTP_429 / QUOTA ...） */
  sig: string;
  agentId?: string;
  conv?: string;
  run?: string;
  provider?: string;
  detail?: string;
}

/** run/settled 投影帧 args[0] 的本域读面子集（ac-wire-format ledger-projection 产出的键名） */
export interface RunSettledView {
  agent?: string;
  conversationId?: string;
  run?: string;
  finish?: string;
  error?: string;
  provider?: string;
}

/**
 * 监护编排事件读面子集（apps/host/supervise.ts SuperviseEvent 的结构镜像——不 import
 * 宿主 app 包：ac-host-app → ac-host-rows → 本包已成链，反向 type 依赖即工作区环）。
 * 字段与源逐一对应（双向结构可赋——测试以本型发事件、服务以源型收）。
 */
export type SuperviseEventView =
  | { type: 'adopted'; agentId: string; bootId: string; transportHint: string; pid: number }
  | { type: 'respawned'; agentId: string; attempt: number; delayMs: number }
  | { type: 'shell-exit'; agentId: string; code: number | null; signal?: string | null; stderrTail?: string[] }
  | { type: 'declared-dead'; agentId: string; reason: 'heartbeat-lost' | 'idle-exit' }
  | { type: 'circuit-broken'; agentId: string; consecutiveCrashes: number };

/** 解析后的 settings.alerts（缺省值即实现兜底常量——config.ts 单源） */
export interface AlertsConfig {
  enabled: boolean;
  /** 显式按类覆盖出口（缺省为空 = 按 origin/sig 规则；旧值 judge→judge-digest / notify-only→silent） */
  routes: Partial<Record<AlertKind, AlertExit>>;
  /** 冷却阶梯 ms（升序；非 upstream 类按已处置次数进位，末位封顶） */
  cooldowns: number[];
  /** 全局闸：每小时非 silent 判定信上限（超出 → 本次 silent） */
  maxPerHour: number;
  /** 阈值与窗口规则 */
  rules: AlertRules;
  /** provider 级覆盖（常态噪声：silentTransient 全程 silent；可调阈值/窗口） */
  providerOverrides: Record<string, ProviderOverride>;
}

/** 阈值与窗口规则（缺省值见 config.ts DEFAULT_RULES） */
export interface AlertRules {
  /** upstream 聚合 / 安静窗 ms：同键在该窗内合并为同一卷，超过即安静窗自动闭卷 */
  upstreamWindowMs: number;
  /** upstream 累计到该次数 → judge-digest（聚合摘要） */
  digestThreshold: number;
  /** upstream 累计到该次数 → escalate（升级需人介入） */
  escalateThreshold: number;
  /** platform/account 安静窗 ms（无健康信号时自动闭卷） */
  platformQuietMs: number;
  /** 闭卷后同键复现 reopen 窗（窗内同 alertId 续卷；窗外新 id） */
  reopenWindowMs: number;
}

/** provider 级覆盖 */
export interface ProviderOverride {
  /** 该 provider 的上游瞬时全程 silent（已知常态噪声：只记账计数，不叫判定、不打扰人） */
  silentTransient?: boolean;
  digestThreshold?: number;
  escalateThreshold?: number;
  upstreamWindowMs?: number;
}

/** 告警账文件（meta/ 数据分层第二层；实例级事实跨 Agent——provider 额度、壳死亡） */
export function alertsFile(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'meta', 'alerts.jsonl');
}

/** 告警统计投影（只读派生文件，可随时从 alerts.jsonl 重建；单写者仍是宿主） */
export function alertsStatsFile(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'meta', 'alerts-stats.json');
}
