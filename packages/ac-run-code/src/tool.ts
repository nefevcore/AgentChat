// ============================================================
// ac-run-code/src/tool.ts —— run_code 工具体（主线程侧）
//
// 链路：resolveEffectiveTools（与 router 工具可见面合成同链）→
// validateInvoke 前置校验（cr-276）→ worker（双入口引导，计划 §五.2）→
// 桥接执行（子调用一律 ctx.tools.execute——能力轴/档位/黑名单/扫描/脱敏/
// 事件面全自动生效）→ 摘要步记录（裁决 #1：程序体全文不回上下文）。
// SDK 投影注入住 prompt.ts（2026-09-21 注入轴重构——经系统提示，不经
// 工具体传 worker）。
//
// 预算冻结（cr-1610：豁免源 = 审批卡——ask_questions 发起即返、run 不挂起）：本 run 子调用挂起 durable-interaction（
// approval——均以 correlationId=子调用 toolCallId 落盘）期间，墙钟看门狗
// 暂停、子调用计费剔除冻结区间——预算约束机器时间，人的应答时间不是
// 机器时间（「审批等待不计 compute」口径的执行化）。
//
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_MAX_WALL_MS } from './defaults.ts';

// worker 引导（实验结论 2026-09-17）：
//   dev   = new URL('./worker.ts', import.meta.url)（TS 直跑）
//   bundle= 同目录 worker.mjs（build-bundle 第二入口产物）
//   回退  = 两处都不存在 → 报可诊断错误（eval 自举留异常部署）
// ============================================================
import type { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import type { Context } from '@agentchat/cordis';
import type { ToolCall, ToolResult, ToolSubmission } from 'ac-tools';
import { resolveEffectiveTools } from 'ac-agents';
import { deliverableOf } from 'ac-agent-loop';
import { parseVarsObject, validateInvoke, buildToolDocs } from 'ac-run-code-core';
import type { MainToWorker, WorkerDone, WorkerToMain, RunSummary, SubcallTrace } from './protocol.ts';
import { bootRunCodeWorker, persistWorkerImage, degradedNotice, __bootTestHooks } from './boot.ts';

const requireShim = createRequire(import.meta.url);

/**
 * 子调用并发分类词表（写路径 ∪ 命令类按提交序串行）。
 * 单源优先：ac-security 的 WRITE_PATH_TOOLS/COMMAND_TOOLS（安全域事实源，
 * 与路径复检/命令扫描同一份名单）；ac-security 缺席（独立发布形态——
 * run_code 不强绑宿主安全行）时回落内置等值名单 + 启动告警。两份名单的
 * 一致性由 ac-run-code 测试锁定（词表单源断言）。
 */
const FALLBACK_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor']);
const FALLBACK_COMMAND_TOOLS = new Set(['pwsh', 'bash']);
function serialWordlists(): { write: Set<string>; command: Set<string> } {
  try {
    // requireShim（createRequire(import.meta.url)）——裸 require 在 ESM 下
    // ReferenceError 被 try/catch 吞掉，dev 形态单源从未生效（bundle 有桥才
    // 正常——2026-10-11 审计实证）；shim 形态两形态均解析 workspace 包。
    // 缺席时 try/catch 兜底（独立性：不把 ac-security 声明为硬依赖）
    const security = requireShim('ac-security') as {
      WRITE_PATH_TOOLS: Set<string>;
      COMMAND_TOOLS: Set<string>;
    };
    if (security.WRITE_PATH_TOOLS instanceof Set && security.COMMAND_TOOLS instanceof Set) {
      return { write: security.WRITE_PATH_TOOLS, command: security.COMMAND_TOOLS };
    }
  } catch { /* ac-security 未装配——回落内置 */ }
  return { write: FALLBACK_WRITE_TOOLS, command: FALLBACK_COMMAND_TOOLS };
}
const SERIAL_LISTS = serialWordlists();
// 测试锁出口：重放词表解析（dev ESM 下裸 require 已被修复为 requireShim——
// 旧实现此处吞 ReferenceError 恒走 FALLBACK，单源承诺空转；审计修复锁消费）
function serialListsProbe(): { via: 'security' | 'fallback'; write: Set<string>; command: Set<string> } {
  const r = serialWordlists();
  return { via: r.write === FALLBACK_WRITE_TOOLS ? 'fallback' : 'security', ...r };
}

/** 预算缺省（行 config 可覆盖）。墙钟是唯一时间防线（宿主侧单源——不进参数表，Agent 不可见/不可改） */
export interface RunCodeRowOptions {
  defaultMaxWallMs?: number;
  defaultMaxOutputBytes?: number;
}

/**
 * 墙钟缺省 720s（2026-09-23 收敛定标）：8145 条实战记录自然完成 MAX≈4min
 * （240s），3x≈12min 取整。覆盖长命令等待与正当编排；durable 挂起（人的
 * 应答）冻结豁免不受影响。
 * 输出预算缺省 64KB（cr-10 全量复盘定标：489 会话 19008 次调用，截断 0.5% 且
 * 100% 走 return 通道，超限 p50≈45.8K——64K 档消除 71% 事件；正常返回 93%<16K，
 * 提额不伤常态。16→32 前史见复盘 a7828839：编辑工作流需 return 待改文件全文）。
 * cr-534 起单条 log（cr-1818 起 console 条目）与 return 同口径共用本预算（退役 2000 字符独立上限——
 * 两套截断口径是认知税）。
 */
const DEFAULTS = { maxWallMs: DEFAULT_MAX_WALL_MS, maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES };

/** trace 上限（超出截断计 traceTruncated——卡片列表可视上限，防长循环程序撑爆步记录） */
const TRACE_LIMIT = 50;

/**
 * 会话级 lib 注册表（lib 扩展，2026-09-17）：key = `${agentId ?? '~'}|${conversationId ?? '~'}`，
 * value = Map<库名, 源码>。跨 run_code 调用共享（worker 即用即弃，主线程是
 * 持有方）；会话维度的生命周期 = 注册表随会话演进累积，容量闸在 worker define
 * 侧（64KB/32 条）。不设显式清理——量级由容量闸封顶，进程重启自然清空。
 */
const libStores = new Map<string, Map<string, string>>();
function libStoreOf(agentId: string | undefined, conversationId: string | undefined): Map<string, string> {
  const key = `${agentId ?? '~'}|${conversationId ?? '~'}`;
  let store = libStores.get(key);
  if (store === undefined) {
    store = new Map();
    libStores.set(key, store);
  }
  return store;
}

/**
 * 子调用一句话简述（卡片「工具调用」行文案）：关键参数优先，回落
 * 结果摘要字段（count/total/result 等标量），截 80。与前端 toolLabel
 * 的 argDetail 同族但独立实现——桥接层不可 import 前端包。
 */
function subcallBrief(name: string, args: Record<string, unknown>, result: ToolResult | undefined): string {
  const clip = (s: string, n = 80): string => (s.length > n ? `${s.slice(0, n)}…` : s);
  const str = (v: unknown): string => (typeof v === 'string' && v.trim() !== '' ? v.trim() : '');
  // 参数面：工具语义主参数（与 toolLabel.ts argDetail 的词表对齐）
  const argPick = (): string => {
    switch (name) {
      case 'read': case 'write': case 'edit':
        return str(args.file_path ?? args.filePath ?? args.path);
      case 'glob': return str(args.pattern);
      case 'grep': return str(args.pattern).slice(0, 40);
      case 'pwsh': case 'bash': return str(args.description) || str(args.command).slice(0, 60);
      case 'web_search': return str(args.query).slice(0, 50) || str(args.description);
      // cr-2053：description 意图优先（与 toolLabel.ts argDetail 同族）
      case 'browser': return str(args.description) || (Array.isArray(args.steps) && args.steps.length ? `steps[${args.steps.length}]` : `${str(args.action)} ${str(args.url)}`.trim());
      case 'computer': return str(args.description) || [str(args.action), str(args.text).slice(0, 30)].filter(Boolean).join(' · ');
      case 'math': return str(args.expression).slice(0, 50);
      case 'spawn_subagent': return 'spawn';
      case 'send_subagent': return Array.isArray(args.answers) ? 'answer' : str(args.mode) || 'send';
      case 'subagents': return str(args.subagent_id) === '' ? 'list' : Number(args.timeout_s) > 0 ? 'await' : 'status';
      case 'stop_subagent': return args.delete === true ? 'delete' : 'stop';
      case 'define_executor': case 'forget_executor': return str(args.name);
      default: {
        // 通用：第一个字符串型参数（大多数工具的主参数形态）
        for (const v of Object.values(args)) {
          const s = str(v);
          if (s) return clip(s, 60);
        }
        return '';
      }
    }
  };
  const a = argPick();
  // 结果面：标量摘要字段（存在才拼）
  const out = result?.output;
  const resultPick = (): string => {
    if (out === null || out === undefined || typeof out !== 'object') {
      return typeof out === 'string' ? clip(out, 30) : '';
    }
    const o = out as Record<string, unknown>;
    const parts: string[] = [];
    for (const k of ['count', 'total', 'total_lines', 'result', 'ok_count', 'lines']) {
      const v = o[k];
      if (typeof v === 'number' || typeof v === 'string') parts.push(`${k}=${String(v)}`);
      if (parts.length >= 2) break;
    }
    return parts.join(' ');
  };
  const r = resultPick();
  if (a && r) return clip(`${a} · ${r}`);
  return clip(a || r || '');
}

/** 工具体入口（ac-run-code/src/index.ts 注册进 ctx.tools） */
export async function executeRunCode(
  ctx: Context,
  options: RunCodeRowOptions,
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<ToolResult> {
  const code = typeof args.code === 'string' ? args.code : '';
  if (!code.trim()) return { ok: false, error: '缺少 code 参数（可擦除 TS 程序体）' };
  const num = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fb);
  // 墙钟唯一化（2026-09-23 收敛）：compute 预算全套退役；墙钟为唯一防线
  // ——宿主侧单源，不进参数表（Agent 不可见/不可改）。定标依据见 DEFAULTS。
  const maxWallMs = options.defaultMaxWallMs ?? DEFAULTS.maxWallMs;
  const maxOutputBytes = num(args.max_output_bytes, options.defaultMaxOutputBytes ?? DEFAULTS.maxOutputBytes);
  // vars 常量入参（cr-1670；cr-2019 载体定稿 Record<string,string>——cr-1673 的
  // 纯文本段格式是对「任意 JSON 值 → 只收字符串」的误读，键位声明名字本就是对的）：
  // 大段内容不进字符串字面量——主线程 parseVarsObject 校验（键名经 isVarsKeySafe、
  // 值恒为字符串；非对象 / 键名不安全 / 值非字符串整体拒绝，fail-fast 不静默丢键）。
  const varsInput = args.vars;
  let vars: Record<string, string> | undefined;
  if (varsInput !== undefined) {
    const parsed = parseVarsObject(varsInput);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    vars = parsed.vars;
  }

  // 投影说明：模型可见面是 loop/before-run 注入的 system 块（见
  // prompt.ts——每次 run 同源现算）；工具体内不算投影（发送即丢弃
  // 的形态已在 2026-09-17 实测复盘修正）。

  const execId = call.toolCallId ?? `run-${Date.now().toString(36)}`;
  // lib 注入：会话级注册表快照（非空才注入——省协议体积）
  const libStore = libStoreOf(call.agentId, call.conversationId);
  const libSource = libStore.size > 0 ? Object.fromEntries(libStore) : undefined;
  // —— worker 引导链（候选序 / 握手 / 快照回退住 boot.ts）——
  const boot = await bootRunCodeWorker(ctx.logger);
  if (!boot.ok) return { ok: false, error: boot.error };
  const { worker } = boot;
  const bootDegradedNotice = degradedNotice(boot.bootedFrom);
  if (typeof worker.unref === 'function') worker.unref();
  // 中止控制器（compute 预算 / 墙钟看门狗 / 用户 signal 共用——一处
  // abort 全链生效：子调用 signal + worker abort 消息）。run 级先行创建：
  // 修复旧惰性 bug——旧代码 invoke 时刻 abortCtl 未创建时子调用拿到
  // undefined signal，在飞等待型工具（如 approval 挂起）永远收不到中止，
  // 弹窗悬空 pending（write-ahead 兜底也只剩 late-reply 一条路）。
  const abortCtl = new AbortController();
  const wallStart = Date.now();
  let workerReady = false;

  // —— 预算冻结（软依赖 durableInteraction；缺席 = 行为同旧版）——
  // 冻结区间（毫秒墙钟）：本 run 挂起 durable 交互的等待期（豁免源 = 审批卡；
  // cr-1610 起 ask_questions 发起即返、无挂起）。区间内墙钟不计
  // maxWallMs（看门狗暂停）、不进子调用计费。区间由 opened/replied/closed
  // 三事件对账（圈定键 = correlationId 前缀 execId#——桥接层拼子调用
  // toolCallId 的既有约定，挂起工具的 open 均按它落盘）。
  // 2026-09-23 收敛：冻结唯一豁免源 = 人（durable）。等待他方 Agent
  //（send_agent wait 等）不再冻结——墙钟 720s 直罩（被杀不丢数据：迟到
  // 回复经薄通知注入回投，见 messaging-tools）；compute 轴整体退役。
  const pauseSpans: Array<{ from: number; to: number }> = [];
  let pauseFrom = 0;
  const frozen = (): boolean => pauseFrom !== 0;
  const enterFreeze = (): void => {
    if (pauseFrom !== 0) return;
    pauseFrom = Date.now();
    if (wallTimer !== undefined) {
      clearTimeout(wallTimer);
      wallTimer = undefined;
    }
  };
  const exitFreeze = (): void => {
    if (pauseFrom === 0) return;
    pauseSpans.push({ from: pauseFrom, to: Date.now() });
    pauseFrom = 0;
    armWallTimer();
  };
  const pausedBetween = (from: number, to: number): number => {
    let sum = 0;
    for (const s of pauseSpans) sum += Math.max(0, Math.min(s.to, to) - Math.max(s.from, from));
    if (pauseFrom !== 0) sum += Math.max(0, to - Math.max(pauseFrom, from));
    return sum;
  };
  const wallElapsedNow = (): number => Date.now() - wallStart - pausedBetween(wallStart, Date.now());
  let wallTimer: ReturnType<typeof setTimeout> | undefined;
  /** 墙钟预算耗尽（超时回调 + 解冻补算共用出口） */
  const wallExhausted = (): void => {
    abortCtl.abort();
    worker.postMessage({ type: 'abort', reason: `墙钟预算耗尽（maxWallMs=${maxWallMs}ms）` } satisfies MainToWorker);
    setTimeout(() => void worker.terminate(), 5_000).unref();
  };
  /** 挂看门狗（剩余 = 预算 - 机器墙钟；冻结中不挂，解冻时重挂） */
  const armWallTimer = (): void => {
    if (wallTimer !== undefined) {
      clearTimeout(wallTimer);
      wallTimer = undefined;
    }
    if (maxWallMs <= 0 || frozen()) return;
    const remain = maxWallMs - wallElapsedNow();
    if (remain <= 0) {
      wallExhausted();
      return;
    }
    wallTimer = setTimeout(() => {
      wallTimer = undefined;
      if (frozen() || !workerReady) return; // 竞态：冻结已发生由解冻重挂；worker 未就绪由 error/exit 兜底
      wallExhausted();
    }, remain);
    if (typeof wallTimer.unref === 'function') wallTimer.unref();
  };
  // 订阅对账：opened 增冻结 / 全部终态解冻（refresh 幂等——事件只是触发重查）
  const disposeFreeze: Array<() => void> = [];
  const di = ctx.get('durableInteraction', false) as
    | { listOpen(): Array<{ correlationId?: string }> }
    | undefined;
  if (di !== undefined) {
    const prefix = `${execId}#`;
    const ours = (rec: { correlationId?: string }): boolean =>
      typeof rec.correlationId === 'string' && rec.correlationId.startsWith(prefix);
    const refresh = (): void => {
      if (di.listOpen().some(ours)) enterFreeze();
      else exitFreeze();
    };
    for (const evt of ['durable-interaction/opened', 'durable-interaction/replied', 'durable-interaction/closed'] as const) {
      disposeFreeze.push(
        (ctx.on as unknown as (name: string, listener: () => void, options?: { description?: string }) => () => void)(
          evt,
          refresh,
          { description: 'run_code 预算冻结对账（durable 交互挂起期不计预算，如 approval）' },
        ),
      );
    }
    refresh(); // 初始对账（订阅先于首个子调用——窗口防御，幂等）
  }

  // —— 主线程桥接：子调用 → ctx.tools.execute（全安全面）——
  let computeUsed = 0; // 统计展示用（compute 预算 2026-09-23 退役——墙钟唯一防线）
  const summary: RunSummary = { calls: 0, ok: 0, failed: 0, computeMs: 0, wallMs: 0, denied: [], serialized: [], trace: [] };
  let traceTruncated = 0;
  // 显式提交冒泡（cr-1920）：子调用结果带 submit 键（ac-submit）→ 提到外层 ToolResult，
  // loop 据「工具请求收束」停步。此前桥接层只转发 ok/output/error，submit 键落在外层结果
  // 之外——程序化模式的任务会话调 tools.submit 后 run 照常续步、run-end 无 submission（真机
  // 探针 01a29938 实证）。取值与 loop takeSubmission 同规则（cr-1939：命中 deliverable.via 的
  // 提交 rank 高——高者胜、同级末次为准；此前首个为准）；程序不中断（提交后的剩余子调用照常执行，
  // 与 loop「本步工具全部回填完才收束」同义）。程序本身失败（throw / ok:false）照常冒泡
  // （cr-1940：submit 键是子调用已发生的提交事实，与程序收束形态是两件事——真机 01a29c9c：
  // session_digest 提交后程序在打印处对 undefined 调 .slice，run-end 无 submission、首代不落
  // 边界、总结静默搁浅）；中断路径（墙钟 / 用户中止）不冒泡——调用方撤销本轮，提交事实不成立
  //（冒泡会让 loop 按提交收束、盖掉中断）。
  // cr-1931 via：载体 = 产出 submit 键的**子调用**名（tools.submit → 'submit'、
  // tools.session_digest → 'session_digest'）——loop 对外层 run_code 盖章会写成宿主名，
  // 消费方按 deliverable.via 校验就对不上；宿主在此先盖子调用名，loop 见 via 已在即不覆盖。
  let submission: ToolSubmission | undefined;
  const via = deliverableOf(call.meta?.deliverable)?.via;

  let serialChain: Promise<void> = Promise.resolve();
  // 投影同源面（cr-276）：run 开头解析一次——与 prompt.ts 注入面同一时点（run 级
  // 工具面快照），校验面 = 注入面。此前逐子调用重算（ctx.tools.list + 全量
  // formDeniedBy × 200 上限），纯算力浪费且 run 中途装卸工具时两面会走散。
  const projectionFace = resolveEffectiveTools(ctx, call.agentId, call.conversationId, { sessionOrigin: call.sessionOrigin, meta: call.meta });
  // 按需披露全文表（cr-1801）：与校验面 / 注入面同一快照——worker 内置 tools.help 查表
  const toolDocs = buildToolDocs(projectionFace);

  /** 子调用本地拒绝（前置校验不过 / 桥接链抛错）：计入失败 + 回程错误结果。
 *  回程不可省——pending 在 worker 侧按 seq 对账，回程缺席 = 程序悬挂到墙钟超时。 */
  const rejectSubcall = (seq: number, name: string, invokeArgs: Record<string, unknown>, error: string): void => {
    summary.calls++;
    summary.failed++;
    if (summary.trace.length < TRACE_LIMIT) {
      summary.trace.push({ seq, name, ok: false, ms: 0, brief: subcallBrief(name, invokeArgs, undefined), error: error.slice(0, 200) });
    } else {
      traceTruncated++;
    }
    worker.postMessage({ type: 'result', seq, ok: false, error } satisfies MainToWorker);
  };

  const invoke = (name: string, invokeArgs: Record<string, unknown>, seq: number): Promise<void> => {
    // 前置校验（cr-276）：投影同源面上拦截未知名/缺 required/enum 错值/
    // additionalProperties:false 未知键——postMessage 回程前拒绝，模型当场拿到
    // 可自修错误（省一轮真实执行往返）。拦截不逃逸 ctx.tools.execute 的既有
    // 门禁（能力轴逐调用复检照走——校验面宽 = fail-safe）。
    const invalid = validateInvoke(projectionFace, name, invokeArgs);
    if (invalid !== undefined) {
      rejectSubcall(seq, name, invokeArgs, invalid);
      return Promise.resolve();
    }
    const isSerial = SERIAL_LISTS.write.has(name) || SERIAL_LISTS.command.has(name);
    if (isSerial) summary.serialized.push(seq);
    const task = (): Promise<void> =>
      new Promise((resolve) => {
        let settled = false;
        const t0 = Date.now();
        const done = (r: ToolResult) => {
          if (settled) return;
          settled = true;
          const dur = Date.now() - t0;
          // computeMs 仅统计展示（2026-09-23 收敛：不再作预算处决——墙钟唯一
          // 防线）；仍剔除冻结区间（durable 用户应答等待），卡片数值保持
          // 「机器时间」口径。
          computeUsed += Math.max(0, dur - pausedBetween(t0, Date.now()));
          summary.calls++;
          if (r.ok) summary.ok++;
          else summary.failed++;
          if (r.ok && r.submit !== undefined) {
            const next: ToolSubmission = { ...r.submit, via: r.submit.via ?? name };
            if (submission === undefined || !(via !== undefined && submission.via === via && next.via !== via)) submission = next;
          }
          if (!r.ok && r.error && /权限|档位|黑名单|拒绝/.test(r.error)) {
            summary.denied.push({ name, error: r.error.slice(0, 200) });
          }
          // 轨迹收集（UI 卡片数据源）：上限 50，超出只计数
          if (summary.trace.length < TRACE_LIMIT) {
            const entry: SubcallTrace = {
              seq,
              name,
              ok: r.ok,
              ms: dur,
              brief: subcallBrief(name, invokeArgs, r),
              ...(!r.ok && r.error ? { error: r.error.slice(0, 200) } : {}),
            };
            summary.trace.push(entry);
          } else {
            traceTruncated++;
          }
          worker.postMessage({ type: 'result', seq, ok: r.ok, ...(r.output !== undefined ? { output: r.output } : {}), ...(r.error ? { error: r.error } : {}) } satisfies MainToWorker);
          resolve();
        };
        void ctx.tools
          .execute({
            name,
            args: invokeArgs,
            ...(call.agentId !== undefined ? { agentId: call.agentId } : {}),
            ...(call.conversationId !== undefined ? { conversationId: call.conversationId } : {}),
            toolCallId: `${execId}#${seq}`,
            // 宿主 run 身份键（2026-09-24 身份贯通）：loop 给宿主 run_code 调用
            // 装配的 runId 原样继承——tool/started·after-execute 帧据此把
            // 子调用按键归属到宿主 run 的步载体（前缀匹配升格为判据）
            ...(call.runId !== undefined ? { runId: call.runId } : {}),
            // 模型步序透传（cr-1644）：子调用与宿主同属一步——权限门开卡时
            // checkpoint.step 据此归组（cr-1643 D7 步级续跑：同一步多个子调用
            // 各自卡审批 → 同一 checkpoint 组，批准后一条 assistant 消息整体
            // 回放）。此前漏传 → checkpoint.step 恒 -1，各组独立、步级归组失准。
            ...(call.step !== undefined ? { step: call.step } : {}),
            // run 成因 + 会话身份 + 说话人透传（cr-1390 F1 修，P1 安全；cr-1889 两维
            // 分离）：子调用此前**丢 origin** → permission-gate 的应答判定走存量降级
            // 「判有人」→ 需审批工具在无人子任务里直接放行（tester 实测：同壳子任务
            // write/pwsh 无卡执行）。宿主 run 的三事实原样继承——子调用与宿主同属一个
            // 因果链，门臂选择（sessionOrigin）与可达判定（humanReachOf）必须同判。
            ...(call.origin !== undefined ? { origin: call.origin } : {}),
            ...(call.sessionOrigin !== undefined ? { sessionOrigin: call.sessionOrigin } : {}),
            ...(call.source !== undefined ? { source: call.source } : {}),
            // 机制 meta 透传（cr-1438 分派门禁）：宿主 run 的投递 meta 原样
            // 继承——判定会话内 run_code 子调用 dispatch/reply/notify 时，
            // HostToolIdentity.meta.inboundRequestId 须在场（缺席 = 门禁拒，
            // 「dispatch 仅在入向判定 run 内可用」）。与 origin 同理：子调用
            // 与宿主 run 同属一个因果链。
            ...(call.meta !== undefined ? { meta: call.meta } : {}),
            signal: abortCtl.signal,
            ...(call.access ? { access: call.access } : {}),
            // 子调用标记（实测复盘 #B）：ToolCall 开放词汇面——UI/审计
            // 据此区分「run_code 程序内子调用」与「模型直接调用」
            runCodeSubcall: true,
          })
          .then(done, (err: unknown) => done({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      });
    if (!isSerial) {
      void task();
      return Promise.resolve();
    }
    // 写路径/命令类：按提交序串行（前一个完成后再执行）
    serialChain = serialChain.then(task, task);
    return serialChain;
  };

  // 程序体全文入 host 日志（实测复盘 #D：裁决 #1 的诊断去向——步记录
  // 只有 programHash，排查需按哈希回捞全文）
  ctx.logger.debug('[run_code] 程序体（%s）：\n%s', hashText(code), code);
  const done = await new Promise<WorkerDone>((resolveDone, rejectDone) => {
    // 引导链改造：ready 消息已被 bootCandidate 握手探针消费——主流程挂
    // 监听后立即补发 init（不再等 ready）。
    let initSent = false;
    const sendInit = (): void => {
      if (initSent) return;
      initSent = true;
      worker.postMessage({
        type: 'init',
        runId: execId,
        code,
        maxWallMs,
        maxOutputBytes,
        ...(libSource !== undefined ? { libSource } : {}),
        ...(vars !== undefined ? { vars } : {}),
        ...(Object.keys(toolDocs).length > 0 ? { toolDocs } : {}),
      } satisfies MainToWorker);
      workerReady = true;
      armWallTimer(); // boot 竞态补挂：看门狗若在 ready 前空转（回调空返回），此处按剩余重挂
    };
    worker.on('message', (m: WorkerToMain) => {
      // ready 已被 bootCandidate 握手探针消费、init 在监听后立即补发——此处只处理 invoke / done
      if (m.type === 'invoke') {
        // cr-1577：桥接层兜底——子调用前置链任何同步抛错（校验/投影/参数面）
        // 都只许失败该次子调用，不得逃逸成进程级 uncaughtException（此前
        // `void invoke(...)` 裸调用：零参子调用 validateInvoke 抛错 → 整壳退出，
        // 在途 run 全丢）。回程按子调用失败收束，模型在程序内拿到可修错误。
        try {
          const p = invoke(m.name, m.args, m.seq);
          void p.catch((err: unknown) => rejectSubcall(m.seq, m.name, m.args, '子调用桥接异常：' + (err instanceof Error ? err.message : String(err))));
        } catch (err: unknown) {
          rejectSubcall(m.seq, m.name, m.args, '子调用桥接异常：' + (err instanceof Error ? err.message : String(err)));
        }
        return;
      }
      // ready 已被握手探针消费，非 done 即迟到 ready——忽略
      if (m.type === 'done') resolveDone(m);
    });
    worker.on('error', (err) => {
      rejectDone(err);
    });
    worker.on('exit', (code_) => {
      if (code_ !== 0) rejectDone(new Error(`worker 异常退出（code=${code_}）`));
      else resolveDone({ type: 'done', ok: false, error: 'worker 提前退出', summary: { calls: 0, ok: 0, failed: 0, computeMs: 0, wallMs: 0, denied: [], serialized: [], trace: [] } });
    });
    // 主线程侧看门狗：机器墙钟预算（用户应答等待经预算冻结豁免）——
    // worker 自身无 timer 面
    armWallTimer();
    sendInit(); // bootCandidate 已消费 ready——此处直接补发 init（幂等，见 sendInit 注释）
    // 用户中止监听：先判后听（竞态守卫）——signal 在监听注册前已 abort
    //（worker boot 慢/并行负载下常见）时 addEventListener 永不触发，中止
    // 静默丢失、程序跑完返回成功。已 aborted 直接当场走同一处置路径。
    const onUserAbort = (): void => {
      if (wallTimer !== undefined) {
        clearTimeout(wallTimer);
        wallTimer = undefined;
      }
      abortCtl.abort();
      worker.postMessage({ type: 'abort', reason: '用户中止' } satisfies MainToWorker);
      // 物理处决（2026-09-23）：postMessage 只对协作型程序生效（postMessage
      // 边界检查点）；纯计算死循环无边界——terminate 是唯一可达手段（实测
      // ~18ms 即时）。宽限 1s：让协作型 worker 先自收束发 done(interrupted)
      // （保留步记录与 interrupt 载荷——测试锁定的语义）；死循环不会发 done，
      // 1s 后 terminate 兜底。
      setTimeout(() => void worker.terminate(), 1_000).unref();
    };
    if (call.signal?.aborted) onUserAbort();
    else call.signal?.addEventListener('abort', onUserAbort, { once: true });
  }).finally(() => {
    void worker.terminate();
    for (const d of disposeFreeze) d();
    exitFreeze(); // durable 源收口（悬空交互不阻塞——run 已结束，wallTimer 无人在等）
    }
  );

  summary.computeMs = computeUsed;
  summary.wallMs = Date.now() - wallStart;
  const frozenMs = pausedBetween(wallStart, Date.now());
  if (frozenMs > 0) summary.frozenMs = frozenMs;
  // lib 注册表回写：done 快照 → 会话级 store（全量覆写——含程序未 define 的
  // 存量；失败/interrupted 的 run 不回写——注册表只反映成功程序的状态）
  if (done.ok && done.libExports !== undefined) {
    libStore.clear();
    for (const [name, src] of Object.entries(done.libExports)) libStore.set(name, src);
  }
  // 引用悬空坏条目剔除（立项③-C）：调用期爆 ReferenceError 的条目从会话级
  // store 剔除——下 run 起不再注入（与「失败不回写」正交：即使本 run 失败，
  // 坏条目也该剔——它们已经证明不可用）。
  const libRottedNotice =
    done.libRotted !== undefined && done.libRotted.length > 0
      ? `。lib 坏条目已剔除：${done.libRotted.join('、')}（调用期引用悬空——如需保留请修复源码后重新 define 同名覆盖）`
      : '';
  if (done.libRotted !== undefined) {
    for (const name of done.libRotted) libStore.delete(name);
  }
  // 引导镜像落盘（cr-1744）：收到结构化 done = worker 机制完整存活的证据——
  // dev 靴成的 run 把本次构建出的镜像落为磁盘镜像（回退候选的跨重启形态）。
  // 镜像回退靴成的 run 不落盘——dev 坏着呢，它自己就是磁盘上那份。
  if (boot.bootedFrom === 'dev' && boot.devImage !== undefined) {
    persistWorkerImage(boot.devImage);
  }
  // 程序体哈希（步记录入摘要——裁决 #1）
  const programHash = hashText(code);
  const output = {
    summary: {
      ...done.summary,
      ...summary,
      computeMs: summary.computeMs, // 主线程为权威（worker 侧只填墙钟，computeMs 恒 0）
      wallMs: Math.max(done.summary.wallMs, summary.wallMs),
      ...(traceTruncated > 0 ? { traceTruncated } : {}),
    },
    programHash,
    ...(bootDegradedNotice !== undefined ? { bootDegraded: bootDegradedNotice } : {}),
    ...(done.libRotted !== undefined && done.libRotted.length > 0 ? { libRotted: done.libRotted } : {}),
    ...(done.value !== undefined ? { value: done.value } : {}),
    ...(done.valueVia !== undefined ? { valueVia: done.valueVia } : {}),
    ...(done.logsTail !== undefined ? { logsTail: done.logsTail } : {}),
    // cr-2018：return 有值时 console 条目不回流——此前静默丢，模型以为 console.log
    // 与 return 是叠加通道而混用；带一行丢弃提示（口径句同 SDK 纪律：结论出口二选一）
    ...(done.consoleDropped !== undefined ? { consoleDropped: `…[return 有值：console 条目 ${done.consoleDropped} 条未回流（结论出口二选一——console 只在无 return 值时合成返回）]` } : {}),
  };
  if (done.interrupted) {
    // 预算耗尽/用户中止是工具级失败反馈，非宿主级行为请求（cr-783）——
    // M11 interrupt 通道专属 reload/restart/插件装卸（宿主执行动作后
    // 可续跑）；预算耗尽没有宿主动作可执行，此前误用 interrupt 收束整轮
    // run（模型不再续步，会话戛然而止）且剥夺模型读 error 自适配的机会
    // （拆小程序/换路径）。真用户中止由 loop 步边界 signal 检查收束
    // （run 内 abortCtl 已让 signal 全链贯通），不依赖本通道。
    return { ok: false, error: done.error ?? '程序中止', output };
  }
  if (!done.ok) {
    // P1（9eaf3f03 复盘 ③④）：失败全量回滚是设计语义（注册表只反映成功程序），
    // 但须显式提示丢弃事实——否则模型以为注册仍在，后续 resolve 连环落空（实测一次程序失败连丢 patchFile/readSeg 两库）
    const dropped = done.libDefined !== undefined && done.libDefined.length > 0
      ? `。本程序 lib.define 的 ${done.libDefined.join('、')} 已随失败丢弃（注册表只保留成功程序的状态）——重新使用须在下次程序重新 define`
      : '';
    // cr-1940：程序失败照常冒泡——子调用已提交的事实不随程序异常丢失（loop 读 submit 键不看外层
    // ok）；程序错误仍如实回给模型（stop:false 登记型契约下模型续步可见，步记录可审计）
    return { ok: false, error: (done.error ?? '程序执行失败') + dropped + libRottedNotice, output, ...(submission !== undefined ? { submit: submission } : {}) };
  }
  // 提交冒泡（cr-1920 / cr-1940）：成功与失败路径都带；只有中断路径不带（见上方说明）
  return { ok: true, output, ...(submission !== undefined ? { submit: submission } : {}) };
}

/** 简单稳定哈希（FNV-1a 32bit hex——摘要用途，非密码学） */
function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ── 测试钩子（仅集成测试消费——生产代码不引用）──
// 事故场景无法直接复现（不能真改 worker.ts——会污染工作区），以钩子注入
// 形态验证引导链 / lib store 坏条目。引导链钩子住 boot.ts（此处转发——测试
// 消费面不变）；lib store 钩子属本文件。
export const __runCodeTestHooks = {
  ...__bootTestHooks,
  /** 直接注入会话级 lib store（坏条目形态验证） */
  seedLibStore(agentId: string | undefined, conversationId: string | undefined, entries: Record<string, string>): void {
    const store = libStoreOf(agentId, conversationId);
    for (const [name, src] of Object.entries(entries)) store.set(name, src);
  },
  /** 读会话级 lib store 键集 */
  libStoreKeys(agentId: string | undefined, conversationId: string | undefined): string[] {
    return [...libStoreOf(agentId, conversationId).keys()];
  },
  /** 重放串行词表解析（审计修复锁：via='security' = 单源生效，'fallback' = 解析失败回落） */
  serialLists: serialListsProbe,
};
