// ============================================================
// orchestrate.ts —— 宿主编排面（拉起壳直到 adopt）
//
// 拉起链：spawn boot.ts（argv 注数据根/agentId/catalog）→ 探测面判据
//（锁出现 / boot-progress.json / probeIpc 实连）→ ShellWarden 三节拍 →
// adopted 时可达表登记（hint 取自锁内 transportHint）→ 邮局路由可直投。
// stdout 不承载协议（行流仅排水 + 诊断转发）；控制面走 manage 通道。
// 进程 IO 注入（spawn 接口），编排逻辑纯域可测。
// ============================================================
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { socketPathFor, readActivationLock, readBootProgress, probeIpc, appendRollingLine, manageRoundTrip } from 'ac-envelope-core';
import { writeRecipe } from 'ac-supervisor-core';
import { ShellWarden, type GuardianEvent } from 'ac-guardian';
import type { PostOffice, ReachabilityTable } from 'ac-post-office';
import { isPresetId, presetTemplateKeyOf, readAgentConfig, writeAgentConfig, type AgentConfig } from 'ac-agents-core';
import { readTemplate, materializeConfigOf, materializeTemplateSkills, templateFingerprint, recordOriginOf, type AgentTemplate } from 'ac-host-rows';
import { resolveAnchors } from './anchors.ts';
import { hostLog } from './host-log.ts';

/**
 * stderr 行钩子：壳 stderr 按行回流——转发宿主 stderr + 落滚动日志 +
 * 尾行环（退出现场）。缺省（defaultSpawn 之外的测试替身可不接）= 丢弃。
 */
export interface SpawnHooks {
  onStderrLine?(line: string): void;
}

/** spawn 注入面（测试替身）。env：额外注入子进程的环境变量（开发者模式
 *  ——宿主合成 AGENTCHAT_DEV_MODE 注入壳；缺省不传 = 继承） */
export interface SpawnFn {
  (cmd: string, args: string[], hooks?: SpawnHooks, env?: Record<string, string>): {
    pid: number;
    stdout: AsyncIterable<string>;
    /** stdin 行写口（生产 spawn 的 stdin 为 ignore，控制面走 manage 通道——此口仅接口保留；测试替身可空实现） */
    write(line: string): void;
    on(event: 'exit', cb: (code: number | null, signal: string | null) => void): void;
    kill(): void;
  };
}

/** 内置模板目录（随宿主锚走——bundle〔AGENTCHAT_HOME/templates〕/ 仓库双形态） */
const TEMPLATE_DIR = resolveAnchors(path.dirname(fileURLToPath(import.meta.url))).templatesDir;

/**
 * 预设身份模板读取：config + 自带文档全量。非预设身份（isPresetId 判定）
 * 或模板缺席 = undefined。
 */
function presetTemplateOf(agentId: string): AgentTemplate | undefined {
  if (!isPresetId(agentId)) return undefined;
  const key = presetTemplateKeyOf(agentId)!;
  return readTemplate(key, TEMPLATE_DIR) ?? undefined;
}

/**
 * 预设身份物化配置：模板剥除词法单源 materializeConfigOf——预设身份与
 * 出厂模板同源，不走裸 {id} 兜底（裸兜底 = 基础壳行集工具词，非模板行全集）。
 */
function presetConfigOf(agentId: string): Record<string, unknown> | undefined {
  const template = presetTemplateOf(agentId);
  return template === undefined ? undefined : materializeConfigOf(template.config, agentId) as unknown as Record<string, unknown>;
}

/** 品牌单映像 exe（bin/AgentChat.exe——supervisor/宿主/壳同映像，任务管理器折一行；缺席回落 node 本体）。
 * 测试环境恒回落 node：沙箱对未知镜像 exe 拒写 %TEMP%（EPERM 建激活锁），
 * vitest 数据根多在 tmpdir——品牌面只归产品宿主。 */
const AGENTCHAT_EXE = (() => {
  const p = fileURLToPath(new URL('../../bin/AgentChat.exe', import.meta.url));
  // AGENTCHAT_NO_BRANDED_EXE（诊断档）：沙箱环境拒未知镜像 exe 连
  // named pipe（EPERM）时回落 node 本体跑活体验证。
  if (process.env.AGENTCHAT_NO_BRANDED_EXE === '1') return process.execPath;
  return fs.existsSync(p) && process.env.VITEST === undefined ? p : process.execPath;
})();

function spawnOpts(extraEnv?: Record<string, string>): SpawnOptions {
  // env 显式合成（process.env 基底 + extraEnv）——缺省不传 env 字段即继承；
  // 传则显式合成，开发者模式随拉壳注入壳进程。
  // stdin 不承载协议（ignore——壳不读）；stdout/stderr 保持 pipe 供诊断
  //（行流仅排水/转发，无协议语义）。
  return extraEnv === undefined
    ? { stdio: ['ignore', 'pipe', 'pipe'], detached: true }
    : { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...extraEnv } };
}

export const defaultSpawn: SpawnFn = (cmd, args, hooks, env) => {
  // detached：壳独立进程组——宿主 exit 42/崩溃时不被 Windows Job 对象
  // 连带杀灭（保壳保 run；宿主死后壳经 host-revive/stdio 管道断检测自持存活）。
  // stdio 仍 pipe：监护面（心跳/控制帧）照常；spawn 返回对象需 unref() 由宿主退出时自然断链。
  // argv 必达：三参形态 spawn(cmd, args, opts)——丢 args 的壳裸启不 boot、
  // 零注册，全部投递积压 outbox（前端消息唤不起会话）。
  const child: ChildProcess = spawn(cmd, args, spawnOpts(env));
  let buffer = '';
  const lines: string[] = [];
  const waiters: Array<(l: string) => void> = [];
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      const w = waiters.shift();
      if (w !== undefined) w(line);
      else lines.push(line);
    }
  });
  // stderr 消费：不读会反压（64KB 管道缓冲）——长命壳反复报错可致
  //「莫名卡住」。
  let errBuffer = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    errBuffer += chunk.toString();
    let idx: number;
    while ((idx = errBuffer.indexOf('\n')) >= 0) {
      const line = errBuffer.slice(0, idx).replace(/\r$/, '');
      errBuffer = errBuffer.slice(idx + 1);
      hooks?.onStderrLine?.(line);
    }
  });
  return {
    pid: child.pid ?? -1,
    stdout: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const queued = lines.shift();
          if (queued !== undefined) {
            yield queued;
            continue;
          }
          const line = await new Promise<string>((resolve) => waiters.push(resolve));
          yield line;
        }
      },
    },
    write: (line: string) => { child.stdin?.write(line + '\n'); },
    on: (event, cb) => { child.on(event, cb); },
    kill: () => { child.kill(); },
  };
};

export interface AdoptResult {
  agentId: string;
  bootId: string;
  transportHint: string;
  warden: ShellWarden;
  events: GuardianEvent[];
  /** 壳进程 pid（精确收割锚点——绝不扫进程表） */
  pid: number;
  /** 优雅退出（manage shutdown 帧）——以进程退面 resolve 退码 */
  shutdown(): Promise<number | null>;
  /** 强杀兜底（SIGKILL） */
  kill(): void;
  /** stdout 行订阅（boot.ready 后继续到达——guardian.ping / run 节拍 / plugin.load-failed；
   * 常驻监护面〔supervise.ts〕的数据源。单订阅面——后注册覆盖） */
  onLine(cb: (line: string) => void): void;
  /** 进程退出订阅（adopt 后有效；单订阅面——后注册覆盖；signal 崩溃现场） */
  onExit(cb: (code: number | null, signal: string | null) => void): void;
  /** stderr 尾行快照（最近 50 行——退出现场随 shell-exit 事件上报） */
  stderrTail(): string[];
  /**
   * 控制帧往返（跨进程 dry-run 通道）：经 manage 通道（每次独立连接）到壳
   * control()，resolve 回执 value、壳侧拒因 reject。壳死亡时 reject。
   */
  control(frame: Record<string, unknown>): Promise<unknown>;
}

/**
 * 拉起壳直到 adopt（boot.ready）或失败（进程退出先于 ready）。
 * adopted 即登记可达表——邮局随即可直投该 agent。
 */
export async function adoptShell(
  input: {
    agentId: string;
    dataRoot: string;
    catalogFile: string;
    bootFile: string;
    reach: ReachabilityTable;
    /** 邮局（可选——在场时 adopted 即转投 outbox 滞留信〔协议 D2 节拍 2〕+
     * 壳 argv 注入 --post-office 地址：壳侧回信/usage 事件信有投递面） */
    postOffice?: PostOffice;
    /** 确定性 mock provider（e2e / 无凭据环境——model 'mock' 路由） */
    mockProvider?: boolean;
    /** 宿主 boot 入口 + 端口（壳 argv 注入 --host-boot/--host-port，邮局
     * 失联时壳侧复活宿主——与 --post-office 成对） */
    hostBoot?: string;
    hostPort?: number;
    spawnFn?: SpawnFn;
    timeoutMs?: number;
    /** 拉壳时注入壳进程的额外 env（开发者模式——宿主读 config
     *  settings.devMode 合成；undefined = 无注入 = 继承宿主 env） */
    devEnv?: Record<string, string>;
  },
): Promise<AdoptResult> {
  const spawnFn = input.spawnFn ?? defaultSpawn;
  const warden = new ShellWarden(input.agentId);
  const events: GuardianEvent[] = [];
  // stderr 诊断面：转发宿主 stderr（[shell:<agent>] 前缀——生命周期行除外，
  // 见 shouldEchoConsole）+ 滚动落 dataRoot/.runtime/logs/shell-<agent>.log
  //（cap 512KB，宿主侧盖 ISO 时标——跨日志时间线对齐）+ 尾行环（退出现场，
  // 无时标——保持错误原文）。
  const stderrLog = path.join(input.dataRoot, '.runtime', 'logs', `shell-${input.agentId}.log`);
  const stderrTailLines: string[] = [];
  // 生命周期常态行不刷宿主控制台（每次拉壳一行，纯噪音——现场在日志）；
  // 未列举行 = 未知形态，保守转发。
  const shouldEchoConsole = (line: string): boolean =>
    !(line.startsWith('[shell] boot 完成') || line.startsWith('[shell] boot 失败'));
  const reportStderr = (line: string): void => {
    if (shouldEchoConsole(line)) hostLog('E', 'host.shell:' + input.agentId, line);
    stderrTailLines.push(line);
    if (stderrTailLines.length > 50) stderrTailLines.shift();
    appendRollingLine(stderrLog, `${new Date().toISOString()} ${line}`, 512 * 1024);
  };
  // --no-warnings：消 strip-types ExperimentalWarning——每次壳 boot 固定两行
  //（warning + trace 提示），无诊断价值纯噪音；壳自身业务错误不受影响
  //（stderr 其余行照常转发）。
  const shellArgs = [
    '--no-warnings',
    '--experimental-strip-types',
    input.bootFile,
    '--data-root', path.resolve(input.dataRoot),
    '--agent-id', input.agentId,
    '--catalog', path.resolve(input.catalogFile),
    ...(input.mockProvider === true ? ['--mock-provider', '1'] : []),
    ...(input.postOffice !== undefined ? ['--post-office', input.postOffice.listeningAddress] : []),
    ...(input.hostBoot !== undefined ? ['--host-boot', input.hostBoot] : []),
    ...(input.hostPort !== undefined ? ['--host-port', String(input.hostPort)] : []),
  ];
  // 配方盘面：拉壳 argv 单源落盘——否则宿主换代后壳的重启知识只在旧宿主
  // 内存。写失败不反噬拉起（盘面退化 = 该配方缺席，恢复执行者回落自身知识）。
  try {
    writeRecipe(path.resolve(input.dataRoot), {
      id: 'shell:' + input.agentId,
      boot: { cmd: AGENTCHAT_EXE, args: shellArgs },
      policy: 'business',
      residency: 'on-demand',
      owner: 'supervisor',
      mode: 'authoritative',
      writtenAt: new Date().toISOString(),
    });
  } catch { /* 盘面退化不反噬拉起链 */ }
  const proc = spawnFn(AGENTCHAT_EXE, shellArgs, { onStderrLine: (line) => reportStderr(line) }, input.devEnv);
  // 拉起链观测：spawn → 三拍 → adopted 全程落宿主日志——空窗耗时
  // 可拆分（boot.* 节拍行在下方行循环统一计时，此处只记起点）
  const spawnAt = Date.now();
  hostLog('I', 'host.orchestrator', `拉起壳 ${input.agentId}：spawn pid=${proc.pid}（t0）`);
  // 分级预算：首拍 = 进程启动 + 全量模块装载（源码直载形态——暖态 ~1.3s，
  // 待机唤醒冷态 40~47s），固定 15s 会把慢启动判死（11 天 44 次误杀）；后续
  // 拍（lock → rows.ready → boot.ready）纯装配，冷热方差小，维持 15s。
  // timeoutMs 注入（测试）= 各拍同值。watchdog 独立定时器：检查不寄生在
  // stdout 行到达上——壳静默期无行可等，kill 会迟到（现场 47s，15s 窗形同虚设）。
  const budgets = input.timeoutMs !== undefined
    ? [input.timeoutMs, input.timeoutMs, input.timeoutMs]
    : [45_000, 15_000, 15_000];
  // 探测面轮询周期：锁出现即进节拍 1，250ms 起步
  const PROBE_POLL_MS = 250;
  // agent 配置预置（壳 boot 读 AgentConfig）——编排面确保在场（在场探测/
  // 写口走 readAgentConfig/writeAgentConfig——patch 主写）
  const agentDir = path.join(input.dataRoot, 'agents', input.agentId);
  fs.mkdirSync(agentDir, { recursive: true });
  if (readAgentConfig(input.dataRoot, input.agentId) === null) {
    // 预设身份（__<template_key>__）→ 出厂模板物化（tools/description 等
    // 全量写入，preset 剥除）+ origin 指纹记录（copy-on-write 升级通路：
    // 未编辑自动跟随模板新版）；其余身份只写 id：model 缺省由壳侧按全局
    // 池默认连接回落（写死 'mock' 会让新 agent 跑在正式宿主没有的 provider 上）
    const template = presetTemplateOf(input.agentId);
    const config = template === undefined
      ? { id: input.agentId }
      : presetConfigOf(input.agentId) as Record<string, unknown>;
    writeAgentConfig(input.dataRoot, config as unknown as AgentConfig);
    if (template !== undefined) {
      // 模板自带 .md 文档随物化落地（人设载体；skip-if-present——已存在
      // 不覆盖，用户编辑优先，与 config 兜底写同语义）
      const docs = (template.docs ?? []).filter((d) => !fs.existsSync(path.join(agentDir, d.name)));
      for (const doc of docs) fs.writeFileSync(path.join(agentDir, doc.name), doc.content, 'utf-8');
      // 模板自带技能随物化落地 files/<id>/skills/（skip-if-present 同语义）
      //——origin 记账只记实际写入集
      const skills = materializeTemplateSkills(input.dataRoot, input.agentId, template.skills ?? []);
      // origin 按落盘后的读面形态记指纹（写/读单源——记内存「模板 config 换
      // id」形态会与 boot reconcile 的读面投影恒不等，跟随分支走不到）
      recordOriginOf(input.dataRoot, input.agentId, presetTemplateKeyOf(input.agentId)!,
        templateFingerprint(template), docs, skills);
    }
  }
  // 持续订阅面（常驻监护）：adopted 后 stdout 行继续分发（心跳/
  // run 节拍/插件装载失败回报），exit 转发订阅方。单订阅——后注册覆盖。
  let lineCb: ((line: string) => void) | null = null;
  let exitCb: ((code: number | null, signal: string | null) => void) | null = null;
  // 控制帧往返面：ctrl.done/ctrl.error TSV 行拦截 → pending 队列
  // FIFO 配对（壳侧串行回执——boot.control 逐帧执行后写回执）。行拦截
  // 优先于 lineCb（控制流量不进监护面）。
  return new Promise<AdoptResult>((resolve, reject) => {
    let settled = false;
    // watchdog：到拍即杀（反幽灵语义——无节拍 = 幽灵必杀）；boot.* 节拍每
    // 到达一行进下一拍并重挂预算（慢启动 = 有节拍的慢，不该死；挂死 = 无
    // 节拍，必死）。非 boot 行（业务日志等）不重挂——挂死壳吐杂行不该续命。
    let stage = 0;
    const killState = { timedOut: false }; // 对象盒：闭包内赋值不受字面量收窄误判
    let exited = false; // 探测面停摆条件之一（reject 后无 settled 可依）
    let probeTimer: ReturnType<typeof setTimeout> | undefined; // 探测轮询链（自停：settled/exited/timedOut）
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const clearWatchdog = (): void => {
      if (watchdog !== undefined) { clearTimeout(watchdog); watchdog = undefined; }
    };
    const armWatchdog = (): void => {
      clearWatchdog();
      const budget = budgets[Math.min(stage, budgets.length - 1)]!;
      watchdog = setTimeout(() => {
        if (settled) return;
        killState.timedOut = true;
        proc.kill();
        reject(new Error('adopt 超时（第 ' + (stage + 1) + ' 拍预算 ' + budget + 'ms 用尽，无下一节拍）——已终止拉起中的壳进程'));
      }, budget);
      watchdog.unref();
    };
    armWatchdog();
    proc.on('exit', (code, signal) => {
      clearWatchdog();
      exited = true;
      // 退出现场：code/signal + 时间戳收口进日志；非正常退出
      //（含早退）同步转宿主 stderr——崩溃现场不丢。
      const exitLine = `=== exit code=${code ?? 'null'} signal=${signal ?? ''} at ${new Date().toISOString()} ===`;
      appendRollingLine(stderrLog, exitLine, 512 * 1024);
      if (code !== 0 && code !== 42) hostLog('E', 'host.shell:' + input.agentId, exitLine);
      if (!settled) {
        reject(new Error(`壳进程早退（code=${code ?? 'null'} signal=${signal ?? ''}）——未达 boot.ready；尾部 stderr 见 ${stderrLog}`));
        return;
      }
      exitCb?.(code, signal);
    });
    // 单行处理：唯一驱动方 = 探测面合成行（锁/progress/probeIpc → boot 节拍
    // 推进/warden 喂养/adopted 收口——takeover.ts 合成 boot.ready 同款）；
    // 真实 stdout 行仅诊断转发（壳零信号输出，行流不参与判据）。
    const handleLine = (line: string): void => {
      {
        if (killState.timedOut) return; // watchdog 已杀——行流停读
        if (settled) {
          // adopted 后：行直达订阅方（诊断面——日志行无协议语义）
          lineCb?.(line);
          return;
        }
        // boot.* 节拍 = 有进度：进下一拍并重挂预算（分级）。节拍行落滚动
        // 日志不刷控制台（每次拉壳 3 行必出，纯噪音；时间戳 ISO 与 shell log
        // 既有行同形，宿主侧盖）
        if (line.startsWith('boot.')) {
          stage += 1;
          armWatchdog();
          appendRollingLine(stderrLog, `${new Date().toISOString()} [host.orchestrator] 壳 ${input.agentId} 节拍 t+${((Date.now() - spawnAt) / 1000).toFixed(1)}s：${line.slice(0, 80)}`, 512 * 1024);
        }
        warden.feedLine(line, Date.now());
        const evts = warden.emitted();
        const adopted = evts.find((e) => e.type === 'adopted');
        if (adopted !== undefined) {
          // adopted 收口行同走落盘（含 boot 字样的行不进控制台）
          appendRollingLine(stderrLog, `${new Date().toISOString()} [host.orchestrator] 壳 ${input.agentId} adopted：bootId=${adopted.bootId}（spawn→ready 共 ${((Date.now() - spawnAt) / 1000).toFixed(1)}s）`, 512 * 1024);
          input.reach.markReachable(input.agentId, adopted.transportHint);
          // adopted = 通道恢复（协议 D2 节拍 2）：滞留信转投（at-least-once）
          if (input.postOffice !== undefined) {
            void input.postOffice.flushOutbox().catch(() => { /* 转投失败留箱重试 */ });
          }
          settled = true;
          clearWatchdog(); // 拉起窗结束——adopted 后不受任何预算辖制
          resolve({
            agentId: input.agentId,
            bootId: adopted.bootId,
            transportHint: adopted.transportHint,
            warden,
            events: evts,
            pid: proc.pid,
            shutdown: () => new Promise((res) => {
              proc.on('exit', (code) => res(code));
              // 关停走 manage system/shutdown 帧（takeover 同款——回执丢失
              // 无害，以进程退面为准）
              void manageRoundTrip(adopted.transportHint, { ctrl: 'system', op: 'shutdown' }, 5_000)
                .catch(() => { /* 帧丢失——kill 兜底面在外 */ });
            }),
            kill: () => { proc.kill(); },
            onLine: (cb) => { lineCb = cb; },
            onExit: (cb) => { exitCb = cb; },
            stderrTail: () => [...stderrTailLines],
            control: (frame) => manageRoundTrip(adopted.transportHint, frame, 60_000),
          });
          return; // 行流不终止——常驻监护数据源
        }
      }
    };
    void (async () => {
      for await (const line of proc.stdout) handleLine(line);
    })().catch(reject);
    // 探测面判据（唯一 adopt 判据）：锁出现（pid 代际校验）/ progress 文件
    //（rows/fingerprint/装载失败）/ probeIpc 实连驱动合成 TSV 行进 handleLine
    //（warden/adopted 收口链复用）；锁 + probeIpc 即可达 adopt（progress
    // 缺席 = 旧壳兼容形态）。
    {
      let lockSeen = false;
      let rowsSeen = false;
      let probing = true;
      const probeTick = (): void => {
        if (!probing || settled || exited || killState.timedOut) return;
        // 代际校验：只认本代 pid 持锁（上代残留锁不误判——progress 文件同款）
        const lock = readActivationLock(agentDir);
        if (lock === null || lock.pid !== proc.pid) {
          probeTimer = setTimeout(probeTick, PROBE_POLL_MS);
          probeTimer.unref();
          return;
        }
        if (!lockSeen) {
          lockSeen = true;
          handleLine('boot.lock.acquired\t' + lock.bootId + '\t' + lock.acquiredAt);
        }
        const progress = readBootProgress(agentDir);
        const mine = progress !== null && progress.bootId === lock.bootId ? progress : null;
        if (!rowsSeen && mine !== null && mine.rows !== undefined) {
          rowsSeen = true;
          handleLine('boot.rows.ready\t' + lock.bootId + '\t' + mine.rows);
        }
        void probeIpc(lock.transportHint).then((alive) => {
          if (!probing || settled || exited || killState.timedOut) return;
          if (!alive) {
            probeTimer = setTimeout(probeTick, PROBE_POLL_MS);
            probeTimer.unref();
            return;
          }
          probing = false;
          handleLine('boot.ready\t' + lock.bootId + '\t' + lock.transportHint
            + (mine?.fingerprintRoot !== undefined ? '\t' + mine.fingerprintRoot : ''));
        });
      };
      probeTimer = setTimeout(probeTick, PROBE_POLL_MS);
      probeTimer.unref();
    }
  });
}
