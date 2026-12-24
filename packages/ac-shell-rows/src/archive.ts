// ============================================================
// archive.ts —— 归档编排行（D11 裁决：archive 全壳内）
//
// 主线 ac-archive 服务编排半边的壳内形态（算法半边复用主线
// ac-archive-core 纯库零改动）。cr-1189 V3（注入驱动 + 结构化提交）：
//   · 触发检测 = 机制注册式（registerTrigger）——每轮收束点
//     （conversation/turn-settled，cr-1858 轮间让位）遍历注册表（任一命中
//     即触发；token 阈值为缺省注册；钩子沿革 cr-1510 after-run → run-end
//     行 → cr-1527 门收口 run-settled → cr-1858 每轮收束点——见构造器注释）；
//   · 跨壳代收尾（cr-1527 → cr-1883）：整理轮跑完但编排随壳换代蒸发（restart_shell /
//     idle-exit / 崩溃）→ 恢复面续跑的整理轮（同 runId 在新壳跑完）在自身收束点
//     收尾——不依赖进程内 waiter，收束即从 run 事实捞 digest 落边界（最新一轮
//     整理轮，digest 必新鲜）；未被续跑的余量由 requestReview 入口的 stale digest
//     回捞兜底（带后续内容守卫：整理轮之后又有真实对话的旧 digest 不回捞）。
//     cr-1888：boot 批量自愈 archiveAll 退役——续跑整理轮已自有收尾面，全量扫
//     只剩「阈值变 → 全量重评 → 集中整理轮」的事故面；触发面 = 每轮收束点 +
//     续跑注入 settle 钩子（cr-1632）+ 手工归档，逐会话；
//   · 整理轮 = 机制信经 conversation.deliver 唤醒的普通 run（请求注入
//     行 + 机制信封；排队/steer 语义免费），终稿照常落账进会话流；链中触发
//     时 priority 插队头（cr-1858）——链跑下一轮先跑整理轮，其收束点落压缩
//     边界后才跑原排队的下一轮；
//   · 总结提交 = session_digest 工具参数（唯一提交面——零格式门槛；体量
//     由整理指令取舍规则约束，maxDigestChars 只做失控护栏 cr-1754）；run
//     收束后从 run 事实捞调用参数落摘要注入行（archive-summary，单一事实源
//     ——回放头随 fold 单源置首；最新一代留主日志，旧代随代物理归档 cr-1755）；
//   · 无 digest = 「无新总结压缩」（合法态）：边界照落、摘要行不落、
//     回放头沿用上一代——亲写 summary.md 与终稿启发式随 V2 退役；cr-1884：
//     仅限整理轮正常收束——失败（429 / 超时 / 中止）或未起跑不落边界，
//     整理轮失败不得成为零总结出清的入口；cr-1887：首代（无上一代摘要
//     可沿用）空转同样不落边界——「合法态」的前提是有东西可沿用；
//   · 整理轮并发闸（cr-1887）：同时最多 1 个整理轮在途（reviewQueue），其余
//     按序排队——归档编排链全程无并发控制，N 个达阈会话 = N 个整理轮同拍
//     起跑撞供应商限额（12-19 首秒 31 并发 429 全灭）；
//   · 整理轮残留（请求行 + 整理轮自身的轨迹/终稿）不占保留尾部、随本代
//     压缩出清（cr-1702——rowShadowedBy 的 residue 规则，词汇单源
//     ac-ledger-core isArchiveReviewResidue）；
//   · 归档重建 = splitForArchive 分割 + ctx.ledger.compactFor（物理
//     面归账本 writer——写权 = 账本所有权 D4，本壳只写自己域）；
//   · 自主压缩（cr-1982）：非整理轮的 run 经 session_digest 载体自主发起——
//     compactNow 当场走 archiveAndRebuild 同一边界写入路径（compaction 事件 +
//     archive-summary 行 + 回收判定），不投递整理轮、run-end 不落 submission，
//     本 run 继续跑完；防滥用四闸（在途 / 10 分钟冷却 / 活跃估算 ≤ 2×keepBudget /
//     载体侧 text 护栏），冷却锚与收束点共用 → 无双重压缩；
//   · 空闲压缩（cr-1989）：大会话空闲 45 分钟起、51 分前（供应商前缀缓存实测保留 51–78 分——按下界倒推，cr-1990）
//     趁缓存未过期发起整理轮——整理轮的全文读取走缓存价，下一 run 从小前缀起步。
//     候选只认本壳内存里见过的会话（收束点活动锚 triggerCtxOf），每 60s tick 至多
//     发起 1 个、复用 requestArchive 闸门（pending / 冷却 / 并发闸）；窗口
//     [afterMin, afterMin + windowMin) 有界，出窗永不触发；壳 idle-exit 探针第 ⑤ 条
//     按 idleCompactPending 续命到窗口关闭。不扫会话目录（cr-1888 红线）。

//   · 失控防线：maxSteps 硬上限随 run 装配（用户配置）+ 编排超时兜底
//     （等待窗 + 60s 缓冲后落边界）。
// pending 标记协议退化：单写者壳内事件驱动 + idle-exit 不收割 busy
// 会话（shellIsIdle 面），崩溃残留的 pending 随进程蒸发——跨壳代收尾：恢复面
// 续跑的整理轮在自身收束点收尾（cr-1883）；未被续跑的余量在下次 requestArchive
//（收束点触发 / 续跑注入 settle 钩子 / 手工归档）时经 stale digest 回捞（cr-1527）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import {
  DEFAULT_ARCHIVE_BUDGETS,
  archiveBucketOf,
  archiveMaxTokensOfConvSettings,
  contextOverflowOf,
  effectiveModelWindow,
  idleCompactDue,
  idleCompactWaiting,
  DEFAULT_IDLE_COMPACT,
  idleCompactBool,
  idleCompactNum,
  keepBudgetOf,
  learnedKeyOf,
  learnedWindowsFile,
  mergeLearnedWindow,
  parseLearnedWindows,
  MODEL_WINDOWS_FILE,
  replayProjection,
  replayTokensFor,
  rowTsOf,
  replayTokensOf,
  resolveArchiveBudgets,
  runShadowedOf,
  splitForArchive,
  truncateTail,
  thresholdOf,
  type ArchiveBudgets,
  type IdleCompactSettings,
  type LearnedWindow,
  type ModelRef,
} from 'ac-archive-core';
import type { ToolCall, ToolResult } from 'ac-tools';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B3）
import { ARCHIVE_RUN_ORIGIN } from 'ac-core-utils'; // 整理轮成因词单源（cr-1751——usage 记账 / 群节奏刻度按它判）
import { recordOf, settingLayers } from 'ac-agents-core'; // 设置分层读取器（cr-1561）
import { ARCHIVE_REVIEW_REQUEST_PREFIX, ARCHIVE_REVIEW_REQUEST_SOURCE, ARCHIVE_REVIEW_RUN_PREFIX, ARCHIVE_SUMMARY_SOURCE, COMPACTION_RUN_INFIX, foldDigestOf, foldSession, foldStepsOf, isArchiveReviewResidue, readDomainFacts, readLedger, rowShadowedBy, snapBoundaryToStep, type LedgerRow } from 'ac-ledger';
import { runSubmissionOf } from 'ac-ledger-core';
import { SESSION_DIGEST_NAME } from './session-digest.ts';

/**
 * 归档编排的收束原因（cr-1941：archive/completed.reason——消费面区分「归档发生」与「未发生」，
 * archived=0 两态皆可能）：
 *   summary          整理轮提交了总结，边界落定（归档发生）
 *   carried          整理轮正常收束但未提交，回放头沿用上一代摘要，边界落定（归档发生）
 *   stale            跨壳代回捞上一壳的 digest 直接落边界（归档发生）
 *   carrier-absent   session_digest 载体未装，跳过整理轮直接落边界（降级；归档发生）
 *   no-summary       首代整理轮未提交总结——不落边界、进冷却（**归档未发生**，会话未压缩）
 *   review-failed    整理轮未正常收束（429 / 超时 / 中止）——不落边界、进冷却（**归档未发生**）
 *   self-summary     非整理轮的 run 经 session_digest 自主压缩（cr-1982）——当场落边界（归档发生）
 */
export type ArchiveOutcome = 'summary' | 'carried' | 'stale' | 'carrier-absent' | 'no-summary' | 'review-failed' | 'self-summary';

/** 自主压缩回执（cr-1982）：闸拒绝时 error 带原因与数字（无副作用）；通过时带出清行数与前后活跃估算 */
export interface CompactNowResult {
  ok: boolean;
  error?: string;
  archived?: number;
  tokensBefore?: number;
  tokensAfter?: number;
}

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 归档完成广播（emit；cr-1188）：归档编排（整理 run + 逻辑压缩/物理回收）
     * 全部收束。壳 boot 侧监听转 event 帧上行，宿主直转同名前端帧——前端
     * 归档 pending 收口（pendingArchiveConv 复位）与会话流刷新唯一驱动源。
     * 载荷与主线 archive/completed 前端帧同形（chat-core onSessionArchived
     * args[0]）。
     * @mode emit
     * @scope archive
     */
    'archive/completed'(payload: { agentId: string; conversationId: string; archived: number; reason: ArchiveOutcome }): void;
  }
}

/**
 * 归档触发器（cr-1189 V3 机制注册式）：run 收束后逐会话求值，任一命中
 * 即进入压缩流程（OR 语义）。注册沿 registerPromptSection 范式——
 * ctx.archive.registerTrigger，随行 fiber 归属自动回收；缺省注册
 * token-threshold（V2 现行口径平移）。
 */
export interface ArchiveTrigger {
  /** 触发器 id（诊断/去重） */
  id: string;
  /** 触发器描述（诊断面） */
  description?: string;
  /** 适用面谓词（缺省全适用）；触发器自声明——如 run-count 只 appliesTo 自会话桶 */
  appliesTo?: (uuid: string) => boolean;
  /** 触发判定（ctx 字段随注册面扩展） */
  shouldTrigger: (ctx: TriggerCtx) => boolean;
}

/** 触发器求值 ctx（首版字段——新字段按需加，注册式扩展点即在此） */
export interface TriggerCtx {
  uuid: string;
  activeTokens: number;
  /** 上次压缩后的 run 数（无压缩代 = 全部 run；整理轮与压缩合成 run 不计） */
  runCountSinceCompaction: number;
  /** 已有压缩代（false = 从未压缩——滞回不适用，首代按软阈值触发） */
  compacted: boolean;
  lastRunAt: number;
  /** 活跃账本字节（未被最新压缩代 shadow 的行——ledger-bytes 触发器口径，cr-1752） */
  ledgerBytes: number;
  /**
   * 超限事实（cr-1876）：最新压缩代之后最近一次 run 以超限 400 收束（错误文本命中
   * 超限特征，contextOverflowOf）——模型刚拒绝了当前上下文，最硬的资源事实：命中即
   * 触发、不受滞回约束（与硬上限同级）；errorMessage 供模型窗口学习。
   */
  overflow?: { errorMessage: string };
}

export interface ArchiveRowOptions {
  dataRoot: string;
  agentId: string;
  /** 整理轮编排等待窗（超时后宽限即兜底落边界——不 abort，run 自然收束） */
  timeoutMs?: number;
  /** 预算缺省（per-Agent settings['archive'] 覆盖） */
  defaults?: Partial<ArchiveBudgets>;
}

const REVIEW_TIMEOUT_MS = 10 * 60_000;
/** 编排等待窗超时后的缓冲（run 自然收束的宽限——超时兜底不 abort，只等） */
const REVIEW_GRACE_MS = 60_000;
/**
 * 归档整理轮请求标记（cr-1480 授权绑定键）：requestArchive 投递机制信时
 * 经 deliver.meta 携带，消费该信的 run 装配 ToolCall 时透传（cr-1404 链）；
 * session_digest 守卫据此判定调用方 run 是否为整理轮——授权随 run 生灭，
 * 取代 pending 时间窗（内存 Map ≤11 分钟、重启清零，与账本指令行的寿命
 * 错配 = 幽灵指令根因，inc-20261126-1）。
 */
const ARCHIVE_REVIEW_REQUEST_META = ARCHIVE_REVIEW_REQUEST_SOURCE; // 请求标记与请求行 source 同词（词汇单源 ac-ledger-core）
/** readDomainFacts 的单 run 事实（RunFactsV2——按读面派生，不另引 core 包） */
type RunFacts = ReturnType<typeof readDomainFacts>['runs'] extends Map<string, infer V> ? V : never;

/**
 * 账本字节硬上限系数（cr-1206 失控防线）：token 估算是启发式，任何一行
 * 未被估算面覆盖（未知 type 大载荷 / 未来新行型）都会让它系统性偏低。
 * 落盘字节是硬事实——按 8 字节/token 的宽松上界折算，超 thresholds×该
 * 系数即视为超阈，保证「估算漏计」不会让归档失去入口（news~news 现场：
 * 估算 12.7 万 / 真实 105 万，14.2MB 账本连续 6 天不触发直至 400）。
 * 8 的取法：回放 JSON 行实测 5~13 字节/token（CJK 3 字节/字 × 0.6 token
 * 或 ASCII 转义膨胀），取上界更宽的 8 → 只会「更早触发」，不会误伤小额会话。
 */
const LEDGER_BYTES_PER_TOKEN = 8;


/**
 * 压缩产出滞回（cr-1752）：已压缩过且上次压缩后 run 数不足本值时，软触发器
 *（token 阈值 / 账本字节）不生效，只有硬上限（活跃估算 > maxContextTokens）才触发。
 * 现场（news~news 2026-12-13：35 轮 cron 35 次压缩）：压缩后基线（系统提示 +
 * 概要 ≈ 28k）+ 单轮增长（30~90k）≥ 软阈值（60k）→ 每轮都压缩，整理轮 ¥0.13/次
 * 买不到一轮余量。软阈值本意是「留余量」，基线贴着阈值时失效；按 run 数计的
 * 滞回让一次压缩至少买 K 轮余量，与阈值配置解耦。硬上限不受滞回约束——资源
 * 事实优先（估算失真时 ledger-bytes 的兜底延迟 ≤ K 轮）。按账本事实派生，跨壳代
 * 有效（lastCompactionAt 10 分钟冷却是内存态、换代即丢——两者互补）。
 */
const MIN_RUNS_AFTER_COMPACTION = 2;

/** 触发冷却窗（cr-1245 B5）：压缩收束后本窗内不再触发整编——收束点触发与自主压缩（cr-1982）同一锚 */
const COMPACTION_COOLDOWN_MS = 10 * 60_000;

/** 空闲压缩 tick 周期（cr-1989）：窗口 6 分钟 → 窗内 6 次检查机会，每 tick 至多发起 1 个整理轮 */
const IDLE_COMPACT_TICK_MS = 60_000;

/**
 * 活跃账本字节（ledger-bytes 触发器口径，cr-1752）：只计未被最新压缩代 shadow 的
 * 行（rowShadowedBy 同谓词；无压缩代 = 整文件；无 seq 无数字 ts 的行保守计入）。
 * 原按整个 messages.jsonl 计：压缩事件行与历代 archive-summary 行永留主日志
 *（cr-1189 原口径），news~news 15MB 里 14.8MB 是摘要行——逻辑压缩后文件不缩
 * → 字节阈（480KB）恒超 → 与 token 阈值无关地每轮触发（cr-1556 遗留）。本口径
 * 只计活跃行，与摘要行去向无关（cr-1755 起旧代摘要行随代物理归档，主日志不再
 * 被它们撑大）。兜底语义不变：漏估的活跃行（未知行型 / 大载荷）照样计入字节，
 * 只是不再被已出清的旧代撑大。
 *
 * 整理轮残留（归档整理请求行 + 整理轮自身的行，isArchiveReviewResidue 词汇单源）
 * 不计：token 侧 activeTokens 走 replayProjection(activeOnly) 已按 cr-1702 出清
 * 整理轮——字节侧若仍计入，压缩刚落、整理轮刚收尾的瞬间分子含残留、分母不含，
 * 字节/token 虚高（news~news 实测一次快照 11 字节/token，稳定态 4.7）；两口径
 * 的活跃集必须同集，安全网的不等式才有意义。
 */
function activeLedgerBytesOf(rows: LedgerRow[], lastGen: ReturnType<typeof readDomainFacts>['compactions'][number] | undefined): number {
  let bytes = 0;
  for (const r of rows) {
    if (isArchiveReviewResidue({ source: r.source, run: r.run })) continue;
    if (lastGen !== undefined && rowShadowedBy(
      { ...(typeof r.seq === 'number' ? { seq: r.seq } : {}), ...(rowTsOf(r) !== undefined ? { timestamp: rowTsOf(r)! } : {}) },
      lastGen,
    )) continue;
    bytes += Buffer.byteLength(JSON.stringify(r), 'utf-8');
  }
  return bytes;
}

/** 进行中整理轮句柄（requestReview 返回——收束段 await settled，cr-1858） */
interface ReviewHandle { uuid: string; runId: string; requestedAt: number; settled: Promise<void> }



/** 归档编排便（单会话串行——同桶并发触发幂等去重） */
export class ArchiveShellService extends Service {
  private dataRoot: string;
  private agentId: string;
  private timeoutMs: number;
  private defaults: ArchiveBudgets;
  /**
   * 进行中的归档编排（uuid → 收束承诺）：同会话并发请求合并到同一次编排
   *（cr-1632）——此前只登记 requestId、后到者静默即返，调用方无从区分「归档
   * 已收束」与「已在途、结果未知」；boot 续跑注入前要等归档真正落边界，
   * 必须能 join。等待窗幂等去重职责不变。
   */
  private pending = new Map<string, Promise<void>>();
  /**
   * 进行中整理轮的收束承诺（runId → 兑现面，cr-1858）：requestReview 置位，
   * 整理轮自身的收束点（turn-settled）经 settleReview 兑现——digest → 边界 →
   * resolve；超窗 / 投递失败 / 会话服务缺席走同一兑现面兜底（恰好一次——
   * settledReviews 去重）。取代 500ms 轮询账本 run 事实的等待窗：收束点就是
   * run-end 落账之后的时刻，cr-1632「整理轮自身 run-end」判据由事件面直接
   * 承载，不再猜。waiter 只代表「本壳编排的在途整理轮」：缺席 ≠ 不是整理轮
   *（cr-1883：恢复面续跑的整理轮在新壳无 waiter，收尾照走）。
   */
  private reviewWaiters = new Map<string, { uuid: string; requestedAt: number; requestId: string; resolve: () => void }>();
  /** 已收尾的整理轮 runId（cr-1883 恰好一次去重：收束点 / 超窗兜底 / 续跑整理轮同面；内存态随壳换代） */
  private settledReviews = new Set<string>();
  /**
   * 整理轮并发闸（cr-1887）：在途整理轮数 + 等待者队列。编排链（触发 →
   * orchestrate → conversation.deliver → LLM）全程无并发控制——N 个达阈会话 = N 个
   * 整理轮同拍起跑（12-19 17:14 首秒 31 并发 → 供应商 429 全灭；cr-1884 前还各
   * 落一次零总结边界）。同拍只放 1 个，其余 FIFO 排队，前一个请求段落账
   *（enqueued）即放下一个——不等到整理轮收束（会话 A 的整理轮在跑时会话 B 的
   * 整理信已可排队进链跑，由链跑串行消费；并发闸管的是「同拍投递」而非「同拍
   * 运行」——后者由会话门与链跑天然串行）。
   */
  private reviewInFlight = 0;
  private reviewQueue: Array<() => void> = [];
  private static readonly MAX_REVIEW_IN_FLIGHT = 1;
  /** 最近一次整理轮收束时刻（cr-1245 B5 触发冷却——防循环归档；cr-1884：整理轮失败同样进冷却——立即重试只会再撞同一个供应商错误） */
  private lastCompactionAt = new Map<string, number>();
  /**
   * 活动锚（cr-1989 空闲压缩的唯一候选面）：uuid → { at 最近收束时刻, activeTokens 该刻
   * 活跃估算 }。只在收束点（triggerCtxOf——活跃估算本来就在此算）与压缩收束（completedOf）
   * 写入；tick 与探针只读缓存值、不重读账本。**不扫会话目录**——本壳没见过的会话不在表里，
   * 陈旧会话随出窗被 tick 清掉（cr-1888：批量面是 31 并发 429 的根因）。
   */
  private lastActivityAt = new Map<string, { at: number; activeTokens: number }>();
  /** 触发器注册表（cr-1189 机制注册式——token 阈值缺省注册，V2 口径平移） */
  private triggers: ArchiveTrigger[] = [
    {
      id: 'token-threshold',
      description: '活跃上下文 token 超阈值（V2 缺省口径）',
      shouldTrigger: (t) => t.activeTokens > thresholdOf(this.budgetsFor(t.uuid)),
    },
    {
      id: 'ledger-bytes',
      description: '活跃账本字节超硬上限（估算兜底——只计未压缩出清的行；token 估算漏计不得让归档失去入口）',
      shouldTrigger: (t) => t.ledgerBytes > thresholdOf(this.budgetsFor(t.uuid)) * LEDGER_BYTES_PER_TOKEN,
    },
  ];

  constructor(ctx: Context, options: ArchiveRowOptions) {
    super(ctx, 'archive');
    this.dataRoot = options.dataRoot;
    this.agentId = options.agentId;
    this.timeoutMs = options.timeoutMs ?? REVIEW_TIMEOUT_MS;
    this.defaults = { ...DEFAULT_ARCHIVE_BUDGETS, ...options.defaults };

    // 触发检测（每轮收束点，cr-1189 机制注册式 / cr-1858 轮间让位）：非整理
    // run → 遍历触发器注册表（任一命中即触发）。归属由 payload.agentId 守
    //（本壳只跑自己的 run）；会话键不设门（cr-1458）：pair / uuid / 群键全类型
    // 会话皆有归档需求——此前的 pairIncludes 门对 uuid 恒 false，同壳任务与
    // singles 独立会话（已是主形态）从不进归档。
    //
    // 钩子沿革：cr-1510 从 loop/after-run（agentLoop.run() 内 emit，早于
    // settleRun——机制信被判 busy 排队、等待窗被刚落的上一 run-end 骗过，
    // 边界先于整理轮落账 → 请求行被 shadow → 整理轮回放看不到指令）换到
    // run-end 行的 ledger/event-appended。cr-1527 再换到 conversation/
    // run-settled（门已收口）：run-end 行的 emit 在 settleRun 内部、门未清，
    // 归档信恒撞 busy 门 → steer 落空转排队；排队信消费断点 × 编排态随壳
    // 换代蒸发 = 整理轮跑了无人收尾（01a2346f 现场）。但 run-settled 是
    // **链尾**事件（链跑多轮只发末轮）——goal 续轮（ac-goal after-run 投轮 →
    // busy 排队 → 链跑消费）把链跑占满整段目标期，检测整段 starvation：
    // mathematician~mathematician 12-18 实证 19 轮（68→87）1.5 小时 223k →
    // 1.05M 撞模型硬上限 400，阈值 60k 零次触发；链尾才跑的整理轮自身
    // prompt 1.04M，险些跟着 400（无总结压缩）。cr-1858 换到每轮收束点
    // turn-settled（门仍由本 run 持有、下一批未取、链跑 await 全部监听）：
    // 命中 → 整理信 priority 插队头 → 链跑下一轮先跑整理轮 → 整理轮自身的
    // 收束点在同处落压缩边界（settleReview）→ 再跑原排队的下一轮（起跑即见
    // 压缩后回放）。
    // restart 兑现轮不发该事件（driveRun 尾判定）——归档交新壳 boot 自愈。
    // 失败 run（finish=error）同样进入阈值检测（2026-11-22 P1）：LLM 上下文
    // 超限后每次 run 都以 400 收束——若失败 run 不触发，归档永无入口；阈值
    // 是资源事实，与 run 成败无关。
    ctx.on('conversation/turn-settled', async (payload: { agentId: string; conversationId: string; run: string }) => {
      if (payload.agentId !== this.agentId) return;
      try {
        if (payload.run.startsWith(ARCHIVE_REVIEW_RUN_PREFIX)) {
          // 整理轮收束：编排收尾在此兑现（digest → 边界 → 广播）——链跑 await
          // 本监听，边界落定后才取下一批
          await this.settleReview(payload.conversationId, payload.run);
          return;
        }
        await this.maybeRequestArchive(payload.conversationId);
      } catch (err: unknown) {
        // 监听方抛错会经 ctx.parallel 炸断链跑（排队 turn 滞留到下一封入站）
        // ——归档是维护面，收束点只记日志
        this.ctx.logger.warn('[archive] 收束点归档失败（' + payload.conversationId + ' ' + payload.run + '）：' + String(err));
      }
    }, { description: '归档触发检测（每轮收束点——轮间让位）+ 整理轮收尾兑现' });
    // 本行零工具面（cr-1932）：整理轮的提交载体 session_digest 住能力行
    // session-digest（同包 session-digest.ts）——骨架只管编排，不管工具
    //（menu-assembly §2.1 全文禁令，cr-1918 例外撤）。
    // 空闲压缩 tick（cr-1989）：随本 fiber 回收（ctx.effect 归属范式，ac-config watchFile 同款）；
    // unref——定时器不得独自撑住进程（壳的存活由 idle-exit 探针按 idleCompactPending 续命决定）。
    const tick = setInterval(() => this.idleCompactTick(), IDLE_COMPACT_TICK_MS);
    tick.unref();
    ctx.effect(() => () => clearInterval(tick));
  }

  /** 会话目录（本 agent 域——经 ledger.sessionDirOf 单源：cr-1380 A2 起
   *  委派方视角落 delegations/，归档重写对象随之） */
  private sessionDir(uuid: string): string {
    return this.ctx.ledger.sessionDirOf(uuid);
  }

  /** settings['archive'] 原值读面（缺省 undefined；直读不缓存——配置轴 =
   * 文件文集，与 shims settingsOf 同源）。
   *
   * cr-1259 修正：原实现读 agents/<id>/config.json 的 settings.archive——
   * 该文件是 v3 前的旧形态（cr-1036 批3 产线退役，config 已入
   * RESERVED_UNIT_NAMES），活数据根内不存在 ⟹ **per-Agent 归档预算覆盖
   * 自 v3 起从未生效**（所有 Agent 恒用行缺省）。v3 形态下 settings 按插件
   * 单元拆文件（writePluginConfig → agents/<id>/<unit>.json），故此处改读
   * 单元文件 archive.json 本体（= settings['archive'] 原值，非包一层；per-Agent 面
   * 字段——解析归 resolveArchiveBudgets，cr-1548）。 */
  private archiveSettingsOf(): Record<string, unknown> | undefined {
    try {
      const s = JSON.parse(fs.readFileSync(
        path.join(this.dataRoot, 'agents', this.agentId, 'archive.json'), 'utf-8',
      )) as unknown;
      if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
        return s as Record<string, unknown>;
      }
    } catch {
      // 配置缺席 = 行缺省
    }
    return undefined;
  }

  /** 预算（解析链单源 resolveArchiveBudgets，cr-1548/1549/1556：会话级
   * conv-settings archiveMaxContextTokens > 机制桶档键（self/group/reception：
   * Agent 层 → 全局层 → 档缺省）> maxContextTokens（Agent 层 → 全局层）> 行缺省
   * > 模型窗口钳位（cr-1876：min(配置, 模型窗口)——窗口 = min(连接池手配
   * contextWindow, 400 自学习) 或未知假定 256K；模型不可辨 = 不钳）；
   * 直读不缓存——配置轴 = 文件文集，与 shims settingsOf 同源）。会话级读 get 非
   * effective：归档上限是运营侧按会话显式给的预算，不是用户偏好——机制桶的
   * 显式覆盖同样有效；垫片缺席（单测最小壳）= 无覆盖。
   * 全局层 = settingLayers.globalUnit('archive')（骨架 config 行，shell.yml 恒装）；群 /
   * 接待登记面软取（use-time）：ctx.group（GroupShim——群名册）与壳侧
   * inbound 登记垫片缺席 = 对应档不识别（键面不可辨公理——档语义归登记层）。 */
  private budgetsFor(uuid: string): ArchiveBudgets {
    const convSettings = this.ctx.get('convSettings', false) as { get(id: string): Record<string, string> } | undefined;
    const layers = settingLayers(this.ctx, { conversationId: uuid });
    const group = this.ctx.get('group', false) as { isMemberStream?: (key: string) => boolean } | undefined;
    return resolveArchiveBudgets(this.archiveSettingsOf(), uuid, this.agentId, this.defaults,
      archiveMaxTokensOfConvSettings(convSettings?.get(uuid)), recordOf(layers.globalUnit('archive')), {
        isGroupMemberStream: group?.isMemberStream !== undefined ? (key) => group.isMemberStream!(key) : undefined,
      }, effectiveModelWindow(this.modelRefOf(uuid), this.poolConfigOf(), this.learnedWindowsOf()));
  }

  /**
   * 会话生效模型（cr-1876）：conversation.modelRefFor（driveRun 的 run 生效模型同一
   * 求值点——会话模型 > Agent 配置 + 池回落）。垫片缺席（单测最小壳）/ Agent 配置
   * 缺席 = undefined → 不钳（无模型知识；生产恒可辨：modelRefOf 兜底到池默认或 'mock'）。
   */
  private modelRefOf(uuid: string): ModelRef | undefined {
    const conv = this.ctx.get('conversation', false) as { modelRefFor?(id: string): ModelRef } | undefined;
    if (typeof conv?.modelRefFor !== 'function') return undefined;
    try {
      return conv.modelRefFor(uuid);
    } catch {
      return undefined; // readConfig fail-loud（Agent 配置缺席）——无模型知识
    }
  }

  /** 连接池原值（config.llmProviders——手配 contextWindow 的来源；config 服务缺席 = 无手配） */
  private poolConfigOf(): Record<string, unknown> | undefined {
    const pool = (this.ctx.get('config', false) as { get(key: string): unknown } | undefined)?.get('llmProviders');
    return pool !== null && typeof pool === 'object' && !Array.isArray(pool) ? pool as Record<string, unknown> : undefined;
  }

  /** 学习记录文件（agents/<id>/archive-model-windows.json——本壳域内写，D4；宿主仪表只读） */
  private modelWindowsFile(): string {
    return path.join(this.dataRoot, 'agents', this.agentId, MODEL_WINDOWS_FILE);
  }

  /** 学习记录读面（直读不缓存——与 archiveSettingsOf 同口径；缺席 / 损坏 / 版本不符 = 空表） */
  private learnedWindowsOf(): Record<string, LearnedWindow> {
    try {
      return parseLearnedWindows(JSON.parse(fs.readFileSync(this.modelWindowsFile(), 'utf-8')) as unknown);
    } catch {
      return {};
    }
  }

  /**
   * 超限学习（cr-1876）：最新代最近一次 run 以超限 400 收束 → 按会话模型归属记录窗口：
   * 报错解析出精确值 → window；解析不到 → below = max(本次活跃估算, 报错请求量)（窗口
   * 上界）。mergeLearnedWindow 合并后原子落盘（tmp+rename）；幂等——window / below 无变化
   * 不写。学习先于触发判定（triggerDue 入口）：本次评估的 budgetsFor
   * 即读到钳位后的预算，「400 后下一 run 前归档触发」由此兑现。
   */
  private learnOverflow(uuid: string, tctx: TriggerCtx): void {
    if (tctx.overflow === undefined) return;
    const fact = contextOverflowOf(tctx.overflow.errorMessage);
    if (fact === null) return;
    const ref = this.modelRefOf(uuid);
    if (ref === undefined) return; // 模型不可辨——无可归属
    const at = Date.now();
    const sample = tctx.overflow.errorMessage.slice(0, 200);
    let next: LearnedWindow;
    if (fact.window !== undefined) {
      next = { window: fact.window, at, sample };
    } else {
      const below = Math.max(tctx.activeTokens, fact.requested ?? 0);
      if (below <= 0) return; // 无活跃估算也无请求量——上界不可判，只留触发事实
      next = { below, at, sample };
    }
    const learned = this.learnedWindowsOf();
    const key = learnedKeyOf(ref);
    const prev = learned[key] as LearnedWindow | undefined; // 显式含 undefined（索引签名不含，但键可缺席）
    const merged = mergeLearnedWindow(prev, next);
    if (prev !== undefined && prev.window === merged.window && prev.below === merged.below) return;
    learned[key] = merged;
    try {
      const file = this.modelWindowsFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(learnedWindowsFile(learned)) + '\n', 'utf-8');
      fs.renameSync(tmp, file);
      this.ctx.logger.warn('[archive] 模型上下文超限 400（' + uuid + '）——学习窗口 ' + key + '：'
        + (merged.window !== undefined ? 'window=' + merged.window : 'below=' + merged.below) + '，归档预算随之钳位');
    } catch {
      // 写失败只损失跨换代的记忆——账本事实仍在，本进程内下次评估会再学
    }
  }

  /** 阈值估算（回放口径——estimateReplayTokens 纯库单源：概要头计入
   * 〔cr-424 单口径——注入形状含概要〕；viewer = 本 agent。cr-974：v2
   * 会话步级事实 = 事件行（无 role）——折叠出 steps 合成 v1 段行同形
   * 伪行（face-ops replayTokensOf 同型）；概要源 = 压缩事件优先，
   * summary.md 兼容窗兜底）。
   *
   *  opts.activeOnly（cr-1160 P4）：只计**活跃代**——被任一压缩代边界
   *  shadow 的行剔除（rowShadowedBy 单源谓词：时刻放行前置 → seq 位置维
   *  → 时刻维；无 seq 无数字 ts 的 v1 行由文件位置维兜底——此处无位置
   * 信息，保守放行）。伪行按其 run 的末事实 seq/ts 判（与 foldLlmReplay
   * 的 orphan slot 判定同源）。
   *
   *  **为什么不是直读 sessionIndex**（cr-1160 P4 三口径收敛）：session-index 是
   *  宿主侧行（host.yml），本行在壳进程（shell.yml）——ctx.get('sessionIndex')
   *  跨进程恒 undefined，软取即死代码（实施期实证）。壳侧持有账本读面
   *（ac-ledger）足以自算：boundaries = 本域压缩代 → rowShadowedBy 过滤 → 回放
   *  口径估算。与宿主侧 activeContextTokens（索引 est_tokens 累加）同语义、不同
   *  实现——两进程各自算自己需要的那份，不跨进程递话（架构红线：能力间不传引用）。
   *  opts.rows / facts：调用方已读过的账本行面 / 域事实直传（triggerCtxOf 一次
   *  读面供估算与字节口径共用——cr-1752）。 */
  private estimateOf(uuid: string, opts: { activeOnly?: boolean; rows?: LedgerRow[]; facts?: ReturnType<typeof readDomainFacts> } = {}): number {
    const dir = this.sessionDir(uuid);
    const rows = opts.rows ?? readLedger(dir).rows;
    const facts = opts.facts ?? readDomainFacts(dir, this.agentId);
    const fold = foldSession(this.dataRoot, uuid, [dir]);
    // cr-1245 B2 投影单源：shadow 过滤 + 伪行合成（版本判据 = 行面，cr-1214）
    // 全在 ac-archive-core replayProjection。摘要头恒 null（cr-1274 V3 单源：
    // archive-summary 行正文在 picked 内计量，头不再另发防双计）。
    const proj = replayProjection(rows, facts, null, {
      activeOnly: opts.activeOnly,
      viewer: this.agentId,
    });
    return replayTokensFor(proj, this.agentId);
  }

  /** 触发判定前置（maybeArchive / maybeRequestArchive 共用）：
   *  cr-1245 B5 触发冷却（防 cr-1229 循环归档）：上次压缩收束后 10 分钟内
   *  不再重复触发整编（计量违例/估算失真的止损闸——归档后仍超阈说明口径
   *  有病，重复归档只会越滚越大；冷却窗给诊断留时间）。内存态、换代即丢；
   *  持久的按 run 数滞回见 triggerHit（cr-1752）。冷却外 → 触发器注册表
   *  （appliesTo 过滤后 OR 求值，cr-1189 机制注册式）。ctx 数据面：
   *  activeTokens（V2 现行口径）/ runCountSinceCompaction（fold 压缩代边界后
   *  的 run-end 计数）/ lastRunAt / ledgerBytes（cr-1206 估算兜底的硬事实面）。
   *  token-threshold 缺省注册 = V2 阈值口径平移（行为等价回归锚）；
   *  ledger-bytes 缺省注册 = 估算判据失效时的兜底；超限事实（overflow，cr-1876）=
   *  模型亲口拒绝的兜底。学习先于判定：超限 400 的窗口学习（learnOverflow）在本次
   *  评估内即钳位预算。 */
  private triggerDue(uuid: string): boolean {
    const lastGen = this.lastCompactionAt.get(uuid);
    if (lastGen !== undefined && Date.now() - lastGen < COMPACTION_COOLDOWN_MS) return false;
    const tctx = this.triggerCtxOf(uuid);
    this.learnOverflow(uuid, tctx);
    return this.triggerHit(uuid, tctx);
  }

  /** 触发检测 + 触发并等到编排收束（boot 续跑注入前收口消费面，cr-1632）：
   *  在途编排合并等待。每轮收束点的触发入口是 maybeRequestArchive（构造器）。 */
  async maybeArchive(uuid: string): Promise<void> {
    const running = this.pending.get(uuid);
    if (running !== undefined) return running; // 在途编排：合并等待（同拍至多一次）
    if (!this.triggerDue(uuid)) return;
    await this.requestArchive(uuid);
  }

  /**
   * 收束点触发（cr-1858 轮间让位）：触发检测 → 命中则编排到「整理信已入队」
   * 为止即返回——链跑 await 本函数后才清门取下一批，此刻门仍由本 run 持有，
   * 整理信恒 busy 排队且 priority 插队头（先于已排队的下一轮起跑，不会另起
   * driveRun）。收束段（等整理轮 → 落边界）由 pending 持有：同会话合并 /
   * boot join 语义不变；其失败无人 join，在此挂 catch 记日志。
   */
  async maybeRequestArchive(uuid: string): Promise<void> {
    if (this.pending.has(uuid)) return; // 在途编排：整理信已在途 / 已入队
    if (!this.triggerDue(uuid)) return;
    const { done, enqueued } = this.orchestrate(uuid, { priority: true });
    void done.catch((err: unknown) => {
      this.ctx.logger.warn('[archive] 归档编排失败（' + uuid + '）：' + String(err));
    });
    await enqueued;
  }

  /** 触发判定单源（triggerDue 唯一调用面——cr-1888 前另有 archiveAll 批量面）：超限事实
   * （cr-1876）优先于一切——模型刚以 400 拒绝了当前上下文，估算 / 滞回的一切判据
   * 都让路（与硬上限同级的资源事实：估算漏计不得让归档失去入口，模型亲口拒绝
   * 更不能）；滞回窗内（已压缩过且 run 数 < MIN_RUNS_AFTER_COMPACTION）只认硬上限
   * ——活跃估算 > maxContextTokens；窗外遍历触发器注册表（appliesTo 过滤后 OR 求值）。 */
  private triggerHit(uuid: string, ctx: TriggerCtx): boolean {
    if (ctx.overflow !== undefined) return true;
    if (ctx.compacted && ctx.runCountSinceCompaction < MIN_RUNS_AFTER_COMPACTION) {
      return ctx.activeTokens > this.budgetsFor(uuid).maxContextTokens;
    }
    return this.triggers.some((t) => (t.appliesTo?.(uuid) ?? true) && t.shouldTrigger(ctx));
  }

  /** 触发器 ctx 数据面（账本 / 事实各读一次——估算与字节口径共用读面） */
  private triggerCtxOf(uuid: string): TriggerCtx {
    const dir = this.sessionDir(uuid);
    const facts = readDomainFacts(dir, this.agentId);
    const rows = readLedger(dir).rows;
    // 最新压缩代边界（多域取最大 endTs——本域单写者视角取本域代即可）
    const lastGen = facts.compactions.at(-1);
    let runCount = 0;
    let lastRunAt = 0;
    // 最新代最近一次收束的 run（cr-1876 超限事实：同上过滤——压缩前的 run 已被压缩
    // 消费〔整理轮收束于边界前、整理轮自身也是 residue〕；按 endTs 取最新）
    let latest: RunFacts['end'] | undefined;
    let latestTs = -1;
    for (const [run, rf] of facts.runs) {
      // 整理轮不是会话增长（其 run-end 收束于压缩前，本就按 endTs 排除——显式判防时刻相等的边界）；
      // 压缩合成 run（<ts>-compaction-<uuid>）与压缩事件同刻落账，endTs <= lastGen.endTs 排除
      if (isArchiveReviewResidue({ run })) continue;
      const endTs = rf.end?.timestamp ?? 0;
      if (lastGen !== undefined && lastGen.endTs > 0 && endTs > 0 && endTs <= lastGen.endTs) continue; // 压缩前代 run 不计
      runCount += 1;
      if (endTs > lastRunAt) lastRunAt = endTs;
      if (rf.end !== undefined && endTs >= latestTs) { latest = rf.end; latestTs = endTs; }
    }
    const overflow = latest !== undefined && latest.finish === 'error' && contextOverflowOf(latest.errorMessage) !== null
      ? { errorMessage: latest.errorMessage ?? '' }
      : undefined;
    const activeTokens = this.estimateOf(uuid, { activeOnly: true, rows, facts });
    // 活动锚（cr-1989 空闲压缩）：活跃估算本来就在此算——顺带记下「此刻 / 多大」，
    // tick 与 idle-exit 探针只读缓存值不重读账本。冷却窗内的收束点不走本函数
    //（triggerDue 先短路）——刚压缩过的会话已在 completedOf 重锚为 0 token，无需再记。
    this.lastActivityAt.set(uuid, { at: Date.now(), activeTokens });
    return {
      uuid,
      activeTokens,
      runCountSinceCompaction: runCount,
      compacted: lastGen !== undefined,
      lastRunAt,
      ledgerBytes: activeLedgerBytesOf(rows, lastGen),
      ...(overflow !== undefined ? { overflow } : {}),
    };
  }

  /** 触发器注册（registerPromptSection 范式——随行 fiber 归属自动回收） */
  registerTrigger(trigger: ArchiveTrigger): void {
    this.triggers.push(trigger);
  }

  /** cr-1188 完成广播（前端 pending 收口 / 会话流刷新驱动源）；cr-1884：整理轮失败也经此面（archived=0）——冷却锚与前端 pending 收口同一出口；
   *  cr-1941：载荷带 reason——archived=0 既可能是「未超保留水位」也可能是「归档未发生」，前端据此分报 */
  private completedOf(uuid: string, archived: number, reason: ArchiveOutcome): void {
    this.lastCompactionAt.set(uuid, Date.now()); // cr-1245 B5 冷却锚
    // cr-1989：压缩收束重锚为 0 token——整理轮 / 自主压缩刚跑完，活跃估算按保留水位
    // 已很小，不重读账本；下一次收束点（冷却后）重新量。失败（review-failed）同样重锚：
    // 冷却 + 新锚 → 最早再过一个完整 afterMin 才可能重试（有界，不叠加失败）。
    this.lastActivityAt.set(uuid, { at: Date.now(), activeTokens: 0 });
    this.ctx.emit('archive/completed', { agentId: this.agentId, conversationId: uuid, archived, reason });
  }

  /**
   * 空闲压缩参数读面（cr-1989）：settings.archive.idleCompact*，取值序与归档预算同口径
   *（Agent 层 archive.json → 全局层 config.json settings.archive → 缺省）；非布尔 /
   * 非有限负数跳层回落（cr-1091 落盘即真相，垃圾值由消费方回落）。无会话层——这是
   * 壳进程级节拍，不按会话配置。每次 tick 现读不缓存（配置轴 = 文件文集）。
   */
  private idleCompactSettingsOf(): IdleCompactSettings {
    const global = recordOf(settingLayers(this.ctx, { agentId: this.agentId }).globalUnit('archive'));
    const merged = { ...(global ?? {}), ...(this.archiveSettingsOf() ?? {}) }; // Agent 层覆盖全局层（resolveArchiveBudgets 同合成语义）
    const num = (key: string, d: number) => idleCompactNum(merged[key]) ?? d;
    return {
      enabled: idleCompactBool(merged.idleCompactEnabled) ?? DEFAULT_IDLE_COMPACT.enabled,
      afterMin: num('idleCompactAfterMin', DEFAULT_IDLE_COMPACT.afterMin),
      windowMin: num('idleCompactWindowMin', DEFAULT_IDLE_COMPACT.windowMin),
      minTokens: num('idleCompactMinTokens', DEFAULT_IDLE_COMPACT.minTokens),
    };
  }

  /**
   * 空闲压缩 tick（cr-1989）：遍历活动锚，首个 idleCompactDue 命中即 requestArchive
   *（唯一编排入口——在途合并 / 冷却 / 并发闸全在其中，不另开面），每 tick 至多 1 个
   *（break——多会话同拍达窗时逐分钟错开，不重演 12-19 的 31 并发 429 全灭〔cr-1887 立闸 / cr-1888 退役批量面〕）。顺带清出窗
   * 的锚（窗口已关 = 永不触发，表有界）。done 的失败无人 join——挂 catch 记日志。
   */
  private idleCompactTick(): void {
    if (this.lastActivityAt.size === 0) return;
    const now = Date.now();
    const settings = this.idleCompactSettingsOf();
    for (const [uuid, anchor] of this.lastActivityAt) {
      if (now - anchor.at >= (settings.afterMin + settings.windowMin) * 60_000) {
        this.lastActivityAt.delete(uuid); // 出窗：缓存已过期，整理不再省
        continue;
      }
      const due = idleCompactDue({
        now, lastActivityAt: anchor.at, activeTokens: anchor.activeTokens, settings,
        pending: this.pending.has(uuid), lastCompactionAt: this.lastCompactionAt.get(uuid), cooldownMs: COMPACTION_COOLDOWN_MS,
      });
      if (!due.due) continue;
      process.stderr.write('[archive] 空闲压缩（cr-1989）：' + uuid.slice(0, 8) + ' 活跃估算 ' + anchor.activeTokens + ' token，空闲 '
        + Math.round((now - anchor.at) / 60_000) + ' 分——趁缓存过期前整理\n');
      void this.requestArchive(uuid).catch((err: unknown) => {
        this.ctx.logger.warn('[archive] 空闲压缩编排失败（' + uuid + '）：' + String(err));
      });
      break;
    }
  }

  /**
   * 是否有待空闲压缩的大会话（壳 idle-exit 探针第 ⑤ 条续命面，cr-1989）：壳 15 分钟
   * idle-exit，45 分钟的定时器若无续命永远不会响。窗口未关（含尚未到 afterMin 的——
   * 它将会触发）即阻止收割；出窗 / 关闭 / 会话太小 = 不阻止。最长续命 afterMin + windowMin 分。
   */
  idleCompactPending(): boolean {
    if (this.lastActivityAt.size === 0) return false;
    const now = Date.now();
    const settings = this.idleCompactSettingsOf();
    for (const anchor of this.lastActivityAt.values()) {
      if (idleCompactWaiting({ now, lastActivityAt: anchor.at, activeTokens: anchor.activeTokens, settings })) return true;
    }
    return false;
  }

  /**
   * 请求归档（幂等——同会话并发请求合并到同一次编排，cr-1632）：返回的承诺在
   * 该会话本次归档编排收束时兑现，join 在途编排同样等到收束——此前后到者
   * 静默即返，调用方无从区分「已收束」与「在途、结果未知」（boot 续跑注入前
   * 要等归档真正落边界，必须能 join）。编排步骤见 orchestrate。
   * opts.priority：撞 busy 时整理信插队头（每轮收束点触发，cr-1858）；手工
   * 归档 / 批量面缺省队尾。
   */
  async requestArchive(uuid: string, opts: { priority?: boolean } = {}): Promise<void> {
    const running = this.pending.get(uuid);
    if (running !== undefined) return running;
    return this.orchestrate(uuid, opts).done;
  }

  /**
   * 自主压缩（cr-1982）：非整理轮的 run 经 session_digest 载体自主发起——与整理轮
   * 收束点同一条边界写入路径（archiveAndRebuild：compaction 事件 + archive-summary
   * 行 + 物理回收判定），不投递整理轮、run-end 不落 submission（载体返普通回执，
   * run 继续）。四闸（整理轮形态不受此限）：① 归档编排在途（pending——整理轮 /
   * 另一次压缩在跑）② 10 分钟冷却（lastCompactionAt，与收束点触发同一锚）
   * ③ 活跃估算 ≤ 2×keepBudget（压缩无收益）④ text 空 / 超长住载体行（护栏与
   * 文案归 carrier）。闸拒绝 = ok:false + 原因与数字，无副作用；通过 = 登记 pending
   *（同会话并发请求合并语义不变）→ completedOf（冷却锚 + 广播；新代落账 →
   * runCountSinceCompaction 归零、滞回窗生效）。发起 run 在飞，其行由 archiveAndRebuild
   * 的在飞 / 跨边界 run 判定天然不进本次物理回收集（见 recycleRows）。
   */
  async compactNow(uuid: string, runId: string, text: string): Promise<CompactNowResult> {
    if (this.pending.has(uuid)) {
      return { ok: false, error: '归档编排在途（本会话有整理轮 / 压缩正在跑）——等它收束后再调。' };
    }
    const now = Date.now();
    const lastGen = this.lastCompactionAt.get(uuid);
    if (lastGen !== undefined && now - lastGen < COMPACTION_COOLDOWN_MS) {
      return { ok: false, error: '刚压缩过（' + Math.round((now - lastGen) / 1000) + ' 秒前，冷却 10 分钟）——冷却内不再重复压缩。' };
    }
    const tokensBefore = this.estimateOf(uuid, { activeOnly: true });
    const floor = keepBudgetOf(this.budgetsFor(uuid)) * 2;
    if (tokensBefore <= floor) {
      return { ok: false, error: '上下文还小，压缩无收益：活跃估算 ' + tokensBefore + ' token ≤ 门槛 ' + floor + ' token（尾部保留预算 ×2）——等上下文长大，或留给收束点自动归档。' };
    }
    const requestedAt = Date.now();
    let archived = 0;
    const done = (async (): Promise<void> => {
      try {
        archived = await this.archiveAndRebuild(uuid, requestedAt, { text, requestId: 'self-' + runId + '-' + requestedAt });
        this.completedOf(uuid, archived, 'self-summary');
      } finally {
        this.pending.delete(uuid);
      }
    })();
    this.pending.set(uuid, done);
    try {
      await done;
    } catch (err: unknown) {
      this.ctx.logger.warn('[archive] 自主压缩失败（' + uuid + ' ' + runId + '）：' + String(err));
      return { ok: false, error: '压缩失败（已记日志；边界事件可能已落而摘要未写——以账本为准）：' + String(err) };
    }
    return { ok: true, archived, tokensBefore, tokensAfter: this.estimateOf(uuid, { activeOnly: true }) };
  }

  /**
   * 归档编排（单次执行——合并 / 去重归 requestArchive / maybeRequestArchive；
   * cr-1189 V3 注入驱动 + 结构化提交），两段两个承诺：
   *  ① 请求段 requestReview：跨壳代收尾（cr-1527）→ 请求注入行 → 整理信
   *     投递（门空闲 = 直达 run；busy = 排队，priority 插队头）；
   *  ② 收束段 awaitReviewSettle：等整理轮自身的收束点兑现 settleReview
   *     （捞 digest → 摘要注入行 / 边界 → 完成广播）；超窗兜底同面。
   * done = 整段收束（pending 登记它：同会话合并 / boot join）；enqueued =
   * 请求段完成（链跑收束点 await 它——整理信入队后才放下一批）。
   * pending 生命周期：orchestrate 置位（uuid → 收束承诺）、编排收束即清。
   * enqueued 含并发闸等待（cr-1887）：排队中的请求段尚未落请求行——链跑收束点
   * await 的是「整理信入队」，排队中即意味着它还没入队，链跑此时放行取下一批
   * 不会丢（整理信入队后由链跑串行消费；收束点触发的 priority 位随请求段投递
   * 时仍在队头语义——插的是当下队列的头）。
   */
  private orchestrate(uuid: string, opts: { priority?: boolean }): { done: Promise<void>; enqueued: Promise<void> } {
    let markEnqueued!: () => void;
    const enqueued = new Promise<void>((r) => { markEnqueued = r; });
    const done = (async () => {
      let review: ReviewHandle | undefined;
      try {
        // cr-1887 并发闸：同拍最多 MAX_REVIEW_IN_FLIGHT 个整理轮进入请求段，其余
        // 排队等前一个请求段落账。闸只包请求段（落请求行 + 投递整理信）——
        // 整理轮本体由会话门 / 链跑串行，收束段（awaitReviewSettle）不占闸。
        await this.acquireReviewSlot();
        try {
          review = await this.requestReview(uuid, opts);
        } finally {
          this.releaseReviewSlot();
        }
      } finally {
        markEnqueued(); // 请求段完成即放链跑（成败都放——失败归 done 的消费方记日志）
      }
      if (review !== undefined) await this.awaitReviewSettle(review);
    })().finally(() => { this.pending.delete(uuid); });
    this.pending.set(uuid, done);
    return { done, enqueued };
  }

  /**
   * 请求段：返回 undefined = 本次无需整理轮（stale digest 直落边界 / 会话服务
   * 缺席 / 投递失败——均已兜底收束）；否则整理轮句柄（收束承诺由 settleReview
   * 兑现）。
   * ⓪ 跨壳代收尾（cr-1527）：上一代壳的整理轮已跑完并 committed（run 事实
   *     在账本），但编排随壳换代蒸发——先回捞未被任何一代压缩消费的
   *     digest，捞到 = 直接 archiveAndRebuild，不重跑整理轮；
   * ① 落请求注入行（context + source=archive-review-request——机制材料
   *     非 shadowed 面待压缩边界出清；wrapper 档进回放，压缩轮复读即见指令
   *     ——排队形态下指令行不被在途轮轨迹压住，由驱动行绑定保证：ac-ledger
   *     foldLlmReplay cr-1632）
   *  → ② 机制信封经 conversation.deliver 投递（plan=run/queue 随机
   *     器自判——busy 时 next-turn 排队不抢用户 run；requestId 同键幂等）。
   *     手工归档 / boot 自愈可能撞 busy——机制信排队、由在途 run 收束后的
   *     链跑消费；收束点触发（priority）撞 busy 即插队头。
   */
  private async requestReview(uuid: string, opts: { priority?: boolean }): Promise<ReviewHandle | undefined> {
    const requestId = ARCHIVE_REVIEW_REQUEST_PREFIX + Date.now();
    const requestedAt = Date.now();
    // 载体缺席降级（cr-1932）：session-digest 能力行未装 / 被停用——整理轮没有提交面，
    // 白跑一轮只会空转收束；跳过整理轮直接落边界（无新总结，回放头沿用上一代）
    const tools = this.ctx.get('tools', false) as { has?(name: string): boolean } | undefined;
    if (tools?.has?.(SESSION_DIGEST_NAME) !== true) {
      this.ctx.logger.warn('[archive] session_digest 载体未装（' + uuid + '）——跳过整理轮直接落边界，无新总结');
      const archived = await this.archiveAndRebuild(uuid, requestedAt, undefined);
      this.completedOf(uuid, archived, 'carrier-absent');
      return undefined;
    }
    // 跨壳代收尾（cr-1527）：整理轮跑了、编排没跑完（restart_shell / idle-exit
    // / 崩溃）——digest 仍在 run 事实里，直接落边界；不再投递整理轮。
    const stale = this.staleDigestOf(uuid);
    if (stale !== undefined) {
      const archived = await this.archiveAndRebuild(uuid, requestedAt, { text: stale, requestId: requestId + '-summary' });
      this.completedOf(uuid, archived, 'stale');
      return undefined;
    }
    const conv = this.ctx.get('conversation', false) as
      | { deliver(agentId: string, inbound: string, options?: { sender?: string; source?: string; origin?: string; conversationId?: string; requestId?: string; timeoutMs?: number; notice?: boolean; delivery?: string; meta?: Record<string, unknown>; priority?: boolean }): Promise<unknown> }
      | undefined;
    // 请求注入行落账（压缩轮指令的 durable 面——run 上下文复读自带）
    await this.ctx.ledger.deliverRow(uuid, [this.agentId], 'user', {
      role: 'context',
      source: ARCHIVE_REVIEW_REQUEST_SOURCE,
      content: this.reviewPrompt(uuid),
      label: '归档整理请求',
      agent_id: this.agentId,
      requestId,
      uuid,
    });
    const runId = 'run-' + requestId;
    let resolve!: () => void;
    const settled = new Promise<void>((r) => { resolve = r; });
    this.reviewWaiters.set(runId, { uuid, requestedAt, requestId, resolve });
    if (conv === undefined) {
      this.ctx.logger.warn('[archive] conversation 服务缺席——整理不可用，直接归档（总结不动）');
      await this.settleReview(uuid, runId);
      return undefined;
    }
    try {
      // cr-1520 C4：整理轮 = 事件（origin:'archive'——deliver 合成 EventEnvelope；
      // sender / source / mechanism / budget 四项随类型分离删除）。
      // 入站事件行与上方请求行同 requestId：writer admission 幂等把它去重
      //（不落第二行）——请求行即入站行（V3 指令面单源，设计如此；receiveEvent
      // 的 hasInboundRow / 恢复面补行门 / 链跑 deliverQueuedRow 同键自洽）。
      await conv.deliver(this.agentId, this.reviewPrompt(uuid), {
        origin: ARCHIVE_RUN_ORIGIN,
        conversationId: uuid,
        requestId,
        timeoutMs: this.timeoutMs,
        // cr-1480：meta 双键——origin 成因声明（cr-1238 B5；ac-usage 整理轮守卫
        // 读 request.meta.origin——会话身份已知时 request.origin 会被盖成会话来由）
        // + 请求标记
        //（机制标记：goal 轮记账 / 收束点维护桶等按它识别整理轮）+ 投递契约
        // deliverable（cr-1931：授权绑定面——消费本信的 run 装配 ToolCall 时经 cr-1404 链透传，
        // session_digest 守卫与 discover 据此判定「本 run 是整理轮」；loop 据此收束）
        meta: {
          origin: ARCHIVE_RUN_ORIGIN,
          [ARCHIVE_REVIEW_REQUEST_META]: true,
          deliverable: { kind: 'summary', via: SESSION_DIGEST_NAME, stop: true },
        },
        ...(opts.priority === true ? { priority: true } : {}),
      });
    } catch (err: unknown) {
      this.ctx.logger.warn('[archive] 整理轮投递失败（' + uuid + '）: ' + String(err));
      await this.settleReview(uuid, runId);
      return undefined;
    }
    return { uuid, runId, requestedAt, settled };
  }

  /** 并发闸取号（cr-1887）：在途数未满即放，满则 FIFO 排队等 release */
  private acquireReviewSlot(): Promise<void> {
    if (this.reviewInFlight < ArchiveShellService.MAX_REVIEW_IN_FLIGHT) {
      this.reviewInFlight++;
      return Promise.resolve();
    }
    return new Promise<void>((r) => { this.reviewQueue.push(r); });
  }

  /** 并发闸还号：队列有等待者即移交名额（不减持——直接交给下一个），否则减持 */
  private releaseReviewSlot(): void {
    const next = this.reviewQueue.shift();
    if (next !== undefined) next();
    else this.reviewInFlight--;
  }

  /**
   * 收束段：等整理轮自身的收束点兑现 settleReview（自然收束语义——不 abort）。
   * 等待窗 = timeoutMs + 宽限；超窗 = 兜底落边界（排队信迟迟不被消费 / 整理轮

   * 长时间不收束）：run 若仍在途，其后落账的 digest 行属下一代语境（回放头由
   * 边界时刻维保护不误入）。此前是 500ms 轮询账本 run-end 行（cr-1632 判据
   * 「整理轮自身」）——收束点事件就是 run-end 落账之后的时刻，判据由事件面
   * 直接承载，不再轮询猜（cr-1858）。
   */
  private async awaitReviewSettle(review: ReviewHandle): Promise<void> {
    const ms = review.requestedAt + this.timeoutMs + REVIEW_GRACE_MS - Date.now();
    if (ms <= 0) {
      await this.fallbackSettle(review);
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((r) => {
      timer = setTimeout(() => { void this.fallbackSettle(review).then(r, r); }, ms);
    });
    await Promise.race([review.settled, timeout]);
    clearTimeout(timer);
  }

  /** 超窗兜底：日志 + 走同一兑现面（整理轮尚未收束 = 无 digest，边界照落） */
  private async fallbackSettle(review: ReviewHandle): Promise<void> {
    this.ctx.logger.warn('[archive] 整理轮等待超窗（' + review.uuid + ' ' + review.runId + '）——兜底落边界');
    await this.settleReview(review.uuid, review.runId);
  }

  /**
   * 整理轮收尾（cr-1858 收束点兑现面——恰好一次，settledReviews 去重）：从 run
   * 事实捞 session_digest 调用参数（digestCommits 登记簿 ∪ run 事实回捞）→ 捞到
   * 落摘要注入行（archive-summary，单一事实源）+ 边界（archiveAndRebuild：
   * compaction 事件先落、摘要随后落新代首行——cr-1192 调序）；没捞到 = 无新
   * 总结压缩（合法态）→ 完成广播。失败只记日志不抛——本面跑在链跑 await 的
   * 监听里，抛出会炸断链跑（排队 turn 滞留）。
   *
   * cr-1883：waiter 不是收尾的前置条件——它只代表「本壳编排的在途整理轮」。
   * 恢复面续跑的整理轮（restart_shell / idle-exit 时在途，下代 boot 经
   * recoverPendingInbox 原地续跑、同 runId 在新壳跑完并 committed）在新壳无
   * waiter，此前此处直接 return：digest 在账本 run 事实里，边界永不落（12-19
   * 现场 ≥27 个会话「总结已提交」却无 compaction / archive-summary 行）。收束
   * 即回捞，waiter 在场才 resolve（等待方合并语义不变）；requestedAt / requestId
   * 缺席按 runId 还原（runId = 'run-' + requestId，requestId 尾段即请求时刻）。
   * 收束点只认账本里有的 run：无事实 = 不是本域整理轮的收束（重放伪键 / 别域
   * 键 / 整理轮未能起跑），无事可收——未起跑的整理轮不再「直接归档」（零总结
   * 出清），会话留在阈值上待下次触发。
   */
  private async settleReview(uuid: string, runId: string): Promise<void> {
    if (this.settledReviews.has(runId)) return; // 已收束（超窗兜底先到 / 收束点重入）
    const w = this.reviewWaiters.get(runId);
    this.reviewWaiters.delete(runId);
    const rf = readDomainFacts(this.sessionDir(uuid), this.agentId).runs.get(runId);
    if (rf === undefined) {
      w?.resolve();
      return;
    }
    const requestId = w?.requestId ?? runId.slice('run-'.length);
    const requestedAt = w?.requestedAt ?? Number(requestId.slice(ARCHIVE_REVIEW_REQUEST_PREFIX.length));
    const finish = rf.end?.finish;
    if (finish !== 'completed') {
      // cr-1884：整理轮没有正常收束（LLM 429 / 超时 / 中止；超窗兜底撞上仍在途的
      // 整理轮时 end 尚未落）= 没有总结可言。此前与「正常收束无提交」不可辨，一并
      // 落边界——整理轮失败即零总结出清（12-19 现场：供应商 429，49 个会话 878 行
      // 无总结蒸发、回放头为空）。不落边界、进冷却（立即重试只会再撞同一个错误），
      // 留给下一次收束点 / boot 自愈面重评。终态失败（error / interrupted）本 run
      // 收口；在途轮不记——它的真实收束点到达时照常收尾。
      if (finish !== undefined) this.settledReviews.add(runId);
      this.ctx.logger.warn('[archive] 整理轮未正常收束（' + uuid + ' ' + runId + ' ' + String(finish) + '）——不落边界，进冷却');
      this.completedOf(uuid, 0, 'review-failed');
      w?.resolve();
      return;
    }
    this.settledReviews.add(runId);
    try {
      const digest = this.digestOf(uuid, rf);
      if (digest === undefined) {
        // cr-1632：无提交退化是合法态——**有上一代摘要可沿用**时。首代（无压缩
        // 代 / 无摘要行）空转 = 落边界后回放头为空 = 整段历史无总结出清（12-19
        // 现场 44 个 completed 整理轮 36 个未提交）。cr-1887：首代无 digest 不落
        // 边界、进冷却、warn——会话留在阈值上，下次收束点 / boot 自愈面重评。
        const facts = readDomainFacts(this.sessionDir(uuid), this.agentId);
        // 「有上一代可沿用」= 账本里有任一 archive-summary 行（未 shadow 的由 fold 认；
        // 这里只问存在性——首代判定不需要 fold）
        const hasPriorDigest = facts.compactions.length > 0
          || readLedger(this.sessionDir(uuid)).rows.some((r) => r.source === ARCHIVE_SUMMARY_SOURCE);
        if (!hasPriorDigest) {
          this.ctx.logger.warn('[archive] 整理轮未提交总结且无上一代摘要（' + uuid + ' ' + runId + '）——首代不落边界，进冷却');
          this.completedOf(uuid, 0, 'no-summary');
          w?.resolve();
          return;
        }
        this.ctx.logger.info('[archive] 整理轮未提交总结（' + uuid + ' ' + runId + '）——无新总结压缩，回放头沿用上一代');
      }
      const archived = await this.archiveAndRebuild(
        uuid,
        Number.isFinite(requestedAt) ? requestedAt : Date.now(),
        digest !== undefined ? { text: digest, requestId: requestId + '-summary' } : undefined,
      );
      this.completedOf(uuid, archived, digest !== undefined ? 'summary' : 'carried'); // cr-1188 完成广播——前端 pending 收口 / 会话流刷新；cr-1941 reason
    } catch (err: unknown) {
      this.ctx.logger.warn('[archive] 归档收尾失败（' + uuid + ' ' + runId + '）：' + String(err));
    } finally {
      w?.resolve();
    }
  }

  /**
   * digest 取用（cr-1931 投递槽）：读 run-end 行的 submission——载体只返 submit 键、
   * loop 盖 via 落账，机制按 kind + via 校验，不匹配当未提交走自己的回退。跨重启
   * 天然在账本（此前 digestCommits 内存登记簿 + digestFromRun 扫工具名两源手搓）。
   * 超限视同缺席（cr-1754：接受一份超限 digest 比没有更糟——载体已拒收超限，
   * 此处是读侧双保险）。
   */
  private digestOf(uuid: string, rf: RunFacts): string | undefined {
    const end = rf.end;
    if (end === undefined || end.deliverable?.kind !== 'summary') return undefined;
    const sub = runSubmissionOf(end.submission);
    if (sub === undefined || sub.via !== SESSION_DIGEST_NAME) return undefined;
    // 读侧双保险（cr-1754）：超限视同缺席——载体已拒收超限，此处挡配置收紧后的存量
    if (sub.result.length > this.digestCharCapOf(uuid)) {
      this.ctx.logger.warn('[archive] run-end submission 超限视同缺席（' + uuid + ' ' + sub.result.length + '/' + this.digestCharCapOf(uuid) + ' 字）');
      return undefined;
    }
    return sub.result;
  }

  /**
   * 摘要字数护栏上限（cr-1754；cr-1932 起公开——拒收文案归 session-digest 载体行，
   * 上限值归本行预算〔模型窗口派生〕）：超限 digest 视同缺席（无新总结压缩，回放头
   * 沿用上一代）——接受一份超限 digest 比没有更糟（每轮都为它付 token）。
   * 现场（news~news 12-10）：单代 23.6 万字 ≈ 15 万 token，单独超过自会话硬上限。
   */
  digestCharCapOf(uuid: string): number {
    return this.budgetsFor(uuid).maxDigestChars;
  }

  /**
   * 跨壳代回捞（cr-1527）：上一代壳的整理轮已跑完并 committed（run 事实在
   * 账本），但编排（等待窗 → archiveAndRebuild）随壳换代蒸发——restart_shell
   * / idle-exit / 崩溃后整理轮白跑、边界永不落（01a2346f 现场）。判据：
   * 整理轮 run（ARCHIVE_REVIEW_RUN_PREFIX）**已收束**且收束时刻晚于最新压缩代 endTs
   * = 该 digest 尚未被任何一代归档消费（已消费的 digest 其 run 必在上一代
   * compaction 之前收束）。多取按收束序取最后一次（末次为终态）。未收束的
   * 整理轮不取——它可能正被本壳在途编排等待（pending 去重已挡住重入）。
   * cr-1883 后续内容守卫：digest 只覆盖到该整理轮收束为止——其后会话又有真实
   * run（用户续聊 / 定时轮 / 失败 run）的旧 digest 不回捞（回捞 = 以过时总结
   * 盖掉其间内容），留给新一轮整理轮重写。续跑的整理轮已在自身收束点收尾
   *（settleReview），本面只剩「跑完但未被续跑」的余量，守卫不误伤它。
   * cr-1931：digest 来源 = run-end 行 submission（digestOf），不再扫工具名。
   */
  private staleDigestOf(uuid: string): string | undefined {
    const facts = readDomainFacts(this.sessionDir(uuid), this.agentId);
    const lastEnd = facts.compactions.at(-1)?.endTs ?? 0;
    let latestContentTs = 0;
    for (const [run, rf] of facts.runs) {
      if (isArchiveReviewResidue({ run })) continue;
      latestContentTs = Math.max(latestContentTs, rf.end?.timestamp ?? 0);
    }
    let last: string | undefined;
    let lastTs = 0;
    for (const [run, rf] of facts.runs) {
      if (!run.startsWith(ARCHIVE_REVIEW_RUN_PREFIX)) continue;
      const endTs = rf.end?.timestamp ?? 0;
      if (endTs <= lastEnd || endTs <= lastTs || endTs < latestContentTs) continue;
      const digest = this.digestOf(uuid, rf);
      if (digest !== undefined) {
        last = digest;
        lastTs = endTs;
      }
    }
    return last;
  }

  /**
   * 归档整理指令（cr-1189 V3 注入行正文——措辞按术语分层用「归档整理」
   * 「总结」；§2.6 首轮膨胀缓解：写明基于当前上下文与既有总结整理，不必
   * 逐条回读）。会话键显式给出（Agent 无从推导键词法）。
   * cr-1190 续修：删「整理工作文件」（TODO.md/DONE.md/note/）条目——主线
   * ac-archive 时代遗物：TODO 归 todo 工具、知识库归 memory 行，归档轮插手
   * = 双事实源 + 每轮固定 2-3 步开销（DONE.md 实测滚至 268KB 无出清机制）。
   * cr-1637：内容引导换轴——删篇幅建议值（「建议 N token 内」会让模型为压
   * 篇幅丢弃可复现的操作细节），新增专条引导以行动轨迹为主线、尽可能完整
   * 保留其中正确的部分（做了什么 / 怎么做 / 结果如何确认）；既有总结里仍
   * 有效的内容带入（旧摘要行随本次归档被 shadow——foldDigestOf 只认最新
   * 未 shadow 行，不带入即丢）。
   * cr-1701：「尽可能完整保留 + 既有总结仍有效的内容带入」被读成只增不减
   * ——旧总结原样搬运、逐份叠加（news~news 237 代滚至 9.5 万 token，超过
   * 自会话桶阈值；模型为提交超长全文自建脚本分片）。换轴为交接快照：重写
   * 而非续写、按「之后是否还需要」取舍、篇幅与未完成的工作量相称；未收口
   * 的工作仍写到可照着接续的粒度（cr-1637 的目标不变），已收口的压成结论。
   * 分节清单借自 DeepSeek Harness 压缩提示词的 checkpoint 结构（状态快照
   * 而非叙事）；不采纳其「空节写 (none)」「仅输出英文」——空节省略。
   */
  private reviewPrompt(uuid: string): string {
    const self = uuid === this.agentId + '~' + this.agentId;
    // 对话方称呼（cr-1192 续修）：对桶键取对端 agent；single 会话键 = uuid
    // 形（无 ~、不含 agentId）——split('~') 单元素命中自身，此前把整段
    // uuid 当「对方」嵌进文案（现场：你与「01a1fe79-…」的会话）。single
    // 的对话方恒为用户，直呼「用户」。
    const s = parseKey(uuid);
    const other = s.shape === 'pair' ? (s.left !== this.agentId ? s.left : s.right !== this.agentId ? s.right : '用户') : '用户';
    const scope = self
      ? '自上次总结以来的全部运行日志（不只最近一轮——包括更早的机制触发记录与推送结论）'
      : '自上次总结以来的整段会话（不只最近一轮——包括更早的多轮对话）';
    // 确认面与必记条目随会话形态分流：自会话无对话方，正确性只能由验证与
    // 执行结果坐实；对桶会话另有对方的确认或纠正、用户的要求与偏好。
    const confirm = self ? '验证通过、执行结果等事实' : '跑通的验证、对方的确认或纠正';
    const extras = self
      ? '关键事件、推送结论、失败情况、待跟进事项及其当前进度'
      : '关键决策及其理由、用户的明确要求与偏好、待办事项及其当前进度';
    const head = self
      ? '[归档整理] 你的自会话运行日志（会话键 ' + uuid + '）需要滚动整理，早期机制触发记录即将移出会话流。请完成以下整理：'
      : '[归档整理] 你与「' + other + '」的会话（会话键 ' + uuid + '）已达到归档阈值，早期消息即将移出会话流。请在归档前完成以下整理：';
    return [
      head,
      '1. 【提交会话总结】基于当前上下文与既有总结整理（不必逐条回读），把' + scope + '写成一份总结，调用 session_digest 工具提交——text 参数即总结全文，这是唯一提交面（不写文件、不必贴在回复正文）。覆盖范围是这其间的全部待归档内容——不要只总结最近一次运行或最近几条消息。',
      // cr-1942：载体声明住请求行（history 内本轮入站指令）而非 system——冻结前缀不动，契约轮吃完整 KV cache。
      // cr-1982：载体恒可见进基线面（cr-1951 的延迟面分支随之退役）——按模型看见的面分两形态指路：
      // session_digest 直接在列表 / 程序化 SDK 桥（SDK 索引含它）。
      '调用方式：session_digest({ text })（工具列表里直接可见）；程序化模式 → run_code 内 tools.session_digest({ text })——都不必先 help 查询；参数校验失败时错误自带用法全文。',
      '2. 【总结是交接快照】早期消息移出后，这份总结是你接续工作的唯一依据。它的价值在于让之后的你够用，不在于记了多少——请如实依据前面会话中实际发生的内容，按「之后是否还需要」取舍：',
      '- 尚未收口的工作写到可照着接续的粒度：做到了哪一步、关键改动（改了哪些文件、用了什么命令或方案）、结果如何得到确认（' + confirm + '）、还差什么。',
      '- 仍然生效的要求与决定：' + extras + '；用户的纠正与要紧的要求照原意记，措辞关键处保留原话。',
      '- 没走通的路与被否决的做法各用一句话记教训（防止重走），不展开过程；已不再适用的旧教训删掉。',
      '- 已经收口、不再影响后续的工作只留一行结论（做了什么、结果在哪）——细节去文件与记录里读，不要复述；重复的例行事务只留异常、变化与教训，正常轮次并成一句。',
      '3. 【重写，不是续写】新总结整体取代既有总结：以既有总结与此后的内容为素材重新写一份，不原样搬运旧总结、不在旧总结末尾追加——同一件事只保留最新状态，旧总结里已经完成、被取代或不再相关的内容就此丢掉。篇幅与未完成的工作量相称，不与历史长度相称：例行运行越久，总结不应越长。文件路径、命令、报错原文、标识符、数值照原样写准；不要写本次整理动作本身（怎么整理、怎么提交）。',
      '4. 【组织方式】按「进行中的工作 / 待办与下一步（含紧接着要做的一件事）/ 要求与决定 / 教训 / 已收口事项 / 背景事实（接续需要的环境、口径、他方状态）」分节，没有内容的节省略，节内自由展开。',
      'context 注入行（记忆快照/技能注入等）是机制材料，不属于会话事实，无需纳入总结。',
      '这是机制任务：不要发起对话、不要等待回复；提交总结后简短确认即可，系统会自动归档。',
    ].join('\n');
  }

  /**
   * 归档重建：读账本 → splitForArchive 分割（ac-archive-core）→ 落语义
   * 边界（v2：compaction 事件）→ ctx.ledger.compactFor（分段 + 重写 +
   * 概要滚动）。概要缺省（整理失败/降级）= 概要不动。返回归档条数
   *（逻辑 shadow 域行数——未回收路径行留主日志但回放已排除；cr-1188
   * 完成广播载荷）。
   * cr-974 v2（§2.3 压缩事件化 + S5 物理回收）：分割在富化行（伪段行
   * 承载步级体积）上计量；shadowed 前缀 = 原 rows 中 seq ≤ boundary 的
   * 全部行（相位/收束行随迁——append-only 真序整体搬移），整段单流 gzip
   * 落 archive/history_N.jsonl.gz（Node 24.18 无 zstdSync，回落 gzip 如实
   * 命名）；主日志保留 = header + compaction 事件（经 B1 窗口 late-merge
   * 自然留存——audit 面永在）+ 尾部行。v1 会话走原 compact 流程不动。物理回收集排除
   * 轨迹仍靠主日志重建的 run（在飞 / 跨边界，cr-1982——见 recycleRows）。
   */
  async archiveAndRebuild(uuid: string, requestedAt: number, summary?: { text: string; requestId: string }): Promise<number> {
    const ledger = this.ctx.ledger;
    const dir = this.sessionDir(uuid);
    const { header, rows } = readLedger(dir);
    if (rows.length === 0) return 0;
    const budgets = this.budgetsFor(uuid);
    // cr-1234：anchor 双锚验证——锚 seq 在行面命中但 messageId 不符 = seq
    // 空间重叠（物理重写后 writer 从三文件种子重编号，旧锚 seq 撞上无关
    // 新行；现场 admin~user：11-17 锚 seq=1323 命中 11-22 新行，dedup 每轮
    // 锚死 → 各代 archive 集只有增量 < 回收闸 → 物理回收永不开启，
    // ledger-bytes 兜底每 run 重触发压缩循环）。重叠 = 视为无锚（物理搬走
    // 的行按构造不在主日志——seq 不命中才是健康态）。
    const anchor = ledger.archiveAnchorOf(uuid);
    const anchorSeqHit = anchor !== null && anchor.seq !== undefined
      ? rows.find((r) => r.seq === anchor.seq)
      : undefined;
    const lastArchived = anchor !== null && anchor.seq !== undefined
      && (anchorSeqHit === undefined || anchorSeqHit.message_id === anchor.messageId)
      ? { seq: anchor.seq, message_id: anchor.messageId, role: '', content: '' }
      : null;
    // 版本判据 = 行面而非头行（cr-1190 续修：v1 头行会话后续追加 v2 判别行合法
    // ——writer.ts「头行永不重写」。按头行分流会让 v1 分支拿到 90% content 空的
    // v2 事件行：content-only 截断把全表当零成本尾部吃尽 → archive 恒空、边界
    // 恒不落（user~writer 实锤：734 行 662 空 content，整理轮跑了两次零归档）。
    // 行面出现任一 v2 判别行（type/seq）即走 v2 语义——与 events-v2 归一化
    // 「按行判别」同源；纯 v1 行（无 type 无 seq）才留 v1 分支。
    const hasV2Rows = rows.some((r) => r.type !== undefined || r.seq !== undefined);
    if ((header?.version ?? 1) >= 2 || hasV2Rows) {
      // 富化行（估算/水位计量面）——分割边界取回原 rows 的 seq 锚。
      // cr-1206：伪行按 run 事实的**时间序位置**插入（不是尾部追加）——
      // 尾部追加会让 keep 预算被伪行整块吃尽：最近的真实会话行全部进归档段，
      // 而伪行本身不可持久（物理回收后由 run 事实重建，事实已随段搬走）→
      // 回放只剩旧摘要、整段历史蒸发（news~news 实测：keep 63 行全伪行，
      // 回收后回放 1 条 1390 字旧摘要）。时间序下 keep 保留的是真实尾行，
      // 其 run 事实随之留在主日志，伪行可在回放时自然重建。
      // 锚两维（缺一不可）：v2 run 有 seq → 按 seq 定位；v1 journal 派生的
      // run 无 seq（journal-step 多数不带 seq）→ 只有时刻。只用 seq 锚会让
      // 这批伪行全部落到「尾部兜底」，正是上一版的病灶（带 journal 的实测
      // 复现：keep 被吃光、boundary 吃到全表、回放只剩摘要）。
      const facts = readDomainFacts(dir, this.agentId);
      // cr-1702 整理轮残留判别（归档整理请求行 + 整理轮自身的行/伪行——词汇
      // 单源 ac-ledger-core isArchiveReviewResidue）
      const isReviewResidue = (r: { source?: unknown; run?: unknown }): boolean =>
        isArchiveReviewResidue({ source: r.source, run: r.run });
      const pseudoByRun = new Map<string, LedgerRow>();
      const seqKeyByRun = new Map<string, number>();
      const tsKeyByRun = new Map<string, number>();
      const headKeyByRun: string[] = [];
      // seq 空间会随物理重写重置（journal 里的老代 run 带着旧 seq）——只有
      // 能在当前行面命中的 seq 才是可用锚，否则退回时刻维（news~news 实测：
      // 327 个 run 的旧 seq 全部命中不了，退化成「尾部兜底」→ keep 被 63 个
      // 伪行吃光，与修前同款事故）。
      const rowSeqSet = new Set<number>();
      for (const r of rows) if (typeof r.seq === 'number') rowSeqSet.add(r.seq);
      for (const [run, rf] of facts.runs) {
        const steps = foldStepsOf(rf, facts.subcallArchive.filter((s) => s.run === run))?.steps ?? [];
        if (steps.length === 0) continue;
        pseudoByRun.set(run, { role: 'agent', content: '', agent_id: this.agentId, run, steps, message_id: 'v2-' + run, timestamp: 0 } as LedgerRow);
        let lastSeq = 0;
        let lastTs = 0;
        for (const ev of rf.events) {
          if (ev.seq !== undefined && ev.seq > lastSeq) lastSeq = ev.seq;
          if (ev.timestamp !== undefined && ev.timestamp > lastTs) lastTs = ev.timestamp;
        }
        for (const s of steps) {
          if (typeof s.ts === 'number' && s.ts > lastTs) lastTs = s.ts;
        }
        if (lastSeq > 0 && rowSeqSet.has(lastSeq)) seqKeyByRun.set(run, lastSeq);
        else if (lastTs > 0) tsKeyByRun.set(run, lastTs);
        // 无锚（journal 老代 run：相位事件与步都不带时刻，旧代 seq 也命中不了
        // 当前行面）→ 视为最旧：当前行面每行都有 seq/timestamp，无锚只可能是上一个
        // 生成代遗留在 journal 的材料。
        else headKeyByRun.push(run);
      }
      // seq 锚（v2 run）：紧跟其末事实行之后
      const afterSeq = new Map<number, string[]>();
      for (const [run, seq] of seqKeyByRun) {
        const bucket = afterSeq.get(seq);
        if (bucket !== undefined) bucket.push(run);
        else afterSeq.set(seq, [run]);
      }
      // 时刻锚（v1 run）：插到「首个时刻更晚的行」之前（无更晚行 = 表尾）
      const rowTs = rows.map((r) => rowTsOf(r));
      const beforeIndex = new Map<number, Array<{ run: string; ts: number }>>();
      for (const [run, ts] of tsKeyByRun) {
        let idx = rows.length;
        for (let i = 0; i < rows.length; i++) {
          const t = rowTs[i];
          if (t !== undefined && t > ts) { idx = i; break; }
        }
        const bucket = beforeIndex.get(idx);
        if (bucket !== undefined) bucket.push({ run, ts });
        else beforeIndex.set(idx, [{ run, ts }]);
      }
      if (headKeyByRun.length > 0) {
        const bucket = beforeIndex.get(0) ?? [];
        for (const run of headKeyByRun) bucket.push({ run, ts: Number.NEGATIVE_INFINITY });
        beforeIndex.set(0, bucket);
      }
      for (const bucket of beforeIndex.values()) bucket.sort((a, b) => a.ts - b.ts);
      const enriched: LedgerRow[] = [];
      const emitted = new Set<string>();
      const emitPseudo = (run: string): void => {
        if (emitted.has(run)) return;
        const pseudoRow = pseudoByRun.get(run);
        if (pseudoRow === undefined) return;
        enriched.push(pseudoRow);
        emitted.add(run);
      };
      for (let i = 0; i < rows.length; i++) {
        for (const item of beforeIndex.get(i) ?? []) emitPseudo(item.run);
        const r = rows[i]!;
        enriched.push(r);
        if (typeof r.seq !== 'number') continue;
        for (const run of afterSeq.get(r.seq) ?? []) emitPseudo(run);
      }
      for (const item of beforeIndex.get(rows.length) ?? []) emitPseudo(item.run);
      // viewer 必传（cr-1190 续修 2）：缺省 content-only 会让伪行（content=''
      // 轨迹全在 steps）est=0——truncateTail 零成本吃完全表 → archive 恒空、
      // boundary=0（user~writer 实锤：伪行真实体积 32.5 万 token 全漏计）。
      // 传 viewer 后尾部预算按回放口径（轨迹展开）计量，与 estimateOf 同源。
      // cr-1702：整理轮残留（请求行 + 整理轮自身的行与伪行）不进分割——保留
      // 尾部的预算留给真实的近期对话。残留按时间序在 enriched 末尾（整理轮
      // 是边界前最后一个 run），倒取预算时先被吃掉（自会话桶 keep 窗口 5400
      // token，残留 = 总结全文 + 指令 ≈ 4 千）：真正的近期对话被挤出保留尾部，
      // 而残留 seq 大于边界、压缩后仍占活跃上下文。残留不进归档集也不进
      // 保留集——逻辑出清与物理回收走 rowShadowedBy 的 residue 规则（按时刻
      // 随本代压缩，见下方 recycleRows），不推高 boundary（推高 = 连带
      // shadow 掉预算内的真实尾行）。
      const tailRows = enriched.filter((r) => !isReviewResidue(r));
      let split = splitForArchive<LedgerRow>(tailRows, budgets, lastArchived, { viewer: this.agentId });
      // 兜底闸（cr-1206）：keep 里没有一条真实行 = 尾部被伪行占满。伪行不可
      // 持久（物理回收后只能由 run 事实重建，而事实随行进段）→ 这样的 keep
      // 落盘即空，回放只剩旧摘要。此时改按真实行重算尾部：伪行一律进归档集
      //（它们本就不落盘；对应 run 若在保留集内，回放时自然重建）。
      const pseudoSet = new Set<unknown>(pseudoByRun.values());
      const keepBudget = keepBudgetOf(budgets);
      if (!split.keep.some((r) => !pseudoSet.has(r))) {
        // 只保留最近的少量真实行（不是按预算重算）：真实 v2 事件行的
        // content 多为空，其体积全在伪行上，单按行计量会一路吃回上百行。
        const keepReal = rows.filter((r) => !isReviewResidue(r)).slice(-20);
        const keepSet = new Set<unknown>(keepReal);
        split = {
          archive: tailRows.filter((r) => !keepSet.has(r)),
          keep: keepReal,
          cutoff: split.cutoff,
          truncStart: split.truncStart,
        };
      }
      // cr-1155 归档对齐口径修正：split 切片是 enriched 数组的引用切片——
      // 用引用集对齐（位置语义）替代 seq 集匹配，无 seq 的 v1 存量行按其
      // 文件位置自然进归档集/保留集，不再被 (seq ?? Infinity) 永久钉在主日志
      // （僵尸行：穿越任意多次 compaction 不离场——ac-memory 锚曾因 v1 行
      // 永踞 recordsFor 投影尾部而 S 冻结、每 run 重注）。
      const archivedSet = new Set<unknown>(split.archive);
      // compaction 事件行（及其 run-end）永留主日志（§2.3 可审计可重建——
      // 逻辑 shadow 的 durable 事实源；请求行/机制信行照常随代出清）。
      // archive-summary 行（cr-1189 原口径同 compaction 事件永留——「foldDigestOf
      // 读主日志 contexts，物理搬走 = 回放头蒸发」）cr-1755 起只留最新一代：
      // 被本代边界 shadow 的旧代摘要随代物理归档——foldDigestOf 只认未 shadow
      // 行，旧代行在不在主日志回放都一样；news~news 现场 354 代摘要行占主日志
      // 98.6%（15MB）、每天净增 0.5MB 且物理回收永不触碰。判据与 foldDigestOf
      // 同源（rowShadowedBy）：最新摘要行落在本代事件之后（seq/timestamp 均晚于
      // 边界）恒不被 shadow → 留主日志作回放头；边界计算面（archivedOriginal）
      // 仍排除摘要行——cr-1190 续修 3 的「boundary 盖过摘要行 = 自 shadow」不变。
      // cr-1192 同源补充：单事件形态（cr-1160 起现行写法）type='compaction'
      // 不被 'compaction/' 前缀匹配——旧谓词只认三连形态（compaction/start|summary|end），
      // 致单事件行可能被计入 archivedOriginal（推高 boundary → 无提交代时
      // 盖过上一代摘要行 = 回放头蒸发）或随归档段搬离主日志（边界事实丢失，
      // fold.compactions 少代）。机制行谓词按词汇全族收口。
      const compactionRuns = new Set(rows
        .filter((r) => {
          const t = String((r as { type?: unknown }).type ?? '');
          return t === 'compaction' || t.startsWith('compaction/');
        })
        .map((r) => (r as { run?: unknown }).run));
      const isSummaryRow = (r: LedgerRow): boolean => (r as { source?: unknown }).source === ARCHIVE_SUMMARY_SOURCE;
      const isCompactionRow = (r: LedgerRow): boolean => {
        const t = String((r as { type?: unknown }).type ?? '');
        return t === 'compaction' || t.startsWith('compaction/') || (t === 'run-end' && compactionRuns.has((r as { run?: unknown }).run));
      };
      const archivedOriginal = rows.filter((r) => archivedSet.has(r) && !isCompactionRow(r) && !isSummaryRow(r));
      const baselineSeq = rows.reduce((m, r: LedgerRow) => Math.max(m, r.seq ?? 0), 0);
      // boundary 从 archivedOriginal（真行、机制行已排除）取 max——不从
      // split.archive 取（cr-1190 续修 3）：split 集含伪行与刚落账的摘要行
      //（伪行尾部追加使摘要行位置落进归档段），boundary 盖过摘要行 = 自
      // shadow、回放头蒸发。排除后 boundary ≤ 摘要行 seq-1，天然不 shadow。
      // cr-1192 小会话兜底（调序版）：估算 < 尾部保留预算（keep 覆盖全表）时
      // archivedOriginal 为空 → V2 残留语义给 boundary=0 = 零 shadow，V3 下
      // 事件已落即逻辑生效，宣称归档却不出清（现场 01a1fe79 两代 boundary=0，
      // 回放全量且请求行/摘要行逐代堆积）。修：有新摘要时 boundary = 事件前
      // 全表 max seq（baselineSeq）——摘要即将落于事件之后（新代首行），全部
      // 旧内容（含请求行、旧代摘要行、整理轮轨迹）出清；无摘要可锚（无提交
      // 退化）保持 archivedMaxSeq 只滚事件——强行出清会丢记忆。分界线语义：
      // 锚自身位置（事件行落点前的末行），不回读事件之后的行。
      const archivedMaxSeq = archivedOriginal.reduce((m: number, r: LedgerRow) => Math.max(m, r.seq ?? 0), 0);
      // cr-1234：boundary 地板 = 压缩代事件（facts.compactions 末代），不从
      // lastArchived（anchor）。V3 下 compaction 事件本就永踞主日志（audit 面
      // 永在），它是逻辑 shadow 的 durable 事实源；anchor 只是物理段尾的去重
      // 锚，两口径解耦——anchor 撞 seq 重叠（视为无锚）或无雨量轮（
      // archivedMaxSeq 塌 0）时，事件地板保证 boundary 单调不回退。
      // cr-2006：边界对齐步末——split 是行级切点，落在步中间（tool-call 已过界、result
      // 未过）会把 archived 集的前半行变成「宣称出清却整步仍在回放」（回放按步判不拆
      // tool 对），物理回收再搬走半个步 = 事实面拆对。退到该步首行之前；在飞 run 末步
      // 视为无上界（result 尚未落账）。对齐后退出的行仍在 archivedOriginal 里——出清计数
      // 按对齐后边界重算（回执 / stats 不虚报）；回收集按边界谓词取，天然一致。
      const boundary = snapBoundaryToStep(Math.max(
        facts.compactions.at(-1)?.boundarySeq ?? 0,
        archivedMaxSeq,
        summary !== undefined && archivedOriginal.length === 0 ? baselineSeq : 0,
      ), facts);
      const archivedCount = archivedOriginal.filter((r) => typeof r.seq !== 'number' || r.seq <= boundary).length;
      // 语义边界先 durable（cr-1160 P1 单事件 + cr-1189 V3：**不携带 summary
      // 字段**——摘要全文住 archive-summary 注入行，单一事实源；无新总结压缩
      // 时摘要行缺席、回放头沿用上一代。stats 随行审计面。摘要滚动即使零移出
      // 也落事件——边界即刻生效）
      // cr-1887：本代无新摘要时回放头沿用上一代——上一代摘要行落在本代边界之前，
      // 事件一落即被 shadow（foldDigestOf 只认未 shadow 行）。事件落账**前**取当前
      // 回放头，事件后原样重落到新代首行（与「新一代摘要行接替」同形；旧行按
      // cr-1755 随代归档、新行留主日志）。
      const carried = summary === undefined ? foldDigestOf(foldSession(this.dataRoot, uuid, [dir])) : null;
      await ledger.compactionFor(uuid, requestedAt + COMPACTION_RUN_INFIX + uuid, {
        shadowedSeq: boundary,
        // cr-1245 B5 主张口径：estimatedTokens 落**活跃估算**（activeOnly——
        // 与阈值/doctor 对拍同口径；本代事件即将生效，此刻 activeOnly 值 ≈
        // 事件后活跃集。此前落全量值与 doctor 重算口径错位，cr-1229 化石对拍
        // 即因此炸 error）。
        stats: { shadowedRows: archivedCount, estimatedTokens: this.estimateOf(uuid, { activeOnly: true }) },
      });
      // cr-1192 调序：compaction 事件先落（分界线就位），摘要行随后落账——
      // 新代首行，seq 天然 > boundary（时刻维双保险：timestamp > endTs 恒 kept），
      // 分界线不再回读摘要行位置。
      if (summary !== undefined) {
        await ledger.deliverRow(uuid, [this.agentId], 'user', {
          role: 'context',
          source: ARCHIVE_SUMMARY_SOURCE,
          content: summary.text,
          label: '归档总结',
          agent_id: this.agentId,
          requestId: summary.requestId,
          uuid,
        });
      } else if (carried !== null) {
        await ledger.deliverRow(uuid, [this.agentId], 'user', {
          role: 'context',
          source: ARCHIVE_SUMMARY_SOURCE,
          content: carried,
          label: '归档总结',
          agent_id: this.agentId,
          requestId: requestedAt + '-summary-carry',
          uuid,
        });
      }

      // cr-1160 物理解耦：逻辑压缩（事件）与物理回收（重写）分离——影子估算
      // 超回收阈（shadowed tokens > keep 水位 × 2）才搬尸骸；未超 = shadowed
      // 行留主日志（回放已滤，不占上下文），下次触发再评估。
      const budgetsNow = this.budgetsFor(uuid);
      // cr-1229：阴影体量必须按**归档集全量**（含轨迹伪行）计量。原实现只加
      // archivedOriginal（真行）逐行体积——v2 事件行的 content 多为空，体积
      // 全在伪行 steps 上，于是系统性低估：admin~admin 实测真行合计 23,210
      // vs 闸 24,000（差 790 就永远搬不动），而含伪行的真实阴影量 887,541
      // ——低估 38 倍。后果不只是「不回收」：字节恒超 ledger-bytes 阈值 ⇒
      // 每 run 收束都重新触发一次完整归档编排（整理轮 LLM run + 落事件），
      // 越归档越臃肿。与 cr-1214 是同一族的第三处（估算漏轨迹）。
      // cr-1234：闸门与搬移集按**主日志存量**计量，不按本次 split.archive
      // 雨量。按次的死锁（admin~user 现场）：anchor 撞 seq 重叠后 dedup
      // cutoff 每轮锚死，各代 archive 集只有增量（38K token < 60K 闸），而历次
      // shadow 的 1167 行（3.6MB/94% 字节）永踞主日志——闸门按次恒不过、滞留
      // 按轮累积，两口径错位让物理回收在多代会话上永不发生，ledger-bytes
      // 兜底随之每 run 重触发压缩循环。存量口径单调收敛：物理重写搬走即
      // 归零。闸门 = 全量估算 − 活跃估算（token 存量，含伪行轨迹体积——cr-1229
      // 口径；messages.jsonl 字节看不到 journal 载轨迹，字节口径会重蹈低估）。
      // 重读 facts：recycle 判定需要刚落的本代事件（内存 facts 是事件前
      // 快照——首代压缩时 compactions 为空，旧代叠加语义也被新代边界覆盖）。
      // 位置维 beforeEvent=true：rows 本就是本代事件前的行面快照，无 seq 无
      // 无数字 timestamp 的 v1 行按位置属压缩前代（cr-1155 僵尸行出清口径）。
      const factsNow = readDomainFacts(dir, this.agentId);
      // cr-1234 完全体：回收集与保留集都从**事件后重读行面**计算——快照 rows
      // 早于本代 compaction 事件落账，快照后新行（事件行/摘要行/并发消息）的
      // 保留若押在 writer.compact 的 late-merge（seq > baselineSeq）上，seq
      // 空间重叠现场（重写后 writer 从种子重编号，事件行 seq 可能 ≤ 快照 max）
      // 事件行会被物理重写吞掉 → fold.compactions 丢代 → 下一代回放头蒸发。
      // 重读面含事件行：timestamp > 本代 endTs 时刻放行天然进 keep；位置维（无 seq
      // 无数字 timestamp 的 v1 行）以本代事件行位置为界。
      const rowsNow = readLedger(dir).rows;
      const genRun = requestedAt + COMPACTION_RUN_INFIX + uuid;
      const eventIdx = rowsNow.findIndex((r) => (r as unknown as Record<string, unknown>).run === genRun && String((r as unknown as Record<string, unknown>).type ?? '') === 'compaction');
      // cr-1510：行时刻经 rowTsOf 归一（与 replayProjection 同谓词；cr-1589 起
      // 账本行恒 timestamp = epoch ms——此前 deliver 写的行只有 ISO 串，时刻放行
      // 前置曾对其形同虚设）。cr-1702：整理轮残留带 residue 标记——不占保留
      // 集却按 seq 判不中边界，不标记则永踞主日志到下一代；整理轮的行随
      // run 级判定（起步不晚于某代压缩收束）整轮进回收集，与逻辑出清同集。
      const residueRuns = new Set<string>();
      for (const [run, rf] of factsNow.runs) {
        if (isReviewResidue({ run }) && runShadowedOf(rf, run, factsNow.compactions)) residueRuns.add(run);
      }
      // cr-1982（验收 M1 并源）：轨迹仍靠主日志重建的 run，其行不进回收集——① 在飞 run（无
      // run-end 行：发起自主压缩的 run 在此刻正是）；② 已收束但末事实晚于最新边界（runShadowedOf
      // 为假：run 收束后下一次压缩边界落在其中段）。readDomainFacts 不读归档段，早期行被搬走即
      // 伪行缺步；逻辑出清照旧（行级 shadow 判定不受影响），物理回收留给该 run 整体进入压缩前代
      // 之后的下一次压缩。整理轮残留（cr-1702）不在此列——整轮随代出清是既有裁决
      const settledRuns = new Set<string>();
      for (const r of rowsNow) if ((r as { type?: unknown }).type === 'run-end' && typeof r.run === 'string') settledRuns.add(r.run);
      const liveRuns = new Set<string>();
      for (const [run, rf] of factsNow.runs) {
        if (!settledRuns.has(run) || !runShadowedOf(rf, run, factsNow.compactions)) liveRuns.add(run);
      }
      const recycleRows = rowsNow.filter((r: LedgerRow, i) => !isCompactionRow(r)
        && (residueRuns.has(String(r.run)) || (!liveRuns.has(String(r.run)) && rowShadowedBy(
          { ...(typeof r.seq === 'number' ? { seq: r.seq } : {}), ...(rowTsOf(r) !== undefined ? { timestamp: rowTsOf(r)! } : {}), residue: isReviewResidue(r) },
          factsNow.compactions.at(-1)!,
          eventIdx >= 0 && i < eventIdx,
        ))));
      const shadowedStock = this.estimateOf(uuid) - this.estimateOf(uuid, { activeOnly: true });
      if (shadowedStock <= keepBudgetOf(budgetsNow) * 2) return archivedCount; // 未超回收阈——只落事件（行已逻辑 shadow，回放排除）
      if (recycleRows.length === 0) return 0; // 零移出（尾部水位未越）——只滚摘要
      // 尾部保留 = 引用不在搬移集的行 + compaction 事件行（永留主日志——
      // 边界前的机制行不随 shadowed 前缀搬移，audit 面跨轮在场）+ 未被 shadow
      // 的最新摘要行（回放头，天然落在本代事件之后）；旧代摘要行走通用 shadow
      // 判定随代归档（cr-1755）。cr-1155：
      // 引用对齐统一口径——无 seq v1 行按位置进出，与归档集互补成全划分。
      // cr-1234：搬移集 = recycleRows（boundary 前存量）而非 archivedOriginal
      //（本次雨量）——滞留行必须随本次回收出清，否则字节闸恒超、循环不解。
      const recycleSet = new Set<unknown>(recycleRows);
      const keepRows = rowsNow.filter((r) => !recycleSet.has(r));
      const report = await ledger.compactFor(uuid, {
        archive: recycleRows,
        keep: keepRows,
        baselineSeq: baselineSeq > 0 ? baselineSeq : undefined,
        compress: true,
      });
      this.ctx.logger.info(
        '[archive] 已归档 ' + report.archived + ' 条 → ' + (report.segment ?? '') + '（压缩段；保留尾部 ' + report.kept + ' 条）',
      );
      return report.archived;
    }
    const split = splitForArchive(rows, budgets, lastArchived);
    const baselineSeq = rows.reduce((m, r: LedgerRow) => Math.max(m, r.seq ?? 0), 0);
    const report = await ledger.compactFor(uuid, {
      archive: split.archive,
      keep: split.keep,
      baselineSeq: baselineSeq > 0 ? baselineSeq : undefined,
    });
    if (report.archived > 0) {
      this.ctx.logger.info(
        '[archive] 已归档 ' + report.archived + ' 条 → ' + (report.segment ?? '') + '（保留尾部 ' + report.kept + ' 条）',
      );
    }
    return report.archived;
  }

}

/** archive 行工厂（boot rowAssemblers 装配——行集含 archive 才挂） */
export function makeArchiveRow(options: ArchiveRowOptions): Plugin {
  return {
    name: 'shell-archive-row',
    // tools 硬依赖（cr-1189）：session_digest 随行注册——构造器访问
    // ctx.tools，无 inject 声明的属性访问直接 throw（cr-639 同款教训）
    inject: ['ledger', 'tools'],
    apply(ctx: Context) {
      ctx.plugin(class extends ArchiveShellService {
        constructor(c: Context) { super(c, options); }
      });
    },
  } satisfies Plugin;
}
