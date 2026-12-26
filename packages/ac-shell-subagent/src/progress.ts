// ============================================================
// progress.ts —— 同壳任务进度派生（纯函数；cr-1489）
//
// 单源 = 会话账本步投影（foldStepsOf）：steps / total_steps / tool_calls /
// tokens 四数同源。此前四数两源走散（steps/tokens 读 run meters、
// tool_calls/last_step_at 读事件流），叠加步末计量经 events-core 漏读
// （计量挂在末相位行 = tool-call 时不收），表现为「三个 0 配一个 32」。
//
// 计量口径（改前必读）：步 usage.prompt = **该次调用的上下文长度**（每步
// 递增的累计上下文），不是步增量。真机账本（80 步）Σ步 usage.total =
// 8,381,854，而 run 级 usage.total = 170,827（末步口径）——求和是错的。
// 故本模块 tokens 取**末步** usage（total ?? prompt+completion），与
// run-end.usage.total 同口径，可互相校验；绝不跨步求和。
//
// 0 与「读不到」分离（硬契约）：无计量 → tokens: null + reason，永不写 0
// 冒充真 0；整个派生不可得（无账本 / 无 run 事实）→ available: false。
// ============================================================
import { foldStepsOf, type DomainFacts, type ProjectedStep, type RunFactsV2 } from 'ac-ledger';

/** 进度四数（口径见文件头；tokens 可空——空 = 未知，不是 0） */
export interface SubagentProgress {
  /** 当前 run 步数（运行中实时增长） */
  steps: number;
  /** 会话累计步数（全部 run） */
  total_steps: number;
  /** 当前 run token（末步上下文口径；null = 未知） */
  tokens: number | null;
  /** 会话累计 token（Σ各 run 末步口径；null = 至少一个 run 未知） */
  total_tokens: number | null;
  /** 当前 run 宿主级工具调用次数（子调用卡不计） */
  tool_calls: number;
  /** 最近一次步行落盘时刻（epoch ms） */
  last_step_at?: number;
  /** 距最近步的毫秒数（= 快照时刻 - last_step_at；长 = 疑似停滞——仅派生结果 runEnded=false 时成立：已收束 run 的长龄只是「距完成」） */
  since_last_step_ms?: number;
  /** [tokens=null] 未知原因（人读） */
  tokens_unavailable_reason?: string;
}

export type ProgressDerivation =
  | {
    available: true;
    value: SubagentProgress;
    /** 账本最新 run 已收束（run-end 在场，cr-2027）：四数与 last_step_at 属于一个已关闭的 run——会话若在飞，活跃的是尚未物化的新 run
     *  （首步前：归档整理 / 续聊唤起）或门态陈旧，两种都不是「无步进」证据 */
    runEnded: boolean;
  }
  | { available: false; reason: string };

/**
 * 单 run 的 token 口径：末步 usage（= run-end.usage.total 同口径）。
 * 末步无计量（provider 未回 usage）时回落 run-end 聚合——两者择一，
 * 绝不同时计入（防双计）。run 无步 = 真 0。
 */
function tokensOfRun(rf: RunFactsV2, steps: ProjectedStep[]): number | undefined {
  if (steps.length === 0) return 0;
  const u = steps[steps.length - 1]!.usage ?? rf.end?.usage;
  if (u === undefined) return undefined;
  return u.total ?? u.prompt + u.completion;
}

/** 账本事实 → 进度（纯函数；now 注入便于测试） */
export function deriveProgress(facts: DomainFacts, now: number = Date.now()): ProgressDerivation {
  const runs = [...facts.runs.values()];
  if (runs.length === 0) {
    return { available: false, reason: '账本内无 run 事实（任务尚未开跑）——步数 / token 未知，不是 0' };
  }
  let totalSteps = 0;
  // 会话累计：任一 run 未知 → 整体未知（不交付「少算一部分」的数）
  let totalTokens: number | null = 0;
  for (const rf of runs) {
    const steps = foldStepsOf(rf, [])?.steps ?? [];
    totalSteps += steps.length;
    const t = tokensOfRun(rf, steps);
    if (t === undefined) totalTokens = null;
    else if (totalTokens !== null) totalTokens += t;
  }
  // 当前 run = Map 插入序末位（= 文件序最新 run）
  const current = runs[runs.length - 1]!;
  const curSteps = foldStepsOf(current, [])?.steps ?? [];
  const tokens = tokensOfRun(current, curSteps);
  const tail = current.events[current.events.length - 1] as { timestamp?: number } | undefined;
  const lastTs = tail?.timestamp ?? current.end?.timestamp;
  const value: SubagentProgress = {
    steps: curSteps.length,
    total_steps: totalSteps,
    tokens: tokens ?? null,
    total_tokens: totalTokens,
    tool_calls: curSteps.reduce((n, s) => n + (s.toolCalls ?? []).filter((tc) => tc.subcall !== true).length, 0),
    ...(tokens === undefined && curSteps.length > 0
      ? { tokens_unavailable_reason: '账本末步无计量（provider 未回 usage）——未知，不是 0' }
      : {}),
    ...(typeof lastTs === 'number' ? { last_step_at: lastTs, since_last_step_ms: now - lastTs } : {}),
  };
  return { available: true, value, runEnded: current.end !== undefined };
}
