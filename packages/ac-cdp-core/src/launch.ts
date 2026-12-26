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
// · 关闭协议（cr-1738）：Browser.close 是请求不是保证——请求 → 确认
//   主进程退出 → 宽限内未退则核验身份后树杀
// · profile 家目录（cr-1707）：每代浏览器一个专属目录
//   browser-profile/p-<拥有者 pid>-<序号>——目录与其生命周期所有者
//   一一对应，跨壳/跨代不共享；boot 前回收已无拥有者的遗留目录
// · 连接所有权（cr-1798）：持久登录 profile（login-<agentId>）的在役浏览器
//   经 reuse 直连不 spawn；closeBrowserSettled（拥有进程——关闭协议）与
//   detachExternalBrowser（外接——只收自己开的标签页 + 断连接）是两种所有权
//   的收尾面，外接浏览器永不 Browser.close
// · 缺省参数面（cr-2022）：--disable-component-extensions-with-background-pages
//   + 起始页 about:blank——Edge 新 profile 起动即拉 7 个内置扩展上下文并开
//   edge://newtab（重定向拉 MSN 信息流），各占渲染进程且无人消费；
//   --disable-extensions 对组件扩展无效，只有前者管用。起始页不是工作页：ac-browser
//   boot 末把它收编为预备页，首个会话页消费它（cr-2037）
// · --test-type（cr-2037）：Chromium 的「不受支持的命令行标志 --no-sandbox」信息栏只挂在
//   起始页上——起始页成了登录页后它会压在页顶并吃掉 47px 视口高度，测试模式不弹它
// ============================================================

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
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
  /**
   * 同目录已有在役浏览器则直连复用、不 spawn（持久登录 profile）；缺省恒 spawn。
   */
  reuse?: boolean;
  /** ready 握手超时毫秒（缺省 30000） */
  bootTimeoutMs?: number;
}


export interface LaunchedBrowser {
  /** 本进程拉起的启动器；null = 复用了在役浏览器（reuse——非本进程所拉） */
  child: ChildProcess | null;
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

/** 轮询读 DevToolsActivePort 文件（两行：端口 + 浏览器 ws 路径）；hint 追加到超时文案（持久 profile 的占用提示） */
async function waitDevToolsActivePort(
  userDataDir: string,
  timeoutMs: number,
  hint = '',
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
      '——排查方向：自定义 user-data-dir 是调试端口开关生效的前提（Chrome 136+ 默认目录静默忽略）' + hint,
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
  // 复用在役浏览器：端口文件在场、其浏览器仍应答且 ws 路径逐字相符 → 直连不
  // spawn（Chrome 单例：同目录再 spawn 只会在旧实例里多开一个窗口）。无在役
  // 浏览器时清掉硬退遗留的端口文件——否则下方轮询先读到陈旧端口、探活空转
  // 到超时
  if (options.reuse) {
    const active = readActivePort(options.userDataDir);
    const url = active ? await recordedBrowserUrl(active) : undefined;
    if (url) return { child: null, webSocketDebuggerUrl: url };
    rmSync(path.join(options.userDataDir, 'DevToolsActivePort'), { force: true });
  }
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
    // 测试模式：不弹「不受支持的命令行标志 --no-sandbox」等信息栏——它只挂在起始页上，
    // 起始页被收编为会话页后（cr-2037）就压在登录页顶上、吃掉 47px 视口高度
    '--test-type',
    // 组件扩展的后台页（Edge 内置：Edge 反馈 / WebRTC Internals / Microsoft Voices /
    // Media Internals + 3 个 service worker——各占一个渲染进程，自动化无人消费；
    // --disable-extensions 对组件扩展无效）。cr-2022 2026-12-26 实测 Edge 159 新
    // profile：单实例私有内存 777→361MB、进程 19→12
    '--disable-component-extensions-with-background-pages',
    // 起始页 about:blank：Edge 无 URL 起动开 edge://newtab 并重定向到 ntp.msn.cn 拉
    // 信息流——起始页不是工作页（ac-browser boot 末收编为预备页，cr-2037）
    'about:blank',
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
  // 持久 profile 被手动打开的浏览器占用时（Chrome 单例：本次 spawn 只是交接给
  // 旧实例后自退，端口文件永不出现）——超时文案指路，不让用户对着 60s 空等猜
  const busyHint = options.reuse
    ? '；持久登录 profile 目录若被手动打开的浏览器占用（未开调试端口的浏览器接管不了），关闭它后重试'
    : '';
  const probe = async (): Promise<{ port: number; browserPath: string }> => {
    if (raced !== null) throw new Error(raced);
    return waitDevToolsActivePort(options.userDataDir, bootTimeout, busyHint);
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

/**
 * 持久登录 profile 目录（cr-1798）：家目录之下 login-<agentId>——按 Agent 锚定
 * （一 Agent 一壳一目录 = 单拥有者），跨代复用、不参与按代回收；名形不含 p-<pid>
 * 故 sweepStaleProfiles 天然跳过。
 */
export function loginProfileDir(profileRoot: string, agentId: string | undefined): string {
  return path.join(profileRoot, 'login-' + (agentId ?? 'default').replace(/[^\w.-]/g, '_'));
}


export interface SweepStaleProfilesOptions {
  /** pid 存活判定（测试注入；缺省 = 信号 0 探活） */
  isAlive?: (pid: number) => boolean;
  logger?: { info: (msg: string) => void; warn: (msg: string) => void };
}

/** 名下 pid 仍存活的目录：老化到此时长之前一律按现役浏览器对待、不碰 */
const FOREIGN_PROFILE_MAX_AGE_MS = 24 * 60 * 60_000;

/** 家目录子目录名形 p-<pid>-<序号> 的解析——不合规名（非本机制产物，如持久登录 profile 的 login-*〔cr-1798，不按代回收〕）返回 undefined */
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

// ---- 浏览器关闭协议（cr-1738）----
// Browser.close 是请求不是保证：Edge 159 收到后子进程约 2s 内退出，浏览器主
// 进程却滞留约 14.5s 才退，滞留期内 profile 目录删不掉（EPERM）；卡死时永不
// 退。而真浏览器 pid 此前无处可寻——launch 返回的 ChildProcess 在 Windows 上
// 是即退的启动器（exitCode=0），killTree 对真浏览器恒为空操作。把「已发关闭」
// 当「已退出」的代码全断在这里（teardown 删目录撞句柄、孤儿回收等不到退出）。

/** 优雅关宽限毫秒：健康浏览器（Chrome / Edge 158）收到 Browser.close 后 1s 内退出 */
const CLOSE_GRACE_MS = 3_000;
/** 树杀后等退出确认的上限（taskkill /F 后近即时——上限只防无限等） */
const KILL_CONFIRM_MS = 5_000;

/** 浏览器主进程 pid：经已建连的浏览器级会话取 SystemInfo.getProcessInfo 的 browser
 *  项。取不到（注入端点 / 应答缺项）返回 undefined——调用方只发关闭请求 */
export async function browserPidOf(client: CdpClient): Promise<number | undefined> {
  try {
    const info = await client.send<{ processInfo?: Array<{ type: string; id: number }> }>(
      'SystemInfo.getProcessInfo', {}, undefined, 3_000,
    );
    return info.processInfo?.find((p) => p.type === 'browser')?.id;
  } catch {
    return undefined;
  }
}

export interface CloseBrowserOptions {
  /** 浏览器主进程 pid（browserPidOf）；缺省 = 只发关闭请求 */
  pid?: number;
  /** 本代 profile 目录（--user-data-dir）：强制树杀前的身份核验依据 */
  profileDir?: string;
  /** 优雅关宽限毫秒（缺省 3000） */
  graceMs?: number;
  /** pid 存活判定（测试注入；缺省 = 信号 0 掦活） */
  isAlive?: (pid: number) => boolean;
  /** 强制树杀（测试注入；缺省 = 核验身份后树杀，核验不过返回 false） */
  kill?: (pid: number, profileDir: string) => boolean;
  logger?: { info: (msg: string) => void; warn: (msg: string) => void };
}

/**
 * 请浏览器退出并等到它确实退出：① Browser.close（优雅——profile 按代一次性，
 * 无数据要保，优雅只为少一次杀）；② 等主进程退出；③ 宽限内未退 → 核验身份
 * 后树杀。pid 未知时只做 ①：无人可确认，也无人该被杀。返回时 client 已关。
 */
export async function closeBrowserSettled(client: CdpClient, options: CloseBrowserOptions): Promise<void> {
  try { await client.send('Browser.close', {}, undefined, 3_000); } catch { /* 关闭中回执丢失是常态 */ }
  client.close();
  const { pid } = options;
  if (pid === undefined) return;
  const isAlive = options.isAlive ?? pidAlive;
  const graceMs = options.graceMs ?? CLOSE_GRACE_MS;
  if (await waitExit(pid, graceMs, isAlive)) return;
  if (!(options.kill ?? killBrowserTree)(pid, options.profileDir ?? '')) return;
  options.logger?.info(`[browser] 浏览器未在 ${graceMs}ms 宽限内退出，已强制结束（pid ${pid}）`);
  await waitExit(pid, KILL_CONFIRM_MS, isAlive);
}

/**
 * 外接浏览器（endpoint 模式）的收尾（cr-1798）：只收自己开的标签页 + 断开 ws
 * ——浏览器进程与用户的其余标签页不是我们的，永不 Browser.close。关闭标签页
 * best-effort（浏览器侧已关 / 协议不支持即忽略）。
 */
export async function detachExternalBrowser(client: CdpClient, targetIds: Iterable<string>): Promise<void> {
  for (const targetId of targetIds) {
    await client.send('Target.closeTarget', { targetId }, undefined, 2_000).catch(() => undefined);
  }
  client.close();
}


/** 等到 pid 不再存活；超时返回 false */
async function waitExit(pid: number, timeoutMs: number, isAlive: (pid: number) => boolean): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  return true;
}

/**
 * 回收一个已无拥有者的 profile 目录（尽力而为，失败不阻断 boot）：浏览器
 * 若还在（硬退壳留下的孤儿）先走关闭协议——主进程确认退出后才删目录；
 * 仍在别的存活进程名下的不碰。
 */
async function retireProfileHome(dir: string, foreign: boolean, options: SweepStaleProfilesOptions): Promise<void> {
  const active = readActivePort(dir);
  const wsUrl = active ? await recordedBrowserUrl(active) : undefined;
  // 仍有浏览器持有、且其拥有者进程存活 = 别的壳的现役浏览器——不碰
  if (wsUrl && foreign) return;
  if (wsUrl) {
    // 连不上 = 浏览器已在退出，目录交给 removeProfileSettled 收尾
    const client = await CdpClient.connect(wsUrl, { connectTimeoutMs: 2_000, commandTimeoutMs: 3_000 }).catch(() => null);
    if (client) {
      await closeBrowserSettled(client, {
        pid: await browserPidOf(client), profileDir: dir, isAlive: options.isAlive, logger: options.logger,
      });
      options.logger?.info(`[browser] 已回收遗留浏览器 profile：${path.basename(dir)}`);
    }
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

/** 树杀指定 pid（Windows taskkill /T /F；POSIX 进程组负 pid 递斩组） */
function killPidTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    /* 已死亡 */
  }
}

/** 进程命令行（取不到返回空串） */
function processCommandLine(pid: number): string {
  const run = (cmd: string, args: string[]): string => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    return r.status === 0 ? r.stdout : '';
  };
  if (process.platform === 'win32') {
    return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]);
  }
  if (process.platform === 'darwin') return run('ps', ['-o', 'command=', '-p', String(pid)]);
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf-8').replaceAll('\0', ' ');
  } catch {
    return '';
  }
}

/**
 * 强制树杀浏览器：命令行必须仍带本代 --user-data-dir——浏览器已退后 pid 可被
 * 系统复用，认目录不认号；核验不过不杀。
 */
function killBrowserTree(pid: number, profileDir: string): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || !profileDir) return false;
  if (!processCommandLine(pid).replaceAll('"', '').includes('--user-data-dir=' + profileDir)) return false;
  killPidTree(pid);
  return true;
}

/** 启动器进程的树杀兜底（拉起失败 / 即退前仍在世时） */
export function killTree(child: ChildProcess): void {
  // 启动器进程已退出（Chrome/Edge fork 出真浏览器后自退是常态）即不树杀：
  // 其 pid 已可被系统复用，按它树杀会命中无关进程；真浏览器归 closeBrowserSettled
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  killPidTree(child.pid);
}
