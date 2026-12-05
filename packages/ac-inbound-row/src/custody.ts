// ============================================================
// custody.ts —— 任务看护策略纯逻辑（cr-1603 2026-12-05 B4，tickets-plan §3.5；架构档 §4.3）
//
// 看护是任务账旁的策略模块（inbound 行内，已订阅帧面），不是另一个行：循环 / 预算走事件，
// 停滞走定时扫——无事件是停滞的症状，纯事件驱动对停滞失明。本文件只放零 IO 的判据与配置
// 归一；订阅点、定时扫、介入动作（信封 / stop）在 service.ts。
//
// cr-1608 2026-12-05：预算缺省不限（budgetTokens = 0）——任务中断成本 > 超量 token 成本，
// 缺省不判越线、不介入、不投信；用量记账照旧（票累计是统计基础）。显式配置正预算时阈值
// 仍生效，但只登记越线 + 日志，绝不 steer / 投判定会话 / 终止 run。
// ============================================================
import { createHash } from 'node:crypto';

export interface CustodyConfig {
  /** false = 不循环检测、不预算对账、不停滞扫（已落的介入记录照旧可读） */
  enabled: boolean;
  /** 循环判据：同一错误在窗口内重复 / 同一步骤连续重复达此次数 → 一次检测；0 = 关 */
  loopRepeats: number;
  /** 预算观测阈值：票跨轮累计 token 超此值 → 只登记 + 日志（每轮一次，不介入）；0 = 不限（缺省） */
  budgetTokens: number;
  /** 停滞判据：在飞已绑派活超过此时长无账本写入 → 嫌疑（先 reconcile 再介入）；0 = 关 */
  stallMs: number;
}

/**
 * 缺省：循环 3 次 / **预算不限（0）** / 停滞 10 分钟（须短于 pendingTimeoutMs 缺省 30 分钟才抢在超时前介入）。
 * 预算缺省 0 是 cr-1608 的裁决：宁烧过量 token 不中断任务；用量记账不受影响。
 */
export const DEFAULT_CUSTODY: CustodyConfig = { enabled: true, loopRepeats: 3, budgetTokens: 0, stallMs: 600_000 };

/** 配置归一：缺失 / 非法项回缺省；数值项取非负整数，0 = 关闭该检测（预算 = 不限） */
export function normalizeCustody(raw: unknown): CustodyConfig {
  const c = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const count = (v: unknown, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : dflt);
  return {
    enabled: c.enabled !== false,
    loopRepeats: count(c.loopRepeats, DEFAULT_CUSTODY.loopRepeats),
    budgetTokens: count(c.budgetTokens, DEFAULT_CUSTODY.budgetTokens),
    stallMs: count(c.stallMs, DEFAULT_CUSTODY.stallMs),
  };
}

/** tool/result 帧里看护只看的字段 */
export interface ToolResultLike {
  ok: boolean;
  error?: string;
  name?: string;
  arguments?: string;
  output?: unknown;
}

/** 错误重复的观察窗（条）：窗内同一错误 ≥ N 即循环——被成功调用隔开也算 */
const ERROR_WINDOW = 10;
/** 错误签名长度（签名只做相等比较；截断防超长日志占内存） */
const ERROR_SIGN_CHARS = 200;
/** 追踪的 run 上限（在飞 run 远少于此；超出丢最早——防泄漏） */
const MAX_TRACKED_RUNS = 500;

interface RunLoops {
  /** 最近 ERROR_WINDOW 条失败结果的签名 */
  errors: string[];
  /** 当前连续同形的成功调用（签名 + 次数） */
  step: { sig: string; count: number } | undefined;
}

/**
 * 循环检测（事件路径：tool/result 帧，按 (conversationId, runId) 键）：
 *   · 同一错误在最近 ERROR_WINDOW 条失败结果里重复 ≥ repeats（签名 = 压空白后的错误文本）——
 *     「读失败 → 换个办法 → 再读同一个失败」是真实的死循环形态，被成功调用隔开也算；
 *   · 同一步骤（工具名 + 参数 + 结果摘要）**连续**重复 ≥ repeats——读 → 改 → 测的验证循环不会
 *     连续同形（读的内容会变），连续三次同参同果 = 卡死；只认连续，避免误伤正常的多轮验证。
 * 命中返回事实摘要并把该 run 的计数清零（下一次检测需重新累积——介入三级靠这个拉开），未命中 undefined。
 */
export class LoopTracker {
  private readonly runs = new Map<string, RunLoops>();

  onResult(key: string, r: ToolResultLike, repeats: number): string | undefined {
    const st = this.runs.get(key) ?? { errors: [], step: undefined };
    let hit: string | undefined;
    if (!r.ok) {
      const text = (r.error ?? '').replace(/\s+/g, ' ').trim() || '（工具失败，无错误文本）';
      const sig = 'E:' + text.slice(0, ERROR_SIGN_CHARS);
      st.errors.push(sig);
      if (st.errors.length > ERROR_WINDOW) st.errors.shift();
      const n = st.errors.filter((s) => s === sig).length;
      if (n >= repeats) hit = '同一错误重复 ' + n + ' 次：' + text.slice(0, 120);
    } else {
      const digest = createHash('sha1').update(JSON.stringify(r.output ?? null)).digest('hex');
      const sig = 'C:' + (r.name ?? '') + ':' + (r.arguments ?? '') + ':' + digest;
      if (st.step !== undefined && st.step.sig === sig) st.step.count += 1;
      else st.step = { sig, count: 1 };
      if (st.step.count >= repeats) hit = '同一步骤（' + (r.name ?? '工具') + '）连续重复 ' + st.step.count + ' 次';
    }
    if (hit !== undefined) {
      this.runs.delete(key);
      return hit;
    }
    if (!this.runs.has(key) && this.runs.size >= MAX_TRACKED_RUNS) {
      this.runs.delete(this.runs.keys().next().value as string);
    }
    this.runs.set(key, st);
    return undefined;
  }

  /** run 收束后释放（收束帧 / 对账结算时调用） */
  forget(key: string): void {
    this.runs.delete(key);
  }
}

/** 循环计数的 run 键（NUL 不在会话键 / runId 词汇表内） */
export function runKeyOf(conversationId: string, runId: string): string {
  return conversationId + '\u0000' + runId;
}
