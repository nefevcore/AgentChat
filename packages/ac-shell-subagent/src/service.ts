// ============================================================
// service.ts —— 子 Agent 服务（cr-1379 方案乙：短任务 = 父壳内 uuid 会话 + 一次 run）
//
// subagent = 本壳内的任务会话（cr-1396 E2 铸子路径退役后单形态）：
//   · spawn = 配置快照落 sessions/<uuid>/session.json + 委派域账本开卷
//     + conv.deliver 投本壳（per-门：与父的 1v1 会话互不阻塞）；
//   · send/await/stop/answer 全走 conversation 服务面（同壳同进程）；
//   · 存量铸子（E2 前的 sub- 词形 children 域）只读：list / 读历史 / delete 归档。
// cr-1970 2026-12-23 通用任务账第一步：派活可挂票（spawn_subagent ticket:'new'|<id>）——票表
// 住 ./tickets.ts（ac-ticket-core TicketTable + 一票一文件），本文件接四面：工具面增量
//（spawn 铸票 / 续票、subagents 查票、stop_subagent 整票取消）、run 帧 → 账（run-started 绑 /
// after-run 结算）、登记型 submit 中途写票（tool/after-execute）+ lead 会话 digest 通知、
// lead 会话在飞票 <active_tickets> 注入（before-run 水位锚）。lineage：parent 自动取 call.meta.ticketId。
// 验收跟进（同 CR）：挂票子的完成通知归一到票——写票时按 (conversationId, runId) 记账，after-run 见记账
// 即投「收束态」（不带终稿）；conversation 行 notifyCompletion 经读面 ticketUpdateNotified 消费记账、
// 跳过带终稿的完成回执（此前双份、闲时两次拉起）。
// cr-1973 2026-12-23 第二步第一批：对账补结（reconcileTickets——boot 装表后立即 + 60s 扫子会话账本 run-end，
// 壳重启窗口丢帧的收束按账补，账面修正不投通知）、等人事实接账（durable-interaction 开 / 关 → 票 blockers，
// cr-1613 同形）、lineage 来处词 inbound → external（账面逻辑住 ./tickets.ts）。
// cr-1974 2026-12-23 残余收口：等人超时出账（expireWaitingTickets——与对账补结同拍扫票面 blockers 指向的交互，
// durable-interaction 仍 pending 且超 TTL → close('timeout')，closed 事件经既有订阅出账；TTL =
// settings.subagent.ticketWaitingTimeoutMs，null / 0 = 不超时）；代答 answerOp 如实回 store 判定（closed 的提问
// 代答落空不再报 answered）。
// cr-1976 2026-12-24 第二批 B：TicketStore.onChange → emit tasks/updated（壳 boot 旁带成 event 帧；宿主读面
// tasks/list | tasks/get 盘直读为权威——帧只决定前端何时重拉）。
// cr-1978 2026-12-24 第二批 A：等人沿链可见（<active_tickets> 子票「↑ 票」/「下游等人 N」尾注，subagents({ticket}) 加
// lineage）、等人对账 reconcileTicketInteractions（durable-interaction 行 list({state:'pending', key}) 对账，账面逻辑住
// ./tickets.ts）、停滞判定 sweepStalls（inbox / isRunActive 读面按拍注入 + 连续两拍表 stallSeen + 直投顶层 lead）；
// 同拍序 reconcile → interactions → expire → stall → progress-stall（boot + 60s，订阅之后）。
// cr-2002 2026-12-24 并发闸自排除：在飞 = 委派域中**子任务会话**（isInProcessTask）且 per-门活跃者——定时唤醒 / 自投信封同样把会话
// 登记进委派域（origin 'direct'），此前按 isRunActive 全数，发起会话一活跃就占一个名额（max 3 实际只能跑 2 子）；busy 回执附 holders。
// cr-2008 2026-12-24 任务数并发闸退役（cr-1963 / cr-2002 的 settings.subagent.maxConcurrent 与 spawn busy 回执撤）：限错了对象——
// 并发的真实约束是提供商 / 账号的模型并发额度，不是「派了几个子任务」；改由连接池条目 maxConcurrent 声明、LlmService 按连接
// 排队限流（超额等名额，不拒）。activeSpawns 保留给进度停滞看门狗（cr-2004）与 subagents({active}) 列在飞。
// cr-2003 2026-12-24 模型校验：spawn_subagent / define_executor 的 model 不在连接池 → ok:false 附 roster（不再铸注定失败的任务）；
// 连接最近 AUTH/QUOTA 失败、模型不在连接声明清单 → 随回执告警。
// cr-2004 2026-12-24 进度停滞看门狗（sweepProgressStalls，同拍）：在飞任务账本最近一行距今 ≥ stallNotifyMs → 直投 lead 一次事实级
// 通知（按最近步时刻去重）；subagents 列清单加 active 过滤。
// cr-2027 2026-12-26 看门狗误报根修：账本最新 run 已收束（run-end 在场）不判——空闲压缩（cr-1989，缺省 45 分钟）的归档整理 run 让已完成的
// 子会话在飞数秒，同拍看门狗拿旧 run 尾巴报「45 分钟无步进」（flow-host-obs / flow-il-order-2 现场，确定性复现）；deriveProgress 暴露 runEnded。
// ============================================================
import { widenToolsForGating } from 'ac-agents';
import { usageOf, type DispatchSettled, type RunFinish, type TicketUpdate } from 'ac-ticket-core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { listChildIds, readAgentConfig, readPluginConfigsAt, childIsArchived, ARCHIVED_FILE, writePluginConfigAt, resolveToolNames } from 'ac-agents-core';
import { isSingleSessionId, readLedger, readDomainFacts } from 'ac-ledger';
import { runDeliveryStateOf, type RunDeliveryState } from 'ac-ledger-core';
import { fitInstalledRows, type RowDescriptor } from 'ac-rowset-core';
import { effectiveToolMode, isModeToolFace } from 'ac-agents';
import { buildExecutorsBlock, executorsFingerprint } from 'ac-executor-core';
import { nearestName } from 'ac-tool-disclosure';
import { inReplay, parseNonEmptyString, readAnchorMap, writeAnchorMap } from 'ac-core-utils'; // 水位锚读写 + 回放在场判定（cr-1972：六处同构并源）
import { DELIVERY_CARRIER, filterSpawnTools, inheritSpawnTools, convInheritOf, spawnToolsOf, spawnChainDepth, subagentGuidanceText, SUBAGENT_DISPATCH_GUIDANCE, type SpawnChainLink, type SpawnToolSpec } from './inherit.ts';
import { DEFAULT_MAX_DEPTH, DEFAULT_STALL_NOTIFY_MS, DEFAULT_TICKET_WAITING_TIMEOUT_MS } from './defaults.ts';
import { briefOf, renderTaskBrief, type TaskBrief } from './brief.ts';
import { ExecutorRegistry } from './executors.ts';
import { deriveProgress, type SubagentProgress } from './progress.ts';
import { TicketStore, firstLineOf, hash16, parentOf, renderActiveTickets, spawnRequestId, stallReasonOf, ticketAnchorFile, type RunEndFact, type StallCandidate } from './tickets.ts';
import { deliver, issueConversationId, type RendezvousPaths, type Envelope } from 'ac-envelope-core';
import { splitModelRef } from 'ac-llm'; // name@model 引用拆分（cr-2003 模型校验与运行时路由同一语法单源）

import type { ToolResult } from 'ac-tools';

/**
 * 变更后投影（subagents/updated 载荷——主线 SubagentInfo list 口径对齐，
 * 前端 SubBoardEntry 消费面零改动：task/runs/createdAt/updatedAt 从子域
 * 账本统计〔首条 user 行文本 + 终稿行数 + 文件时间戳〕）。
 */
export interface SubagentChangeInfo {
  id: string;
  parentId: string;
  name: string;
  status: string;
  /** 徽章口径（前端词汇）：running | done | error | timeout | stopped | idle */
  displayStatus: string;
  task: string;
  runs: number;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
}

export interface SubagentRowOptions {
  dataRoot: string;
  /** 本壳 agent id（父） */
  agentId: string;
  catalogFile: string;
  /** 父壳活装配行集（cr-1022 批4：bootShell 装配产物注入——spawn 词面不查静态目录） */
  shellRows: RowDescriptor[];
  /** 行 id → 工具名活查询（cr-1965：spawn tools 工具名词形的父面判据 + exclude 展开源；与 conversation / 垫片行同一回调。
   *  缺席 = 无目录投影，行词原样透传、工具名词形不可判〔fail-closed 拒〕） */
  rowToolFace?: () => Record<string, string[]>;
}

/** 子记录（list 面） */
export interface SubagentEntry {
  childId: string;
  name?: string;
  status: 'starting' | 'ready' | 'exited';
  pid: number;
  busy: boolean;
  /** 已退出时的死因投影（aborted = 带任务硬退出，cr-724） */
  exit?: { code: number | null; signal: string | null; aborted: boolean };
  /** 发起会话键（cr-738：list 会话域过滤——config 物化/inbox 信封回落；缺席 = 宿主直调/早期无键） */
  originConversation?: string;
}

/**
 * 会话实例清单条目（cr-1369 B5 → cr-1969 单向）——两类同面，都是「我发起的」：
 *   · child = 本壳亲生的子 Agent（铸子路径存量）；
 *   · task  = 同壳任务（本壳内 uuid 会话）。
 */
export interface SessionInstanceEntry {
  id: string;
  kind: 'child' | 'task';
  direction: 'initiated';
  /** 子 Agent 名称（仅 kind='child'） */
  name?: string;
  /** 发起会话键（child：spawn 时的 replyConversation） */
  originSessionId?: string;
  task: string;
  /** 徽章词汇：running | done | error | timeout | stopped | idle */
  displayStatus: string;
  createdAt?: number;
  updatedAt?: number;
}

/** 终稿回执（sync/await 面）。cr-1918 提交态：submitted = 子是否经 submit 显式交付
 *  （run-end 行 submission 在场）——false 即「completed 但未提交」，产出按草稿对待；
 *  status / artifacts 随提交载荷带出（blocked = 受阻，artifacts = 产出物坐标）。
 *  cr-1945：delivery = 投递态五词（runDeliveryStateOf 单点，与账本读面 / 任务回执同源）——
 *  载体缺席（子会话无 submit 面）不再读成「未调 submit」；submitted 布尔保留为旧简写。 */
export interface SubagentReply {
  childId: string;
  text: string;
  submitted: boolean;
  delivery: RunDeliveryState;
  status?: 'completed' | 'blocked';
  artifacts?: string[];
}

/** 终稿行 + 同 run 的 run-end 行（submission + deliverable）→ 回执（盘读面单源） */
function replyOf(childId: string, text: string, end: { deliverable?: unknown; submission?: unknown } | undefined): SubagentReply {
  const sub = end?.submission as { status?: unknown; artifacts?: unknown } | undefined;
  const delivery = runDeliveryStateOf(end);
  return {
    childId,
    text,
    submitted: delivery === 'submitted' || delivery === 'blocked',
    delivery,
    ...(sub?.status === 'blocked' ? { status: 'blocked' } : {}),
    ...(Array.isArray(sub?.artifacts) ? { artifacts: sub.artifacts.filter((x): x is string => typeof x === 'string') } : {}),
  };
}

/** 工具返回值的 result 投影（四处同形）：投递态随行——未提交带引导，载体缺席如实说，调用方不猜 */
function resultOf(reply: SubagentReply): Record<string, unknown> {
  return {
    text: reply.text,
    submitted: reply.submitted,
    delivery: reply.delivery,
    ...(reply.status !== undefined ? { status: reply.status } : {}),
    ...(reply.artifacts !== undefined ? { artifacts: reply.artifacts } : {}),
    ...(reply.delivery === 'unsubmitted' ? { note: '子 Agent 收束时未调 submit（未显式提交）——以上内容未经它确认，按草稿对待；需要确认交付就 send_subagent 续问并要求完成后 submit' } : {}),
    ...(reply.delivery === 'carrier-absent' ? { note: '子 Agent 会话无提交面（它没有 submit：tools 为空的纯推理子、显式 exclude，或本 Agent 未装 submit 行）——以上内容为普通终稿，不是经 submit 确认的交付' } : {}),
  };
}

/** 子会话待答提问投影（answer 代答定位 / brief 引导载荷 / subagents/ask 事件载荷的数据面） */
interface PendingAsk {
  childId: string;
  interactionId: string;
  questions: Array<{ question: string; options: string[]; multi?: true }>;
}

/** 子状态快照（引导返回）：await 落空 / send(sync) 无回执时的引导载荷——
 *  六态 + hint 下一步，调用方据此决策而非猜测子运行状态。判据单源
 *  childBriefOf（全复用既有信号，无新状态源）。cr-1610：无 asking 态——
 *  子一提问即收束（等人不是 run 的状态），待答提问以 idle + 提问载荷表达。 */
export interface SubagentChildBrief {
  state: 'running' | 'idle' | 'exited' | 'aborted' | 'detached' | 'archived';
  /** 已收束 run 数（0 = 从未出终稿） */
  settled_runs: number;
  /** 下一步引导（据 state 生成） */
  hint: string;
  /** 待答交互 id（子已提问并收束、回答未到——answer 代答后自动唤起续跑） */
  interaction_id?: string;
  /** 待答提问载荷（与 answer 的 answers 顺序一致） */
  questions?: Array<{ question: string; options: string[]; multi?: true }>;
  /** [aborted/exited] 死因投影 */
  exit?: { code: number | null; signal: string | null; aborted: boolean };
  /** 进度统计（账本步投影现算，零额外 IO；四数同源见 progress.ts） */
  progress?: SubagentProgress;
  /** 进度可得性：false = **读不到**（无账本 / 无 run 事实 / 已归档），
   *  不是 0——调用方不得把缺席当「没动」（cr-1489） */
  progress_available: boolean;
  /** [progress_available=false] 不可得原因（人读） */
  progress_unavailable_reason?: string;
}

/** 已归档 / 旧铸子的进度不可得文案（未知 ≠ 0） */
const ARCHIVED_PROGRESS_REASON = '子 Agent 已归档——无运行面进度（未知，不是 0）';
const LEGACY_PROGRESS_REASON = '旧铸子路径产物（子壳进程已退役）——无运行面进度（未知，不是 0）';
/** 票时间线摘要截断（cr-1970）：全文走 subagents({subagent_id}) 收取，票面只留结论段 */
const UPDATE_SUMMARY_MAX = 400;
/** 票更新通知的 digest 窗口（cr-1970；ac-jobs wakeup 同值）：同票窗口内后续条目合并补投，N 条 → ≤2 次唤醒 */
const TICKET_DIGEST_WINDOW_MS = 5_000;
const TICKET_INJECT_SOURCE = 'ticket';
/** 票扫拍（cr-1973 对账补结 + cr-1974 等人超时 + cr-1978 等人对账 / 停滞判定同一拍；与 inbound 行 60s 扫同拍——帧是通知不是账本） */
const TICKET_SWEEP_MS = 60_000;
/** update 记账的 run 键（cr-1970 验收跟进 M1）：与 ticket-core runIndex 同为 (conversationId, runId) 复合键；扫旧按会话前缀 */
const RUN_KEY_SEP = '\u0000';
const ticketRunKey = (conversationId: string, runId: string): string => conversationId + RUN_KEY_SEP + runId;

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** 正整数归一（声明面 number 字段的读侧兜底）：<1 / 非数 / 非有限 → 缺省，否则 floor */
function positiveIntOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}

/** 文件 mtimeMs（缺席 = 0）——盘面判据/发起键负缓存的指纹源（cr-1772） */
function mtimeMsOf(file: string): number {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/** 存量子会话目录回落（cr-1365 B1）：子域 sessions/ 下既有目录取 mtime 最新者
 * （无目录 = 新子，返回 undefined 交铸造）。 */
function legacySessionDirOf(childDir: string): string | undefined {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(path.join(childDir, 'sessions'), { withFileTypes: true }); } catch { return undefined; }
  let best: { name: string; mtime: number } | undefined;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    let mtime = 0;
    try { mtime = fs.statSync(path.join(childDir, 'sessions', e.name)).mtimeMs; } catch { continue; }
    if (best === undefined || mtime > best.mtime) best = { name: e.name, mtime };
  }
  return best?.name;
}

export class ShellSubagentService extends Service {
  static inject = ['tools'];

  private dataRoot: string;
  private agentId: string;
  private catalogFile: string;
  private shellRows: RowDescriptor[];
  private rowToolFace: (() => Record<string, string[]>) | undefined;
  /** 同壳任务 id 集（cr-1381 B）：本 shell 生命周期内确认过的 uuid——盘面判据的
   *  快速短路面（isInProcessTask 仍以 session.json 为准，此集只为省 stat）。 */
  private inProcessTasks = new Set<string>();
  /** 盘面判据结果缓存（cr-1772）：uuid → { stamp: 快照 session.json 的 mtimeMs（缺席 0）, hit }。
   *  同壳任务判据首见固化（recordSessionOrigin）——正结果稳定；负结果只会因快照
   *  后写而翻转，mtime 变即失配重判。此前每次 listOp 对全部委派 uuid 重读
   *  sessions/<uuid>/ 全部单元文件（本机 59 任务 / 152 文件 ≈ 15ms 同步段）。 */
  private inProcessStamps = new Map<string, { stamp: number; hit: boolean }>();
  /** 当前 run 所在会话键（工具 execute 时记录——递归闸上溯用） */
  private currentConversationId: string | undefined;
  /** 执行者角色库（cr-1968）：files/<agentId>/executors/ 扫描缓存 + 原子写 + 目录锚 */
  private executors: ExecutorRegistry;
  /** Agent 自己的任务账（cr-1970）：agents/<agentId>/tickets/ 一票一文件 + boot 扫描装表 */
  private tickets: TicketStore;
  /** <active_tickets> 注入水位锚文件（cr-1970；读写经 ac-core-utils anchor-map——cr-1972 并源） */
  private ticketAnchorFile: string;
  /** 票更新通知的 digest 窗口（cr-1970；同票 5s 聚合——ac-jobs wakeup 同款裁决）：键 = ticketId */
  private ticketWindows = new Map<string, { timer: ReturnType<typeof setTimeout>; pending: Array<{ lead: string; text: string }> }>();
  /** 本 run 在票上追加过 update 的记账（cr-1970 验收跟进 M1）：键 = (conversationId, runId)，值 = ticketId。
   *  写于 tool/after-execute；loop/after-run 据此投收束态通知；conversation 行 notifyCompletion 经
   *  ticketUpdateNotified 消费即删（它晚于 after-run 发射——after-run 不能删）；没人消费的（sync 派活 /
   *  空终稿）在 conversation/run-settled（链跑已尽）按会话扫掉 */
  private ticketRunUpdates = new Map<string, string>();
  /** 本 run 已写票的 submit 族键（toolCallId 去 '#子调用' 后缀——run_code 冒泡与子调用同族只记一次，cr-1970） */
  private ticketSubmitSeen = new Set<string>();
  /** 停滞两拍确认表（cr-1978）：上一拍判为停滞候选的派活 requestId——本拍仍在候选即结算，不在即出表（条件消失）；随 fiber 释放清理 */
  private stallSeen = new Set<string>();
  /** 进度停滞已报记账（cr-2004）：任务 uuid → 已报那次停滞的最近步时刻（last_step_at）——同一停滞只报一次，步进恢复即重新武装 */
  private progressStallNotified = new Map<string, number>();

  constructor(ctx: Context, options: SubagentRowOptions) {
    super(ctx, 'subagents');
    this.dataRoot = options.dataRoot;
    this.agentId = options.agentId;
    this.catalogFile = options.catalogFile;
    this.shellRows = options.shellRows;
    this.rowToolFace = options.rowToolFace;
    this.registerTool();
    // cr-1846：同壳任务 run 起 / 收束 → subagents/updated 帧。此前只有 spawn /
    // stop / delete 发帧——任务收束后前端投影的 running 徽章滞留到下一次无关
    // 刷新（会话头 chip 的运行/终态拆分、运行跟踪面板同受影响）。会话键命中
    // 同壳任务才发（isInProcessTask 缓存判据——用户会话的 run 零开销直落）；
    // run-settled 在 runSettled 之后发射，infoOf 读到的已是收束后的账本。
    this.ctx.on('loop/run-started', (request: { conversationId?: string; runId?: string; meta?: Record<string, unknown> }) => {
      if (request.conversationId !== undefined && this.isInProcessTask(request.conversationId)) {
        this.notify(request.conversationId, 'started');
      }
      // cr-1970：票的派活绑 run（run meta.ticketId 在场才是本账的 run——与 inbound 帧分流同判据）
      const ticketId = request.meta?.ticketId;
      if (request.conversationId !== undefined && request.runId !== undefined && typeof ticketId === 'string') {
        this.tickets.onRunStarted({ conversationId: request.conversationId, runId: request.runId, ticketId, requestId: spawnRequestId(request.conversationId) });
      }
    });
    this.ctx.on('conversation/run-settled', (payload: { conversationId?: string }) => {
      if (payload.conversationId === undefined) return;
      if (this.isInProcessTask(payload.conversationId)) {
        this.notify(payload.conversationId, 'settled');
      }
      // cr-1970 验收跟进 M1：链跑已尽——该会话没人消费的 update 记账扫掉（sync 派活 / 空终稿不经 notifyCompletion）
      for (const key of this.ticketRunUpdates.keys()) {
        if (key.startsWith(payload.conversationId + RUN_KEY_SEP)) this.ticketRunUpdates.delete(key);
      }
      for (const key of this.ticketSubmitSeen) {
        if (key.startsWith(payload.conversationId + RUN_KEY_SEP)) this.ticketSubmitSeen.delete(key); // 同会话的 submit 族键随链跑清账
      }
    });
    // cr-1970：票结算走 loop/after-run（带 finish / usage——conversation/run-settled 只有三键）；
    // 索引未命中（非本账的 run）即 null，账不动
    this.ctx.on('loop/after-run', (request: { conversationId?: string; runId?: string }, result: { finish: RunFinish; usage?: unknown }) => {
      if (request.conversationId === undefined || request.runId === undefined) return;
      const settled = this.tickets.onRunSettled({ conversationId: request.conversationId, runId: request.runId, finish: result.finish, usage: usageOf(result.usage) });
      // cr-1970 验收跟进 M1：该 run 在票上追加过 update → 完成通知归一到票（收束态，不带终稿）；
      // 记账留给 conversation 行读面消费（notifyCompletion 在本帧之后才跑）
      if (this.ticketRunUpdates.has(ticketRunKey(request.conversationId, request.runId))) {
        this.noteTicketRunSettled(request.conversationId, request.runId, settled, result);
      }
    });
    // cr-1970：登记型 submit 中途写票（ac-skill load_skill 登记 / job wakeup 订阅同形）——submit 成功 ∧
    // call.meta.ticketId 在场 ∧ 本轮契约非 stop:true（机制轮一报了之的不是登记型）→ 追加时间线 + lead 通知
    this.ctx.on('tool/after-execute', (call: { conversationId?: string; runId?: string; toolCallId?: string; meta?: Record<string, unknown> }, result: { ok: boolean; submit?: { result: string; status: string; artifacts?: string[] } }) => {
      if (!result.ok || result.submit === undefined || call.conversationId === undefined) return;
      const ticketId = call.meta?.ticketId;
      if (typeof ticketId !== 'string') return;
      if ((call.meta?.deliverable as { stop?: unknown } | undefined)?.stop === true) return;
      // cr-1970 运行时探针实锤：tc-programmatic 子经 run_code 调 submit，after-execute 对子调用
      //（toolCallId '<外层>#1'）与外层（冒泡 submit 键，cr-1920）各 emit 一次 → 同一提交写票两次。
      // 按 toolCallId 族（去 '#子调用' 后缀）去重——族键按 run 分桶，run 收束清理（ticketRunUpdates 同生命周期）
      const family = typeof call.toolCallId === 'string' ? call.toolCallId.split('#')[0] : undefined;
      const dedupeKey = family !== undefined ? ticketRunKey(call.conversationId, call.runId ?? 'direct') + '#' + family : undefined;
      if (dedupeKey !== undefined && this.ticketSubmitSeen.has(dedupeKey)) return;
      if (dedupeKey !== undefined) this.ticketSubmitSeen.add(dedupeKey);
      const sub = result.submit;
      const kind = sub.status === 'blocked' ? 'blocked' : (sub.artifacts?.length ?? 0) > 0 ? 'milestone' : 'note';
      const entry = this.tickets.appendUpdate(ticketId, { from: call.conversationId, kind, summary: sub.result.slice(0, UPDATE_SUMMARY_MAX), ...(sub.artifacts !== undefined ? { artifacts: sub.artifacts } : {}) });
      if (entry === undefined) return;
      // 本 run 在票上追加过 update（宿主直调无 runId → 不记账，完成通知维持 conversation 行现状）
      if (typeof call.runId === 'string') this.ticketRunUpdates.set(ticketRunKey(call.conversationId, call.runId), ticketId);
      this.noteTicketUpdate(ticketId, entry);
    }, { description: '登记型 submit 写票（cr-1970：时间线追加 + lead 会话通知）' });
    this.ctx.effect(() => () => {
      for (const w of this.ticketWindows.values()) clearTimeout(w.timer);
      this.ticketWindows.clear();
      this.ticketRunUpdates.clear();
      this.ticketSubmitSeen.clear();
      this.stallSeen.clear();
      this.progressStallNotified.clear();
    });
    // cr-1968：执行者角色清单注入（ac-skill cr-1249 同构）——目录指纹变化才落一行 context 行，
    // 不变且回放在场不重注；无角色 / 派活工具不在面不注入。锚只答「目录变没变」，回放在场
    // 判定补「模型手里还有没有」（压缩边界 shadow 旧行而锚不动——cr-1645 同因）。
    this.executors = new ExecutorRegistry(this.dataRoot, this.agentId, () =>
      this.ctx.get('workspace', false) as { agentWorkdir(agentId: string): string } | undefined);
    // cr-1976：每次落盘后 emit tasks/updated（载荷只做触发器——票体由宿主 RPC 盘直读；boot 旁带成 event 帧）
    this.tickets = new TicketStore(this.dataRoot, this.agentId, (message) => this.ctx.logger.warn('[tickets] ' + message),
      (change) => this.ctx.emit('tasks/updated', { leadId: this.agentId, ...change }));
    this.ticketAnchorFile = ticketAnchorFile(this.dataRoot, this.agentId);
    // cr-1973 等人事实接账（cr-1613 同形——等人是会话的待办事实，不是 run 的状态）：opened 按 key（= 子会话键）
    // 归「该会话最近的派活」记 blocker；replied ∪ closed 出账（审批卡消费方答复后不 close，只认 closed 会让
    // 人批准后等人仍挂——inbound 行同裁决）。状态不是事件：不投 lead 通知（子的卡走既有 answer 代答链路）；
    // key 非本账派活会话（lead 自己的提问）账面无归属不动。
    // 订阅必须先于 boot 扫注册（cr-1974 验收 M1）：boot 扫 close 超龄提问 → emit closed 要有人听才出账；
    // 先扫后订 = 重启形态下 closed 事件落空、blocker 永久残留（下一拍起 state≠pending 被跳过，永不自愈）
    const onTicketInteraction = (phase: 'opened' | 'closed') => (record: { id: string; key?: string }) => {
      this.tickets.onInteraction(phase === 'opened' ? { phase, interactionId: record.id, key: record.key } : { phase, interactionId: record.id });
    };
    this.ctx.on('durable-interaction/opened', onTicketInteraction('opened'), { description: '等人入账（cr-1973：按子会话键归派活记 blocker）' });
    this.ctx.on('durable-interaction/replied', onTicketInteraction('closed'), { description: '等人出账（cr-1973：代答即出）' });
    this.ctx.on('durable-interaction/closed', onTicketInteraction('closed'), { description: '等人出账（cr-1973：关闭即出）' });
    // cr-1973 对账补结 + cr-1974 等人超时 + cr-1978 等人对账 / 停滞判定：boot 装表后立即扫一次（壳重启窗口丢帧的收束
    // 当场补；超龄等人当场出账；盘上 pending 而票无 blocker 当场补），其后 60s 定时扫（与 inbound 行同拍——boot 时账本
    // 尚无 run-end 的派活留在飞，下一拍再扫，不猜；停滞首拍只记账、次拍仍在候选才结算）；定时器不阻塞进程退出，随 fiber 释放清理
    this.sweepTickets();
    const sweepTimer = setInterval(() => this.sweepTickets(), TICKET_SWEEP_MS);
    sweepTimer.unref();
    this.ctx.effect(() => () => clearInterval(sweepTimer));
    this.ctx.on('loop/before-run', async (call, next) => {
      const req = call.request;
      if (req.dryRun === true || call.inject === undefined || req.agent === undefined || req.conversationId === undefined) return next();
      if (!new Set(widenToolsForGating(this.ctx, req.agent, req.conversationId, req.tools)).has('spawn_subagent')) return next();
      const list = this.executors.list().executors;
      if (list.length === 0) return next();
      const block = buildExecutorsBlock(list, this.executors.dir());
      const fp = executorsFingerprint(block); // 指纹 = 被注入物本身：正文 / 非首行描述改了不重注
      // 回放读面有同字节的 executor 注入行才算「已注入」；读面缺席 / 读失败 → true（维持锚-only 口径）
      if (this.executors.readAnchor(req.conversationId) === fp
        && await inReplay(this.ctx, req.conversationId, (rows) => rows.some((r) => r.source === 'executor' && r.content === block))) return next();
      call.inject({ role: 'user', content: block }, { injectSource: 'executor', label: '执行者角色清单' });
      this.executors.writeAnchor(req.conversationId, fp);
      return next();
    }, { description: '执行者角色清单指纹注入（cr-1968：目录变化才落 context 行）' });
    // cr-1970：lead 会话在飞票注入——有在飞票（working / recoverable）才注 <active_tickets>，块指纹
    // 变才重注（不变且回放在场不重注——与角色清单同一水位口径）；子会话不注入（子只知道自己那张票，
    // 从任务书块来）；派活工具不在面不注入（没有可操作的票面）
    this.ctx.on('loop/before-run', async (call, next) => {
      const req = call.request;
      if (req.dryRun === true || call.inject === undefined || req.agent === undefined || req.conversationId === undefined) return next();
      if (this.isInProcessTask(req.conversationId)) return next();
      if (!new Set(widenToolsForGating(this.ctx, req.agent, req.conversationId, req.tools)).has('spawn_subagent')) return next();
      const block = renderActiveTickets(this.tickets.active(), (id) => this.tickets.downstreamBlockersOf(id));
      if (block === '') return next();
      const fp = hash16(block);
      if (readAnchorMap(this.ticketAnchorFile, req.conversationId, parseNonEmptyString) === fp
        && await inReplay(this.ctx, req.conversationId, (rows) => rows.some((r) => r.source === TICKET_INJECT_SOURCE && r.content === block))) return next();
      call.inject({ role: 'user', content: block }, { injectSource: TICKET_INJECT_SOURCE, label: '在飞票' });
      writeAnchorMap(this.ticketAnchorFile, req.conversationId, fp, parseNonEmptyString);
      return next();
    }, { description: '在飞票注入（cr-1970：lead 会话有在飞票才注 <active_tickets>，块变才重注）' });
  }

  /**
   * 模型引用校验（cr-2003）：name@model / 裸模型名（splitModelRef 单源）→ llm 注册面路由（与运行时同一求值点）。
   * 不在池内 → error（此前照建任务：子 Agent 空跑到首次 LLM 调用才以 NO_PROVIDER 收场，还投一条 run 异常中止告警）；
   * 在池内但连接最近 AUTH/QUOTA 失败（不自愈类）或模型不在该连接声明清单 → warning（软信号：刚修过凭据 / 连接支持透传任意模型 id
   * 时可忽略）。llm 行缺席 = 不校验（现状）。
   */
  private checkModelRef(model: string): { error?: string; warning?: string } {
    const llm = this.ctx.get('llm', false) as
      | { resolveProvider(query: { provider?: string; model: string }): string; stats(): Array<{ name: string; models: string[]; lastError?: { kind: string; at: number; message: string } }> }
      | undefined;
    if (llm === undefined) return {};
    const ref = splitModelRef(model);
    let provider: string;
    try { provider = llm.resolveProvider(ref); } catch (err) {
      return { error: 'model "' + model + '" 不在连接池（' + (err instanceof Error ? err.message : String(err)) + '）——可用模型 list_models 列出（name@model 全形）' };
    }
    const stat = llm.stats().find((s) => s.name === provider);
    if (stat?.lastError !== undefined && (stat.lastError.kind === 'AUTH' || stat.lastError.kind === 'QUOTA')) {
      const at = new Date(stat.lastError.at).toLocaleTimeString('zh-CN', { hour12: false });
      return { warning: '连接 ' + provider + ' 最近一次失败是 ' + stat.lastError.kind + '（' + at + '）：' + stat.lastError.message
        + '——凭据 / 配额问题不会自愈，子 Agent 大概率同样失败；换连接或先修凭据' };
    }
    if (ref.provider !== undefined && stat !== undefined && !stat.models.includes(ref.model)) {
      return { warning: '连接 ' + provider + ' 的声明模型清单里没有 ' + ref.model + '（有：' + stat.models.join(', ') + '）——连接支持透传任意模型 id 时可忽略，否则子 Agent 首次调用会报 INVALID' };
    }
    return {};
  }

  /** 角色不存在的报错文案（最近名与在场清单一并给出——help 工具的模糊提示同风格） */
  private unknownExecutor(name: string): string {
    const names = this.executors.list().executors.map((e) => e.name);
    const near = nearestName(names, name);
    return '执行者角色 "' + name + '" 不存在'
      + (near !== undefined ? '（最近名：' + near + '）' : '')
      + (names.length > 0 ? '——当前角色：' + names.join('、') : '（当前无任何角色——define_executor 可创建）');
  }

  // —— 票（cr-1970 通用任务账第一步）：登记 / 查询 / 整票取消 / lead 通知 ——

  /** 票不存在的报错文案（最近名——help 工具的模糊提示同风格；本账无票时直说） */
  private unknownTicket(ref: string): string {
    const ids = this.tickets.ids();
    // 末段多义（验收跟进 L3）：按末段解析落空不是因为不存在——列出命中让调用方给全 id
    const hits = this.tickets.suffixHits(ref);
    if (hits.length > 1) return '末段 ' + ref + ' 匹配多张票：' + [...hits].sort().join('、') + '——给全 id';
    const near = nearestName(ids, ref);
    return '票不存在：' + ref
      + (near !== undefined ? '（最近名：' + near + '；票 id 可按末段唯一匹配）' : '')
      + (ids.length === 0 ? '（当前本 Agent 无任何票——spawn_subagent({ticket:"new"}) 可铸新票）' : '——subagents({ticket}) 可查的票以 spawn_subagent 返回的 ticketId 为准');
  }

  /** 工具面票参数归一：非字符串 / 空白 → 缺席（direct，不入账） */
  private ticketArg(raw: unknown): string | undefined {
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
  }

  /** spawn_subagent 票参数前置校验（校验错形态、零副作用）：铸新缺判定摘要 / 续票不存在 / 续票已撤回 */
  private ticketSpawnError(ticket: string, brief: TaskBrief | undefined, task: string): string | undefined {
    if (ticket === 'new') {
      return (brief?.objective ?? firstLineOf(task)).trim() === '' ? '铸新票缺判定摘要：给 brief.objective（目标）或非空 task（取首行）' : undefined;
    }
    const existing = this.tickets.resolve(ticket);
    if (existing === undefined) return this.unknownTicket(ticket);
    if (existing.status === 'cancelled') return '票已撤回，不可续投：' + existing.ticketId + '（stop_subagent 取消的票是终态——要继续请 spawn_subagent({ticket:"new"}) 铸新票）';
    return undefined;
  }

  /**
   * 派活入账（cr-1970）：'new' 铸新票（decision = brief.objective ?? task 首行；parent 自动取调用方 run meta
   * 的 ticketId——本账的票 → agent〔子开孙〕，否则 → external〔上游票不在本账〕）；已有 id 续票追加派活
   *（同轮扇出 / 开新轮由账判）。requestId = 'spawn-<uuid>'。账坏（主键重复等）→ 告警不入账照投。
   */
  private registerSpawnTicket(input: { ticket?: string; lineage?: string; brief?: TaskBrief; task: string }, uuid: string, delivery: string): string | undefined {
    const ticket = this.ticketArg(input.ticket);
    if (ticket === undefined) return undefined;
    // 续票：末段引用在此归一到全 id——register 对未知 ticketId 的语义是「按铸新」（宁可多开不可错并），
    // 末段直传会悄悄铸出一张缺摘要的新票；工具面已前置校验存在性，此处解析落空 = 账坏了 → 不入账
    const existing = ticket === 'new' ? undefined : this.tickets.resolve(ticket);
    if (ticket !== 'new' && existing === undefined) {
      this.ctx.logger.warn('[tickets] 续票解析落空（派活照投不入账，' + uuid + '）：' + ticket);
      return undefined;
    }
    try {
      const t = ticket === 'new'
        ? this.tickets.register({
          requestId: spawnRequestId(uuid), conversationId: uuid, delivery,
          decision: input.brief?.objective ?? firstLineOf(input.task),
          ...(input.lineage !== undefined ? { parent: parentOf(input.lineage, this.tickets) } : {}),
        })
        : this.tickets.register({ ticketId: existing!.ticketId, requestId: spawnRequestId(uuid), conversationId: uuid, delivery });
      return t.ticketId;
    } catch (err: unknown) {
      this.ctx.logger.warn('[tickets] 票登记失败（派活照投不入账，' + uuid + '）：' + String(err));
      return undefined;
    }
  }

  /** 票面投影（subagents ticket 查询）：票头 + 派活（子 id / 徽章 / 结局 / 用量）+ 时间线 + 等人 */
  private ticketQuery(ref: string): ToolResult {
    const ticket = this.tickets.resolve(ref);
    if (ticket === undefined) return { ok: false, error: this.unknownTicket(ref) };
    return {
      ok: true,
      output: {
        action: 'ticket',
        ticket: {
          ticketId: ticket.ticketId,
          status: ticket.status,
          round: ticket.round,
          decision: ticket.decision,
          ...(ticket.parent !== undefined ? { parent: ticket.parent } : {}),
          usage_total: this.tickets.usageOf(ticket.ticketId),
          dispatches: ticket.dispatches.map((d) => ({
            subagent_id: d.conversationId,
            round: d.round,
            displayStatus: this.infoOf(d.conversationId).displayStatus,
            ...(d.outcome !== undefined ? { outcome: d.outcome } : {}),
            ...(d.runId !== undefined ? { run_id: d.runId } : {}),
            ...(d.finish !== undefined ? { finish: d.finish } : {}),
            ...(d.reason !== undefined ? { reason: d.reason } : {}),
            ...(d.usage !== undefined ? { usage: d.usage } : {}),
          })),
          updates: ticket.updates ?? [],
          blockers: ticket.blockers,
          lineage: {
            children: this.tickets.childrenOf(ticket.ticketId).map((t) => t.ticketId),
            waiting_downstream: this.tickets.downstreamBlockersOf(ticket.ticketId),
          },
        },
      },
    };
  }

  /**
   * 整票取消（stop_subagent ticket）：账 cancelled（确定）+ 该票在飞子逐个 stop（已绑 run → interrupt
   * 尽力；未起 run → removeQueued——队列条目 id = 'spawn-<uuid>'）。已撤回再撤 → 幂等。
   */
  async stopTicketOp(ref: string): Promise<{ ticketId: string; cancelled: boolean; stopped: number; removed: number }> {
    const ticket = this.tickets.resolve(ref);
    if (ticket === undefined) throw new Error(this.unknownTicket(ref));
    const before = this.tickets.cancel(ticket.ticketId);
    const pending = before?.dispatches.filter((d) => d.outcome === undefined) ?? [];
    const conv = this.ctx.get('conversation', false) as { interrupt?(conversationId?: string): boolean; removeQueued?(id: string): boolean } | undefined;
    let stopped = 0;
    let removed = 0;
    for (const d of pending) {
      if (d.runId !== undefined) {
        // 只在真中断成功时计与发帧（interrupt 落空 = run 不在途，面板 running 徽章本就不在）
        if (conv?.interrupt?.(d.conversationId) === true) {
          stopped++;
          this.notify(d.conversationId, 'stopped');
        }
      } else if (conv?.removeQueued?.(d.requestId) === true) {
        removed++;
      }
    }
    return { ticketId: ticket.ticketId, cancelled: ticket.status !== 'cancelled', stopped, removed };
  }

  /** 票通知的 lead 会话：派活会话的发起会话；子开孙的上溯到顶层（子会话不注入也不通知——它只知道自己那张票） */
  private leadConversationOf(conversationId: string): string | undefined {
    let cursor = conversationId;
    for (let guard = 0; guard < 16 && this.isInProcessTask(cursor); guard++) {
      const up = this.originConversationOf(cursor);
      if (up === undefined) return undefined;
      cursor = up;
    }
    return this.isInProcessTask(cursor) ? undefined : cursor;
  }

  /** 时间线追加后的 lead 通知（cr-1970）：blocked 立即投；其余同票 5s 窗口聚合（首条即投、后续暂存补 digest） */
  private noteTicketUpdate(ticketId: string, update: TicketUpdate): void {
    const lead = this.leadConversationOf(update.from);
    if (lead === undefined || lead === update.from) return; // 无发起地可回 / 接收者即制造者（不自激，ac-jobs wakeup 同过滤）
    const text = '[票 ' + ticketId.slice(-8) + '] ' + update.kind + '：' + update.summary
      + (update.artifacts !== undefined && update.artifacts.length > 0 ? ' artifacts：' + update.artifacts.join('、') : '')
      + '（subagents({ticket:"' + ticketId.slice(-8) + '"}) 查同票全貌）';
    if (update.kind === 'blocked') {
      this.deliverLeadNotice(lead, text);
      return;
    }
    const existing = this.ticketWindows.get(ticketId);
    if (existing !== undefined) {
      existing.pending.push({ lead, text });
      return;
    }
    this.deliverLeadNotice(lead, text);
    const timer = setTimeout(() => this.flushTicketWindow(ticketId), TICKET_DIGEST_WINDOW_MS);
    this.ticketWindows.set(ticketId, { timer, pending: [] });
  }

  /** 窗口收束：暂存条目按目标会话合并成一条 digest（多 lead 续票的票各投各的） */
  private flushTicketWindow(ticketId: string): void {
    const w = this.ticketWindows.get(ticketId);
    if (w === undefined) return;
    this.ticketWindows.delete(ticketId);
    const byLead = new Map<string, string[]>();
    for (const p of w.pending) byLead.set(p.lead, [...(byLead.get(p.lead) ?? []), p.text]);
    for (const [lead, texts] of byLead) {
      const body = texts.length === 1 ? texts[0]!
        : '[票 ' + ticketId.slice(-8) + '] 窗口内另有 ' + texts.length + ' 条进展：\n' + texts.map((t) => '- ' + t).join('\n');
      this.deliverLeadNotice(lead, body);
    }
  }

  /**
   * 挂票 run 的收束态通知（cr-1970 验收跟进 M1）：该 run 在票上追加过 update 时，完成通知归一到票——
   * 只报结局 / 步数 / 用量，不带终稿（全文走 subagents({subagent_id}) 收取）；conversation 行据此
   * 跳过带终稿的完成回执（此前双份、闲时两次拉起）。无发起地可回 → 撤记账，回执交还 conversation 行。
   */
  private noteTicketRunSettled(conversationId: string, runId: string, settled: DispatchSettled | null, result: { finish: RunFinish; usage?: unknown }): void {
    const key = ticketRunKey(conversationId, runId);
    const lead = this.leadConversationOf(conversationId);
    if (lead === undefined || lead === conversationId) {
      this.ticketRunUpdates.delete(key);
      return;
    }
    const ticketId = this.ticketRunUpdates.get(key)!;
    const usage = usageOf(result.usage);
    const usageText = usage === undefined ? '用量未知' : usage.steps + ' 步 / ' + (usage.totalAccumulated ?? usage.promptAccumulated + usage.completion) + ' tokens';
    const tail = ticketId.slice(-8);
    this.deliverLeadNotice(lead, '[票 ' + tail + '] 子 ' + conversationId + ' 收束：' + (settled?.outcome ?? '未绑派活（finish=' + result.finish + '）')
      + '（' + usageText + '）——终稿全文 subagents({subagent_id}) 收取，票面 subagents({ticket:"' + tail + '"})');
  }

  /**
   * conversation 行读面（cr-1970 验收跟进 M1）：该 run 在票上追加过 update（收束态已由本行投出）
   * → true 并消费记账；否则 false（conversation 行照投带终稿的完成回执）。use-time 软取——本行缺席即现状。
   */
  ticketUpdateNotified(conversationId: string, runId: string): boolean {
    return this.ticketRunUpdates.delete(ticketRunKey(conversationId, runId));
  }

  /**
   * 对账补结扫（cr-1973；boot + 60s 定时，账面逻辑住 TicketStore.reconcile）：壳重启窗口丢帧（run-started /
   * after-run 都不来）的在飞派活按子会话账本 run-end 事实补结——账面修正，不投 lead 通知（lead 下次查票 /
   * 注入即见）。账本读面 = readDomainFacts（inProcessBriefOf 进度派生同源）；账本未立 = 无事实。
   */
  reconcileTickets(runEndsOf: (conversationId: string) => RunEndFact[] = this.runEndsReader()): number {
    return this.tickets.reconcile(runEndsOf);
  }

  /**
   * 账本 run-end 读面（对账补结与停滞判定共用；按拍 memo——同一拍 reconcile / stall 只读一次）：稳态短路（cr-1973
   * 验收 L2）——per-门活跃的会话不读账本（run 在跑不可能有 run-end 待补；补的对象是壳重启丢帧形态，重启后无活跃
   * run；否则每 60s × 在飞派活数 × 账本体积整读，长任务几乎每拍白读）；账本未立 = 无事实。
   */
  private runEndsReader(): (conversationId: string) => RunEndFact[] {
    const memo = new Map<string, RunEndFact[]>();
    const conversation = this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined;
    return (conversationId) => {
      const cached = memo.get(conversationId);
      if (cached !== undefined) return cached;
      const ends: RunEndFact[] = [];
      if (conversation?.isRunActive?.(conversationId) !== true) {
        const dir = this.sessionDirOf(conversationId);
        if (fs.existsSync(path.join(dir, 'messages.jsonl'))) {
          for (const facts of readDomainFacts(dir, this.agentId).runs.values()) {
            const end = facts.end;
            if (end === undefined) continue;
            ends.push({ run: end.run, finish: end.finish, ...(end.usage !== undefined ? { usage: end.usage } : {}), ...(end.envelopeId !== undefined ? { envelopeId: end.envelopeId } : {}), timestamp: end.timestamp });
          }
        }
      }
      memo.set(conversationId, ends);
      return ends;
    };
  }

  /**
   * settings['subagent'] 毫秒阈值读取（cr-1974 等人超时 / cr-2004 停滞通知同形）：null / 0 = 关闭；正有限数 = 毫秒；
   * 其余（缺席 / 非数 / 非正）= 缺省。Agent 级扫——不按会话键取工作区层（扫不在任何会话的调用上下文里）。
   */
  private msThresholdOf(key: string, fallback: number): number | null {
    const v = this.subagentSetting(key, undefined);
    if (v === null || v === 0) return null;
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  }

  /** 等人超时 TTL（settings['subagent'].ticketWaitingTimeoutMs，cr-1974） */
  private ticketWaitingTimeoutMs(): number | null { return this.msThresholdOf('ticketWaitingTimeoutMs', DEFAULT_TICKET_WAITING_TIMEOUT_MS); }

  /** 停滞通知阈值（settings['subagent'].stallNotifyMs，cr-2004）：在飞任务账本最近一行距今超此龄即通知 lead */
  private stallNotifyMs(): number | null { return this.msThresholdOf('stallNotifyMs', DEFAULT_STALL_NOTIFY_MS); }

  /**
   * 等人超时出账扫（cr-1974；boot + 60s 定时，与对账补结同拍——账的候选集住 TicketStore.waitingInteractionIds）：
   * 票面 blockers 指向的交互在 durable-interaction 仍 pending 且 now − createdAt > TTL → close(id, 'timeout')，
   * closed 事件经既有订阅出账（不另写出账逻辑）。close 只是出账：子 run 已收束（提问即收束），不自动续跑；
   * 此后代答 answerOp 如实回 closed。TTL null / 0 = 不扫；durable-interaction 行缺席 = 不扫（下一拍再看）。
   * 已非 pending（answered / closed）的交互由 replied / closed 事件出账，本扫不动。返回本拍关闭条数。
   */
  expireWaitingTickets(): number {
    // 无等人票 = 本拍无事（先看候选再读设置——boot 时表空不碰 settingsOf）
    const waiting = this.tickets.waitingInteractionIds();
    if (waiting.length === 0) return 0;
    const ttl = this.ticketWaitingTimeoutMs();
    if (ttl === null) return 0;
    const durable = this.ctx.get('durableInteraction', false) as
      | { get(id: string): { state?: unknown; createdAt?: unknown; kind?: unknown } | undefined; close(id: string, reason?: string): boolean }
      | undefined;
    if (durable === undefined) return 0;
    const now = Date.now();
    let closed = 0;
    for (const interactionId of waiting) {
      const record = durable.get(interactionId);
      // 记录缺失 / 非 pending / 无 createdAt = 不判超龄（不猜）；只超时提问卡（kind ask_questions）——
      // 审批卡（permission-gate 开卡 key 同为会话键）由卡期限管，TTL 小于卡期限不得把它以 timeout 关成 deny
      if (record === undefined || record.state !== 'pending' || record.kind !== 'ask_questions' || typeof record.createdAt !== 'number') continue;
      if (now - record.createdAt <= ttl) continue;
      if (durable.close(interactionId, 'timeout')) closed++;
    }
    return closed;
  }

  /**
   * 等人对账扫（cr-1978；boot + 60s，与对账补结同拍——账面逻辑住 TicketStore.reconcileInteractions）：读面 =
   * durable-interaction 行 list({state:'pending', key})（内存投影；不按 kind 过滤——与订阅口径一致）；行缺席 /
   * 读抛错 = 读面缺席 → 本拍不判（下一拍再看）。不投通知。返回本拍变更条数。
   */
  reconcileTicketInteractions(): number {
    const durable = this.ctx.get('durableInteraction', false) as
      | { list(filter: { state: 'pending'; key: string }): Array<{ id: string }> }
      | undefined;
    return this.tickets.reconcileInteractions((conversationId) => {
      if (durable === undefined) return undefined;
      try { return new Set(durable.list({ state: 'pending', key: conversationId }).map((r) => r.id)); } catch { return undefined; }
    });
  }

  /**
   * 停滞判定扫（cr-1978；boot + 60s，对账补结之后——账本有 run-end 的派活已先补结，不会被判停滞）：候选判据住
   * TicketStore.stallCandidates（读面按拍注入：isRunActive / inbox 标记 / 账本 run-end；任一读面缺席不判不抛）。
   * 连续两拍：首见只记账，次拍仍在候选 → settle failed（reason「停滞：…」）+ 直投顶层 lead（事实级事件，不进 digest
   * 窗口；指路续投 / 续聊 / stop，决定权在 lead）；候选消失即出表。不 nudge、不重派、不伪造 finish、不进 interventions。
   * 返回本拍结算条数。
   */
  sweepStalls(runEndsOf: (conversationId: string) => RunEndFact[] = this.runEndsReader()): number {
    const conversation = this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined;
    const ledger = this.ctx.get('ledger', false) as { inboxList?(uuid: string): Array<{ requestId: string }> } | undefined;
    const candidates = this.tickets.stallCandidates({
      isInProcessTask: (cid) => this.isInProcessTask(cid),
      isRunActive: (cid) => conversation?.isRunActive?.(cid),
      inboxMarkedOf: (cid, requestId) => {
        try { return ledger?.inboxList?.(cid).some((e) => e.requestId === requestId); } catch { return undefined; }
      },
      runEndsOf,
    });
    const live = new Set(candidates.map((c) => c.dispatch.requestId));
    for (const key of this.stallSeen) if (!live.has(key)) this.stallSeen.delete(key);
    let settled = 0;
    for (const c of candidates) {
      const key = c.dispatch.requestId;
      if (!this.stallSeen.has(key)) { this.stallSeen.add(key); continue; }
      this.stallSeen.delete(key);
      const reason = stallReasonOf(c);
      if (this.tickets.settleStalled(key, reason) === null) continue; // 快照陈旧：同拍更早已收口
      settled++;
      this.noteTicketStalled(c, reason);
    }
    return settled;
  }

  /**
   * 进度停滞看门狗（cr-2004；boot + 60s 拍，票停滞判定之后）：在飞同壳任务（activeSpawns）的账本最近一行距今 ≥ stallNotifyMs →
   * 直投 lead 一次事实级通知（与票停滞通知同通道：origin job + steer；不 nudge 不重派，决定权在 lead——长工具调用也会静默，
   * 所以是「疑似」而非判定）。去重按「最近步时刻」：同一次停滞只报一次，步进恢复（last_step_at 变）即重新武装；不在飞的记账随拍清出。
   * 账本最新 run 已收束（runEnded，cr-2027）= 不判：在飞的是尚未物化的新 run（首步前——归档整理 / 续聊唤起）或门态陈旧，旧 run 的尾巴
   * 不是「无步进」证据（与 sweepStalls「在飞即不判」同口径）。账本未立 / 无 run 事实 / 读面缺席 = 不判；阈值 null = 不扫。无在飞 = 本拍无事
   * （先看候选再读设置——boot 时表空不碰 settingsOf，与 cr-1974 同约束）。返回本拍通知条数。
   */
  sweepProgressStalls(now: number = Date.now()): number {
    const live = this.activeSpawns();
    if (live.length === 0) { this.progressStallNotified.clear(); return 0; }
    const ttl = this.stallNotifyMs();
    if (ttl === null) return 0;
    const liveIds = new Set(live.map((s) => s.id));
    for (const id of this.progressStallNotified.keys()) if (!liveIds.has(id)) this.progressStallNotified.delete(id);
    let notified = 0;
    for (const s of live) {
      const dir = this.sessionDirOf(s.id);
      if (!fs.existsSync(path.join(dir, 'messages.jsonl'))) continue;
      const derived = deriveProgress(readDomainFacts(dir, this.agentId), now);
      if (!derived.available || derived.value.last_step_at === undefined) continue;
      if (derived.runEnded) continue; // 旧 run 的尾巴不是「无步进」证据（cr-2027）
      if (this.progressStallNotified.get(s.id) === derived.value.last_step_at) continue; // 本次停滞已报
      if ((derived.value.since_last_step_ms ?? 0) < ttl) { this.progressStallNotified.delete(s.id); continue; } // 在前进：重新武装
      this.progressStallNotified.set(s.id, derived.value.last_step_at);
      notified++;
      const lead = this.leadConversationOf(s.id);
      if (lead === undefined) continue;
      const p = derived.value;
      this.deliverLeadNotice(lead, '[子 Agent ' + (s.name ?? s.id.slice(-8)) + '] 在飞但已 ' + Math.round((p.since_last_step_ms ?? 0) / 60_000)
        + ' 分钟无步进（steps ' + p.steps + ' / tools ' + p.tool_calls + (p.tokens !== null ? ' / tokens ' + p.tokens : '')
        + '）——疑似停滞：subagents({subagent_id:"' + s.id + '"}) 查进度确认；确认卡死就 stop_subagent 中止后重派，不要原样叠派同任务');
    }
    return notified;
  }

  /** 停滞通知（cr-1978）：直投顶层 lead（origin job + steer，同链）；无发起地可回 / 接收者即制造者 → 不投 */
  private noteTicketStalled(candidate: StallCandidate, reason: string): void {
    const cid = candidate.dispatch.conversationId;
    const lead = this.leadConversationOf(cid);
    if (lead === undefined || lead === cid) return;
    const tail = candidate.ticket.ticketId.slice(-8);
    this.deliverLeadNotice(lead, '[票 ' + tail + '] 子 ' + cid + ' ' + reason
      + '——续投 spawn_subagent({ticket:"' + tail + '"}) / 续聊 send_subagent({subagent_id}) / 收口 stop_subagent({ticket:"' + tail + '"})');
  }

  /** 票扫拍（boot + 60s）：对账补结 → 等人对账 → 等人超时 → 票停滞判定 → 进度停滞看门狗（cr-2004）——账本 run-end 读面同拍只读一次 */
  private sweepTickets(): void {
    const runEndsOf = this.runEndsReader();
    this.reconcileTickets(runEndsOf);
    this.reconcileTicketInteractions();
    this.expireWaitingTickets();
    this.sweepStalls(runEndsOf);
    this.sweepProgressStalls();
  }

  /** 投 lead 会话（票通知与 cr-2004 进度停滞通知共用）：事件信封 origin 'job'（后台工作完成 → 唤醒发起会话，与子完成回执 / job 回执同词——
   *  'subagent' 是会话身份词不可作来由，cr-1765）+ steer（并入在途 run，省一次唤醒） */
  private deliverLeadNotice(lead: string, text: string): void {
    const conversation = this.ctx.get('conversation', false) as { deliver(agentId: string, message: string, options?: Record<string, unknown>): Promise<unknown> } | undefined;
    if (conversation === undefined) return;
    void conversation.deliver(this.agentId, text, { origin: 'job', conversationId: lead, delivery: 'steer' }).catch((err: unknown) => {
      this.ctx.logger.warn('[tickets] 票通知投递失败（' + lead + '）：' + String(err));
    });
  }


  /** 生存盘点：用于收件侧识别「本壳子 Agent」——**含已退出者**（句柄 ∪
   * 磁盘物化清单），回信不得降级成同名顶层端点（见父壳 conversation
   * postReply 的子 Agent 直投面，cr-710）。 */
  ownsChild(childId: string): boolean {
    return listChildIds(this.dataRoot, this.agentId).includes(childId) // 存量铸子（只读）
      || this.isInProcessTask(childId); // 同壳任务（cr-1381 B）
  }

  /** 子 Agent 回信直投（cr-862 盘面会合）：在管句柄走既有 ipc 连接；
   * 句柄面空（父壳换代）走 deliver()——活锁直投，锁缺席/陈锁落子域 inbox
   *（信等人，不拉起——cr-710 防幽灵语义：回信面不做 owner 重拉）。
   * 都不可达 = false（调用方丢弃，不走邮局，防宿主按裸子 id 拉起同 id
   * 的幽灵顶层身份）。 */
  async deliverToChild(childId: string, env: Envelope): Promise<boolean> {
    // cr-1396 E2：无在管句柄——只对存量铸子做盘面会合（活锁直投；锁缺席/
    // 陈锁落子域 inbox 信等人，不拉起——cr-710 防幽灵语义）。同壳任务不经此面。
    if (this.isInProcessTask(childId)) return false;
    const out = await deliver(this.childPaths, env);
    return out.channel === 'direct';
  }

  /** 子域目录（物化域单源——boot 影子形态同款路径代数） */
  private childDirOf(childId: string): string {
    return path.join(this.dataRoot, 'agents', this.agentId, 'children', childId);
  }

  /** 同壳任务判据（cr-1381 B）：短任务 = 本壳内的一个 uuid 会话，不起子进程、
   *  不铸身份。盘面判据 = sessions/<uuid>/session.json 的 origin 为 'subagent'
   *  （spawn 时写快照，recordSessionOrigin 首见固化保持）——换代/重启后自然
   *  成立，不依赖内存集。内存集只是同 run 内的快速否定面。 */
  private isInProcessTask(id: string): boolean {
    if (this.inProcessTasks.has(id)) return true;
    if (!isSingleSessionId(id)) return false;
    const sessionJson = path.join(this.dataRoot, 'agents', this.agentId, 'sessions', id, 'session.json');
    const stamp = mtimeMsOf(sessionJson);
    const cached = this.inProcessStamps.get(id);
    if (cached !== undefined && cached.stamp === stamp) return cached.hit; // cr-1772：快照未变不重读
    try {
      const unit = readPluginConfigsAt(path.dirname(sessionJson)).session as
        | { origin?: unknown } | undefined;
      const hit = unit?.origin === 'subagent';
      this.inProcessStamps.set(id, { stamp, hit });
      return hit;
    } catch { return false; }
  }


  /** 会合寻址面（盘面会合 §一）：children 域路径代数——锁在物化域根，
   *  inbox 落 sessions/<uuid>/（会话身份 = 发起方铸造的 uuid，随信封携带；
   *  子壳账本同址域。cr-1365 B1：pairKey 父~子 键退役）。 */
  private get childPaths(): RendezvousPaths {
    return {
      agentDirOf: (childId) => this.childDirOf(childId),
      sessionDirOf: (childId) => this.sessionDirOf(childId),
    };
  }

  /** 子 id 铸造（主线同款词表） */

  /** 变更通知（subagents/updated——boot 旁带成前端帧，面板清单刷新唯一源） */
  private notify(childId: string, action: 'spawned' | 'started' | 'settled' | 'stopped' | 'removed'): void {
    this.ctx.emit('subagents/updated', this.infoOf(childId), action);
  }

  /** 变更后投影（SubagentChangeInfo——task/runs 从子域账本统计） */
  infoOf(childId: string): SubagentChangeInfo {
    const dir = this.sessionDirOf(childId);
    const running = this.isInProcessTask(childId)
      && (this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined)?.isRunActive?.(childId) === true;
    let task = '';
    let runs = 0;
    let createdAt = 0;
    let updatedAt = 0;
    try {
      const ledger = readLedger(dir);
      // 首条任务行 = 对端写的行（agent_id !== 子——viewer 投影同判据）
      const first = ledger.rows.find((r) => r.role === 'agent' && r.agent_id !== childId);
      task = (first?.content ?? '').slice(0, 120);
      runs = this.settledRows(childId, dir).length;
      const st = fs.statSync(path.join(dir, 'messages.jsonl'));
      createdAt = st.birthtimeMs;
      updatedAt = st.mtimeMs;
    } catch { /* 未开跑（spawn 未带 task）——零值 */ }
    return {
      id: childId,
      parentId: this.agentId,
      name: '',
      status: this.isInProcessTask(childId) ? 'ready' : 'exited',
      displayStatus: running ? 'running' : (this.isInProcessTask(childId) ? (runs > 0 ? 'done' : 'idle') : 'stopped'),
      task,
      runs,
      createdAt,
      updatedAt,
      deleted: false,
    };
  }

  /** 在场查询（cr-712：retired SubagentsService.get 面——collab send_agent
   * 的发信身份归一 / sub_ 分支消费）：物化域内即有投影（含已退出者）。 */
  get(childId: string): SubagentChangeInfo | undefined {
    return this.ownsChild(childId) ? this.infoOf(childId) : undefined;
  }

  /** 主线消费面适配（cr-712：collab send_agent 的 sub_ 分支——retired
   * SubagentsService.send 同形）：sendOp 薄包装。conversationId 即完成
   * 回执的发起会话键（cr-711）。cr-1082：access 随信下发退役（子档位 =
   * 沙箱常量，full 经父的门）。delivered 词形：fresh → 'started'，
   * 重投 → 'deduped'（任务信封 requestId 每发新铸，常态恒 started）。
   * 归档子拒绝（cr-856：ownsChild 对归档者维持 true 是迟到回信防线，
   * 非任务受理面）。 */
  async send(id: string, opts: { parentId: string; text: string; mode?: string; conversationId?: string }): Promise<{ delivered: string; info: SubagentChangeInfo }> {
    if (!this.ownsChild(id) || this.archivedOf(id)) throw new Error('子 Agent 不在管理面：' + id);
    // cr-1542：next-run → queue（与全仓 delivery 词一致）；async = 缺省 queue 立返
    const mode = opts.mode === 'steer' || opts.mode === 'sync' ? opts.mode
      : opts.mode === 'queue' || opts.mode === 'next-run' ? 'queue'
      : 'async';
    const out = await this.sendOp(id, opts.text, mode, 0, opts.conversationId, undefined);
    return { delivered: out.delivered ? 'started' : 'deduped', info: this.infoOf(id) };
  }

  /** settings['subagent'] 单元单键读取（cr-1764 起全局层 config.json settings.subagent 经 settingsOf 合成打底，声明面可写）。
   *  conversationId = 工作区层按哪个会话键取（cr-1812）——按调用会话读的调用方传 currentConversationId（cr-1969 第四段：
   *  指引段按 request 会话键）；Agent 级读面（递归闸 maxDepth 按调用会话取 W 层；仅等人超时扫 cr-1974 传 undefined = 不取 W 层）。单元非对象 → undefined。 */
  private subagentSetting(key: string, conversationId: string | undefined): unknown {
    const agents = this.ctx.get('agents', false) as { settingsOf?(id: string, key?: string, conversationId?: string): unknown } | undefined;
    const raw = agents?.settingsOf?.(this.agentId, 'subagent', conversationId);
    return raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
  }

  /** Agent 级递归深度上限（settings['subagent'].maxDepth，缺省 DEFAULT_MAX_DEPTH；键缺席 = 当前调用会话） */
  private maxDepth(conversationId?: string): number { return positiveIntOr(this.subagentSetting('maxDepth', conversationId ?? this.currentConversationId), DEFAULT_MAX_DEPTH); }

  /**
   * 在飞任务（cr-1963 → cr-2002 收窄；cr-2008 起不再作并发闸，供进度停滞看门狗与 subagents({active}) 列在飞）：
   * 本 Agent 发起、尚未收束的同壳任务 = 委派域 delegations/<uuid>/ 中**子任务会话**（快照 origin 'subagent'——isInProcessTask）
   * 且 per-门活跃者（conversation.isRunActive，首步之前即准）。不计 self（调用会话）：定时唤醒 / 自投信封同样把会话登记进
   * 委派域（origin 'direct'），它不是任务。返回带名称 / 发起会话的在飞清单。
   */
  activeSpawns(self?: string): Array<{ id: string; name?: string; origin_session?: string }> {
    const conversation = this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined;
    const out: Array<{ id: string; name?: string; origin_session?: string }> = [];
    for (const uuid of this.listDelegationIds()) {
      if (uuid === self || !this.isInProcessTask(uuid)) continue;
      if (conversation?.isRunActive?.(uuid) !== true) continue;
      let snap: { name?: unknown; replyConversation?: unknown } | undefined;
      try { snap = readPluginConfigsAt(path.join(this.dataRoot, 'agents', this.agentId, 'sessions', uuid)).session as typeof snap; } catch { /* 快照缺席 */ }
      out.push({ id: uuid,
        ...(typeof snap?.name === 'string' && snap.name !== '' ? { name: snap.name } : {}),
        ...(typeof snap?.replyConversation === 'string' && snap.replyConversation !== '' ? { origin_session: snap.replyConversation } : {}) });
    }
    return out;
  }

  /** 会话快照单元（session.json）——递归闸与深度指引的盘面读口；读不到 = undefined（链断，按当前深度止） */
  private sessionLinkOf(conversationId: string): SpawnChainLink | undefined {
    try {
      return readPluginConfigsAt(path.join(this.dataRoot, 'agents', this.agentId, 'sessions', conversationId)).session as SpawnChainLink | undefined;
    } catch { return undefined; }
  }

  /** 指引段的深度事实（GUIDELINES_SUBAGENT provider 读）：深度与上限都按传入的会话键算——
   *  currentConversationId 是工具调用时才记录，段求值在 run 入口，须用 request 的会话键 */
  depthGuidance(conversationId: string | undefined): { depth: number; max: number } {
    return { depth: spawnChainDepth((cid) => this.sessionLinkOf(cid), conversationId), max: this.maxDepth(conversationId) };
  }

  /** 递归闸判定（cr-1969：从 target 路径移至同壳 spawn 入口）：本会话自身是第 depth 层子任务，depth ≥ maxDepth 即到底——
   *  返回错误文案（工具面 → ok:false；服务面 spawnInProcess → throw，调用方决定形态）；未到底 → undefined。
   *  会话键 = replyConversation 优先（spawnOp 直接调用方按正确会话键算深度）、缺席回落 currentConversationId
   * （工具路径：conversationOf 已记录，两值恒等）。maxDepth 缺省 1 = 顶层可派一层、子不可再派。
   *  端点查重无意义（同壳形态 Agent 恒等，有限深度即有限链）；上溯 guard 住 spawnChainDepth。 */
  private spawnDepthError(conversationId: string | undefined = this.currentConversationId): string | undefined {
    const depth = spawnChainDepth((cid) => this.sessionLinkOf(cid), conversationId);
    const maxDepth = this.maxDepth(conversationId);
    if (depth < maxDepth) return undefined;
    return '子 Agent 递归深度超限（本会话已是第 ' + depth + ' 层，上限 ' + maxDepth +
      '）——本会话不可再派子 Agent：需要拆分的部分自己做，或在产出中说明哪部分适合独立派发。如需更深的委托链，由运营者在设置「协作与委派」节（全局）或 Agent 设置「行配置」分区调高递归深度上限（settings.subagent.maxDepth）';
  }

  /** spawn 入口（cr-1396 E2：铸子路径退役，恒走同壳——短任务 = 本壳内 uuid 会话 + 一次 run）。
   * replyConversation = 发起本次任务的会话键（工具调用所在的 user⇄agent
   * 会话）：同壳任务的完成回执据它投回发起会话；sync/带 waitMs 的调用不设
   * ——结果由工具返回值直接交付，无需二次唤醒。 */
  async spawnOp(input: {
    name?: string; system?: string; task: string; brief?: TaskBrief;
    tools?: string[] | SpawnToolSpec; model?: string; waitMs?: number; replyConversation?: string; signal?: AbortSignal;
    /** 票参数（cr-1970）：'new' 铸新票 / 已有票 id 续票追加派活；缺省 = direct（不入账，现状不变） */
    ticket?: string;
    /** lineage（cr-1970）：调用方 run meta 带的 ticketId（本账的票 / 不在本账的上游票）——铸新票的来处 */
    lineage?: string;
  }): Promise<{ childId: string; reply?: SubagentReply; filtered?: string[]; ticketId?: string }> {
    const parent = readAgentConfig(this.dataRoot, this.agentId, { catalogFile: this.catalogFile });
    if (parent === null) throw new Error('父 agent 配置缺席：' + this.agentId);
    return this.spawnInProcess(input, parent);
  }

  /**
   * 同壳任务 spawn（cr-1381 B / subagent-in-process-plan §2）：短任务 =
   * 本壳内的一个 uuid 会话 + 一次 run。**不起子进程、不铸身份、不写 children/**：
   *
   *   1. 配置快照落 sessions/<uuid>/session.json（R-5 物化即快照——父此后改
   *      配置/授权不传播；run 装配经 conv.effectiveConfigOf 收窄）
   *   2. 委派方账本开卷 delegations/<uuid>/（「我把什么任务委派给了谁」视角）
   *   3. conv.deliver 投本壳（per-门：uuid 独立门，与父的 1v1 会话互不阻塞）
   *
   * 授权不高于父：工具面经 filterSpawnTools 求解（cr-1965：行 id ∨ 工具名词形、{exclude} 就地
   * 减法——快照只落结果清单 string[]，不承载减法形态），档位经 runAccess（cr-947 只升不降）——
   * 无独立 auth.json 可写（子授权派生随铸子退役）。
   */
  private async spawnInProcess(
    input: { name?: string; system?: string; task: string; brief?: TaskBrief; tools?: string[] | SpawnToolSpec; model?: string; waitMs?: number; replyConversation?: string; signal?: AbortSignal; ticket?: string; lineage?: string },
    parent: ReturnType<typeof readAgentConfig> & object,
  ): Promise<{ childId: string; reply?: SubagentReply; filtered?: string[]; ticketId?: string }> {
    const shellRowIds = new Set(this.shellRows.map((r) => r.id));
    const installedIds = fitInstalledRows(this.dataRoot, 'shell', this.agentId).rows.map((r) => r.id);
    const parentRowIds = new Set([...(resolveToolNames(parent.rows) ?? []), ...installedIds]);
    // cr-1920：继承路径物化为快照（父行集 − subagent，run-code 保留）——此前不写 tools
    // 快照 = 子吃父全量（subagent / run_code 可见、调用才拒），且 run_code 子调用投影无
    // 快照可收窄（toolFaceOf 返 undefined → 父全部工具）。物化后两条都按清单走。
    // 只取壳能力行集内的行（骨架行恒装、不经工具面授予——物化 rows 里混入的骨架 id 不进快照）
    const capabilityIds = new Set(this.shellRows.filter((r) => r.zone !== 'skeleton').map((r) => r.id));
    const rowTools = this.rowToolFace?.() ?? {};
    const expand = (tokens: string[]): string[] => tokens.flatMap((t) => rowTools[t] ?? [t]);
    const toolsSpec = spawnToolsOf(input.tools);
    const { granted: tools, rejected } = filterSpawnTools(toolsSpec, {
      rowIds: new Set([...shellRowIds].filter((id) => parentRowIds.has(id))),
      toolNames: new Set(expand([...parentRowIds])),
      // 恒拒 = run-code 行及其工具名（cr-763——include 侧；exclude 侧可减）。subagent 行不在恒拒面：
      // cr-1969 递归由 spawnDepthError 的 maxDepth 闸治理，子面可见 spawn_subagent
      forbidden: new Set(['run-code', ...expand(['run-code'])]),
      rowTools,
      inheritBase: inheritSpawnTools([...parentRowIds].filter((id) => capabilityIds.has(id))),
      // cr-2012：投递载体随契约不随点名清单——任务会话 deliverable.via 恒 submit，角色 tools / 显式 tools
      // 漏写它时按 filterSpawnTools 规则补授予（父装了 submit 行 ∧ 授予非空 ∧ 未 exclude）；不回报 note
      carrier: DELIVERY_CARRIER,
    });
    const filtered = rejected.length > 0 ? rejected : undefined;
    // 会话设置继承面（与铸子路径同源）
    const convSettings = this.ctx.get('convSettings', false) as
      | { effective(id: string): Record<string, string> }
      | undefined;
    const convOf = input.replyConversation !== undefined && convSettings !== undefined
      ? convSettings.effective(input.replyConversation)
      : {};
    // cr-1920：子的工具调用模式跟随父**生效**模式（会话覆盖 ?? Agent 档——与 effectiveToolMode
    // 同口径）：父 tc-programmatic → 子 tc-programmatic（run_code 入口在，SDK 投影按上方
    // 物化清单收窄）；父 tc-base → 子 tc-base（run_code 不进面）。
    // 只固化核心三词（SessionSnapshot.toolMode 词面；生态扩展档不落——子与父同一 Agent，
    // 回落 Agent 档即等价继承）。ToolMode 是开放词（string & {} 吸收字面量），收窄走运行时集合。
    const CORE_TOOL_MODES: ReadonlySet<string> = new Set(['tc-none', 'tc-base', 'tc-programmatic']);
    // cr-2011：任何 tools 形态都继承父模式——模式是父的形态属性，授予清单只收窄 SDK 投影。此前点名清单
    //（含 executor 角色 tools，cr-1968）走 Agent 档：程序化会话派出的角色子没有 run_code。授予为空
    //（纯推理子）固化 tc-none——零工具承诺在任何父模式下成立（入口不吃行集收窄，tc-programmatic 下
    // 空面仍会合成 run_code 入口）
    const parentToolMode = effectiveToolMode(parent, input.replyConversation, { convSettings });
    const snapshotToolMode = tools.length === 0 ? 'tc-none'
      : CORE_TOOL_MODES.has(parentToolMode) ? parentToolMode : undefined;
    const inherit = convInheritOf(convOf);
    const workspace = this.ctx.get('workspace', false) as
      | { conversationWorkspaceRoot?(cid?: string): string | null | undefined }
      | undefined;
    const anchor = workspace?.conversationWorkspaceRoot?.(input.replyConversation);
    // cr-1968：模型优先级 = 显式参数 > 角色模板 > 发起会话覆盖（角色为底、显式传入即替代）
    const explicitModel = typeof input.model === 'string' && input.model !== '' ? input.model : undefined;
    const modelOverride = explicitModel ?? (typeof convOf.model === 'string' && convOf.model !== '' ? convOf.model : undefined);

    const conversation = this.ctx.get('conversation', false) as
      | {
        deliver(agentId: string, message: string, options?: Record<string, unknown>): Promise<unknown>;
        writeSessionSnapshot(uuid: string, snap: {
          origin?: string; system?: string; tools?: string[]; model?: string; name?: string;
          workdir?: string; levels?: Record<string, string | boolean>;
          approval?: 'allow-sandbox' | 'allow-full' | 'ask' | 'deny' | 'allow';
          submit?: boolean;
          toolMode?: 'tc-base' | 'tc-programmatic' | 'tc-none';
        }): void;
      }
      | undefined;
    if (conversation === undefined) throw new Error('conversation 行未装——同壳任务无投递面');
    // cr-1969：递归闸在写快照 / 开账本之前——服务面 fail-loud（工具面已在前置判定返回 ok:false，此处兜底）；
    // 会话键取 replyConversation（直接调用方不经过工具面的 currentConversationId 记录）
    const depthErr = this.spawnDepthError(input.replyConversation);
    if (depthErr !== undefined) throw new Error(depthErr);
    const ledger = this.ctx.get('ledger', false) as
      | { openDelegation(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean> }
      | undefined;

    const uuid = issueConversationId();
    // ① 配置快照（含 origin='subagent' —— isInProcessTask 的盘面判据）
    conversation.writeSessionSnapshot(uuid, {
      origin: 'subagent',
      // cr-1932：投递契约按会话身份派生（driveRun），快照不再携带 submit flag
      // cr-1846：发起会话键随快照落盘（恒写——sync / waitMs 形态虽不投回执，
      // 清单「按发起会话过滤」仍要认它；此前只在内存 originCache，壳换代 /
      // 宿主盘读都拿不到）
      ...(input.replyConversation !== undefined ? { replyConversation: input.replyConversation } : {}),
      tools, // 显式 = 求解后授予（exclude 在场 = 触及行展开为剩余工具名）；继承 = 父能力行集原样（cr-1920；cr-1969 起含 subagent 行，递归归闸）
      ...(modelOverride !== undefined ? { model: modelOverride } : {}),
      ...(input.system !== undefined ? { system: input.system } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(typeof anchor === 'string' && anchor !== '' ? { workdir: anchor } : {}),
      ...(inherit.browserLevel !== undefined ? { levels: { browser: inherit.browserLevel } } : {}),
      ...(inherit.approval !== undefined ? { approval: inherit.approval } : {}), // cr-1393：审批继承
      ...(snapshotToolMode !== undefined ? { toolMode: snapshotToolMode as 'tc-none' | 'tc-base' | 'tc-programmatic' } : {}), // cr-1920 / cr-2011：固化父工具模式（任何 tools 形态；空授予 tc-none）
    });
    this.inProcessTasks.add(uuid);
    // cr-1970：票登记（子快照写好后、投递之前——派活条目诞生即带会话键；工具面已前置校验，
    // 此处失败 = 账坏了 → 告警照投不入账，架构档 P8 同义）
    const ticketId = this.registerSpawnTicket(input, uuid, (input.waitMs ?? 0) > 0 ? 'sync' : 'queue');
    // ② 委派方账本开卷（先于投递——委派面事实先落）
    if (ledger !== undefined) {
      try {
        await ledger.openDelegation(uuid, [this.agentId, this.agentId], 'self', {
          role: 'agent',
          content: input.task,
          agent_id: this.agentId,
          requestId: 'deleg-' + uuid,
          uuid,
          ...(input.replyConversation !== undefined ? { replyTo: input.replyConversation } : {}),
        });
      } catch (err: unknown) {
        this.ctx.logger.warn('[subagent] 委派账本开卷失败（' + uuid + '）：' + String(err));
      }
    }
    this.notifyInProcessSpawned(uuid, input.name);
    // ③ 投本壳（sender = 自身 → 走 receiveEnvelope 链，per-门独立）
    const waitMs = input.waitMs ?? 0;
    // replyConversation 只挂在异步任务上（cr-1576 对齐 sendInProcess / spawnOp 头注释：
    // sync / waitMs 由工具返回值交付结果，挂了会让收束点再投一份完成回执——同轮双份）
    // cr-1970：requestId 定形 'spawn-<uuid>'——整票取消时未起 run 的派活按它 removeQueued；ticketId 随首信
    // meta 到子的 run meta（快照是配置不存票）——子会话的 submit 写票 / 再派孙的 lineage 都读它
    const deliverP = conversation.deliver(this.agentId, renderTaskBrief(input.task, input.brief, ticketId), {
      conversationId: uuid,
      sender: this.agentId,
      source: 'agent',
      requestId: spawnRequestId(uuid),
      ...(waitMs <= 0 && input.replyConversation !== undefined ? { replyConversation: input.replyConversation } : {}),
      meta: { origin: 'subagent', ...(ticketId !== undefined ? { ticketId } : {}) },
    });
    const ticketFields = ticketId !== undefined ? { ticketId } : {};
    if (waitMs <= 0) {
      void deliverP.catch((err: unknown) => {
        this.ctx.logger.warn('[subagent] 同壳任务投递失败（' + uuid + '）：' + String(err));
      });
      return { childId: uuid, ...ticketFields, ...(filtered !== undefined ? { filtered } : {}) };
    }
    await deliverP;
    // cr-1918：回执盘读（Outcome 近似值只有文本、无提交态；settle 已落盘——终稿行 + run-end 行同源）
    const reply = this.lastSettled(uuid, this.sessionDirOf(uuid), 0);
    return { childId: uuid, ...ticketFields, ...(reply !== null ? { reply } : {}), ...(filtered !== undefined ? { filtered } : {}) };
  }

  /** 归档标识统一判定（cr-1382 C）：铸子看 children/<id>/，同壳任务看
   *  delegations/<uuid>/ 或 sessions/<uuid>/（deleteOp 两域都写）。 */
  private archivedOf(id: string): boolean {
    if (childIsArchived(this.dataRoot, this.agentId, id)) return true;
    const deleg = path.join(this.dataRoot, 'agents', this.agentId, 'delegations', id, ARCHIVED_FILE);
    const sess = path.join(this.dataRoot, 'agents', this.agentId, 'sessions', id, ARCHIVED_FILE);
    return fs.existsSync(deleg) || fs.existsSync(sess);
  }

  /** 委派域清单（cr-1382 C）：delegations/ 下的 <uuid>/——我发起的同壳任务。
   *  归档者（archived.json 在场）隐去（与 children 面同语义，cr-712）。 */
  private listDelegationIds(): string[] {
    const root = path.join(this.dataRoot, 'agents', this.agentId, 'delegations');
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .filter((id) => !fs.existsSync(path.join(root, id, ARCHIVED_FILE)))
      .sort();
  }

  /** 委派任务的文本（委派首行 content——「我把什么任务派给了谁」） */
  private delegationTaskOf(uuid: string): string {
    try {
      const rows = readLedger(path.join(this.dataRoot, 'agents', this.agentId, 'delegations', uuid)).rows;
      const first = rows.find((r) => typeof r.content === 'string' && r.content !== '');
      return first?.content ?? '';
    } catch { return ''; }
  }

  /** 同壳任务 spawn 通知（复用 subagents/updated 帧——前端清单零改动） */
  private notifyInProcessSpawned(uuid: string, name?: string): void {
    this.ctx.emit('subagents/updated', {
      id: uuid, parentId: this.agentId, name: name ?? uuid, status: 'running',
      displayStatus: 'running', task: '', runs: 0, createdAt: Date.now(), updatedAt: Date.now(), deleted: false,
    }, 'spawned');
  }


  /**
   * 投递消息。mode 的父侧语义：sync = 阻塞等新终稿；async/steer/queue
   * = 立返（steer / queue 的实际投递去向由 conversation 状态机决策
   * ——steer busy 注入 / queue busy 排队，空闲皆即 run；本面不做二次裁决）。
   * replyConversation 只挂在「完成后需要唤醒发起会话」的异步任务上：
   * sync / waitMs 由返回值交付结果，不再重复通知（否则同轮双份）。
   *
   * 投递换轨（cr-862 盘面会合）：任务信封恒走 deliver() 双层会合——活体
   * 直投（在管句柄 = 常态；换代后按物化域活锁）失败或无锁 = 落子域 inbox
   *（信等人）+ owner 重拉子壳（父 owns 子——对齐「宿主 owns agent」；
   * 重拉壳 boot 的 recoverPendingInbox 自动消费落盘信，续会话不丢上下文）。
   */
  async sendOp(
    childId: string, message: string, mode: 'async' | 'sync' | 'steer' | 'queue', waitMs = 0,
    replyConversation?: string, signal?: AbortSignal,
  ): Promise<{ delivered: boolean; reply?: SubagentReply }> {
    if (!this.ownsChild(childId) || this.archivedOf(childId)) {
      throw new Error('子 Agent 不在管理面：' + childId + '（subagents 查询在场清单）');
    }
    // cr-1396 E2：铸子路径退役——同壳任务投递即 conv.deliver（per-门串行化 +
    // 四模式由 conversation 状态机原生承担：async 立返 / sync 等 run 收束 /
    // steer 注入活跃 run / queue 排队）。存量子
    //（sub- 词形，E2 前铸的子壳进程）无运行面——只读历史，不可再派活。
    if (!this.isInProcessTask(childId)) {
      throw new Error('存量子 Agent（' + childId + '）为旧铸子路径产物，子壳进程已退役（cr-1396）——只能 subagents 列清单 / 读历史或 stop_subagent（delete=true）收割；要继续其工作请 spawn_subagent 新任务');
    }
    return this.sendInProcess(childId, message, mode, waitMs, replyConversation, signal);
  }

  /**
   * 同壳任务投递（cr-1382 C → cr-1542 delivery）：四模式映射到 conversation.deliver 的 DeliverOptions：
   *   · async / sync → 缺省 queue（sync 由返回值交付结果）
   *   · steer        → delivery:'steer'（注入活跃 run 的下一步）
   *   · queue        → delivery:'queue'（本轮收束后独立成轮）
   * 会话键 = 任务 uuid 本身（per-门：与父的 1v1 会话各有各的门，互不阻塞）。
   */
  private async sendInProcess(
    uuid: string, message: string, mode: 'async' | 'sync' | 'steer' | 'queue',
    waitMs: number, replyConversation?: string, signal?: AbortSignal,
  ): Promise<{ delivered: boolean; reply?: SubagentReply }> {
    const conversation = this.ctx.get('conversation', false) as
      | { deliver(agentId: string, message: string, options?: Record<string, unknown>): Promise<unknown> }
      | undefined;
    if (conversation === undefined) throw new Error('conversation 行未装——同壳任务无投递面');
    const syncWait = mode === 'sync' || waitMs > 0;
    // cr-1970：续聊也带票——续聊后的 run 里登记型 submit 仍要写回票（首信 meta 只到首 run）
    const ticketId = this.tickets.ticketIdOfConversation(uuid);
    const p = conversation.deliver(this.agentId, message, {
      conversationId: uuid,
      sender: this.agentId,
      source: 'agent',
      ...(mode === 'steer' || mode === 'queue' ? { delivery: mode } : {}),
      ...(!syncWait && replyConversation !== undefined ? { replyConversation } : {}),
      meta: { origin: 'subagent', ...(ticketId !== undefined ? { ticketId } : {}) },
    });
    if (!syncWait) {
      void p.catch((err: unknown) => {
        this.ctx.logger.warn('[subagent] 同壳任务投递失败（' + uuid + '）：' + String(err));
      });
      return { delivered: true };
    }
    const baseline = this.settledCount(uuid);
    await p;
    // deliver 直跑（非排队）时终稿已在盘——排队/steer 落空则轮询终稿
    // cr-1918：Outcome 近似值无提交态，直跑回执同样盘读（baseline 后新增即本次）
    const direct = this.lastSettled(uuid, this.sessionDirOf(uuid), baseline);
    if (direct !== null) {
      return { delivered: true, reply: direct };
    }
    const reply = await this.awaitReply(uuid, waitMs > 0 ? waitMs : 60_000, baseline, signal);
    return { delivered: true, ...(reply !== null ? { reply } : {}) };
  }

  /**
   * owner 重拉（cr-862）：deliver 落 inbox = 子壳不在跑（无锁/陈锁）。父是
   * 子的生命周期 owner——按物化域 respawn 子进程（不重物化：config/auth
   * 在盘，续会话不丢上下文）；与 spawnOp 的拉起段同构（句柄/meta/watch/
   * onExit 全套）。单飞次序（重拉 → 消费 inbox → 终稿回信）由子壳 boot 链
   * 自治——本面 fire-and-forget，sync 等待面照常轮询终稿。
   */

  /** 等新终稿（baseline = 投递时的终稿数；超时 = null）。不在场 = 抛错
   *（fail-loud——同主线 await 对未知 id 的早期校验语义；换代后句柄面空
   * 但物化域仍在管，cr-856 放宽 ownsChild——盘读面照常可用）。
   * 只返回终稿或 null（cr-1610：子一提问即收束——待答提问经 childBriefOf 的
   * 引导载荷可见，await 无 asking 返回形态）。 */
  async awaitOp(childId: string, timeoutMs: number, signal?: AbortSignal): Promise<SubagentReply | null> {
    if (!this.ownsChild(childId)) {
      throw new Error('子 Agent 不在管理面：' + childId + '（subagents 查询在场清单）');
    }
    // 查询语义（cr-1391 F5）：await 本质是「取当前结果」——已收束且无活跃 run
    // 时直接返回**最新终稿**，不再只等「调用之后的新终稿」（tester 二测：父 run
    // 被打断后再 await 全部 pending，只能 send 重问重复计费）。有活跃 run 走
    // 原等待路径（baseline 机制不变）。
    // 在跑判定（cr-1396 E2：只有同壳任务有运行面）：conversation per-门
    const busy = (this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined)?.isRunActive?.(childId) === true;
    if (!busy) {
      const last = this.lastSettled(childId, this.sessionDirOf(childId), 0);
      if (last !== null) return last;
    }
    return this.awaitReply(childId, timeoutMs, this.settledCount(childId), signal);
  }

  /** 子会话待答提问投影（盘读交互账本——父侧只读可见性；作答走 answerOp）。 */
  private pendingAskOf(childId: string): PendingAsk | null {
    // 同壳任务（cr-1391 F6）：交互记录落 **agent 级**文件（子 run 在本壳跑，
    // durableInteraction 行的 store 是 agents/<C>/interactions.jsonl），按 key=子 uuid
    // 过滤——铸子路径才读 children/<id>/ 的子域 store
    const file = this.isInProcessTask(childId)
      ? path.join(this.dataRoot, 'agents', this.agentId, 'interactions.jsonl')
      : path.join(this.dataRoot, 'agents', this.agentId, 'children', childId, 'interactions.jsonl');
    let text: string;
    try { text = fs.readFileSync(file, 'utf-8'); } catch { return null; }
    // last-wins per id：reply 追加 answered 行后同 id 的旧 pending 行不得再命中
    const byId = new Map<string, { kind?: unknown; state?: unknown; payload?: { questions?: unknown } | null }>();
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const r = JSON.parse(line) as { kind?: unknown; state?: unknown; id?: unknown; key?: unknown; payload?: { questions?: unknown } | null };
        // agent 级文件含本壳全部会话的交互——同壳任务只认 key=子 uuid 的记录
        if (this.isInProcessTask(childId) && r.key !== childId) continue;
        if (typeof r.id === 'string') byId.set(r.id, r);
      } catch { /* 撕裂行跳过 */ }
    }
    let pending: { id?: unknown; payload?: { questions?: unknown } | null } | undefined;
    for (const [id, r] of byId) {
      if (r.kind === 'ask_questions' && r.state === 'pending') pending = { id, payload: r.payload };
    }
    if (pending === undefined || typeof pending.id !== 'string') return null;
    const rawQs = pending.payload?.questions;
    const questions = Array.isArray(rawQs)
      ? rawQs.map((q) => {
        const item = (q ?? {}) as { question?: unknown; options?: unknown; multi?: unknown };
        return {
          question: typeof item.question === 'string' ? item.question : '',
          options: Array.isArray(item.options) ? item.options.map((o) => String(o)) : [],
          ...(item.multi === true ? { multi: true as const } : {}),
        };
      })
      : [];
    return { childId, interactionId: pending.id, questions };
  }

  /** 子状态快照单源（引导返回）：await 落空 / send(sync) 步/超时等「无终稿」
   *  返回的引导载荷。cr-1396 E2 后只有两类：同壳任务（七态合成见
   *  inProcessBriefOf——archived > asking > running > idle + progress）与
   *  存量铸子（无运行面：archived / exited 两态，只读历史或 delete 收割）。 */
  private childBriefOf(childId: string): SubagentChildBrief {
    if (this.isInProcessTask(childId)) return this.inProcessBriefOf(childId);
    const settled_runs = this.settledCount(childId);
    if (this.archivedOf(childId)) {
      return { state: 'archived', settled_runs, progress_available: false, progress_unavailable_reason: ARCHIVED_PROGRESS_REASON, hint: '子 Agent 已被收割归档——不可再 send_subagent / subagents；需要继续其工作请 spawn_subagent 新任务。' };
    }
    return { state: 'exited', settled_runs, progress_available: false, progress_unavailable_reason: LEGACY_PROGRESS_REASON, hint: '存量子 Agent 为旧铸子路径产物（子壳进程已退役，cr-1396）——不可再 send_subagent；可读历史或 stop_subagent（delete=true）收割；要继续其工作请 spawn_subagent 新任务。' };
  }

  /**
   * 同壳任务状态快照（cr-1390 F3 修）：无子壳进程，「在跑」判据换面——
   *   · 在跑 = conversation 的 per-门活跃（isBusy(uuid)）；
   *   · 进度 = 被委派方账本（sessions/<uuid>/messages.jsonl，v2 单文件）
   *     经 readDomainFacts 归一：最后一个无 run-end 的 run = 当前 run，
   *     其相位行数 / 计量 / 最近步时刻即进度。
   * 铸子路径的 children 句柄 / childMeta / journal 判据对同壳任务全失效
   * （此前恒报 'exited' + progress 全 0——tester 实测 F3）。
   */
  private inProcessBriefOf(uuid: string): SubagentChildBrief {
    const settled = this.settledCount(uuid);
    if (this.archivedOf(uuid)) {
      return { state: 'archived', settled_runs: settled, progress_available: false, progress_unavailable_reason: ARCHIVED_PROGRESS_REASON, hint: '任务已被收割归档——不可再 send_subagent / subagents；需要继续请 spawn_subagent 新任务。' };
    }
    // 「在跑」判据 = conversation per-门活跃（首步之前即准）；盘面「最新 run
    // 无 run-end」只是兜底（门已释放但收束行未落 = 极短窗口，按已收束处理）
    const conversation = this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined;
    const running = conversation?.isRunActive?.(uuid) === true;
    // 四数单源派生（cr-1489）：账本步投影 → SubagentProgress；读不到 → 显式不可得
    //（此前 steps/tokens 读 meters、tool_calls 读事件流，两源走散出「三 0 配 32」）
    const dir = this.sessionDirOf(uuid);
    const derived = fs.existsSync(path.join(dir, 'messages.jsonl'))
      ? deriveProgress(readDomainFacts(dir, this.agentId))
      : { available: false as const, reason: '账本未立（任务尚未开跑）——步数 / token 未知，不是 0' };
    const progressFields = derived.available
      ? { progress: derived.value, progress_available: true as const }
      : { progress_available: false as const, progress_unavailable_reason: derived.reason };
    if (running) {
      return { state: 'running', settled_runs: settled, ...progressFields,
        hint: '任务正在本壳执行（per-门独立，不阻塞父会话）——完成通知自动到达；可 stop_subagent 中止。' };
    }
    // 已收束但提问仍待答（cr-1610：等人不是 run 的状态——子提问后 run 收束，
    // 提问是会话待办）：状态如实 idle，引导面带提问载荷——answer 代答后回答
    // 唤起新 run 续跑
    const asking = this.pendingAskOf(uuid);
    if (asking !== null) {
      return { state: 'idle', settled_runs: settled, ...progressFields, interaction_id: asking.interactionId, questions: asking.questions,
        hint: '任务已发起提问并收束，等待回答——用 send_subagent（answers）逐题代答，回答到达会自动唤起它续跑；不答它不会继续。' };
    }
    return { state: 'idle', settled_runs: settled, ...progressFields,
      hint: '任务已收束（无活跃 run）——要取终稿用 subagents 带 timeout_s（已收束即返）；要继续用 send_subagent 派新任务，不再需要时 stop_subagent（delete=true）收割。' };
  }

  /** 代答子 Agent 的 pending 提问（cr-729）：恒走 interactionReply 信封
   *（cr-1365 B1：控制帧 interaction-reply admin op 分支退役——在管/换管同一
   * 信封协议，子壳收信面转 durableInteraction.reply → replied 事件 → 两态
   * 分流〔run 在跑步边界注入 / 已收束唤起新 run〕全在本壳闭环）。投递结构与 sendOp 同构：在管句柄直投，死链/
   * 无句柄降级 deliver() 盘面会合。status 如实回 store 判定（cr-1974：answered /
   * duplicate / closed / not-found——同进程 store 直答，无信封单向盲区）。落 inbox =
   * 挂起方（子进程）已死、代答无消费面——fail-loud（对齐 cr-736 文案面）。 */
  async answerOp(childId: string, answers: Array<string | string[] | null>, interactionId?: string): Promise<{ interactionId: string; status: string }> {
    const asking = this.pendingAskOf(childId);
    const id = interactionId !== undefined && interactionId !== '' ? interactionId : asking?.interactionId;
    // cr-1974：提问可能已超时关闭（等人超时出账）——文案指路，不让人误以为子从没问过
    if (id === undefined) throw new Error('子 Agent 无待答提问（subagents 快照可查待答提问——子须先发起提问并收束；已超时关闭的提问不可代答，要它继续用 send_subagent（message）派新指示）');
    if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（subagents 查询在场清单）');
    // cr-1391 F6 / cr-1396 E2：子 run 在本壳挂起等 durable 应答——**同进程同
    // store，直接 reply**（不经信封绕圈：conv 收 interactionReply 也是转
    // durableInteraction.reply，这里省掉那一跳）。replied 事件两态分流既有。
    if (!this.isInProcessTask(childId)) {
      throw new Error('存量子 Agent（' + childId + '）为旧铸子路径产物，无运行面可代答（cr-1396）');
    }
    const durable = this.ctx.get('durableInteraction', false) as
      | { reply(id: string, answer: unknown): { status: string } }
      | undefined;
    if (durable === undefined) throw new Error('durableInteraction 服务缺席——同壳任务无代答落点');
    // cr-1974：如实回 store 判定——此前恒报 'answered'（closed 的提问〔等人超时出账后〕代答落空也报已作答，
    // lead 据此等一个不会来的续跑）；ok 保持 'answered' 词（既有消费口径），其余透传 store 词
    const outcome = durable.reply(id, { answers });
    return { interactionId: id, status: outcome.status === 'ok' ? 'answered' : outcome.status };
  }

  // —— 子域提问推送（cr-730）：watch 发现新 pending ask → 注入父会话 ——

  /** 已通知的交互 id（防重投——watch 事件对同一 ask 可能多次触发） */
  /** 已通知的交互 id（防重投） */
  private askNotified = new Set<string>();
  /** 发起会话键盘读缓存（只缓存命中——缺席可被懒回填后补） */
  private originCache = new Map<string, string>();
  /** origin 负结果缓存（cr-1772）：id → 指纹（命中面仍走 originCache）。此前缺席
   *  不缓存，listOp 每次对全部无 origin 的子（本机 76 个存量铸子）回落三级盘读
   *  （子域全部单元文件 + config.json + inbox 扫）≈ 100ms 同步段，阻塞本壳会话
   *  引擎。指纹 = 发起键源文件的 mtimeMs（缺席 0）：同壳任务 = 快照 session.json
   *（快照后写即重判）；存量铸子 = 单元 origin.json（懒回填 noteOrigin 写它；
   *  config.json 存量窗口 / inbox 回落是 cr-1368 前的只读残面，无写者）。 */
  private originMissCache = new Map<string, string>();

  /**
   * 子域提问通知（cr-863 → cr-1396 E2 简化）：conversation 行收 interactionOpened
   * 信封时调用（face.notifyChildAsk?.）。铸子退役后同壳任务的提问经父 await 直接
   * 可见（cr-1391 F6），注入发起会话的链路已随 watch 面退役——本面只做幂等
   * emit（UI 订阅 subagents/ask 仍可用）。
   */
  notifyChildAsk(childId: string, interactionId: string): void {
    const asking = this.pendingAskOf(childId);
    if (asking === null || asking.interactionId !== interactionId) return;
    if (this.askNotified.has(interactionId)) return;
    this.askNotified.add(interactionId);
    this.ctx.emit('subagents/ask', asking);
  }

  /** 发起会话键记录（cr-738；cr-1367 B3）：originCache 是 origin.json 的懒回填
   * 缓存。cr-1396 E2：同壳任务的发起会话键只在内存（快照 session.json 已带
   * replyConversation，委派域 delegations/<uuid>/ 账本也是按发起方落盘）；存量子
   * 在后续任一 action 触达时补写 origin.json（懒回填）。 */
  private noteOrigin(childId: string, conversationId: string): void {
    if (this.originCache.get(childId) === conversationId) return;
    if (this.isInProcessTask(childId)) { this.originCache.set(childId, conversationId); return; }
    const childDir = this.childDirOf(childId);
    try {
      const existing = this.readOriginConversation(childId);
      if (existing !== undefined) { this.originCache.set(childId, existing); return; }
      writePluginConfigAt(childDir, 'origin', { originConversation: conversationId });
      this.originCache.set(childId, conversationId);
    } catch { /* 盘面缺席（未物化/损坏）——内存键仍生效 */ }
  }

  /** 发起会话键（list 会话域过滤 cr-1197 / 存量读面）。同壳任务读快照 session.json。 */
  private originConversationOf(childId: string): string | undefined {
    const cached = this.originCache.get(childId);
    if (cached !== undefined) return cached;
    const inProc = this.isInProcessTask(childId);
    const sessionDir = path.join(this.dataRoot, 'agents', this.agentId, 'sessions', childId);
    const stamp = String(mtimeMsOf(inProc ? path.join(sessionDir, 'session.json') : path.join(this.childDirOf(childId), 'origin.json')));
    if (this.originMissCache.get(childId) === stamp) return undefined; // cr-1772：指纹未变不重读
    let found: string | undefined;
    if (inProc) {
      try {
        const unit = readPluginConfigsAt(sessionDir).session as { replyConversation?: unknown } | undefined;
        if (typeof unit?.replyConversation === 'string' && unit.replyConversation !== '') found = unit.replyConversation;
      } catch { /* 快照缺席 */ }
    } else {
      found = this.readOriginConversation(childId);
    }
    if (found !== undefined) {
      this.originCache.set(childId, found);
      this.originMissCache.delete(childId);
    } else {
      this.originMissCache.set(childId, stamp);
    }
    return found;
  }

  /** 存量铸子的发起会话键（盘读）：单元文件 origin.json → config.json 存量窗口 →
   * 回落（cr-732）：读子域各会话 inbox 任务信封的 payload.replyConversation。 */
  private readOriginConversation(childId: string): string | undefined {
    const childDir = this.childDirOf(childId);
    const unit = readPluginConfigsAt(childDir).origin as { originConversation?: unknown } | undefined;
    if (unit !== undefined && typeof unit.originConversation === 'string' && unit.originConversation !== '') {
      return unit.originConversation;
    }
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(childDir, 'config.json'), 'utf-8')) as { originConversation?: unknown };
      if (typeof cfg.originConversation === 'string' && cfg.originConversation !== '') return cfg.originConversation;
    } catch { /* 物化域缺席 */ }
    let sessions: fs.Dirent[] = [];
    try { sessions = fs.readdirSync(path.join(childDir, 'sessions'), { withFileTypes: true }); } catch { return undefined; }
    for (const s of sessions) {
      if (!s.isDirectory()) continue;
      let files: fs.Dirent[] = [];
      try { files = fs.readdirSync(path.join(childDir, 'sessions', s.name, 'inbox'), { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        if (!f.isFile()) continue;
        try {
          const env = JSON.parse(fs.readFileSync(path.join(childDir, 'sessions', s.name, 'inbox', f.name), 'utf-8')) as { payload?: { replyConversation?: unknown } };
          const rc = env.payload?.replyConversation;
          if (typeof rc === 'string' && rc !== '') return rc;
        } catch { /* 撕裂信封跳过 */ }
      }
    }
    return undefined;
  }
  private sessionDirOf(childId: string): string {
    // 同壳任务（cr-1381 B）：会话目录 = 本壳 agent 域的 sessions/<uuid>——
    // run 在父壳里跑，账本落在被委派方域（ledger.sessionDirOf 同源）
    if (this.isInProcessTask(childId)) return path.join(this.dataRoot, 'agents', this.agentId, 'sessions', childId);
    // 存量铸子（E2 前的 sub- 词形）：只读面——取子域 sessions/ 最新目录（session.json
    // 的 uuid 镀层随铸子退役；B1 前的子本就靠目录回落）
    const dir = this.childDirOf(childId);
    return path.join(dir, 'sessions', legacySessionDirOf(dir) ?? '');
  }

  private async awaitReply(childId: string, timeoutMs: number, baseline: number, signal?: AbortSignal): Promise<SubagentReply | null> {
    const dir = this.sessionDirOf(childId);
    const deadline = Date.now() + Math.max(timeoutMs, 0);
    for (;;) {
      const last = this.lastSettled(childId, dir, baseline);
      if (last !== null) return last;
      // 宿主中止（run_code 墙钟耗尽/用户 abort 经 call.signal 下发，cr-727）：
      // 立返 null 让位——worker 停在本子调用 Promise 上够不到中止检查点，
      // 不理会则宽限后 terminate 成「worker 异常退出（code=1）」。
      if (signal?.aborted) return null;
      if (Date.now() >= deadline) return null;
      await sleep(Math.min(200, Math.max(20, deadline - Date.now())));
    }
  }

  /** 终稿行 = role agent + 带 run 键（settle 专属；入站行无 run）。
   *  归属判据分形态（cr-1381 B）：铸子形态 = agent_id 是本子；同壳任务 =
   *  run 在父壳里跑，终稿 agent_id 是**父自身**——该会话目录只装本任务，
   *  故不按 agent_id 过滤（owner=undefined）。cr-1918：联查同卷 run-end 行的
   *  submission——提交态随终稿带出（盘读，跨重启同源）。 */
  private settledRowsIn(dir: string, childId: string, owner: string | undefined): SubagentReply[] {
    // run-end 行不在 LedgerRow 的类型面（读侧窄化）；盘面实有——按宽松形状读
    const rows = readLedger(dir).rows as unknown as Array<Record<string, unknown>>;
    const ends = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      if (r.type === 'run-end' && typeof r.run === 'string') ends.set(r.run, r); // 整行：deliverable + submission 由 replyOf 归一
    }
    return rows
      .filter((r) => r.role === 'agent' && typeof r.run === 'string' && r.run !== '')
      .filter((r) => owner === undefined || r.agent_id === owner)
      .map((r) => replyOf(childId, String(r.content ?? ''), ends.get(r.run as string)));
  }

  private settledRows(childId: string, dir: string): SubagentReply[] {
    return this.settledRowsIn(dir, childId, this.isInProcessTask(childId) ? undefined : childId);
  }

  private settledCount(childId: string): number {
    return this.settledRows(childId, this.sessionDirOf(childId)).length;
  }

  private lastSettled(childId: string, dir: string, baseline: number): SubagentReply | null {
    const rows = this.settledRows(childId, dir);
    return rows.length > baseline ? rows.at(-1)! : null;
  }

  /** list 面（在场 + 物化清单——含已退出者，status 区分；归档收割者隐去〔cr-712〕）。
   * conversationId 给定（cr-738 域；cr-1197 收紧）= 严格匹配：只列该会话派生的
   * 子（无会话键条目退出缺省面——跨会话/无键经 all 管理或按 id 触达）；undefined = 全量。 */
  listOp(conversationId?: string): SubagentEntry[] {
    const ids = new Set<string>([
      ...listChildIds(this.dataRoot, this.agentId), // 存量铸子（只读）
      ...this.listDelegationIds(), // 同壳任务（委派域）
    ]);
    const entries: SubagentEntry[] = [...ids].sort().filter((childId) => !this.archivedOf(childId)).map((childId): SubagentEntry => {
      const origin = this.originConversationOf(childId);
      const inProc = this.isInProcessTask(childId);
      const running = inProc
        && (this.ctx.get('conversation', false) as { isRunActive?(cid: string): boolean } | undefined)?.isRunActive?.(childId) === true;
      return {
        childId,
        // cr-1396 E2：无进程——同壳任务恒 'ready'（活的会话），存量铸子恒 'exited'
        status: inProc ? 'ready' : 'exited',
        pid: -1,
        busy: running,
        ...(origin !== undefined ? { originConversation: origin } : {}),
      };
    });
    // cr-1197：严格匹配——无键条目不再进缺省面（此前恒显，跨会话无键历史
    // 污染每个会话的缺省视图；无键子仍可经 all:true 或 stop/status 触达面管理）
    return entries.filter((e) => conversationId === undefined
      || e.originConversation === conversationId);
  }

  /**
   * 会话实例清单（cr-1369 B5 → cr-1969 单向）：本 Agent 域「我发起的」会话——
   *   · 同壳任务（cr-1382 C）：delegations/<uuid>/ 即「我发起的委派」——
   *     tasks 面词（delegation）与被委派方 sessions/<uuid>/ 分域，不重不漏；
   *   · children 域存量（铸子路径——本壳亲生的子天然属发起方；sub- 词形退役为历史条目）。
   * 「我服务的」分向随 spawn target 形态退役（cr-1969）：向既有 Agent 开任务会话统一经
   * send_agent，对方域快照 origin 由其自身链路写，本面不再读 agent:<他人> 词形。
   */
  listSessions(): SessionInstanceEntry[] {
    const out = new Map<string, SessionInstanceEntry>();
    for (const uuid of this.listDelegationIds()) {
      out.set(uuid, {
        id: uuid, kind: 'task', direction: 'initiated',
        task: this.delegationTaskOf(uuid),
        displayStatus: this.taskStatusOf(uuid),
      });
    }
    for (const e of this.listOp()) {
      if (out.has(e.childId)) continue; // 委派域已登记的同壳任务不被 children 面覆盖（listOp 全量含同壳任务）
      out.set(e.childId, {
        id: e.childId, kind: 'child', direction: 'initiated',
        ...(e.name !== undefined ? { name: e.name } : {}),
        ...(e.originConversation !== undefined ? { originSessionId: e.originConversation } : {}),
        task: this.infoOf(e.childId).task,
        displayStatus: this.infoOf(e.childId).displayStatus,
        createdAt: this.infoOf(e.childId).createdAt,
        updatedAt: this.infoOf(e.childId).updatedAt,
      });
    }
    return [...out.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  /** 任务会话状态（盘读：本 Agent 域账本有终稿 → done；无行 → idle）。 */
  private taskStatusOf(sessionId: string): string {
    const dir = path.join(this.dataRoot, 'agents', this.agentId, 'sessions', sessionId);
    try {
      const rows = readLedger(dir).rows;
      const settled = rows.filter((r) => r.role === 'agent' && r.agent_id === this.agentId && typeof r.run === 'string' && r.run !== '');
      return settled.length > 0 ? 'done' : 'idle';
    } catch { return 'idle'; }
  }

  /** stop：活跃 run 中止（控制帧 interrupt——实体保留可续 send） */
  async stopOp(childId: string): Promise<{ stopped: boolean }> {
    // 同壳任务（cr-1382 C）：conv.interrupt(uuid)——per-门 AbortController，
    // 只停本会话的 run，父的 1v1 与其他任务照跑
    // cr-1396 E2：铸子路径退役——存量子无运行面，stop 无事可做
    if (!this.isInProcessTask(childId)) return { stopped: false };
    const conv = this.ctx.get('conversation', false) as { interrupt(conversationId?: string): boolean } | undefined;
    const stopped = conv?.interrupt(childId) === true;
    this.notify(childId, 'stopped');
    return { stopped };
  }

  /** delete：收割（shutdown + 归档标识——cr-712 改物理删除为归档：子域账本
   * 〔任务/思考/终稿〕保留供运行跟踪回放审计，list/看板按 archived.json 隐去。
   * 归档子仍在物化清单（ownsChild 维持 true）——迟到回信直投落空即弃，
   * 不走邮局〔防幽灵顶层身份，cr-710 语义保持〕。） */
  async deleteOp(childId: string): Promise<{ deleted: boolean }> {
    // 同壳任务（cr-1382 C）：先停 run（在跑则中断），再归档两域——委派方
    // 与被委派方账本都留档（审计回放），清单按 archived.json 隐去
    if (this.isInProcessTask(childId)) {
      const conv = this.ctx.get('conversation', false) as { interrupt(conversationId?: string): boolean } | undefined;
      conv?.interrupt(childId);
      const stamp = JSON.stringify({ archivedAt: new Date().toISOString() }, null, 2) + '\n';
      for (const dir of [
        path.join(this.dataRoot, 'agents', this.agentId, 'delegations', childId),
        path.join(this.dataRoot, 'agents', this.agentId, 'sessions', childId),
      ]) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, ARCHIVED_FILE), stamp, 'utf-8');
        } catch { /* 目录缺席/不可写——归档标识尽力 */ }
      }
      this.inProcessTasks.delete(childId);
      this.notify(childId, 'removed');
      return { deleted: true };
    }
    // 存量铸子（cr-1396 E2：无进程可 shutdown）——只归档 children 域
    if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（subagents 查询在场清单）');
    const archiveDir = this.childDirOf(childId);
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(
      path.join(archiveDir, ARCHIVED_FILE),
      JSON.stringify({ archivedAt: new Date().toISOString() }, null, 2) + '\n',
      'utf-8',
    );
    // 空工作区顺手回收（cr-754）：子 Agent 的 files/<sub-id> 由垫片懒建，
    // 纯只读任务留下空目录物种——归档收割时 rmdir（仅空目录可删：非空 =
    // 子留有产出文件，保留不动）。
    try { fs.rmdirSync(path.join(this.dataRoot, 'files', childId)); } catch { /* 非空/缺席 */ }
    this.ctx.emit('subagents/updated', {
      id: childId, parentId: this.agentId, name: '', status: 'exited',
      displayStatus: 'stopped', task: '', runs: 0, createdAt: 0, updatedAt: Date.now(), deleted: true,
    } satisfies SubagentChangeInfo, 'removed');
    return { deleted: true };
  }

  // —— 工具面（cr-1965：按生命周期拆四——spawn_subagent 派活 / send_subagent 续聊·代答 / subagents 查询 / stop_subagent 停止·收割；
  //    单工具 8 action 的参数归属单一化，错位参数〔cr-1920〕在结构上消失；回执形态与旧 action 分支恒等——
  //    output.action 保留〔前端卡片 inferKind 读它判 kind〕） ——

  private registerTool(): void {
    /** 工具调用所在会话键（递归闸上溯 cr-1368 B4.4 / 完成回执投回 / 发起键记录三用） */
    const conversationOf = (call: { conversationId?: string }): string | undefined => {
      const id = typeof call.conversationId === 'string' && call.conversationId !== '' ? call.conversationId : undefined;
      this.currentConversationId = id;
      return id;
    };
    /** tools 参数 schema（spawn_subagent / define_executor 同词法：数组 = 点名清单；{include, exclude} = 加减法——与 rows 同） */
    const toolsParam = (description: string) => ({
      anyOf: [
        { type: 'array', items: { type: 'string' } },
        { type: 'object', properties: { include: { type: 'array', items: { type: 'string' } }, exclude: { type: 'array', items: { type: 'string' } } } },
      ],
      description,
    });
    /** 目标子 id（spawn_subagent 返回值）；顺带记录发起会话键（list 会话域过滤 cr-738） */
    const childOf = (args: Record<string, unknown>, replyConversation: string | undefined): string => {
      const id = String(args.subagent_id ?? '');
      if (id === '') throw new Error('缺少 subagent_id（spawn_subagent 返回值；subagents 可查在场清单）');
      if (replyConversation !== undefined) this.noteOrigin(id, replyConversation);
      return id;
    };

    this.ctx.tools.register({
      name: 'spawn_subagent',
      // cr-1992 引导归位：描述只留选型 + 调用语义——派发纪律（何时该派 / 长产出写文件 /
      // 子不能替你转达）住 GUIDELINES_SUBAGENT 段，不在此复写
      description:
        '派出子 Agent 执行独立子任务（全新独立会话——子 Agent 看不到你的会话、不接触任何接收方；探索过程不占你的上下文，只把终稿回投给你）。创建并启动首条任务：角色定位 / 人设 / 输出约束 → system 参数（或 executor 按名取 <available_executors> 角色），任务书四要素 → brief 参数。不带 wait_time 即转后台（完成终稿自动回投发起会话）；wait_time 正值 = 同步等首条终稿。要给既有 Agent 派任务用 send_agent（它以自己的身份服务、可 wait 等回执、可续聊）——本工具只派同壳子 Agent；续聊 / 代答 send_subagent、查进度 / 取终稿 subagents、停止 / 收割 stop_subagent。回执 result 的提交态字段（submitted / delivery / status / artifacts）语义见 subagents 工具说明。',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: '首条任务消息，须完整自包含（子 Agent 看不到你的会话——把目标与必要背景完整写进本参数，不要转交式截断）。角色定位 / 人设 / 输出约束放 system 参数，不混进 task；任务书尽量覆盖四要素（目标 / 输出格式 / 边界 / 完成判据），或直接用 brief 参数结构化给出。省略则仅创建不启动，之后用 send_subagent 发首条' },
          brief: { type: 'object', description: '结构化任务书（四要素均可选、建议齐备）——渲染进首信正文【任务书】块（置于 task 之前）；未给的槽会标注「派活方未指定」并要求子 Agent 按任务正文合理解释、在产出中注明假设', properties: { objective: { type: 'string', description: '目标：要做成什么' }, output_format: { type: 'string', description: '输出格式：产出形态（如 Markdown 报告 / JSON 清单 / 文件路径 + 摘要）' }, boundaries: { type: 'string', description: '边界：做什么 / 不做什么、与其他并行任务的互斥范围' }, done_when: { type: 'string', description: '完成判据：怎样算做完（可验证的条件）' } } },
          executor: { type: 'string', description: '怎么当：执行者角色名（<available_executors> 清单里的 name——define_executor 固化的模板）。角色为底、显式参数完全替代：system / tools / model 未显式传入时取角色正文 / 角色 tools / 角色 model，name 缺省取角色名；显式传入即替代对应字段（tools 替代但仍须 ⊆ 你的面）。角色 tools 在 spawn 时就地求值进快照——之后改 / 删角色文件不影响本任务' },
          name: { type: 'string', description: '子 Agent 名称（同壳任务形态）。缺省 = executor 角色名；无角色时为会话 uuid' },
          tools: toolsParam('子 Agent 可用的工具面——词形 = 行 id（如 fs-tools / shell-tools / math）或工具名（如 read / pwsh），与 Agent 配置的 rows 同词法：数组 = 点名清单；{include} 同义；{exclude} = 从继承面（你的行集）减去；{include, exclude} = 点名清单减 exclude。行 id 与工具名并列合法（exclude 里写行 id = 整行工具都减）。须是你有权分派的能力的子集——未命中 / 越权 / 幻觉词会被过滤并回报；run_code 行恒不可派（它是工具调用模式的入口，不是可派的工具——子的工具调用模式恒随你的生效模式，与 tools 怎么给无关：你是程序化模式则子也是，run_code 入口在、SDK 投影按授予清单收窄）。缺省不传 = executor 在场时取角色的 tools，否则继承你的工具面；传空数组 [] = 纯推理子 Agent（零工具，固化无工具模式）。submit 不必写：它是任务会话的投递载体，父装有 submit 行且未 exclude 时自动授予（纯推理子除外；exclude submit = 明确不要）。executor 在场时显式传入完全替代角色的 tools（替代但仍须 ⊆ 你的面）。子能否再派由递归深度上限决定（settings.subagent.maxDepth）——子到上限时 spawn_subagent 对它报错'),
          system: { type: 'string', description: '子 Agent 的 system prompt（人设/行为约束）。传入即固化（跨轮/跨重启）并完全接管人格语义——不继承父 Agent 的人设与 persona 配置；缺省 = executor 在场时取角色正文，否则继承父。executor 在场时显式传入完全替代角色正文' },
          model: { type: 'string', description: '子 Agent 的模型（连接池里的模型名——name@model 或裸模型名，list_models 列可用清单；不在池内直接报错）。缺省 = executor 角色的 model，再缺省继承发起会话的模型覆盖 ?? 父 Agent 档' },
          wait_time: { type: 'number', description: '正值 = 阻塞等首条任务终稿、结果随本次返回值交付（秒；超时返回已转后台，回执仍会自动回到本会话，不必再用 subagents 等它）。要「同步拿结果」用本参数——续聊 / 查询参数属 send_subagent / subagents，本工具不接受', minimum: 0 },
          ticket: { type: 'string', description: '任务账（可选）：填 new = 本次派活挂到一张新铸的票（判定摘要 = brief.objective ?? task 首行；返回值带 ticketId；来处自动取本会话 run 所带的票）；给已有 ticketId（可只给末段）= 续票追加派活（同票多子并行 / 开新轮，票面派活序由账记；票已撤回则拒）；缺省 = 不入账（现状）。挂票后子的中途 submit 登记会写进票的时间线并通知本会话，其完成通知随之只报收束态（结局 / 用量，不带终稿——全文 subagents({subagent_id}) 收取；子无中途登记时回执照常带终稿）；subagents({ticket}) 查票面，stop_subagent({ticket}) 整票取消' },
        },
      },
      execute: async (args: Record<string, unknown>, call): Promise<ToolResult> => {
        const replyConversation = conversationOf(call);
        const task = String(args.task ?? '');
        if (/[:：]["'』」]?$/.test(task) && task.length <= 60) {
          return { ok: false, error: 'task 疑似被截断（以冒号结尾）：' + task.slice(0, 40) + '…——引导语后的正文没有出现在 task 参数里。请把完整内容一并放进 task（子 Agent 看不到你的其他参数或会话）' };
        }
        // cr-1969：target 形态退役——向既有 Agent 派任务走 send_agent（工具描述指路）。
        // 校验序：executor 角色存在性 → 票参数 → 模型 → 递归闸（cr-1965 位序）。并发闸 cr-2008 退役：
        // 容量约束下移到模型连接的并发额度（池条目 maxConcurrent，超额由 LlmService 排队）——spawn 不再报 busy
        const executor = typeof args.executor === 'string' && args.executor.trim() !== '' ? args.executor.trim() : undefined;
        // cr-1968：角色解析最先（后续校验读角色模板的 model）
        const role = executor !== undefined ? this.executors.read(executor) : undefined;
        if (executor !== undefined && role === undefined) return { ok: false, error: this.unknownExecutor(executor) };
        const brief = briefOf(args.brief);
        const waitMs = Number(args.wait_time) > 0 ? Math.round(Number(args.wait_time) * 1000) : undefined;
        // cr-1970：票参数校验（铸新缺判定摘要 / 续票不存在〔最近名〕/ 续票已撤回）
        const ticket = this.ticketArg(args.ticket);
        const ticketErr = ticket !== undefined ? this.ticketSpawnError(ticket, brief, task) : undefined;
        if (ticketErr !== undefined) return { ok: false, error: ticketErr };
        // cr-2003：模型校验（显式 > 角色模板——与 spawnInProcess 同优先级；会话覆盖 / Agent 档缺省不在此校验）：不在连接池 → 校验错；
        // 在池内但连接最近 AUTH/QUOTA 失败 / 模型不在连接声明清单 → 随回执告警（notes）
        const model = typeof args.model === 'string' && args.model.trim() !== '' ? args.model.trim() : role?.model;
        const modelCheck = model !== undefined ? this.checkModelRef(model) : {};
        if (modelCheck.error !== undefined) return { ok: false, error: modelCheck.error };
        // cr-1969：递归闸——到底的子会话 ok:false（校验错形态；写快照之前）
        const depthErr = this.spawnDepthError();
        if (depthErr !== undefined) return { ok: false, error: depthErr };
        // cr-1968：角色为底、显式参数完全替代（tools 按归一后有无判定——显式 [] = 纯推理子，同样替代角色 tools）
        const name = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : role?.name;
        const system = typeof args.system === 'string' && args.system.trim() !== '' ? args.system : role?.system;
        const tools = spawnToolsOf(args.tools) !== undefined ? args.tools as string[] | SpawnToolSpec : role?.tools;
        // cr-1970 lineage：本会话 run 所带的票（本账的票 → agent / 其余 → external）即新票的来处
        const lineage = call.meta?.ticketId;
        const out = await this.spawnOp({
          ...(name !== undefined ? { name } : {}),
          ...(system !== undefined ? { system } : {}),
          ...(tools !== undefined ? { tools } : {}),
          ...(model !== undefined ? { model } : {}),
          task,
          ...(brief !== undefined ? { brief } : {}),
          ...(waitMs !== undefined ? { waitMs } : {}),
          ...(replyConversation !== undefined ? { replyConversation } : {}),
          ...(call.signal !== undefined ? { signal: call.signal } : {}),
          ...(ticket !== undefined ? { ticket } : {}),
          ...(typeof lineage === 'string' ? { lineage } : {}),
        });
        const notes: string[] = [];
        if (modelCheck.warning !== undefined) notes.push(modelCheck.warning);
        if (out.filtered !== undefined) notes.push('以下 tools 词未命中你已装载的行 / 不在你的工具面内，已过滤（tools 词形 = 行 id〔如 fs-tools / shell-tools〕或工具名〔如 read / pwsh〕；run_code 行恒不可派）：' + out.filtered.join(', '));
        if (out.reply === undefined) notes.push('已转后台（未带 wait_time / 等待超时）——完成后回执自动回到本会话，不要再靠 subagents 等它（同一份结果会到两次）；subagents(timeout_s) 仅作长时间无回执时的兜底查询，subagents 随时查进度');
        if (out.ticketId !== undefined) notes.push('已挂票 ' + out.ticketId + '——子的中途 submit 登记会写进票的时间线并通知本会话，其完成通知随之只报收束态（结局 / 用量，不带终稿：全文 subagents({subagent_id}) 收取；子无中途登记时回执照常带终稿）；subagents({ticket}) 查票面，stop_subagent({ticket}) 整票取消');
        return {
          ok: true,
          output: {
            subagent_id: out.childId,
            ...(out.ticketId !== undefined ? { ticketId: out.ticketId } : {}),
            status: 'created',
            action: 'spawn',
            ...(notes.length > 0 ? { note: notes.join('；') } : {}),
            ...(out.reply !== undefined ? { result: resultOf(out.reply) } : {}),
          },
        };
      },
    });

    this.ctx.tools.register({
      name: 'send_subagent',
      description:
        '对已创建的子 Agent 投递一条消息：续聊 / 追问 / 补充指示（message），或代答它的 pending 提问（answers——子 Agent 提问后即收束等人，回答到达自动唤起它续跑）。mode 投递语义：async 立即返回，忙时排队；sync 阻塞到消费本条消息的 run 收束并返回结果（超时无回执返回 status=no_reply_yet + 子状态快照）；steer 注入当前 run 的下一步（空闲则开新 run）；queue 排队到当前 run 收束后独立执行（async 忙时同此）。无回执时附子状态快照（state / progress / hint）引导。sync 回执 result 的提交态字段（submitted / delivery / status / artifacts）语义见 subagents 工具说明。',
      parameters: {
        type: 'object',
        properties: {
          subagent_id: { type: 'string', description: '目标子 Agent ID（spawn_subagent 返回的 subagent_id，可 subagents 查询；勿凭记忆复写）' },
          message: { type: 'string', description: '给该子 Agent 的消息内容（自包含，或基于该子 Agent 已有进展的追问/补充指示）——不是给其他 Agent 或用户发消息（那是 send_agent / send_group）' },
          mode: { type: 'string', enum: ['async', 'sync', 'steer', 'queue'], description: '投递语义：async（缺省）立即返回，忙时排队；sync 阻塞到消费本条消息的 run 收束并返回结果（超时无回执返回 status=no_reply_yet + 子状态快照）；steer 注入当前 run 的下一步（空闲则开新 run）；queue 排队到当前 run 收束后独立执行（async 忙时同此）' },
          answers: { type: 'array', items: { type: ['string', 'array', 'null'] }, description: '对子 Agent pending 提问的逐题回答（与 subagents 返回的 questions 顺序一一对应；单选 = 选项文本或 null 跳过，多选 = 文本数组）——在场即代答（message 可省），子 Agent 将自动继续' },
        },
        required: ['subagent_id'],
      },
      execute: async (args: Record<string, unknown>, call): Promise<ToolResult> => {
        const replyConversation = conversationOf(call);
        // 代答（answers 在场）与续聊同属「向该子投递一条消息」——分流的只是服务面入口
        if (Array.isArray(args.answers)) {
          const answers = args.answers.map((a: unknown) =>
            typeof a === 'string' || a === null || (Array.isArray(a) && a.every((x) => typeof x === 'string')) ? a : String(a));
          const out = await this.answerOp(childOf(args, replyConversation), answers as Array<string | string[] | null>);
          return { ok: true, output: { action: 'answer', ...out, note: out.status === 'answered'
            ? '作答已投递——子 Agent 将自动继续（run 在跑则步边界注入 / 已收束则唤起新 run）；终稿稍后 subagents(timeout_s) 收取'
            // cr-1974：closed = 提问已关闭（等人超时出账 / 人工关闭）；duplicate = 此前已答过；not-found = 不存在
            : '作答未生效（status=' + out.status + '：closed = 提问已关闭——等人超时出账〔settings.subagent.ticketWaitingTimeoutMs〕或人工关闭；duplicate = 此前已答过；not-found = 不存在）——子 Agent 不会因此续跑；要它继续用 send_subagent（message）派新指示' } };
        }
        const message = String(args.message ?? '');
        if (message.trim() === '') return { ok: false, error: 'send_subagent 缺少 message（给子 Agent 的消息内容——给用户/其他 Agent 发消息用 send_agent；代答子 Agent 的提问用 answers）' };
        const modeArg = args.mode;
        const mode = modeArg === 'sync' || modeArg === 'steer' ? modeArg
          : modeArg === 'queue' || modeArg === 'next-run' ? 'queue'
          : 'async';
        const childId = childOf(args, replyConversation);
        const out = await this.sendOp(childId, message, mode, 0, replyConversation, call.signal);
        // 无回执（async 立返 / sync 超时）：附子状态快照引导（调用方不猜状态）
        const brief = out.reply === undefined ? this.childBriefOf(childId) : undefined;
        return {
          ok: true,
          output: {
            action: 'send',
            delivered: out.delivered,
            ...(out.reply !== undefined ? { result: resultOf(out.reply) } : {}),
            ...(brief !== undefined ? { ...(mode === 'sync' ? { status: 'no_reply_yet' } : {}), ...brief } : {}),
          },
        };
      },
    });

    this.ctx.tools.register({
      name: 'subagents',
      description:
        '子 Agent 查询面。无 subagent_id = 列清单（query 按 id/名称子串过滤；缺省只列当前会话派生的，all = 跨会话 + 无会话归属的历史条目〔origin_session 标注发起会话〕，active = 只列在飞〔排障查占位〕；sessions = 会话实例面——本 Agent 发起的全部任务会话〔同壳委派 ∪ 存量铸子〕）。有 subagent_id 且 timeout_s > 0 = 短超时收取终稿（本质是查询动作：已收束即返最新终稿；落空返回 pending + 子状态快照）；否则 = 零等待快照（state〔running/idle/exited/aborted/detached/archived〕+ progress 进度统计〔steps/tokens/tool_calls/最近步龄——账本步投影现算、四数同源，直观确认子确实在前进；progress_available=false 表示读不到（不是 0），此时看 progress_unavailable_reason〕+ interaction_id / questions 待答提问 + hint 下一步引导——据 hint 决定续等/代答/重发/收割，勿凭猜测处置；随时可查不打扰子运行）。回执 result 带 submitted：true = 子已经 submit 显式交付（status=blocked 为受阻提交、artifacts 为产出物坐标）；false = 子收束时未调 submit——内容未经它确认，按草稿对待，要确认交付就 send_subagent 续问并要求完成后 submit（任务会话缺省带 submit——继承面原样含它、点名清单自动补授予；只有纯推理子 / 显式 exclude submit / Agent 未装 submit 行时才没有提交面，回执照常标注；自动回投的完成回执同款标注）。',
      parameters: {
        type: 'object',
        properties: {
          subagent_id: { type: 'string', description: '目标子 Agent ID（spawn_subagent 返回；在场 = 查单个：timeout_s > 0 等新终稿，否则零等待快照；缺席 = 列清单）' },
          timeout_s: { type: 'number', description: '查单个时的短超时上限秒数（缺省 0 = 零等待快照不取结果；小正值如 30-120 = 短暂等待新终稿——已收束即返最新终稿，超时返回 pending + 子状态快照〔state / progress / hint〕；大值长阻塞干等无益——后台子完成后终稿自动回投，本工具只作兜底查询）。子 Agent 提问后即收束（state=idle 带 interaction_id / questions）——用 send_subagent（answers）代答，回答到达自动唤起它续跑', minimum: 0 },
          query: { type: 'string', description: '列清单时按 id/名称子串过滤' },
          all: { type: 'boolean', description: '列清单时 true = 全部子 Agent（跨会话 + 无会话归属的历史条目，origin_session 字段标注发起会话）；缺省只列当前会话派生的' },
          active: { type: 'boolean', description: '列清单时 true = 只列在飞（busy）的任务，已收束 / 已退出的不列——查「谁还在跑」用它；缺省列全部状态' },
          sessions: { type: 'boolean', description: '列清单时 true = 会话实例面：本 Agent 发起的全部任务会话（同壳委派域 ∪ 存量铸子，跨会话）；缺省按会话域列子 Agent' },
          ticket: { type: 'string', description: '查票（cr-1970 任务账）：给 ticketId（可只给末段，<active_tickets> 块与通知里的就是末 8 位）= 返回票面投影：status / round / decision / parent（来处）+ dispatches[]（同票各子的 subagent_id / displayStatus / outcome / usage）+ updates[]（子中途登记型 submit 写的时间线：note 进展 / milestone 阶段产出〔带 artifacts〕/ blocked 受阻）+ blockers + lineage（children 直接子票 / waiting_downstream 子孙票上的等人——<active_tickets> 行尾「↑ 票」「下游等人」的全 id 形态）；在场即查票，其余参数忽略。子 Agent 会话里同样可查（票 id 见任务书块「所属票」行）' },
        },
      },
      execute: async (args: Record<string, unknown>, call): Promise<ToolResult> => {
        const replyConversation = conversationOf(call);
        // cr-1970：票查询面——ticket 在场即查票（列清单 / 查子两形态之外第三形态）
        const ticket = this.ticketArg(args.ticket);
        if (ticket !== undefined) return this.ticketQuery(ticket);
        // 无 subagent_id → 列清单
        if (typeof args.subagent_id !== 'string' || args.subagent_id === '') {
          const query = typeof args.query === 'string' ? args.query : '';
          // cr-1969：会话实例面（sessions=true）——本 Agent 发起的全部任务会话（同壳委派域 ∪
          // children 存量），跨会话全量语义；served 分向随 target 形态退役
          if (args.sessions === true) {
            const sessions = this.listSessions()
              .filter((e) => args.active !== true || e.displayStatus === 'running')
              .filter((e) => query === '' || e.id.includes(query) || (e.name ?? '').includes(query));
            return {
              ok: true,
              output: {
                action: 'list', direction: 'initiated', total: sessions.length,
                sessions: sessions.map((e) => ({
                  id: e.id, kind: e.kind, direction: e.direction,
                  ...(e.name !== undefined ? { name: e.name } : {}),
                  ...(e.originSessionId !== undefined ? { origin_session: e.originSessionId } : {}),
                  task: e.task, displayStatus: e.displayStatus,
                })),
              },
            };
          }
          // 会话域过滤（cr-738 域；cr-1197 收紧）：缺省只列当前会话派生的子；
          // all = 全量（跨会话与无键历史经 all 管理——防孤儿不进缺省面）
          // cr-2004：active = 只列在飞（busy）——「谁还在跑」一步到位
          const activeOnly = args.active === true;
          const scope = args.all === true || replyConversation === undefined ? undefined : replyConversation;
          const entries = this.listOp(scope)
            .filter((e) => !activeOnly || e.busy)
            .filter((e) => query === '' || e.childId.includes(query) || (e.name ?? '').includes(query));
          // LLM 面词形 snake_case（同 subagent_id）；origin 缺席不携带
          const agents = entries.map((e) => ({
            childId: e.childId,
            ...(e.name !== undefined ? { name: e.name } : {}),
            status: e.status,
            pid: e.pid,
            busy: e.busy,
            ...(e.exit !== undefined ? { exit: e.exit } : {}),
            ...(e.originConversation !== undefined ? { origin_session: e.originConversation } : {}),
          }));
          return { ok: true, output: { action: 'list', agents, total: entries.length } };
        }
        const childId = childOf(args, replyConversation);
        const timeoutS = Math.max(0, Number(args.timeout_s ?? 0));
        if (timeoutS > 0) {
          // 短超时取终稿；落空（超时/中止）附子状态快照引导（running/idle/exited 等 + hint），不让调用方猜
          const reply = await this.awaitOp(childId, timeoutS * 1000, call.signal);
          if (reply === null) return { ok: true, output: { action: 'await', status: 'pending', waited_seconds: timeoutS, ...this.childBriefOf(childId) } };
          return { ok: true, output: { action: 'await', status: 'settled', result: resultOf(reply) } };
        }
        // 零等待快照：childBriefOf 七态 + 进度统计——随时可查不打扰
        if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（subagents 查询在场清单）');
        return {
          ok: true,
          output: {
            action: 'status',
            subagent_id: childId,
            ...this.childBriefOf(childId),
          },
        };
      },
    });

    this.ctx.tools.register({
      name: 'stop_subagent',
      description:
        '停止子 Agent 当前推理（中断活跃 run，收束 interrupted；会话保留——可继续 send_subagent 续聊）。delete=true 收割：先停再归档（会话账本保留供审计回放，从看板 / subagents 清单隐去，不可再 send_subagent / subagents）。ticket=整票取消（cr-1970）：票面落 cancelled（终态，不可再续投）+ 该票在飞子逐个停（已起 run 中断、未起 run 出队，尽力）——与 subagent_id / delete 互斥（票取消无「收割」语义：在飞子只停不归档；要收割某个子会话另给 subagent_id + delete）。',
      parameters: {
        type: 'object',
        properties: {
          subagent_id: { type: 'string', description: '目标子 Agent ID（spawn_subagent 返回；subagents 可查在场清单）' },
          delete: { type: 'boolean', description: 'true = 停止并收割归档（账本留档、清单隐去，不可再续）；缺省 false = 仅停止当前 run（会话保留，可续聊）；与 ticket 互斥（整票取消无收割语义）' },
          ticket: { type: 'string', description: '整票取消（与 subagent_id / delete 互斥）：ticketId（可只给末段）——票 cancelled + 在飞子逐个停 + 未起 run 的派活出队；票是终态，要继续请 spawn_subagent({ticket:"new"}) 铸新票' },
        },
      },
      execute: async (args: Record<string, unknown>, call): Promise<ToolResult> => {
        const ticket = this.ticketArg(args.ticket);
        if (ticket !== undefined) {
          if (typeof args.subagent_id === 'string' && args.subagent_id !== '') return { ok: false, error: 'stop_subagent 的 ticket 与 subagent_id 互斥：整票取消只给 ticket，停单个子只给 subagent_id' };
          if (args.delete === true) return { ok: false, error: 'stop_subagent 的 ticket 与 delete 互斥：整票取消没有「收割」语义（在飞子只停不归档，会话保留可审计）——要收割某个子会话另给 subagent_id + delete' };
          const out = await this.stopTicketOp(ticket);
          return {
            ok: true,
            output: {
              action: 'ticket', ...out,
              note: (out.cancelled ? '票已取消（终态，不可再续投）' : '票本就已撤回（幂等）')
                + '：中断在飞子 ' + out.stopped + ' 个、未起派活出队 ' + out.removed + ' 个（尽力——已收束 / 不可达的派活不在其列）',
            },
          };
        }
        if (typeof args.subagent_id !== 'string' || args.subagent_id === '') throw new Error('stop_subagent 缺少 subagent_id（停单个子）或 ticket（整票取消）——二者给一');
        const childId = childOf(args, conversationOf(call));
        // 收割 = deleteOp（在跑则先中断，再归档两域——停与归档一体，不另调 stopOp 双发帧）
        if (args.delete === true) {
          const out = await this.deleteOp(childId);
          return { ok: true, output: { action: 'delete', deleted: out.deleted } };
        }
        const out = await this.stopOp(childId);
        return { ok: true, output: { action: 'stop', stopped: out.stopped, note: out.stopped ? '已请求中止当前 run（收束 interrupted，实体保留）' : '无活跃 run（或子壳已退出）' } };
      },
    });

    // ---- 执行者角色库（cr-1968）：define_executor 写文件即生效 / forget_executor 删文件。
    //      不加读工具（用户裁决）：清单走 loop/before-run 指纹注入 <available_executors>，正文 Agent 直接 read 文件。
    //      同名直接覆盖（用户裁决：Agent 自生长，清单在场时覆盖是其自主行为——无确认门） ----
    /** 角色清单投影（两工具返回值同形：name + description；坏文件一并回报——手改坏了不让它静默消失） */
    const catalogOf = (): Record<string, unknown> => {
      const d = this.executors.list();
      return { executors: d.executors.map((e) => ({ name: e.name, description: e.description })), ...(d.skipped.length > 0 ? { skipped: d.skipped } : {}) };
    };
    this.ctx.tools.register({
      name: 'define_executor',
      description:
        '定义（或覆盖同名）一个执行者角色：写入 files/<本 Agent>/executors/<name>.md（frontmatter + 正文 = system prompt），写完即生效——下次 run 的上下文列出 <available_executors> 清单，spawn_subagent 的 executor 参数按名委派。同类任务手写 system ≥ 2 次就该固化成角色（角色为底、spawn 时显式参数仍可替代）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '角色名（kebab-case，如 code-reviewer；与文件名同——spawn_subagent 的 executor 参数与清单行都用它）' },
          description: { type: 'string', description: '一两句：什么任务该派它（何时用）——编排者据此委派，清单行只显示这一句。不写「是什么」（角色定位 / 人设 / 行为约束属于 system）。≤ 200 字' },
          system: { type: 'string', description: '角色正文 = 子 Agent 的 system prompt（角色定位 / 专业人设 / 输出约束——与 spawn_subagent 的 system 参数同义；具体任务不写在这里）' },
          tools: toolsParam('角色的工具面（与 spawn_subagent.tools 同词法：行 id / 工具名数组，或 {include, exclude}）；缺省 = 继承派活方面。只校验词形——是否 ⊆ 父面在 spawn 时求值并回报。submit 不必写——它是任务会话的投递载体，spawn 时自动补授予（exclude submit = 明确不要）'),
          model: { type: 'string', description: '角色指定的模型（连接池里的模型名——name@model 或裸模型名，list_models 列可用清单；不在池内直接报错）；缺省 = 继承发起会话的模型' },
        },
        required: ['name', 'description', 'system'],
      },
      execute: async (args: Record<string, unknown>) => {
        // cr-2003：角色 model 在此校验（此前要到 spawn_subagent 用它时才报）
        if (typeof args.model === 'string' && args.model.trim() !== '') {
          const check = this.checkModelRef(args.model.trim());
          if (check.error !== undefined) return { ok: false, error: check.error };
        }
        const out = this.executors.define(args);
        if (!out.ok) return { ok: false, error: out.error };
        return { ok: true, output: { name: out.manifest.name, path: out.path.replace(/\\/g, '/'), overwritten: out.overwritten, ...catalogOf() } };
      },
    });

    this.ctx.tools.register({
      name: 'forget_executor',
      description:
        '删除一个执行者角色（files/<本 Agent>/executors/<name>.md）——下次 run 起清单不再列出；在飞 / 已派出的任务不受影响（spawn 时角色已求值进快照）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '角色名（<available_executors> 清单里的 name）' },
        },
        required: ['name'],
      },
      execute: async (args: Record<string, unknown>) => {
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (!this.executors.forget(name)) return { ok: false, error: this.unknownExecutor(name) };
        return { ok: true, output: { name, deleted: true, ...catalogOf() } };
      },
    });
  }
}

// 服务键 'subagents' 不重复 declare——主线 ac-subagent 已占用该键（declare module
// 全局合并同键须同类型）；preview 运行时注册同名服务，消费方经 ctx.get('subagents',
// false) 软取（boot 装配面同 conversation 惯例）。cutover 后主线行退役，本行成为
// 唯一提供者。

/** 品牌单映像 exe（cr-620/624：bin/AgentChat.exe 在场即用——supervisor/宿主/壳同映像，任务管理器折一行；缺席回落 node 本体）。
 * 测试环境恒回落 node（cr-621）：品牌副本是本机构建产物，DSH 类沙箱对未知镜像
 * exe 拒写 %TEMP%（EPERM 建激活锁）——vitest 数据根多在 tmpdir，品牌面只归产品宿主。 */

/** subagent 行工厂（boot rowAssemblers 装配） */
export function makeSubagentRow(options: SubagentRowOptions): Plugin {
  return {
    name: 'shell-subagent-row',
    inject: ['tools', 'agentLoop'],
    apply(ctx: Context) {
      ctx.plugin(class extends ShellSubagentService {
        constructor(c: Context) { super(c, options); }
      });
      // ---- GUIDELINES_SUBAGENT 段（cr-881，自 ac-system-prompt 指引迁）：子 Agent 委派纪律
      //      （何时该派 / 怎么派 / 并行度与边界 / 生命周期——cr-1993 正向触发优先）；门控 = 派活工具
      //      spawn_subagent 在场（程序化形态经 widenToolsForGating 展开）。cr-1969 深度感知：会话在委托链
      //      哪一层是会话事实（诞生即定、per-run 稳定——KV 合规），按深度出文案。正文单源
      //      SUBAGENT_DISPATCH_GUIDANCE（inherit.ts），两形态同一正文、调用形态词按模式拼（cr-1992：
      //      此前程序化形态靠 SDK 版 DEFAULT_GUIDANCE 复写一份再在此特判去重，随引导归位撤除）----
      ctx.agentLoop.registerPromptSection({
        name: 'GUIDELINES_SUBAGENT',
        text: (request) => {
          const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
          if (!names.has('spawn_subagent')) return '';
          const modeToolNames = (ctx.get('tools', false) as { list(): Array<{ name: string; modeEntry?: string }> } | undefined)
            ?.list().filter((d) => d.modeEntry !== undefined).map((d) => d.name) ?? [];
          const sdk = isModeToolFace(request.tools, modeToolNames);
          // 服务缺席（行装配序）回落顶层缺省——段注册在服务之后，常态恒在场
          const svc = ctx.get('subagents', false) as { depthGuidance?(conversationId: string | undefined): { depth: number; max: number } } | undefined;
          const depth = svc?.depthGuidance?.(request.conversationId) ?? { depth: 0, max: DEFAULT_MAX_DEPTH };
          return subagentGuidanceText(depth.depth, depth.max, sdk);
        },
      }, 'ac-shell-subagent');
      // cr-1968：EXECUTORS 段只占段位与预览面，text 恒空——角色清单是会话动态量（目录随 Agent
      // 自生长变化），经 loop/before-run 指纹注入 context 行，不拼进静态 system（KV 纪律）
      ctx.agentLoop.registerPromptSection({
        name: 'EXECUTORS',
        order: 384,
        text: () => '',
        description: '执行者角色清单段位（清单经 before-run 指纹注入 <available_executors>，本段恒空）',
      }, 'ac-shell-subagent');
    },
  } satisfies Plugin;
}
