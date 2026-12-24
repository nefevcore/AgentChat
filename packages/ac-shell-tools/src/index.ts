// ============================================================
// ac-shell-tools/src/index.ts —— 命令执行工具行（pwsh / bash + job）
//
// 工具拆分（2026-09-16，长期搁置任务收口）：单平台工具行取代
// 平台自适应的 bash 万金油。组装时按宿主平台注入其一：
//   · Windows  → pwsh（Unix→PS fail-closed 翻译 + UTF-8 编码前缀，
//     唯一翻译落点——Windows 环境调用命令行工具表现最差的对症）
//   · Unix     → bash（原生方言纯透传，零预处理）
// 平台谱系见 ./shells.ts；平台无关执行体（沙箱/超时/流式/后台 job）
// 见 ./executor.ts——两工具行共用同一执行面。
//
// 兼容锚（2026-09-16 工具拆分）：单平台工具取代平台自适应的 bash
// 万金油——存量 AgentConfig.tools include 'bash'（Windows 宿主下指向
// 不存在的工具）由**预设/配置层用 tag:shell 引用**化解（resolveToolNames
// 按平台展开）；宿主不注册别名（双名会让 tag:shell 展开出重复工具、
// 全工具面 LLM schema 翻倍——诚实的一平台一工具）。
//
// job 工具（list/kill/logs）与平台无关，恒注册（owner = 执行身份）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ToolCall, ToolResult } from 'ac-tools';
import type { AgentConfig } from 'ac-agents';
import { widenToolsForGating } from 'ac-agents';
import { settingLayers } from 'ac-agents-core'; // 设置分层读取器（cr-1561）
import { createAgentSandboxCache, isLowRiskCommand, type SandboxResolverOptions, type SandboxWorkdirSource } from 'ac-sandbox-core';
import { extraLowRiskListOf, hitsAllowlist } from './allowlist.ts';
import { DEFAULT_DEFAULT_TIMEOUT, DEFAULT_MAX_TIMEOUT, DEFAULT_OUTPUT_MAX_LEN, DEFAULT_TIMEOUT_ACTION } from './defaults.ts';
import { bashSpec, prepareBash, preparePwsh, pwshSpec } from './shells.ts';
import { executeShellCommand, reattachBackgroundJob, stripJobEndSentinel, type ExecLimits } from './executor.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isProcessAlive, stripAnsi } from './process.ts';

export interface ShellToolsRowOptions extends SandboxResolverOptions {
  /** 命令默认超时毫秒（缺省 30000；0 = 不限；settings['shell-tools'] 分层覆盖） */
  defaultTimeout?: number;
  /** 命令允许的最大超时毫秒（缺省 120000；0 = 不设上限；settings['shell-tools'] 分层覆盖） */
  maxTimeout?: number;
  /** 命令输出最大保留字符数（缺省 50000；settings['shell-tools'] 分层覆盖） */
  outputMaxLen?: number;
  /**
   * 超时处置（缺省 'handoff'）：'handoff' = 超时自动转后台 job 继续执行
   * （前台返回已收集输出 + job_id，不杀进程）；'kill' = 旧行为（树杀 +
   * timed_out 报告）。settings['shell-tools'] 分层覆盖。
   */
  timeoutAction?: 'kill' | 'handoff';
  /**
   * 任务日志目录（后台/handoff 日志落点；缺省 os.tmpdir()）。壳 boot 注入
   * 数据根 .runtime/tmp——%TEMP% 被拒写环境下后台任务仍可用（cr-718）。
   */
  logDir?: string;
}

/** settings['shell-tools'] 配置形状（全局默认层 ∪ Agent 差异层；行 options = 基线） */
export interface ShellToolsSettings {
  defaultTimeout?: number;
  maxTimeout?: number;
  outputMaxLen?: number;
  timeoutAction?: 'kill' | 'handoff';
}

export const name = 'ac-shell-tools';

// ── 扩展自述（A1 注册制目录）：行装载即条目在、卸载即条目失；运行时零依赖
//（type-only import）。契约：ac-extension-core。per-Agent 参数面的字段形状自
//    cr-1760 起住 global-config.ts（agentConfig——构建期聚合、设置面板泛化渲染）。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'shell-tools',
  label: '命令执行',
  description: 'pwsh（Windows）/ bash（Unix）单平台命令工具 + job 管理（owner 隔离）；组装时按宿主平台注入其一。超时/输出预算 = settings.shell-tools 分层（行 config 基线 → 全局默认层 → Agent 差异层，执行期按 call.agentId 合成）。启停走 shell 能力标签（AgentConfig.tags）',
  automatic: true,
};

export const inject = ['tools', 'jobs', 'agentLoop'];

/** 命令工具参数 schema（pwsh/bash 共用形状） */
const COMMAND_TOOL_PARAMETERS = {
  type: 'object' as const,
  properties: {
    command: { type: 'string', description: '要执行的命令' },
    description: { type: 'string', description: '命令作用的一句话说明' },
    workdir: { type: 'string', description: '工作目录（缺省沿用本会话上一条命令结束时的目录——cd/Set-Location 后无需每条重复；首次为沙箱工作目录）' },
    timeout: { type: 'number', description: '超时毫秒数（单位毫秒：300000 = 5 分钟；30 是 30 毫秒不是 30 秒。0 = 不限；缺省 30000、上限默认 120000，随本 Agent 的 shell-tools 配置生效，超上限自动截断；超时处置缺省转后台继续执行）。background=true 时本参数不适用（后台任务不限时）', minimum: 0 },
    background: { type: 'boolean', description: '后台执行，立即返回 job_id（用 job 工具管理）' },
  },
  required: ['command'],
};

/**
 * 日志行过滤（cr-1770）：先按 JS 正则解释，非法正则退回字面量包含——
 * 日志里的路径 / 括号一类字符极易写出非法正则，报错不如降级。
 */
function jobLogMatch(line: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(line);
  } catch {
    return line.includes(pattern);
  }
}

export function apply(ctx: Context, options: ShellToolsRowOptions = {}) {
  // 沙箱解析基准：Agent 专用空间（ac-workspace.sandboxWorkdir 唯一事实源）
  // 按基准缓存解析器（共用实现住 ac-sandbox-core）
  const sandboxOf = createAgentSandboxCache(options, () =>
    ctx.get('workspace') as SandboxWorkdirSource | undefined,
  );
  const defaultTimeout = options.defaultTimeout ?? DEFAULT_DEFAULT_TIMEOUT;
  const maxTimeout = options.maxTimeout ?? DEFAULT_MAX_TIMEOUT;
  const outputMaxLen = options.outputMaxLen ?? DEFAULT_OUTPUT_MAX_LEN;
  const timeoutAction = options.timeoutAction ?? DEFAULT_TIMEOUT_ACTION;
  const baseLimits: ExecLimits = { defaultTimeout, maxTimeout, outputMaxLen, timeoutAction };

  /**
   * 执行期生效限额（settings['shell-tools'] 分层：行 config 基线 →
   * 全局默认层 → 工作区层（会话挂载工作区，cr-1803/1811）→ Agent 差异层；
   * 按执行身份 + 会话键合成——无身份/未装 agents 行回落基线。defaultTimeout
   * 收敛不超过生效 maxTimeout）
   */
  function limitsOf(agentId: string | undefined, conversationId?: string): ExecLimits {
    if (agentId === undefined) return baseLimits;
    const s = settingLayers(ctx, { agentId, conversationId }).unit('shell-tools') as ShellToolsSettings | undefined;
    if (s === undefined) return baseLimits;
    // 0 = 显式关闭（不限时/不设上限）为合法值；负数/NaN/非数 = 无效回落基线
    const num0 = (v: unknown, fb: number): number =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fb;
    // outputMaxLen 语义不变：仅正值覆盖（0 无意义）
    const num = (v: unknown, fb: number): number => (typeof v === 'number' && v > 0 ? v : fb);
    const max = num0(s.maxTimeout, maxTimeout);
    const def = num0(s.defaultTimeout, defaultTimeout);
    const action = s.timeoutAction === 'kill' || s.timeoutAction === 'handoff' ? s.timeoutAction : timeoutAction;
    return {
      defaultTimeout: max > 0 ? Math.min(def, max) : def,
      maxTimeout: max,
      outputMaxLen: num(s.outputMaxLen, outputMaxLen),
      timeoutAction: action,
    };
  }

  /** agents 软依赖（档位判定 tierOf 单源） */
  const agentsOf = (): { get(id: string): AgentConfig | undefined } | undefined =>
    ctx.get('agents', false) as { get(id: string): AgentConfig | undefined } | undefined;

  // 设置化白名单（cr-1217 面1）：settings['shell-tools'].extraLowRisk ——
  // 运营者声明仓库自有低风险命令（解释器直调静态白名单不收，如
  // node cr/cr.mjs list）；读取形态与 limitsOf 同款（软依赖 + 非法值
  // fail-closed 过滤，解析单源住 allowlist.ts）。
  function extraLowRiskOf(agentId: string | undefined, conversationId?: string): string[] {
    if (agentId === undefined) return [];
    return extraLowRiskListOf(settingLayers(ctx, { agentId, conversationId }).unit('shell-tools'));
  }

  // ---- 单平台命令工具注册（Windows → pwsh；Unix → bash） ----
  // A3 门禁语义原样：requiredTags ['shell'] + needPermission（无人审时
  // 档位门兜底——sandbox 软边界内自由，base 有人桶询问/无人桶拒绝）。
  // cr-1629 2026-12-07：注册门只看平台——可执行体探测（起进程跑 $true，
  // pwsh 冷启动 ~300ms 同步阻塞）移到首次执行时做并缓存；此前探测在
  // apply 期，每个壳 boot 都付这笔钱（含从不执行命令的壳）。
  const shellTool: 'pwsh' | 'bash' = process.platform === 'win32' ? 'pwsh' : 'bash';

  // ---- ENV_HOST 段 + GUIDELINES_SHELL 段（cr-881，自 ac-system-prompt 迁）----
  // [宿主环境] 行 = 命令工具的宿主事实（翻译面/分轨/进程清理纪律——
  // 2026-09-16 收拢：宿主事实归环境段，指引只留响应纪律）；门控 =
  // widenToolsForGating 展开面按平台名判「本平台 shell 工具在场」。
  ctx.agentLoop.registerPromptSection({
    name: 'ENV_HOST',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (shellTool === 'pwsh' && names.has('pwsh')) {
        return '[宿主环境] 命令实际由 PowerShell 执行；简单 Unix 命令（ls/cat/grep/head/tail 等）会自动翻译为等价写法（结果里的 translated_command 字段是实际执行的命令），复杂或不确定的命令直接写 PowerShell 原生语法（Get-ChildItem / Select-String / Get-Content 等）最可靠。结果分轨汇报：output 为两流按时序的合流，stdout / stderr 为各自流的分轨视图（空流为空串）。命令工具（pwsh）只做文件工具办不到的事（组合命令、进程、环境）。路径分隔符用 \\ 或 / 均可。工作目录跨调用保持：命令里的 cd / Set-Location 会成为本会话后续调用的缺省目录（结果 cwd 字段即实际执行目录），无需每条命令重复 cd；要换目录就再 cd 一次或传 workdir。清理进程请勿终止宿主进程——即 AgentChat 后端本身（承载所有会话，含当前对话；它同为 node 进程，按进程名杀 node/pnpm 会将其连带终止）。';
      }
      if (shellTool === 'bash' && names.has('bash')) {
        return '[宿主环境] 命令实际由 bash 执行。结果分轨汇报：output 为两流按时序的合流，stdout / stderr 为各自流的分轨视图（空流为空串）。命令工具（bash）只做文件工具办不到的事（组合命令、进程、环境）。工作目录跨调用保持：命令里的 cd 会成为本会话后续调用的缺省目录（结果 cwd 字段即实际执行目录），无需每条命令重复 cd；要换目录就再 cd 一次或传 workdir。清理进程请勿终止宿主进程——即 AgentChat 后端本身（承载所有会话，含当前对话；它同为 node 进程，按进程名杀 node/pnpm 会将其连带终止）。';
      }
      return '';
    },
  }, 'ac-shell-tools');
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_SHELL',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('bash') && !names.has('pwsh')) return '';
      return '命令执行：命令以非零退出码结束时，先读输出定位原因，修正后再继续（原样重跑大概率再次失败）；被中断的命令按已终止处理，不代表命令本身有错。长输出超出上限时中段截断，完整体自动落盘（结果带 output_file）——用 read 分页读取或 grep 定位，不必重跑命令。枚举/检索文件优先用 glob/grep 工具——shell 里递归整棵目录再管道过滤（Get-ChildItem -Recurse / find . 等）在本仓库是准死循环（node_modules 照爬、CPU 满载且长时间零输出，cr-382 孤儿事故 8 例中占 6）。';
    },
  }, 'ac-shell-tools');
  // GUIDELINES_JOBS 段住本行（cr-881：指引主体是后台命令生命周期；job 工具是
  // shell 家族伴生面——requiredTags 同族；owner 在此避免 ac-jobs 纯服务行
  // 被迫拉循环依赖树）；门控 = job/bash/pwsh 任一在场
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_JOBS',
    text: (request) => {
      const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
      if (!names.has('job') && !names.has('bash') && !names.has('pwsh')) return '';
      return '后台任务：后台命令会返回 job_id，记住 id 即可——任务完成时通知会自动送达（自带输出尾部预览，多数情况无需再查日志；需要完整/更早输出时才用 job logs），不要用轮询命令或睡眠等待（sleep / Start-Sleep / ping -n 等都是等待，一样浪费）；确需等待完成时，用前台命令工具配合较长 timeout 更直接（timeout 单位毫秒——300000 = 5 分钟，30 不是 30 秒；超本 Agent 的 maxTimeout 上限会被静默截断，调大参数可能无效）。前台命令超时 ≠ 命令死亡：缺省处置是自动转后台 job 续跑（结果带 job_id + 已收集输出快照）——用 job 接力跟进，不要原样重跑长命令；可预期的长任务（构建 / 测试 / 远程 / CI 等待）直接 background:true。给出最终回答前，先收集仍在运行的相关任务的结果；不再重要的任务用 job kill 及时清理，避免占用并发额度。后台任务在跑时继续推进不依赖它的独立步骤，不要重复执行正在运行任务的工作。后台任务跨壳重启存活（cr-1977：restart_shell 不杀它们，新壳 job list 续接、完成通知照常回投）——重启前不必等它们跑完或清理；宿主与壳同时退出（整机重启 / 宿主被杀）时任务随之终止，重启后查 job list 核对。';
    },
  }, 'ac-shell-tools');

  const isWin = shellTool === 'pwsh';
  /**
   * 截断输出落盘点（cr-1769）：Agent 基准（workspace.agentWorkdir——显式
   * workdir 或专用空间 files/<id>，恒在沙箱允许根内）下的点目录——文件面板
   * 过滤点条目不成噪音。无执行身份 / 无基准 = 不落盘（结果仍带截断视图）。
   */
  const outputDirOf = (call: { agentId?: string }): string | undefined => {
    const ws = ctx.get('workspace', false) as SandboxWorkdirSource | undefined;
    const dir = call.agentId === undefined ? undefined : ws?.agentWorkdir?.(call.agentId);
    return dir ? path.join(dir, '.shell-output') : undefined;
  };
  // 会话粘性 cwd（cr-1868）：key = conversationId，行闭包持有——卸载即回收
  // （丢的只是便利，下次 cd 重建）。读写 / 淘汰 / 回报文件住 executor
  const stickyCwd = new Map<string, string>();
  // 后台任务续接（cr-1977）：按家族登记续接工厂——ac-jobs 在首次服务访问时
  // rehydrate（上一世壳留下的持久记录以原 id 重登记，pid 轮询 + 哨兵判终态，
  // 完成通知照常回投原会话）。登记在本行 apply 期完成 = 装配期不拉起 run。
  ctx.jobs.reattachable(shellTool, reattachBackgroundJob);
  const deps = {
    sandboxOf,
    agentsOf,
    jobs: ctx.jobs,
    family: shellTool,
    toolName: shellTool,
    outputDirOf,
    stickyCwd,
    ...(options.logDir !== undefined ? { logDir: options.logDir } : {}),
  };
  ctx.tools.register({
    name: shellTool,
    needPermission: true,
    // 执行超时交本行自管（cr-1384）：工具自身有 timeout 参数（缺省分钟级）
    // 且 onAbort 杀进程树——外层 race 会与它打架（更短的值提前掐断长命令）
    timeoutMs: 0,
    // risk 自评（cr-1078 遗留项①A + cr-1217 面1）：纯查看 + 测试构建
    // 白名单 → allow（不弹审批卡，沙箱轴照拦）；运营者设置化白名单
    // （settings['shell-tools'].extraLowRisk 全文匹配）→ allow；其余
    // 写动词/重定向/替换/解释器 → ask。
    risk: (args: Record<string, unknown>, call?: { agentId?: string; conversationId?: string }) => {
      const command = String(args.command ?? '');
      return isLowRiskCommand(command) || hitsAllowlist(command, extraLowRiskOf(call?.agentId, call?.conversationId))
        ? 'allow'
        : 'ask';
    },
    // cr-1992 引导归位：描述只留选型 + 调用语义——「枚举/检索优先 glob/grep」是跨工具选型纪律，
    // 住 GUIDELINES_SHELL 段（此前连事故考证一起写在描述里：模型面只见摘要、全文面才可见）
    description: isWin
      ? '在 PowerShell 中执行命令并返回输出（常见 Unix 命令自动 fail-closed 翻译；background=true 转后台任务）。需要 shell 能力标签。'
      : '在 bash 中执行命令并返回输出（background=true 转后台任务）。需要 shell 能力标签。',
    parameters: COMMAND_TOOL_PARAMETERS,
    async execute(args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> {
      const spec = isWin ? pwshSpec() : bashSpec();
      if (spec === null) {
        return { ok: false, error: '本机无可用 PowerShell（pwsh / powershell.exe 均不可执行）——命令工具不可用' };
      }
      return executeShellCommand(ctx, deps, spec, isWin ? preparePwsh : prepareBash, args, call, limitsOf(call.agentId, call.conversationId));
    },
  });

  // ---- job：后台任务管理（list/kill/logs；owner = 执行身份） ----
  // shell 标签（2026-09-16 全量标签化）：job 是命令工具的后台伴生面，
  // 与 pwsh/bash 同族授权（有 shell 才有后台命令管理）
  ctx.tools.register({
    name: 'job',
    description: '管理后台任务：list 列出、kill 终止、logs 查看输出（pwsh/bash background / subagent 的任务）。logs 支持 offset 从头部/中段读、grep 过滤行——大日志先 grep 定位再按 offset 分页读。', 
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'kill', 'logs'], description: '操作' },
        job_id: { type: 'string', description: '[kill/logs] 任务 id（pwsh/bash background / subagent 返回）' },
        limit: { type: 'number', description: '[logs] 返回行数（默认 50，最大 500；offset=0 缺省取尾部，offset>0 从该行起取）', minimum: 1, maximum: 500 },
        offset: { type: 'number', description: '[logs] 起始行号（1 起；缺省/0 = 取尾部 limit 行。读头部或中段用 offset + 较小 limit）', minimum: 0 },
        grep: { type: 'string', description: '[logs] 按正则/文本过滤日志行（忽略 limit/offset；与 grep 工具同语义——大日志先 grep 定位再按 offset 读）', }, 
        description: { type: 'string', description: '本次操作意图的一句话说明（用于前端展示）' },
      },
      required: ['action'],
    },
    async execute(args, call): Promise<ToolResult> {
      const action = args.action;
      const owner = call.agentId; // owner 分桶：只作用于本 Agent 的任务
      try {
        if (action === 'list') {
          const jobsList = ctx.jobs.list(owner).map((j) => {
            const pid = typeof j.meta?.pid === 'number' ? (j.meta.pid as number) : undefined;
            const logFile = typeof j.meta?.logFile === 'string' ? (j.meta.logFile as string) : undefined;
            return {
              id: j.id,
              kind: j.kind,
              command: typeof j.meta?.command === 'string' ? (j.meta.command as string) : j.label,
              ...(logFile ? { log_file: logFile } : {}),
              started_at: new Date(j.startedAt).toISOString(),
              status: j.status,
              ...(j.detail !== undefined ? { detail: j.detail } : {}),
              ...(j.finishedAt !== undefined ? { finished_at: new Date(j.finishedAt).toISOString() } : {}),
              ...(pid !== undefined
                ? { alive: isProcessAlive(pid), log_size: logFile && fs.existsSync(logFile) ? fs.statSync(logFile).size : 0 }
                : {}),
            };
          });
          return { ok: true, output: { count: jobsList.length, jobs: jobsList } };
        }

        if (action === 'kill') {
          const id = typeof args.job_id === 'string' ? args.job_id.trim() : '';
          if (!id) return { ok: false, error: '缺少 job_id 参数（pwsh/bash background / subagent 返回的任务 id）' };
          const { outcome, job } = ctx.jobs.kill(id, owner);
          return {
            ok: true,
            output: {
              outcome,
              job_id: id,
              message:
                outcome === 'already-finished'
                  ? `后台任务 ${id} 已结束（${job.status}${job.detail ? `, ${job.detail}` : ''}）`
                  : `已请求终止后台任务 ${id}（settle 为 killed）`,
            },
          };
        }

        if (action === 'logs') {
          const id = typeof args.job_id === 'string' ? args.job_id.trim() : '';
          if (!id) return { ok: false, error: '缺少 job_id 参数（要读取输出的任务 id）' };
          const { text, job } = ctx.jobs.read(id, owner);
          const logFile = typeof job.meta?.logFile === 'string' ? (job.meta.logFile as string) : undefined;
          const running = job.status === 'running' || job.status === 'stopping';
          const pid = typeof job.meta?.pid === 'number' ? (job.meta.pid as number) : undefined;
          // cr-1770：分页 / 过滤读——日志文件直读按行切片（offset/limit），或按
          // 正则过滤。只对有 logFile 的 pwsh/bash 任务生效；无 logFile（subagent
          // 等 readOutput 文本）退回整段尾部。
          const grepArg = typeof args.grep === 'string' ? args.grep.trim() : '';
          const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
          const lines = Math.min(500, Math.max(1, Number(args.limit) || 50));
          let content: string;
          let total = 0;
          // 空文件（跑完零输出）视同无日志——回落终态 detail，不留空数组占位
          // （结束哨兵行同剥——cr-1977：退出码已在 status/detail，不再作为日志行出现）
          const all = logFile !== undefined && fs.existsSync(logFile)
            ? stripJobEndSentinel(stripAnsi(fs.readFileSync(logFile, 'utf-8'))).split(/\r?\n/).filter(Boolean)
            : [];
          if (grepArg !== '' && all.length > 0) {
            content = all.filter((l) => jobLogMatch(l, grepArg)).slice(0, lines).join('\n');
          } else if (all.length > 0) {
            total = all.length;
            content = (offset > 0 ? all.slice(offset - 1, offset - 1 + lines) : all.slice(-lines)).join('\n');
          } else {
            content = text;
          }
          // cr-1768：状态随日志同行送达——运行中 + 管道缓冲（结束前零输出）时
          // 「(日志为空)」是非答案，模型只能猜 → 轮询；带 status/alive/elapsed
          // 即可据此收束等通知（字段与 list 同源）。占位文案不计数（lines 0）
          return {
            ok: true,
            output: {
              job_id: id,
              status: job.status,
              ...(running
                ? {
                    alive: pid !== undefined && isProcessAlive(pid),
                    elapsed_ms: Date.now() - job.startedAt,
                    log_size: logFile !== undefined && fs.existsSync(logFile) ? fs.statSync(logFile).size : 0,
                  }
                : {}),
              ...(total > 0 ? { total_lines: total, offset } : {}),
              lines: content ? content.split('\n').length : 0,
              content:
                content ||
                (running
                  ? '(任务运行中，尚无输出——管道型命令〔如 … | Select-Object -Last N〕常在结束时才整体落盘；等完成通知，勿轮询)'
                  : '(日志为空)'),
            },
          };
        }

        return { ok: false, error: `未知 action "${String(action)}"，应为 list/kill/logs 之一。` };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}
