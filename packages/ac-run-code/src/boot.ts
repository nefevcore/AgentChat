// ============================================================
// ac-run-code/src/boot.ts —— worker 引导链（候选序 + 握手探测 + 镜像回退）
//
// cr-1652 自 tool.ts 提出：引导链只依赖 Worker / fs / esbuild，与
// executeRunCode 的预算冻结、桥接、收尾无共享状态。本文件零 cordis
// 依赖（logger 经参数注入）。
//
// worker 镜像（cr-1744 / ISSUE-48）：候选一律是「自包含镜像」——esbuild 把
// worker.ts + protocol/lib-runtime/diagnostics + ac-run-code-core 全部内联
// 成零 import 的 ESM 字符串，直接 new Worker(js, { eval: true }) 起线程
// （不经磁盘）。镜像 = 一个已知可整体运行的 worker，与磁盘上任何源码
// 的后续改动无关。
//
// 此前形态（单文件快照 + import 绝对化到活源码）在 2026-12-08 事故中证伪：
// 快照只冻结 worker.ts 一个文件，依赖全部钉在会漂移的磁盘上——dev 开发
// 中间态（worker.ts 已 import isVarsKeySafe、core 的 re-export 还没加）让
// dev 与 disk 快照同死，短寿壳（news 每 30 分钟新进程，进程内快照恒空）
// 候选全灭 20 小时。
//
// 候选序：pinned → dev → bundle → disk
//   · pinned：本进程已握手成功的镜像（来源 dev/bundle/disk 任一）——长寿
//     壳此后不再读活 dev，开发者的编辑中途态击不穿在跑的壳
//   · dev：esbuild 现构建（构建即预检——语法/链接错误都在此暴露，不花
//     spawn）；run 顺利收到 done 即把该镜像落盘为磁盘镜像
//   · bundle：发布形态 ./worker.mjs（自包含产物——原样 spawn，不再构建）
//   · disk：tmpdir 下「最近一次 dev 成功引导」的镜像（固定名按协议版本；
//     dev 坏着时它就是上一个好版本——不按当前 dev 源码 hash 命名：坏
//     源码的 hash 永远对不上任何好镜像，那正是事故场景）
// 失败传递：候选在 ready 之前 error / 非零 exit / exit(0) / 握手超时 /
// 协议版本错配 → terminate 换下一候选；全部失败 → 可诊断错误
// 检测边界：仅 ready 前判死——程序自身错误不触发降级（dev 行为不被护栏遮蔽）
// ============================================================
import { Worker } from 'node:worker_threads';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION } from './protocol.ts';

const requireShim = createRequire(import.meta.url);

// esbuild：根 devDependency（与 scripts/build-bundle.mjs 同源）；发布形态无
// esbuild → dev 候选不构建（见 bootRunCodeWorker），bundle/disk 镜像自包含
// ——运行时永不依赖它。类型层按最小使用面声明（不把 esbuild 提为类型依赖）。
type EsbuildBuild = (opts: {
  stdin: { contents: string; loader: 'ts'; resolveDir: string; sourcefile: string };
  bundle: true;
  format: 'esm';
  platform: 'node';
  target: string;
  external: readonly string[];
  write: false;
  logLevel: 'silent';
}) => Promise<{ outputFiles: Array<{ text: string }> }>;
let esbuildBuild: EsbuildBuild | undefined;
try {
  esbuildBuild = (requireShim('esbuild') as { build: EsbuildBuild }).build;
} catch {
  esbuildBuild = undefined;
}

export interface BootLogger {
  warn(message: string): void;
}

/** 握手超时（毫秒）：正常 worker 引导 <1s；10s 覆盖慢盘/冷启动且远小于 maxWallMs 缺省
 *  （超时只是换候选，不占程序预算——boot 阶段 wallStart 尚未起算，起算点见 tool.ts） */
const BOOT_HANDSHAKE_MS = 10_000;

/** dev 镜像构建选项（与 scripts/build-bundle.mjs 的 common 同口径：target node20 / ESM / node 平台；node:* 显式 external 与其隐式行为等价） */
const ESBUILD_OPTS = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  external: ['node:*'],
  write: false,
  logLevel: 'silent',
} as const;

export interface BootedWorker {
  worker: Worker;
  /** 'dev' | 'bundle' | 'disk' | 'pinned:<kind>'（kind ∈ dev/bundle/disk——首次靴成的来源） */
  bootedFrom: string;
  /** dev 候选本次构建出的镜像（非 dev 靴成时 undefined——落盘只在 dev 靴成的 run 成功后做） */
  devImage: string | undefined;
}

export type BootResult =
  | ({ ok: true } & BootedWorker)
  | { ok: false; error: string };

/** 进程内钉住的镜像（esbuild 自包含 ESM；null = 本进程尚无成功引导） */
let pinnedImage: { js: string; from: string } | null = null;

/** worker 候选入口点（单点收敛——测试钩子可覆写以模拟部署形态） */
let workerDevEntryFn: () => string = () => stripQuery_(new URL('./worker.ts', import.meta.url));
let workerBundleEntryFn: () => string = () => stripQuery_(new URL('./worker.mjs', import.meta.url));

/** 磁盘镜像目录（tmpdir 下按进程用户隔离——OS 周期清理可接受：重启后丢镜像 = 回到「无护栏」基线，不劣于现状） */
let workerSnapshotDirFn: () => string = () => join(tmpdir(), 'agentchat-run-code-worker-cache');
function workerSnapshotDir(): string {
  return workerSnapshotDirFn();
}

/** 磁盘镜像文件（固定名按协议版本——「最近一次 dev 成功引导」的单槽；版本闸的磁盘一半） */
function workerSnapshotFile(): string {
  return join(workerSnapshotDir(), 'worker-v' + PROTOCOL_VERSION + '.mjs');
}

/** URL → 本地路径（剥 ?v= 查询后缀——vitest/transformer 下 import.meta.url 可能带） */
function stripQuery_(u: URL): string {
  return fileURLToPath(new URL(u.pathname, 'file://'));
}

/**
 * dev 源码 → 自包含镜像（esbuild bundle）。构建即预检：语法错 / 导入解析
 * 失败 / 导出名缺失都在构建期以异常暴露——返回 undefined = 源码当前不可
 * 构建（开发者编辑中途态），跳过 dev 候选。
 * 入口用 stdin 形态（resolveDir = devEntry 所在目录）：按本次读到的源码
 * 构建，而非让 esbuild 再读一次磁盘（两次读之间文件可能又变了）。
 */
export async function buildWorkerImage(devEntry: string, source: string): Promise<string | undefined> {
  if (esbuildBuild === undefined) return undefined;
  try {
    const r = await esbuildBuild({
      stdin: { contents: source, loader: 'ts', resolveDir: dirname(devEntry), sourcefile: 'worker.ts' },
      ...ESBUILD_OPTS,
    });
    return r.outputFiles[0].text;
  } catch {
    return undefined;
  }
}

/** dev 靴成的 run 顺利收到 done（= worker 机制完整存活的证据）→ 镜像落盘。hash-gated：内容未变不重写 */
export function persistWorkerImage(image: string): void {
  try {
    mkdirSync(workerSnapshotDir(), { recursive: true });
    let unchanged = false;
    try {
      unchanged = readFileSync(workerSnapshotFile(), 'utf8') === image;
    } catch { /* 无既有文件 */ }
    if (!unchanged) writeFileSync(workerSnapshotFile(), image, 'utf8');
  } catch {
    // tmpdir 不可写等——进程内镜像仍有效（本进程内回退不受影响）
  }
}

/** 读磁盘镜像（无 → undefined） */
function readDiskImage(): string | undefined {
  try {
    return readFileSync(workerSnapshotFile(), 'utf8');
  } catch {
    return undefined;
  }
}

/** 单候选 spawn + 握手探测：ready（版本匹配）→ 成功；error/exit/超时/版本错配 → fail */
function bootCandidate(kind: string, start: () => Worker): Promise<{ worker: Worker } | { fail: string }> {
  return new Promise((resolveBoot) => {
    let settled = false;
    let worker: Worker;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: { worker: Worker } | { fail: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.off('message', onReady);
      worker.off('error', onErr);
      worker.off('exit', onExit);
      resolveBoot(r);
    };
    try {
      worker = start();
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
          finish({ fail: '候选 ' + kind + ' 协议版本错配（ready v' + v + ' ≠ 当前 v' + PROTOCOL_VERSION + '）——镜像过期，拒用' });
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
 * 镜像候选走 eval（零 import 的 ESM 源）；bundle 是 .mjs 文件。execArgv
 * 继承父进程集并补 --no-warnings（worker 是受控执行体，静默其运行时警告
 * 可接受；strip-types 实验警告不受 'warning' 监听器管，flag 是唯一消音路径）。
 */
export async function bootRunCodeWorker(logger: BootLogger): Promise<BootResult> {
  const execArgv = process.execArgv.includes('--no-warnings') ? process.execArgv : [...process.execArgv, '--no-warnings'];
  const devEntry = workerDevEntryFn();
  const devExists = existsSync(devEntry);
  let devImage: string | undefined;
  if (devExists) {
    try {
      const source = readFileSync(devEntry, 'utf8');
      // dev 镜像构建 = 预检：失败即跳过 dev（语法 / 导入解析 / 导出名缺失
      // 都在此暴露，不花 spawn）
      devImage = await buildWorkerImage(devEntry, source);
      if (devImage === undefined) {
        logger.warn('[run_code] dev worker.ts 构建失败（esbuild）——跳过 dev 候选走镜像回退。恢复：修复 ' + devEntry + ' 后重启壳');
      }
    } catch { /* 读失败（权限/竞态）——当坏态处理，走回退 */ }
  }
  const bundleEntry = workerBundleEntryFn();
  const diskImage = readDiskImage();

  type Attempt = { kind: string; image: string | undefined; start: () => Promise<{ worker: Worker } | { fail: string }> };
  const attempts: Attempt[] = [];
  const pinned = pinnedImage;
  if (pinned !== null) {
    attempts.push({
      kind: 'pinned:' + pinned.from,
      image: undefined, // 已钉住——不再刷新来源
      start: () => bootCandidate('pinned', () => new Worker(pinned.js, { eval: true, execArgv })),
    });
  }
  if (devImage !== undefined) {
    attempts.push({
      kind: 'dev',
      image: devImage,
      start: () => bootCandidate('dev', () => new Worker(devImage!, { eval: true, execArgv })),
    });
  }
  if (existsSync(bundleEntry)) {
    attempts.push({
      kind: 'bundle',
      image: undefined, // 产物自包含且恒在磁盘——无需镜像化
      start: () => bootCandidate('bundle', () => new Worker(bundleEntry, { execArgv })),
    });
  }
  if (diskImage !== undefined) {
    attempts.push({
      kind: 'disk',
      image: diskImage, // 磁盘镜像本体——靴成即同时钉进进程内
      start: () => bootCandidate('disk', () => new Worker(diskImage!, { eval: true, execArgv })),
    });
  }
  if (attempts.length === 0) {
    return { ok: false, error: 'run_code worker 引导失败（dev 不可构建、bundle 缺席、无引导镜像）——部署形态不完整' };
  }
  let bootError: string | undefined;
  for (const attempt of attempts) {
    const outcome = await attempt.start();
    if ('fail' in outcome) {
      bootError = outcome.fail;
      logger.warn('[run_code] worker 引导候选 ' + attempt.kind + ' 失败：' + outcome.fail);
      continue;
    }
    // 首次成功即钉住进程内镜像（来源随候选；bundle 是磁盘上恒在的产物，
    // 不是镜像——不钉）——此后本进程不再读活 dev
    if (pinnedImage === null && attempt.image !== undefined) {
      pinnedImage = { js: attempt.image, from: attempt.kind };
    }
    return { ok: true, worker: outcome.worker, bootedFrom: attempt.kind, devImage };
  }
  // 候选耗尽：文案面向调用方 Agent（任意 Agent 都可能收到）——不得指使
  // 它改源码（ISSUE-48：旧文案的「git checkout」收信方可能不是开发者）
  const recovery = devExists
    ? '恢复：修复 ' + devEntry + ' 的构建错误后重启壳（由开发者操作；调用方勿自行改动源码）'
    : '恢复：确认部署形态（dev 检出应有 packages/ac-run-code/src/worker.ts；bundle 应有 worker.mjs）';
  return { ok: false, error: 'worker 引导失败（候选耗尽：' + attempts.map((a) => a.kind).join(' → ') + '）——' + (bootError ?? '未知错误') + '。' + recovery };
}

/**
 * 引导走磁盘镜像回退时的降级告知。只有 disk 是真降级（dev 坏、本进程无
 * 钉住镜像、靠上次落盘的镜像续命——镜像可能落后当前 worker.ts）。
 * pinned 是设计上的正常路径（钉住后本进程不再读活 dev——cr-1744 的核心
 * 行为），与 dev/bundle 同列不告警。
 */
export function degradedNotice(bootedFrom: string): string | undefined {
  if (bootedFrom !== 'disk') return undefined;
  return 'dev worker 引导失败，已降级至磁盘镜像回退——镜像可能落后当前 worker.ts（协议版本 v' + PROTOCOL_VERSION + '）；修复 dev 文件后重启壳恢复';
}

// ── 测试钩子（仅集成测试消费——生产代码不引用）──
// 事故场景无法直接复现（不能真改 worker.ts——会污染工作区），以钩子注入形态验证引导链。
export const __bootTestHooks = {
  setPinnedImage(js: string | null, from?: string): void {
    pinnedImage = js === null ? null : { js, from: from ?? 'dev' };
  },
  getPinnedImage(): string | null {
    return pinnedImage?.js ?? null;
  },
  /** 种磁盘镜像（返回落盘路径；overwrite=false 时已有镜像则不覆盖） */
  seedDiskSnapshot(js: string, overwrite = true): string {
    mkdirSync(workerSnapshotDir(), { recursive: true });
    const file = workerSnapshotFile();
    if (overwrite || !existsSync(file)) writeFileSync(file, js, 'utf8');
    return file;
  },
  /** 备份当前磁盘镜像（测试隔离用：用例改写镜像前快照，结束还原——不污染开发机上在跑的壳） */
  backupDiskSnapshot(): { js: string | null } {
    return { js: readDiskImage() ?? null };
  },
  restoreDiskSnapshot(backup: { js: string | null }): void {
    if (backup.js === null) {
      try { rmSync(workerSnapshotFile(), { force: true }); } catch { /* 无既有文件 */ }
      return;
    }
    mkdirSync(workerSnapshotDir(), { recursive: true });
    writeFileSync(workerSnapshotFile(), backup.js, 'utf8');
  },
  /** 删磁盘镜像（模拟短寿壳初态 / 候选耗尽场景） */
  clearDiskSnapshot(): void {
    try { rmSync(workerSnapshotFile(), { force: true }); } catch { /* 无既有文件 */ }
  },
  /** 覆写镜像目录（测试隔离：vitest 各文件是并行进程、共用 tmpdir 下同一目录——拒绝类用例种下的镜像会被邻文件引导时覆盖成新镜像，cr-1980 验收 L3） */
  overrideSnapshotDir(dir: string): () => void {
    const prev = workerSnapshotDirFn;
    workerSnapshotDirFn = () => dir;
    return () => { workerSnapshotDirFn = prev; };
  },
  overrideWorkerEntries(dev: () => string, bundle: () => string): () => void {
    const prevDev = workerDevEntryFn;
    const prevBundle = workerBundleEntryFn;
    workerDevEntryFn = dev;
    workerBundleEntryFn = bundle;
    return () => { workerDevEntryFn = prevDev; workerBundleEntryFn = prevBundle; };
  },
};
