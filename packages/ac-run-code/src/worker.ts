// ============================================================
// ac-run-code/src/worker.ts —— worker 宿主（双入口形态，见计划 §五.2）
//
// dev：new Worker(new URL('./worker.ts', import.meta.url)) 直跑 TS
//      （Node 原生 strip-only，父进程 execArgv 继承）；
// bundle：build-bundle.mjs 第二入口产出 dist/worker.mjs。
// 两种形态加载的都是本文件（真模块：可 typecheck/可单测）。
//
// 职责边界（containment 非 boundary）：
//   · eval 程序体（可擦除 TS 先经 stripTypeScriptTypes 擦除）；
//   · tools proxy：属性访问 → postMessage invoke → 等 result；
//   · 资源约束：maxWallMs/maxOutputBytes（墙钟唯一时间防线 + 输出体积；2026-09-23 compute 轴退役）；
//   · log 收集：程序内 log(...) 按序收集——无 return 值时合成返回值；
//   · 中止：主线程 abort 消息 → AbortController → 微任务边界检查。
// 子系统：lib 运行时住 lib-runtime.ts、错误归因住 diagnostics.ts（cr-1652 提出
//——纯函数可单测；本文件顶层即要求 worker_threads 环境，住 main() 闭包内不可测）。
// ============================================================
import { parentPort } from 'node:worker_threads';
// stripTypeScriptTypes：Node ≥22.13 原生（engines ≥22.18 满足——不设兜底）；
// @types/node 类型层缺失——类型侧声明合并补齐（strip-only 模式）。
import { stripTypeScriptTypes } from 'node:module';
import { compileFunction } from 'node:vm';
import { PROTOCOL_VERSION } from './protocol.ts';
import type { MainToWorker, WorkerInvoke, WorkerToMain, RunSummary } from './protocol.ts';
import { normalizeSource, indexCodeHash, findBannedModuleSyntax, snippetAt, HASH_HINT, precheckInvokeArgs, renderHelp } from 'ac-run-code-core';
import { createLibRuntime } from './lib-runtime.ts';
import { errText, frameOf, hintSyntaxRecovery } from './diagnostics.ts';

declare module 'node:module' {
  function stripTypeScriptTypes(code: string, options?: { mode?: 'strip' | 'transform' }): string;
}

const port = parentPort;
if (port === null) throw new Error('run_code worker 必须以 worker_threads 启动');
// 注：stripTypeScriptTypes 的 ExperimentalWarning 消音不在本文件做——
// experimental 类警告无视 'warning' 监听器仍直写 stderr（实测），进程级
// 根治 = 主线程创建本 worker 时 execArgv 追加 --no-warnings（见 tool.ts）。

let aborted = false;
let abortReason = '';

function send(msg: WorkerToMain): void {
  port!.postMessage(msg);
}

/** 中止检查点（每条 postMessage 边界调用——轻量、无 timer 泄漏） */
function checkAbort(): void {
  if (aborted) throw new Error(`程序已中止：${abortReason}`);
}

/**
 * 判定返回值可序列化并序列化（结构化克隆口）。
 * 降级链（实测复盘 0d55714a-W1：return 大 grep 结果时 stringify 抛错被包装成
 * 程序级失败——子调用全部成功却因出口序列化丢弃全部结果，模型还误读为
 * 「结果太大」改写规避）：
 *   ① 原生 JSON.stringify（快路径——绝大多数程序 return 普通数据）
 *   ② 抛错 → 降级 replacer：循环引用 / BigInt / function / symbol 值替换为
 *      占位标注（"[Circular]"/"[BigInt 123n]"/"[Function]"/"[Symbol]"），
 *      保住可序列化主体；返回值标注「含不可序列化字段（已降级标注）」
 *      ——程序不失败，模型看得见哪些字段出了问题。
 */
function serializeValue(value: unknown, maxBytes: number): { ok: true; text: string; truncated: boolean; note?: string } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, text: 'undefined', truncated: false };
  let text: string;
  let note: string | undefined;
  try {
    text = JSON.stringify(value, null, 0);
  } catch {
    // 降级序列化：占位替换不可序列化值
    const seen = new WeakSet<object>();
    text = JSON.stringify(value, (_k, v: unknown) => {
      if (typeof v === 'bigint') return `[BigInt ${v}n]`;
      if (typeof v === 'function') return `[Function${v.name ? ` ${v.name}` : ''}]`;
      if (typeof v === 'symbol') return `[Symbol ${String(v)}]`;
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[Circular]';
        seen.add(v);
      }
      return v;
    }, 0);
    // 注意：说明走独立 note 字段——text 必须保持纯 JSON（下游 JSON.parse 消费）
    note = 'return 值含不可序列化字段（循环引用/BigInt/函数等，已降级标注）——建议 return 纯数据对象';
  }
  const budgeted = enforceOutputBudget(text, maxBytes);
  return { ok: true, text: budgeted, truncated: budgeted !== text, ...(note !== undefined ? { note } : {}) };
}

/** UTF-8 字节偏移 → 字符索引（偏移落在多字节码点内部时左移到码点起始，不撕裂字符） */
function byteOffsetToIndex(text: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0;
  const total = Buffer.byteLength(text, 'utf8');
  if (byteOffset >= total) return text.length;
  const buf = Buffer.from(text, 'utf8');
  let i = byteOffset;
  while (i > 0 && i < buf.length && (buf[i] & 0xc0) === 0x80) i--;
  return buf.slice(0, i).toString('utf8').length;
}

/** 输出预算执行：超限中段截断（保头 60% / 尾 20%），标注原始长度（return 值与 log 合成文本共用）。
 *  预算按字节判定，切割偏移同为字节——经 byteOffsetToIndex 换算成字符索引再 slice。
 *  实测复盘：旧实现把 head/tail 字节数直接当字符索引用，CJK 文本（3B/字符）实际
 *  保留 3x 预算字节——10000B 预算对两万汉字返回约 24000B，预算形同虚设；纯 ASCII
 *  下两口径等价，行为不变。 */
function enforceOutputBudget(text: string, maxBytes: number): string {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (maxBytes > 0 && totalBytes > maxBytes) {
    const headIdx = byteOffsetToIndex(text, Math.floor(maxBytes * 0.6));
    const tailIdx = byteOffsetToIndex(text, totalBytes - Math.floor(maxBytes * 0.2));
    return `${text.slice(0, headIdx)}…[输出超预算截断：原始 ${totalBytes} 字节 > ${maxBytes}]…${text.slice(tailIdx)}`;
  }
  return text;
}

async function main(): Promise<void> {
  // 先声明 ready（引导握手：主线程收到 online 即发 init——不互相等待，
  // 防死锁），init 到达后挂 invoke/result/abort 处理器
  const init = await new Promise<Extract<MainToWorker, { type: 'init' }>>((resolve) => {
    send({ type: 'ready', protocolVersion: PROTOCOL_VERSION });
    const onInit = (m: MainToWorker) => {
      if (m.type === 'init') {
        port!.off('message', onInit);
        resolve(m);
      }
    };
    port!.on('message', onInit);
  });
  port!.on('message', (m: MainToWorker) => {
    if (m.type === 'abort') {
      aborted = true;
      abortReason = m.reason;
    }
  });

  const wallStart = Date.now();
  // 主线程为摘要权威（trace/denied 在桥接层收集）；worker 侧骨架只填墙钟
  const summary: RunSummary = { calls: 0, ok: 0, failed: 0, computeMs: 0, wallMs: 0, denied: [], serialized: [], trace: [] };
  const pending = new Map<number, { resolve: (r: { ok: boolean; output?: unknown; error?: string }) => void }>();
  let seq = 0;

  port!.on('message', (m: MainToWorker) => {
    if (m.type === 'result') {
      const entry = pending.get(m.seq);
      if (entry) {
        pending.delete(m.seq);
        entry.resolve({ ok: m.ok, ...(m.output !== undefined ? { output: m.output } : {}), ...(m.error ? { error: m.error } : {}) });
      }
    }
  });

  /** tools proxy 成员：发 invoke 等结果（附中止检查） */
  function invokeTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; output?: unknown; error?: string }> {
    checkAbort();
    // cr-1216 参数侧可克隆预检：不可序列化参数会让 postMessage 同步抛 Node
    // 原文（无工具名/字段名）炸成程序级失败——发送前拦截，本地拒绝 + 自修
    // 指引（与 return 面 serializeValue 降级链分工：参数是调用输入，拒绝优于降级）。
    // 被拒调用未发生传输，不消耗桥接层计数。
    let bad: string | undefined;
    try {
      bad = precheckInvokeArgs(name, args);
    } catch {
      // 敌意 getter 等探索即炸的面：预检放行，postMessage 兜底统一仲裁
      // （getter 抛错时 structuredClone 同抛 → 下方 catch 按子调用失败收束）
    }
    if (bad !== undefined) return Promise.resolve({ ok: false, error: bad });
    const mySeq = ++seq;
    summary.calls++;
    if (summary.calls > 200) throw new Error('子调用数超限（200）——run_code 程序应编排成批操作，不是逐条循环刷调用');
    const p = new Promise<{ ok: boolean; output?: unknown; error?: string }>((resolve) => {
      pending.set(mySeq, { resolve });
    });
    const msg: WorkerInvoke = { type: 'invoke', seq: mySeq, name, args };
    try {
      send(msg);
    } catch (err: unknown) {
      // 预检残差兜底（getter 抛错/克隆面演进）：同步抛 = 消息从未离境——
      // 按子调用失败收束（含工具名），不让 Node 原文炸成程序级失败
      pending.delete(mySeq);
      summary.calls--; // 消息未离境，计数回退
      return Promise.resolve({ ok: false, error: `tools.${name} 参数无法传给主线程（${err instanceof Error ? err.message : String(err)}）——参数含不可序列化值：BigInt 改传 String(v)、函数改传源码串、循环引用改传子集` });
    }
    return p;
  }

  // ── tools.help（cr-1801 按需披露）：worker 内置同步成员——查主线程 init 注入的
  // 用法全文表，不过桥、不计子调用、不触发任何门禁（纯文档面，披露与权限无涉：
  // 调用面仍是全量工具 + 既有门禁，变的只是用法告知方式）。同名工具若存在被
  // 内置遮蔽（help 非出厂工具名，代价可接受）。
  const toolDocs = init.toolDocs ?? {};
  const help = (name: unknown): string => {
    checkAbort();
    return renderHelp(toolDocs, typeof name === 'string' ? name : String(name));
  };
  const tools = new Proxy({} as Record<string, (args?: unknown) => Promise<{ ok: boolean; output?: unknown; error?: string }>>, {
    get(_t, prop: string | symbol) {
      if (typeof prop !== 'string') throw new Error(`tools 只接受字符串方法名（收到 ${String(prop)}）`);
      if (prop === 'run_code') throw new Error('递归防护：run_code 程序内不能再调用 run_code（投影已排除）');
      if (prop === 'help') return help;
      checkAbort();
      // cr-1577：零参调用 `tools.x()` 的 args 为 undefined——在源头归一为 {}
      // （无必填参数的工具不传参是合法写法；此前 undefined 过桥到主线程
      // 校验面同步抛错）。非对象值同样归一（数组 / 基元当空参面）。
      return (args?: unknown) => invokeTool(prop,
        args !== null && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {});
    },
  });

  // ── lib：会话级临时库（2026-09-17 扩展）——运行时住 lib-runtime.ts（cr-1652）：
  // 主线程 init 注入 / done 快照带出，闭包第二参数传入程序体；错误归因住
  // diagnostics.ts。──
  const { lib, registry: libRegistry, definedInRun, rottedNames: libRottedNames } =
    createLibRuntime(init.libSource, tools, checkAbort, stripTypeScriptTypes);

  // ── log：输出收集通道（复合返回协议）——与 return 通道同预算口径 ──
  // 程序内 log(...) 按序收集；return 有值 → valueVia='return'（return 优先）；
  // 无值有 log → 收集行合成 value（valueVia='logs'）；失败/中止 → 末 5 条随
  // done 作 logsTail（诊断线索）。条目上限 500——防循环刷 log 撑爆收集面
  // （超限丢弃计数，合成时标注）；单条体积与 return 同走 maxOutputBytes 头尾
  // 保留截断（cr-534：退役独立 2000 字符上限——两套口径是认知税）。
  const LOG_ENTRY_LIMIT = 500;
  const logs: string[] = [];
  let logsDropped = 0;
  const log = (...args: unknown[]): void => {
    if (logs.length >= LOG_ENTRY_LIMIT) {
      logsDropped++;
      return;
    }
    const line = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ');
    logs.push(enforceOutputBudget(line, init.maxOutputBytes));
  };

  // 程序体：先包裹（async IIFE——顶层 return 合法化）再类型擦除。
  // 禁 import/require（静态 import 语法在 strip 后仍会触发模块语义——
  // 用源文本预检拒绝）。
  let raw = normalizeSource(init.code);
  const banned = findBannedModuleSyntax(raw);
  if (banned !== undefined) {
    send({ type: 'done', ok: false, error: banned, summary: finishSummary(summary, wallStart) });
    return;
  }
  // 包裹后擦除：raw 内的类型标注在函数体内被正常 strip（顶层 return
  // 在 module 语境非法——先包裹即合法）。归一化护栏（cr-1651）：归一
  // 只许救活不许改坏——归一化后擦除失败而原文可过即回退原文（归一层
  // 词法失步的历史事故形态：合法程序被改坏、报错还被扭曲成与笔误无关
  // 的消息，模型按错误提示去修根本不存在的 \u 转义）；两者都失败报
  // 原文错误（真实病因）。
  const wrap = (body: string): string => `(async () => {\n${body}\n})()`;
  const stripTry = (body: string): { js: string } | { error: Error } => {
    try { return { js: stripTypeScriptTypes(wrap(body), { mode: 'strip' }) }; } catch (err) { return { error: err instanceof Error ? err : new Error(String(err)) }; }
  };
  let js: string;
  const stripped = stripTry(raw);
  if ('error' in stripped) {
    const fallback = init.code !== raw ? stripTry(init.code) : undefined;
    if (fallback !== undefined && 'js' in fallback) {
      // 原文可过：回退原文（原文即模型本意——归一层词法失步的兜底）
      raw = init.code;
      js = fallback.js;
    } else {
      // 都失败：报原文错误（真实病因；原文 = 原始程序体未经归一）
      const cause = fallback !== undefined && 'error' in fallback ? fallback.error : stripped.error;
      raw = init.code;
      send({ type: 'done', ok: false, error: `程序体类型擦除失败（限可擦除 TS 语法）：${errText(cause)}${frameOf(cause, raw)}${hintSyntaxRecovery(raw, cause.message)}`, summary: finishSummary(summary, wallStart) });
      return;
    }
  } else {
    js = stripped.js;
  }
  let result: { ok: boolean; value?: unknown; valueVia?: 'return' | 'logs'; error?: string; interrupted?: boolean };
  try {
    // 闭包三参数：tools / lib / log（log = 输出收集通道，复合返回协议）。
    // vm.compileFunction 替代 new Function（cr-1651）：filename + lineOffset:-1
    // 让运行时错误 stack 带程序体 行:列（new Function 的 eval 帧只有 <anonymous>）
    // vars 常量入参（cr-1670；cr-1673 起值为纯文本段解析所得字符串）：键名经主线程
    // isVarsKeySafe 校验，按名追加为闭包参数——程序体零改动即可按名引用；不前置源码，lineOffset 不变。
    const varKeys = Object.keys(init.vars ?? {});
    const fn = compileFunction(`return ${js};`, ['tools', 'lib', 'log', ...varKeys], { filename: 'program.ts', lineOffset: -1 }) as (t: typeof tools, l: typeof lib, g: typeof log, ...vs: unknown[]) => Promise<unknown>;
    const value = await fn(tools, lib, log, ...Object.values(init.vars ?? {}));
    checkAbort();
    if (value !== undefined && value !== null) {
      // return 有值（null 视为无值——走 log 回退）→ return 优先（复合协议上半）
      const ser = serializeValue(value, init.maxOutputBytes);
      if (!ser.ok) {
        result = { ok: false, error: ser.error };
      } else if (ser.truncated) {
        // 截断后的文本不再是合法 JSON（中段丢弃破坏结构位）——JSON.parse 往返
        // 必炸、成功程序被假判失败（2026-10-11 审计修复）：截断文本直接作字符串
        // value 带回（与 log 合成通道同形），截断标注随文本可见
        result = { ok: true, valueVia: 'return', value: ser.text };
      } else {
        result = { ok: true, valueVia: 'return', value: ser.note === undefined ? JSON.parse(ser.text) : { ...JSON.parse(ser.text), __serializeNote: ser.note } };
      }
    } else if (logs.length > 0) {
      // 无 return 值但有 log → 收集行按序合成 value（复合协议下半）
      const lines = [...logs, ...(logsDropped > 0 ? [`…[log 条目超限：丢弃 ${logsDropped} 条]`] : [])];
      result = { ok: true, valueVia: 'logs', value: enforceOutputBudget(lines.join('\n'), init.maxOutputBytes) };
    } else {
      // 无 return 无 log——ok 无值（旧协议兼容：步记录无 value 字段）
      result = { ok: true };
    }
  } catch (err: unknown) {
    // SyntaxError 且代码位残留 #（如 class 外 #x）——V8 报错无行号难定位，附提示
    let msg = err instanceof Error ? err.message : String(err);
    // 错误带位置（cr-1651）：运行时错误「程序第 N 行第 M 列」+ 源行
    msg += err instanceof Error ? frameOf(err, raw) : '';
    if (err instanceof SyntaxError) {
      const hashAt = indexCodeHash(raw);
      if (hashAt !== undefined) msg += `——${HASH_HINT}（附近：${snippetAt(raw, hashAt)}）`;
    }
    // 失败时程序已有 log → 尾行并进 error（模型读的是 error 字段——
    // logsTail 只进宿主轨迹不进 LLM 面，2026-10-09 复盘：崩溃现场恰恰
    // 最需要已收集的诊断线索）
    const tail = logs.length > 0 ? logs.slice(-3) : [];
    // 尾行并入同受总预算约束（cr-534）：单条放宽后 3 条尾行可达数倍预算——
    // error 回 LLM 面，合成后一次截断防撑爆
    const withTail = tail.length > 0 ? `${msg}\n〔程序内 log（末 ${tail.length} 条）〕\n${enforceOutputBudget(tail.join('\n'), init.maxOutputBytes)}` : msg;
    if (aborted || /程序已中止/.test(msg)) {
      result = { ok: false, interrupted: true, error: withTail };
    } else {
      result = { ok: false, error: withTail };
    }
  }
  // lib 注册表快照随 done 带出（主线程 run 间持有；空表省略——旧协议兼容）
  const libExports = libRegistry.size > 0 ? Object.fromEntries(libRegistry) : undefined;
  // 本程序 define 的库名（P1 失败提示数据源；失败收束也如实带出）
  const libDefined = definedInRun.size > 0 ? [...definedInRun] : undefined;
  // 调用期引用悬空的坏条目（立项③-C：主线程从会话级注册表剔除——剔除
  // 的是存量坏条目，与「失败 run 不回写」的回滚语义正交）
  const libRotted = libRottedNames.size > 0 ? [...libRottedNames] : undefined;
  // 失败/中止且程序已有 log → 末 5 条随行（诊断线索；成功路径不带）
  const logsTail = !result.ok && logs.length > 0 ? logs.slice(-5) : undefined;
  send({ type: 'done', ...result, summary: finishSummary(summary, wallStart), ...(libExports !== undefined ? { libExports } : {}), ...(libDefined !== undefined ? { libDefined } : {}), ...(libRotted !== undefined ? { libRotted } : {}), ...(logsTail !== undefined ? { logsTail } : {}) });
}

function finishSummary(summary: RunSummary, wallStart: number): RunSummary {
  summary.wallMs = Date.now() - wallStart;
  return summary;
}

main().catch((err: unknown) => {
  send({ type: 'done', ok: false, error: `worker 引导失败：${err instanceof Error ? err.message : String(err)}`, summary: { calls: 0, ok: 0, failed: 0, computeMs: 0, wallMs: 0, denied: [], serialized: [], trace: [] } });
});
