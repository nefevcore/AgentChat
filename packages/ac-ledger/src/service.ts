// ============================================================
// service.ts —— ledger 行装配面（账本行的 cordis 服务面）
//
// 纯库面（writer/reader/records）保持零 cordis；本模块只做装配：writer
// 注册表（per-conversation 惰性）+ 步行相位接线（loop/after-step →
// step/* 事件行，单文件事件日志）+ 计量面（账本计量归 ledger 行）。
// 类型增强 ctx.ledger 为 preview 专属键（主线对应键是 session，无冲突）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { LedgerWriter, inboxClearAt, inboxListAt, inboxStoreAt, type SettleFacts, type SettleMeter } from './writer.ts';
import { UNCOMMITTED_TOOL_ERROR, readLedger } from './reader.ts';
import { foldDigestOf, foldLlmReplay, foldSession, foldTextReplay, isArchiveReviewResidue, rowShadowedBy, stepBucketKeyer } from './fold.ts';
import { REPLAY_BUILTIN_WORDS, type ReplayDecl, type ReplayKind } from './replay.ts';
import { wrapSystemReminder, memberStreamGroupOf, groupSpeakerLabelOf } from 'ac-core-utils';
import { sessionRedirectTable, type RunFinish, type SessionRedirectTable } from 'ac-ledger-core';
import { userMetaFile } from 'ac-ledger-core/src/user-core.ts';
import { readDomainFacts, type RunFactsV2 } from './events-v2.ts';
import { readAnchor, type CompactOptions, type CompactReport } from './archive.ts';
import { normalizeAttachments, type LedgerRow, type LedgerDeliverRow, type LedgerAttachment, type JournalInject, type RunUsage } from './records.ts';
import type { LoopStepRecord, LoopStepEnvelope, LoopRunRequestLike, LoopRunResult } from './loop-events.ts';

/** tool/after-execute 首参最小面（执行身份四键 + 子调用档案键——主线 ToolCall 子集） */
export interface ToolCallLike {
  agentId?: string;
  conversationId?: string;
  runId?: string;
  toolCallId?: string;
  name?: string;
  args?: Record<string, unknown>;
  runCodeSubcall?: boolean;
}
/**
 * 结构化行投影（recordsFor 输出）：主线 SessionRecordFace 消费形态
 * （ac-memory 锚检测 / ac-skill 跨 run 去重同口径）。source 在 inject
 * 事件上取 injectSource；context 行保持行自有 source。
 */
export interface LedgerRecordRow {
  role: string;
  source?: string;
  agent_id?: string;
  content: string;
  injectSource?: string;
  label?: string;
  payload?: unknown;
  run?: string;
  seq?: number;
}

/** tool/after-execute 次参最小面（主线 ToolResult 子集） */
export interface ToolResultLike {
  ok: boolean;
  output?: unknown;
  error?: string;
}

/**
 * 用户参与注入判据：中途 steer 插话与 ask 作答是用户参与的消息。词表
 * 开放规约：新的用户参与型注入面在此登记。唯一消费方 = LLM 回放原文档
 * （注入行是该消息唯一落账时，wrapper 包壳 = 模型失明用户发言原文；
 * live 注入裸文 ↔ 回放 original 字节恒等）；本标记仅回放分档消费，IM
 * 视图读 user 域账本、不作判据。
 * · steer = busy 用户插话（壳 driveRun steer 分支——injectSource 缺省词）。
 *   机制通知（restart 唤醒 / job 完成回投等）busy 时同样走 steer 通道注入
 *   ——message.role 恒 'user' 无从判别，sender 才是唯一可靠门（用户插话
 *   sender='user'，机制信 sender=对端/系统端点）。steer 仅在 sender='user'
 *   （或缺席——旧 emit 无 sender，保守放行）时判用户参与，否则不打标。
 * · durable-interaction = ask 作答注入——仅 outcome='answered'（timeout
 *   是系统通知，非用户消息；payload.outcome 在场判别）
 */
const USER_PARTICIPATION_INJECT = new Set(['steer', 'durable-interaction']);

function isUserParticipationInject(meta: { injectSource: string; sender?: unknown; payload?: unknown }): boolean {
  if (meta.injectSource === 'steer') return meta.sender === undefined || meta.sender === 'user';
  if (meta.injectSource !== 'durable-interaction') return false;
  const outcome = (meta.payload as { outcome?: unknown } | null | undefined)?.outcome;
  return outcome === 'answered';
}
import type { LlmMessage } from 'ac-llm';

/** 行配置（boot 装配参数） */
export interface LedgerRowOptions {
  dataRoot: string;
  agentId: string;
  /** agent 域目录覆盖（影子形态 = agents/<parent>/children/<child>/——账本随
   * 物化域走，空间不变式：每实例只写自己域；缺省 = 顶层 agents/<agentId>/） */
  agentDirOverride?: string;
  /** 会话真身根覆盖（被委派方视角的会话目录根；缺省 = <agentDir>/sessions） */
  sessionRootOverride?: string;
  /** 委派账根覆盖（委派方视角目录根；缺省 = <agentDir>/delegations） */
  delegationRootOverride?: string;
  /** 邮局地址（usage.report 服务帧投递面；缺省 = 无邮局不发（CLI 直连形态）） */
  postOfficeAddress?: string;
  /** 端点显示名解析（群成员流回放说话人标注用）。账本行不认识
   *  Agent 档案——由 boot 注入 readAgentConfig+displayNameOf；缺省 = 只标 id */
  displayNameOf?: (agentId: string) => string | undefined;
  /** 在途 usage 计量帧登记（壳 boot 注入——restart 退出前等冲出。
   *  缺省 = 不登记，帧仍尽力发射） */
  onUsageSent?: (sent: Promise<void>) => void;
}

/** 双视角：session = 被委派方真身（run 轨迹/消息/inbox）；delegation =
 * 委派方管理账（dispatch/回执）。视角选择是显式调用语义，不靠盘面副作用分流。 */
export type SessionRole = 'session' | 'delegation';

/** inbox 盘面快照：会话 uuid → inbox 信 id 集（readdir 序，仅 .json） */
export type InboxSnapshot = ReadonlyMap<string, readonly string[]>;



export class LedgerService extends Service {
  private dataRoot: string;
  private agentId: string;
  private agentDirOverride: string | undefined;
  /** 双根覆盖：缺省 undefined = 推导 <agentDir>/{sessions,delegations} */
  private sessionRootOverride: string | undefined;
  private delegationRootOverride: string | undefined;
  private postOfficeAddress: string | undefined;
  /** 端点显示名缓存：readAgentConfig 解析 agent.patch.yml——每 run
   *  每说话人重算不值得；名册改名走壳换代（档案是装配面，同指纹语义） */
  private displayNames = new Map<string, string | undefined>();
  private displayNameResolver: ((agentId: string) => string | undefined) | undefined;
  private onUsageSent: ((sent: Promise<void>) => void) | undefined;
  private writers = new Map<string, LedgerWriter>();
  /** run 收束计量缓存（runId → meter——settleRun 时随 journal-settled 落账
   * + 发 usage 计量帧；after-run 先于 settle 到达的时序桥）。stepCache =
   * 步级缓存序列（KV 走势步粒度——随 usage 信带出宿主） */
  private runMeters = new Map<string, SettleMeter & { conversationId: string; stepCache?: Array<{ ts: number; hit: number; miss: number; prompt?: number }> }>();
  /** usage 服务帧出口（usage.report report 档——邮局 ipc，惰性连接） */
  private usageOutbound: { report(payload: unknown): void } | null = null;

  constructor(ctx: Context, options: LedgerRowOptions) {
    super(ctx, 'ledger');
    this.dataRoot = options.dataRoot;
    this.agentId = options.agentId;
    this.agentDirOverride = options.agentDirOverride;
    this.sessionRootOverride = options.sessionRootOverride;
    this.delegationRootOverride = options.delegationRootOverride;
    this.postOfficeAddress = options.postOfficeAddress;
    this.displayNameResolver = options.displayNameOf;
    this.onUsageSent = options.onUsageSent;
    // journal 步行接线（run 周期台账）：本壳 agent 的步记录落 journal-step，
    // 工具卡全字段保留（toolCalls + toolResults）。
    ctx.on('loop/after-step', (agent: string, step: LoopStepRecord, envelope: LoopStepEnvelope) => {
      if (agent !== this.agentId || envelope.conversationId === undefined) return;
      void this.journalStep(envelope.conversationId, envelope.runId ?? '', step);
      // 步级缓存信（运行中实时性）：宿主 pendingTimelineMap 入账（KV 走势
      // 尾段拼接），run 收束信到达后正式记账接管。与 journal 落账同判
      //（无缓存数据的步不发）；usage-run 收束信的 stepCache 含全序——宿主
      // ts 判重防双计。CLI 直连（无邮局）不发。
      const su = step.usage;
      if (this.postOfficeAddress !== undefined && envelope.runId !== undefined
        && su !== undefined && (su.cacheHit != null || su.cacheMiss != null)) {
        void this.reportStepCache(envelope.conversationId, envelope.runId, step.index,
          step.ts ?? Date.now(), su.cacheHit ?? 0, su.cacheMiss ?? 0, su.prompt);
      }
    });
    // 工具结果事件：loop/after-step 在工具执行前发射（副作用前 durable），
    // 步内调用行先落；结果到达即落 step/tool-call-result 事件行，读侧
    // fold 按 toolCallId 覆盖合并——历史/刷新后工具卡不会停在「永恒运行中」。
    // run_code 子调用（runId 继承）全文内联主日志。call 身份缺席（宿主
    // 直调等）不落。
    ctx.on('tool/after-execute', (call: ToolCallLike, result: ToolResultLike | undefined, error?: unknown, durationMs?: number) => {
      if (call.agentId !== this.agentId || call.conversationId === undefined
        || call.runId === undefined || call.toolCallId === undefined) return;
      const r = result !== undefined
        ? { ok: result.ok === true, ...(result.output !== undefined ? { output: result.output } : {}), ...(result.error !== undefined ? { error: result.error } : {}) }
        : { ok: false, ...(error !== undefined ? { error: String(error) } : { error: '工具执行失败' }) };
      void this.writerFor(call.conversationId, [this.agentId], 'user').appendEvents([{
        type: 'step/tool-call-result',
        run: call.runId,
        toolCallId: call.toolCallId,
        result: r,
        // 工具执行耗时：事件第四参——历史回放工具卡耗时数据源
        ...(durationMs !== undefined ? { durationMs } : {}),
        // 工具名恒落：name 是 ToolCall 契约必填位，事件族消费方
        // （tool/result 帧按名路由——todo/goal dock 刷新触发）不区分直调/
        // 子调用，行内缺席即断链。子调用档案只追加 subcall 标记
        // 与名参全文。
        ...(call.name !== undefined ? { name: call.name } : {}),
        ...(call.runCodeSubcall === true ? {
          subcall: true,
          arguments: JSON.stringify(call.args ?? {}),
        } : {}),
        timestamp: Date.now(),
      }]);
    });
    // 注入消费点落账：loop/inject-consumed（三通道统一事件——
    // steer/durable/before-run）→ journalInject 落账 + 直播帧事件。
    // 落位 = 消息实际进入模型消息数组的位置（账本文件序 = 模型消息序）。
    // 直播帧事件先于落盘：emit 同步扇出，落账 await 在其后。宿主直调 run
    //（agent 缺席）无落账面，跳过。用户参与注入打 delivered:true——判据与
    // 开放规约见 USER_PARTICIPATION_INJECT。
    ctx.on('loop/inject-consumed', (
      agent: string | undefined,
      conversationId: string | undefined,
      runId: string | undefined,
      consumed: Array<{ message: { content?: unknown; attachments?: unknown }; meta: { injectSource: string; origin?: string; injectionId?: string; label?: string; payload?: unknown; requestId?: string; replay?: string }; sender?: unknown }>,
    ) => {
      if (agent !== this.agentId || conversationId === undefined || runId === undefined) return;
      for (const c of consumed) {
        const content = String(c.message.content ?? '');
        const injectionId = c.meta.injectionId ?? 'inj-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        // sender 门：steer 通道的机制信防误判（见 isUserParticipationInject 注）
        const userParticipation = isUserParticipationInject({ injectSource: c.meta.injectSource, sender: c.sender, payload: c.meta.payload });
        // 直播帧事件（落账方发射）：壳侧 ws 旁带转发前端注入卡。
        this.ctx.emit('session/context-injected', conversationId, agent, {
          // 事件信封 steer 并入（origin 在场）= 事件行——source 统一 'event'，
          // 成因词 origin 随帧（前端 cardKind = origin → 事件行图标）。driveRun 把
          // 事件信封的 injectSource 设成 origin 词，source 若直接取 injectSource，
          // 前端判不出事件行 → subagent 回执渲染成未知注入卡。
          source: c.meta.origin !== undefined ? 'event' : c.meta.injectSource,
          injectionId,
          // run 键随帧（cr-2140 2026-12-28）：下方落账恒带 run——直播帧与刷新投影行
          // 同键，前端 buildTurns 按 run 归口（首步前到窗的 before-run 材料挂占位轮、
          // 首步后挂轮头），不再剥键走位置启发降级成「独立上下文」。与壳侧
          // recordContext 发射形态对齐：run 死窗口（''）时不带键——落账降级为会话级
          // context 行（见下），帧与投影行同形（无 run 锚，刷新由 anchor 派生归位）。
          ...(runId !== '' ? { run: runId } : {}),
          // 投递方式随帧——steer 忙路径注入在卡位（前端 delivery 判定源）
          delivery: 'steer',
          ...(c.meta.origin !== undefined ? { origin: c.meta.origin } : {}),
          ...(c.meta.label !== undefined ? { label: c.meta.label } : {}),
          bytes: Buffer.byteLength(content), // UTF-8 字节数（cr-2189）
          // 正文随事件（cr-2188）：壳侧帧构造按阈值决定是否随帧——发射点不裁
          content,
          ...(c.meta.payload !== undefined ? { payload: c.meta.payload as { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string } } : {}),
        });
        // 插话携带的附件随注入行落账（loop 传入的 LlmMessage 即真值源）
        const attachments = normalizeAttachments(c.message.attachments);
        // run 死窗口兜底（cr-2221，与壳侧 recordContext 同口径）：runId 为空时
        // journalInject 不落账——帧已发出，不能只发帧不落账（直播卡刷新后无权威行
        // 可同锚吸收 = 孤儿卡挂底）。降级直落会话级 context 行：requestId = injectionId
        // → writer 以之为 message_id，与直播卡同锚，前端重拉吸收归位。
        const persisted = runId === ''
          ? this.deliverRow(conversationId, [this.agentId], 'user', {
            role: 'context',
            source: c.meta.origin !== undefined ? 'event' : c.meta.injectSource,
            content,
            agent_id: this.agentId,
            requestId: injectionId,
            ...(c.meta.label !== undefined ? { label: c.meta.label } : {}),
            ...(c.meta.payload !== undefined ? { payload: c.meta.payload as LedgerDeliverRow['payload'] } : {}),
            ...(c.meta.origin !== undefined ? { origin: c.meta.origin } : {}),
            ...(userParticipation ? { delivered: true as const } : {}),
          })
          : this.journalInject(conversationId, runId, content, c.meta.requestId, {
            injectionId,
            injectSource: c.meta.injectSource,
            ...(attachments !== undefined ? { attachments } : {}),
            ...(c.meta.label !== undefined ? { label: c.meta.label } : {}),
            ...(c.meta.payload !== undefined ? { payload: c.meta.payload as JournalInject['payload'] } : {}),
            // 事件成因词随 inject 行落盘（刷新路径事件行判定 + 图标）
            ...(c.meta.origin !== undefined ? { origin: c.meta.origin } : {}),
            ...(userParticipation ? { delivered: true as const } : {}),
          });
        // 落账失败不阻断（直播帧已发）——fail-soft 与既有 recordContext 口径一致，
        // 但不静默：落账行是刷新后卡片的唯一载体，丢账会让直播卡永久孤儿化，须可追溯
        void persisted.catch((error: unknown) => {
          this.ctx.logger.warn('[ledger] 注入落账失败（' + injectionId + ' run=' + JSON.stringify(runId) + ' conv=' + conversationId + '）：' + String(error));
        });
      }
    });
    // usage 计量：after-run 缓存 run 级聚合（无计量步的 run 不缓存——主线
    // 同判），settleRun 消费。
    ctx.on('loop/after-run', (request: LoopRunRequestLike, result: LoopRunResult) => {
      if (request.agent !== this.agentId || request.runId === undefined) return;
      // 出错收束的 run 例外：首调 4xx（额度 / 鉴权）时 usage 全零，run-end 行
      // 仍要带 model / provider（归属键——告警按 provider 折叠额度类告警、判健康闭卷）
      if (result.usage.steps === 0 && result.usage.completion === 0 && result.usage.prompt === 0 && result.finish !== 'error') return;
      // 步级缓存序列（KV 走势步粒度）：仅含缓存字段——无计量步不入
      //（走势点 = 「有计量的步」序列）；全 run 无步数据不写键（宿主并
      // 回退 run 合计单点）
      const stepCache = result.steps
        .filter((s) => s.usage && (s.usage.cacheHit != null || s.usage.cacheMiss != null))
        .map((s) => ({
          ts: s.ts ?? Date.now(),
          hit: s.usage!.cacheHit ?? 0,
          miss: s.usage!.cacheMiss ?? 0,
          // 本步真实上下文体积——无计量步本就不在序列
          prompt: s.usage!.prompt,
        }));
      this.runMeters.set(request.runId, {
        usage: result.usage as RunUsage,
        model: request.model,
        // run 实际路由 provider（loop 结果携带）——与 model 并列落 run-end 行
        ...(result.provider !== undefined ? { provider: result.provider } : {}),
        conversationId: request.conversationId ?? this.agentId,
        ...(stepCache.length > 0 ? { stepCache } : {}),
      });
    });
  }

  /** 本壳 agent 域目录（影子 = 嵌套物化域；顶层 = 缺省）。
   * public——idle 探针消费（sessions/<uuid>/inbox/ 盘面扫描定位，boot.ts）。 */
  agentDirOf(): string {
    return this.agentDirOverride ?? path.join(this.dataRoot, 'agents', this.agentId);
  }

  /** 委派方账本读面：delegations/<uuid>/ 的行——「我把什么任务
   *  委派给了谁」视角。run 轨迹不在本域（那是 sessions/<uuid>/）。 */
  delegationRows(uuid: string): LedgerRow[] {
    return readLedger(this.resolveDir('delegation', uuid)).rows;
  }

  /** 会话账本域根列表：本壳枚举类读面（inbox 恢复 / 未投递对账 / 归档
   *  扫描）的根全集 = 布局根双根 + 重定向表值（去重）。重定向会话（如
   *  reception）的目录不在布局根下——不并入即漏扫（归档压缩静默失效）。 */
  sessionRoots(): string[] {
    const out = new Set<string>([this.layoutRoot('session'), this.layoutRoot('delegation')]);
    for (const rec of this.redirectTable().values()) {
      for (const dir of [rec.session, rec.delegation]) {
        if (dir !== undefined && !out.has(dir)) out.add(path.dirname(dir));
      }
    }
    return [...out];
  }

  /** 委派方账本域根：缺省 <agentDir>/delegations；delegationRootOverride
   *  在场即覆盖。名册两端同值的会话（uuid[C,C] 短任务）里本壳作为**委派方**
   *  的视角；sessions/ 恒为被委派方视角无例外。 */
  delegationsDirOf(): string {
    return this.layoutRoot('delegation');
  }

  /**
   *  会话目录解析单源：**恒 session 视角**——被委派方真身。委派方视角是
   *  delegation 视角，由 `openDelegation` 显式写入，不参与本函数的自动分流。
   *  两域的分派必须是**显式调用选择**，不能靠盘面是否存在的副作用（委派
   *  目录先于会话建立时，按盘面路由会把入站行 / 步进 / 终稿全写进委派方账本）。
   */
  sessionDirOf(uuid: string): string {
    return this.resolveDir('session', uuid);
  }

  // ---------------- 寻址契约 ----------------

  /** 布局根（单源推导）：override 在场即用；缺省 <agentDir>/{sessions|delegations}。
   *  物理目录架构调整 = 装配期传 override，散落直拼全部经此收敛。 */
  private layoutRoot(role: SessionRole): string {
    if (role === 'session') return this.sessionRootOverride ?? path.join(this.agentDirOf(), 'sessions');
    return this.delegationRootOverride ?? path.join(this.agentDirOf(), 'delegations');
  }

  /** 视角目录解析（寻址单源本体）：重定向表命中即表值，否则布局根拼 uuid。
   *  表由宿主通道行写（如 reception 真身），本壳只读——表只增不改，
   *  缓存 miss 重读盘面（新会话低频，一次读可忽略）。 */
  resolveDir(role: SessionRole, uuid: string): string {
    return this.resolveDirIn(this.redirectTable(), role, uuid);
  }

  /** resolveDir 本体（表已取好）：批量枚举面（inboxSnapshot）对全量 uuid 复用
   *  同一份表——redirectTable 每次调用都 stat 表文件，逐 uuid 取表 = 会话数次 stat */
  private resolveDirIn(table: SessionRedirectTable, role: SessionRole, uuid: string): string {
    const hit = table.get(uuid);
    const dir = role === 'session' ? hit?.session : hit?.delegation;
    return dir ?? path.join(this.layoutRoot(role), uuid);
  }

  /** 重定向表读面（实现在 ac-ledger-core redirect：mtime 键轻缓存，表增长
   *  即重读；缺席/损坏 = 空表回退布局根）。 */
  private redirectTable(): SessionRedirectTable {
    return sessionRedirectTable(this.dataRoot);
  }

  /**
   * 重定向会话归属：meta/sessions/<uuid>.json 的 agentId === 本壳 → 本壳会话。
   * 登记缺席 / 无 agentId = 不归属（fail-closed：恢复面宁漏不偷——留给它壳自己的 boot）。
   */
  private ownsRedirectedSession(uuid: string): boolean {
    try {
      const raw = JSON.parse(fs.readFileSync(userMetaFile(this.dataRoot, uuid), 'utf-8')) as { agentId?: unknown } | null;
      return raw !== null && typeof raw === 'object' && raw.agentId === this.agentId;
    } catch { return false; }
  }

  /** writer 注册表（per-conversation 惰性；participants/kind 首建生效；
   *  v2 事件日志写面——判别行，不物化）。 */
  private writerFor(uuid: string, participants: string[], kind: string): LedgerWriter {
    return this.writerAt('session', uuid, this.sessionDirOf(uuid), participants, kind);
  }

  /** writer 注册表单源：key 带域——同 uuid 的委派方与被委派方账本各持
   *  writer，共用 key 会串写进对方的目录 */
  private writerAt(face: 'session' | 'delegation', uuid: string, dir: string, participants: string[], kind: string): LedgerWriter {
    const key = face + ':' + uuid;
    let w = this.writers.get(key);
    if (w === undefined) {
      w = new LedgerWriter(dir, { participants, kind }, undefined, {
        // 落账切片 durable 后泛化通知（step-journaled 的泛化形态；载荷 =
        // 切片内追加行全集含 seq，批即语义单元：步相位批 / 工具结果 / 注入 /
        // 收束）。壳 boot 据此旁带转发宿主投影。
        onAppend: (rows) => {
          this.ctx.emit('ledger/event-appended', { agent: this.agentId, conversationId: uuid, rows });
        },
      });
      this.writers.set(key, w);
    }
    return w;
  }

  /** 落账入站行（requestId 幂等准入在 writer 内——落账即确认）。
   *  timestamp 可显式携带（出站/入站行继承信封 sentAt——同一事件两域
   *  同刻；缺省 = writer 落行时刻） */
  async deliverRow(uuid: string, participants: string[], kind: string, row: LedgerDeliverRow): Promise<boolean> {
    return this.writerFor(uuid, participants, kind).deliver(row);
  }

  /**
   * 开启委派会话的委派方账本：建
   * delegations/<uuid>/ 并落「我把什么任务委派给了谁」这一视角的行。
   * 与 conv 的被委派方账本（sessions/<uuid>/，run 的全部行）**互不干扰**：
   * 前者只收委派面事实（dispatch / 回执），后者收 run 轨迹。两域各自
   * writer、各自 seq。幂等：复用已注册 writer（同 requestId 不双写）。
   */
  async openDelegation(uuid: string, participants: string[], kind: string, row: Omit<LedgerDeliverRow, 'timestamp'>): Promise<boolean> {
    const dir = path.join(this.delegationsDirOf(), uuid);
    fs.mkdirSync(dir, { recursive: true });
    // writerAt 自带复用（key = 'delegation:'+uuid）——writer 的 requestId 幂等
    // 门在内存，新实例 = 丢门，重复首行会双写
    return this.writerAt('delegation', uuid, dir, participants, kind).deliver(row);
  }

  /** 入站行在场判定（恢复面补行门；走 fold 归一事实——speech/context 行与
   *  注入事件统一判键）：writer 幂等门在内存、跨进程不防重投双写，恢复面
   *  重投前以此判「行是否已落」，缺席才补写。 */
  hasInboundRow(uuid: string, requestId: string): boolean {
    const facts = readDomainFacts(this.sessionDirOf(uuid), this.agentId);
    if (facts.speech.some((s) => s.requestId === requestId)) return true;
    if (facts.contexts.some((c) => c.requestId === requestId)) return true;
    // busy-steer 消息的记录 = inject 事件（消费点窗口）——同键判重
    for (const rf of facts.runs.values()) {
      if (rf.events.some((ev) => ev.kind === 'inject' && ev.requestId === requestId)) return true;
    }
    return false;
  }

  /** 步行落账：聚合步 → 相位事件族逐行入事件日志——行序即步内序
   *  （textBeforeTools 只决定落行序，本身不落盘，读侧 fold 据首见序推导）。
   *  步末计量（usage/elapsedMs/aborted/textMs）挂步内末相位行。 */
  async journalStep(uuid: string, run: string, step: LoopStepRecord): Promise<void> {
    if (run === '') return;
    // 步时刻 = loop 步记录的 ts（LoopStepRecord 契约）→ 行键 timestamp
    const timestamp = step.ts ?? Date.now();
    const base = {
      run,
      step: step.index,
      // 步身份键：与直播 delta 帧 meta.stepId 同值
      ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
    };
    const rows: Array<Record<string, unknown>> = [];
    // 思考相位恒先行（步内序：reasoning → 正文/工具调用）
    if (step.reasoning !== undefined && step.reasoning !== '') {
      rows.push({ type: 'step/reasoning', ...base, text: step.reasoning, ...(step.reasoningMs !== undefined ? { reasoningMs: step.reasoningMs } : {}), timestamp });
    }
    const contentRow = step.text !== '' ? { type: 'step/content', ...base, text: step.text, timestamp } as Record<string, unknown> : undefined;
    const callRows = step.toolCalls.map((tc) => ({ type: 'step/tool-call', ...base, toolCallId: tc.id, name: tc.name, arguments: tc.arguments, timestamp }));
    // textBeforeTools（正文先于工具调用）决定落行序，本身不落盘
    if (step.textBeforeTools === true && contentRow !== undefined) rows.push(contentRow);
    rows.push(...callRows);
    if (step.textBeforeTools !== true && contentRow !== undefined) rows.push(contentRow);
    // 聚合步自带 toolResults 时按位对应 → 结果事件行
    for (let i = 0; i < step.toolResults.length; i++) {
      const tc = step.toolCalls.at(i);
      if (tc === undefined) break;
      const tr = step.toolResults[i]!;
      rows.push({ type: 'step/tool-call-result', run, toolCallId: tc.id, result: { ok: tr.ok, ...(tr.output !== undefined ? { output: tr.output } : {}), ...(tr.error !== undefined ? { error: tr.error } : {}) }, timestamp });
    }
    // 步末计量（挂步内末相位行）
    const meter: Record<string, unknown> = {
      ...(step.usage !== undefined ? { usage: step.usage } : {}),
      ...(step.elapsedMs !== undefined ? { elapsedMs: step.elapsedMs } : {}),
      ...(step.aborted === true ? { aborted: true } : {}),
      ...(step.textMs !== undefined ? { textMs: step.textMs } : {}),
      // 步级停因——诊断字段：run 异常收束后据此查证末步 finish_reason
      //（流截断 vs 正常停）
      ...(step.stopReason !== undefined ? { stopReason: step.stopReason } : {}),
    };
    const last = rows.at(-1);
    if (last !== undefined && Object.keys(meter).length > 0) Object.assign(last, meter);
    const seq = rows.length > 0 ? await this.writerFor(uuid, [this.agentId], 'user').appendEvents(rows) : 0;
    // 相位行落盘完成后补发 durable 锚事件——刻意晚于落盘（本事件的语义
    // 就是「seq 已 durable」），seq = 步内末相位行。agent 随载荷携带
    //（前端 routeDialog 路由键）。
    this.ctx.emit('ledger/step-journaled', {
      agent: this.agentId,
      conversationId: uuid,
      runId: run,
      step: step.index,
      seq,
      ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
    });
  }

  /**
   * 补落工具结果行：崩溃恢复面对「卡在审批等待的调用」补
   * 显式「未执行」结果——审批等待住在工具执行栈上（门在 before-execute
   * waterfall 里 await），壳死则等待方蒸发、结果行永不出现，读侧
   *（resumeFromFacts / foldStepsOf）只能合成「结果未知」；而门在工具体之前，
   * 该调用确定未执行。
   * 写入条件（皆满足才写，否则返回 false 不动盘）：① 本 run 事实流里有该
   * toolCallId 的调用行（step/tool-call）——子调用无调用行、天然排除（run_code
   * 主调用的「结果未知」是准确的：子调用未执行 ≠ 程序无副作用）；② 该调用尚无
   * 结果行（有则已落账，不覆盖真实结果）；③ run 未收束（已收束 run 的事实
   * 不变）。
   */
  async journalToolResult(uuid: string, run: string, toolCallId: string, name: string, result: ToolResultLike): Promise<boolean> {
    if (run === '' || toolCallId === '') return false;
    let rf: RunFactsV2 | undefined;
    try {
      rf = readDomainFacts(this.sessionDirOf(uuid), this.agentId).runs.get(run);
    } catch {
      return false; // 域目录级不可读（缺席等）——无可补之行
    }
    if (rf === undefined || rf.end !== undefined) return false;
    if (!rf.events.some((ev) => ev.kind === 'tool-call' && ev.toolCallId === toolCallId)) return false;
    if (rf.events.some((ev) => ev.kind === 'tool-call-result' && ev.toolCallId === toolCallId)) return false;
    await this.writerFor(uuid, [this.agentId], 'user').appendEvents([{
      type: 'step/tool-call-result',
      run,
      toolCallId,
      name,
      result: { ok: result.ok, ...(result.output !== undefined ? { output: result.output } : {}), ...(result.error !== undefined ? { error: result.error } : {}) },
      timestamp: Date.now(),
    }]);
    return true;
  }

  /** steer 注入事件（type:'inject'——按消费点真序落）。
   * extra：注入身份/来源/文案随行落盘——injectionId（直播行
   * 同锚）、injectSource（UI 卡片 kind）与 label（流式与刷新两路径同
   * 文案）；timestamp 由调用方给同一时刻。delivered：用户参与注入打标
   * （判据见 USER_PARTICIPATION_INJECT）。 */
  async journalInject(
    uuid: string,
    run: string,
    content: string,
    requestId?: string,
    extra?: { injectionId?: string; injectSource?: string; origin?: string; label?: string; payload?: JournalInject['payload']; attachments?: LedgerAttachment[]; delivered?: true; timestamp?: number },
  ): Promise<void> {
    if (run === '') return;
    await this.writerFor(uuid, [this.agentId], 'user').appendEvents([{
      type: 'inject',
      run,
      content,
      ...(requestId !== undefined ? { requestId } : {}),
      ...(extra?.attachments !== undefined ? { attachments: extra.attachments } : {}),
      ...(extra?.injectionId !== undefined ? { injectionId: extra.injectionId } : {}),
      ...(extra?.injectSource !== undefined ? { injectSource: extra.injectSource } : {}),
      ...(extra?.origin !== undefined ? { origin: extra.origin } : {}),
      ...(extra?.label !== undefined ? { label: extra.label } : {}),
      ...(extra?.payload !== undefined ? { payload: extra.payload } : {}),
      ...(extra?.delivered === true ? { delivered: true } : {}),
      timestamp: extra?.timestamp ?? Date.now(),
    }]);
  }

  /** run 收束（终稿 message 行 +（error 时 context/error 行）+ run-end 标记
   * 行）+ 计量落账与 usage 计量帧（meter 取 after-run 缓存，消费即清）。
   * error 收束补落错误行——错误文案只在瞬态帧（run-settled.message → 前端
   * 红条），刷新/错过帧即蒸发，落盘行补齐两路径。 */
  async settleRun(uuid: string, participants: string[], kind: string, row: LedgerDeliverRow, runId: string, finish: RunFinish, facts?: Omit<SettleFacts, 'meter'>): Promise<void> {
    const meter = this.runMeters.get(runId);
    this.runMeters.delete(runId);
    await this.writerFor(uuid, participants, kind).settle(row, runId, finish, { ...facts, ...(meter !== undefined ? { meter } : {}) });
    if (meter !== undefined && this.postOfficeAddress !== undefined) {
      const sent = this.reportUsage(runId, meter, finish, facts?.origin);
      // 在途帧登记：壳 boot 退出前等冲出
      if (this.onUsageSent !== undefined) this.onUsageSent(sent);
      void sent;
    }
  }

  /** usage 服务帧出口（usage.report report 档，断链自愈）：宿主重启后旧
   *  named pipe 死连接写入即失败——弃缓存重连一次再发。report 档不等回执
   *  （fire-and-forget）；对账面兜底幂等（账本 run-end 行是事实源）。 */
  private async usageReportSend(payload: Record<string, unknown>): Promise<void> {
    if (this.usageOutbound === null) {
      const { IpcClient } = await import('ac-envelope-core');
      const client = new IpcClient();
      await client.connect(this.postOfficeAddress!);
      this.usageOutbound = { report: (p) => client.serviceReport('usage.report', p) };
    }
    try {
      this.usageOutbound.report(payload);
    } catch {
      // 死连接（宿主重启后 pipe 断）：弃缓存重连一次再发
      this.usageOutbound = null;
      const { IpcClient } = await import('ac-envelope-core');
      const client = new IpcClient();
      await client.connect(this.postOfficeAddress!);
      this.usageOutbound = { report: (p) => client.serviceReport('usage.report', p) };
      this.usageOutbound.report(payload);
    }
  }

  /** 步级缓存信发射（after-step 即发——失败不重试，收束信兜底） */
  private async reportStepCache(
    conversationId: string, runId: string, step: number, ts: number, hit: number, miss: number, prompt: number | undefined,
  ): Promise<void> {
    try {
      await this.usageReportSend({ subject: 'usage-step', agent: this.agentId, conversationId, runId, step, ts, hit, miss, ...(prompt !== undefined ? { prompt } : {}) });
    } catch {
      // 收束信 stepCache 兜底（全序）——步级信丢失只损失实时性，不损失数据。
    }
  }

  /** usage 计量帧发射（report 档——尽力面，不阻塞收束：断链重连只在首份
   *  未送达时发生〔socket null 同步 throw〕，无 at-least-once 重发；丢失兜底
   *  = 宿主 boot 对账回填——账本 run-end 行是事实源，reportMeter 按 runId
   *  对拍补录）。在途帧归 ctx.usageFlush 登记——壳 restart 退出前等其冲出
   *  （boot.ts decideExit 面），收束点即退出点的 restart / archive 族不被
   *  进程退出截断。 */
  private async reportUsage(runId: string, meter: SettleMeter & { conversationId: string; stepCache?: Array<{ ts: number; hit: number; miss: number; prompt?: number }> }, finish: string, origin?: string): Promise<void> {
    try {
      await this.usageReportSend({
        subject: 'usage-run', agent: this.agentId, model: meter.model, finish,
        usage: meter.usage, conversationId: meter.conversationId, runId,
        // run 成因随信：宿主记账面据此跳过归档整理轮
        ...(origin !== undefined ? { origin } : {}),
        ...(meter.stepCache !== undefined ? { stepCache: meter.stepCache } : {}),
      });
    } catch {
      // 计量已在账本（usage 字段随 run-end 行落盘）——计量帧失败可容忍，
      // 宿主对账可扫账本补差（对账面归 usage 行）。不重试不阻塞。
    }
  }

  /** 会话历史回放（run 前重读——viewer 投影：自己 = assistant；概要存在
   * 时以 system 行置首——归档滚动概要注入，主线 history() 同语义）。
   * viewer 缺省 = 本壳 agent；跨壳委托读面（SessionShim.history）按
   * 对端视角投影（委托对历史播种） */
  historyFor(uuid: string, viewer: string = this.agentId): Array<{ role: 'assistant' | 'user' | 'system'; content: string }> {
    const dir = this.sessionDirOf(uuid);
    // 摘要单源 = archive-summary 行（V3 唯一级；v1 journal 与 summary.md
    // 兼容窗由 fold 归一）；文本投影走 fold 单源（含 shadowed 过滤）。
    const fold = foldSession(this.dataRoot, uuid, [dir]);
    // foldTextReplay 只投 speech 行、不含 context，摘要由 foldDigestOf 显式置首。
    const summary = foldDigestOf(fold) ?? '';
    const view = foldTextReplay(fold, viewer);
    return summary !== '' ? [{ role: 'system', content: summary }, ...view] : view;
  }

  // —— 回放声明注册表（registerToolMode 范式） ——

  private replayDecls = new Map<string, ReplayKind>();

  /**
   * 注册回放声明：注入源词 → 回放档。fiber 归属——随注册行
   * 卸载自动回收（声明退场 → 该词回落默认 wrapper）。机制词封闭不可
   * 注册；撞名 fail-loud（同 toolMode 口径）。
   * @returns effect disposer
   */
  registerReplayPolicy(decl: ReplayDecl) {
    if (typeof decl.source !== 'string' || decl.source === '') {
      throw new Error('回放声明词非法（非空字符串）');
    }
    if (REPLAY_BUILTIN_WORDS.has(decl.source)) {
      throw new Error('机制词不可注册（封闭词表）: ' + decl.source);
    }
    if (!['original', 'wrapper', 'none'].includes(decl.replay)) {
      throw new Error('回放档非法（original|wrapper|none）: ' + JSON.stringify(decl.replay));
    }
    if (this.replayDecls.has(decl.source)) {
      throw new Error(`回放声明已注册: ${decl.source}`);
    }
    return this.ctx.fiber.effect(() => {
      this.replayDecls.set(decl.source, decl.replay);
      return () => {
        this.replayDecls.delete(decl.source);
      };
    }, `ledger.registerReplayPolicy(${decl.source})`);
  }

  /** 已注册声明清单（词表 watchdog / UI 展示用） */
  listReplayPolicies(): ReplayDecl[] {
    return [...this.replayDecls.entries()].map(([source, replay]) => ({ source, replay }));
  }

  /** 词 → 回放档（注册声明优先；缺省 wrapper——非 speech 事实行默认） */
  replayKindOf(word: string | undefined): ReplayKind {
    return (word !== undefined ? this.replayDecls.get(word) : undefined) ?? 'wrapper';
  }

  /** 会话历史轨迹回放：historyFor 文本投影之上，凡带 run 键的收束行前置
   *  该 run 的轨迹（assistant/tool 协议对）——run 上下文对自己做过的工具
   *  工作不失明（正常终稿 run 同样带出，不只中断 run）。 */
  historyMessagesFor(uuid: string, opts: { excludeRun?: string } = {}): LlmMessage[] {
    const dir = this.sessionDirOf(uuid);
    // LLM 回放走 fold 单源——压缩在场时摘要头与 shadowed 过滤均由 fold
    // 承载（system 头在 foldLlmReplay 内置；摘要单源 = archive-summary 行）。
    // parity 由 fold.test.ts 锁定。excludeRun——活动 run 轨迹排除（driveRun
    // 轮间重派生防双喂）。
    const fold = foldSession(this.dataRoot, uuid, [dir]);
    // 群成员流（gid~member 形且在册）补说话人标注——user 位对应多个说话人
    // （成员广播 / 用户发言），合并消费后 k 条匿名轮易张冠李戴。1v1 对桶
    // 不标（「对面说的」在 user 位本就无歧义；标了是噪声）。
    const isGroupStream = memberStreamGroupOf(this.dataRoot, uuid) !== null;
    return foldLlmReplay(fold, this.agentId, this.dataRoot, uuid, undefined, {
      excludeRun: opts.excludeRun,
      // 声明词按 owning 插件的注册档回放（缺省 wrapper）
      replayOf: (word) => this.replayDecls.get(word),
      // 标注带显示名（boot 注入解析器；缺省 = 只标 id）
      ...(isGroupStream ? { speakerOf: (id: string) => groupSpeakerLabelOf(id, this.displayName(id)) } : {}),
    });
  }

  /** 端点显示名：解析器缺席 → undefined（标注回落 id）；按 id 缓存 */
  private displayName(agentId: string): string | undefined {
    if (this.displayNameResolver === undefined) return undefined;
    if (!this.displayNames.has(agentId)) {
      this.displayNames.set(agentId, this.displayNameResolver(agentId));
    }
    return this.displayNames.get(agentId);
  }

  /**
   * 续跑状态读面（走 fold 归一事实——v1 journal 与 v2 相位行同构）：
   * run 有步/注入事实且无 run-end → 重建消息前缀 + 已提交步数（续跑准入
   * 与额度基数）+ 步序基数 stepBase（存量最大步 + 1——续跑段步序续接，
   * 同 runId 内 stepId 不撞）；重建抛错 → 'degraded'（调用方退回重投 +
   * 标注）；无步或已收束 → null（走常规链）。
   * 未提交调用合成 UNCOMMITTED_TOOL_ERROR（结果未知——唯一诚实状态）；
   * 中止步（aborted）整调用剔除、不计 committedSteps。
   */
  resumeStateFor(uuid: string, runId: string): { messages: import('ac-llm').LlmMessage[]; committedSteps: number; stepBase: number } | 'degraded' | null {
    let rf: RunFactsV2 | undefined;
    try {
      rf = readDomainFacts(this.sessionDirOf(uuid), this.agentId).runs.get(runId);
    } catch {
      return null; // 域目录级不可读（缺席等）——常规链
    }
    if (rf === undefined) return null;
    const hasSteps = rf.events.some((ev) => ev.kind !== 'tool-call-result');
    if (!hasSteps) return null;
    if (rf.end !== undefined) return null; // 已收束（run-end）
    try {
      return resumeFromFacts(rf, (w) => this.replayDecls.get(w));
    } catch {
      return 'degraded'; // 轨迹重建失败（版本不兼容等）——降级重投
    }
  }

  // 读方配平：未闭合 run 不回写（无孤儿 run 收口写面），fold 投影层合成
  // run-end(interrupted)；续跑准入以 resumeStateFor 的「无 run-end」判定。

  /**
   * inbox 在途 requestId 集（诊断/测试面）。
   */
  pendingInboxRequestIds(): Set<string> {
    const out = new Set<string>();
    // 两根并扫（sessionRoots 单源——含重定向域根，重定向会话的 inbox
    // 同样恢复不漏）
    for (const sessionsRoot of this.sessionRoots()) {
      let uuids: string[] = [];
      try { uuids = fs.readdirSync(sessionsRoot); } catch { continue; }
      for (const uuid of uuids) {
        const inboxDir = path.join(sessionsRoot, uuid, 'inbox');
        let ids: string[] = [];
        try { ids = fs.readdirSync(inboxDir).filter((n) => n.endsWith('.json')); } catch { continue; }
        for (const n of ids) {
          try {
            const env = JSON.parse(fs.readFileSync(path.join(inboxDir, n), 'utf-8')) as { requestId?: unknown };
            if (typeof env.requestId === 'string' && env.requestId !== '') out.add(env.requestId);
          } catch { /* 坏封跳过 */ }
        }
      }
    }
    return out;
  }

  /**
   *  结构化行读面（SessionShim.records 转发目标——主线 SessionService.records
   *  的壳侧等价）。context 行（v1 role 判别 + v2 type:'context'，存量）与
   *  inject 事件（v2 现行——run 活跃期注入经 journalInject 落账）统一投影为
   *  「role:context 行」，seq 升序：source = 行自有 source（context）/
   *  injectSource（inject 事件——注入行的来源词汇在 injectSource 键上）。
   *  纯读侧——不触写面与 fold。域目录不可读 = 空清单（fail-open，消费方
   *  去重/锚检测降级）。
   */
  recordsFor(uuid: string): Array<LedgerRecordRow> {
    let facts: ReturnType<typeof readDomainFacts>;
    try {
      facts = readDomainFacts(this.sessionDirOf(uuid), this.agentId);
    } catch {
      return [];
    }
    // 压缩边界过滤：被任一代 shadow 的行不在回放（LLM 不可见），「在场
    // 判定」类消费（ac-skill 跨 run 去重 / ac-memory 锚检测）必须按回放口径
    // ——物理在场≠回放在场（压缩后旧技能注入行物理在账本但已 shadow，不过
    // 滤会让 load_skill 回执 injected 而正文永不重注）。谓词单源 rowShadowedBy
    //（时刻放行 → seq 位置维 → 时刻维）——与 foldLlmReplay 同谓词同入参：
    // context 行时刻经 msOf 归一恒数字（缺 = 0），v1 无 seq 行按时刻维判
    //（时刻键名必须是 `timestamp`——简写 `{ ts }` 谓词读不到，v1 无 seq 行
    // 会一律放行，回放已 shadow 的旧行仍投影「在场」→ 锚检测误命中）；
    // 无 seq 且无时刻（仅 v1 journal 注入行可能）保守放行。
    // 整理轮残留（归档整理请求行 + 整理轮自身的行）带 residue 标记——按时刻
    // 随本代压缩出清，与 foldLlmReplay 同谓词。
    const boundaries = facts.compactions;
    const shadowedOf = (seq: number | undefined, ts: number | undefined, residue = false): boolean => {
      if (boundaries.length === 0 || (seq === undefined && ts === undefined)) return false;
      return boundaries.some((b) => rowShadowedBy(
        { ...(seq !== undefined ? { seq } : {}), ...(ts !== undefined ? { timestamp: ts } : {}), residue }, b,
      ));
    };
    const out: Array<LedgerRecordRow & { seq?: number }> = [];
    for (const c of facts.contexts) {
      if (shadowedOf(c.seq, c.timestamp, isArchiveReviewResidue({ source: c.source, run: c.run }))) continue;
      out.push({
        role: 'context', source: c.source, agent_id: c.agentId, content: c.content,
        ...(c.injectSource !== undefined ? { injectSource: c.injectSource } : {}),
        ...(c.label !== undefined ? { label: c.label } : {}),
        ...(c.payload !== undefined ? { payload: c.payload } : {}),
        ...(c.run !== undefined ? { run: c.run } : {}),
        ...(c.seq !== undefined ? { seq: c.seq } : {}),
      });
    }
    for (const rf of facts.runs.values()) {
      for (const ev of rf.events) {
        if (ev.kind !== 'inject') continue;
        if (shadowedOf(ev.seq, ev.timestamp, isArchiveReviewResidue({ run: ev.run }))) continue;
        out.push({
          role: 'context', source: ev.injectSource ?? 'inject', agent_id: this.agentId, content: ev.content,
          ...(ev.injectSource !== undefined ? { injectSource: ev.injectSource } : {}),
          ...(ev.label !== undefined ? { label: ev.label } : {}),
          ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
          run: ev.run,
          ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
        });
      }
    }
    // 无 seq 的 v1 存量行归位最旧（文件序天然在前），不排到尾部冒充「最新」
    // ——否则锚扫描永命中旧行（冻结 → 无限重注）；消费方「取最近」类序依赖
    // 以 v2 seq 为准，v1 行只作存量材料在场。
    out.sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1));
    return out;
  }

  /** 尾锚直读（archive 行消费——二次归档去重锚） */
  archiveAnchorOf(uuid: string) {
    return readAnchor(this.sessionDirOf(uuid));
  }

  /** 归档重写（archive 行编排调用——物理面归 writer.compact；per-uuid
   * writer 注册表路由；compress = 归档段整段单流 gzip） */
  async compactFor(uuid: string, opts: CompactOptions & { compress?: boolean }): Promise<CompactReport> {
    return this.writerFor(uuid, [this.agentId], 'user').compact(opts);
  }

  /** 压缩事件落账（archive 行编排消费：语义边界先 durable，物理回收随后
   *  （或解耦延后）经 compactFor。opts.summary 可空——概要协议不合格时本代
   *  无新概要；stats/model 审计面随行。） */
  async compactionFor(uuid: string, runId: string, opts: { summary?: string; shadowedSeq?: number; stats?: { shadowedRows?: number; estimatedTokens?: number }; model?: string } = {}): Promise<number> {
    return this.writerFor(uuid, [this.agentId], 'user').compaction(runId, opts);
  }

  /** 机制 run 收束（薄壳：整理轮走普通 run 语义，无生产消费方——仅供
   *  恢复面收口等残余形态，新代码不得调用） */
  async settleMechanismFor(uuid: string, runId: string, finish: RunFinish): Promise<void> {
    await this.writerFor(uuid, [this.agentId], 'user').settleMechanism(runId, finish);
  }

  // —— inbox durable（投递未消费消息；队列事实源——收束后链跑消费） ——

  // 按会话目录直操作：不经 writerFor——writer 首建即钉会话头名册
  //（participants/kind 首建生效），inbox 面以占位 [agent]/'user' 构造 writer
  // 会把新会话的头钉错；且 inboxStore 先于 deliverRow 落盘须同步 durable。
  inboxStore(uuid: string, envelope: { requestId: string; payload?: unknown }): void {
    inboxStoreAt(this.sessionDirOf(uuid), envelope);
  }

  inboxList(uuid: string): Array<{ requestId: string; envelope: unknown }> {
    return inboxListAt(this.sessionDirOf(uuid))
      .map(({ requestId }) => ({ requestId, envelope: this.inboxRead(uuid, requestId) }));
  }

  inboxRead(uuid: string, requestId: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(
        path.join(this.sessionDirOf(uuid), 'inbox', requestId + '.json'),
        'utf-8',
      ));
    } catch {
      return null;
    }
  }

  inboxClear(uuid: string, requestId: string): void {
    inboxClearAt(this.sessionDirOf(uuid), requestId);
  }

  /**
   *  inbox 盘面快照：会话根全集（sessionRoots——布局双根 + 重定向域）×
   *  每会话 inbox/*.json 一次枚举，是 boot 恢复面（收信前快照）的枚举单源。
   *  同 uuid 多根命中（C,C 短任务两视角）只取一份——两视角解析到同一目录，
   *  重复枚举只会把同一 inbox 列两遍。只列不读：信封体仍经 inboxRead 现读。
   *
   *  归属闸：重定向域（reception 真身等）**不属于本壳**——它是宿主通道行按
   *  判定者登记给某个壳的；别的壳的 boot 快照若把它枚举进来，恢复面会把那个
   *  壳**在途**的信封当「上代遗留」重投（两进程同写一本账：seq 撞号 /
   *  compaction 双落 / archive-summary 两条）。重定向条目只认 meta/sessions 登记
   *  agentId === 本壳的那条；无登记 = 非本壳会话（fail-closed：不重投，留给它的壳
   *  自己的 boot）。
   */
  inboxSnapshot(): InboxSnapshot {
    const out = new Map<string, string[]>();
    const table = this.redirectTable();
    for (const root of this.sessionRoots()) {
      let uuids: string[] = [];
      try { uuids = fs.readdirSync(root); } catch { continue; }
      for (const uuid of uuids) {
        if (out.has(uuid)) continue;
        // 重定向会话只认登记归属本壳的条目（meta/sessions/<uuid>.json agentId）
        if (table.has(uuid) && !this.ownsRedirectedSession(uuid)) continue;
        try {
          const ids = fs.readdirSync(path.join(this.resolveDirIn(table, 'session', uuid), 'inbox'))
            .filter((n) => n.endsWith('.json'))
            .map((n) => n.slice(0, -5));
          if (ids.length > 0) out.set(uuid, ids);
        } catch { /* 无 inbox 目录——不入快照 */ }
      }
    }
    return out;
  }
}

/**
 * 续跑前缀重建（v1 journal 与 v2 相位行经归一化同构）：事件行序遍历——
 * 注入入序；步按首见序分组；未提交调用合成 UNCOMMITTED_TOOL_ERROR（结果
 * 未知）；中止步整调用剔除（aborted 是明确未执行）、不计 committedSteps。
 * 思考相位随步携带（与 settle 后回放同形）。无有效消息 → null。
 */
function resumeFromFacts(rf: RunFactsV2, replayOf?: (word: string) => 'original' | 'wrapper' | 'none' | undefined): { messages: LlmMessage[]; committedSteps: number; stepBase: number } | null {
  const results = new Map<string, { ok: boolean; output?: unknown; error?: string }>();
  for (const ev of rf.events) {
    if (ev.kind === 'tool-call-result' && ev.subcall !== true) results.set(ev.toolCallId, ev.result);
  }
  interface StepAcc { content: string[]; reasoning: string[]; calls: Array<{ id: string; name: string; arguments: string }> }
  // 步桶键 = 段序:步序（同 runId 续跑步序回落 → 新段开桶，foldStepsOf 同源）；
  // 事件 → 键定档供下方发射循环复用（keyer 有态——两遍遍历各起实例会错位）
  const acc = new Map<string, StepAcc>();
  const keys = new Map<object, string>();
  const keyOf = stepBucketKeyer();
  let maxStep = -1;
  for (const ev of rf.events) {
    if (ev.kind === 'tool-call-result') continue;
    if (ev.kind === 'inject') continue;
    if (ev.step > maxStep) maxStep = ev.step;
    const key = keyOf(ev);
    keys.set(ev, key);
    if (!acc.has(key)) acc.set(key, { content: [], reasoning: [], calls: [] });
    const s = acc.get(key)!;
    // 思考相位进续跑协议面——live assistantOf 与 settle 后回放都带，续跑
    // 前缀不带 = 同 run 内前后形态分裂
    if (ev.kind === 'reasoning') { s.reasoning.push(ev.text); continue; }
    if (ev.kind === 'content') s.content.push(ev.text);
    else s.calls.push({ id: ev.toolCallId, name: ev.name, arguments: ev.arguments });
  }
  const out: LlmMessage[] = [];
  let committedSteps = 0;
  // 注入点 = 事件行序（步首见序与注入交错还原——v1 seq 序同构）
  const seenSteps = new Set<string>();
  for (const ev of rf.events) {
    if (ev.kind === 'inject') {
      // 续跑前缀的 inject 与 settle 后回放同字节（包裹 + 声明分档；烘焙
      // passthrough）——否则 resume 所见 ≠ 事后回放所见
      const kind = (ev.injectSource !== undefined ? replayOf?.(ev.injectSource) : undefined) ?? 'wrapper';
      if (kind === 'none') continue;
      out.push({ role: 'user', content: kind === 'wrapper' ? wrapSystemReminder(ev.content) : ev.content });
      continue;
    }
    if (ev.kind !== 'reasoning' && ev.kind !== 'content' && ev.kind !== 'tool-call') continue;
    const key = keys.get(ev)!;
    if (seenSteps.has(key)) continue;
    seenSteps.add(key);
    const s = acc.get(key)!;
    const content = s.content.join('');
    const reasoning = s.reasoning.join('');
    const meter = rf.meters.get(ev.step);
    // 中止/错误步：调用从未执行且参数可能截断——整
    // 调用剔除（不合成 UNCOMMITTED——那是「结果未知」的语义；aborted 是
    // 明确未执行）。部分正文/思考如实保留（携带面），不计入 committedSteps。
    if (meter?.aborted === true) {
      if (content.trim() !== '' || reasoning) out.push({ role: 'assistant', content, ...(reasoning ? { reasoning } : {}) });
      continue;
    }
    if (content.trim() === '' && s.calls.length === 0 && !reasoning) continue;
    if (s.calls.length > 0 && s.calls.every((tc) => results.has(tc.id))) committedSteps += 1;
    out.push({
      role: 'assistant',
      content,
      ...(reasoning ? { reasoning } : {}),
      ...(s.calls.length > 0 ? { tool_calls: s.calls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments } })) } : {}),
    });
    for (const tc of s.calls) {
      out.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(results.get(tc.id) ?? { ok: false, error: UNCOMMITTED_TOOL_ERROR }) });
    }
  }
  return out.length === 0 ? null : { messages: out, committedSteps, stepBase: maxStep + 1 };
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 账本服务（preview 壳 ledger 行提供——writer 面 + journal 计量） */
    ledger: LedgerService;
  }
  interface Events {
    /**
     * user 会话有新行落账（纯通知：宿主观测点 = user 桩投递后 / agent 终稿
     * 通知信到达）。通知不伴随宿主写入——语义是「该会话 agent 域有新事实，
     * 缓存摘要宜失效」，装载对账
     * 仍是兜底。消费方：singles 行清单注册表条目标 stale。
     *
     * @mode emit
     * @scope host（user 会话观测点只在宿主进程）
     * @param conversationId 会话 id
     */
    'ledger/viewer-appended'(conversationId: string): void;
    /**
     * journal 步行落盘完成：seq 已 durable 的步级身份锚补发面——刻意晚于
     * 落盘（「事件先于落盘」不反转：本事件语义即「该 seq 已可引用」）。
     * ws-bridge 直转前端（步级 seq 水位 + 直播行 seq 锚）。
     *
     * @mode emit
     * @param payload 会话/run/步身份 + 落盘行分配的 seq
     */
    'ledger/step-journaled'(payload: { agent: string; conversationId: string; runId: string; step: number; seq: number; stepId?: string }): void;
    /**
     * 事件日志追加 durable（step-journaled 的泛化）：单个串行队列切片内
     * 追加到 messages.jsonl 的行全集（含分配好的 seq）。语义 = 「这些 seq
     * 已可引用」——刻意晚于落盘（fsync 后回调）。宿主直播管线据此投影转发
     * （帧 = 事件的视图，收敛信号 = type:'run-end' 行）。
     *
     * @mode emit
     * @param payload 会话身份 + 追加行全集（判别字段 type 在行上）
     */
    'ledger/event-appended'(payload: { agent: string; conversationId: string; rows: Array<Record<string, unknown>> }): void;
  }
}

/** ledger 行工厂（boot rowAssemblers 装配——数据根/agentId 显式注入） */
export function makeLedgerRow(options: LedgerRowOptions): Plugin {
  return {
    name: 'shell-ledger-row',
    inject: [],
    apply(ctx: Context) {
      ctx.plugin(class extends LedgerService {
        constructor(c: Context) { super(c, options); }
      });
    },
  } satisfies Plugin;
}
