// ============================================================
// ac-goal —— 长期目标（ctx.goals）：goal-round 驱动 + goal 工具
//
// 定位（对齐现代 harness 语义，DSH goal-round-driver 同款）：goal 不是
// 被动状态记录，是**驱动指令**——登记后宿主自动逐轮推进，直到模型判
// 定达成（completed）或受阻（blocked）才停：
//   · loop/after-run 监听：本桶有 active 目标且 run 正常收束
//     （finish=stop/max-steps）→ conversation.deliver(source:'event')
//     投递下一轮【goal-round N/M】消息（sender=Agent 自身，同 timer
//     自会话姿势）；异常收束（error/interrupted）→ 自动暂停（防打断
//     后又自己跑起来）。
//   · 等待态门（cr-1050）：收束时本 Agent 有活跃 job/busy 子 Agent →
//     暂缓开新轮——完成通知回投唤醒的 run 收束点再评估，门开即投
//     （owner 自杀形态无通知，由 job/settled 监听补位；该会话有在途
//     run 时补位挂到门收口点，cr-1695）。
//   · 轮次记账：goal-round run（信封 meta[GOAL_ROUND_META]）收束时
//     roundsDone+1；达到 maxRounds（创建时可设，缺省 20，上限 200）
//     → 自动暂停并注明。MAX_AUTO_WAKES 只约束单 deliver 链内的
//     next-turn 消费——跨轮链的防自激由 maxRounds 承担。
//   · 状态到达模型的通道 = **消息面**（goal-round 事件消息 + 工具调用
//     及结果的历史行），**不改写 system**——目标/待办状态逐轮变化，
//     system 注入会使 [system+tool schema] 前缀每轮失效（KV cache 全
//     miss）；消息面追加只扩展前缀尾部（M21/D4 同口径，system 恒定）。
//
// 状态归属（对齐 ac-memory 键规约）：
//   · 桶键 = conversationId ?? agentId——目标随会话桶走：1v1 对话、
//     群、独立会话（sid）、Agent 自会话（a~a）各一份，互不串扰
//     （预设 __standard__ 服务全部 singles，按 sid 分桶即天然隔离）；
//   · 持久化归 ac-agent-store（ADR-5：entry key 'goal'，单 entry 存
//     该 Agent 全部桶；桶数上限 32 按 updatedAt 淘汰，防无界增长）；
//   · 同一桶至多一个未完成目标（current）——完成即入 history（上限 20）。
//
// 工具面（repo 惯例：单工具 + action 枚举，参照 ac-timer-tools）：
//   goal(action=create/get/update/delete) —— create 登记（objective 一句话
//   可判完成 + max_rounds 轮次预算）；update 支持 objective 编辑、
//   status 流转（active 恢复并清 autoPausedReason / paused 暂停（停
//   轮）/ blocked 受阻[必填 blocked_reason] / completed 收口入历史）与
//   max_rounds/note 调整；delete 删除当前目标（放弃，不入历史——UI
//   删除口同款语义）。
//
// 停推进留工具 = goal status='paused'（数据面状态流转——cr-794 软门
// 退役后唯一停轮面；行出集 = 工具与推进一起消失）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import { ARCHIVE_RUN_ORIGIN, isArchiveReviewRun } from 'ac-core-utils'; // 机制 run 标记——cr-318 下沉纯库（归档整理 run 成因词）
import type { LoopRunResult } from 'ac-agent-loop';
import type {} from 'ac-jobs'; // job/settled 事件类型锚定（cr-1050 等待门再评估）

/** 目标状态：active 推进中（开轮）/ paused 已暂停（停轮）/ blocked 受阻 / completed 已达成（终态入 history） */
export type GoalStatus = 'active' | 'paused' | 'completed' | 'blocked';

/** 目标记录（current 恒非终态；终态移入桶内 history） */
export interface GoalRecord {
  id: string;
  objective: string;
  status: GoalStatus;
  /** 进展备注（创建/更新可写） */
  note?: string;
  /** status='blocked' 必填：具体阻塞条件 */
  blockedReason?: string;
  /** 宿主自动暂停的原因（轮次上限/异常收束；resume 即清除） */
  autoPausedReason?: string;
  /** 已完成的 goal-round 数（轮 run 收束时 +1） */
  roundsDone?: number;
  /** 轮次预算上限（缺省 20；达到即自动暂停） */
  maxRounds?: number;
  createdAt: string;
  updatedAt: string;
  /** status='completed' 时存在 */
  completedAt?: string;
}

/** 会话桶内的目标状态 */
export interface GoalBucket {
  /** 未完成目标（至多一个；缺省 = 无） */
  current?: GoalRecord;
  /** 已达成目标（完成序；上限 20） */
  history: GoalRecord[];
  updatedAt: string;
}

/** agentStore entry 'goal' 的持久形态（单 entry 存该 Agent 全部桶） */
export interface GoalStore {
  version: 1;
  buckets: Partial<Record<string, GoalBucket>>;
}

/** 快照（get 输出；只读副本） */
export interface GoalSnapshot {
  current?: GoalRecord;
  history: GoalRecord[];
}

/** goal 更新补丁（undefined 字段 = 保持不变；note='' = 清除） */
export interface GoalUpdatePatch {
  objective?: string;
  note?: string;
  status?: GoalStatus;
  blockedReason?: string;
  /** 轮次预算（编辑面：达到上限自动暂停；1-200） */
  maxRounds?: number;
}

/** goal-round 信封 meta 键（M20 机制标记透明通道同款；值 = 轮号） */
const GOAL_ROUND_META = 'goal-round';

/** agentStore entry key（param-case；机制数据归 agent-store 唯一写口） */
const GOAL_ENTRY_KEY = 'goal';
/** 桶数上限（按 updatedAt 淘汰最旧） */
const MAX_BUCKETS = 32;
/** 桶内 history 上限 */
const MAX_HISTORY = 20;
/** objective 长度上限 */
const MAX_OBJECTIVE = 2000;
/** 轮次预算缺省 / 硬上限 */
const DEFAULT_MAX_ROUNDS = 20;
const HARD_MAX_ROUNDS = 200;

let goalSeq = 0;

function newGoalId(): string {
  goalSeq = (goalSeq + 1) % 10_000;
  return `goal-${Date.now().toString(36)}-${goalSeq}`;
}

function isGoalStatus(v: unknown): v is GoalStatus {
  return v === 'active' || v === 'paused' || v === 'completed' || v === 'blocked';
}

/** 门收口再评估挂号键（cr-1695）：owner × 会话桶——NUL 分隔（端点 / 会话键词表不含该字符） */
function recheckKeyOf(agentId: string, conversationId: string): string {
  return agentId + '\u0000' + conversationId;
}

/**
 * goal-round 投递消息（状态经消息面到达模型）。
 * DSH 同款单块形态（dsh-goal-round-driver prompt 模板）：
 *   · <goal_round> 标签块——机器可解析的续行标记；
 *   · Objective 经 JSON.stringify——多行/类标签目标保持**数据**形态
 *     （内联拼接会让目标文本伪装成指令）；
 *   · 固定一段常驻指令：权威信息源 + 取证后收口 + 未完成保持推进；
 *     生命周期细节（blocked 阈值/completed 语义）住在 goal 工具描述里，
 *     轮消息不重复。
 * 无备注接力（DSH 同款）：跨轮连续性由会话历史承载（工具调用/结果
 * 持久在场）；note 仍是 goal 字段（UI/get 可见），不随轮消息回注。
 */
function renderGoalRoundMessage(goal: GoalRecord, round: number): string {
  const max = goal.maxRounds ?? DEFAULT_MAX_ROUNDS;
  return [
    '<goal_round>',
    `Objective: ${JSON.stringify(goal.objective)}`,
    `Round: ${round}/${max}`,
    '',
    '在本会话内继续朝目标推进。以当前工作区、工具结果与持久会话状态为准——检查它们，不要假设早前叙述仍然成立。做出实质进展并验证结果。宣称完成前，先收集整个目标已达成的证据，读取当前目标并标记完成；仍有工作未完成则保持目标 active 留待下一轮。报告受阻前遵循 goal 工具的受阻策略。',
    '</goal_round>',
  ].join('\n');
}

/**
 * 盘读投影（cr-824 读面搬迁批一）：entries/goal.json 原始形态 → 会话桶快照。
 * 宿主读面（face-shell goal/get 盘直读）与壳内服务共用同一投影——单源禁漂移。
 * store 缺席/损坏（readEntry 语义）= 空快照（history: []，无 current）。
 */
export function goalSnapshotOf(store: unknown, conversationId: string): GoalSnapshot {
  const buckets = typeof store === 'object' && store !== null
    ? (store as GoalStore).buckets
    : undefined;
  const bucket = typeof buckets === 'object' ? buckets[conversationId] : undefined;
  if (bucket === undefined || typeof bucket !== 'object' || !Array.isArray(bucket.history)) {
    return { history: [] };
  }
  return {
    ...(bucket.current ? { current: { ...bucket.current } } : {}),
    history: bucket.history.map((g) => ({ ...g })),
  };
}

/** conversation 服务最小形状（结构性；经 ctx.get root-traced 解析——deliver 深链）。
 *  goal-round 是事件（cr-1520 C6）：deliver 只传 origin + 会话键 + 轮次 meta——
 *  此前 goalRoundSender 凑「桶对端」作 sender 是为让 CONVERSATION 段的对话对象行
 *  不随轮次翻转（KV 前缀）；该段自 cr-1520 A6 起只读会话键，凑法失去理由。 */
interface ConversationLike {
  deliver(
    agentId: string,
    inbound: string,
    options: { origin: 'goal'; conversationId: string; meta?: Record<string, unknown>; requestId?: string },
  ): Promise<unknown>;
  /** 单会话门活跃判定（cr-1390 F3）：该会话键是否有在途 run——补位点选择（cr-1695） */
  isRunActive?(conversationId: string): boolean;
  /** 撤销 next-turn 排队条目（cr-1903：目标离开 active 时撤销尚未消费的 goal-round） */
  removeQueued?(id: string): boolean;
}

/**
 * 等待态查询面（cr-1050 等待门）：可选服务软依赖——行缺席 = 无等待态，
 * 照常投递（降级良定义）。判据 = 查询时刻的即时状态，不做持续等待：
 * job/子 Agent 的完成通知会回投发起会话并驱动新 run，其收束点再次
 * 评估本门——门在通知驱动的收束时刻自然重开，链路自洽不滞死。
 */
interface WaitStateLookup {
  /** 后台任务注册中心（ac-jobs）：本 Agent 名下是否有 running/stopping 任务 */
  jobs?: { list(ownerAgentId?: string): Array<{ status: string }> };
  /** 子 Agent 服务（ac-shell-subagent）：是否有 busy 子在跑 */
  subagents?: { listOp?(conversationId?: string): Array<{ busy: boolean; status: string }> };
}

/** 本 Agent 是否有在途等待态（活跃 job / busy 子 Agent）——cr-1050 */
function activeWaitOf(ctx: Context, agentId: string, conversationId: string): string | undefined {
  const jobs = ctx.get('jobs', false) as WaitStateLookup['jobs'] | undefined;
  if (jobs !== undefined) {
    const active = jobs.list(agentId).filter((j) => j.status === 'running' || j.status === 'stopping');
    if (active.length > 0) return `${active.length} 个后台任务在途（job list 可查）`;
  }
  const subs = ctx.get('subagents', false) as WaitStateLookup['subagents'] | undefined;
  if (subs?.listOp !== undefined) {
    const busy = subs.listOp(conversationId).filter((e) => e.busy && e.status !== 'exited');
    if (busy.length > 0) return `${busy.length} 个子 Agent 仍在执行（subagent list 可查）`;
  }
  return undefined;
}

export class GoalsService extends Service {
  /** 门收口再评估挂号（cr-1695）：job/settled 补位时该会话有在途 run 的桶键集——conversation/run-settled 兑现即摘 */
  private readonly gateRecheck = new Set<string>();
  /** 已投递尚未消费的 goal-round requestId（cr-1903）：目标离开 active 时经 conversation.removeQueued 撤销 */
  private readonly pendingRounds = new Map<string, Set<string>>();

  constructor(ctx: Context) {
    super(ctx, 'goals');

    // goal-round 驱动：run 收束 → 未达成的 active 目标自动开下一轮。
    this.ctx.on('loop/after-run', (request, result) => {
      void this.maybeContinue(request.agent, request.conversationId, request.meta, request.origin, request.runId, result);
    }, { description: 'goal-round 驱动：未达成目标自动续跑下一轮（异常/上限自动暂停）' });

    // 过期 goal-round 拦截（cr-1903）：排队期间目标已暂停/完成/删除（或换代后残留的
    // 轮信）→ before-run 否决本轮——不调模型、不空转。撤销排队是主路径，本闸兜底
    // 撤销竞态与壳重放。
    this.ctx.on('loop/before-run', (call, next) => {
      const meta = call.request.meta;
      if (meta?.[GOAL_ROUND_META] === undefined) return next();
      const agentId = call.request.agent;
      const conversationId = call.request.conversationId;
      if (agentId === undefined || conversationId === undefined) return next();
      const goal = this.currentOf(agentId, conversationId);
      if (goal !== undefined && goal.status === 'active') return next();
      this.consumePending(agentId, conversationId, call.request.runId);
      this.ctx.logger.info('[goals] 否决过期 goal-round run（conv=%C，goal=%C）', conversationId, goal?.status ?? '无目标');
      const result: LoopRunResult = {
        steps: [], text: '', finish: 'veto',
        usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
      };
      return Promise.resolve(result);
    }, { description: '过期 goal-round 拦截：目标非 active 时否决已排队的 goal-round run（暂停/完成/删除即时生效，不空转）' });

    // 等待门再评估（cr-1050）：job 收束 = 等待清除。只在 wakeup 不通知的
    // 形态（owner 自杀：killedBy='owner' 且非 failed——接收者即制造者，
    // 无完成通知可依赖）由本面补位投轮；正常完成的通知 run 收束会重新
    // 评估等待门（after-run 主路径），此处再投只会 steer 注入通知 run——
    // 不计轮数、白耗一轮执行，故收窄到缺口形态。
    // cr-1695：补位点 = 该会话无在途 run 的时刻。owner 自杀发生在本会话
    // 一个 run 的工具步内——run 在途时投轮只会排进它后面的 next-turn
    // 队列，而该 run 收束点的 after-run 主路径还会再投一轮：每 kill 一次
    // 多积一条同号轮信，逐条被链跑消费成整轮执行（2026-12-10 实证：一个
    // run 内 kill 5 次，排队积起 5 条 goal_round）。在途 run 在场 → 挂到
    // conversation/run-settled（门已收口、链跑已尽）再评估——既不与
    // after-run 重复，也不丢「after-run 已评估过门、job 才收束」的唤醒。
    this.ctx.on('job/settled', (job) => {
      const owner = job.ownerAgentId;
      if (owner === undefined) return;
      if (!(job.killedBy === 'owner' && job.status !== 'failed')) return;
      const conversationId = job.conversationId ?? owner + '~' + owner;
      const conversation = this.ctx.get('conversation', false) as ConversationLike | undefined;
      if (conversation?.isRunActive?.(conversationId) === true) {
        this.gateRecheck.add(recheckKeyOf(owner, conversationId));
        this.ctx.logger.info('[goals] goal-round 补位挂门收口（conv=%C，job=%C）：会话有在途 run——其收束点自会评估等待门', conversationId, job.id);
        return;
      }
      void this.deliverNextRound(owner, conversationId);
    }, { description: 'owner 自杀形态 job 收束后补位续投 goal 下一轮（会话有在途 run 则挂门收口点）' });
    this.ctx.on('conversation/run-settled', (payload: { agentId: string; conversationId: string }) => {
      if (!this.gateRecheck.delete(recheckKeyOf(payload.agentId, payload.conversationId))) return;
      void this.deliverNextRound(payload.agentId, payload.conversationId);
    }, { description: '门收口补位：挂起的等待门再评估在此兑现（此刻无在途 run，轮信直达 run 不排队）' });
  }

  // ============================================================
  // 驱动（after-run → 下一轮投递 / 自动暂停）
  // ============================================================

  private async maybeContinue(
    agentId: string | undefined,
    conversationId: string | undefined,
    meta: Record<string, unknown> | undefined,
    origin: string | undefined,
    runId: string | undefined,
    result: LoopRunResult,
  ): Promise<void> {
    try {
      if (agentId === undefined || conversationId === undefined) return; // 子 Agent / loop 直连无桶
      // 机制 run 不推进目标：bench / 旧三不（archive-review 键）与归档整理 run
      //（cr-1189 起标记为 archive-review-request + origin=archive；cr-1903：此前只认
      //  archive-review 键，整理轮收束被当成普通 run 续投——同轮号重复入队）
      if (isArchiveReviewRun(meta) || origin === ARCHIVE_RUN_ORIGIN || meta?.origin === ARCHIVE_RUN_ORIGIN) return;
      const goal = this.currentOf(agentId, conversationId);
      if (!goal || goal.status !== 'active') return; // 无目标 / 暂停 / 受阻：不驱动

      // 轮次记账：本 run 是 goal-round → roundsDone + 1
      let roundsDone = goal.roundsDone ?? 0;
      if (meta?.[GOAL_ROUND_META] !== undefined) {
        roundsDone += 1;
        this.setRounds(agentId, conversationId, roundsDone);
        this.consumePending(agentId, conversationId, runId);
      }

      if (result.finish !== 'completed' && result.finish !== 'max-steps') {
        // 异常收束（error/interrupted；veto = 被 before-run 拦截不动）：
        // 自动暂停——防"用户打断后又自己跑起来"
        this.autoPause(agentId, conversationId, `第 ${roundsDone + 1} 轮异常收束（finish=${result.finish}）`);
        return;
      }

      const maxRounds = goal.maxRounds ?? DEFAULT_MAX_ROUNDS;
      if (roundsDone >= maxRounds) {
        this.autoPause(agentId, conversationId, `已达轮次上限（${maxRounds}）——用 goal(action="update", status="active") 恢复或 completed 收口`);
        return;
      }

      await this.deliverNextRound(agentId, conversationId);
    } catch (err: unknown) {
      this.ctx.logger.error('[goals] goal-round 驱动失败: %C', String(err));
    }
  }

  /**
   * 投递下一轮 goal-round（无目标/非 active/有等待态 = 静默不投）。
   * after-run 主路径与 job/settled 再评估（即时 / 门收口点，cr-1695）共用——等待门判定单源。
   */
  private async deliverNextRound(agentId: string, conversationId: string): Promise<void> {
    try {
      const goal = this.currentOf(agentId, conversationId);
      if (!goal || goal.status !== 'active') return;

      // 等待态门（cr-1050）：本 run 刚派生的后台任务/子 Agent 仍在途时
      // 暂缓开新轮——上一轮成果未收口就催新轮，模型只能空转或重复派活。
      // 不阻塞：完成通知回投发起会话 → 唤醒 run → 其收束点再次评估本门，
      // 门开即投。行缺席（ctx.get 落空）= 无等待态，照常投递。
      const wait = activeWaitOf(this.ctx, agentId, conversationId);
      if (wait !== undefined) {
        this.ctx.logger.info('[goals] goal-round 暂缓（conv=%C）：%C——等待完成通知唤醒后续推', conversationId, wait);
        return;
      }

      // conversation 经行 inject 声明（硬依赖——驱动闭环离开会话机无意义，
      // cr-765）；运行时经 ctx.get 解析（跨服务方法调用纪律），空判仅防
      // 卸载竞态窗口，不再是「会话行缺席静默丢轮」的降级口
      const conversation = this.ctx.get('conversation', false) as ConversationLike | undefined;
      if (conversation === undefined) return;
      const maxRounds = goal.maxRounds ?? DEFAULT_MAX_ROUNDS;
      const round = (goal.roundsDone ?? 0) + 1;
      const requestId = 'goal-round-' + crypto.randomUUID();
      this.ctx.logger.info('[goals] goal-round %C/%C → %C（conv=%C）', String(round), String(maxRounds), goal.id, conversationId);
      // 先挂号再投递（cr-1903）：暂停/完成/删除时按 requestId 撤销排队中的轮信
      this.trackPending(agentId, conversationId, requestId);
      try {
        await conversation.deliver(agentId, renderGoalRoundMessage(goal, round), {
          origin: 'goal', // 因果机器 = goal 轮（cr-1520 C6：信封 origin 直通 run 成因）
          conversationId,
          requestId,
          meta: { [GOAL_ROUND_META]: round }, // 轮次记账键（maybeContinue 收束点读）
        });
      } catch (err: unknown) {
        this.untrackPending(agentId, conversationId, requestId);
        throw err;
      }
    } catch (err: unknown) {
      this.ctx.logger.error('[goals] goal-round 投递失败: %C', String(err));
    }
  }

  /** goal-round requestId 挂号（cr-1903） */
  private trackPending(agentId: string, conversationId: string, requestId: string): void {
    const key = recheckKeyOf(agentId, conversationId);
    let ids = this.pendingRounds.get(key);
    if (ids === undefined) {
      ids = new Set();
      this.pendingRounds.set(key, ids);
    }
    ids.add(requestId);
  }

  /** 单条摘号（撤销 / 已消费 / 投递失败） */
  private untrackPending(agentId: string, conversationId: string, requestId: string): void {
    const key = recheckKeyOf(agentId, conversationId);
    const ids = this.pendingRounds.get(key);
    if (ids === undefined) return;
    ids.delete(requestId);
    if (ids.size === 0) this.pendingRounds.delete(key);
  }

  /** 按 runId 摘号（runId 形 = 'run-' + requestId） */
  private consumePending(agentId: string, conversationId: string, runId: string | undefined): void {
    if (runId === undefined || !runId.startsWith('run-')) return;
    this.untrackPending(agentId, conversationId, runId.slice('run-'.length));
  }

  /** 目标离开 active（暂停/受阻/完成/删除/自动暂停）→ 撤销尚未消费的 goal-round（cr-1903） */
  private discardPending(agentId: string, conversationId: string): void {
    const key = recheckKeyOf(agentId, conversationId);
    const ids = this.pendingRounds.get(key);
    if (ids === undefined) return;
    this.pendingRounds.delete(key);
    const conversation = this.ctx.get('conversation', false) as ConversationLike | undefined;
    if (conversation?.removeQueued === undefined) return;
    let removed = 0;
    for (const id of ids) {
      if (conversation.removeQueued(id) === true) removed += 1;
    }
    if (removed > 0) {
      this.ctx.logger.info('[goals] 目标已离开 active——撤销排队中的 goal-round %C 条（conv=%C）', String(removed), conversationId);
    }
  }

  /** 轮次记账写口（只动 roundsDone/updatedAt，不触碰其余字段） */
  private setRounds(agentId: string, key: string, roundsDone: number): void {
    const store = this.loadStore(agentId);
    const bucket = store.buckets[key];
    if (!bucket?.current) return;
    bucket.current = { ...bucket.current, roundsDone, updatedAt: new Date().toISOString() };
    bucket.updatedAt = bucket.current.updatedAt;
    this.saveStore(agentId, store);
  }

  /** 宿主自动暂停（轮次上限/异常收束）：paused + autoPausedReason（note 不动） */
  private autoPause(agentId: string, key: string, reason: string): void {
    const store = this.loadStore(agentId);
    const bucket = store.buckets[key];
    if (!bucket?.current || bucket.current.status !== 'active') return;
    const now = new Date().toISOString();
    bucket.current = { ...bucket.current, status: 'paused', autoPausedReason: reason, updatedAt: now };
    bucket.updatedAt = now;
    this.saveStore(agentId, store);
    this.discardPending(agentId, key);
    this.ctx.logger.info('[goals] 目标自动暂停: %C', reason);
  }

  // ============================================================
  // 桶读写（agentStore entry 'goal'；读改写全量落盘，原子性由 store 保证）
  // ============================================================

  private loadStore(agentId: string): GoalStore {
    const stored: unknown = this.ctx.agentStore.readEntry<GoalStore>(agentId, GOAL_ENTRY_KEY);
    if (typeof stored !== 'object' || stored === null || !('buckets' in stored)
      || typeof (stored as GoalStore).buckets !== 'object') {
      return { version: 1, buckets: {} };
    }
    return stored as GoalStore;
  }

  private saveStore(agentId: string, store: GoalStore): void {
    // 桶淘汰：超上限按 updatedAt 淘汰最旧（防无界增长）
    const keys = Object.keys(store.buckets);
    if (keys.length > MAX_BUCKETS) {
      const sorted = keys.sort((a, b) =>
        (store.buckets[a]?.updatedAt ?? '') < (store.buckets[b]?.updatedAt ?? '') ? -1 : 1);
      for (const k of sorted.slice(0, keys.length - MAX_BUCKETS)) delete store.buckets[k];
    }
    this.ctx.agentStore.saveEntry(agentId, GOAL_ENTRY_KEY, store);
  }

  /** 桶键校验（空键拒绝；键为 JSON 字段非文件名，无路径词法约束） */
  private assertKey(agentId: string, key: string): void {
    if (!agentId) throw new Error('缺少 agentId（goal 状态按 Agent × 会话桶归属）');
    if (!key) throw new Error('缺少会话桶键（conversationId ?? agentId）');
  }

  // ============================================================
  // 查询 API
  // ============================================================

  /** 桶快照（current + history；只读副本）——投影单源 goalSnapshotOf（cr-824） */
  snapshot(agentId: string, key: string): GoalSnapshot {
    this.assertKey(agentId, key);
    return goalSnapshotOf(this.loadStore(agentId), key);
  }

  /** 当前未完成目标（无 → undefined）——同投影单源 */
  currentOf(agentId: string, key: string): GoalRecord | undefined {
    this.assertKey(agentId, key);
    return goalSnapshotOf(this.loadStore(agentId), key).current;
  }


  // ============================================================
  // 写 API（域规则违反抛错——工具面由 ac-tools 收敛为 { ok:false, error }）
  // ============================================================

  /** 登记目标（同桶已有未完成目标 → 抛错：先收口或换会话） */
  create(agentId: string, key: string, objective: string, note?: string, maxRounds?: number): GoalRecord {
    this.assertKey(agentId, key);
    const text = objective.trim();
    if (!text) throw new Error('objective 不能为空（一句话、可判完成）');
    if (text.length > MAX_OBJECTIVE) throw new Error(`objective 过长（上限 ${MAX_OBJECTIVE} 字符）`);
    const rounds = Math.floor(maxRounds ?? DEFAULT_MAX_ROUNDS);
    if (!Number.isFinite(rounds) || rounds < 1 || rounds > HARD_MAX_ROUNDS) {
      throw new Error(`max_rounds 非法（1-${HARD_MAX_ROUNDS}，缺省 ${DEFAULT_MAX_ROUNDS}）`);
    }
    const store = this.loadStore(agentId);
    const bucket = store.buckets[key] ?? { history: [], updatedAt: new Date().toISOString() };
    if (bucket.current) {
      throw new Error(
        `本会话已有未完成目标 "${bucket.current.objective}"（id=${bucket.current.id}，状态 ${bucket.current.status}）——先 goal(action="update", status="completed"|"blocked") 收口再开新目标`,
      );
    }
    const now = new Date().toISOString();
    const record: GoalRecord = {
      id: newGoalId(),
      objective: text,
      status: 'active',
      maxRounds: rounds,
      createdAt: now,
      updatedAt: now,
      ...(note && note.trim() ? { note: note.trim() } : {}),
    };
    store.buckets[key] = { ...bucket, current: record, updatedAt: now };
    this.saveStore(agentId, store);
    return { ...record };
  }

  /**
   * 更新当前目标（无目标 → 抛错）。支持 objective 编辑、note 备注、
   * maxRounds 轮次预算、status 流转；status='completed' → 设 completedAt
   * 并移入 history（桶回到无目标态，驱动停止）；status='blocked' 必填
   * blockedReason；status='active'（恢复）→ 清 autoPausedReason 并重新开轮。
   */
  update(agentId: string, key: string, patch: GoalUpdatePatch): GoalRecord {
    this.assertKey(agentId, key);
    const store = this.loadStore(agentId);
    const bucket = store.buckets[key];
    if (!bucket?.current) {
      throw new Error('本会话尚无未完成目标——先 goal(action="create", objective=...) 登记');
    }
    const goal = { ...bucket.current };
    const hasObjective = typeof patch.objective === 'string';
    const hasNote = typeof patch.note === 'string';
    const hasStatus = patch.status !== undefined;
    const hasMaxRounds = patch.maxRounds !== undefined;
    if (!hasObjective && !hasNote && !hasStatus && patch.blockedReason === undefined && !hasMaxRounds) {
      throw new Error('update 缺少可更新字段（objective / note / status / blocked_reason / max_rounds）');
    }
    if (hasObjective) {
      const text = patch.objective!.trim();
      if (!text) throw new Error('objective 不能为空');
      if (text.length > MAX_OBJECTIVE) throw new Error(`objective 过长（上限 ${MAX_OBJECTIVE} 字符）`);
      goal.objective = text;
    }
    if (hasNote) {
      const text = patch.note!.trim();
      if (text) goal.note = text;
      else delete goal.note;
    }
    if (hasMaxRounds) {
      const rounds = Math.floor(patch.maxRounds!);
      if (!Number.isFinite(rounds) || rounds < 1 || rounds > HARD_MAX_ROUNDS) {
        throw new Error(`max_rounds 非法（1-${HARD_MAX_ROUNDS}，缺省 ${DEFAULT_MAX_ROUNDS}）`);
      }
      goal.maxRounds = rounds;
    }
    const now = new Date().toISOString();
    if (hasStatus) {
      if (!isGoalStatus(patch.status)) {
        throw new Error(`未知状态 "${String(patch.status)}"（active/paused/completed/blocked 之一）`);
      }
      goal.status = patch.status;
      if (patch.status === 'active') delete goal.autoPausedReason; // 恢复 = 清宿主暂停标记
    }
    // blockedReason 仅在终态为 blocked 时存在（离开 blocked 即清除——
    // 防陈旧原因潜伏到下一次 blocked）
    if (goal.status === 'blocked') {
      const reason = (typeof patch.blockedReason === 'string' ? patch.blockedReason : '').trim() || goal.blockedReason;
      if (!reason) {
        throw new Error('status="blocked" 必须给 blocked_reason（具体阻塞条件——何时能恢复）');
      }
      goal.blockedReason = reason;
    } else {
      delete goal.blockedReason;
    }
    goal.updatedAt = now;
    // 离开 active（paused/blocked/completed）即撤销尚未消费的 goal-round（cr-1903）
    if (hasStatus && goal.status !== 'active') this.discardPending(agentId, key);

    if (goal.status === 'completed') {
      const done: GoalRecord = { ...goal, completedAt: now };
      const history = [...bucket.history, done].slice(-MAX_HISTORY);
      store.buckets[key] = { history, updatedAt: now };
      this.saveStore(agentId, store);
      return { ...done };
    }
    store.buckets[key] = { ...bucket, current: goal, updatedAt: now };
    this.saveStore(agentId, store);
    return { ...goal };
  }

  /**
   * 删除当前目标（UI 删除口；无目标 → 抛错）。放弃 = 不入 history、
   * 不设 completedAt（区别于 completed 收口——误建/改主意的废弃路径）；
   * 桶回到无目标态，goal-round 驱动停止（maybeContinue 无 active 不投递）。
   */
  remove(agentId: string, key: string): GoalRecord {
    this.assertKey(agentId, key);
    const store = this.loadStore(agentId);
    const bucket = store.buckets[key];
    if (!bucket?.current) {
      throw new Error('本会话尚无未完成目标，无需删除');
    }
    const removed = { ...bucket.current };
    const now = new Date().toISOString();
    store.buckets[key] = { history: bucket.history, updatedAt: now };
    this.saveStore(agentId, store);
    this.discardPending(agentId, key);
    return removed;
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 长期目标服务（ac-goal 提供）：goal-round 驱动 + goal 工具 + 会话桶目标状态 */
    goals: GoalsService;
  }
}

function err(message: string): ToolResult {
  return { ok: false, error: message };
}

import { widenToolsForGating } from 'ac-agents';

export const name = 'ac-goal';

export const inject = ['tools', 'agentStore', 'conversation', 'agentLoop'];

// ── 扩展自述（A1 注册制目录）：ac-web-api 扫 cordis registry 读取本声明——
//    行卸载 = 条目自动消失；运行时零依赖（type-only import）。契约：ac-extension-core。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'goal',
  label: '长期目标（自主推进）',
  description: 'goal 工具登记跨会话目标后宿主自动逐轮推进（goal-round：after-run 续投下一轮，异常/轮次上限自动暂停；活跃 job/子 Agent 在途暂缓开轮，完成后续推）；状态经消息面到达模型（不改写 system，KV cache 友好）；桶键 = conversationId ?? agentId',
  listeners: [
    { event: 'loop/after-run', role: 'goal-round 驱动', description: 'Agent 循环收束通知（持久化/审计/指标订阅）' },
    { event: 'loop/before-run', role: '过期 goal-round 拦截', description: '目标非 active 时否决已排队的 goal-round run' },
  ],
};

export function apply(ctx: Context) {
  // 服务直接挂本行 fiber（durable-interaction 形态）：service + 工具注册
  // + 驱动监听同 fiber 归属，摘行整体回收
  const service = new GoalsService(ctx);

  // ---- GUIDELINES_GOAL 段（cr-881，自 ac-system-prompt 指引拆分——goal/todo
  //      各教各的）；门控 = goal 在场 ----
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_GOAL',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('goal')) return '';
      // cr-1819 瘦身：action/status 词形住工具参数描述（[action] 前缀映射型，模型面
      // 恒不截）；提示词只留工具描述教不了的——何时用 + blocked 纪律
      return '目标与待办：承担跨会话的长期任务时，用 goal 登记目标——登记后宿主自动逐轮推进直至完成/受阻；达成即标 completed 收口，受阻才标 blocked（困难、不确定、还有可做的事都不是 blocked）。';
    },
  }, 'ac-goal');

  // infra 标签（2026-09-16 全量标签化）：任务追踪属会话基础设施
  ctx.tools.register({
    name: 'goal',
    // cr-1819 authored 摘要：派生首句切在括号中段
    summary: '管理跨会话长期目标：create 登记后宿主自动逐轮推进直至完成/受阻；update 流转 paused/active/blocked/completed；get 查看；delete 放弃',
    description:
      '管理跨会话长期目标：create 登记（一句话、可判完成；登记后宿主自动逐轮推进直至完成/受阻，max_rounds 为轮次预算；有在途后台任务/子 Agent 时自动暂缓开轮，其完成后续推——无需自行催轮）/ get 查看（当前目标 + 历史 + 轮次进度）/ update 流转（paused 暂停停轮、active 恢复、blocked 受阻[必填 blocked_reason；同一阻塞条件连续多个轮次仍无法绕开才标，困难或不确定不算受阻，仍有可推进的工作时继续推进而不是 blocked]、completed 达成收口；可改 objective/note/max_rounds）/ delete 删除当前目标（放弃，不入历史）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'get', 'update', 'delete'], description: '操作' },
        objective: { type: 'string', description: '[create] 目标描述；[update] 修改目标文本' },
        status: {
          type: 'string',
          enum: ['active', 'paused', 'completed', 'blocked'],
          description: '[update] 流转状态（blocked 必填 blocked_reason；completed 收口入历史）',
        },
        blocked_reason: { type: 'string', description: '[update status=blocked] 具体阻塞条件（何时能恢复）' },
        note: { type: 'string', description: '[create/update] 进展备注（goal get / UI 可见；空串清除）' },
        max_rounds: { type: 'number', description: '[create/update] 轮次预算（1-200，缺省 20；达到即自动暂停）', minimum: 1, maximum: 200 },
      },
      required: ['action'],
    },
    execute(args, call): ToolResult {
      const agentId = call.agentId;
      if (agentId === undefined) return err('缺少执行身份（agentId）——goal 需在 Agent run 内调用');
      const key = call.conversationId ?? agentId;
      const action = String(args.action ?? '');

      // ---- get ----
      if (action === 'get') {
        return { ok: true, output: service.snapshot(agentId, key) };
      }

      // ---- create ----（域规则违反由服务抛错，ac-tools 收敛）
      if (action === 'create') {
        const objective = typeof args.objective === 'string' ? args.objective : '';
        const maxRounds = typeof args.max_rounds === 'number' ? args.max_rounds : undefined;
        const goal = service.create(
          agentId,
          key,
          objective,
          typeof args.note === 'string' ? args.note : undefined,
          maxRounds,
        );
        return {
          ok: true,
          output: {
            goal,
            message: `目标已登记（id=${goal.id}，轮次预算 ${goal.maxRounds}）——宿主将自动逐轮推进；达成后 goal(action="update", status="completed") 收口，无法推进则 status="blocked"+blocked_reason`,
          },
        };
      }

      // ---- update ----
      if (action === 'update') {
        const patch: GoalUpdatePatch = {};
        if (typeof args.objective === 'string') patch.objective = args.objective;
        if (typeof args.note === 'string') patch.note = args.note;
        if (typeof args.status === 'string') patch.status = args.status as GoalStatus;
        if (typeof args.blocked_reason === 'string') patch.blockedReason = args.blocked_reason;
        if (typeof args.max_rounds === 'number') patch.maxRounds = args.max_rounds;
        const goal = service.update(agentId, key, patch);
        return {
          ok: true,
          output: {
            goal,
            completed: goal.status === 'completed',
            // message 只承载状态转换语义——objective 已在快照里，不复述
            message: goal.status === 'completed'
              ? '已达成收口（入历史；可开新目标）'
              : `目标已更新（status=${goal.status}${goal.status === 'active' ? '，恢复逐轮推进' : '，停止开轮'}）`,
          },
        };
      }

      // ---- delete ----（放弃当前目标：不入历史，区别于 completed 收口）
      if (action === 'delete') {
        const goal = service.remove(agentId, key);
        return {
          ok: true,
          output: {
            goal,
            deleted: true,
            message: '已删除（放弃，不入历史；可 goal(action="create") 登记新目标）',
          },
        };
      }

      return err(`未知 action "${action}"（create/get/update/delete 之一）`);
    },
  });
}
