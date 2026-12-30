// ============================================================
// ac-usage —— 用量统计服务（usage 双轨的消费侧）
//
//   · 记账通道 = 订阅 loop/after-run（emit 面，零 inject、零侵入）
//   · 双轨语义在契约（ac-agent-loop LoopRunUsage）：
//     覆盖 = 当次上下文（末步 prompt/total）· 累加 = 总用量
//     （promptAccumulated/completion）· cache hit/miss · react_steps
//   · 归档整理轮（origin=archive）：累加轨照记（真实计费事实——压缩成本
//     要看得到）；覆盖轨（lastContextPrompt/lastCache*）与 KV timeline 不记
//     （整理轮的巨型上下文不代表会话占用）
//   · 审计流水：<root>/usage/usage-<date>.jsonl（本服务自有目录；append
//     失败尽力而为不阻塞事件链；文件名 = UTC 日切片）
//   · 日/小时桶键 = 展示时区墙钟切分（options.tz → resolveTimezone，缺省
//     DEFAULT_TZ；日桶与小时桶必须同 tz，否则同一个 byDayHour 键里混两个时区）
//   · 查询面：内存聚合（boot 起）byAgent/byModel/byDay/byDayModel/byDayPair/
//     byPair/byConversation/bySelfSession/conversationTimeline/totals/auditFiles
//
// 构造期回读全部 usage-*.jsonl 重建内存聚合（重启即恢复；单机量级全量回读
// 毫秒级，不引入快照缓存——快照版本演进成本大于收益，有性能证据再议）。
// 损坏行/缺字段行宽容跳过；同 agent 同 runId 重复行只取首行（回放去重，身份键
// 必须含 agent——群扇出各成员共享 run-g-* 各自计量不互斥；入账口幂等前的存量
// 双计在聚合面修正）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { ARCHIVE_RUN_ORIGIN, isArchiveReviewRun, resolveTimezone, utcDayKey, zonedDayKey, zonedHour } from 'ac-core-utils'; // 机制 run 标记/ 整理轮成因词/ 日键：文件名 UTC、桶键展示时区
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源
import type { LoopRunResult, LoopRunUsage } from 'ac-agent-loop';
import { DEEPSEEK_DAILY_TZ, shiftDateKey, shanghaiDateKey, summarizeDeepSeekDay, type DeepSeekDailyResult } from './pricing.ts';
export * from './events.ts';
export * from './pricing.ts';

/** 行配置 */
export interface UsageRowOptions {
  /** 数据根（缺省 './data'；审计流水 = <root>/usage/usage-<date>.jsonl） */
  root?: string;
  /** 聚合日/小时桶的展示时区（IANA 名；空/非法 → DEFAULT_TZ。存储文件名仍 UTC 日切片） */
  tz?: string;
}

/** 聚合桶（按 agent / 按模型两个维度共用形状） */
export interface UsageAggregate {
  /** run 数 */
  runs: number;
  /** ReAct 步数合计 */
  steps: number;
  /** 累加轨：输入 token 合计 */
  prompt: number;
  /** 补全 token 合计 */
  completion: number;
  /** 累加轨：总 token 合计（无 total 供给的步按 prompt+completion 折算） */
  total: number;
  /** 最近一次 run 的当次上下文（覆盖轨） */
  lastContextPrompt: number;
  /** 最近一次 run 的缓存命中/未命中 token（覆盖轨——Token 弹层"最近一次
   *  命中率"；多步 run 为各步合计，命中率 = hit / (hit + miss)） */
  lastCacheHit: number;
  lastCacheMiss: number;
  /** 累加轨：缓存命中/未命中 token 合计（会话累计命中率） */
  cacheHit: number;
  cacheMiss: number;
  /**
   * 累加轨：API 流时间合计（毫秒；LoopRunUsage.elapsedMs 各 run 累加）
   * ——token/秒速率的分母（总 total / 总 elapsedMs）。只含 LLM API 流
   * 时间，工具执行/编排/重试退避不计入；旧流水行无此键 = 0（速率不显示）。
   */
  elapsedMs?: number;
  /** 其中归档整理轮 run 数（origin=archive；计入 runs 与全部累加轨，不计覆盖轨） */
  archiveRuns: number;
  /** 其中归档整理轮的 total 累加（看板「压缩成本」的 token 口径） */
  archiveTokens: number;
}

/** 按日聚合桶（跨天可比） */
export interface UsageDayAggregate extends UsageAggregate {
  /** YYYY-MM-DD（展示时区 tz 的墙钟日；文件名仍 UTC 日） */
  date: string;
}

/** 按日 × 小时交叉聚合桶（负载热力图数据源） */
export interface UsageDayHourAggregate extends UsageAggregate {
  /** YYYY-MM-DD（展示时区 tz） */
  date: string;
  /** 0-23（展示时区 tz 的小时——与 date 同 tz） */
  hour: number;
}

/** 按日 × 模型交叉聚合桶（「按模型」堆叠图数据源） */
export interface UsageDayModelAggregate extends UsageAggregate {
  /** YYYY-MM-DD */
  date: string;
  model: string;
}

/** 按日 × 模型 × 小时交叉聚合桶（DeepSeek 峰谷价日消耗派生数据源） */
export interface UsageDayModelHourAggregate extends UsageAggregate {
  /** YYYY-MM-DD */
  date: string;
  /** 0-23（展示时区 tz） */
  hour: number;
  model: string;
}

/** 按端点对聚合（弦图数据源：a/b 为两端 Agent id，'user' = 用户侧） */
export interface UsagePairAggregate extends UsageAggregate {
  a: string;
  b: string;
}

/** 会话 run 级缓存行（KV 缓存率走势数据源；audit 行的内存投影）。
 *  run 内 steps 逐步行（步级 LlmUsage.cacheHit/cacheMiss + 步收束 ts）——
 *  走势按步绘制；旧流水行无 stepCache → 回退 run 合计单点。 */
export interface UsageTimelinePoint {
  /** run 时间戳（ISO——流水行 timestamp 原样） */
  timestamp: string;
  /** 该 run 缓存命中/未命中 token（run 内各步合计，LoopRunUsage 累加语义） */
  cacheHit: number;
  cacheMiss: number;
  /** 步级行（有数据步；无 stepCache 的旧行 = undefined → 消费方回退合计）。
   *  prompt = 本步请求真实上下文 token（上下文占用实时驱动） */
  steps?: Array<{ ts: number; hit: number; miss: number; prompt?: number }>;
}

/** 按日 × 端点对交叉聚合（弦图统计范围数据源：by_pair 全量无日期维度，
 *  按日分桶行级留存——范围过滤时按窗口行求和重建 by_pair，与 byDayModel
 *  同范式） */
export interface UsageDayPairAggregate extends UsageAggregate {
  /** YYYY-MM-DD */
  date: string;
  a: string;
  b: string;
}

function emptyAggregate(): UsageAggregate {
  return {
    runs: 0,
    steps: 0,
    prompt: 0,
    completion: 0,
    total: 0,
    lastContextPrompt: 0,
    lastCacheHit: 0,
    lastCacheMiss: 0,
    cacheHit: 0,
    cacheMiss: 0,
    archiveRuns: 0,
    archiveTokens: 0,
  };
}

/** 一次 run 入桶：累加轨恒记；覆盖轨只记普通 run（归档整理轮的巨型上下文
 *  不代表会话占用） */
function mergeAggregate(acc: UsageAggregate, usage: LoopRunUsage, opts: { archive?: boolean } = {}): void {
  acc.runs += 1;
  acc.steps += usage.steps;
  acc.prompt += usage.promptAccumulated;
  acc.completion += usage.completion;
  acc.total += usage.totalAccumulated ?? usage.promptAccumulated + usage.completion;
  acc.cacheHit += usage.cacheHit ?? 0;
  acc.cacheMiss += usage.cacheMiss ?? 0;
  if (usage.elapsedMs != null) acc.elapsedMs = (acc.elapsedMs ?? 0) + usage.elapsedMs;
  if (opts.archive === true) {
    acc.archiveRuns += 1;
    acc.archiveTokens += usage.totalAccumulated ?? usage.promptAccumulated + usage.completion;
    return;
  }
  acc.lastContextPrompt = usage.prompt; // 覆盖轨：当次上下文
  acc.lastCacheHit = usage.cacheHit ?? 0; // 覆盖轨：末 run 缓存命中
  acc.lastCacheMiss = usage.cacheMiss ?? 0;
}

/** 聚合桶字段级相加（acc += usage；覆盖轨取 usage 侧）——byPair/byDayPair 查询合并单源 */
function addAggregate(acc: UsageAggregate, usage: UsageAggregate): void {
  acc.runs += usage.runs;
  acc.steps += usage.steps;
  acc.prompt += usage.prompt;
  acc.completion += usage.completion;
  acc.total += usage.total;
  acc.lastContextPrompt = usage.lastContextPrompt;
  acc.lastCacheHit = usage.lastCacheHit;
  acc.lastCacheMiss = usage.lastCacheMiss;
  acc.cacheHit += usage.cacheHit;
  acc.cacheMiss += usage.cacheMiss;
  acc.archiveRuns += usage.archiveRuns;
  acc.archiveTokens += usage.archiveTokens;
  if (usage.elapsedMs != null) acc.elapsedMs = (acc.elapsedMs ?? 0) + usage.elapsedMs;
}

/** 审计流水行 */
interface UsageAuditLine {
  timestamp: string;
  agent: string;
  model: string;
  finish: string;
  usage: LoopRunUsage;
  /** 会话键（byPair 维度数据基础） */
  conversationId?: string;
  /** run 成因（随行落盘：'archive' = 归档整理轮——回放按它分流覆盖轨；缺席 = 普通 run） */
  origin?: string;
  /** run 身份（随行落盘：宿主对账面按 runId 精确对拍——账本 run-end 行有 / 流水无 = 收束信丢失；
   *  存量行无此键 → 对拍回落五元组指纹） */
  runId?: string;
  /** 步级缓存摘要（走势粒度：[{ts, hit, miss}]，仅含缓存字段）——
   *  run 级 usage 不含 steps，走势细化所需的最小投影在这里落盘 */
  stepCache?: Array<{ ts: number; hit: number; miss: number }>;
}

/** 流水行宽容解析：缺 agent/model/usage 的行返回 null（损坏跳过） */
function parseAuditLine(raw: string): UsageAuditLine | null {
  try {
    const parsed = JSON.parse(raw) as Partial<UsageAuditLine>;
    if (
      typeof parsed.agent !== 'string' ||
      typeof parsed.model !== 'string' ||
      !parsed.usage ||
      typeof parsed.usage !== 'object'
    ) {
      return null;
    }
    return {
      timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : '',
      agent: parsed.agent,
      model: parsed.model,
      finish: typeof parsed.finish === 'string' ? parsed.finish : '',
      usage: parsed.usage,
      ...(typeof parsed.conversationId === 'string' ? { conversationId: parsed.conversationId } : {}),
      ...(typeof parsed.origin === 'string' ? { origin: parsed.origin } : {}),
      ...(typeof parsed.runId === 'string' ? { runId: parsed.runId } : {}),
      ...(Array.isArray(parsed.stepCache) ? { stepCache: parsed.stepCache.filter(isStepCacheRow) } : {}),
    };
  } catch {
    return null;
  }
}

/** stepCache 行宽容判别（损坏行丢弃该步，不弃整行） */
function isStepCacheRow(v: unknown): v is { ts: number; hit: number; miss: number } {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.ts === 'number' && typeof r.hit === 'number' && typeof r.miss === 'number';
}

/** 小时键（0-23；展示时区 tz 的小时——热力图呈现"作息"；无效时间戳回落 'unknown'） */
function hourOf(timestamp: string, tz: string): string {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? 'unknown' : String(zonedHour(d, tz));
}

/** 日键（YYYY-MM-DD；展示时区 tz 的墙钟日，与小时键同 tz；流水
 *  文件名仍 UTC 日切片（存储口径）；无效时间戳回落 'unknown'） */
function dayKeyOf(line: UsageAuditLine, tz: string): string {
  if (line.timestamp) {
    const d = new Date(line.timestamp);
    if (!Number.isNaN(d.getTime())) return zonedDayKey(d, tz);
  }
  return 'unknown';
}

export class UsageService extends Service {
  private dataRoot: string;
  private usageDir: string;
  /** 聚合日/小时桶的展示时区（构造期归一；文件名仍 UTC 日——见 dayKeyOf） */
  private tz: string;
  private byAgentMap = new Map<string, UsageAggregate>();
  private byModelMap = new Map<string, UsageAggregate>();
  private byDayMap = new Map<string, UsageAggregate>();
  /** 日期 × 模型交叉聚合（「按模型」堆叠图数据源；键 = `${date}|${model}`） */
  private byDayModelMap = new Map<string, UsageAggregate>();
  /** 日期 × 模型 × 小时交叉聚合（DeepSeek 峰谷日消耗；键 = `${date}|${hour}|${model}`） */
  private byDayModelHourMap = new Map<string, UsageAggregate>();
  /** 日期 × 小时交叉聚合（负载热力图数据源；键 = `${date}|${hour}`） */
  private byDayHourMap = new Map<string, UsageAggregate>();
  /** 按会话协作流量（byPair 的 preview 收敛——会话键即桶键） */
  private byConversationMap = new Map<string, UsageAggregate>();
  /**
   * agent × 会话键交叉聚合（byPair 数据基础）：行级 (agent, conversationId)
   * 全量留存，查询时按会话键形态分类端点对——对桶 'a~b'（直答
   * user~x / 委托 / 自会话 a~a）、迁移行（conv=agent → user 对；conv=对方
   * agent → 委托对）、群（conv=gid，排除出 byPair）、独立会话（conv=sid，
   * 排除）。
   */
  private byAgentConvMap = new Map<string, { agent: string; conversationId: string; usage: UsageAggregate }>();
  /** 日期 × (agent, 会话键) 行级留存（byDayPair 数据源；查询时经 classifyPair
   *  分类合并——与 byPair 同时态分类（服务就绪后），旧迁移行不因回放时序丢维） */
  private byDayAgentConvMap = new Map<string, { day: string; agent: string; conversationId: string; usage: UsageAggregate }>();
  /** 会话 run 级缓存序列（KV 走势数据源）：追加序即时间序，
   *  内存全量留存不裁剪（RPC limit 参数取尾） */
  private timelineMap = new Map<string, UsageTimelinePoint[]>();
  /** 运行中 run 的临时步流（KV 走势实时性）：after-step 即写，
   *  conversationTimeline 查询拼接尾段；after-run 正式记账后清空（正式 timeline
   *  接管）。进程崩溃丢失——那部分本来就没落盘。 */
  private pendingTimelineMap = new Map<string, Array<{ ts: number; hit: number; miss: number; prompt?: number }>>();
  /** 已入账 run 身份集（审计面幂等的持证面，键 = agent + runId）：回放
   *  收集 + reportMeter 入账登记；无 runId 行（主线 after-run / 存量行）
   *  不入集。量级 = 带 runId 的流水行数（单机每日百级），不裁剪。
   *  键必须含 agent——runId 跨 agent 不唯一：群扇出同一条群消息派生的 run-g-*
   *  由各成员壳共享（各自跑 run 各自计量），归档 run 按毫秒派生也会跨 agent
   *  碰撞；纯 runId 幂等会把成员 2..N 的计量当重复拒掉（流水行随之丢失）。 */
  private recordedRunIds = new Set<string>();

  constructor(ctx: Context, options: UsageRowOptions = {}) {
    super(ctx, 'usage');
    this.dataRoot = path.resolve(options.root ?? process.env.AGENTCHAT_DATA_ROOT ?? './data');
    this.usageDir = path.join(this.dataRoot, 'usage');
    this.tz = resolveTimezone(options.tz);
    this.replayAuditFiles(); // 持久聚合回读（重启不丢看板）

    this.ctx.on('loop/after-run', (request, result) => {
      const conv = request.conversationId ?? request.agent ?? '(anonymous)';
      // 机制标记 run（bench 评测等）不记账：其步级缓存已进 pending
      //（after-step 不识别 run 语义）——一并清理，避免残留重复段。
      if (isArchiveReviewRun(request.meta)) {
        this.pendingTimelineMap.delete(conv);
        return;
      }
      try {
        // 归档整理轮（走普通 deliver + meta.origin='archive'）随成因
        // 入账：累加轨记、覆盖轨 / KV 轨不记——record 内分流
        this.record(
          request.agent ?? '(anonymous)',
          request.model,
          request.conversationId,
          result,
          typeof request.meta?.origin === 'string' ? request.meta.origin : undefined,
        );
        // timeline 由 record 写入（整理轮不写）——清掉 pending 步流，下轮查询只读 timeline
        this.pendingTimelineMap.delete(conv);
      } catch (err: unknown) {
        this.ctx.logger.warn(`[usage] 记账失败: ${String(err)}`);
      }
    }, { description: '用量双轨记账（覆盖轨/累计轨）' });

    // KV 走势实时性：步收束即写 pending，不等整轮
    // run 收束。只关心缓存字段（其余聚合仍由 after-run 单点入账）；
    // 归档整理 run 的步也会到达（它们仍是真实 LLM 调用，缓存率不因 run
    // 语义失真）但不落盘——与 after-run 不记账整理 run 的口径一致。
    this.ctx.on('loop/after-step', (agent, step, envelope) => {
      if (!step.usage || (step.usage.cacheHit == null && step.usage.cacheMiss == null)) return;
      const conv = envelope?.conversationId ?? agent ?? '(anonymous)';
      let pending = this.pendingTimelineMap.get(conv);
      if (!pending) {
        pending = [];
        this.pendingTimelineMap.set(conv, pending);
      }
      pending.push({ ts: step.ts ?? Date.now(), hit: step.usage.cacheHit ?? 0, miss: step.usage.cacheMiss ?? 0 });
    }, { description: 'KV 走势临时步流（after-run 记账后接管）' });
  }

  /** 运行中 run 的步级缓存入账（壳 usage-step 信消费口——宿主进程
   *  无 loop 事件源，主线 pendingTimelineMap 的 after-step 通道在此空转，
   *  实时步流经事件信到达）。与 loop/after-step 订阅同款写入（无判重——
   *  conversationTimeline 拼接时 ts 严格大于判重防步级信与收束信双计）。 */
  reportStepPending(conversationId: string, step: { ts: number; hit: number; miss: number; prompt?: number }): void {
    let pending = this.pendingTimelineMap.get(conversationId);
    if (!pending) {
      pending = [];
      this.pendingTimelineMap.set(conversationId, pending);
    }
    pending.push(step);
    // 步级 prompt 推送——TokenGauge run 中读数的数据拥有者信号（本步
    // 请求真实上下文）。无 prompt 的步不发（帧对派生面无用）。
    if (step.prompt !== undefined) {
      this.ctx.emit('usage/reported', { subject: 'usage-step', conversationId, prompt: step.prompt, ts: step.ts });
    }
  }

  /**
   * 外部计量入账（宿主 usage 行消费事件信入口）：
   * 与 loop/after-run 订阅共用 mergeIntoMaps + 审计流水单源。主线行为
   * 零变化（无调用方时零效果）。
   *
   * 按 (agent, runId) 幂等：同 run 的计量有两条到达路径——壳
   * usage-run 帧（带 stepCache）与宿主 boot 对账回填（账本事实源）；run-end
   * 落账到帧送达之间在途的 run 在 boot 快照上与真丢失不可分，两条路径会把
   * 同一 run 记成审计流水双行。入账口单点持证：已入账身份再次到达直接拒绝
   * （不进聚合 / 不写流水 / 不发帧），返回是否入账。回放同款去重——存量重复行
   * 在聚合面修正。
   */
  reportMeter(meter: {
    agent: string;
    model: string;
    finish: string;
    usage: LoopRunUsage;
    conversationId?: string;
    /** run 成因（'archive' = 归档整理轮——累加轨记、覆盖轨 / KV 轨不记；缺席 = 普通 run） */
    origin?: string;
    runId?: string;
    stepCache?: Array<{ ts: number; hit: number; miss: number; prompt?: number }>;
    /** 计量时刻（ISO——对账回填传历史时间；缺省 = 当前时刻） */
    timestamp?: string;
  }): boolean {
    if (!this.admitRun(meter.agent, meter.runId)) return false;
    const line: UsageAuditLine = {
      timestamp: meter.timestamp ?? new Date().toISOString(),
      agent: meter.agent,
      model: meter.model,
      finish: meter.finish,
      usage: meter.usage,
      ...(meter.conversationId !== undefined ? { conversationId: meter.conversationId } : {}),
      ...(meter.origin !== undefined ? { origin: meter.origin } : {}),
      ...(meter.runId !== undefined ? { runId: meter.runId } : {}),
      ...(meter.stepCache !== undefined && meter.stepCache.length > 0 ? { stepCache: meter.stepCache } : {}),
    };
    this.mergeIntoMaps(meter.agent, meter.model, meter.conversationId, dayKeyOf(line, this.tz), line.timestamp, line.stepCache, meter.usage, meter.origin);
    // 正式 timeline 已接管 / 整理轮 pending 出清——清 pending（主线 loop/after-run
    // 订阅同款；宿主进程无 loop 事件，事件信形态的清理归此入口）
    this.pendingTimelineMap.delete(meter.conversationId ?? meter.agent);
    // 覆盖轨更新通知（普通 run）——TokenGauge 收束后重取的数据拥有者
    // 信号（不靠 run/settled 帧猜「计量已落账」——信经邮局异步入账、收束帧
    // 先到，按帧猜测会跨竞态）。整理轮覆盖轨不变不发（归档面自有
    // archive/completed）；对账回填（timestamp = 账本时间）是历史补录，不是
    // 「此刻入账」，同样不发。发射点在内存聚合之后——前端收到帧即重取必见新 P。
    if (meter.origin !== ARCHIVE_RUN_ORIGIN && meter.timestamp === undefined) {
      this.ctx.emit('usage/reported', {
        subject: 'usage-run',
        conversationId: meter.conversationId ?? meter.agent,
        agent: meter.agent,
        prompt: meter.usage.prompt,
        ts: Date.now(),
      });
    }
    try {
      fs.mkdirSync(this.usageDir, { recursive: true });
      fs.appendFileSync(
        path.join(this.usageDir, `usage-${utcDayKey(line.timestamp)}.jsonl`),
        `${JSON.stringify(line)}\n`,
        'utf-8',
      );
    } catch (err: unknown) {
      this.ctx.logger.warn(`[usage] 审计流水写入失败: ${String(err)}`);
    }
    return true;
  }

  /** run 准入（幂等持证面单点——reportMeter 与回放共用；键含 agent，
   *  见 recordedRunIds）：首次到达登记放行，同 agent 同 runId 重复到达拒绝；
   *  无 runId（主线 after-run / 存量行）不持证恒放行 */
  private admitRun(agent: string, runId: string | undefined): boolean {
    if (runId === undefined) return true;
    const key = `${agent}\u0000${runId}`;
    if (this.recordedRunIds.has(key)) return false;
    this.recordedRunIds.add(key);
    return true;
  }

  /** 记一次 run（聚合 + 审计流水；origin = run 成因，归档整理轮分流覆盖轨） */
  private record(
    agent: string,
    model: string,
    conversationId: string | undefined,
    result: LoopRunResult,
    origin?: string,
  ): void {
    // 步级缓存摘要（走势粒度）：仅含缓存字段——usage 无缓存数据的
    // 步不入（走势点 = 「有计量的步」序列）；全 run 无步数据 → 不写键（旧
    // 流水行同形态，回放/实时同一回退路径）
    const stepCache = result.steps
      .filter((s) => s.usage && (s.usage.cacheHit != null || s.usage.cacheMiss != null))
      .map((s) => ({
        ts: s.ts ?? Date.now(),
        hit: s.usage!.cacheHit ?? 0,
        miss: s.usage!.cacheMiss ?? 0,
        // 本步真实上下文体积（实时占用——与壳侧 usage 信同形）
        prompt: s.usage!.prompt,
      }));
    const line: UsageAuditLine = {
      timestamp: new Date().toISOString(),
      agent,
      model,
      finish: result.finish,
      usage: result.usage,
      ...(conversationId !== undefined ? { conversationId } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(stepCache.length > 0 ? { stepCache } : {}),
    };
    this.mergeIntoMaps(agent, model, conversationId, dayKeyOf(line, this.tz), line.timestamp, line.stepCache, result.usage, origin);
    try {
      fs.mkdirSync(this.usageDir, { recursive: true });
      fs.appendFileSync(
        path.join(this.usageDir, `usage-${utcDayKey(line.timestamp)}.jsonl`),
        `${JSON.stringify(line)}\n`,
        'utf-8',
      );
    } catch (err: unknown) {
      // 审计流水尽力而为：失败不阻塞（聚合已在内存）
      this.ctx.logger.warn(`[usage] 审计流水写入失败: ${String(err)}`);
    }
  }

  /** 八维聚合入账（record 与 replayAuditFiles 共用单源——新增维度只改一处）。
   *  origin=archive（归档整理轮）只进累加轨：覆盖轨与 KV timeline 不写——
   *  整理轮的巨型上下文不代表会话占用，但 token 是真实计费事实 */
  private mergeIntoMaps(
    agent: string,
    model: string,
    conversationId: string | undefined,
    day: string,
    timestamp: string,
    stepCache: Array<{ ts: number; hit: number; miss: number; prompt?: number }> | undefined,
    usage: LoopRunUsage,
    origin?: string,
  ): void {
    const track = { archive: origin === ARCHIVE_RUN_ORIGIN };
    mergeAggregate(this.bucket(this.byAgentMap, agent), usage, track);
    mergeAggregate(this.bucket(this.byModelMap, model), usage, track);
    const conv = conversationId ?? agent;
    mergeAggregate(this.bucket(this.byConversationMap, conv), usage, track);
    if (!track.archive) {
      // 会话 run 级缓存序列（KV 走势数据源；步级行随行携带）
      this.bucketTimeline(conv).push({
        timestamp,
        cacheHit: usage.cacheHit ?? 0,
        cacheMiss: usage.cacheMiss ?? 0,
        ...(stepCache !== undefined ? { steps: stepCache } : {}),
      });
    }
    this.mergeAgentConv(agent, conv, usage, track);
    mergeAggregate(this.bucket(this.byDayMap, day), usage, track);
    mergeAggregate(this.bucket(this.byDayModelMap, `${day}|${model}`), usage, track);
    const hour = hourOf(timestamp, this.tz);
    mergeAggregate(this.bucket(this.byDayHourMap, `${day}|${hour}`), usage, track);
    mergeAggregate(this.bucket(this.byDayModelHourMap, `${day}|${hour}|${model}`), usage, track);
    // 日 × (agent, 会话键) 行级留存（byDayPair 数据源）——分类推迟到查询时
    const dk = `${day}\u0000${agent}\u0000${conversationId ?? agent}`;
    const dayRow = this.byDayAgentConvMap.get(dk);
    if (dayRow) mergeAggregate(dayRow.usage, usage, track);
    else {
      const fresh = emptyAggregate();
      mergeAggregate(fresh, usage, track);
      this.byDayAgentConvMap.set(dk, { day, agent, conversationId: conversationId ?? agent, usage: fresh });
    }
  }

  /** agent × 会话键交叉累加（同键合并） */
  private mergeAgentConv(agent: string, conversationId: string, usage: LoopRunUsage, track: { archive?: boolean }): void {
    const key = `${agent}\u0000${conversationId}`;
    const existing = this.byAgentConvMap.get(key);
    if (existing) mergeAggregate(existing.usage, usage, track);
    else {
      const fresh = emptyAggregate();
      mergeAggregate(fresh, usage, track);
      this.byAgentConvMap.set(key, { agent, conversationId, usage: fresh });
    }
  }

  /** 回读全部审计流水重建聚合（boot 一次；损坏行跳过） */
  private replayAuditFiles(): void {
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.usageDir).filter((f) => f.endsWith('.jsonl')).sort();
    } catch {
      return; // 目录不存在 = 首启
    }
    let replayed = 0;
    for (const file of files) {
      let raw = '';
      try {
        raw = fs.readFileSync(path.join(this.usageDir, file), 'utf-8');
      } catch {
        continue; // 单文件读失败跳过（其余文件照常回读）
      }
      for (const row of raw.split('\n')) {
        if (!row.trim()) continue;
        const line = parseAuditLine(row);
        if (!line) continue;
        // 同 agent 同 runId 多行只取首行（入账口幂等前的存量重复）
        if (!this.admitRun(line.agent, line.runId)) continue;
        this.mergeIntoMaps(line.agent, line.model, line.conversationId, dayKeyOf(line, this.tz), line.timestamp, line.stepCache, line.usage, line.origin);
        replayed++;
      }
    }
    if (replayed > 0) {
      this.ctx.logger.info(`[usage] 已回读 ${replayed} 条流水重建聚合（${files.length} 个文件）`);
    }
  }

  /** viewer 投影在场探测（classifyPair 判据；结果缓存——byPair/byDayPair
   *  遍历行级留存时同键反复判，一次 stat 后记忆。时序保证负缓存安全：
   *  user 首条消息投递建投影先于 run 收束记账，记账行落盘时投影必在场；
   *  负缓存 = 永无投影（子 Agent/内部会话）或已删会话（其历史用量退出
   *  端点对视图，totals/byDay 总量不受影响）。 */
  private viewerSessionCache = new Map<string, boolean>();
  private viewerSessionExists(conversationId: string): boolean {
    const cached = this.viewerSessionCache.get(conversationId);
    if (cached !== undefined) return cached;
    const exists = fs.existsSync(path.join(this.dataRoot, 'viewer', 'sessions', conversationId));
    this.viewerSessionCache.set(conversationId, exists);
    return exists;
  }

  private bucket(map: Map<string, UsageAggregate>, key: string): UsageAggregate {
    let acc = map.get(key);
    if (!acc) {
      acc = emptyAggregate();
      map.set(key, acc);
    }
    return acc;
  }

  private bucketTimeline(conversationId: string): UsageTimelinePoint[] {
    let rows = this.timelineMap.get(conversationId);
    if (!rows) {
      rows = [];
      this.timelineMap.set(conversationId, rows);
    }
    return rows;
  }

  /** 按 Agent 聚合（快照拷贝） */
  byAgent(): Record<string, UsageAggregate> {
    return Object.fromEntries([...this.byAgentMap].map(([k, v]) => [k, { ...v }]));
  }

  /** 按模型聚合（快照拷贝） */
  byModel(): Record<string, UsageAggregate> {
    return Object.fromEntries([...this.byModelMap].map(([k, v]) => [k, { ...v }]));
  }

  /** 按日聚合（date 升序快照拷贝） */
  byDay(): UsageDayAggregate[] {
    return [...this.byDayMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, ...v }));
  }

  /** 按日 × 模型交叉聚合（「按模型」堆叠图；date 升序、model 字典序快照拷贝） */
  byDayModel(): UsageDayModelAggregate[] {
    return [...this.byDayModelMap.entries()]
      .map(([key, v]) => {
        const sep = key.indexOf('|');
        return { date: key.slice(0, sep), model: key.slice(sep + 1), ...v };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
  }

  /** 按日 × 模型 × 小时交叉聚合（date 升序、hour 升序、model 字典序快照拷贝） */
  byDayModelHour(): UsageDayModelHourAggregate[] {
    return [...this.byDayModelHourMap.entries()]
      .map(([key, v]) => {
        const sep1 = key.indexOf('|');
        const sep2 = key.indexOf('|', sep1 + 1);
        return {
          date: key.slice(0, sep1),
          hour: Number(key.slice(sep1 + 1, sep2)),
          model: key.slice(sep2 + 1),
          ...v,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || a.model.localeCompare(b.model));
  }

  /**
   * DeepSeek 日消耗汇总（今日 + 昨日，Asia/Shanghai 自然日；峰谷计价）。
   * 数据源 = 内存聚合 byDayModelHour（默认 tz 即 Asia/Shanghai）；只计
   * DeepSeek 按量计费模型（精确小写，排除订阅渠道 DeepSeek-Flash）。
   */
  deepSeekDaily(date?: string, now: number = Date.now()): DeepSeekDailyResult {
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date 须为 YYYY-MM-DD');
    const day = date ?? shanghaiDateKey(now);
    const rows = this.byDayModelHour();
    return {
      timezone: DEEPSEEK_DAILY_TZ,
      generatedAt: new Date(now).toISOString(),
      today: summarizeDeepSeekDay(rows, day),
      yesterday: summarizeDeepSeekDay(rows, shiftDateKey(day, -1)),
    };
  }

  /** 按日 × 小时交叉聚合（负载热力图；date 升序、hour 升序快照拷贝） */
  byDayHour(): UsageDayHourAggregate[] {
    return [...this.byDayHourMap.entries()]
      .map(([key, v]) => {
        const sep = key.indexOf('|');
        return { date: key.slice(0, sep), hour: Number(key.slice(sep + 1)), ...v };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour);
  }

  /** 按日 × 端点对交叉聚合（弦图统计范围）：行级留存经 classifyPair 查询时
   *  分类合并——与 byPair 同时态分类，两维口径恒一致（date 升序、total 降序快照拷贝） */
  byDayPair(): UsageDayPairAggregate[] {
    const merged = new Map<string, UsageDayPairAggregate>();
    for (const { day, agent, conversationId, usage } of this.byDayAgentConvMap.values()) {
      const pair = this.classifyPair(agent, conversationId);
      if (!pair) continue;
      const [a, b] = pair;
      // \u0000 分隔（对齐 byAgentConvMap 惯例——Agent id 无 | 禁令，| 连接真串桶）
      const key = `${day}\u0000${a}\u0000${b}`;
      const acc = merged.get(key);
      if (acc) addAggregate(acc, usage);
      else merged.set(key, { date: day, a, b, ...usage });
    }
    return [...merged.values()].sort((x, y) => x.date.localeCompare(y.date) || y.total - x.total);
  }

  /** 按会话聚合（弦图数据源；byPair 的 preview 收敛） */
  byConversation(): Record<string, UsageAggregate> {
    return Object.fromEntries([...this.byConversationMap].map(([k, v]) => [k, { ...v }]));
  }

  /** 单会话聚合桶（session/tokens 仪表热面按键直取——byConversation
   *  是看板的全表快照，取一个键不该付全表拷贝）。未入账 = undefined。 */
  conversationOf(conversationId: string): UsageAggregate | undefined {
    const v = this.byConversationMap.get(conversationId);
    return v === undefined ? undefined : { ...v };
  }

  /** 会话缓存走势序列（KV 走势数据源）：每点 = 一次有计量的 LLM 调用（步）；
   *  无 stepCache 的旧 run 回退合计单点；运行中 run 的步拼接尾段（ts 晚于正式尾的
   *  pending 步——严格大于判重：正式记账与 pending 清理间的窗口内两者短暂并存，同
   *  ts 不重复拉入）。时间升序全量返回。每点附 run 序号（时间线内
   *  第几轮——消费方画 run 分界 / 识别每轮首请求）；运行中尾段 = 已记账 run 数。 */
  conversationTimeline(conversationId: string): Array<{ ts: number; hit: number; miss: number; prompt?: number; run: number }> {
    const rows = this.timelineMap.get(conversationId);
    const pending = this.pendingTimelineMap.get(conversationId);
    if ((!rows || rows.length === 0) && (!pending || pending.length === 0)) return [];
    const steps: Array<{ ts: number; hit: number; miss: number; prompt?: number; run: number }> = [];
    let lastTs = 0;
    // 每点带 run 序号（本会话时间线内的第几轮——消费方据此画 run 分界、
    // 精确识别每轮首请求〔冷启动归因〕；旧宿主无此键 = 消费方回落逐点命中率判）
    const runCount = rows?.length ?? 0;
    for (let r = 0; r < runCount; r++) {
      const run = rows![r];
      if (run.steps !== undefined) {
        for (const s of run.steps) {
          steps.push({ ...s, run: r });
          lastTs = s.ts;
        }
      } else {
        // 旧流水行（无 stepCache）：run 合计单点——ts 用 run 时间戳
        const ts = Date.parse(run.timestamp) || 0;
        steps.push({ ts, hit: run.cacheHit, miss: run.cacheMiss, run: r });
        lastTs = ts;
      }
    }
    // 运行中 run 的尾段：run 序号 = 已记账 run 数（下一轮）
    for (const s of pending ?? []) {
      if (s.ts > lastTs) steps.push({ ...s, run: runCount });
    }
    // 快照拷贝：正式步直引内部对象——统一拷贝防外部改写穿透
    return steps.map((p) => ({ ...p }));
  }

  /**
   * 会话键 → 端点对分类（byPair/byDayPair 单源，对键统一解析）：
   *   · conv = 'a~b'（对桶：直答 user~x / 委托 a~b / 自会话 a~a）
   *                               → (a, b)          端点对
   *   · conv === agent            → ('user', agent)  迁移行兜底（旧 agentId 桶）
   *   · conv = 其他 agent id（迁移行：counterpart 落在 conversationId）
   *                               → (agent, conv)    agent⇄agent（历史数据）
   *   · conv = 群 gid / 独立会话 sid → 不进端点对（弦图是端点对视图；
   *     群用量见 byConversation）
   * user 是普通端点——是否在弦图里显示 user 轴由视图层选择
   * （TokenUsage 的过滤是纯视图选择，非特判）。agents/group 经 ctx.get
   * 可选解析（查询时服务已就绪；缺行 = 未知名不进端点对，宁可少不可错挂）。
   * 返回规范序 [a, b]（a ≤ b），非对桶行返回 undefined。
   */
  private classifyPair(agent: string, conversationId: string | undefined): [string, string] | undefined {
    const agents = this.ctx.get('agents');
    const group = this.ctx.get('group');
    let a: string | undefined;
    let b: string | undefined;
    const s = conversationId !== undefined ? parseKey(conversationId) : undefined;
    if (s?.shape === 'pair') {
      // 对桶统一解析：user 只是端点之一
      [a, b] = [s.left, s.right];
    } else if (conversationId === agent) {
      // 迁移行兜底：旧 agentId 桶（user⇄agent 1v1 时代的键）
      a = 'user';
      b = agent;
    } else if (conversationId !== undefined && agents?.has(conversationId)) {
      // 迁移行兜底：旧委托行（counterpart 落在 conversationId）
      [a, b] = [agent, conversationId].sort();
    } else if (conversationId !== undefined && this.viewerSessionExists(conversationId)) {
      // 端点轴：直答/独立会话记账键 = UUID，端点信息不在键里——
      // viewer 投影在场（<root>/viewer/sessions/<id>/）= user 是会话一端的
      // 物理证据（viewer 投影只在 user 在场时建立）→ user⇄承载
      // agent。无投影（子 Agent 内部会话等）不进端点对。
      a = 'user';
      b = agent;
    }
    if (a === undefined || b === undefined || a === b) return undefined;
    if (group?.list().some((g) => g.id === a || g.id === b)) return undefined;
    return a < b ? [a, b] : [b, a];
  }

  /**
   * 按端点对聚合（弦图数据源）：行级 (agent, conversationId) 经 classifyPair
   * 分类合并（分类语义单源见上；字段合并单源 addAggregate）。
   */
  byPair(): UsagePairAggregate[] {
    const merged = new Map<string, UsagePairAggregate>();
    for (const { agent, conversationId, usage } of this.byAgentConvMap.values()) {
      const pair = this.classifyPair(agent, conversationId);
      if (!pair) continue;
      const [a, b] = pair;
      // 同上：\u0000 分隔防端点 id 含 | 撞键
      const key = `${a}\u0000${b}`;
      const acc = merged.get(key);
      if (acc) addAggregate(acc, usage);
      else merged.set(key, { a, b, ...usage });
    }
    return [...merged.values()].sort((x, y) => y.total - x.total);
  }

  /**
   * 自会话成本观测：对角线桶（conv = 'a~a'，机制驱动的运行日志）
   * 的用量聚合 + 占比。动机：自会话是纯机制成本（timer/job-wakeup 唤醒），
   * 无用户交互对冲——其占比应直接可见，而非埋在流水里考古。
   */
  bySelfSession(): {
    /** 各自会话桶聚合（键 = agentId；仅对角线桶） */
    byAgent: Record<string, UsageAggregate>;
    /** 全部对桶（含自会话）的 prompt 合计（占比分母） */
    pairPromptTotal: number;
    /** 自会话 prompt 占比对桶总量比（0~1） */
    shareOfPairs: number;
  } {
    const byAgent: Record<string, UsageAggregate> = {};
    let selfPrompt = 0;
    let pairPromptTotal = 0;
    for (const { agent, conversationId, usage } of this.byAgentConvMap.values()) {
      // 群 gid / 独立会话 sid（无 '~'）不进端点对口径（byPair 同判）
      if (parseKey(conversationId).shape !== 'pair') continue;
      pairPromptTotal += usage.prompt;
      if (conversationId === `${agent}~${agent}`) {
        byAgent[agent] = { ...usage };
        selfPrompt += usage.prompt;
      }
    }
    return {
      byAgent,
      pairPromptTotal,
      shareOfPairs: pairPromptTotal > 0 ? selfPrompt / pairPromptTotal : 0,
    };
  }

  /** 总量（全部 run） */
  totals(): UsageAggregate {
    const out = emptyAggregate();
    for (const acc of this.byAgentMap.values()) {
      out.runs += acc.runs;
      out.steps += acc.steps;
      out.prompt += acc.prompt;
      out.completion += acc.completion;
      out.total += acc.total;
      out.cacheHit += acc.cacheHit;
      out.cacheMiss += acc.cacheMiss;
      out.archiveRuns += acc.archiveRuns;
      out.archiveTokens += acc.archiveTokens;
      if (acc.elapsedMs != null) out.elapsedMs = (out.elapsedMs ?? 0) + acc.elapsedMs;
    }
    return out;
  }

}

declare module '@agentchat/cordis' {
  interface Context {
    /** 用量统计服务（ac-usage 提供）：after-run 记账 + 持久回读 + 十二查询面（byAgent/byModel/byDay/byDayHour/byDayModel/byDayModelHour/byDayPair/byPair/byConversation/bySelfSession/conversationTimeline/totals）+ deepSeekDaily 日消耗派生 */
    usage: UsageService;
  }
}

export const name = 'ac-usage';
// ── 扩展自述（注册制目录）：ac-web-api 扫 cordis registry 读取本声明——
//    行卸载 = 条目自动消失；运行时零依赖（type-only import）。契约：ac-extension-core。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'usage',
  label: 'Token 用量记录',
  description: 'after-run 双轨记账 + 审计流水（用量看板数据源）',
  automatic: true,
  listeners: [{ event: 'loop/after-run', role: '双轨记账', description: 'run 结束通知（持久化/审计/指标订阅）——承重：关停用量看板断流' }, { event: 'loop/after-step', role: 'KV 走势实时步流', description: '步收束写 pending（运行中 run 的缓存率可见），after-run 记账后接管清理' }],
};


export function apply(ctx: Context, options: UsageRowOptions = {}) {
  ctx.plugin(UsageService, options);
}
