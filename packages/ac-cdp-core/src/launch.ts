// ============================================================
// ac-cdp-core/src/launch.ts —— 浏览器发现与拉起
//
// · 探测链 Chrome → Edge（标准安装路径直测 + PATH 兜底）——
//   Windows 宿主必装 Edge（Chromium，CDP 兼容），桌面分发零额外依赖
// · --remote-debugging-port=0 由 OS 分配（自选随机端口有竞态：
//   Windows 残留进程占端口是高频事故），真实端口轮询读
//   user-data-dir 下 DevToolsActivePort 文件（puppeteer 手法）
// · 探活走 node:http 而非 fetch（cr-1708）：随机调试口可能恰落 Fetch
//   规范的禁用端口，fetch 恒报 bad port——浏览器就绪却判启动超时
// · user-data-dir 必为自定义目录——Chrome 136+ 在默认目录上
//   静默忽略调试端口开关（反 infostealer；无任何报错），
//   自定义目录不是可选项而是端口能开启的前提
// · 树杀（taskkill /T /F 语义）——Node kill 不杀树，Chrome 子
//   进程会残留并锁住 profile
// · profile 家目录（cr-1707）：每代浏览器一个专属目录
//   browser-profile/p-<拥有者 pid>-<序号>——目录与其生命周期所有者
//   一一对应，跨壳/跨代不共享；boot 前回收已无拥有者的遗留目录
// ============================================================
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { get as httpGet } from 'node:http';
import * as path from 'node:path';
import { CdpClient } from './client.ts';

/** /json/version 应答（截取用到的字段） */
export interface CdpVersionInfo {
  Browser: string;
  webSocketDebuggerUrl: string;
}

export interface LaunchOptions {
  /** 覆盖探测链（测试注入） */
  executablePath?: string;
  /** 启动参数追加（headful 调试等） */
  extraArgs?: string[];
  /** headless（缺省 true；--headless=new） */
  headless?: boolean;
  /** user-data-dir（必填——Chrome 136+ 自定义目录是调试端口开关生效的前提） */
  userDataDir: string;
  /** ready 握手超时毫秒（缺省 30000） */
  bootTimeoutMs?: number;
}

export interface LaunchedBrowser {
  child: ChildProcess;
  /** 浏览器级 webSocketDebuggerUrl（连 CdpClient 用） */
  webSocketDebuggerUrl: string;
}

/** Windows 标准安装路径（直测——不经环境变量间接；PROGRAMFILES(X86) 的括号形态在 env 里易错） */
function winCandidates(): string[] {
  const out: string[] = [];
  const pf = process.env['PROGRAMFILES'] ?? 'C:\\Program Files';
  const pfx86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const la = process.env['LOCALAPPDATA'] ?? '';
  for (const base of [pf, pfx86]) {
    out.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    out.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  if (la) out.push(path.join(la, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  return out;
}

function unixCandidates(): string[] {
  return process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/usr/bin/chromium',
      ]
    : [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/microsoft-edge',
      ];
}

/** 探测浏览器可执行文件（显式覆盖 → 平台标准路径 → PATH 名） */
function detectBrowser(executablePath?: string): string | undefined {
  if (executablePath) return executablePath;
  const cands = process.platform === 'win32' ? winCandidates() : unixCandidates();
  for (const p of cands) if (existsSync(p)) return p;
  // PATH 兜底：交给 spawn 报 ENOENT（有 error 监听 → fail-fast 可读错误）
  return process.platform === 'win32' ? 'chrome' : 'chromium';
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** DevToolsActivePort 两行形（端口 + 浏览器级 ws 路径）解析——非法返回 undefined */
function parseDevToolsActivePort(raw: string): { port: number; browserPath: string } | undefined {
  const [portLine, ...rest] = raw.trim().split('\n');
  const port = Number(portLine);
  return Number.isInteger(port) && port > 0 && port <= 65535
    ? { port, browserPath: rest[0] ?? '' }
    : undefined;
}

/** 轮询读 DevToolsActivePort 文件（两行：端口 + 浏览器 ws 路径） */
async function waitDevToolsActivePort(
  userDataDir: string,
  timeoutMs: number,
): Promise<{ port: number; browserPath: string }> {
  const file = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  let lastErr: Error | undefined;
  while (Date.now() < deadline) {
    try {
      const raw = readFileSync(file, 'utf-8');
      const parsed = parseDevToolsActivePort(raw);
      if (parsed) return parsed;
      lastErr = new Error(`DevToolsActivePort 内容非法: "${raw.trim().slice(0, 50)}"`);
    } catch {
      lastErr = undefined; // 文件未就绪——继续轮询
    }
    await sleep(150);
  }
  throw new Error(
    `Chrome 启动超时：${timeoutMs}ms 内未见 DevToolsActivePort${lastErr ? `（${lastErr.message}）` : ''}` +
      '——排查方向：自定义 user-data-dir 是调试端口开关生效的前提（Chrome 136+ 默认目录静默忽略）',
  );
}

/**
 * GET /json/version（cr-1708：走 node:http 而非 fetch——调试口由 OS 随机
 * 分配，恰落 Fetch 规范的禁用端口〔如 6666〕时 fetch 恒报 bad port：浏览器
 * 已就绪却被判启动超时，失败路径还留下孤儿）。导出仅供行为锁直测，不进包公开面。
 */
export function getJsonVersion(port: number, timeoutMs: number): Promise<CdpVersionInfo> {
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: '127.0.0.1', port, path: '/json/version' }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          resolve(JSON.parse(body) as CdpVersionInfo);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`探活请求超时（${timeoutMs}ms）`)));
    req.on('error', reject);
  });
}

/** /json/version 探活（附带回送浏览器级 ws endpoint；未监听则轮询到超时） */
async function fetchVersion(port: number, timeoutMs: number): Promise<CdpVersionInfo> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      return await getJsonVersion(port, Math.max(1, Math.min(2_000, deadline - Date.now())));
    } catch (err: unknown) {
      lastErr = err; // 未监听——继续轮询
    }
    await sleep(150);
  }
  throw new Error(`/json/version 探活超时（${timeoutMs}ms）${lastErr ? `: ${String(lastErr)}` : ''}`);
}

/**
 * 拉起浏览器并完成探活握手（fail-loud：spawn 失败/即退/超时都抛错并清理）。
 * spawn 的 error 事件（ENOENT 等）在 Windows 上不伴随 exit——单独监听，
 * 否则等待窗口空转到超时（2026-09-26 真机首测事故）。
 */
export async function launchBrowser(options: LaunchOptions): Promise<LaunchedBrowser> {
  const exe = detectBrowser(options.executablePath);
  if (!exe) throw new Error('未找到可用的 Chromium 系浏览器（Chrome/Edge/chromium）');
  const bootTimeout = options.bootTimeoutMs ?? 30_000;
  const args = [
    `--user-data-dir=${options.userDataDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--disable-background-networking',
    '--disable-sync',
    '--no-sandbox',
    ...(options.headless === false ? [] : ['--headless=new']),
    ...(options.extraArgs ?? []),
  ];
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: true });
  // spawn 失败（ENOENT，Windows 上不伴随 exit）与异常即退才 fail；
  // code=0 即退是 Edge/Chrome 启动器进程的常态（fork 真浏览器后自退，
  // DevToolsActivePort 由子进程写出）——不判失败，继续等文件（真机首测事故）
  const earlyExit = new Promise<string>((resolve) => {
    child.once('error', (err) => resolve(`spawn 失败: ${err.message}`));
    child.once('exit', (code) => {
      if (code !== 0 && code !== null) resolve(`启动后即退出（code=${code}）——${exe}`);
    });
  });
  const raced = await Promise.race([earlyExit, sleep(800).then(() => null as string | null)]);
  const probe = async (): Promise<{ port: number; browserPath: string }> => {
    if (raced !== null) throw new Error(raced);
    return waitDevToolsActivePort(options.userDataDir, bootTimeout);
  };
  const { port } = await probe().catch((err: unknown) => {
    killTree(child);
    throw err;
  });
  let version: CdpVersionInfo;
  try {
    version = await fetchVersion(port, Math.max(3_000, bootTimeout));
  } catch (err) {
    killTree(child);
    throw err;
  }
  return { child, webSocketDebuggerUrl: version.webSocketDebuggerUrl };
}

// ---- profile 家目录生命周期（cr-1707 / ISSUE-47） ----
// 旧模型共享单一 browser-profile/：目录按平台命名，生命周期却归单个服务
// 实例所有——别的壳（每 Agent 一个进程）持有浏览器期间，本方 boot 开路
// 清空即 EPERM（cr-1250 只断进程内两代竞态，跨进程这一面从未覆盖）；且
// 共享路径下「别人的活会话」与「自己的残留」无法区分，模型自救杀进程即互杀。

/** 同进程内的目录序号（每代浏览器取一个——同 pid 下多实例/多代不重名） */
let profileSeq = 0;

/** 每代浏览器的专属 profile 目录：家目录之下 p-<拥有者 pid>-<序号> */
export function profileHomeDir(profileRoot: string, pid: number): string {
  return path.join(profileRoot, `p-${pid}-${++profileSeq}`);
}

export interface SweepStaleProfilesOptions {
  /** pid 存活判定（测试注入；缺省 = 信号 0 探活） */
  isAlive?: (pid: number) => boolean;
  logger?: { info: (msg: string) => void; warn: (msg: string) => void };
}

/** 名下 pid 仍存活的目录：老化到此时长之前一律按现役浏览器对待、不碰 */
const FOREIGN_PROFILE_MAX_AGE_MS = 24 * 60 * 60_000;

/** 家目录子目录名形 p-<pid>-<序号> 的解析——不合规名（非本机制产物）返回 undefined */
function parseProfileHome(name: string): { pid: number } | undefined {
  const m = /^p-(\d+)-\d+$/.exec(name);
  return m ? { pid: Number(m[1]) } : undefined;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'; // 无权限 ≠ 已退出
  }
}

/** 读 profile 目录的端口文件（浏览器启动时写出、退出时自删） */
function readActivePort(dir: string): { port: number; browserPath: string } | undefined {
  try {
    return parseDevToolsActivePort(readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf-8'));
  } catch {
    return undefined;
  }
}

/**
 * 端口文件记录的浏览器是否仍在应答；在则返回其浏览器级 ws endpoint。
 * 端口文件第二行必须与应答的 ws 路径逐字相等——端口被别的浏览器复用时
 * 不等，据此绝不关错人（ws endpoint 即 bearer token，不落日志）。
 */
async function recordedBrowserUrl(active: { port: number; browserPath: string }): Promise<string | undefined> {
  if (!active.browserPath.startsWith('/devtools/browser/')) return undefined;
  try {
    const url = (await getJsonVersion(active.port, 1_500)).webSocketDebuggerUrl;
    return new URL(url).pathname === active.browserPath ? url : undefined;
  } catch {
    return undefined; // 无浏览器应答
  }
}

/** 经 CDP 优雅关浏览器并等其调试端口停止应答（关闭途中的浏览器此时仍可能
 *  写回 profile——目录删除由 removeProfileSettled 收尾） */
async function closeAndAwaitExit(wsUrl: string, active: { port: number; browserPath: string }): Promise<void> {
  try {
    const client = await CdpClient.connect(wsUrl, { connectTimeoutMs: 2_000, commandTimeoutMs: 3_000 });
    try { await client.send('Browser.close', {}, undefined, 3_000); } catch { /* 关闭中回执丢失是常态 */ }
    client.close();
  } catch {
    return; // 连不上：浏览器已在退出——交给目录删除的重试
  }
  for (let waited = 150; waited <= 3_000; waited += 150) {
    await sleep(150);
    if (!(await recordedBrowserUrl(active))) return;
  }
}

/**
 * 回收一个已无拥有者的 profile 目录（尽力而为，失败不阻断 boot）：浏览器
 * 若还在（硬退壳留下的孤儿）先优雅关再删；仍在别的存活进程名下的不碰。
 */
async function retireProfileHome(dir: string, foreign: boolean, options: SweepStaleProfilesOptions): Promise<void> {
  const active = readActivePort(dir);
  const wsUrl = active ? await recordedBrowserUrl(active) : undefined;
  // 仍有浏览器持有、且其拥有者进程存活 = 别的壳的现役浏览器——不碰
  if (wsUrl && foreign) return;
  if (active && wsUrl) {
    await closeAndAwaitExit(wsUrl, active);
    options.logger?.info(`[browser] 已回收遗留浏览器 profile：${path.basename(dir)}`);
  }
  await removeProfileSettled(dir, 5_000, options.logger);
}

/**
 * 删除 profile 目录并确认它不再出现（容忍：收尾/回收通道，不因清理失败砸毁
 * 调用方）。Windows 上浏览器进程句柄延迟释放是常态，且关闭途中（调试端口
 * 先停、进程后退）仍会写回 profile 重建目录——故删到稳定为止，超时仅告警。
 */
export async function removeProfileSettled(dir: string, timeoutMs: number, logger?: { warn: (msg: string) => void }): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!existsSync(dir)) return; // 已不存在（并发回收 / 重复收尾）
    let failed: unknown;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (err: unknown) {
      failed = err;
    }
    if (failed === undefined) {
      await sleep(300); // 再等一拍：确认没有被关闭途中的浏览器写回
      if (!existsSync(dir)) return;
      continue;
    }
    if (Date.now() >= deadline) {
      const reason = failed instanceof Error ? failed.message : String(failed);
      logger?.warn(`[browser] profile 目录回收未完成（进程句柄延迟）：${dir}（${reason}）`);
      return;
    }
    await sleep(300);
  }
}

/**
 * 回收家目录下已无拥有者的 profile（每次 boot 前调用）。拥有者 = 目录名里的
 * pid：仍存活且目录未老化的按别的壳的现役浏览器对待；其余（硬退壳留下的
 * 孤儿浏览器与残留目录、本进程前代容忍删除的残留）回收。判不准的目录留给
 * 下一次——「不碰现役」优先于「清干净」。「本进程 pid = 本实例前代」的前提
 * 是同进程内 browser 服务实例唯一（生产行装配恒如此；一壳一行一实例）。
 */
export async function sweepStaleProfiles(profileRoot: string, options: SweepStaleProfilesOptions = {}): Promise<void> {
  const isAlive = options.isAlive ?? pidAlive;
  let entries: Dirent[];
  try {
    entries = readdirSync(profileRoot, { withFileTypes: true });
  } catch {
    return; // 家目录尚不存在：首次 boot
  }
  for (const entry of entries) {
    const owner = entry.isDirectory() ? parseProfileHome(entry.name) : undefined;
    if (!owner) continue;
    const dir = path.join(profileRoot, entry.name);
    let mtimeMs: number;
    try {
      mtimeMs = statSync(dir).mtimeMs;
    } catch {
      continue; // 已被并发回收（另一壳同时在扫）
    }
    const foreign = owner.pid !== process.pid && isAlive(owner.pid);
    // 名下 pid 存活但目录已老化 = pid 多半已被无关进程复用，按无拥有者核验
    if (foreign && Date.now() - mtimeMs < FOREIGN_PROFILE_MAX_AGE_MS) continue;
    await retireProfileHome(dir, foreign, options);
  }
}

/** 树杀（Windows taskkill /T /F；POSIX 进程组负 pid）。启动器进程已自退时
 * 优先 Browser.close 优雅关（ws 连接在时），killTree 仅兜底。 */
export function killTree(child: ChildProcess): void {
  // 启动器进程已退出（Chrome/Edge fork 出真浏览器后自退是常态）即不树杀：
  // 其 pid 已可被系统复用，按它树杀会命中无关进程；真浏览器归 Browser.close
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        process.kill(child.pid, 'SIGKILL');
      }
    }
  } catch {
    /* 已死亡 */
  }
}
