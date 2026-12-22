// ============================================================
// service.ts —— 子 Agent 服务（cr-1379 方案乙：短任务 = 父壳内 uuid 会话 + 一次 run）
//
// subagent = 本壳内的任务会话（cr-1396 E2 铸子路径退役后单形态）：
//   · spawn = 配置快照落 sessions/<uuid>/session.json + 委派域账本开卷
//     + conv.deliver 投本壳（per-门：与父的 1v1 会话互不阻塞）；
//   · send/await/stop/answer 全走 conversation 服务面（同壳同进程）；
//   · 存量铸子（E2 前的 sub- 词形 children 域）只读：list / 读历史 / delete 归档。
// ============================================================
import { widenToolsForGating } from 'ac-agents';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { listChildIds, readAgentConfig, readPluginConfigsAt, childIsArchived, ARCHIVED_FILE, writePluginConfigAt, resolveToolNames } from 'ac-agents-core';
import { isSingleSessionId, metaSessionsDir, userMetaFile, readLedger, readDomainFacts } from 'ac-ledger';
import { runDeliveryStateOf, type RunDeliveryState } from 'ac-ledger-core';
import { fitInstalledRows, type RowDescriptor } from 'ac-rowset-core';
import { effectiveToolMode } from 'ac-agents';
import { filterSpawnTools, inheritSpawnTools, convInheritOf } from './inherit.ts';
import { DEFAULT_MAX_DEPTH } from './defaults.ts';
import { deriveProgress, type SubagentProgress } from './progress.ts';
import { deliver, issueConversationId, IpcClient, type RendezvousPaths, type Envelope } from 'ac-envelope-core';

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
  /** 邮局地址（D4 target 形态：任务会话登记走宿主服务帧；缺席 = 直投形态降级） */
  postOfficeAddress?: string;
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
 * 会话实例清单条目（cr-1369 B5 / D4 双向分向）——两类同面：
 *   · child = 本壳亲生的子 Agent（铸子路径）；
 *   · task  = 任务会话（既有端点开的 uuid session，D1 target 形态）。
 * direction 表视角：'initiated'（我发起的）/ 'served'（他人向我开的）。
 */
export interface SessionInstanceEntry {
  id: string;
  kind: 'child' | 'task';
  direction: 'initiated' | 'served';
  /** 子 Agent 名称（仅 kind='child'） */
  name?: string;
  /** 对端（task：发起方/服务方；child：无） */
  partnerId?: string;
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
    ...(reply.delivery === 'unsubmitted' ? { note: '子 Agent 收束时未调 submit（未显式提交）——以上内容未经它确认，按草稿对待；需要确认交付就 send 续问并要求完成后 submit' } : {}),
    ...(reply.delivery === 'carrier-absent' ? { note: '子 Agent 会话无提交面（未装 submit 能力行）——以上内容为普通终稿，不是子 Agent 经 submit 确认的交付' } : {}),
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

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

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
  /** 邮局地址（D4 target 形态：任务会话登记走宿主服务帧；缺席 = 直投形态降级） */
  private postOfficeAddress: string | undefined;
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

  constructor(ctx: Context, options: SubagentRowOptions) {
    super(ctx, 'subagents');
    this.dataRoot = options.dataRoot;
    this.agentId = options.agentId;
    this.catalogFile = options.catalogFile;
    this.shellRows = options.shellRows;
    this.postOfficeAddress = options.postOfficeAddress;
    this.registerTool();
    // cr-1846：同壳任务 run 起 / 收束 → subagents/updated 帧。此前只有 spawn /
    // stop / delete 发帧——任务收束后前端投影的 running 徽章滞留到下一次无关
    // 刷新（会话头 chip 的运行/终态拆分、运行跟踪面板同受影响）。会话键命中
    // 同壳任务才发（isInProcessTask 缓存判据——用户会话的 run 零开销直落）；
    // run-settled 在 runSettled 之后发射，infoOf 读到的已是收束后的账本。
    this.ctx.on('loop/run-started', (request: { conversationId?: string }) => {
      if (request.conversationId !== undefined && this.isInProcessTask(request.conversationId)) {
        this.notify(request.conversationId, 'started');
      }
    });
    this.ctx.on('conversation/run-settled', (payload: { conversationId?: string }) => {
      if (payload.conversationId !== undefined && this.isInProcessTask(payload.conversationId)) {
        this.notify(payload.conversationId, 'settled');
      }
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

  /**
   * spawn target 分流（cr-1368 B4 / D1 用户裁决）：`target` 在场 = 向**既有端点**
   *（既有 Agent / 预设如 `__standard__`）开新 uuid session 并投首信——
   * 不铸身份、不物化、不派生授权（target 是注册表既有身份）：
   *   · `name` / `tools` 对 target 形态无承载面（身份名 / 行集是 agent 级）——
   *     工具面 spawn 的 target 分支同传即 fail-loud，不静默忽略；
   *   · `system` = per-session 覆写（cr-1363：不失效、不改身份）——随
   *     session.register 落 meta/sessions，服务方 run 装配时替换 CALLER 前缀、
   *     静音 PERSONA 段；
   *   · 快照面（cr-1403 P1.5 ③）：`snapshot` 可选注入（model/approval/tools/
   *     levels）——经首信封 meta 贯通，服务方壳 recordSessionOrigin 落快照
   *     （sessions/<uuid>/session.json），effectiveConfigOf 合成 run 装配面。
   *     dispatch 模板物化的承载面（P2 行内执行体用），模型面工具不透传这些词。
   *   · 无 target = 同壳任务（cr-1396 E2 后唯一路径）。
   */
  private async spawnToTarget(input: {
    target: string; task: string; system?: string; waitMs?: number;
    replyConversation?: string; signal?: AbortSignal;
    snapshot?: { model?: string; approval?: string; tools?: string[]; levels?: Record<string, string | boolean> };
  }): Promise<{ childId: string; reply?: SubagentReply }> {
    // 注册面校验：既有 Agent（含预设 id——两者同类，注册面即真相）
    const agents = this.ctx.get('agents', false) as { has(id: string): boolean } | undefined;
    if (agents?.has(input.target) !== true) {
      throw new Error('target Agent 不存在或未注册：' + input.target + '（target 须为既有 Agent 或预设 id；要新建子身份请勿传 target）');
    }
    if (input.target === this.agentId) {
      throw new Error('target 不得为本 Agent 自身（向自己开任务会话会形成自激回环）');
    }
    // 递归闸（D1/B4.4）：发起链端点查重 + 深度上限
    this.assertSpawnChain(input.target);
    const conversation = this.ctx.get('conversation', false) as
      | { deliver(agentId: string, message: string, options?: { conversationId?: string; sender?: string; source?: string; replyConversation?: string; meta?: Record<string, unknown>; delivery?: string }): Promise<unknown> }
      | undefined;
    if (conversation === undefined) throw new Error('conversation 行未装——target 形态无投递面');
    // 会话身份由发起方铸造（issueConversationId 签发单源——不新增铸词）
    const uuid = issueConversationId();
    // D4 发起方登记：元信息由发起方经宿主服务帧落盘（发起方 = 元信息写者）
    await this.registerTaskSession({ uuid, target: input.target, system: input.system, replyConversation: input.replyConversation });
    const deliverP = conversation.deliver(input.target, input.task, {
      conversationId: uuid,
      sender: this.agentId,
      source: 'agent',
      ...(input.replyConversation !== undefined ? { replyConversation: input.replyConversation } : {}),
      // system 文本随信封 meta 跨壳（cr-1380 A1 修 B4 断链：此前只落宿主
      // meta/sessions，服务方壳 session.json 读面拿不到）；systemOverride 标记
      // 保留（PERSONA 静音——服务方壳读面命中后同样会置）
      meta: {
        origin: 'task',
        // cr-1932：任务会话的投递契约由服务方壳按会话身份派生（sessionOrigin=task →
        // run.deliverable{kind:'result', via:'submit'}），不再随信封写快照 flag
        ...(input.system !== undefined ? { systemOverride: true, system: input.system } : {}),
        // 快照面（cr-1403 P1.5 ③）：模型/审批/行集/层级随首信封跨壳——
        // 服务方壳 recordSessionOrigin 落快照，effectiveConfigOf 合成装配面
        ...(input.snapshot !== undefined ? { ...snapshotMetaOf(input.snapshot) } : {}),
      },
    });
    this.notifyTargetSpawned(uuid, input.target);
    if (input.waitMs === undefined || input.waitMs <= 0) {
      void deliverP.catch((err: unknown) => {
        this.ctx.logger.warn('[subagent] target 任务投递失败（' + input.target + '/' + uuid + '）: ' + String(err));
      });
      return { childId: uuid };
    }
    await deliverP;
    // cr-1918：回执盘读服务方账本（agents/<target>/sessions/<uuid>——终稿 agent_id 是目标 Agent）
    const reply = this.lastSettledIn(path.join(this.dataRoot, 'agents', input.target, 'sessions', uuid), uuid, input.target, 0);
    return { childId: uuid, ...(reply !== null ? { reply } : {}) };
  }

  /** 任务会话登记（D4）：经宿主服务帧 session.register 落 meta/sessions/<uuid>.json。
   *  无服务帧面（CLI 直连/宿主行缺席）= 降级跳过（清单面缺席，会话本身照常工作）。 */
  private async registerTaskSession(input: { uuid: string; target: string; system?: string; replyConversation?: string }): Promise<void> {
    if (this.postOfficeAddress === undefined) return; // 无宿主服务帧面（CLI 直连）——降级：清单面缺席，会话本身照常
    const client = new IpcClient();
    try {
      await client.connect(this.postOfficeAddress);
      await client.serviceCall('session.register', {
        id: input.uuid,
        agentId: input.target,
        origin: 'agent:' + this.agentId,
        participants: [this.agentId, input.target],
        ...(input.system !== undefined ? { system: input.system } : {}),
        // cr-1846：发起会话键（工具调用所在会话）随登记落 meta——宿主 subagents/list
        // 按会话过滤任务会话行的依据（服务方壳的 session.json 快照在对方域，宿主读不到）
        ...(input.replyConversation !== undefined ? { originConversation: input.replyConversation } : {}),
      });
    } catch (err: unknown) {
      this.ctx.logger.warn('[subagent] 任务会话登记失败（' + input.uuid + '）: ' + String(err));
    } finally {
      client.close(); // 每次独立连接发毕即关（cr-656 防换代死连接）
    }
  }

  /** 任务会话变更通知（subagents/updated——前端面板刷新；id = 会话 uuid）。 */
  private notifyTargetSpawned(uuid: string, target: string): void {
    this.ctx.emit('subagents/updated', {
      id: uuid, parentId: this.agentId, name: target, status: 'ready',
      displayStatus: 'running', task: '', runs: 0, createdAt: Date.now(), updatedAt: Date.now(), deleted: false,
    } satisfies SubagentChangeInfo, 'spawned');
  }

  /** 递归闸（cr-1368 B4.4）：链 = 本会话的 session.json 读出的发起链。
   *  A 在 B 发起的 session 内再 spawn C → 链 [B, A]，target=C 不在链上 → 放行；
   *  A→B→A 链上重复 → 拒。深度上限缺省 1（settings['subagent'].maxDepth 可开——cr-1764 起进声明面：
   *  全局层「协作与委派」节 / Agent 层「行配置」分区同一键）。 */
  private assertSpawnChain(target: string): void {
    const chain = this.spawnChain();
    const maxDepth = this.maxDepth();
    if (chain.length >= maxDepth) {
      throw new Error('任务会话递归深度超限（链 ' + [...chain, this.agentId].join(' → ') + '，上限 ' + maxDepth +
        '）——如需更深的委托链，由运营者在设置「协作与委派」节（全局）或 Agent 设置「行配置」分区调高递归深度上限（settings.subagent.maxDepth）');
    }
    if (chain.includes(target)) {
      throw new Error('任务会话链已含端点 ' + target + '（链 ' + [...chain, this.agentId].join(' → ') + ' → ' + target +
        '）——递归委托会形成环，拒绝');
    }
  }

  /** 本会话（若自身是任务会话）的发起链：读本 Agent sessions/<本会话>/session.json
   *  的 origin=agent:<发起方> 逐级上溯。user 发起的会话 = 链底（[user, 本 Agent]）。 */
  private spawnChain(): string[] {
    const chain: string[] = [];
    let cursor: string | undefined = this.currentConversationId;
    let guard = 0;
    while (cursor !== undefined && guard++ < 16) {
      const origin = this.readOriginOfSession(cursor);
      if (origin === undefined || !origin.startsWith('agent:')) break;
      const parent = origin.slice('agent:'.length);
      if (parent === '' || chain.includes(parent)) break; // 环/畸形——停止上溯（断言侧仍会拒）
      chain.push(parent);
      cursor = this.conversationOfAgent(parent);
    }
    return chain;
  }

  /** Agent 级递归深度上限（settings['subagent'].maxDepth，缺省 DEFAULT_MAX_DEPTH——
   *  cr-1764 起全局层 config.json settings.subagent 经 settingsOf 合成打底，声明面可写；
   *  工作区层按发起会话键取——cr-1812：currentConversationId 即工具调用所在会话）。 */
  private maxDepth(): number {
    const agents = this.ctx.get('agents', false) as { settingsOf?(id: string, key?: string, conversationId?: string): unknown } | undefined;
    const raw = agents?.settingsOf?.(this.agentId, 'subagent', this.currentConversationId);
    const v = raw !== null && typeof raw === 'object' ? (raw as { maxDepth?: unknown }).maxDepth : undefined;
    return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : DEFAULT_MAX_DEPTH;
  }

  /** 会话元信息 origin（任务会话的发起方标记）；读不到 = undefined。 */
  private readOriginOfSession(conversationId: string): string | undefined {
    try {
      const unit = readPluginConfigsAt(path.join(this.dataRoot, 'agents', this.agentId, 'sessions', conversationId)).session as { origin?: unknown } | undefined;
      return typeof unit?.origin === 'string' && unit.origin !== '' ? unit.origin : undefined;
    } catch { return undefined; }
  }

  /** 某 Agent 当前在跑的任务会话键（递归闸上溯用——缺省无，保守取 undefined 断链）。 */
  private conversationOfAgent(_agentId: string): string | undefined {
    return this.currentConversationId;
  }

  /** spawn 入口（cr-1396 E2：铸子路径退役，恒走同壳——短任务 = 本壳内 uuid 会话 + 一次 run）。
   * replyConversation = 发起本次任务的会话键（工具调用所在的 user⇄agent
   * 会话）：同壳任务的完成回执据它投回发起会话；sync/带 waitMs 的调用不设
   * ——结果由工具返回值直接交付，无需二次唤醒。 */
  async spawnOp(input: {
    name?: string; system?: string; task: string;
    tools?: string[]; waitMs?: number; replyConversation?: string; signal?: AbortSignal;
  }): Promise<{ childId: string; reply?: SubagentReply; filtered?: string[] }> {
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
   * 授权不高于父：工具面经 filterSpawnTools 过滤，档位经 runAccess（cr-947
   * 只升不降）——无独立 auth.json 可写（子授权派生随铸子退役）。
   */
  private async spawnInProcess(
    input: { name?: string; system?: string; task: string; tools?: string[]; waitMs?: number; replyConversation?: string; signal?: AbortSignal },
    parent: ReturnType<typeof readAgentConfig> & object,
  ): Promise<{ childId: string; reply?: SubagentReply; filtered?: string[] }> {
    const shellRowIds = new Set(this.shellRows.map((r) => r.id));
    const installedIds = fitInstalledRows(this.dataRoot, 'shell', this.agentId).rows.map((r) => r.id);
    const parentRowIds = new Set([...(resolveToolNames(parent.rows) ?? []), ...installedIds]);
    let tools: string[];
    let filtered: string[] | undefined;
    if (input.tools !== undefined) {
      const { granted, rejected } = filterSpawnTools(input.tools, parentRowIds, shellRowIds);
      tools = granted;
      if (rejected.length > 0) filtered = rejected;
    } else {
      // cr-1920：继承路径物化为快照（父行集 − subagent，run-code 保留）——此前不写 tools
      // 快照 = 子吃父全量（subagent / run_code 可见、调用才拒），且 run_code 子调用投影无
      // 快照可收窄（toolFaceOf 返 undefined → 父全部工具）。物化后两条都按清单走。
      // 只取壳能力行集内的行（骨架行恒装、不经工具面授予——物化 rows 里混入的骨架 id 不进快照）
      const capabilityIds = new Set(this.shellRows.filter((r) => r.zone !== 'skeleton').map((r) => r.id));
      tools = inheritSpawnTools([...parentRowIds].filter((id) => capabilityIds.has(id)));
    }
    // 会话设置继承面（与铸子路径同源）
    const convSettings = this.ctx.get('convSettings', false) as
      | { effective(id: string): Record<string, string> }
      | undefined;
    const convOf = input.replyConversation !== undefined && convSettings !== undefined
      ? convSettings.effective(input.replyConversation)
      : {};
    // cr-1920：子的工具调用模式跟随父**生效**模式（会话覆盖 ?? Agent 档——与 effectiveToolMode
    // 同口径）：父 tc-programmatic → 子 tc-programmatic（run_code 入口在，SDK 投影按上方
    // 物化清单收窄）；父 tc-base → 子 tc-base（run_code 不进面）。继承路径专用。
    // 只固化核心三词（SessionSnapshot.toolMode 词面；生态扩展档不落——子与父同一 Agent，
    // 回落 Agent 档即等价继承）。ToolMode 是开放词（string & {} 吸收字面量），收窄走运行时集合。
    const CORE_TOOL_MODES: ReadonlySet<string> = new Set(['tc-none', 'tc-base', 'tc-programmatic']);
    const parentToolMode: string | undefined = input.tools === undefined
      ? effectiveToolMode(parent, input.replyConversation, { convSettings })
      : undefined;
    const snapshotToolMode = parentToolMode !== undefined && CORE_TOOL_MODES.has(parentToolMode) ? parentToolMode : undefined;
    const inherit = convInheritOf(convOf);
    const workspace = this.ctx.get('workspace', false) as
      | { conversationWorkspaceRoot?(cid?: string): string | null | undefined }
      | undefined;
    const anchor = workspace?.conversationWorkspaceRoot?.(input.replyConversation);
    const modelOverride = typeof convOf.model === 'string' && convOf.model !== '' ? convOf.model : undefined;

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
      tools, // 两条路径都有值：显式 = 过滤后授予；继承 = 父行集 − subagent（cr-1920）
      ...(modelOverride !== undefined ? { model: modelOverride } : {}),
      ...(input.system !== undefined ? { system: input.system } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(typeof anchor === 'string' && anchor !== '' ? { workdir: anchor } : {}),
      ...(inherit.browserLevel !== undefined ? { levels: { browser: inherit.browserLevel } } : {}),
      ...(inherit.approval !== undefined ? { approval: inherit.approval } : {}), // cr-1393：审批继承
      ...(snapshotToolMode !== undefined ? { toolMode: snapshotToolMode as 'tc-none' | 'tc-base' | 'tc-programmatic' } : {}), // cr-1920：继承路径固化父工具模式
    });
    this.inProcessTasks.add(uuid);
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
    const deliverP = conversation.deliver(this.agentId, input.task, {
      conversationId: uuid,
      sender: this.agentId,
      source: 'agent',
      ...(waitMs <= 0 && input.replyConversation !== undefined ? { replyConversation: input.replyConversation } : {}),
      meta: { origin: 'subagent' },
    });
    if (waitMs <= 0) {
      void deliverP.catch((err: unknown) => {
        this.ctx.logger.warn('[subagent] 同壳任务投递失败（' + uuid + '）：' + String(err));
      });
      return { childId: uuid, ...(filtered !== undefined ? { filtered } : {}) };
    }
    await deliverP;
    // cr-1918：回执盘读（Outcome 近似值只有文本、无提交态；settle 已落盘——终稿行 + run-end 行同源）
    const reply = this.lastSettled(uuid, this.sessionDirOf(uuid), 0);
    return { childId: uuid, ...(reply !== null ? { reply } : {}), ...(filtered !== undefined ? { filtered } : {}) };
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
      throw new Error('子 Agent 不在管理面：' + childId + '（list 查询在场清单）');
    }
    // cr-1396 E2：铸子路径退役——同壳任务投递即 conv.deliver（per-门串行化 +
    // 四模式由 conversation 状态机原生承担：async 立返 / sync 等 run 收束 /
    // steer 注入活跃 run / queue 排队，与 target 形态同一条链）。存量子
    //（sub- 词形，E2 前铸的子壳进程）无运行面——只读历史，不可再派活。
    if (!this.isInProcessTask(childId)) {
      throw new Error('存量子 Agent（' + childId + '）为旧铸子路径产物，子壳进程已退役（cr-1396）——只能 list/读历史或 delete 收割；要继续其工作请 spawn 新任务');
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
    const p = conversation.deliver(this.agentId, message, {
      conversationId: uuid,
      sender: this.agentId,
      source: 'agent',
      ...(mode === 'steer' || mode === 'queue' ? { delivery: mode } : {}),
      ...(!syncWait && replyConversation !== undefined ? { replyConversation } : {}),
      meta: { origin: 'subagent' },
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
      throw new Error('子 Agent 不在管理面：' + childId + '（list 查询在场清单）');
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
      return { state: 'archived', settled_runs, progress_available: false, progress_unavailable_reason: ARCHIVED_PROGRESS_REASON, hint: '子 Agent 已被 delete 收割（账本归档）——不可再 send/await；需要继续其工作请 spawn 新任务。' };
    }
    return { state: 'exited', settled_runs, progress_available: false, progress_unavailable_reason: LEGACY_PROGRESS_REASON, hint: '存量子 Agent 为旧铸子路径产物（子壳进程已退役，cr-1396）——不可再 send/answer；可读历史或 delete 收割；要继续其工作请 spawn 新任务。' };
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
      return { state: 'archived', settled_runs: settled, progress_available: false, progress_unavailable_reason: ARCHIVED_PROGRESS_REASON, hint: '任务已被 delete 收割（账本归档）——不可再 send/await；需要继续请 spawn 新任务。' };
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
        hint: '任务正在本壳执行（per-门独立，不阻塞父会话）——完成通知自动到达；可 stop 中止。' };
    }
    // 已收束但提问仍待答（cr-1610：等人不是 run 的状态——子提问后 run 收束，
    // 提问是会话待办）：状态如实 idle，引导面带提问载荷——answer 代答后回答
    // 唤起新 run 续跑
    const asking = this.pendingAskOf(uuid);
    if (asking !== null) {
      return { state: 'idle', settled_runs: settled, ...progressFields, interaction_id: asking.interactionId, questions: asking.questions,
        hint: '任务已发起提问并收束，等待回答——用 action=answer 逐题代答，回答到达会自动唤起它续跑；不答它不会继续。' };
    }
    return { state: 'idle', settled_runs: settled, ...progressFields,
      hint: '任务已收束（无活跃 run）——await 等不到新终稿；要继续用 send 派新任务，不再需要时 delete 收割。' };
  }

  /** 代答子 Agent 的 pending 提问（cr-729）：恒走 interactionReply 信封
   *（cr-1365 B1：控制帧 interaction-reply admin op 分支退役——在管/换管同一
   * 信封协议，子壳收信面转 durableInteraction.reply → replied 事件 → 两态
   * 分流〔run 在跑步边界注入 / 已收束唤起新 run〕全在本壳闭环）。投递结构与 sendOp 同构：在管句柄直投，死链/
   * 无句柄降级 deliver() 盘面会合。duplicate / not-found 在子侧 store 判，
   * 信封单向——父侧 status 恒 'answered'（信封投出即返回）。落 inbox =
   * 挂起方（子进程）已死、代答无消费面——fail-loud（对齐 cr-736 文案面）。 */
  async answerOp(childId: string, answers: Array<string | string[] | null>, interactionId?: string): Promise<{ interactionId: string; status: string }> {
    const asking = this.pendingAskOf(childId);
    const id = interactionId !== undefined && interactionId !== '' ? interactionId : asking?.interactionId;
    if (id === undefined) throw new Error('子 Agent 无待答提问（status 可查待答提问——子须先发起提问并收束）');
    if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（list 查询在场清单）');
    // cr-1391 F6 / cr-1396 E2：子 run 在本壳挂起等 durable 应答——**同进程同
    // store，直接 reply**（不经信封绕圈：conv 收 interactionReply 也是转
    // durableInteraction.reply，这里省掉那一跳）。replied 事件两态分流既有。
    if (!this.isInProcessTask(childId)) {
      throw new Error('存量子 Agent（' + childId + '）为旧铸子路径产物，无运行面可代答（cr-1396）');
    }
    const durable = this.ctx.get('durableInteraction', false) as
      | { reply(id: string, answer: unknown): unknown }
      | undefined;
    if (durable === undefined) throw new Error('durableInteraction 服务缺席——同壳任务无代答落点');
    durable.reply(id, { answers });
    return { interactionId: id, status: 'answered' };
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

  /** target 形态回执（cr-1918）：childId = 任务 uuid，owner = 目标 Agent（终稿 agent_id） */
  private lastSettledIn(dir: string, childId: string, owner: string, baseline: number): SubagentReply | null {
    const rows = this.settledRowsIn(dir, childId, owner);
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
   * 会话实例清单（cr-1369 B5 / D4 双向分向）：同一 Agent 域下既有「我发起的」
   * 又有「我服务的」会话——两向同面不同过滤。
   *
   *   · 我发起的 = 经宿主登记的 meta/sessions 条目（origin = agent:<本 Agent>）
   *     ∪ children 域存量（铸子路径——本壳亲生的子天然属发起方；旧 origin.json
   *     时也按发起方投影，`sub-` 词形退役为历史条目）；
   *   · 我服务的 = 本 Agent sessions/ 的 uuid 桶中，session.json origin 为
   *     agent:<其他>（既非 viewer 也非本 Agent）——即他人向我开的任务会话；
   *   · undefined = 全部（两向并集，去重）。
   */
  listSessions(direction?: 'initiated' | 'served'): SessionInstanceEntry[] {
    const out = new Map<string, SessionInstanceEntry>();
    const wantInitiated = direction === undefined || direction === 'initiated';
    const wantServed = direction === undefined || direction === 'served';
    if (wantInitiated) {
      // ① 登记面（meta/sessions 中 origin = agent:本 Agent）
      for (const m of this.readRegisteredTaskSessions()) {
        if (m.origin !== 'agent:' + this.agentId) continue;
        const partner = m.participants?.find((p) => p !== this.agentId);
        out.set(m.id, {
          id: m.id, kind: 'task', direction: 'initiated',
          ...(partner !== undefined ? { partnerId: partner } : {}),
          task: m.title ?? '', displayStatus: this.taskStatusOf(m.id),
          ...(m.createdAt !== undefined ? { createdAt: Date.parse(m.createdAt) || 0 } : {}),
          ...(m.updatedAt !== undefined ? { updatedAt: Date.parse(m.updatedAt) || 0 } : {}),
        });
      }
      // ② 同壳任务（cr-1382 C）：delegations/<uuid>/ 即「我发起的委派」——
      //    tasks 面词（delegation）与被委派方 sessions/<uuid>/ 分域，不重不漏
      for (const uuid of this.listDelegationIds()) {
        out.set(uuid, {
          id: uuid, kind: 'task', direction: 'initiated',
          task: this.delegationTaskOf(uuid),
          displayStatus: this.taskStatusOf(uuid),
        });
      }
      // ③ children 域存量（本壳亲生的子 = 我发起的；sub- 词形退役为历史条目）
      for (const e of this.listOp()) {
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
    }
    if (wantServed) {
      // ③ 本 Agent sessions/ uuid 桶中由他人（agent:<other>）发起的任务会话
      for (const m of this.readServedTaskSessions()) {
        const partner = m.origin.startsWith('agent:') ? m.origin.slice('agent:'.length) : undefined;
        out.set(m.id, {
          id: m.id, kind: 'task', direction: 'served',
          ...(partner !== undefined ? { partnerId: partner } : {}),
          task: m.title ?? '', displayStatus: this.taskStatusOf(m.id),
          ...(m.createdAt !== undefined ? { createdAt: Date.parse(m.createdAt) || 0 } : {}),
          ...(m.updatedAt !== undefined ? { updatedAt: Date.parse(m.updatedAt) || 0 } : {}),
        });
      }
    }
    return [...out.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  /** 登记面条目（meta/sessions/*.json，含 origin/participants/title） */
  private readRegisteredTaskSessions(): Array<{ id: string; origin?: string; participants?: string[]; title?: string; createdAt?: string; updatedAt?: string }> {
    const dir = metaSessionsDir(this.dataRoot);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out: Array<{ id: string; origin?: string; participants?: string[]; title?: string; createdAt?: string; updatedAt?: string }> = [];
    for (const n of names) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      const id = n.slice(0, -5);
      if (!isSingleSessionId(id)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(userMetaFile(this.dataRoot, id), 'utf-8')) as Record<string, unknown>;
        out.push({
          id,
          ...(typeof raw.origin === 'string' ? { origin: raw.origin } : {}),
          ...(Array.isArray(raw.participants) ? { participants: raw.participants.filter((p): p is string => typeof p === 'string') } : {}),
          ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
          ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
          ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
        });
      } catch { /* 损坏条目跳过 */ }
    }
    return out;
  }

  /** 服务面条目（本 Agent sessions/ 的 uuid 桶，session.json origin = agent:<他人>） */
  private readServedTaskSessions(): Array<{ id: string; origin: string; title?: string; createdAt?: string; updatedAt?: string }> {
    const root = path.join(this.dataRoot, 'agents', this.agentId, 'sessions');
    let names: string[] = [];
    try { names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
    const out: Array<{ id: string; origin: string; title?: string; createdAt?: string; updatedAt?: string }> = [];
    for (const id of names) {
      if (!isSingleSessionId(id)) continue;
      const origin = this.readOriginOfSession(id);
      if (origin === undefined || !origin.startsWith('agent:') || origin === 'agent:' + this.agentId) continue;
      out.push({ id, origin });
    }
    return out;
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
    if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（list 查询在场清单）');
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

  // —— 工具面（主线 subagent 工具 schema 平移——LLM 面恒等；误用护栏保留） ——

  private registerTool(): void {
    this.ctx.tools.register({
      name: 'subagent',
      description:
        '派出子 Agent 执行可并行的调研/验证类子任务（全新独立会话——真子进程，不接触任何接收方）。'
        + 'spawn 创建并启动首条任务（任务角色定位/专业人设/输出约束 → system 参数）；send 对已创建的子 Agent 续聊（mode：async 立即返回/sync 阻塞等回复〔超时无回执返回 status=no_reply_yet + 子状态快照〕/steer 注入进行中的 run/queue 排队到下一轮）；await 短超时收取当前结果（本质是查询动作：timeout_s 缺省 0 立即返回，落空时返回 pending + 子状态快照 state〔running/idle/exited/aborted/detached/archived〕+ progress 进度统计〔steps/tokens/tool_calls/最近步龄——账本步投影现算、四数同源，直观确认子确实在前进；progress_available=false 表示读不到（不是 0），此时看 progress_unavailable_reason〕+ hint 下一步引导——据 hint 决定续等/代答/重发/收割，勿凭猜测处置。勿设大 timeout_s 长阻塞干等：后台子完成后终稿会自动回投发起会话，拿到 pending 即收手转做其他工作，稍后短超时再查或等通知到达）；status 零等待查单个子 Agent 状态快照（同款 state + progress + hint，随时可查不打扰子运行）；list 查询（含历史）；stop 停止当前推理（保留会话，可继续 send）；delete 删除（收割——停进程并归档：会话账本保留供审计回放，从看板/list 隐去，不可再 send）。回执 result 带 submitted：true = 子已经 submit 显式交付（status=blocked 为受阻提交、artifacts 为产出物坐标）；false = 子收束时未调 submit——内容未经它确认，按草稿对待，要确认交付就 send 续问并要求完成后 submit（任务会话工具面恒有 submit，自动回投的完成回执同款标注）。'
        + '注意：本工具管理的是你私有的子 Agent 看板，子 Agent 的回复只返回给你——它不能替你向用户或其他 Agent 转达/推送/通知任何内容；要给其他 Agent 或用户发消息用 send_agent，要发群消息用 send_group。'
        + '长输出指引：预期产出长文本（报告/清单/多文件分析等）时，在输出约束里要求子 Agent 把完整产出写入文件（给明确路径），回复只报路径与要点摘要——长回复走回传通道会撞输出体积预算被截断（头尾保留、中段丢失）；需要细节时再 read 该文件（可分页无损读取）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['spawn', 'send', 'await', 'answer', 'status', 'list', 'stop', 'delete'], description: '操作（status = 零等待查单个子 Agent 状态快照：state + progress 进度 + hint）' },
          task: { type: 'string', description: '[spawn] 首条任务消息，需完整自包含（子 Agent 看不到你的会话）——把内容完整写进本参数，不要请转交式截断。任务的角色定位/专业人设/输出约束放 system 参数（固化人设，勿混进 task）。长文本产出类任务的输出约束建议写明：完整结果写入指定文件、回复只给路径+要点（长回复会被截断）。省略则仅创建不启动，之后用 send 发首条' },
          name: { type: 'string', description: '[spawn] 子 Agent 名称（仅铸子路径——与 target 同传即报错：身份名是 agent 级）' },
          tools: { type: 'array', items: { type: 'string' }, description: '[spawn] 子 Agent 可用的**行 id**清单（如 fs-tools / shell-tools / math——不是工具名 read/pwsh；传工具名会按行集过滤掉并提示）。须是你有权分派的能力的子集，越权词会被过滤；显式点名 subagent / run_code 拒绝——子 Agent 不能再派子孙。缺省不传 = 继承你的工具面（你的行集去掉 subagent；run_code 随你的工具调用模式继承——你是程序化模式则子也是，SDK 投影按继承清单收窄）；传空数组 [] = 纯推理子 Agent（零工具）。仅铸子路径——与 target 同传即报错（行集是 agent 级）' },
          target: { type: 'string', description: '[spawn] 目标 = 既有 Agent id 或预设 id（如 __standard__）：向该端点开新会话并投首条任务，不新建身份（该 Agent 直接以自己的身份与人设服务）。与 name/tools 互斥；system 对 target 形态是**本会话专属的人格覆写**（不失效、不改该 Agent 的身份）' },
          system: { type: 'string', description: '[spawn] 子 Agent 的 system prompt（人设/行为约束）。传入即固化（跨轮/跨重启）并完全接管人格语义——不继承父 Agent 的人设与 persona 配置；缺省 = 继承父' },
          subagent_id: { type: 'string', description: '[send/await/answer/stop/delete] 目标子 Agent ID（spawn 返回的 subagent_id，可 list 查询；勿凭记忆复写）' },
          message: { type: 'string', description: '[send] 给该子 Agent 的消息内容（自包含，或基于该子 Agent 已有进展的追问/补充指示）——不是给其他 Agent 或用户发消息' },
          mode: { type: 'string', enum: ['async', 'sync', 'steer', 'queue'], description: '[send] 投递语义：async（缺省）立即返回，忙时排队；sync 阻塞到消费本条消息的 run 收束并返回结果（超时无回执返回 status=no_reply_yet + 子状态快照）；steer 注入当前 run 的下一步（空闲则开新 run）；queue 排队到当前 run 收束后独立执行（async 忙时同此）' },
          timeout_s: { type: 'number', description: '[await] 短超时上限秒数（0 = 缺省立即查询不等待；小正值如 30-120 = 短暂等待新终稿，超时返回 pending + state 状态快照〔running/idle/exited/aborted/detached/archived〕+ progress 进度统计〔steps/tokens/tool_calls/最近步龄〕+ hint 下一步引导——据 hint 决定续等/代答/重发/收割，勿凭猜测处置。勿设大值长阻塞干等——后台子完成后回执自动回到本会话，拿到 pending 即收手转做其他工作；spawn 未带 wait_time 的后台子**不要**再靠 await 等终稿：await 先返回、回执再注入 = 同一份结果到两次）。子 Agent 提问后即收束（state=idle 带 interaction_id / questions）——用 action=answer 代答，回答到达自动唤起它续跑', minimum: 0 },
          answers: { type: 'array', items: { type: ['string', 'array', 'null'] }, description: '[answer] 对子 Agent pending 提问的逐题回答（与提问顺序一一对应；单选 = 选项文本或 null 跳过，多选 = 文本数组）' },
          wait_time: { type: 'number', description: '[spawn] 正值 = 阻塞等首条任务终稿、结果随本次返回值交付（秒；超时返回已转后台，回执仍会自动回到本会话，不必 await）。要「同步拿结果」用本参数——mode / timeout_s 对 spawn 无效', minimum: 0 },
          query: { type: 'string', description: '[list] 按 id/名称子串过滤' },
          all: { type: 'boolean', description: '[list] true = 列全部子 Agent（跨会话 + 无会话归属的历史条目，origin_session 字段标注发起会话）；缺省只列当前会话派生的' },
          direction: { type: 'string', enum: ['initiated', 'served'], description: '[list] 会话实例清单分向：initiated = 我发起的（子 Agent + 我向他人开的任务会话）；served = 他人向我开的任务会话。缺省按会话域列子 Agent' },
        },
        required: ['action'],
      },
      execute: async (args: Record<string, unknown>, call): Promise<ToolResult> => {
        // 当前会话键（递归闸上溯用——cr-1368 B4.4）
        this.currentConversationId = typeof call.conversationId === 'string' && call.conversationId !== '' ? call.conversationId : undefined;
        const childOf = (): string => {
          const id = String(args.subagent_id ?? '');
          if (id === '') throw new Error('缺少 subagent_id（spawn 返回值；list 可查在场清单）');
          if (replyConversation !== undefined) this.noteOrigin(id, replyConversation);
          return id;
        };
        // 发起会话键（工具在哪个会话里执行）：异步完成回执据此投回该会话
        //（不设 = 宿主直调/子 Agent 直跑，无发起会话可回——回执只落子账本）。
        const replyConversation = typeof call.conversationId === 'string' && call.conversationId !== '' ? call.conversationId : undefined;
        switch (args.action) {
          case 'spawn': {
            const task = String(args.task ?? '');
            if (/[:：]["'』」]?$/.test(task) && task.length <= 60) {
              return { ok: false, error: 'task 疑似被截断（以冒号结尾）：' + task.slice(0, 40) + '…——引导语后的正文没有出现在 task 参数里。请把完整内容一并放进 task（子 Agent 看不到你的其他参数或会话）' };
            }
            // target 形态（cr-1368 B4 / D1）：既有端点开新会话，不铸身份。
            // name / tools 无承载面（身份名 / 行集是 agent 级）——同传 fail-loud，
            // 不静默忽略。
            const target = typeof args.target === 'string' && args.target.trim() !== '' ? args.target.trim() : undefined;
            if (target !== undefined) {
              if (args.name !== undefined) return { ok: false, error: 'target 与 name 不可同传：target 形态不新建身份（被调用 Agent 用自己的身份名）——要新建子身份请去掉 target' };
              if (args.tools !== undefined) return { ok: false, error: 'target 与 tools 不可同传：target 形态的工具行集是该 Agent 的 agent 级配置——要指定工具面请去掉 target（铸子路径）' };
              const tOut = await this.spawnToTarget({
                target, task,
                ...(typeof args.system === 'string' && args.system.trim() !== '' ? { system: args.system } : {}),
                ...(Number(args.wait_time) > 0 ? { waitMs: Math.round(Number(args.wait_time) * 1000) } : {}),
                ...(replyConversation !== undefined ? { replyConversation } : {}),
              });
              const tNotes: string[] = [];
              // cr-1920：后台子的回执恒自动到本会话——await 只是超时兜底，别拿它等终稿
              //（真机：await 先返回、回执再注入 = 同一份结果到两次，且回执行 durable 进回放）
              if (tOut.reply === undefined) tNotes.push('已投递（未带 wait_time / 等待超时）——完成后回执自动回到本会话，不要再 await 等它（同一份结果会到两次）；await 仅作长时间无回执时的兜底查询，status 随时查进度');
              return {
                ok: true,
                output: {
                  subagent_id: tOut.childId,
                  status: 'created',
                  action: 'spawn',
                  target,
                  session_id: tOut.childId,
                  ...(tNotes.length > 0 ? { note: tNotes.join('；') } : {}),
                  ...(tOut.reply !== undefined ? { result: resultOf(tOut.reply) } : {}),
                },
              };
            }
            const out = await this.spawnOp({
              ...(typeof args.name === 'string' && args.name.trim() !== '' ? { name: args.name.trim() } : {}),
              ...(typeof args.system === 'string' && args.system.trim() !== '' ? { system: args.system } : {}),
              ...(Array.isArray(args.tools) ? { tools: args.tools.map((s) => String(s)) } : {}),
              task,
              ...(Number(args.wait_time) > 0 ? { waitMs: Math.round(Number(args.wait_time) * 1000) } : {}),
              ...(replyConversation !== undefined ? { replyConversation } : {}),
              ...(call.signal !== undefined ? { signal: call.signal } : {}),
            });
            const notes: string[] = [];
            if (out.filtered !== undefined) notes.push('以下 tools 词未命中你已装载的行、或不在你的授权行集内，已过滤（注意：tools 须填**行 id** 如 fs-tools / shell-tools，不是工具名 read/pwsh）：' + out.filtered.join(', '));
            // cr-1920：错位参数纠错——mode 属 send、timeout_s 属 await，对 spawn 无效。此前静默丢弃，
            // 模型自以为同步等待、实为后台，再去 await 等终稿（双份回执的源头之一）
            const misplaced: string[] = [];
            if (args.mode !== undefined) misplaced.push('mode（属 send——spawn 不接受）');
            if (args.timeout_s !== undefined) misplaced.push('timeout_s（属 await——spawn 不接受）');
            if (misplaced.length > 0) notes.push('以下参数对 spawn 无效已忽略：' + misplaced.join('、') + '——要同步等首条任务终稿请用 wait_time（秒）');
            if (out.reply === undefined) notes.push('已转后台（未带 wait_time / 等待超时）——完成后回执自动回到本会话，不要再 await 等它（同一份结果会到两次）；await 仅作长时间无回执时的兜底查询，status 随时查进度');
            return {
              ok: true,
              output: {
                subagent_id: out.childId,
                status: 'created',
                action: 'spawn',
                ...(notes.length > 0 ? { note: notes.join('；') } : {}),
                ...(out.reply !== undefined ? { result: resultOf(out.reply) } : {}),
              },
            };
          }
          case 'send': {
            const message = String(args.message ?? '');
            if (message.trim() === '') return { ok: false, error: 'send 缺少 message（给子 Agent 的消息内容——给用户/其他 Agent 发消息用 send_agent）' };
            const modeArg = args.mode;
            const mode = modeArg === 'sync' || modeArg === 'steer' ? modeArg
              : modeArg === 'queue' || modeArg === 'next-run' ? 'queue'
              : 'async';
            const childId = childOf();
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
          }
          case 'await': {
            const timeoutS = Math.max(0, Number(args.timeout_s ?? 0));
            const childId = childOf();
            const reply = await this.awaitOp(childId, timeoutS * 1000, call.signal);
            // 落空（超时/中止）：附子状态快照引导（running/idle/exited 等 + hint），不让调用方猜
            if (reply === null) return { ok: true, output: { action: 'await', status: 'pending', waited_seconds: timeoutS, ...this.childBriefOf(childId) } };
            return { ok: true, output: { action: 'await', status: 'settled', result: resultOf(reply) } };
          }
          case 'answer': {
            if (!Array.isArray(args.answers)) return { ok: false, error: 'answer 缺少 answers（与子 Agent 提问逐题对应的回答数组）' };
            const answers = args.answers.map((a: unknown) =>
              typeof a === 'string' || a === null || (Array.isArray(a) && a.every((x) => typeof x === 'string')) ? a : String(a));
            const out = await this.answerOp(
              childOf(), answers as Array<string | string[] | null>,
              typeof args.interaction_id === 'string' && args.interaction_id !== '' ? args.interaction_id : undefined,
            );
            return { ok: true, output: { action: 'answer', ...out, note: '作答已投递（子侧 store 判重/判存——重复或过期作答不报错）——子 Agent 将自动继续（run 在跑则步边界注入 / 已收束则唤起新 run）；终稿稍后 await 收取' } };
          }
          case 'status': {
            // 主动查状态（零等待）：childBriefOf 七态快照 + 进度统计 + name/pid
            //——await 落空/send 无回执的附属面独立成 action，随时可查不打扰。
            const childId = childOf();
            if (!this.ownsChild(childId)) throw new Error('子 Agent 不在管理面：' + childId + '（list 查询在场清单）');
            return {
              ok: true,
              output: {
                action: 'status',
                subagent_id: childId,
                ...this.childBriefOf(childId),
              },
            };
          }
          case 'list': {
            const query = typeof args.query === 'string' ? args.query : '';
            // cr-1369 B5（D4 双向分向）：direction = initiated（我发起的）/ served
            //（他人向我开的任务会话）；缺省两向并集。all 保留为跨会话全量语义。
            const direction = args.direction === 'initiated' || args.direction === 'served' ? args.direction : undefined;
            if (direction !== undefined) {
              const sessions = this.listSessions(direction)
                .filter((e) => query === '' || e.id.includes(query) || (e.name ?? '').includes(query));
              return {
                ok: true,
                output: {
                  action: 'list', direction, total: sessions.length,
                  sessions: sessions.map((e) => ({
                    id: e.id, kind: e.kind, direction: e.direction,
                    ...(e.name !== undefined ? { name: e.name } : {}),
                    ...(e.partnerId !== undefined ? { partner_id: e.partnerId } : {}),
                    ...(e.originSessionId !== undefined ? { origin_session: e.originSessionId } : {}),
                    task: e.task, displayStatus: e.displayStatus,
                    ...(e.createdAt !== undefined ? { createdAt: e.createdAt } : {}),
                    ...(e.updatedAt !== undefined ? { updatedAt: e.updatedAt } : {}),
                  })),
                },
              };
            }
            // 会话域过滤（cr-738 域；cr-1197 收紧）：缺省只列当前会话派生的子；
            // all = 全量（跨会话与无键历史经 all 管理——防孤儿不进缺省面）
            const scope = args.all === true || typeof call.conversationId !== 'string' || call.conversationId === ''
              ? undefined
              : call.conversationId;
            const entries = this.listOp(scope).filter((e) => query === '' || e.childId.includes(query) || (e.name ?? '').includes(query));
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
          case 'stop': {
            const out = await this.stopOp(childOf());
            return { ok: true, output: { action: 'stop', stopped: out.stopped, note: out.stopped ? '已请求中止当前 run（收束 interrupted，实体保留）' : '无活跃 run（或子壳已退出）' } };
          }
          case 'delete': {
            const out = await this.deleteOp(childOf());
            return { ok: true, output: { action: 'delete', deleted: out.deleted } };
          }
          default:
            return { ok: false, error: '未知 action：' + String(args.action) };
        }
      },
    });
  }
}

// 服务键 'subagents' 不重复 declare——主线 ac-subagent 已占用该键（declare module
// 全局合并同键须同类型）；preview 运行时注册同名服务，消费方经 ctx.get('subagents',
// false) 软取（boot 装配面同 conversation 惯例）。cutover 后主线行退役，本行成为
// 唯一提供者。

/** 任务会话快照注入面（cr-1403 P1.5 ③）：model/approval/tools/levels——
 *  dispatch 模板物化（P2 行内执行体）与 spawnToTarget 消费同形。 */
export type SessionSpawnSnapshot = { model?: string; approval?: string; tools?: string[]; levels?: Record<string, string | boolean> };

/** 快照面 → 信封 meta 词（cr-1403 P1.5 ③）：只搬运四键——值校验在落盘
 *  读面（recordSessionOrigin 落快照时窄化），此处纯搬运（发起方 = 受信层）。
 *  P2 行内执行体（dispatch 模板物化）与 spawnToTarget 同源复用。 */
export function snapshotMetaOf(s: SessionSpawnSnapshot): Record<string, unknown> {
  return {
    ...(s.model !== undefined ? { model: s.model } : {}),
    ...(s.approval !== undefined ? { approval: s.approval } : {}),
    ...(s.tools !== undefined ? { tools: s.tools } : {}),
    ...(s.levels !== undefined ? { levels: s.levels } : {}),
  };
}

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
      // ---- GUIDELINES_SUBAGENT 段（cr-881，自 ac-system-prompt 指引迁）：
      //      并行子任务（派发克制/续用优先/mode 决策/止损清理）；门控 = subagent 在场 ----
      ctx.agentLoop.registerPromptSection({
        name: 'GUIDELINES_SUBAGENT',
        text: (request) => {
          const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
          if (!names.has('subagent')) return '';
          // cr-1819 瘦身：action / system / task / mode 词形住工具参数描述（[action]
          // 前缀映射型，模型面恒不截）；段只留派发克制 / 续用优先 / 止损 / 评审纪律
          return '并行子任务：独立、可并行的子任务用 subagent 派出、await 收结果；同时活跃的子 Agent 保持少数（先派一个看质量与进度，确有需要再逐步补派），不要一次性铺开多个；补充指示或追问续聊既有子 Agent（保留上下文，优先续用而非新开），跑偏的 stop 及时止损、不再需要的 delete。若后续步骤依赖其输出，则不适合派出。审查/评审类任务先报发现（按严重度排序、带文件行号），无发现时明说并报残余风险，再给综述。读特定文件/小范围搜索不起 subagent，直接用 read/glob/grep 更快。';
        },
      }, 'ac-shell-subagent');
    },
  } satisfies Plugin;
}
