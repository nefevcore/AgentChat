// ============================================================
// orchestrator.ts —— 宿主 app 编排面（cr-551，8.9 前置第二批）
//
// 按需拉起触发链（协议 B1/D2 语义的编排落地）：
//   邮局投递遇不可达端点（ensureHook）→ 落箱照常 → fire-and-forget
//   拉起该 agent 的壳（superviseShell——幂等）→ adopted 即转投 outbox
//   滞留信（D2 节拍 2，adoptShell 链内既有）→ 旁带流 re-tap（新壳
//   新连接——B3 壳死即丢语义的回收面）。
//
// superviseShell 句柄池 = 编排面唯一壳持有面：宿主 boot 起壳先经此处
//（ensureAgent），后续心跳判死/崩溃重拉/熔断全由句柄自持。
//
// 纯域可测：拉起链全注入（SuperviseAdopter / dataRoot 路径拼装注入）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type PostOffice, type ReachabilityTable } from 'ac-post-office';
import { probeIpc } from 'ac-envelope-core';
import { isReservedEndpointId } from 'ac-agents-core';
import { appendSystemEvent } from 'ac-system-events';
import { manageRoundTrip } from 'ac-envelope-core';
import { adoptShell } from './orchestrate.ts';
import { hostLog } from './host-log.ts';
import { superviseShell, type SuperviseHandle, type SuperviseSpawnInput, type SuperviseAdopter, type SuperviseEvent } from './supervise.ts';
import { adoptSocketShell } from './takeover.ts';

/** 编排面装配入参 */
export interface OrchestratorOptions {
  /** 可达表（缺省 = postOffice.reach——同表共治） */
  reach?: ReachabilityTable;
  dataRoot: string;
  catalogFile: string;
  bootFile: string;
  postOffice: PostOffice;
  /** 旁带流 re-tap 面（web 环在场时注入——host-web tapAgent） */
  tap?: (agentId: string, transportHint: string) => Promise<void>;
  /** mock provider（dev/无凭据环境——壳 argv 注入；缺省 false 生产档） */
  mockProvider?: boolean;
  /** 宿主 boot 入口 + 端口（D5 边 2 cr-612：壳 argv 注入——复活职责武装） */
  hostBoot?: string;
  hostPort?: number;
  /** 拉起链注入（测试替身）；缺省 = adoptShell 真链 */
  adopt?: SuperviseAdopter;
  /** 开发者模式开关读取（cr-1097）：true = 拉壳时注入
   *  AGENTCHAT_DEV_MODE=1（壳侧系统域双禁默认表不注入）。每次拉壳现取——
   *  boot 侧闭包读 config settings.devMode，UI 保存热更后新拉壳即时生效。 */
  devModeOf?: () => boolean;
  /** supervise 面板注入（测试——退避档/心跳） */
  superviseOptions?: Omit<Partial<import('./supervise.ts').SuperviseOptions>, 'adopt'>;
  /** socket manage 探活超时（缺省 4s） */
  manageProbeMs?: number;
  /** boot 窗口等待（缺省 15s——锁已持有而 ipc 未 listen 的 connect 失败在此窗内重试，cr-681） */
  manageBootWaitMs?: number;
  /** socket manage 控制帧超时（缺省 60s——与 adoptShell.control 同档） */
  manageFrameMs?: number;
  /**
   * 拉起并发门（cr-962）：同时在飞的 spawn·adopt ≤ 此值（缺省 2）。冷态下
   * N 只壳并发 spawn 互拖 N 倍单只延迟（共享页缓存/AV 队列/磁盘——五 agent
   * 同秒超时现场）；超出的 ensureAgent 排队，串行化让后来者搭先行者预热车。
   */
  maxConcurrentSpawns?: number;
  /** adopt 超时补拉次数（缺省 2——慢启动 ≠ 死，指数退避基数 spawnRetryBaseMs） */
  spawnRetries?: number;
  /** 补拉退避基数 ms（缺省 3s，翻倍递增；补拉间隔不占并发位） */
  spawnRetryBaseMs?: number;
  /** 拉起终败冷却窗 ms（缺省 60s——窗内按需拉起快速失败，防周期补拉成 spawn 风暴） */
  spawnFailCooldownMs?: number;
  /**
   * run 节拍落盘面（cr-740 运维日志；缺省 = 滚动落
   * dataRoot/.runtime/logs/runbeat-<agent>.log，cap 512KB——shell-<agent>.log
   * 同机制）。时间戳宿主侧盖（壳 TSV 无时标——行到达即写）。
   */
  /**
   * 状态对账下沉口（cr-748）：活壳 run-state 对拍驱动的宿主侧动作面——
   * 缺席 = 对账静默（诊断面缺席不反噬）。观察型（emit 语义）：拉起/respawn
   * 归监护链，本面只投递。
   */
  onReconciled?: (event: ReconcileEvent) => void;
  /**
   * 监护事件下沉口（cr-1984）：superviseShell 的编排事件（adopted / respawned /
   * shell-exit / declared-dead / circuit-broken）逐条透传——宿主 boot 接到
   * ctx.emit('host/supervise-event')，消费方 = ac-alerts（壳崩溃 / 判死告警源）。
   * 缺席 = 事件只留在句柄 superviseEvents 数组（既有诊断面语义不变）。
   */
  onSuperviseEvent?: (event: SuperviseEvent) => void;
}

/** cr-748 状态对账事件（宿主侧动作面） */
export type ReconcileEvent =
  | { type: 'run-settled'; agentId: string; runId: string; conversationId: string; finish: string; finishedAt: number } // finish = 壳 recentSettled 的 run 收束词原样（cr-1616 五词）
  | { type: 'shell-emerged'; agentId: string }; // 盘上出现活锁壳而可达表缺席（多见于宿主换代后的孤壳）

export interface OrchestratorHandle {
  /** 按需拉起（幂等——首次真拉起，后续复用句柄） */
  ensureAgent(agentId: string): Promise<SuperviseHandle>;
  /**
   * 宿主换代后活壳完整接管（cr-967，替代 cr-659 降级收复）：盘上活锁壳建
   * socket-only 句柄入池（心跳判死/idle 收割/崩溃感知/按需重拉全链就位），
   * 返回接管数。可达登记 + re-tap 走 ensureAgent adopted 同链。
   */
  adoptLiveShells(): Promise<number>;
  /**
   * 控制帧往返（控制面统一入口）：句柄池活壳 → 盘上活锁壳（socket manage 通道）
   * → 按需拉起。控制面不绑拉起所有权——宿主换代后活壳（stdin 管道已随旧宿主
   * 消失）仍可受控，不再靠「再 spawn 一只壳」（必被单例锁拒）。
   */
  control(agentId: string, frame: Record<string, unknown>): Promise<unknown>;
  /** 盘上活壳清单（持 activation.lock 且 holder 活着——含换代前拉起的孤壳） */
  liveShellIds(): string[];
  /**
   * 只读状态探测（cr-748）：盘上活锁壳逐个经 socket manage 通道取 run-state
   * 快照。**绝不拉起**——探针失败（锁缺席/holder 死/连不上/超时）= 本拍无
   * 数据，spawn 恒归信件驱动的拉起链。返回 per-agent 快照（探测失败的壳
   * 缺席——调用方据此判「壳不在」而非「壳闲」）。
   */
  peek(): Promise<Map<string, RunStateSnapshot>>;
  /**
   * 拉壳在飞集（cr-840）：ensureAgent 已发起但 boot.ready 未达的 agent——
   * spawn → adopt 窗口。前端运行状态卡据此显示「正在启动 Agent 壳」。
   * 只读快照（新数组），调用方不改内部 Map。
   */
  spawningIds(): string[];
  /** 壳句柄池视图（诊断） */
  handles(): Map<string, SuperviseHandle>;
  /** 邮局 ensure 钩子（boot 接线面——直接作为 setEnsureHook 入参） */
  ensureHook: (target: string) => void;
  /** 收束全部监护（宿主 close 面） */
  close(): void;
}

/**
 * 宿主 app 编排面：句柄池 + 按需拉起 + re-tap + 邮局钩子。
 */
/** run 活动桶（壳侧 conversation.runState 的 run 面——cr-1611）。相位字段缺席 =
 *  老壳回执回填 / 首 step 前窗口；消费方遇未知相位不做时间判定（宁漏不误）。 */
export interface RunStateRunBucket {
  runId: string | null;
  startedAt: number;
  /** 循环相位（词表归 ac-agent-loop 的 LoopRunPhase——宿主不依赖壳行包，镜像侧按线协议字面量书写） */
  phase?: 'thinking' | 'acting';
  /** 进入当前相位的时刻 */
  since?: number;
  /** 已完成步数 */
  step?: number;
  /** phase = acting 时非空：在途工具 */
  tools?: Array<{ name: string; startedAt: number }>;
}

/** 会话活动桶：run / queue / pending 三面——run 缺席 = 该会话此刻只有排队或等人 */
export interface RunStateConversationBucket {
  conversationId: string;
  run?: RunStateRunBucket;
  /** 排队中、未起 run */
  queue: Array<{ id: string; enqueuedAt: number; source: string }>;
  /** 该会话未答复的交互（等人事实——挂在会话上，不挂在 run 上） */
  pending: Array<{ id: string; kind: 'ask' | 'approval'; since: number }>
}

/** 活壳 run-state 快照（壳侧 conversation.runState 投影——cr-748 对账面数据源）。
 *  cr-1611 分桶形状，**镜像类型单源**：poller / boot 镜像端口 / ac-host-webui
 *  （ac-host-app/orchestrator 导出面）共用本定义，不再各处手写。 */
export interface RunStateSnapshot {
  bootId: string;
  busy: boolean;
  conversations: RunStateConversationBucket[];
  recentSettled: Array<{ runId: string; conversationId: string; finishedAt: number; finish: string }>;
}

// —— run-state 回执抄写（壳侧回执是外部输入：逐字段重建、不持引用——宿主对自身
//    内存的保护；形状不符的条目/字段丢弃而非透传） ——
const strOf = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const numOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

function copyRunBucket(r: Record<string, unknown>): RunStateRunBucket {
  const phase = r.phase === 'thinking' || r.phase === 'acting' ? r.phase : undefined;
  const since = numOf(r.since);
  return {
    runId: strOf(r.runId) ?? null,
    startedAt: numOf(r.startedAt) ?? 0,
    // 相位与进入时刻同进同出（半套 = 坏回执，整体按无相位处理）
    ...(phase !== undefined && since !== undefined
      ? {
        phase,
        since,
        step: numOf(r.step) ?? 0,
        tools: Array.isArray(r.tools)
          ? r.tools.flatMap((t) => {
            const name = strOf((t as Record<string, unknown> | null)?.name);
            const startedAt = numOf((t as Record<string, unknown> | null)?.startedAt);
            return name !== undefined && startedAt !== undefined ? [{ name, startedAt }] : [];
          })
          : [],
      }
      : {}),
  };
}

function copyConversationBuckets(raw: unknown[]): RunStateConversationBucket[] {
  const out: RunStateConversationBucket[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const conversationId = strOf(c.conversationId);
    if (conversationId === undefined) continue;
    out.push({
      conversationId,
      ...(c.run !== null && typeof c.run === 'object' ? { run: copyRunBucket(c.run as Record<string, unknown>) } : {}),
      queue: Array.isArray(c.queue)
        ? c.queue.flatMap((q) => {
          const id = strOf((q as Record<string, unknown> | null)?.id);
          const enqueuedAt = numOf((q as Record<string, unknown> | null)?.enqueuedAt);
          return id !== undefined && enqueuedAt !== undefined
            ? [{ id, enqueuedAt, source: strOf((q as Record<string, unknown>).source) ?? 'agent' }]
            : [];
        })
        : [],
      pending: Array.isArray(c.pending)
        ? c.pending.flatMap((p) => {
          const id = strOf((p as Record<string, unknown> | null)?.id);
          const kind = (p as Record<string, unknown> | null)?.kind;
          const since = numOf((p as Record<string, unknown> | null)?.since);
          return id !== undefined && (kind === 'ask' || kind === 'approval') && since !== undefined ? [{ id, kind, since }] : [];
        })
        : [],
    });
  }
  return out;
}

/** 老壳回执（cr-1611 前的 runs[] 形状）回填为无相位的桶——跨代兼容：新宿主 × 老壳 */
function backfillConversationBuckets(runs: unknown): RunStateConversationBucket[] {
  if (!Array.isArray(runs)) return [];
  const out: RunStateConversationBucket[] = [];
  for (const r of runs as Array<Record<string, unknown> | null>) {
    const conversationId = strOf(r?.conversationId);
    if (r === null || conversationId === undefined) continue;
    out.push({ conversationId, run: { runId: strOf(r.runId) ?? null, startedAt: numOf(r.startedAt) ?? 0 }, queue: [], pending: [] });
  }
  return out;
}

export function createOrchestrator(options: OrchestratorOptions): OrchestratorHandle {
  const handles = new Map<string, SuperviseHandle>();

  const spawnInputOf = (agentId: string): SuperviseSpawnInput => ({
    agentId,
    dataRoot: options.dataRoot,
    catalogFile: options.catalogFile,
    bootFile: options.bootFile,
    reach: options.reach ?? options.postOffice.reach,
    postOffice: options.postOffice,
    ...(options.hostBoot !== undefined ? { hostBoot: options.hostBoot } : {}),
    ...(options.hostPort !== undefined ? { hostPort: options.hostPort } : {}),
    mockProvider: options.mockProvider ?? false,
  });

  const baseAdopter: SuperviseAdopter = options.adopt ?? ((input) => adoptShell(input));
  // cr-1097 开发者模式注入：adopter 层现取（非 spawnInputOf 快照——首拉后
  // ensureAgent 幂等快路 existing.restart() 复用旧 input 快照，快照字段
  // 停留首拉时刻开关态；adopter 每次 adopt〔首拉/respawn/restart〕现取，
  // config 热更后任意重拉路径即时反映当前开关）。
  const devTagged = (input: SuperviseSpawnInput): SuperviseSpawnInput =>
    options.devModeOf?.() === true ? { ...input, devEnv: { AGENTCHAT_DEV_MODE: '1' } } : input;
  // 换代接管首拉面（cr-967）：adoptLiveShells 预登记的活锁壳首次 adopt 返回
  // socket-only 句柄（无 spawn）；后续 respawn 走常规 spawn 链（kill 后锁已
  // 自然释放，ensureAgent 语义不变）。
  const takeoverLocks = new Map<string, { bootId: string; pid: number; hint: string }>();
  /**
   * 接管确认集（cr-1182 修正）：adoptLiveShells 的首拉是**接管活壳**（socket-only，
   * 壳进程没死——保壳保 run 的全部意义）。它不产生 shell-start 事件：告知 Agent
   * 「你的壳重启、进程内状态已重置」是**假信息**（会诱使它重做在途工作）。
   * adopter 打标记，取证钩子消费后即清（只影响该次 adoption）。
   */
  const takeoverAdoption = new Set<string>();
  const adopter: SuperviseAdopter = async (input) => {
    const lock = takeoverLocks.get(input.agentId);
    if (lock !== undefined) {
      takeoverLocks.delete(input.agentId);
      takeoverAdoption.add(input.agentId);
      return adoptSocketShell(
        { agentId: input.agentId, bootId: lock.bootId, pid: lock.pid, hint: lock.hint },
        {
          agentDir: path.join(options.dataRoot, 'agents', input.agentId),
          restartMarkerFile: path.join(options.dataRoot, '.runtime', 'restart-shell', input.agentId + '.json'),
          manageCall: (hint, frame, ms) => manageCall(hint, frame, ms),
          manageProbeMs,
          manageFrameMs,
        },
      );
    }
    return baseAdopter(devTagged(input));
  };

  // 拉起并发门 + 失败冷却（cr-962 冷启韧性）：并发门消群体冷启互拖；冷却窗
  // 承接 supervise 侧 adoptFailedUntil 的防风暴职责（superviseShell 实例随
  // 拉起失败丢弃，其退避门随之蒸发——per-agent 冷却归编排面自持）。
  const maxConcurrent = options.maxConcurrentSpawns ?? 2;
  const spawnRetries = options.spawnRetries ?? 2;
  const spawnRetryBaseMs = options.spawnRetryBaseMs ?? 3_000;
  const spawnFailCooldownMs = options.spawnFailCooldownMs ?? 60_000;
  let spawningCount = 0;
  const spawnWaiters: Array<() => void> = [];
  const releaseSpawnSlot = (): void => {
    spawningCount -= 1;
    const next = spawnWaiters.shift();
    if (next !== undefined) next();
  };
  const acquireSpawnSlot = (): Promise<() => void> => {
    if (spawningCount < maxConcurrent) {
      spawningCount += 1;
      return Promise.resolve(releaseSpawnSlot);
    }
    return new Promise((resolve) => {
      spawnWaiters.push(() => { spawningCount += 1; resolve(releaseSpawnSlot); });
    });
  };
  const spawnCooldownUntil = new Map<string, number>();

  // 在飞去重（cr-663 单一仲裁）：并发触发面（ensureHook / restart_shell 信封
  // 钩子 / boot 标记扫）共享同一次拉起——句柄池在 adopt 完成才登记，此前同
  // agent 的并发 ensureAgent 会各自 superviseShell → 双 spawn（R3 anomaly 线索）。
  const inflight = new Map<string, Promise<SuperviseHandle>>();
  const ensureAgent = async (agentId: string): Promise<SuperviseHandle> => {
    // cr-1175 D6 闸 2：保留端点拒拉——同名 agent 壳可达表覆写劫持宿主端点是
    // 本次事故根因，拉壳面与创建面双闸。
    if (isReservedEndpointId(agentId)) {
      throw new Error(`ensureAgent(${agentId}) 拒绝——端点保留字（host/user/@ 前缀），不可拉壳（cr-1175 D6）`);
    }
    const existing = handles.get(agentId);
    if (existing !== undefined) {
      await existing.restart(); // 幂等：死态重拉 / 活态复用
      return existing;
    }
    // 冷却窗（cr-962）：adopt 终败后的快速失败——周期补拉（poller flushOutbox）
    // 与控制面轮询在窗内零重复 spawn。
    const blockedUntil = spawnCooldownUntil.get(agentId);
    if (blockedUntil !== undefined && Date.now() < blockedUntil) {
      throw new Error('拉起退避中（adopt 刚失败，' + (blockedUntil - Date.now()) + 'ms 后放开）');
    }
    const pending = inflight.get(agentId);
    if (pending !== undefined) return pending;
    const maxAttempts = 1 + spawnRetries;
    const start = (async () => {
      for (let attempt = 1; ; attempt++) {
        // 补拉间隔不占并发位（等待期放行其它 agent 的拉起）
        if (attempt > 1) await sleep(spawnRetryBaseMs * 2 ** (attempt - 2));
        const release = await acquireSpawnSlot();
        let handle: SuperviseHandle;
        try {
          handle = await superviseShell(spawnInputOf(agentId), {
            adopt: adopter,
            ...options.superviseOptions,
            ...{ onPluginLoadFailure: options.superviseOptions?.onPluginLoadFailure },
            ...options.superviseOptions,
            ...(options.onSuperviseEvent !== undefined ? { onEvent: options.onSuperviseEvent } : {}),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // 只补拉冷启超时族（慢 ≠ 死）；锁拒/熔断/退避重试无意义，原样上抛
          if (attempt < maxAttempts && msg.includes('adopt 超时')) {
            hostLog('W', 'host.orchestrator', `ensureAgent(${agentId}) adopt 超时——冷启补拉（第 ${attempt}/${spawnRetries} 次）`);
            continue;
          }
          spawnCooldownUntil.set(agentId, Date.now() + spawnFailCooldownMs);
          throw err;
        } finally {
          release();
        }
        spawnCooldownUntil.delete(agentId);
        // 系统事件（cr-1182 批1）：**壳进程新起** = 换代事实——落 shell-start
        //（agentId 走归属位 = per-agent 作用域）。两条边界：
        //  · 挂 onAdopted 而非本次 spawn 点：restart_shell（exit 42）/ 崩溃重拉
        //    走 warden 内部 respawn 链，不经本函数——只有 adopted 回调能覆盖
        //    全部拉起形态（supervise L226 每次 adoption 触发）。
        //  · 接管活壳（adoptLiveShells 的 socket-only 首拉）不算重启——壳没死，
        //    记了即假信息。takeoverAdoption 标记消费后跳过。
        // 已 adopted 的情形单独补记（回调只对未来生效），与 re-tap 同款两段式。
        // fail-soft（纯库内吞写失败）。载荷带本代 pid（cr-1649）：注入行直接告知
        // 「当前代 pid」，Agent 据此确认自己跑在哪一代，不必再调工具探进程。
        // spawn 的 child.pid 缺席边角以 -1 哨兵——不落（渲染侧按缺席处理，不出噪声）。
        const recordShellStart = (pid: number): void => {
          if (takeoverAdoption.delete(agentId)) return; // 接管 ≠ 重启
          appendSystemEvent(options.dataRoot, 'shell-start', pid > 0 ? { pid } : {}, agentId);
        };
        handle.onAdopted((_hint, pid) => recordShellStart(pid));
        const adoptedNow = handle.superviseEvents.find((e) => e.type === 'adopted');
        if (adoptedNow !== undefined) recordShellStart(adoptedNow.pid);
        if (options.tap !== undefined) {
          handle.onAdopted((hint) => { void options.tap!(agentId, hint); });
          const hint = handle.superviseEvents.find((e) => e.type === 'adopted')?.transportHint;
          if (hint !== undefined) await options.tap(agentId, hint);
        }
        handles.set(agentId, handle);
        return handle;
      }
    })();
    inflight.set(agentId, start);
    try {
      return await start;
    } finally {
      inflight.delete(agentId);
    }
  };

  // 拉壳在飞集（cr-840）：快照读面——webui stats 轮询消费（「正在启动
  // Agent 壳」相位的宿主侧真源）。句柄池已有 = 不在飞（活态复用路径）。 
  const spawningIds = (): string[] => [...inflight.keys()];

  const reach = options.reach ?? options.postOffice.reach;

  // 撞活锁探活（cr-612 D5 边 2 / cr-659 共用依据）：读 activation.lock，
  // holder 活着返回其 pid + transportHint；死锁/缺席 = null。
  const liveShellLockOf = (agentId: string): { bootId: string; pid: number; hint: string } | null => {
    try {
      const info = JSON.parse(
        fs.readFileSync(path.join(options.dataRoot, 'agents', agentId, 'activation.lock'), 'utf-8'),
      ) as { pid: number; bootId?: unknown; transportHint: string };
      if (typeof info.pid !== 'number' || typeof info.transportHint !== 'string') return null;
      process.kill(info.pid, 0); // ESRCH = holder 已死（陈锁）
      return { bootId: typeof info.bootId === 'string' ? info.bootId : String(info.pid), pid: info.pid, hint: info.transportHint };
    } catch {
      return null;
    }
  };

  // 撞活锁救援（cr-612 D5 边 2 配套）：宿主被壳复活后可达表空白，旧壳
  // 持 activation.lock 使 adopt 必拒（单例语义）——救援 = 探活 holder
  // pid，活着即按锁内 transportHint 回登记可达（消息路径立即恢复）。监护
  // 接管的主面 = boot adoptLiveShells（cr-967）；此处只兜 boot 后新出现
  // 的盘上活锁（消息路径前置探活，不 spawn）。
  // cr-1115：锁活 ≠ ipc 就绪——壳 boot 早期即持锁，ipc listen 在整段行集
  // 装配之后。登记一律以 pipe 实连为据：探连失败但锁活 = boot 窗口常态
  //（cr-681 manage 通道同语义），不登记、不冲刷、不 spawn（锁在必拒），
  // 滞留信由 adopted 转投与 poller 下拍兜底。
  const rescueReachableFromLock = async (agentId: string): Promise<'ready' | 'booting' | null> => {
    const lock = liveShellLockOf(agentId);
    if (lock === null) return null;
    if (!(await probeIpc(lock.hint))) return 'booting';
    reach.markReachable(agentId, lock.hint);
    return 'ready';
  };

  // 宿主换代后活壳完整接管（cr-967，替代 cr-659 降级收复）：boot 扫
  // agents/*/activation.lock 探活——活壳建 socket-only 句柄入池（adopted
  // 同链触发可达登记 + re-tap + outbox 冲刷），心跳判死/idle 收割/崩溃
  // 感知/按需重拉全链就位；在途 run 的收束对账沿用 cr-748 peek 面。
  // 首次探测失败（壳恰在退出）由锁观察器以 exit 0 终结句柄——idle 自杀
  // 语义不因接管而改变（§4.2.4）。
  const adoptLiveShells = async (): Promise<number> => {
    let agentIds: string[] = [];
    try { agentIds = fs.readdirSync(path.join(options.dataRoot, 'agents')); } catch { return 0; }
    let adopted = 0;
    for (const agentId of agentIds) {
      if (handles.has(agentId) || inflight.has(agentId)) continue; // 幂等——已在监护/在飞
      const lock = liveShellLockOf(agentId);
      if (lock === null) continue; // 无锁/陈锁——归按需拉起链
      takeoverLocks.set(agentId, { bootId: lock.bootId, pid: lock.pid, hint: lock.hint });
      try {
        await ensureAgent(agentId);
        // 可达恢复 = 通道恢复（cr-885 同语义）：登记 + 滞留信即刻冲刷。
        // cr-1115：接管壳若仍在 boot 窗口（宿主换代恰好撞壳冷启，pipe 未
        // listen）本拍不登记——poller peek 下拍就绪后回登记冲刷。
        if (await probeIpc(lock.hint)) {
          reach.markReachable(agentId, lock.hint);
          void options.postOffice.flushOutbox().catch(() => { /* 转投失败留箱重试 */ });
        }
        adopted += 1;
      } catch (err) {
        takeoverLocks.delete(agentId);
        hostLog('W', 'host.orchestrator', '活壳接管失败（' + agentId + '）：' + String(err));
      }
    }
    return adopted;
  };

  // —— 控制面（cr-675）：socket manage 通道 ——
  // 控制帧此前只经 spawn 管道（stdin/stdout）——通道绑在「谁拉的壳」上，宿主
  // 换代后活壳的管道已随旧宿主消失，管理面只能靠再 spawn（单例锁必拒，用户
  // 面 = 「壳进程早退 code=1」）。壳侧把同一个 control() 开在 transportHint 上
  // （ac-envelope-core/manage.ts），本面按「池内句柄 → 盘上活锁壳 → 按需拉起」
  // 三级取通道。
  const manageProbeMs = options.manageProbeMs ?? 4_000;
  const manageFrameMs = options.manageFrameMs ?? 60_000;
  // 壳 boot 窗口（cr-681）：activation 锁在壳 boot 早期取得，ipc listen 在
  // 整段行集装载之后——两事件之间的探针 connect 必 ENOENT。这是窗口内
  // 常态而非故障：传输层失败按 holder 探活重试等窗口（锁还在时 spawn 必被
  // 单例语义拒绝，只会刷屏 + 管理面全挂）。
  const manageBootWaitMs = options.manageBootWaitMs ?? 15_000;

  /** 窗口耗尽（holder 活着但 ipc 一直没起来）——不黑名单（boot 慢≠不支持）、不 spawn（锁在必拒） */
  class ManageChannelUnreachable extends Error {}

  const isTransportError = (err: unknown): boolean => typeof (err as { code?: unknown }).code === 'string';
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  /** socket manage 往返（cr-1128 起单源 ac-envelope-core manageRoundTrip——
   * 每次独立连接，cr-656 缓存连接被换代带走的教训） */
  const manageCall = (hint: string, frame: Record<string, unknown>, ms: number): Promise<unknown> =>
    manageRoundTrip(hint, frame, ms);

  const liveShellIds = (): string[] => {
    let ids: string[] = [];
    try { ids = fs.readdirSync(path.join(options.dataRoot, 'agents')); } catch { return []; }
    return ids.filter((id) => liveShellLockOf(id) !== null);
  };

  /** 活壳探针（cr-681 含 boot 窗口重试）。返回 alive=false = 探针期间 holder 已死（拉起链正当）；回执超时原样上抛（壳不应答现场）；窗口耗尽抛 ManageChannelUnreachable。 */
  const probeLiveShell = async (agentId: string, lock0: { bootId: string; hint: string }): Promise<{ alive: boolean; hint: string }> => {
    let lock = lock0;
    const deadline = Date.now() + manageBootWaitMs;
    for (;;) {
      try {
        // 探针（run-state 只读）：区分「壳不认 manage 帧」与「壳在退出」——
        // 探针通过后控制帧自身的错误原样上抛（壳侧真实拒因，重试无意义）。
        await manageCall(lock.hint, { ctrl: 'admin', op: 'run-state' }, manageProbeMs);
        return { alive: true, hint: lock.hint };
      } catch (err) {
        if (!isTransportError(err)) throw err; // 回执超时/壳侧错误 → 壳不应答现场（上抛）
        const fresh = liveShellLockOf(agentId);
        if (fresh === null) return { alive: false, hint: lock.hint }; // holder 已死/锁消失
        if (fresh.bootId !== lock.bootId) { lock = fresh; continue; } // 壳换代——追新锁
        if (Date.now() + 300 > deadline) {
          throw new ManageChannelUnreachable('活壳 ' + agentId + '（bootId=' + lock.bootId + '，pid 活）的 manage 通道 ' + manageBootWaitMs + 'ms 内不可达——ipc 迟未 listen（boot 卡住或 ipc 起不来）');
        }
        await sleep(300);
      }
    }
  };

  // —— 只读状态探测（cr-748 状态对账批） ——
  // 与 control() 的分野：control 尾部语义 = 探不到就拉起（ensureAgent）——那是
  // 「管理面可用性」的契约；peek 是「状态观测」的契约：任何失败 = 本拍无数据，
  // 下拍再来。boot 窗口（锁已持有而 ipc 未 listen）在轮询模型下天然消化
  //（cr-681 的 15s 阻塞重试窗不需要——poller 间隔即重试）。
  const peek = async (): Promise<Map<string, RunStateSnapshot>> => {
    const out = new Map<string, RunStateSnapshot>();
    for (const agentId of liveShellIds()) {
      const lock = liveShellLockOf(agentId);
      if (lock === null) continue;
      // 可达维持（cr-748）：孤壳（宿主换代后不在可达表）回登记——消息路径
      // 不依赖下一封信触发 ensureHook。活态判定宿主侧无感知，投对账事件。
      // cr-885：可达恢复 = 通道恢复（协议 D2 节拍 2）——同步转投 outbox 滞留
      // 信。此前只登记不冲刷，滞留信要等「下一个任何 agent 的壳 adopted」的
      // 全量 flush 顺带救出（现场：creator 壳 boot 后滞留 18 分钟，靠 news 定
      // 时信间接触发才送达——poller 周期冲刷兜底见 boot.ts）。
      // cr-1115：登记前探 pipe 实连——boot 窗口（锁已持、ipc 未 listen）内
      // 不登记不冲刷（否则 connect ENOENT 被当端点死：摘项 + 「转投失败」W），
      // 下拍重探即收敛；壳真死由锁观察/判死面承载。
      if (reach.hintFor(agentId) !== lock.hint && await probeIpc(lock.hint)) {
        reach.markReachable(agentId, lock.hint);
        options.onReconciled?.({ type: 'shell-emerged', agentId });
        void options.postOffice.flushOutbox().catch(() => { /* 转投失败留箱重试 */ });
      }
      try {
        const st = await manageCall(lock.hint, { ctrl: 'admin', op: 'run-state' }, manageProbeMs) as
          | { busy?: unknown; conversations?: unknown; runs?: unknown; recentSettled?: unknown }
          | null
          | undefined;
        // 双源喂活（换代接管 D1）：探测成功 = 第二心跳源喂池内句柄——
        // spawn 壳管道损伤但循环健康不再误杀；接管壳唯一心跳源。busy 兼喂
        // 活跃时钟（接管壳 idle 证据）。
        handles.get(agentId)?.noteProbe(st?.busy === true);
        out.set(agentId, {
          bootId: lock.bootId,
          busy: st?.busy === true,
          // cr-1611：新壳回执 conversations[] 逐字段抄写；老壳（runs[]）回填无相位桶
          conversations: Array.isArray(st?.conversations)
            ? copyConversationBuckets(st.conversations)
            : backfillConversationBuckets(st?.runs),
          recentSettled: Array.isArray(st?.recentSettled)
            ? (st.recentSettled as Array<Record<string, unknown>>)
                // finish 缺席的条目不猜成成功——直接不产对账事件（读侧不替写面编事实）
                .filter((r) => typeof r.runId === 'string' && typeof r.conversationId === 'string' && typeof r.finish === 'string')
                .map((r) => ({
                  runId: r.runId as string,
                  conversationId: r.conversationId as string,
                  finishedAt: typeof r.finishedAt === 'number' ? r.finishedAt : 0,
                  finish: r.finish as string,
                }))
            : [],
        });
      } catch {
        // 探测失败（boot 窗口/退出中）——本拍无数据，不拉起
      }
    }
    return out;
  };

  /** 盘上活锁壳 socket 兜底（cr-805）：池内句柄 start 失败（锁拒/超时）但
   * 盘上活锁壳 ipc 可达 = 健康幽灵在跑 run——直接借道完成本帧；不可达 =
   * 原样上抛（错误现场已含拒因）。 */
  const controlViaLiveLock = async (agentId: string, frame: Record<string, unknown>, cause: unknown): Promise<unknown> => {
    const lock = liveShellLockOf(agentId);
    if (lock === null) throw cause;
    try {
      return await manageCall(lock.hint, frame, manageFrameMs);
    } catch (err) {
      throw new Error('活壳 ' + agentId + ' 控制帧失败（bootId=' + lock.bootId + '）：' + String(err) + ' —— 池内拉起失败：' + String(cause));
    }
  };
  /** 池内 start 失败形态（cr-805）：supervise 抛「拉起退避中」/「壳已熔断」/
   * adopt 链错误（锁拒/超时）——与壳自身控制帧错误（60s 回执超时等）区分，
   * 前者值得探盘上活锁兜底，后者上抛。 */
  const isStartFailure = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes('拉起退避中') || msg.includes('壳已熔断') || msg.includes('壳进程早退') || msg.includes('adopt 超时');
  };
  const control = async (agentId: string, frame: Record<string, unknown>): Promise<unknown> => {
    const existing = handles.get(agentId);
    if (existing !== undefined) {
      try {
        return await existing.control(frame);
      } catch (err) {
        if (!isStartFailure(err)) throw err;
        return controlViaLiveLock(agentId, frame, err);
      }
    }
    const lock = liveShellLockOf(agentId);
    if (lock !== null) {
      try {
        const probe = await probeLiveShell(agentId, lock);
        if (probe.alive) return await manageCall(probe.hint, frame, manageFrameMs);
        // holder 探针期间死了——锁已放，拉起链正当（落到下方共尾）。
      } catch (err) {
        if (err instanceof ManageChannelUnreachable) throw err; // 窗口耗尽——不 spawn（锁在必拒）
        // 探针通过但帧不应答 / 壳侧拒因 = 壳内现场——原样上抛。不降级拉起：
        // 锁还在时 spawn 必被单例语义拒（cr-675 老壳黑名单/降级路径已退役
        // ——本机已无存量老壳，2026-11-09 确认，换代接管 cr-967/968）。
        hostLog('W', 'host.orchestrator', '活壳控制帧失败（' + agentId + '，bootId=' + lock.bootId + '）：' + String(err));
        throw err;
      }
    }
    const handle = await ensureAgent(agentId);
    return handle.control(frame);
  };
  const ensureHook = (target: string): void => {
    // 活壳持锁优先（cr-647）：宿主换代后可达表空白，活壳仍持 activation.lock
    // ——先读锁探活回登记并转投滞留信（命中即返，不 spawn 必被单例拒的子壳）。
    // 此前救援只挂在 adopt 失败分支且按错误文本「activation 锁被进程」匹配，
    // 而真链 adoptShell 只产「壳进程早退（code=…）」（壳内拒绝理由不回流），
    // 救援恒不触发 → 宿主重启后活壳消息全部滞留 outbox（cr-647 现场 Phase B）。
    // cr-1115：rescue 探连异步化——boot 窗口（锁活 pipe 未 listen）返回
    // 'booting'，同样不 spawn（锁在必拒），滞留信等 listen 后由 adopted
    // 转投 / peek 回登记冲刷兜底。
    void (async () => {
      const rescued = await rescueReachableFromLock(target);
      if (rescued !== null) {
        if (rescued === 'ready') void options.postOffice.flushOutbox();
        return;
      }
      // 拉起拒绝（熔断/已停）不阻塞投递——信已落箱，恒 at-least-once；
      // 拒因上 stderr（宿主此前静默吞 = 「deliver ok 但壳永不起」零诊断面）。
      try {
        await ensureAgent(target);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        hostLog('E', 'host.orchestrator', 'ensureAgent(' + target + ') 拉起拒绝——信封滞留发件箱待转投：' + msg);
      }
    })();
  };

  return {
    ensureAgent,
    control,
    liveShellIds,
    peek,
    spawningIds,
    adoptLiveShells,
    handles: () => handles,
    ensureHook,
    close() {
      for (const h of handles.values()) h.stop();
      handles.clear();
    },
  };
}

/** CLI 直跑辅助（boot.ts 编排接线用）：编排面常量拼装 */
export function orchestratorPaths(here: string): { dataRoot: string; catalogFile: string; bootFile: string } {
  return {
    dataRoot: path.resolve(here),
    catalogFile: path.resolve(here, '../catalog/row-catalog.json'),
    bootFile: path.resolve(here, '../shell/boot.ts'),
  };
}
