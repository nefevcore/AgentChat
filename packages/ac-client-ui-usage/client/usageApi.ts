// ============================================================
// ac-client-ui-usage/client/usageApi.ts —— 用量数据面
//（M28 P1 §4.1 原案：自 layout 随域迁入——TokenUsage 数据源）
//
// preview usage/tokens 形状 → TokenUsage 视图契约（UsageSummary）的
// 映射是本模块自己的应用代码（视图模型归消费方，非翻译层）。
// 日期筛选（days/from/to）客户端执行——preview 只有按日聚合。
// 原 webui api/usage 门面已退役〔M28 §4.2〕。
// UsageSummary 类型单源住本模块（TokenUsage.vue import type 消费）。
// ============================================================

// 缺省 rpc 锚并源 ac-client-ui-settings/client/rpcDefault（12 前端行同款先例；
// cr-334 前本包私存一份功能等价副本——重复实现并源纪律）
import { defaultRpc as wireRpc } from 'ac-client-ui-settings/client/api';
import { isPairKey } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B4）

// ---- preview 形状（ac-usage 五查询的 RPC 结果镜像） ----

interface PUsageAggregate {
  runs?: number;
  steps?: number;
  prompt: number;
  completion: number;
  total?: number;
  lastContextPrompt?: number;
  cacheHit?: number;
  cacheMiss?: number;
  /** API 流时间合计（ms；速率分母，旧后端/旧流水无） */
  elapsedMs?: number;
  /** 其中归档整理轮 run 数 / total 累加（origin=archive；cr-1751——旧后端缺失 → 0） */
  archiveRuns?: number;
  archiveTokens?: number;
}

export interface PUsageResult {
  byAgent: Record<string, PUsageAggregate>;
  byModel: Record<string, PUsageAggregate>;
  byDay: Array<PUsageAggregate & { date: string }>;
  /** 按日 × 模型交叉聚合（「按模型」堆叠图；旧后端缺失 → by_day_llm 空） */
  byDayModel?: Array<PUsageAggregate & { date: string; model: string }>;
  /** 按日 × 小时交叉聚合（负载热力图，cr-1570；旧后端缺失 → by_day_hour 空） */
  byDayHour?: Array<PUsageAggregate & { date: string; hour: number }>;
  byConversation: Record<string, PUsageAggregate>;
  /** 按端点对聚合（后端分类：user⇄agent / agent⇄agent；群与 singles 不进） */
  byPair?: Array<PUsageAggregate & { a: string; b: string }>;
  /** 按日 × 端点对交叉聚合（弦图统计范围——窗口过滤由此维重建 by_pair） */
  byDayPair?: Array<PUsageAggregate & { date: string; a: string; b: string }>;
  totals: PUsageAggregate;
}

/** Token 用量统计的日期范围参数（都不传 = 全部历史） */
export interface UsageRangeParams {
  /** 最近 N 天（含今日），如 30 */
  days?: number;
  /** 自定义区间起（YYYY-MM-DD，含） */
  from?: string;
  /** 自定义区间止（YYYY-MM-DD，含） */
  to?: string;
}

// ---- 视图契约（UsageSummary 单源；TokenUsage.vue import type 消费） ----

export interface UsageSummary {
  overall: {
    total_prompt_tokens: number;
    total_completion_tokens: number;
    total_tokens: number;
    total_react_steps: number;
    total_cache_hit: number;
    total_cache_miss: number;
    total_cache_hit_count: number;
    total_cache_miss_count: number;
    total_records: number;
    /** API 流时间合计（ms；token/s 速率分母。0 = 旧数据无计时，速率不显示） */
    total_elapsed_ms?: number;
    last_step_prompt_tokens?: number;
    last_step_total_tokens?: number;
    /** 其中归档整理轮（压缩机制成本；cr-1751 前的流水不含整理轮 → 0） */
    archive_runs?: number;
    archive_tokens?: number;
  };
  by_agent: Array<{
    agent: string;
    total_prompt_tokens: number;
    total_completion_tokens: number;
    total_tokens: number;
    total_react_steps: number;
    total_cache_hit: number;
    total_cache_miss: number;
    total_cache_hit_count: number;
    total_cache_miss_count: number;
    record_count: number;
    last_used: string;
  }>;
  by_day: Array<{
    date: string;
    total_prompt_tokens: number;
    total_completion_tokens: number;
    total_tokens: number;
    /** ReAct 步数（aggRow 透出；窗口重算 overall 步数用） */
    total_react_steps?: number;
    record_count: number;
    total_cache_hit?: number;
    total_cache_miss?: number;
    total_elapsed_ms?: number;
    last_step_prompt_tokens?: number;
    last_step_total_tokens?: number;
    archive_runs?: number;
    archive_tokens?: number;
  }>;
  by_pair: Array<{ a: string; b: string; total_tokens: number; record_count: number }>;
  /** 按日期 × 端点对聚合（弦图统计范围；范围过滤按窗口行求和重建 by_pair） */
  by_day_pair?: Array<{ date: string; a: string; b: string; total_tokens: number; record_count: number }>;
  /** 按日期 × 模型聚合（模型份额面积图 + 排行；旧后端缺失 → 空数组） */
  by_day_llm?: Array<{ date: string; llm: string; total_prompt_tokens: number; total_completion_tokens: number; total_tokens: number }>;
  /** 按日期 × 小时聚合（负载热力图，cr-1570；date/hour = 服务端展示时区墙钟切分〔cr-1751 起两维同 tz〕；旧后端缺失 → undefined） */
  by_day_hour?: Array<{ date: string; hour: number; runs: number; total_tokens: number }>;
  range?: { from: string | null; to: string | null };
}

function aggRow(a: PUsageAggregate | undefined) {
  return {
    total_prompt_tokens: a?.prompt ?? 0,
    total_completion_tokens: a?.completion ?? 0,
    total_tokens: a?.total ?? (a?.prompt ?? 0) + (a?.completion ?? 0),
    total_react_steps: a?.steps ?? 0,
    total_cache_hit: a?.cacheHit ?? 0,
    total_cache_miss: a?.cacheMiss ?? 0,
    total_cache_hit_count: 0,
    total_cache_miss_count: 0,
    record_count: a?.runs ?? 0,
    last_used: '',
    total_elapsed_ms: a?.elapsedMs ?? 0,
    archive_runs: a?.archiveRuns ?? 0,
    archive_tokens: a?.archiveTokens ?? 0,
  };
}

/** preview usage/tokens → UsageSummary。
 *  by_pair 优先取后端 byPair（端点对已分类：user⇄agent + agent⇄agent 委托，
 *  群/独立会话不进）；旧后端无 byPair 时从 byConversation 推导 fallback
 *  （1v1 会话键 = agentId → user↔agent 弦；含 '~' 与未知名跳过——
 *  旧推导曾把群 gid / singles sid 误挂成弦端）。 */
export function toUsageSummary(u: PUsageResult, agentIds: Set<string> = new Set()): UsageSummary {
  const byAgent = Object.entries(u.byAgent).map(([agent, a]) => ({ agent, ...aggRow(a) }));
  const byDay = u.byDay.map((d) => ({
    date: d.date,
    ...aggRow(d),
    last_step_prompt_tokens: d.lastContextPrompt ?? 0,
  }));
  let byPair: UsageSummary['by_pair'];
  if (Array.isArray(u.byPair)) {
    byPair = u.byPair.map((p) => ({
      a: p.a,
      b: p.b,
      total_tokens: p.total ?? p.prompt + p.completion,
      record_count: p.runs ?? 0,
    }));
  } else {
    byPair = [];
    for (const [conv, a] of Object.entries(u.byConversation)) {
      if ((a.total ?? a.prompt) <= 0) continue;
      if (isPairKey(conv)) continue; // 委托对键：旧后端未分类，跳过（防错挂）
      if (agentIds.size > 0 && !agentIds.has(conv)) continue; // 群/singles/未知名
      byPair.push({ a: 'user', b: conv, total_tokens: a.total ?? a.prompt + a.completion, record_count: a.runs ?? 0 });
    }
  }
  const dates = byDay.map((d) => d.date).sort();
  const byDayLlm = (u.byDayModel ?? []).map((r) => ({
    date: r.date,
    llm: r.model,
    total_prompt_tokens: r.prompt,
    total_completion_tokens: r.completion,
    total_tokens: r.total ?? r.prompt + r.completion,
  }));
  // 热力图格 = 日 × 小时桶（runs / token / 会话数三指标；旧后端无此维 → undefined）
  const byDayHour = u.byDayHour?.map((r) => ({
    date: r.date,
    hour: r.hour,
    runs: r.runs ?? 0,
    total_tokens: r.total ?? r.prompt + r.completion,
  }));
  // undefined 保留（旧后端无此维的信号——filterUsageRange 据此保持 by_pair 全量近似）
  const byDayPair = u.byDayPair?.map((r) => ({
    date: r.date,
    a: r.a,
    b: r.b,
    total_tokens: r.total ?? r.prompt + r.completion,
    record_count: r.runs ?? 0,
  }));
  return {
    overall: {
      ...aggRow(u.totals),
      total_records: u.totals.runs ?? 0,
      last_step_prompt_tokens: u.totals.lastContextPrompt ?? 0,
    },
    by_agent: byAgent,
    by_day: byDay,
    by_pair: byPair,
    by_day_pair: byDayPair,
    by_day_llm: byDayLlm,
    by_day_hour: byDayHour,
    range: dates.length > 0 ? { from: dates[0], to: dates[dates.length - 1] } : { from: null, to: null },
  };
}

/** 日期范围过滤：by_day/by_day_llm 行过滤 + overall 从过滤行重算 + by_pair 从
 *  by_day_pair 窗口行求和重建（by_agent 无日期维度，近似全量）。by_day_pair
 *  缺失（旧后端）→ by_pair 保持全量近似，不误杀。 */
export function filterUsageRange(summary: UsageSummary, params: UsageRangeParams): UsageSummary {
  if (!params.days && !params.from && !params.to) return summary;
  const cutoff = params.days ? Date.now() - params.days * 86_400_000 : 0;
  const fromDay = params.from ?? '0000-00-00';
  const toDay = params.to ?? '9999-99-99';
  const inRange = (date: string) => date >= fromDay && date <= toDay && (!params.days || new Date(date).getTime() >= cutoff);
  const rows = summary.by_day.filter((d) => inRange(d.date));
  const llmRows = (summary.by_day_llm ?? []).filter((d) => inRange(d.date));
  const hourRows = (summary.by_day_hour ?? []).filter((d) => inRange(d.date));
  const sum = (pick: (d: UsageSummary['by_day'][number]) => number) => rows.reduce((s, d) => s + pick(d), 0);
  // 弦图数据源重建：窗口内日 × 端点对行按端点对求和（排序同后端口径 total 降序）
  const pairAcc = new Map<string, { a: string; b: string; total_tokens: number; record_count: number }>();
  for (const r of summary.by_day_pair ?? []) {
    if (!inRange(r.date)) continue;
    const acc = pairAcc.get(`${r.a}|${r.b}`);
    if (acc) {
      acc.total_tokens += r.total_tokens;
      acc.record_count += r.record_count;
    } else {
      pairAcc.set(`${r.a}|${r.b}`, { a: r.a, b: r.b, total_tokens: r.total_tokens, record_count: r.record_count });
    }
  }
  const pairRows = [...pairAcc.values()].sort((x, y) => y.total_tokens - x.total_tokens);
  return {
    ...summary,
    by_day: rows,
    by_day_llm: llmRows,
    ...(summary.by_day_hour !== undefined ? { by_day_hour: hourRows } : {}),
    ...(summary.by_day_pair !== undefined ? { by_pair: pairRows } : {}),
    // 全部可加字段都从窗口行重算：漏算 cache_hit 会让「累计命中 / 窗口内输入」
    // 出现 >100% 的命中率（cr-1567 实测 111.9%——totals 是全历史值）
    overall: {
      ...summary.overall,
      total_prompt_tokens: sum((d) => d.total_prompt_tokens),
      total_completion_tokens: sum((d) => d.total_completion_tokens),
      total_tokens: sum((d) => d.total_tokens),
      total_cache_hit: sum((d) => d.total_cache_hit ?? 0),
      total_cache_miss: sum((d) => d.total_cache_miss ?? 0),
      total_react_steps: sum((d) => d.total_react_steps ?? 0),
      total_records: sum((d) => d.record_count),
      total_elapsed_ms: sum((d) => d.total_elapsed_ms ?? 0),
      archive_runs: sum((d) => d.archive_runs ?? 0),
      archive_tokens: sum((d) => d.archive_tokens ?? 0),
    },
  };
}

/** Token 用量统计（TokenUsage 面板数据源；rpc 可注入供测试）。
 *  聚合 agents/list 名册（旧后端 byPair fallback 的端点判别用；失败容忍）。 */
export async function fetchUsageTokens(
  params: UsageRangeParams = {},
  rpc: { call<T>(method: string, p?: Record<string, unknown>): Promise<T> } = wireRpc,
): Promise<UsageSummary> {
  const [raw, agentsR] = await Promise.all([
    rpc.call<PUsageResult>('usage/tokens'),
    rpc.call<{ agents?: Array<{ id: string }> }>('agents/list').catch(() => undefined),
  ]);
  return filterUsageRange(
    toUsageSummary(raw, new Set((agentsR?.agents ?? []).map((a) => a.id))),
    params,
  );
}
