// ============================================================
// ac-alerts/src/contract.ts —— 内部告警域契约（cr-1984）
//
// 定位：宿主侧单枢轴——告警源（run/settled 投影行文案分类 + 监护事件）→
// (kind, subject) 去重 + 冷却阶梯 → 判定会话（origin:'alert' 事件信封）或
// notify-only（零 LLM）→ 记账 meta/alerts.jsonl（append-only，宿主单写者）。
// 系统只记账不拆解：解释与处置归判定会话；修复边界 v1 = 只读诊断 + 通知 +
// alert_resolve 登记处置（不自动重启 / 不切 provider）。
// ============================================================
import * as path from 'node:path';

/** 告警类（四源）：额度类三词主体 = provider；后两词主体 = agentId */
export type AlertKind = 'quota' | 'auth' | 'rate-limit' | 'run-error' | 'shell-crash';

/** 路由：judge = 投判定会话起 run；notify-only = 只记账 + 零 LLM 广播（system-events / 帧） */
export type AlertRoute = 'notify-only' | 'judge';

/** 账行事件（alerts.jsonl 每行一个；折叠 = 同 alertId 末行胜出，resolved 闭卷） */
export type AlertEvent =
  | 'raised'       // 开卷：首次告警（已按路由处置一次）
  | 'repeat'       // 冷却内复现：count++ / lastAt 前移，不处置
  | 'escalated'    // 冷却过期后复现：阶梯进位，再处置一次
  | 'degraded'     // 判定 run 撞 QUOTA/AUTH → judgeDegraded，此后本卷只 notify-only
  | 'undelivered'  // 判定信重投超限（邮局拒收 / 入口闸拒）
  | 'delivered'    // 此前 undelivered 的卷重投成功
  | 'resolved';    // 闭卷：健康信号复位 / 判定会话登记处置

/** 告警账行（alerts.jsonl wire 形 = 折叠态 = alert/raised 帧载荷） */
export interface AlertRecord {
  /** 文件内单调序号（1 起） */
  seq: number;
  /** 事件时刻（纪元毫秒） */
  ts: number;
  event: AlertEvent;
  /** 开卷 id（一次告警周期内恒定；闭卷后同键再开卷新 id） */
  alertId: string;
  kind: AlertKind;
  /** 去重主体：额度类 = provider id；run-error / shell-crash = agentId */
  subject: string;
  /** 累计复现次数（开卷 1 起） */
  count: number;
  firstAt: number;
  lastAt: number;
  /** 本条事件时点的阶梯位（已处置次数——下一次冷却取 ladder[min(level, 末位)]） */
  level: number;
  /** 本条事件实际走的路由（judge 被 maxPerHour / 降级 / 无判定者截流时为 notify-only） */
  route: AlertRoute;
  /** 上次处置时刻（raised / escalated 落；冷却窗从此起算——repeat 不前移它） */
  dispatchedAt?: number;
  agentId?: string;
  conv?: string;
  run?: string;
  provider?: string;
  /** 现场文案（errorMessage ≤ 500 字 / 监护事件摘要） */
  detail?: string;
  judgeDegraded?: boolean;
  undelivered?: boolean;
  /** resolved 行：闭卷缘由 */
  reason?: 'healthy' | 'judge';
}

/** 告警源信号（采集点归类后的最小事实——去重 / 记账 / 处置都按它） */
export interface AlertSignal {
  kind: AlertKind;
  subject: string;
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
  /** run 成因（cr-1984 直通）：origin='alert' 的收束行免疫告警 */
  origin?: string;
  /** 驱动信封 requestId（cr-1618）——判定 run 收束回锚到被判定告警 */
  envelopeId?: string;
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
  /** 判定 Agent（settings.alerts.judgeAgentId > inbound.reception.agentId）；缺席 = 全部 notify-only */
  judgeAgentId?: string;
  routes: Record<AlertKind, AlertRoute>;
  /** 冷却阶梯 ms（升序；位 = 已处置次数，末位封顶） */
  cooldowns: number[];
  /** 全局闸：每小时判定信上限（超出 → 本次 notify-only） */
  maxPerHour: number;
  /** 零 LLM 广播面：system-events（[系统状态] 注入）/ frame（alert/raised 前端帧） */
  notifyVia: Array<'system-events' | 'frame'>;
}

/** 告警账文件（meta/ 数据分层第二层——与 system-events.jsonl 同域；实例级事实跨 Agent） */
export function alertsFile(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'meta', 'alerts.jsonl');
}

/** 判定会话 uuid 持久位（meta/alerts-state.json { judgeConv }） */
export function alertsStateFile(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'meta', 'alerts-state.json');
}
