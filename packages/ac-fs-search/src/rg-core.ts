// ============================================================
// ac-fs-search/src/rg-core.ts —— ripgrep 引擎纯库（零 cordis 依赖）
//
// cr-678：grep 主路径改 spawn ripgrep（@vscode/ripgrep vendored 二进制，
// 平台子包 optionalDependencies 装配——无 postinstall、无运行时网络），
// 纯 Node 遍历降级为回退路径；rg 路径解析 cr-1205 改经主包 rgPath。
// 口径对齐（Windows 实测定案）：
//   · --hidden --no-ignore——含隐藏文件、不读 .gitignore（现状 walk 口径）；
//   · 排除 glob（!**/node_modules/** 等）以 cwd 为基准——spawn cwd 设为搜索
//     根，path 直指跳过目录时其内部路径不含该段名，自动恢复「path 直指即
//     全搜」语义（与现状 walkFiles 跳过目录仅在根层之下生效一致）；
//   · 显式文件参数不受 glob 过滤（现状：include 不适用于单文件目标）；
//   · include 按 basename 匹配（现状口径）。rg glob 含 / 时按相对 cwd 的
//     路径匹配，basename 语义需自转：*.ts → **/*.ts。
//   · include glob 先于排除 glob 入参——rg --glob 后匹配者胜，排除在后
//     才能兜住（顺序反了 include 会覆盖 !**/.git/**，SKIP_DIRS 内容泄漏）。
// 子进程纪律：流式计数到 hardCap 或输出流字节数到预算即 kill（rg 无总量上限
// 参数，--json 的行文本不截断）；AbortSignal 中止同 kill——不留孤儿（shell-orphan
// 红线）。JSON 事件流按字节分帧、逐行解析。
// 退出码语义（cr-1807）：0 有命中 / 1 无命中 / 2 = 遍历途中任一文件 IO 出错
// （**即使有命中**——搜索根含被锁/被删文件时常态）。2 且已有结果 → partial 交付，
// 零输出才 reject 给行层回退；stderr pipe 必须消费（否则缓冲满 rg 阻塞不退出）。
// ============================================================
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';

/** bundle 构建期由 esbuild define 注入（见 resolveRgPath）；源码直载形态恒 undefined */
declare const __AC_RG_PATH__: string | undefined;

let rgResolvePromise: Promise<string | undefined> | undefined;

/**
 * rg 可执行路径解析（懒缓存单飞；失败 undefined——调用方走 Node 回退）。
 * cr-1810：bundle 形态取构建期注入 __AC_RG_PATH__（esbuild define，从
 * ac-fs-search 包目录解析——pnpm-safe）；源码直载形态走 cr-1205 主包 rgPath。
 * cr-1205：经主包 rgPath 取，不再自解析平台子包——require.resolve(
 * '@vscode/ripgrep-<plat>-<arch>/bin/rg') 在 pnpm 布局下不在常规解析链上，
 * 曾靠用户主目录偶遇的散装副本命中（脱离 lockfile 管控），干净机器解析失败
 * 即静默降级 Node 回退。主包是本包 dependencies 直依赖（软链恒在解析链上），
 * 其内部在 .pnpm 邻位解析平台子包——pnpm-safe；缺平台子包时主包模块级
 * throw，动态 import 使失败可优雅降级为回退而非抛模块错。
 */
export function resolveRgPath(): Promise<string | undefined> {
  // cr-1810：bundle 形态取构建期注入（build-shell-bundle / build-bundle 经 esbuild
  // define 把 __AC_RG_PATH__ 替换为字符串字面量——从 ac-fs-search 包目录解析，
  // pnpm-safe，与源码形态同一解析基准）。bundle 把 @vscode/ripgrep 主包内联后
  // 其 createRequire(import.meta.url) 的基准漂移到 dist/，严格布局下平台子包
  // 不可解析——cr-1205 修的源码形态问题被 bundle 原样打了回来，曾靠 HOME
  // 散装副本偶遇命中（cr-1807 清除）。注入值缺席（源码直载：declare 在
  // strip-only 下擦除、运行时为 undefined）→ 走下方 import 解析，行为不变。
  if (typeof __AC_RG_PATH__ === 'string' && __AC_RG_PATH__) return Promise.resolve(__AC_RG_PATH__);
  // cr-1807：只缓存成功——失败（平台子包缺席/安装中途重写 virtual store）
  // 返回 undefined 且不占 rgResolvePromise，下次调用重试；旧实现 ??= 把
  // undefined 也钉住，一次瞬时失败 = 整个壳生命周期内恒走 Node 回退。
  rgResolvePromise ??= (async () => {
    try {
      const p = (await import('@vscode/ripgrep')).rgPath;
      if (typeof p === 'string' && p) return p;
    } catch {
      // 平台子包缺席（安装残缺/不支持平台）——本次 undefined，不缓存
    }
    rgResolvePromise = undefined;
    return undefined;
  })();
  return rgResolvePromise;
}

export interface RgMatch {
  line: number;
  preview: string;
}

export interface RgFileGroup {
  /** 相对基准的 posix 路径（行层 toPosixRel 产出——与 Node 路径口径一致） */
  path: string;
  matches: RgMatch[];
}

export interface RunRgOptions {
  /** 正则源（行层已编译校验过的原样 pattern） */
  pattern: string;
  /** 字面量模式（-F） */
  fixed: boolean;
  /** 搜索目标绝对路径（目录或文件） */
  targetAbs: string;
  // 排除 glob 列表（cwd 基准；形如「任意深度 node_modules 目录」的否定 glob——行层组装）
  excludeGlobs: string[];
  /** include glob（basename 匹配；含 / 的 include 已由行层转 basename 段——见行层注释） */
  includeGlob?: string;
  /** 收集硬顶（达到即 kill——结果标 truncated） */
  hardCap: number;
  /** 输出流字节预算（缺省 RG_STREAM_BUDGET_BYTES；超出即 kill——结果标 overBudget） */
  maxStreamBytes?: number;
  /** 中止信号（loop  透传；触发即 kill） */
  signal?: AbortSignal;
  /** 每行预览字符上限（JSON 模式 rg 不截断——自行 slice） */
  maxLineChars: number;
  /** rg 输出的绝对路径 → 相对 baseAbs 的 posix 相对路径（基准外回退相对 target） */
  toPosixRel: (abs: string) => string;
  /** 诊断出口（cr-1807：引擎层失败/降级不再静默——行层接 ctx.logger） */
  onDiagnostic?: (message: string) => void;
}

export interface RunRgResult {
  groups: RgFileGroup[];
  total: number;
  truncated: boolean;
  /** 输出流字节超预算被 kill（与 truncated 同真；note 文案分流用） */
  overBudget: boolean;
  /**
   * rg 以退出码 2 结束但已有部分结果（cr-1807）：遍历途中个别文件 IO 出错
   * （被锁/被删/无权限）rg 即返 2——即使命中照常吐出。旧实现一律 reject →
   * 行层回退 Node 重扫；现在有结果就交付并标 partial，note 透出 stderr 尾巴。
   */
  partial: boolean;
  /** stderr 头部样本（仅 partial 时非空；rg 对每个读不了的文件写一行——首个出错文件即典型样本） */
  stderrSample: string[];
}

const PREVIEW_ELLIPSIS = '…(line truncated)';

/**
 * rg 输出流字节预算：--json 的 lines.text 不截断（--max-columns 对 JSON 输出无效，
 * 实测 24MB 单行原样吐出），条数硬顶挡不住字节量。正常结果集（2000 条 × 2000
 * 字符预览 + 事件开销）远在其下；撑破预算的只有超长行文件（单行 JSON / 压缩
 * 产物 / 浏览器 profile）。
 */
const RG_STREAM_BUDGET_BYTES = 128 << 20;

/** partial 诊断保留的 stderr 头部行数（rg 对每个读不了的文件写一行——首个出错文件即典型样本） */
const RG_STDERR_SAMPLE_LINES = 5;

/**
 * 行预览截断（rg 与 Node 回退两路单源）。截断段经 Buffer 往返独立成串：V8 的
 * slice 产物是 SlicedString——引用父串，预览随 groups 持到工具返回，等于把整条
 * 原行钉在堆上（cr-1740 实锤：目录内 170 个 24MB 单行文件各命中 1 条，2000 字符
 * 预览合计钉住 4GB 撞堆上限，壳 OOM 退出）。
 */
export function previewOf(line: string, maxChars: number): string {
  // 行尾归一（cr-1000）：CRLF 行尾 \r 剥掉——模型复制预览行不再撞行尾差（与 read 工具同款口径）
  const l = line.endsWith('\r') ? line.slice(0, -1) : line;
  if (l.length <= maxChars) return l;
  return Buffer.from(l.slice(0, maxChars), 'utf8').toString('utf8') + PREVIEW_ELLIPSIS;
}

interface ParsedMatch {
  rawPath: string;
  lineNo: number;
  rawText: string;
}

/** 解析 rg --json 的 match 事件行（其余事件类型返回 undefined） */
function parseMatchEvent(line: string): ParsedMatch | undefined {
  let ev: unknown;
  try {
    ev = JSON.parse(line);
  } catch {
    return undefined; // 非完整 JSON 行（理论上不出现——rg 按行 flush）
  }
  if (ev === null || typeof ev !== 'object' || !('type' in ev)) return undefined;
  const e = ev as { type: string; data?: unknown };
  if (e.type !== 'match' || e.data === null || typeof e.data !== 'object') return undefined;
  const d = e.data as {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
  };
  const rawPath = d.path?.text;
  const lineNo = d.line_number;
  const rawText = d.lines?.text;
  if (typeof rawPath !== 'string' || typeof lineNo !== 'number' || typeof rawText !== 'string') {
    return undefined;
  }
  return { rawPath, lineNo, rawText };
}

/**
 * spawn rg 执行搜索（JSON 事件流），只消费 match 事件。退出码：0=有匹配、
 * 1=无匹配、2=错误（错误抛出——行层决定回退或报错；hardCap kill 视为截断）。
 * stderr 原样丢弃（rg 的进度/告警不面向模型）。
 */
export async function runRg(opts: RunRgOptions): Promise<RunRgResult> {
  const rgPath = await resolveRgPath();
  if (rgPath === undefined) throw new Error('rg-not-available');
  const args: string[] = ['--json', '--hidden', '--no-ignore', '-e', opts.pattern];
  if (opts.fixed) args.push('-F');
  // cr-814：include glob 必须先于排除 glob 入参——rg --glob 后匹配者胜
  //（gitignore 语义），include 在后会覆盖 !**/.git/** 等排除，SKIP_DIRS 泄漏。
  if (opts.includeGlob !== undefined) args.push('--glob', opts.includeGlob);
  for (const g of opts.excludeGlobs) args.push('--glob', g);
  const isFile = fileExistsNonDir(opts.targetAbs);
  args.push(isFile ? opts.targetAbs : '.');
  return await new Promise<RunRgResult>((resolve, reject) => {
    const child = spawn(rgPath, args, {
      cwd: isFile ? path.dirname(opts.targetAbs) : opts.targetAbs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const spawnCwd = isFile ? path.dirname(opts.targetAbs) : opts.targetAbs;
    // cr-1807：stderr 是 pipe 就必须消费——rg 对每个读不了的文件写一行，
    // 整棵 worktree 被删时上千行撑破管道缓冲（Windows ~4KB）rg 即阻塞不退出
    // （无 AbortSignal 时挂死）。流式消费只留头部 N 行做 partial 诊断样本。
    const stderrSample: string[] = [];
    let stderrDropped = 0;
    child.stderr.on('data', (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split('\n');
      for (const l of lines) {
        if (l === '') continue;
        if (stderrSample.length >= RG_STDERR_SAMPLE_LINES) stderrDropped++;
        else stderrSample.push(l);
      }
    });
    child.stderr.on('error', () => { /* 管道已关（kill 后）——忽略 */ });
    const groups: RgFileGroup[] = [];
    const total = { n: 0 };
    let truncated = false;
    let overBudget = false;
    const budget = opts.maxStreamBytes ?? RG_STREAM_BUDGET_BYTES;
    let streamBytes = 0;
    // 行分帧在字节层（块列表 + 命中换行才拼一次）：字符串层 pending += chunk 对
    // 超长行是逐块 flatten 的平方级开销（实测 24MB 单行目录 >4 分钟），且跨块
    // 多字节字符会被切成替换符
    const carry: Buffer[] = [];
    let settled = false;
    let killed = false;
    const killChild = (): void => {
      if (!killed && child.exitCode === null && !child.killed) {
        killed = true;
        child.kill();
      }
    };
    const onAbort = (): void => {
      killChild();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    // 单条事件行消费；硬顶已达 → kill 截断并返回 false（中止本块余下处理）
    const consume = (raw: Buffer): boolean => {
      if (total.n >= opts.hardCap) {
        truncated = true;
        killChild();
        return false;
      }
      const ev = parseMatchEvent(raw.toString('utf-8'));
      if (ev === undefined) return true;
      // 路径归一：rg 目录搜索（传 .）输出 cwd 相对路径（Windows 实测 .\x 形态），
      // 显式文件参数输出绝对路径——统一 resolve 成绝对再交 toPosixRel。
      const abs = path.isAbsolute(ev.rawPath) ? ev.rawPath : path.resolve(spawnCwd, ev.rawPath);
      const rel = opts.toPosixRel(abs);
      let g = groups.find((x) => x.path === rel);
      if (g === undefined) {
        g = { path: rel, matches: [] };
        groups.push(g);
      }
      // 剥尾 \n 交预览（\r 归一在 previewOf——与 Node 路径同源）
      const text = ev.rawText.endsWith('\n') ? ev.rawText.slice(0, -1) : ev.rawText;
      g.matches.push({ line: ev.lineNo, preview: previewOf(text, opts.maxLineChars) });
      total.n++;
      return true;
    };
    child.stdout.on('data', (chunk: Buffer) => {
      streamBytes += chunk.length;
      if (streamBytes > budget) {
        // 超长行文件把流撑过预算：条数硬顶挡不住字节量，kill 止损——note 透出收窄建议
        overBudget = true;
        truncated = true;
        killChild();
        return;
      }
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(10, start); // '\n'
        if (nl === -1) {
          if (start < chunk.length) carry.push(chunk.subarray(start));
          break;
        }
        const head = carry.length > 0 ? Buffer.concat([...carry, chunk.subarray(start, nl)]) : chunk.subarray(start, nl);
        carry.length = 0;
        if (!consume(head)) return;
        start = nl + 1;
      }
    });
    child.on('error', (err: Error) => {
      settle(() => reject(new Error(`rg spawn 失败: ${err.message}`)));
    });
    child.on('close', (code: number | null) => {
      settle(() => {
        if (killed || code === 0 || code === 1) {
          resolve({ groups, total: total.n, truncated, overBudget, partial: false, stderrSample: [] });

          return;
        }
        // cr-1807：退出码 2 = 「遍历途中有文件 IO 出错」而非引擎不可用——rg 的
        // 语义是任一错误即 2，命中照常吐出（实测：锁定 1 文件 + 1 命中 → exit 2
        // 且 match 事件完整）。已有结果就交付并标 partial；零输出才视为环境性
        // 失败 reject（行层回退 Node 重扫——此时回退能扫到 rg 没扫完的部分）。
        if (code === 2 && total.n > 0) {
          opts.onDiagnostic?.(`rg 退出码 2 但已有 ${total.n} 条命中——交付部分结果（${stderrSample.length + stderrDropped} 条 stderr）；首个出错：${stderrSample[0] ?? '(空)'}`);
          resolve({ groups, total: total.n, truncated: true, overBudget: false, partial: true, stderrSample });
          return;
        }
        opts.onDiagnostic?.(`rg 退出码 ${code}（零命中）——回退 Node；stderr 样本：${stderrSample.slice(0, 2).join(' | ') || '(空)'}`);
        reject(new Error(`rg 退出码 ${code}`));
      });
    });
  });
}

/** 目标存在且非目录（目录/不存在 → false：按目录搜索或行层已报路径错误） */
function fileExistsNonDir(p: string): boolean {
  try {
    return !fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
