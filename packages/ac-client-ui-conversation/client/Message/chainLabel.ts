// ============================================================
// client/Message/chainLabel.ts —— 链栏 label 派生（cr-1667）
//
// 纯函数（stepWindow / injectSlots 同款先例）：轮 + 链承载步 + 当前时刻 →
// 「思考过程 · X 步 · …」单行 label。此前内联在 TurnDisplayItem 的 computed
// 里，与流式计时器的启停耦合在一起。
//
// 耗时三级回落：
//   ① 直播期（now 非 null）：校准锚 + 前端续计（2026-09-21 计时反馈）——锚 =
//      after-step 逐步写入的后端权威耗时（runCalibMs / runCalibAt，取
//      runCalibAt 最大者），吸收帧传播延迟；无锚（首步收束前的过渡期）自本
//      run 前端起点（runStartAt）纯前端计时。严禁用会话首条消息 / 轮首步
//      时间戳冒充起点——会把轮间间隔算进当前 run。
//   ② 历史态：终稿行 runMs（cr-772 持久锚，挂首步）。
//   ③ 两者皆无（旧数据）：链首尾步时间戳差。
// 原第四级「从步 label 文案正则反解用时」（2026-01 双重保障补丁）退役：
// 显示文案不是数据源，cr-772 后的新数据不依赖它。
//
// 速率 = Σ步 completion / Σ步 API 流时间（after-step 逐步累计——run 未收束
// 即实时可见）。不用 total：prompt 随上下文单调膨胀，Σtotal/Σms 持续虚高；
// completion 是每步纯净新增，比率稳定收敛。分母 = dispatch 纯流时间（不含
// 工具执行/编排）；两者成对在场才计，旧数据整段省略。
// ============================================================

import { fmtElapsed } from '../feed.ts';
import type { Turn, TurnStep } from '../types.ts';

/** 校准锚：轮内 runCalibAt 最大的步上的 (runCalibMs, runCalibAt)；全缺席 → null */
function calibAnchor(steps: TurnStep[]): { ms: number; at: number } | null {
  let best: { ms: number; at: number } | null = null;
  for (const { assistant: a } of steps) {
    if (typeof a.runCalibMs === 'number' && typeof a.runCalibAt === 'number'
      && (!best || a.runCalibAt > best.at)) {
      best = { ms: a.runCalibMs, at: a.runCalibAt };
    }
  }
  return best;
}

/** 直播期耗时（ms）：校准锚在场 = 锚 + (now − 锚到达时刻)；否则自 run 起点纯前端计时 */
function liveElapsedMs(steps: TurnStep[], now: number): number | null {
  const anchor = calibAnchor(steps);
  if (anchor) return anchor.ms + Math.max(0, now - anchor.at);
  const first = steps.at(0)?.assistant;
  const t0 = first?.runStartAt ?? first?.timestamp ?? 0;
  return t0 ? Math.max(0, now - t0) : null;
}

/** 历史耗时锚：轮内首个带 runMs 的步（终稿行 runMs 挂首步——run 级单值取任一） */
function runMsOf(steps: TurnStep[]): number | null {
  for (const { assistant: a } of steps) {
    if (typeof a.runMs === 'number') return a.runMs;
  }
  return null;
}

/**
 * @param turn    轮（校准锚 / runMs / 收束标注扫全量步——纯正文首步可能不入链）
 * @param chain   链承载步（chainSteps 产物：步数 / 速率 / 合并计数取此）
 * @param now     直播期传当前时刻（毫秒）；非流式传 null
 */
export function chainLabelOf(turn: Turn, chain: TurnStep[], now: number | null): string {
  const steps = turn.steps;
  const live = now === null ? null : liveElapsedMs(steps, now);
  let elapsedSec: number;
  if (live !== null) {
    elapsedSec = Math.round(live / 1000);
  } else {
    const runMs = runMsOf(steps);
    const firstTs = chain.at(0)?.assistant.timestamp ?? chain.at(0)?.tools.at(0)?.timestamp ?? 0;
    const lastTs = chain.at(-1)?.assistant.timestamp ?? chain.at(-1)?.tools.at(-1)?.timestamp ?? 0;
    elapsedSec = runMs !== null
      ? Math.round(runMs / 1000)
      : firstTs && lastTs ? Math.max(0, Math.round((lastTs - firstTs) / 1000)) : 0;
  }
  let apiMs = 0;
  let apiCompletion = 0;
  for (const { assistant: a } of chain) {
    if (typeof a.apiMs === 'number' && typeof a.apiCompletion === 'number') {
      apiMs += a.apiMs;
      apiCompletion += a.apiCompletion;
    }
  }
  // 合并回复标注（cr-1544）：一次 run 消费 N 条排队信——取首步 mergedCount
  //（历史终稿行首步在场；直播期缺席）
  const mergedCount = chain.at(0)?.assistant.mergedCount;
  // 非正常收束标注（cr-1618）：max-steps / veto / error / interrupted 收束——
  // 读侧投影派生、收束重拉补齐；标注是词表单源的直出，前端不自建词表
  const finishLabel = steps.find((s) => s.assistant.finishLabel)?.assistant.finishLabel;
  // 形态（段间统一以「·」连接——与思考行/工具卡同款构造；各段按数据在场省略）：
  // 思考过程 · X 步 · 合并回复 N 条 · 步数预算耗尽 · 用时 99h59m59s · 速率 12.3 t/s
  const parts = [`思考过程 · ${chain.length} 步`];
  if (typeof mergedCount === 'number' && mergedCount > 1) parts.push(`合并回复 ${mergedCount} 条`);
  if (finishLabel) parts.push(finishLabel);
  if (elapsedSec > 0) parts.push(`用时 ${fmtElapsed(elapsedSec)}`);
  if (apiMs > 0) parts.push(`速率 ${(apiCompletion / (apiMs / 1000)).toFixed(1)} t/s`);
  return parts.join(' · ');
}
