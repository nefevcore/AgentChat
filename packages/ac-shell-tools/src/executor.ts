// ============================================================
// ac-shell-tools/src/executor.ts —— 平台无关命令执行体
//
// 沙箱解析 / 防自杀 /
// 命令级扫描 / 前台流式超时 / 后台 job 登记对 shell 家族无感知，
// 仅依赖 ShellSpec（可执行体 + 参数前缀）与 PreparedCommand
// （预处理产物）。pwsh / bash 工具行共用同一执行体。
// 会话粘性 cwd：前台命令收尾把进程真实 cwd 写入回报文件 →
// 执行体读回存 deps.stickyCwd（会话键）→ 该会话下次调用未给 workdir
// 时作缺省。记忆只是「缺省值候选」，仍过同一沙箱解析——零状态逃逸。
// ============================================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { Context } from '@agentchat/cordis';
import type { ToolPanelFrame, ToolResult } from 'ac-tools';
import { bashCommandViolation, hostKillViolation, AUTHZ_FILE_PATTERNS, type SandboxResolver } from 'ac-sandbox-core';
import { isFullAccessCall } from 'ac-agents';
import type { AgentConfig } from 'ac-agents';
import { buildErrorMessage, isProcessAlive, killProcessTree, looksLikeInvocationError, stripAnsi, tailLogFile, truncateMiddle } from './process.ts';
import type { JobHooks, JobOutcome, JobSnapshot } from 'ac-jobs';
import { spawnSync } from 'node:child_process';
import type { ShellSpec } from './shells.ts';

/** 后台任务临时日志前缀（>1 小时清理） */
const BASH_TEMP_PREFIX = 'ac-bash-';
/** 截断输出落盘文件前缀（>24 小时清理） */
const SPILL_PREFIX = 'ac-out-';
/** 粘性 cwd 回报文件前缀（读后即删；kill/超时路径残留 >10 分钟清扫） */
const STICKY_CWD_PREFIX = 'ac-cwd-';
/** 会话 cwd 记忆条目上限（插入序 LRU——子 Agent 会话短命，防长期壳无界增长） */
const STICKY_CWD_MAX = 500;
/** 落盘文件字符上限（防失控输出撑爆磁盘；超出只留前段并标注） */
const SPILL_MAX_CHARS = 20_000_000;

/**
 * 授权工件命令通道拦截：命令文本含
 * 授权工件文件名即拒——**任何档位**（含 full-access：预授权注入的 full
 * 恰是最需拦的档位，见调用处注释）。
 *
 * ⚠️ 强度诚实标注：这是**文本级 best-effort**，不是安全边界。可绕——
 * 命令不写字面量即可通过，例如：
 *   Get-ChildItem agents/__creator__ | Where-Object { $_.Name -like '*gate*' }
 *     | ForEach-Object { Get-Content $_.FullName }        → 读到内容
 * 以及任意变量拼接（$p = "…permission" + "-gate.json"）。静态解析
 * PowerShell/bash 的路径构造不做——那需要完整语言解析，且与 dev 模式
 * 「解锁系统域」的既定语义冲突。
 *
 * 因此本闸的价值限于：拦掉顺手/无意的触碰、给出明确错误指引；**可靠性
 * 由 fs 工具面承担**（accessDeny 恒禁、路径解析后结构化判定、词表单源
 * AUTHZ_FILE_PATTERNS，覆盖 write/edit 自签路径）。shell 面的可靠
 * 封堵需独立立项（命令路径审计/执行后告警），不在此声称。
 */
function authzWriteViolation(command: string): string | null {
  const norm = command.replace(/\\/g, '/').toLowerCase();
  const hit = AUTHZ_FILE_PATTERNS.find(
    (p) => p.startsWith('**/') && norm.includes(p.slice(3).toLowerCase()),
  );
  return hit
    ? '命令涉及授权工件（' + hit.slice(3) + '）——审批/授权文件不得经命令通道读写，只能在运营者配置面修改。'
    : null;
}

/** 任务日志目录（deps.logDir 缺省回落 os.tmpdir()；行 options 注入数据根
 * 路径——%TEMP% 被杀软/沙箱持续拒写的环境下后台任务仍可用） */
function logDirOf(deps: ExecutorDeps): string {
  return deps.logDir ?? os.tmpdir();
}

function bashTempLogPath(logDir: string): string {
  return path.join(logDir, `${BASH_TEMP_PREFIX}${randomBytes(8).toString('hex')}.log`);
}

/** 粘性 cwd 回报文件：与后台日志同目录（数据根 .runtime/tmp，
 * 由执行体读回——不经 fs 工具面，受限沙箱不可读无妨）；目录缺失先建 */
function stickyCwdFile(logDir: string): string {
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    /* 建不出目录 = 回报失败 = cwd 不更新，非关键路径 */
  }
  return path.join(logDir, `${STICKY_CWD_PREFIX}${randomBytes(8).toString('hex')}.txt`);
}

/**
 * 命令收束后读回 cwd 回报并记忆：文件缺失 / 空 / 目录已不存在
 * = 不更新。读取即删——正常路径零残留，kill/超时路径的残留由前缀清扫收口。
 */
function rememberCwd(sticky: Map<string, string>, conversationId: string, cwdFile: string): void {
  try {
    const text = fs.readFileSync(cwdFile, 'utf-8').trim();
    fs.unlinkSync(cwdFile);
    if (text === '') return;
    const dir = path.resolve(text);
    if (!fs.existsSync(dir)) return;
    // 先删再 set = 刷新插入序（LRU 淘汰最久未用）
    sticky.delete(conversationId);
    sticky.set(conversationId, dir);
    if (sticky.size > STICKY_CWD_MAX) {
      const oldest = sticky.keys().next();
      if (!oldest.done) sticky.delete(oldest.value);
    }
  } catch {
    /* 回报文件读不到 = 不更新 */
  }
}

/**
 * 终态尾部输出预算：meta.output 同时是 wakeup 通知与 webui jobs 预览的
 * 数据源。失败档（exit≠0）放大：一个带栈的失败块就超 30 行 / 2000 字，
 * 预览里只见汇总行看不到失败本体，「收束即足额判定」落空后模型只能再跑一遍。
 * 成功档维持原预算——成功输出的尾部通常就是结论，放大只多耗 token。
 */
const OUTCOME_TAIL_LINES = 30;
const OUTCOME_TAIL_CHARS = 2_000;
const OUTCOME_TAIL_LINES_FAIL = 150;
const OUTCOME_TAIL_CHARS_FAIL = 8_000;

/**
 * 后台命令结束哨兵：prepareFn 在后台命令尾部注入——退出前输出一行
 * `__AC_JOB_END__ <exitcode>`（字面住在 shells.ts 两族 tail，与此处 RE 同形）。
 * 壳重启后的续接轮询据日志尾判终态：有哨兵 = 真实退出码（任务在重启窗口内
 * 已结束 / pid 已被复用都不影响判定）；pid 死且无哨兵 = 退出码未知。live 路径
 * 的 outcomeTail 同样剥掉该行（不进 meta.output——通知与 webui 预览里它是噪音）。
 */
const JOB_END_SENTINEL = '__AC_JOB_END__';
const JOB_END_RE = /^__AC_JOB_END__ (-?\d+)$/;

/** 哨兵扫描窗口（末 N 行）：哨兵是主进程最后输出，但命令派生的后代进程
 *  可能继承日志 fd 在其后继续写——窗口放宽到 50 行仍 O(文件) 一次读 */
const JOB_END_SCAN_LINES = 50;

/** 日志尾部最近一条哨兵的退出码（无 = null） */
export function jobEndExitCode(logFile: string): number | null {
  const lines = tailLogFile(logFile, JOB_END_SCAN_LINES).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = JOB_END_RE.exec(lines[i]);
    if (m) return Number(m[1]);
  }
  return null;
}

/** 剥掉文本里的哨兵行（按行过滤，CRLF / LF 皆认；单行命中即空串） */
export function stripJobEndSentinel(text: string): string {
  if (!text.includes(JOB_END_SENTINEL)) return text;
  return text.split(/\r?\n/).filter((l) => !JOB_END_RE.test(l)).join('\n');
}

/**
 * 终态尾部输出：close 触发 = 子进程退出且写端已关，日志文件
 * 内容完整——同步尾读 + ANSI 清理 + 字符 clamp，作为 JobOutcome.output
 * 随 settle 回写 meta.output。全文恒在日志文件（job logs 走 tailLogFile
 * 独立预算，不经此值）。多取 1 行再剥哨兵——行数预算不被哨兵占位。
 */
function outcomeTail(logFile: string, code: number | null): string {
  const failed = code !== 0;
  const maxLines = failed ? OUTCOME_TAIL_LINES_FAIL : OUTCOME_TAIL_LINES;
  const maxChars = failed ? OUTCOME_TAIL_CHARS_FAIL : OUTCOME_TAIL_CHARS;
  const text = stripJobEndSentinel(tailLogFile(logFile, maxLines + 1));
  if (!text) return '';
  return text.length > maxChars ? '…' + text.slice(-(maxChars - 1)) : text;
}

/**
 * 命令结束后对本流 read-set 复哈希（版本保护 shell 接入点）：
 * 命令可能直改了本流 read 过的文件——逐个重算哈希，变化的落一条归因
 * 本流 shell 的版本条目（票据不更新；strict 下一次写被拒重读，foreign
 * 识别「最后写入者是本流」放行）。软依赖：fileVersions 行缺席 = no-op。
 * 返回变化文件数（>0 时调用方在输出附感知提示）。
 */
function noteShellFinished(
  ctx: Context,
  call: { agentId?: string; conversationId?: string },
  toolName: string,
): number {
  const versions = ctx.get('fileVersions', false) as
    | { noteShellFinished(call: { agentId?: string; conversationId?: string }, tool: string): number }
    | undefined;
  if (!versions) return 0;
  try {
    return versions.noteShellFinished(call, toolName);
  } catch {
    return 0; // 归账失败不影响命令结果
  }
}

/** 感知提示行（变化数 >0 才有） */
function shellChangedNote(changed: number): string {
  return changed > 0
    ? `\n[版本保护] 本命令修改了你此前 read 过的 ${changed} 个文件——这些文件的你已读版本已过时，继续 edit/write 前请重新 read。`
    : '';
}

/**
 * done promise 工厂（background/handoff 共用）：close → 终态

 * （completed/killed + detail）+ 尾部输出。first-wins 归 JobsService.settle。
 */
function doneFromClose(child: ChildProcess, logFile: string): Promise<JobOutcome> {
  return new Promise<JobOutcome>((resolve) => {
    child.on('close', (code, signal) => {
      const tail = outcomeTail(logFile, code);
      resolve(
        signal !== null
          ? { status: 'killed', detail: `signal: ${signal}`, ...(tail ? { output: tail } : {}) }
          : { status: 'completed', detail: `exit code: ${code ?? 0}`, ...(tail ? { output: tail } : {}) },
      );
    });
  });
}

/** 清理目录下超过 maxAgeMs 的前缀匹配旧文件（非阻塞）。年龄按 mtime：仍在
 * 追加写的日志（长任务）不会被误清——birthtime 口径下跑超 1 小时的后台任务
 * 日志会被并发前台调用的清扫删掉 */
function cleanupOldFiles(dir: string, prefix: string, maxAgeMs: number): void {
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(prefix)) continue;
      try {
        const p = path.join(dir, f);
        if (now - fs.statSync(p).mtimeMs > maxAgeMs) fs.unlinkSync(p);
      } catch {
        /* 跳过无法 stat 的文件 */
      }
    }
  } catch {
    /* 非关键路径 */
  }
}

/**
 * 截断输出落盘：前台输出超 outputMaxLen 被中段截断时，完整体随
 * settle 丢弃——模型要么重跑命令、要么凭截断视图误判。落盘点 = Agent 基准
 * 下点目录（deps.outputDirOf；沙箱允许根内，read/grep 直达——不同于
 * .runtime/tmp 的后台日志）。只在真截断时写：常规调用零开销；失败静默
 * （结果仍带截断视图 + total_bytes）。
 */
function spillOutput(dir: string | undefined, text: string): string | undefined {
  if (dir === undefined) return undefined;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${SPILL_PREFIX}${Date.now()}-${randomBytes(4).toString('hex')}.log`);
    fs.writeFileSync(
      file,
      text.length > SPILL_MAX_CHARS
        ? text.slice(0, SPILL_MAX_CHARS) + `\n... [落盘截断：原始 ${text.length} 字符，仅保留前 ${SPILL_MAX_CHARS} 字符]`
        : text,
      'utf-8',
    );
    cleanupOldFiles(dir, SPILL_PREFIX, 86_400_000);
    return file;
  } catch {
    return undefined;
  }
}

/** Windows 瞬时占用码（同 ac-plugin-core/fsx 口径） */
function isTransientFileError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EACCES' || code === 'EBUSY' || code === 'EPERM';
}

/**
 * 以 append 打开任务日志 fd（瞬时占用有界重试）：%TEMP% 被杀软/沙箱
 * 瞬时拒写不放大为任务失败。
 */
function openLogFd(file: string): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.openSync(file, 'a');
    } catch (err: unknown) {
      if (!isTransientFileError(err) || attempt >= 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

/**
 * handoff 日志流：同步预开 fd（失败同步抛——调用方 catch 回退 kill
 * 语义）+ error 吸收面（日志尽力而为，流级失败停写不崩壳）。
 * WriteStream 无监听的异步 'error' 是 unhandled event，直接带崩整个
 * 进程——同步 try/catch 接不住。
 */
export function openHandoffLog(file: string): fs.WriteStream {
  const fd = openLogFd(file);
  const stream = fs.createWriteStream(file, { fd });
  stream.on('error', () => {
    /* 吸收：日志尽力而为——流已坏，后续 write 自然失效，任务本体不受影响 */
  });
  return stream;
}

/**
 * 树杀后 close 兜底宽限 ms：close = 进程退出 +
 * stdio 管道全关。命令派生的后代进程（Start-Process / dev server /
 * watch 等）继承管道写端且脱离父子链时，树杀漏杀它们 → close 永不
 * 触发 → 工具 Promise 永挂。退出/树杀后限时等 close，宽限过即销毁
 * 本端读端强制收束。
 */
const CLOSE_FALLBACK_MS = 2500;

/** 树杀存活确认宽限 ms（永挂窗口补丁）：超时/中止 kill 后轮询确认 */
const KILL_CONFIRM_MS = 4000;

// ---- 子进程台账 ----
// 每条 spawn 记 {pid, startedAt, command, ownerAgentId, background}，进程退出时销账。
// 双用途：①process.on('exit') 同步补刀（taskkill /F /T）兜住「宿主死时
// 子进程仍在跑」的 OS 无绑定缺口；②内存台账即事后审计面（job list 之外
// 的活子进程清单）。不落盘——跨重启对账由宿主 boot 期指纹清扫（apps/host/orphans.ts）负责。
// background：后台任务（stdio 落日志 fd + unref）本就该比壳活得久
// ——退出钩子豁免，跨壳重启由 ac-jobs 持久登记 + 续接工厂接管；前台与超时
// handoff（管道支撑，壳退即 EPIPE）不标，补刀照旧。
interface ChildLedgerEntry {
  startedAt: number;
  command: string;
  ownerAgentId?: string;
  background?: boolean;
}
const childLedger = new Map<number, ChildLedgerEntry>();

// ---- 泄漏清单：kill 未确认死亡的进程登记于此，宿主退出 ----
// 钩子重试补刀（kill 失败 = 可能泄漏；成功则从清单移除）
const leakedChildren = new Map<number, { startedAt: number; command: string }>();

/** 执行限额（工具行按 call.agentId 合成后传入） */
export interface ExecLimits {
  defaultTimeout: number;
  maxTimeout: number;
  outputMaxLen: number;
  /**
   * 超时处置：'handoff'（不杀——前台结果让位，命令移交后台 job 继续跑，
   * 累积输出与 job_id 随结果返回）或 'kill'（树杀 + timed_out 报告）。
   */
  timeoutAction: 'kill' | 'handoff';
}

/** 执行体依赖注入（工具行闭包持有，见 index.ts） */
export interface ExecutorDeps {
  /** 沙箱解析器工厂（per-call——执行身份感知） */
  sandboxOf: (call: { agentId?: string; conversationId?: string }) => SandboxResolver;
  /** agents 注册表软依赖（档位判定；未装 = undefined） */
  agentsOf: () => { get(id: string): AgentConfig | undefined } | undefined;
  /** 后台 job 登记（ac-jobs ctx.jobs） */
  jobs: Context['jobs'];
  /** 工具家族名（job kind 与 label 语义：'pwsh' | 'bash'） */
  family: string;
  /** 工具名（报错引导文案归因用） */
  toolName: string;
  /** 任务日志目录（缺省 os.tmpdir()；行 options 注入数据根路径） */
  logDir?: string;
  /** 截断输出落盘目录（per-call；undefined = 不落盘） */
  outputDirOf?: (call: { agentId?: string; conversationId?: string }) => string | undefined;
  /** 会话粘性 cwd 记忆（key = conversationId；undefined = 不记不用） */
  stickyCwd?: Map<string, string>;
  /** 数据根读取器（cr-2197：注入子进程 env AGENTCHAT_DATA_ROOT——命令面经
   *  变量定位 files/<id>/_tmp 等数据根内落点，system prompt 不带具体路径；
   *  undefined / 非串 = 不注入，子进程沿用继承环境） */
  dataRoot?: () => unknown;
}

/**
 * 命令预处理钩子（pwsh = 翻译+编码前缀；bash = 纯透传）。cwdFile = 前台
 * 粘性 cwd 回报收尾；jobEnd = 后台命令尾部注入结束哨兵
 * ——两者互斥（后台路径不挂 cwdFile）。
 */
export type PrepareFn = (command: string, cwdFile?: string, jobEnd?: boolean) => { commandToRun: string; translatedCommand?: string };

/**
 * 平台无关执行体：一次命令调用的全生命周期。
 * 参数形状：command/description/workdir/timeout/background/stdin。
 */
export function executeShellCommand(
  ctx: Context,
  deps: ExecutorDeps,
  spec: ShellSpec,
  prepare: PrepareFn,
  args: Record<string, unknown>,
  call: {
    agentId?: string;
    conversationId?: string;
    signal?: AbortSignal;
    onProgress?: (chunk: string) => void;
    /** 结构化面板通道（cr-2118；中央接线注入——开跑快照 / 字节增量 / 终态） */
    panel?: { patch(frame: ToolPanelFrame): void };
    access?: string;
  },
  limits: ExecLimits,
): Promise<ToolResult> {
  const command = args.command == null ? '' : String(args.command);
  const wd = (args.workdir ?? args.cwd) as string | undefined;
  const sandbox = deps.sandboxOf(call);
  // 基线档位感知（full "不做任何限制"的字面义）：workdir 只锚定不设
  // 白名单；命令级扫描跳过（软边界语义只约束 base/sandbox）
  const unrestricted = isFullAccessCall(call); // full 唯一来源 = 门注入
  const resolveDir = (p: string): string =>
    unrestricted ? path.resolve(sandbox.workdir, p) : sandbox.resolve(p);
  // 会话粘性 cwd：未显式给 workdir 时沿用本会话上一条命令
  // 结束时的真实目录——显式 workdir 恒优先；记忆只是缺省值候选，仍走
  // 同一解析（越界 / 已删即作废、回落缺省并提示），不给沙箱外的隐藏状态
  // 留通道。后台任务只读不写（收束时机归 job）
  const sticky = call.conversationId !== undefined ? deps.stickyCwd?.get(call.conversationId) : undefined;
  let dir: string;
  let cwdNote = '';
  if (wd) {
    try {
      dir = resolveDir(String(wd));
    } catch (err: unknown) {
      return Promise.resolve({
        ok: false,
        error: `${err instanceof Error ? err.message : String(err)}。workdir 仅限沙箱允许范围内（相对沙箱工作目录解析）`,
      });
    }
  } else {
    dir = sandbox.workdir;
    if (sticky !== undefined) {
      try {
        const candidate = resolveDir(sticky);
        if (!fs.existsSync(candidate)) throw new Error('目录已不存在');
        dir = candidate;
      } catch (err: unknown) {
        deps.stickyCwd?.delete(call.conversationId!);
        cwdNote = `[工作目录] 会话上次记忆的目录已失效（${err instanceof Error ? err.message : String(err)}：${sticky}），本条回落沙箱工作目录。`;
      }
    }
  }
  if (!fs.existsSync(dir)) {
    return Promise.resolve({
      ok: false,
      error: `工作目录不存在：${dir}（workdir 相对沙箱工作目录解析；缺省为会话上次目录，首次为沙箱工作目录）`,
    });
  }
  // 防自杀保护：按进程名广谱杀
  // node/pnpm 会把宿主（与 supervisor）一起杀掉——任何档位都拦，
  // 不属于沙箱边界而是宿主存活保护
  const hostKill = hostKillViolation(command);
  if (hostKill) {
    return Promise.resolve({ ok: false, error: hostKill, output: { command, cwd: dir } });
  }
  // 授权工件通道拦截：**任何档位都拦**——与 hostKillViolation
  // 同款语义：授权工件（permission-gate.json / auth.json）是审批信任根，
  // 受管对象自写即自授，不是沙箱边界因而不得随 full 跳过。
  // onAsk=allow 预授权注入的 full 正是最需要拦的档位（运营者预授权本意
  // 不包含「放行改写自己的授权文件」）。运营者写口（UI/host 服务面）不经
  // 本函数，不受影响。
  const authz = authzWriteViolation(command);
  if (authz) {
    return Promise.resolve({ ok: false, error: authz, output: { command, cwd: dir } });
  }
  // 命令级沙箱：拦截允许范围外访问——full 档跳过（与 ac-security
  // 加严层同口径，防基线与复检漂移）
  if (!unrestricted) {
    const violation = bashCommandViolation(command, { roots: sandbox.allowedRoots, cwd: dir });
    if (violation) {
      return Promise.resolve({ ok: false, error: violation, output: { command, cwd: dir } });
    }
  }

  // 粘性 cwd 回报只挂前台 + 有会话键 + 行注入了记忆（后台任务 detached，
  // 收束时机归 job；无会话键无处可记）
  const cwdFile = args.background === true || call.conversationId === undefined || deps.stickyCwd === undefined
    ? undefined
    : stickyCwdFile(logDirOf(deps));
  const { commandToRun, translatedCommand } = prepare(command, cwdFile, args.background === true);

  // Python 默认 UTF-8：消除 Windows 下 print 中文的 GBK UnicodeEncodeError。
  // 数据根以环境变量暴露给命令面（cr-2197）：fs-tools 图片指引让模型写
  // $env:AGENTCHAT_DATA_ROOT/files/<id>/_tmp/ 而不是具体路径（system prompt
  // 不带本机路径）。开发态 process.env 已有同名字段（supervisor 传入）——
  // 按运行时真值覆盖：单源，宿主 --data-root 与 env 不漂移；缺席不注入。
  const dataRoot = deps.dataRoot?.();
  const childEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1',
    ...(typeof dataRoot === 'string' && dataRoot !== '' ? { AGENTCHAT_DATA_ROOT: dataRoot } : {}) };
  const stdin = args.stdin != null ? String(args.stdin) : undefined;

  // ---- 后台执行：detached spawn + 日志文件，立即返回 job_id ----
  if (args.background === true) {
    try {
      const logFile = bashTempLogPath(logDirOf(deps));
      const fd = openLogFd(logFile);
      const child: ChildProcess = spawn(spec.shell, [...spec.args, commandToRun], {
        cwd: dir,
        env: childEnv,
        // Windows：detached:false + unref 即可让子进程存活；Unix：detached:true 创建独立进程组
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', fd, fd],
        shell: false,
      });
      child.unref();
      if (child.pid == null) {
        return Promise.resolve({ ok: false, error: '后台启动失败：未取得子进程 PID' });
      }
      trackChild(child.pid, command, call.agentId, true);
      child.on('exit', () => untrackChild(child.pid!));
      // owner = 执行身份；conversationId = 发起会话（完成通知回投本会话）；
      // label = 意图优先展示标签，原始命令恒存 meta.command
      const intent = typeof args.description === 'string' ? args.description.trim() : '';
      let jobId: string;
      try {
        jobId = deps.jobs.start({
          kind: deps.family,
          label: intent || command,
          ...(call.agentId !== undefined ? { ownerAgentId: call.agentId } : {}),
          ...(call.conversationId ? { conversationId: call.conversationId } : {}),
          meta: { pid: child.pid, command, cwd: dir, logFile },
          // close 后对本流 read-set 复哈希（后台命令落盘结束时刻）
          run: () => ({
            cancel: () => killProcessTree(child.pid!),
            done: doneFromClose(child, logFile).then((o) => {
              noteShellFinished(ctx, call, deps.toolName);
              return o;
            }),
          }),
        });
      } catch (err: unknown) {
        // 登记失败（owner 活跃上限等）必须回收已 spawn 的子进程：后台条目被退出钩子豁免，
        // 不回收即无主常驻且 job kill 够不着
        killProcessTree(child.pid);
        untrackChild(child.pid);
        throw err;
      }
      return Promise.resolve({
        ok: true,
        output: {
          command,
          ...(translatedCommand ? { translated_command: translatedCommand } : {}),
          cwd: dir,
          background: true,
          pid: child.pid,
          job_id: jobId,
          log_file: logFile,
          // 读输出走 job logs（服务端 tail，不经沙箱）——
          // log_file 在 .runtime/tmp 下，受限 Agent 直接 read 必撞越界，文案
          // 不把路径摆在前面诱导 read（字段保留给程序化消费）
          message: `已在后台启动（任务 ${jobId}，PID ${child.pid}）。日志完整落盘、完成通知自带尾部预览——命令里不要用 Select-Object -Last/-First 等管道截断（会把落盘日志也截残）。用 job 工具管理：job logs 看输出（不要直接 read log_file——该路径对受限沙箱不可读）、job kill 终止。`,
        },
      });
    } catch (err: unknown) {
      return Promise.resolve({ ok: false, error: `后台启动失败: ${String(err)}` });
    }
  }

  // ---- 前台执行（流式输出 + 超时 + signal 中止）----
  cleanupOldFiles(logDirOf(deps), BASH_TEMP_PREFIX, 3_600_000);
  cleanupOldFiles(logDirOf(deps), STICKY_CWD_PREFIX, 600_000);
  return new Promise<ToolResult>((resolve) => {
    // 分轨收集（stdout/stderr 输出字段对齐 Agent 直觉）：两流各自
    // 累积 + 合流 output（时序交错价值）三本账；finish 各自清理/截断/汇报
    let stdoutRaw = '';
    let stderrRaw = '';
    let timedOut = false;
    /** 调用方 signal 中止（区别于超时/正常退出——收束语义同超时：ok:false） */
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let killWatchdog: ReturnType<typeof setInterval> | undefined;
    let settled = false;

    // timeout 三态：显式 0 = 不限；未传/非法 = 缺省档；正值按 maxTimeout clamp
    const timeout = args.timeout as number | undefined;
    const effectiveTimeout =
      timeout === 0
        ? 0
        : typeof timeout === 'number' && timeout > 0
          ? limits.maxTimeout > 0
            ? Math.min(timeout, limits.maxTimeout)
            : timeout
          : limits.defaultTimeout;
    // clamp 透明化：传入值被 maxTimeout 截断时在超时结果里显式标注——防
    // 「反复调大 timeout 无效」的盲调循环
    const clamped =
      typeof timeout === 'number' && timeout > 0 &&
      limits.maxTimeout > 0 && timeout > limits.maxTimeout;

    const child: ChildProcess = spawn(spec.shell, [...spec.args, commandToRun], {
      cwd: dir,
      env: childEnv,
      windowsHide: true,
      // Unix：detached 使子进程成为进程组组长——超时/中止的负 PID 组杀
      // （killProcessTree）依赖组长身份；Windows 无此语义（false 同效）
      detached: process.platform !== 'win32',
      stdio: stdin != null ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    if (child.pid != null) trackChild(child.pid, command, call.agentId);
    // 结构化面板（cr-2118）：开跑快照 → 字节增量（节流 500ms）→ 终态随 settle
    // 写进结果 output.panel（固化源 = 工具结果；流时序帧不落盘）
    const panelStartedAt = Date.now();
    call.panel?.patch({ snapshot: { phase: 'running', startedAt: panelStartedAt, outputBytes: 0, ...(child.pid != null ? { pid: child.pid } : {}) } });
    let panelBytesAt = 0;
    const notePanelBytes = (): void => {
      const now = Date.now();
      if (now - panelBytesAt < 500) return;
      panelBytesAt = now;
      call.panel?.patch({ delta: [{ op: 'replace', path: '/outputBytes', value: stdoutRaw.length + stderrRaw.length }] });
    };

    // data 回调在子进程 stdout/stderr 流里执行——任何抛错都是
    // uncaughtException（无外层帧兜底）；进度链失败只丢该片流式
    const onStdout = (data: Buffer) => {
      try {
        const chunk = data.toString('utf-8');
        stdoutRaw += chunk;
        call.onProgress?.(chunk);
        notePanelBytes();
      } catch (err: unknown) {
        stdoutRaw += `\n[stream error] ${err instanceof Error ? err.message : String(err)}\n`;
      }
    };
    const onStderr = (data: Buffer) => {
      try {
        const chunk = data.toString('utf-8');
        stderrRaw += chunk;
        call.onProgress?.(chunk);
        notePanelBytes();
      } catch (err: unknown) {
        stderrRaw += `\n[stream error] ${err instanceof Error ? err.message : String(err)}\n`;
      }
    };
    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', onStderr);

    if (stdin != null && child.stdin) {
      child.stdin.write(stdin);
      child.stdin.end();
    }

    /** 收束统一出口（幂等）：清计时器 → resolve（不销账——handoff 路径
     * 前台收束时进程仍活，销账点统一在 exit 事件 = 进程本体退出确认） */
    const settle = (result: ToolResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (killWatchdog) clearInterval(killWatchdog);
      call.signal?.removeEventListener('abort', onAbort);
      // 面板终态（cr-2118）：phase 由结果自述（handoff / timeout / aborted / done / error）
      // ——末帧推给在看的工具卡，同份写进 output.panel 固化
      const out = result.output;
      if (out && typeof out === 'object') {
        const o = out as Record<string, unknown>;
        const phase = o.timed_out === true
          ? (o.timeout_action === 'handoff' ? 'handoff' : 'timeout')
          : o.aborted === true ? 'aborted' : result.ok ? 'done' : 'error';
        const finalPanel = {
          phase,
          elapsedMs: Date.now() - panelStartedAt,
          outputBytes: stdoutRaw.length + stderrRaw.length,
          ...(typeof o.exit_code === 'number' ? { exitCode: o.exit_code } : {}),
          ...(typeof o.job_id === 'string' ? { jobId: o.job_id } : {}),
        };
        call.panel?.patch({ snapshot: finalPanel });
        result = { ...result, output: { ...o, panel: finalPanel } };
      }
      resolve(result);
    };

    if (effectiveTimeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        // handoff 模式：不杀——后台登记 + 输出改道日志文件，
        // 累积输出与 job_id 随前台结果一并返回（模型可继续 job 工具接力）
        if (limits.timeoutAction === 'handoff') {
          handoffToJob();
        } else {
          killWithConfirm();
        }
      }, effectiveTimeout);
    }
    const onAbort = () => {
      aborted = true; // signal 中止 ≠ 命令反馈：非零退出是被杀所致，非命令语义
      killWithConfirm();
    };
    call.signal?.addEventListener('abort', onAbort, { once: true });

    /** exit 后限时等 close；宽限过 = 管道被活后代持有 → 销毁读端强制收束 */
    const armCloseFallback = (exitCode: number | null) => {
      fallbackTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(exitCode);
      }, CLOSE_FALLBACK_MS);
    };

    /** 超时 handoff 产物（job 登记结果——timedOut 结果分支引用） */
    let handoff: { jobId: string; logFile: string; pid: number } | undefined;

    /**
     * 超时降级 handoff：命令超时但 timeoutAction='handoff'——
     * 不杀进程：前台输出泵改道日志文件（不能销毁读端——管道断裂会让
     * 子进程后续写入吃 EPIPE 而死，违背"继续跑"语义）+ 后台登记 job，
     * 随即以前台结果收束（命令移交后台，输出快照 + job_id 随结果返回）。
     * handoff 失败（磁盘/登记异常）回退 kill 语义。
     */
    const handoffToJob = (): void => {
      try {
        const logFile = bashTempLogPath(logDirOf(deps));
        const log = openHandoffLog(logFile);
        // 已累积输出落日志（前台账本此后停更——快照已随结果带走）
        log.write(stdoutRaw + stderrRaw);
        // 改道：摘前台 handler，新 chunk 泵进日志文件（前台 Promise 闭包
        // 持有监听器直至子进程退出，输出零丢失；fd 随 close 收口）
        child.stdout?.removeListener('data', onStdout);
        child.stderr?.removeListener('data', onStderr);
        const pump = (d: Buffer) => {
          try {
            log.write(d);
          } catch {
            /* 写失败丢弃该 chunk（日志尽力而为） */
          }
        };
        child.stdout?.on('data', pump);
        child.stderr?.on('data', pump);
        child.on('close', () => log.end());
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = undefined;
        }
        const intent = typeof args.description === 'string' ? args.description.trim() : '';
        const jobId = deps.jobs.start({
          kind: deps.family,
          label: intent || command,
          ...(call.agentId !== undefined ? { ownerAgentId: call.agentId } : {}),
          ...(call.conversationId ? { conversationId: call.conversationId } : {}),
          meta: { pid: child.pid, command, cwd: dir, logFile },
          // close 后对本流 read-set 复哈希（handoff 命令落盘结束时刻）
          run: () => ({
            cancel: () => killProcessTree(child.pid!),
            done: doneFromClose(child, logFile).then((o) => {
              noteShellFinished(ctx, call, deps.toolName);
              return o;
            }),
          }),
        });
        handoff = { jobId, logFile, pid: child.pid! };
        // 立即收束前台（timedOut 分支读 handoff 组装结果）；子进程后续
        // 生命周期归 job（完成时 job/settled 通知）
        finish(child.exitCode);
      } catch {
        killWithConfirm();
      }
    };

    /** 树杀 + 存活确认看门狗：kill 后轮询，宽限过仍活 = kill 没生效 → 强制收束 */
    const killWithConfirm = (): void => {
      const pid = child.pid;
      if (!pid) return;
      killProcessTree(pid);
      const killAt = Date.now();
      killWatchdog = setInterval(() => {
        if (settled || !isProcessAlive(pid)) {
          if (killWatchdog) clearInterval(killWatchdog);
          killWatchdog = undefined;
          return;
        }
        if (Date.now() - killAt >= KILL_CONFIRM_MS) {
          if (killWatchdog) clearInterval(killWatchdog);
          killWatchdog = undefined;
          noteUnconfirmedKill(pid, command);
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(child.exitCode);
        }
      }, 100);
    };

    const finish = (code: number | null) => {
      // 进程已退出——对本流 read-set 复哈希（handoff 分支进程仍活，
      // 由 job done 负责；此处 timedOut&&handoff 结果不带提示）
      const changedNote = timedOut && limits.timeoutAction === 'handoff' ? '' : shellChangedNote(noteShellFinished(ctx, call, deps.toolName));
      // 正常退出才记忆 cwd（超时 handoff 进程仍活、kill / 中止的
      // 收尾未跑或不可信）
      if (cwdFile !== undefined && !timedOut && !aborted) {
        rememberCwd(deps.stickyCwd!, call.conversationId!, cwdFile);
      }
      const noteText = [changedNote.trim(), cwdNote].filter(Boolean).join(' ');
      if (timedOut) {
        if (limits.timeoutAction === 'handoff') {
          // handoff：命令仍活——把已累积输出做全预算快照随结果返回；完整体
          // 恒在日志文件（前台期间已 + 前台后增量），job 工具接力查看
          const clean = stripAnsi(stdoutRaw + stderrRaw);
          const snap = truncateMiddle(clean, limits.outputMaxLen);
          settle({
            ok: false,
            error: `命令超时（${effectiveTimeout}ms${clamped ? `，传入 ${timeout}ms 已按上限 ${limits.maxTimeout}ms 截断——增大 timeout 无效，需调大本 Agent 的 maxTimeout 配置` : ''}），已自动转后台继续执行（任务 ${handoff?.jobId ?? '未登记'}）——用 job 工具 job logs 看输出（不要直接 read log_file——该路径在 .runtime 下，对受限沙箱不可读；完成时通知自带输出尾部预览）；需要前台完整结果时，增大 timeout 参数或显式 background 执行。`,
            output: {
              command,
              ...(translatedCommand ? { translated_command: translatedCommand } : {}),
              cwd: dir,
              timed_out: true,
              timeout_action: 'handoff',
              ...(clamped ? { timeout_clamped: { requested: timeout, effective: effectiveTimeout, max: limits.maxTimeout } } : {}),
              output: snap.text || '(无输出)',
              stdout: truncateMiddle(stripAnsi(stdoutRaw), limits.outputMaxLen).text,
              stderr: truncateMiddle(stripAnsi(stderrRaw), limits.outputMaxLen).text,
              total_bytes: Buffer.byteLength(stdoutRaw + stderrRaw, 'utf-8'),
              ...(handoff ? { job_id: handoff.jobId, log_file: handoff.logFile, pid: handoff.pid } : {}),
            },
          });
        } else {
          settle({
            ok: false,
            error: `命令超时（${effectiveTimeout}ms${clamped ? `，传入 ${timeout}ms 已按上限 ${limits.maxTimeout}ms 截断——增大 timeout 无效，需调大本 Agent 的 maxTimeout 配置` : ''}）。建议增大 timeout 参数或改用 background 后台执行。`,
            output: { command, cwd: dir, workdir: sandbox.workdir, cwd_is_default: dir === sandbox.workdir, timed_out: true, ...(noteText ? { note: noteText } : {}), ...(clamped ? { timeout_clamped: { requested: timeout, effective: effectiveTimeout, max: limits.maxTimeout } } : {}) },
          });
        }
        return;
      }
      if (aborted) {
        // signal 中止：进程被调用方主动杀掉（run 中断/会话切换）——不是命令
        // 语义输出也不是链路错误，但工具面必须 ok:false（调用方发起的中止已生效）
        settle({
          ok: false,
          error: '命令被调用方中止（AbortSignal）。输出已部分收集。',
          output: {
            command,
            cwd: dir,
            aborted: true,
            output: stdoutRaw + stderrRaw || '(无输出)',
            stdout: stripAnsi(stdoutRaw),
            stderr: stripAnsi(stderrRaw),
          },
        });
        return;
      }
      const exitCode = typeof code === 'number' ? code : null;
      const success = exitCode === 0;
      // 合流账本：output 字段（时序交错）与错误归因（buildErrorMessage /
      // looksLikeInvocationError 吃全量输出）的语义不变量
      const combined = stdoutRaw + stderrRaw;
      // ANSI 清理放汇总处而非 onProgress 流式片：转义序列可能跨 chunk 撕裂
      const clean = stripAnsi(combined);
      const totalBytes = Buffer.byteLength(combined, 'utf-8');
      const displayed = truncateMiddle(clean, limits.outputMaxLen);
      // 分轨输出（stdout/stderr 字段，对齐 Agent 直觉）：与合流同口径
      // 清理与截断，两流各享全额预算——双流大输出时信息量优于合流互挤
      const stdoutView = truncateMiddle(stripAnsi(stdoutRaw), limits.outputMaxLen);
      const stderrView = truncateMiddle(stripAnsi(stderrRaw), limits.outputMaxLen);
      const truncated = displayed.truncated || stdoutView.truncated || stderrView.truncated;
      // 真截断才落盘完整体（常规调用零开销）
      const spillFile = truncated ? spillOutput(deps.outputDirOf?.(call), clean) : undefined;
      const spillNote = spillFile !== undefined
        ? `\n[完整输出已落盘：${spillFile} —— 用 read 分页读取或 grep 定位，不必重跑命令]`
        : '';
      const spillFields = spillFile !== undefined ? { output_file: spillFile } : {};
      let guidance = success ? '' : buildErrorMessage(command, combined, exitCode);
      // 报错归因对齐：译文失败时 Agent 面对的是
      // "写了 A、执行了 B、报错指向 A"的错位反馈回路。失败且命令被
      // 翻译过 → error 显式附译文与提示，让归因落回真实执行物。
      if (!success && translatedCommand) {
        guidance = [
          guidance,
          `实际执行的是 Unix→PowerShell 翻译产物（可能偏离原命令语义）：${translatedCommand}。若怀疑翻译有误，可直接改写为 PowerShell 原生命令重试。`,
        ].filter(Boolean).join(' ');
      }
      // 反馈型/错误型分类：exit≠0 有两类——
      //   · command-feedback = 命令按预期运行并报告了非零退出（测试红灯、
      //     grep 无命中、断言失败等）：命令的语义输出，不是工具链路错误；
      //   · invocation-error = 命令没跑起来/语法层失败（ParserError、
      //     command not found 等）：工具链路错误，ok:false + error。
      // 混算成 error 会让模型把命令红误判为工具故障而绕路。分类不改变
      // 输出可见性（output 全量保留），只改变 ok/error 语义面。
      const isInvocationError = !success && looksLikeInvocationError(clean);
      const classification = success
        ? undefined
        : isInvocationError
          ? ('invocation-error' as const)
          : ('command-feedback' as const);
      if (!success && !isInvocationError) {
        // 反馈型：无 error 字段——命令已忠实执行并返回结果，退出码在
        // exit_code 字段；引导文案（如有）随 note 送达不冒充错误
        const parts = [
          guidance,
          `命令退出码 ${exitCode}（command-feedback：命令按预期运行后的非零退出——如测试红灯/断言失败/无命中，属命令语义输出而非工具错误；输出已在 output 字段）`,
          cwdNote,
        ].filter(Boolean);
        settle({
          ok: true,
          output: {
            command,
            ...(translatedCommand ? { translated_command: translatedCommand } : {}),
            cwd: dir,
            workdir: sandbox.workdir,
            cwd_is_default: dir === sandbox.workdir,
            output: (displayed.text + spillNote) || '(无输出)',
            stdout: stdoutView.text,
            stderr: stderrView.text,
            exit_code: exitCode,
            failure_class: 'command-feedback',
            ...(parts.length > 0 ? { note: parts.join(' ') } : {}),
            truncated,
            ...spillFields,
            total_bytes: totalBytes,
          },
        });
        return;
      }
      settle({
        ok: success,
        output: {
          command,
          ...(translatedCommand ? { translated_command: translatedCommand } : {}),
          cwd: dir,
          workdir: sandbox.workdir,
          cwd_is_default: dir === sandbox.workdir,
          output: (displayed.text + spillNote) || '(无输出)',
          stdout: stdoutView.text,
          stderr: stderrView.text,
          exit_code: exitCode,
          ...(classification !== undefined ? { failure_class: classification } : {}),
          ...(noteText ? { note: noteText } : {}),
          truncated,
          ...spillFields,
          total_bytes: totalBytes,
        },
        // `||` 会在 guidance 非空时整条丢弃基线文案（退出码 /
        // invocation-error 语义），error 只剩翻译提示——拼接保留两者。
        ...(success ? {} : { error: [`命令未正常启动或语法失败（invocation-error，退出码 ${exitCode}）`, guidance].filter(Boolean).join(' ') }),
      });
    };

    child.on('close', (code) => finish(code));
    child.on('exit', (code) => {
      // 进程本体退出 → 台账销账 + 泄漏条目废弃（settle 不做——handoff
      // 路径前台收束 ≠ 进程死亡，提前销账会让退出钩子漏杀存活进程）
      if (child.pid != null) {
        untrackChild(child.pid);
        leakedChildren.delete(child.pid);
      }
      armCloseFallback(code);
    });
    child.on('error', (err) => {
      settle({ ok: false, error: err.message, output: { command, cwd: dir, workdir: sandbox.workdir, cwd_is_default: dir === sandbox.workdir } });
    });
  });
}

// ============================================================
// 子进程台账与退出钩子
// ============================================================

function trackChild(pid: number, command: string, ownerAgentId?: string, background = false): void {
  childLedger.set(pid, {
    startedAt: Date.now(),
    command,
    ...(ownerAgentId !== undefined ? { ownerAgentId } : {}),
    ...(background ? { background: true } : {}),
  });
}

function untrackChild(pid: number): void {
  childLedger.delete(pid);
}

/**
 * kill 宽限后仍未确认死亡 → 显式告警 + 泄漏清单登记：只销毁本端管道
 * 并收束 Promise 的话，进程会继续烧 CPU 且没有任何输出——泄漏清单
 * 由 exit 钩子兜底补刀。
 */
export function noteUnconfirmedKill(pid: number, command: string): void {
  console.warn(`[shell] kill 未确认死亡 pid=${pid}（已进泄漏清单，宿主退出钩子将补刀）：${command.slice(0, 200)}`);
  leakedChildren.set(pid, { startedAt: Date.now(), command });
}

/** 续接轮询间隔（unref 定时器——续接任务不钉住壳的事件循环；idle-exit 守卫另算） */
const REATTACH_POLL_MS = 1_000;

/**
 * 后台任务续接工厂：持久快照 → 轮询钩子（ac-shell-tools 行 apply
 * 期经 jobs.reattachable 登记，ac-jobs 首次服务访问时 rehydrate 调用）。每轮：
 * 日志尾见哨兵 → completed 带真实退出码；pid 活 → 继续；pid 死且无哨兵 →
 * failed「退出码未知」（被外力杀 / 哨兵前崩溃 / handoff 管道随壳断裂）。首测
 * 立即执行——壳重启窗口内已结束的任务不等一个周期。meta 缺 pid / logFile →
 * null（无法续接，settle failed）。
 * 不调 noteShellFinished（read-set 属上一世壳的会话流）。
 */
export function reattachBackgroundJob(snap: JobSnapshot): JobHooks | null {
  const pid = snap.meta?.pid;
  const logFile = snap.meta?.logFile;
  if (typeof pid !== 'number' || typeof logFile !== 'string') return null;
  return {
    cancel: () => killProcessTree(pid),
    readOutput: () => stripJobEndSentinel(tailLogFile(logFile, 50)),
    done: new Promise<JobOutcome>((resolve) => {
      const settleWith = (outcome: JobOutcome, code: number | null): void => {
        const tail = outcomeTail(logFile, code);
        resolve(tail ? { ...outcome, output: tail } : outcome);
      };
      const tick = (): void => {
        const code = jobEndExitCode(logFile);
        if (code !== null) {
          settleWith({ status: 'completed', detail: `exit code: ${code}` }, code);
          return;
        }
        if (!isProcessAlive(pid)) {
          settleWith({ status: 'failed', detail: '退出码未知（壳重启窗口：进程已退出且日志无结束哨兵）' }, null);
          return;
        }
        setTimeout(tick, REATTACH_POLL_MS).unref();
      };
      tick();
    }),
  };
}

/**
 * 宿主退出补刀：Windows 上父进程退出不会连带杀
 * 子进程，唯一的生命周期绑定是本钩子 + 桌面壳 taskkill /T。exit 只允许
 * 同步工作——spawnSync 是唯一可用形态（与 apps/host boot 释放数据
 * 根锁同一姿势）。台账 ∪ 泄漏清单里仍存活的进程一律补刀；泄漏清单的
 * 存在本身说明常规 kill 路径没杀干净，双来源并集兜底。
 * 后台任务豁免：台账 background 条目跳过——stdio 已落日志 fd，
 * 壳退后仍可独立跑完，新壳经 ac-jobs rehydrate 续接（完成通知照常回投）；
 * 前台 / handoff 条目（管道支撑，壳退即 EPIPE 活不了）照杀；泄漏清单里的
 * 不豁免——用户 kill 过没死的是泄漏，补刀照旧。函数化以便单测直驱。
 */
export function killChildrenOnExit(): void {
  for (const pid of new Set([...childLedger.keys(), ...leakedChildren.keys()])) {
    if (childLedger.get(pid)?.background === true && !leakedChildren.has(pid)) continue;
    if (!isProcessAlive(pid)) continue;
    const info = childLedger.get(pid);
    console.warn(`[shell] 宿主退出，补刀子进程 pid=${pid}：${info?.command.slice(0, 120) ?? '(泄漏清单)'}…`);
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch { /* 已退出 */ }
      }
    }
  }
}

process.on('exit', killChildrenOnExit);
