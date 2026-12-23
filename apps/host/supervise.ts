// ============================================================
// supervise.ts —— 宿主常驻监护面（8.9 前置收敛第一批，cr-550）
//
// adoptShell 只消费 boot 三节拍（拉起→adopt→可达登记）；壳常驻后的监护
// 语义（协议 D2：心跳判死 / idle 收割确认 / 崩溃重拉熔断）此前无宿主
// 接线。本模块 = 常驻监护循环：
//
//   · 心跳判死（declare-dead）→ kill（假死壳强杀后 pid 真死，重拉
//     acquireActivationLock 自然获锁——陈锁接管面）；
//   · idle 收割（kill-idle）→ 壳侧 idle-exit 退码 0 自杀（四条件探针
//     壳内自持），宿主清可达表即可；
//   · 壳退出 → shellExited：respawn（指数退避重拉同链）/ broken（熔断
//     ——不再自动拉起）/ done（正常退出——来件按需拉起）；
//   · 插件装载失败回报（cr-543 → cr-1129 批4）：boot-progress.json 的
//     pluginLoadFailures 字段 → 宿主 pluginRegistry.reportLoadFailure
//    （阈值 3 熔断 → 行集条目剔除——fail-closed）。
//   · 心跳喂活（cr-1129 批4，§2.4 双源）：① 锁 mtime 文件心跳（壳 30s
//     touch）② 编排面 peek run-state 探测（noteProbe）——任一源新鲜即活。
//
// 纯域可测：拉起函数 / 时钟 / 回报面全注入。
// ============================================================
import { ShellWarden, DEFAULT_GUARDIAN_CONFIG, type GuardianEvent, type GuardianConfig } from 'ac-guardian';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { readBootProgress } from 'ac-envelope-core';
import type { ReachabilityTable, PostOffice } from 'ac-post-office';
import { hostLog } from './host-log.ts';

/** 拉起输入（adoptShell 同参——重拉同链复用） */
export interface SuperviseSpawnInput {
  agentId: string;
  dataRoot: string;
  catalogFile: string;
  bootFile: string;
  reach: ReachabilityTable;
  /** 邮局（可选——在场时 adopted 即转投 outbox 滞留信） */
  postOffice?: PostOffice;
  /** 宿主 boot 入口 + 端口（D5 边 2 cr-612：重拉同链透传壳 argv） */
  hostBoot?: string;
  hostPort?: number;
  mockProvider?: boolean;
  /** 拉壳时注入壳进程的额外 env（cr-1097 开发者模式——orchestrator
   *  adopter 层现取合成；缺省无注入 = 继承宿主 env） */
  devEnv?: Record<string, string>;
}

/** 已拉起壳（adoptShell 返回面的结构子集——本面消费的持续订阅面） */
export interface AdoptedShellFace {
  bootId: string;
  transportHint: string;
  pid: number;
  events: GuardianEvent[];
  shutdown(): Promise<number | null>;
  kill(): void;
  /** stdout 行订阅（cr-1129 批4 后纯诊断转发面——监护/协议语义已迁文件与 manage 通道） */
  onLine(cb: (line: string) => void): void;
  /** 进程退出订阅（signal = 崩溃现场） */
  onExit(cb: (code: number | null, signal: string | null) => void): void;
  /** 控制帧往返（cr-552 跨进程 dry-run——adoptShell 同面） */
  control(frame: Record<string, unknown>): Promise<unknown>;
  /** stderr 尾行快照（cr-662 诊断面——crash 退出现场；测试替身可缺） */
  stderrTail?(): string[];
}

/** 拉起函数面（adoptShell——经注入破模块环） */
export type SuperviseAdopter = (input: SuperviseSpawnInput) => Promise<AdoptedShellFace>;

/** 插件装载失败回报面（生产 = pluginRegistry.reportLoadFailure） */
export type LoadFailureSink = (name: string, error: string) => Promise<void>;

/** 监护事件（宿主编排面消费——日志/告警面） */
export type SuperviseEvent =
  | { type: 'adopted'; agentId: string; bootId: string; transportHint: string; pid: number }
  | { type: 'respawned'; agentId: string; attempt: number; delayMs: number }
  | { type: 'shell-exit'; agentId: string; code: number | null; signal?: string | null; stderrTail?: string[] }
  | { type: 'declared-dead'; agentId: string; reason: 'heartbeat-lost' | 'idle-exit' }
  | { type: 'circuit-broken'; agentId: string; consecutiveCrashes: number };

export interface SuperviseOptions {
  adopt: SuperviseAdopter;
  /** 插件装载失败回报面（缺席 = 静默丢弃——CLI 直连形态无宿主） */
  onPluginLoadFailure?: LoadFailureSink;
  config?: Partial<GuardianConfig>;
  now?(): number;
  /** 监护 tick 周期（缺省 = 心跳周期） */
  tickIntervalMs?: number;
  /**
   * 重拉延迟基数（缺省 1.5s）。指数退避档（cr-551）：延迟 = base ×
   * factor^crashCount，cap 60s，jitter ±20%（主线 supervisor-core 默认档
   * 同源值内联——壳级档与宿主进程级一致）。基档复位时机 = warden 计数
   * 复位（正常退出 code 0 / 崩溃窗外滚动）。
   */
  respawnDelayMs?: number;
  /** 退避因子（缺省 2） */
  backoffFactor?: number;
  /** 退避上限 ms（缺省 60s） */
  backoffCapMs?: number;
  /**
   * 崩溃存活判定窗（缺省 30s——主线 supervisor-core bootOkMs 同值）：壳
   * 活过该窗后崩溃 = 稳定壳偶发崩，退避归零基档；窗内即崩 = 启动失败
   * 族，指数位累计。
   */
  bootOkMs?: number;
  /**
   * tick 泵注入（测试面——同步驱动监护循环，替代真实 setInterval）。
   * 返回停泵函数。缺省 = 真实 setInterval（unref）。
   */
  tickPump?(onTick: () => void, intervalMs: number): () => void;
  /**
   * 监护事件出口（cr-1984）：每个编排事件（adopted / respawned / shell-exit /
   * declared-dead / circuit-broken）入数组的同时同步回调——宿主 boot 接到
   * ctx.emit('host/supervise-event')，消费方 = ac-alerts 告警源（壳崩溃 / 判死）。
   * 此前 superviseEvents 数组唯一消费是查 adopted（re-tap / shell-start），
   * 注释自称「告警面」而无消费方。回调异常不阻断监护链（观察者语义）。
   */
  onEvent?: (e: SuperviseEvent) => void;
}

/** 监护句柄（宿主 boot 持有） */
export interface SuperviseHandle {
  agentId: string;
  /** warden 事件流（三节拍 + 判死/熔断——诊断面） */
  events: GuardianEvent[];
  /** 监护编排事件流（本模块动作面） */
  superviseEvents: SuperviseEvent[];
  /** 优雅停（shutdown 帧——壳退码 0）+ 停监护循环 */
  shutdown(): Promise<number | null>;
  /** 强杀兜底（+ 停监护循环） */
  kill(): void;
  /** 停监护循环（宿主 close 面调用——不再重拉） */
  stop(): void;
  /** 是否熔断（熔断后不再自动拉起） */
  isBroken(): boolean;
  /**
   * 按需拉起（幂等——已在监护即复用）：邮局判不可达触发链的拉起面。
   * 熔断态抛错（熔断 = 宿主重启入口解，不静默半拉起）。
   */
  restart(): Promise<void>;
  /** adopted 订阅（每次拉起/重拉成功后回调——re-tap 面经此接线；pid = 本代壳进程，
   *  cr-1649 系统事件载荷用） */
  onAdopted(cb: (hint: string, pid: number) => void): void;
  /**
   * socket 探测喂活（换代接管 D1 双源之二）：编排面 peek 成功后接线——
   * spawn 壳与接管壳共用（双源任一在喂即活）。
   */
  noteProbe(busy?: boolean): void;
  /**
   * 控制帧往返（cr-552）：经当前壳实例转发；无活壳（idle 自杀/崩溃后）
   * 经 restart 按需拉起后转发。熔断态抛错（同 restart 语义——不静默半拉起）。
   */
  control(frame: Record<string, unknown>): Promise<unknown>;
}

/** 常驻监护壳：拉起 + 循环监护（心跳 / idle / 崩溃三面）+ 插件失败回报 */
export async function superviseShell(
  input: SuperviseSpawnInput,
  options: SuperviseOptions,
): Promise<SuperviseHandle> {
  const config = { ...DEFAULT_GUARDIAN_CONFIG, ...options.config };
  const now = options.now ?? Date.now;
  const tickMs = options.tickIntervalMs ?? config.heartbeatIntervalMs;
  // 退避档（cr-551）：respawnDelayMs 语义从「固定档」改为「基数」；缺省值
  // 与主线 supervisor-core DEFAULT_SUPERVISION_POLICY 同源（base 1.5s / factor
  // 2 / cap 60s / jitter 0.2 / bootOk 30s）——壳级与宿主进程级监护档一致。
  // 指数位 = 自持 streak（存活驱动，主线语义）：壳活过 bootOkMs 后崩溃 =
  // 稳定壳偶发崩归零基档；窗内即崩（启动失败族）才累计抬档。
  const respawnBaseMs = options.respawnDelayMs ?? 1_500;
  const backoffFactor = options.backoffFactor ?? 2;
  const backoffCapMs = options.backoffCapMs ?? 60_000;
  const bootOkMs = options.bootOkMs ?? 30_000;
  let backoffStreak = 0;
  let adoptedAt = 0;
  // adopt 失败退避窗（cr-805）：窗内的按需 start() 快速失败不再 spawn——
  // 此前控制帧每拍轮询都重新 spawn 再被单例锁拒（幽灵持锁期叠加成风暴）。
  // 窗长 = 退避基档（首次档，不指数）；拉起成功即复位——正常拉起不受罚。
  let adoptFailedUntil = 0;
  const warden = new ShellWarden(input.agentId, config);
  const events: GuardianEvent[] = [];
  const superviseEvents: SuperviseEvent[] = [];
  const adoptedCallbacks: Array<(hint: string, pid: number) => void> = [];
  let attempt = 0;
  let stopped = false;
  let broken = false;
  let starting = false;
  let current: AdoptedShellFace | null = null;
  let respawnTimer: ReturnType<typeof setTimeout> | null = null;

  const pushEvent = (e: SuperviseEvent): void => {
    superviseEvents.push(e);
    if (options.onEvent !== undefined) {
      try { options.onEvent(e); } catch { /* 观察者异常不阻断监护链 */ }
    }
  };

  // 文件心跳源（cr-1129 批4，§2.4 源①）：壳 30s touch 锁 mtime，宿主每拍
  // 读锁 stat——mtime 新鲜（< 2 拍心跳窗）即 warden 喂活（noteProbe 面，
  // 与 peek 探测源同构）。锁缺席/过期不喂——判死链交 warden tick 既有语义。
  const lockFile = path.join(input.dataRoot, 'agents', input.agentId, 'activation.lock');
  const lockHeartbeatFresh = (): boolean => {
    try {
      const age = now() - fs.statSync(lockFile).mtimeMs;
      // 新鲜 = mtime 落在 [now - 2 拍, now]（负龄 = 时钟倒退/伪造旧锁——不喂）
      return age >= 0 && age < config.heartbeatIntervalMs * 2;
    } catch { return false; /* 锁缺席（壳退出窗）——不喂 */ }
  };

  /** 退避延迟（主线 decideOnExit 同构：delay 用累计前 streak） */
  const backoffDelay = (streak: number): number => {
    const raw = Math.min(backoffCapMs, respawnBaseMs * Math.pow(backoffFactor, streak));
    // jitter ±20%（防同批崩溃风暴同步重拉）——主线 applyJitter 同式内联
    const jitter = 1 + (Math.random() * 2 - 1) * 0.2;
    return Math.max(0, Math.round(raw * jitter));
  };

  // —— 拉起 + 接线（重拉同链） ——
  const start = async (): Promise<void> => {
    if (starting || current !== null) return;
    if (now() < adoptFailedUntil) {
      throw new Error('拉起退避中（adopt 刚失败，' + (adoptFailedUntil - now()) + 'ms 后放开）');
    }
    starting = true;
    try {
      attempt++;
      const shell = await options.adopt(input);
      adoptFailedUntil = 0; // 拉起成功复位——后续按需拉起不受罚
      current = shell;
      events.push(...shell.events);
      const adopted = shell.events.find((e) => e.type === 'adopted');
      if (adopted !== undefined) {
        adoptedAt = now();
        // cr-1129 批4：warden adopt 收口——stdout 三节拍行退役，直接合成
        // boot.ready 喂入（adoptShell 探测面/takeover 同款语义单点收敛于此）
        if (!warden.isAdopted()) {
          warden.feedLine('boot.ready\t' + shell.bootId + '\t' + shell.transportHint
            + (adopted.fingerprintRoot !== undefined ? '\t' + adopted.fingerprintRoot : ''), now());
        }
        pushEvent({ type: 'adopted', agentId: input.agentId, bootId: adopted.bootId, transportHint: adopted.transportHint, pid: shell.pid });
        // adopted 订阅面（cr-551 编排面）：re-tap 等消费方经此接线，每次
        // 拉起/重拉成功都触发（新壳新连接——旧 tap 由消费方幂等收旧）
        for (const cb of adoptedCallbacks) {
          try { cb(adopted.transportHint, shell.pid); } catch { /* 订阅方异常不阻断监护链 */ }
        }
      }
      // 装载失败回报（cr-543 → cr-1129 批4）：承载面 = boot-progress.json
      //（pluginLoadFailures 字段；stdout TSV 行退役）；代际对齐本代 bootId。
      if (options.onPluginLoadFailure !== undefined) {
        const progress = readBootProgress(path.join(input.dataRoot, 'agents', input.agentId));
        if (progress !== null && progress.bootId === shell.bootId) {
          for (const f of progress.pluginLoadFailures ?? []) {
            void options.onPluginLoadFailure(f.plugin, f.error).catch(() => {
              /* 回报失败不重试——宿主在场时下轮装载失败仍回报（计数以宿主侧档为准） */
            });
          }
        }
      }
      // 壳退出 → warden 判定（respawn / broken / done）；退出现场
      //（cr-662：signal + stderr 尾行）随编排事件面上报宿主
      shell.onExit((code, signal) => {
        hostLog('I', 'host.supervise', `壳 ${input.agentId} 退出：code=${code ?? 'null'} signal=${signal ?? ''}——warden 判定中`);
        events.push({ type: 'shell-exit', agentId: input.agentId, code });
        const tail = shell.stderrTail?.() ?? [];
        pushEvent({ type: 'shell-exit', agentId: input.agentId, code, signal, ...(tail.length > 0 ? { stderrTail: tail } : {}) });
        input.reach.markGone(input.agentId);
        current = null;
        if (stopped) return;
        const ruling = warden.shellExited(code, now());
        if (ruling === 'broken') {
          broken = true;
          hostLog('E', 'host.supervise', `壳 ${input.agentId} 判定 broken：连续崩溃熔断，不再自动重拉`);
          const last = warden.emitted().at(-1);
          const crashes = last !== undefined && last.type === 'circuit-broken'
            ? last.consecutiveCrashes
            : config.crashBackoffLimit;
          pushEvent({ type: 'circuit-broken', agentId: input.agentId, consecutiveCrashes: crashes });
          return;
        }
        if (ruling === 'respawn') {
          // respawn 观测（cr-993）：判定结果与退避延迟落日志——空窗第一段可算
          // 存活驱动 streak（主线 supervisor-core decideOnExit 同构）：活过
          // bootOkMs 的崩溃归零（稳定壳偶发），窗内即崩累计（启动失败族）；
          // 延迟用累计前 streak（首崩 = 基档）
          const livedMs = adoptedAt > 0 ? now() - adoptedAt : 0;
          const streak = livedMs >= bootOkMs ? 0 : backoffStreak;
          const delayMs = backoffDelay(streak);
          backoffStreak = streak + 1;
          hostLog('I', 'host.supervise', `壳 ${input.agentId} 判定 respawn：退避 ${delayMs}ms 后重拉（attempt=${attempt + 1}, streak=${streak}, lived=${(livedMs / 1000).toFixed(1)}s）`);
          pushEvent({ type: 'respawned', agentId: input.agentId, attempt: attempt + 1, delayMs });
          respawnTimer = setTimeout(() => {
            void start().catch(() => { /* 拉起失败保持死态——来件触发按需拉起 */ });
          }, delayMs);
        }
        // done = 正常退出（idle 自杀 / shutdown）——不重拉（来件按需拉起）
        if (ruling === 'done') hostLog('I', 'host.supervise', `壳 ${input.agentId} 判定 done：正常退出不重拉（等来件按需拉起）`);
      });
    } catch (err) {
      adoptFailedUntil = now() + backoffDelay(0); // 拉起失败退避门（cr-805）
      hostLog('E', 'host.supervise', `壳 ${input.agentId} 拉起失败：${String(err).slice(0, 160)}——退避门打开（死态等来件）`);
      throw err;
    } finally {
      starting = false;
    }
  };

  await start();

  // —— 监护循环（unref——宿主不被监护定时器吊命；测试经 tickPump 同步泵） ——
  const onTick = (): void => {
    if (stopped || broken) return;
    if (lockHeartbeatFresh()) warden.noteProbe(now());
    const ruling = warden.tick(now());
    if (ruling === 'ok') return;
    const reason = ruling === 'declare-dead' ? 'heartbeat-lost' : 'idle-exit';
    pushEvent({ type: 'declared-dead', agentId: input.agentId, reason });
    events.push({ type: 'declared-dead', agentId: input.agentId, reason });
    if (reason === 'heartbeat-lost') {
      current?.kill(); // 假死壳强杀——退出回调走 crash 分支（respawn/broken）
    } else {
      input.reach.markGone(input.agentId); // idle 收割：清表（壳自杀在途——退出回调走 done）
    }
  };
  const stopPump: () => void = options.tickPump !== undefined
    ? options.tickPump(onTick, tickMs)
    : (() => {
        const timer = setInterval(onTick, tickMs);
        timer.unref();
        return () => clearInterval(timer);
      })();

  const stop = (): void => {
    stopped = true;
    if (respawnTimer !== null) clearTimeout(respawnTimer);
    stopPump();
  };

  /** 控制帧转发（cr-552 跨进程 dry-run）：无活壳按需拉起（idle 自杀/正常
   * 退出后——与 ensureAgent 同语义）；熔断态抛错（不静默半拉起）。 */
  const doControl = async (frame: Record<string, unknown>): Promise<unknown> => {
    if (broken) throw new Error('壳已熔断（' + input.agentId + '）——控制帧无面');
    if (current === null) {
      if (stopped) throw new Error('监护已停（' + input.agentId + '）——不再拉起');
      await start();
    }
    return current!.control(frame);
  };

  return {
    agentId: input.agentId,
    events,
    superviseEvents,
    shutdown: async () => { stop(); return current?.shutdown() ?? null; },
    kill: () => { stop(); current?.kill(); },
    stop,
    isBroken: () => broken,
    restart: async () => {
      if (broken) throw new Error('壳已熔断（' + input.agentId + '）——宿主重启入口解，不自动重拉');
      if (stopped) throw new Error('监护已停（' + input.agentId + '）——不再拉起');
      if (current !== null || starting) return; // 在监护中——幂等复用
      await start();
    },
    onAdopted: (cb) => { adoptedCallbacks.push(cb); },
    noteProbe: (busy) => { warden.noteProbe(now(), busy === true); },
    control: (frame) => doControl(frame),
  };
}
