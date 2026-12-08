// ============================================================
// ac-run-code/src/boot.ts —— worker 引导链（候选序 + 握手探测 + 快照回退）
//
// cr-1652 自 tool.ts 提出：引导链只依赖 Worker / fs / process.execArgv，与
// executeRunCode 的预算冻结、桥接、收尾无共享状态——拆出后两侧各 ~500 行
// 可读；本文件零 cordis 依赖（logger 经参数注入）。
//
// 候选序：dev worker.ts → bundle worker.mjs → 进程内快照 → 磁盘快照。
//   · dev：spawn 前对源码试擦除，语法坏直接跳过（省一次 spawn 周期；strip
//     通过仍可能运行期坏——握手检测兜底）
//   · 失败传递：候选在 ready 之前 error / 非零 exit / exit(0) / 握手超时 /
//     协议版本错配 → terminate 换下一候选；全部失败 → 可诊断错误（指明恢复动作）
//   · 检测边界：仅 ready 前判死——程序自身错误不触发降级（dev 行为不被护栏遮蔽）
//
// 快照缓存（立项①防退化护栏）：回退目标不依赖发布 bundle（dev 检出形态
// 不存在）——「上次成功引导的 worker 源码快照」：run 顺利收到 done（= worker
// 机制完整存活的证据）时，把 spawn 时读到的 dev worker.ts 源码经 strip 擦除
// 后缓存。双层：进程内存（本会话最新鲜）+ tmpdir 磁盘（跨重启；hash-gated
// 写入，内容未变不重复写盘）。dev 会话里 run_code 高频使用，事故场景（会话
// 中途改坏 worker.ts）进程内早有成功引导记录——快照几乎总是新鲜。
// 时效性闸 = 协议版本：快照文件名含 PROTOCOL_VERSION，ready 握手互认——
// 版本错配即拒用该快照并告警（宁可重试坏 dev 也让错误可见）。
// ============================================================
import { Worker } from 'node:worker_threads';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lexicalRegionEnd } from 'ac-run-code-core';
import { PROTOCOL_VERSION } from './protocol.ts';

// stripTypeScriptTypes：Node ≥22.13 原生（engines ≥22.18 满足）；@types/node 类型层缺失——
// 模块内声明合并补齐（与 worker.ts 同形）
declare module 'node:module' {
  function stripTypeScriptTypes(code: string, options?: { mode?: 'strip' | 'transform' }): string;
}

const requireShim = createRequire(import.meta.url);

/** 握手超时（毫秒）：正常 worker 引导 <1s；10s 覆盖慢盘/冷启动且远小于 maxWallMs 缺省
 *  （超时只是换候选，不占程序预算——boot 阶段 wallStart 尚未起算，语义干净） */
const BOOT_HANDSHAKE_MS = 10_000;

export interface BootLogger {
  warn(message: string): void;
}

export interface BootedWorker {
  worker: Worker;
  /** 'dev' | 'bundle' | 'mem-snapshot' | 磁盘快照文件路径 */
  bootedFrom: string;
  /** dev 入口与 spawn 时读到的源码（成功后刷新快照用；非 dev 候选时 source 为 undefined） */
  devEntry: string;
  devSource: string | undefined;
}

export type BootResult =
  | ({ ok: true } & BootedWorker)
  | { ok: false; error: string };

/** 进程内最新快照（strip + import 绝对化后的 TS 源码；null = 本进程尚无成功引导） */
let lastGoodWorkerJs: string | null = null;

/** worker 候选入口点（单点收敛——测试钩子可覆写以模拟部署形态） */
let workerDevEntryFn: () => string = () => stripQuery_(new URL('./worker.ts', import.meta.url));
let workerBundleEntryFn: () => string = () => stripQuery_(new URL('./worker.mjs', import.meta.url));

/** 快照磁盘目录（tmpdir 下按进程用户隔离——OS 周期清理可接受：重启后丢快照 = 回到「无护栏」基线，不劣于现状） */
function workerSnapshotDir(): string {
  return join(tmpdir(), 'agentchat-run-code-worker-cache');
}

/** entry 绝对路径 → 稳定短名（快照文件名；含协议版本——版本闸的一半） */
function workerSnapshotFile(entry: string): string {
  const h = createHash('sha256').update(entry).digest('hex').slice(0, 16);
  return join(workerSnapshotDir(), 'v' + PROTOCOL_VERSION + '-' + h + '.ts');
}

/** URL → 本地路径（剥 ?v= 查询后缀——vitest/transformer 下 import.meta.url 可能带） */
function stripQuery_(u: URL): string {
  return fileURLToPath(new URL(u.pathname, 'file://'));
}

/**
 * 快照源码 import 说明符绝对化（降级链修复核心——自锁事故实测证伪）：
 * 快照是单文件源码落 tmpdir，相对（'./protocol.ts'）与裸包名
 * （'ac-run-code-core'）导入从快照位置无法解析——须指回真实源入口方能加载。
 * 走查共享词法骨架（与归一化层同判定单源）跳过字符串/模板/注释；
 * node:/file:/data:/# 说明符放行；副作用导入同样处理；裸名解析失败留原样
 * （spawn 报错可见）。export-from 形态不处理（worker 入口源无此形态）。
 */
export function absolutizeSnapshotImports(js: string, baseUrl: string): string {
  let out = '';
  let pos = 0;
  let i = 0;
  while (i < js.length) {
    const end = lexicalRegionEnd(js, i);
    if (end > i) { i = end; continue; }
    const atImport = js.startsWith('import', i) && (i === 0 || /[ \t\r\n;{)]/.test(js[i - 1] ?? ''));
    if (atImport) {
      const nl = js.indexOf('\n', i);
      const segEnd = nl === -1 ? js.length : nl;
      const seg = js.slice(i, segEnd);
      const m = /^(import\s+(?:type\s+)?(?:[^'";]*?from\s*)?)(['"])([^'"]+)\2(\s*;?[ \t\r]*)$/.exec(seg);
      if (m !== null) {
        const spec = m[3];
        let abs: string | undefined;
        try {
          if (spec.startsWith('./') || spec.startsWith('../')) abs = new URL(spec, baseUrl).href;
          else if (!/^(?:node:|file:|data:|#)/.test(spec)) abs = pathToFileURL(requireShim.resolve(spec)).href;
        } catch { /* 解析失败留裸名——spawn 期报错可见 */ }
        if (abs !== undefined && abs !== spec) {
          out += js.slice(pos, i) + m[1] + "'" + abs + "'" + m[4];
          pos = i + seg.length;
        }
      }
      i = segEnd;
      continue;
    }
    i += 1;
  }
  return pos === 0 ? js : out + js.slice(pos);
}

/** 快照源码构建（strip + import 绝对化）——refresh 落盘与测试种快照单源。返回 undefined = strip 失败（源码语法坏——不缓存） */
export function buildWorkerSnapshotJs(devEntry: string, source: string): string | undefined {
  try {
    return absolutizeSnapshotImports(stripTypeScriptTypes(source, { mode: 'strip' }), pathToFileURL(devEntry).href);
  } catch {
    return undefined;
  }
}

/** 成功引导后刷新快照（strip 校验——防把坏源码/篡改内容写进缓存）。hash-gated：读盘比较，内容未变不重复写盘 */
export function refreshWorkerSnapshot(devEntry: string, source: string): void {
  const js = buildWorkerSnapshotJs(devEntry, source);
  if (js === undefined) return; // 擦除失败不缓存（此时 worker 明明跑成了——文件刚被改；保守跳过）
  lastGoodWorkerJs = js;
  const file = workerSnapshotFile(devEntry);
  try {
    mkdirSync(workerSnapshotDir(), { recursive: true });
    try {
      if (readFileSync(file, 'utf8') === js) return; // 内容未变——不重写
    } catch { /* 无既有文件 */ }
    writeFileSync(file, js, 'utf8');
  } catch {
    // tmpdir 不可写等——内存快照仍有效（本进程内回退不受影响）
  }
}

/** 读磁盘快照（无/坏/版本不符 → undefined） */
function readWorkerSnapshot(devEntry: string): string | undefined {
  try {
    return readFileSync(workerSnapshotFile(devEntry), 'utf8');
  } catch {
    return undefined;
  }
}

/** spawn 单候选并握手探测：ready（版本匹配）→ 成功；error/exit/超时/版本错配 → fail */
function bootCandidate(kind: string, entryPath: string, execArgv: string[]): Promise<{ worker: Worker } | { fail: string }> {
  return new Promise((resolveBoot) => {
    let settled = false;
    let worker: Worker;
    const finish = (r: { worker: Worker } | { fail: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.off('message', onReady);
      worker.off('error', onErr);
      worker.off('exit', onExit);
      resolveBoot(r);
    };
    let timer: ReturnType<typeof setTimeout>;
    try {
      worker = new Worker(entryPath, { execArgv });
    } catch (err: unknown) {
      resolveBoot({ fail: '候选 ' + kind + ' 构造失败：' + (err instanceof Error ? err.message : String(err)) });
      return;
    }
    if (typeof worker.unref === 'function') worker.unref();
    timer = setTimeout(() => {
      void worker.terminate();
      finish({ fail: '候选 ' + kind + ' 引导握手超时（' + BOOT_HANDSHAKE_MS + 'ms 无 ready）' });
    }, BOOT_HANDSHAKE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    const onReady = (m: unknown): void => {
      if (typeof m === 'object' && m !== null && (m as { type?: string }).type === 'ready') {
        const v = (m as { protocolVersion?: number }).protocolVersion ?? 1;
        if (v !== PROTOCOL_VERSION) {
          void worker.terminate();
          finish({ fail: '候选 ' + kind + ' 协议版本错配（ready v' + v + ' ≠ 当前 v' + PROTOCOL_VERSION + '）——快照过期，拒用' });
          return;
        }
        finish({ worker });
      }
    };
    const onErr = (err: Error): void => {
      finish({ fail: '候选 ' + kind + ' 引导错误：' + err.message });
    };
    const onExit = (c: number): void => {
      finish({ fail: '候选 ' + kind + ' 引导期退出（code=' + c + '）' });
    };
    worker.on('message', onReady);
    worker.on('error', onErr);
    worker.on('exit', onExit);
  });
}

/**
 * 引导 run_code worker：按候选序尝试，返回首个握手成功的 worker。
 * execArgv = 父进程继承集 ∪ --experimental-strip-types ∪ --no-warnings（消音 stripTypeScriptTypes
 * 的 ExperimentalWarning——experimental 类警告无视 'warning' 监听器仍直写 stderr，实测；
 * 进程级 flag 是唯一干净路径。worker 是受控执行体，顺带静默其一切运行时警告可接受）。
 */
export async function bootRunCodeWorker(logger: BootLogger): Promise<BootResult> {
  const STRIP_FLAG = '--experimental-strip-types';
  const withStrip = (argv: string[]): string[] => (argv.includes(STRIP_FLAG) ? argv : [...argv, STRIP_FLAG]);
  // strip-types 补齐：快照候选是 .ts 真源（加载需 flag）；dev 候选父进程通常已带（显式补齐作无害防御）
  const noWarn = process.execArgv.includes('--no-warnings') ? process.execArgv : [...process.execArgv, '--no-warnings'];
  const execArgv = withStrip(noWarn);

  const devEntry = workerDevEntryFn();
  const devExists = existsSync(devEntry);
  let devSource: string | undefined;
  if (devExists) {
    try {
      devSource = readFileSync(devEntry, 'utf8');
    } catch { /* 读失败（权限/竞态）——当坏态处理，走快照 */ }
  }
  let devSyntacticallyOk = false;
  if (devSource !== undefined) {
    try {
      stripTypeScriptTypes(devSource, { mode: 'strip' });
      devSyntacticallyOk = true;
    } catch { /* strip 失败 = 语法坏——跳过 dev 候选 */ }
  }
  const memSnapshot = lastGoodWorkerJs;
  const diskSnapshot = devEntry !== '' ? readWorkerSnapshot(devEntry) : undefined;

  /** 内存快照落盘到临时文件再 spawn（ESM 静态 import 需真文件路径） */
  const spawnMemSnapshot = (js: string): Promise<{ worker: Worker } | { fail: string }> => {
    const file = join(workerSnapshotDir(), 'mem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.ts');
    try {
      mkdirSync(workerSnapshotDir(), { recursive: true });
      writeFileSync(file, js, 'utf8');
    } catch (err: unknown) {
      return Promise.resolve({ fail: '内存快照落盘失败：' + (err instanceof Error ? err.message : String(err)) });
    }
    return bootCandidate('snapshot:mem', file, execArgv);
  };

  type Attempt = { kind: string; start: () => Promise<{ worker: Worker; bootedFrom: string } | { fail: string }> };
  const attempts: Attempt[] = [];
  if (devExists && devSyntacticallyOk) {
    attempts.push({
      kind: 'dev',
      start: () => bootCandidate('dev', devEntry, execArgv).then((r) => ('worker' in r ? { worker: r.worker, bootedFrom: 'dev' } : r)),
    });
  } else if (devExists) {
    logger.warn('[run_code] dev worker.ts 语法预检失败（strip 不通过）——跳过 dev 候选直接走快照回退。恢复：修好 ' + devEntry + ' 后重试');
  }
  // bundle 候选（发布形态正源：dist/worker.mjs 与 agentchat.mjs 同目录——
  // build-bundle 第二入口产物。1391f7a1 多候选链重写时误删，2026-09-22
  // 线上 0.8.11 实测回归：bundle 形态首次运行无快照 → attempts 空 →
  // 「部署形态不完整」假报错。候选序语义：bundle 是产物非源码，dev 在场
  // 时优先（真源码可改），bundle 次之，快照垫底。)
  const bundleEntry = workerBundleEntryFn();
  if (existsSync(bundleEntry)) {
    attempts.push({
      kind: 'bundle',
      start: () => bootCandidate('bundle', bundleEntry, execArgv).then((r) => ('worker' in r ? { worker: r.worker, bootedFrom: 'bundle' } : r)),
    });
  }
  if (memSnapshot !== null) {
    attempts.push({
      kind: 'snapshot:mem',
      start: () => spawnMemSnapshot(memSnapshot).then((r) => ('worker' in r ? { worker: r.worker, bootedFrom: 'mem-snapshot' } : r)),
    });
  }
  if (diskSnapshot !== undefined) {
    const file = workerSnapshotFile(devEntry);
    attempts.push({
      kind: 'snapshot:disk',
      start: () => bootCandidate('snapshot:disk', file, execArgv).then((r) => ('worker' in r ? { worker: r.worker, bootedFrom: file } : r)),
    });
  }
  if (attempts.length === 0) {
    return { ok: false, error: 'run_code worker 引导文件缺失（dev ./worker.ts 或 bundle ./worker.mjs 均不存在，且无引导快照）——部署形态不完整' };
  }
  let bootError: string | undefined;
  for (const attempt of attempts) {
    const outcome = await attempt.start();
    if ('fail' in outcome) {
      bootError = outcome.fail;
      logger.warn('[run_code] worker 引导候选 ' + attempt.kind + ' 失败：' + outcome.fail);
      continue;
    }
    return { ok: true, worker: outcome.worker, bootedFrom: outcome.bootedFrom, devEntry, devSource };
  }
  const recovery = devExists
    ? '恢复：检查/修复 ' + devEntry + '（git checkout 该文件或手动修复语法）后重试'
    : '恢复：确认部署形态（dev 检出应有 packages/ac-run-code/src/worker.ts；bundle 应有 worker.mjs）';
  return { ok: false, error: 'worker 引导失败（候选耗尽：' + attempts.map((a) => a.kind).join(' → ') + '）——' + (bootError ?? '未知错误') + '。' + recovery };
}

/** 引导走快照候选时的降级告知（bundle 中选是发布形态正常路径，不告警） */
export function degradedNotice(bootedFrom: string): string | undefined {
  if (bootedFrom === 'dev' || bootedFrom === 'bundle') return undefined;
  return 'dev worker 引导失败，已降级至' + (bootedFrom === 'mem-snapshot' ? '进程内' : '磁盘') + '快照回退——快照可能落后当前 worker.ts（协议版本 v' + PROTOCOL_VERSION + '）；修复 dev 文件后自动恢复';
}

// ── 测试钩子（仅集成测试消费——生产代码不引用）──
// 事故场景无法直接复现（不能真改 worker.ts——会污染工作区），以钩子注入形态验证引导链。
export const __bootTestHooks = {
  setMemSnapshot(js: string | null): void {
    lastGoodWorkerJs = js;
  },
  getMemSnapshot(): string | null {
    return lastGoodWorkerJs;
  },
  seedDiskSnapshot(entry: string, js: string): string {
    const file = workerSnapshotFile(entry);
    mkdirSync(workerSnapshotDir(), { recursive: true });
    writeFileSync(file, js, 'utf8');
    return file;
  },
  overrideWorkerEntries(dev: () => string, bundle: () => string): () => void {
    const prevDev = workerDevEntryFn;
    const prevBundle = workerBundleEntryFn;
    workerDevEntryFn = dev;
    workerBundleEntryFn = bundle;
    return () => { workerDevEntryFn = prevDev; workerBundleEntryFn = prevBundle; };
  },
};
