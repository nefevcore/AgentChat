// ============================================================
// ac-browser/src/browser.ts —— 浏览器 Service（ctx.browser）v2
//
// 2026-09-26 CDP 直连改造（docs/design/archive/platform/browser-cdp-plan.md）：
//   · 执行层从「Python + playwright 守护进程」换成 Node 原生 CDP
//     （ac-cdp-core 纯库）——协议实现可单测可 typecheck，桌面
//     分发零 Python 依赖（Windows 宿主必装 Edge = Chromium）
//   · 生命周期骨架保留（惰性启动 / boot 超时 / 世代计数 / dispose
//     杀进程——C4 教训全保留）；「杀 Python」换成「树杀 Chrome +
//     关 ws」
//   · FIFO 单命令队列退役：CDP 命令 id 配对天然可并发；仅保留
//     动作级互斥锁（导航/快照期间防并发抢页面）
//   · 感知（M2）+ 诊断（M3）以新 action 出现：elements/read/scroll/
//     wait/logs/response_body/tabs——LLM 可见工具面形态不变
//
// cr-1798 / cr-1816 2026-12-17 连接模式（docs/design/platform/browser-connection-modes.md）
// ——登录态绕不过去的根因是「每代全新 profile + 关闭即删」；持久是缺省，按所有权分两态：
//   · launch（缺省）：登录态持久 browser-profile/login-<agentId>/（跨会话 / 跨重启复用，
//     在役即复用；行 options ephemeral 才按代一次性目录）——拥有进程、不拥有持久数据，
//     teardown 不删 login 目录；缺省无界面，login / background 动作换窗口形态重拉
//   · endpoint：外接浏览器 ws 端点——只拥有连接与自己开的标签页，
//     teardown 不 Browser.close、不杀进程
//
// cr-1813 2026-12-17 感知-动作环修正（评估见 cr/logs/cr-1813.md）：
//   · 页面按会话隔离（convTabs：会话 → 标签页栈）：一壳一实例但多会话并行
//     调用，旧实现单 page + 服务级元素索引互相覆盖；浏览器仍是一代
//   · 弹窗跟随：Target.setAutoAttach 监听新 page target——由某会话活动页
//     打开的弹窗 / target=_blank 切为该会话活动页；用户自己开的只登记
//     （tabs 可见、select 可附着）不抢
//   · click/type 目标解析统一走「当帧重解析」：ref 按 backendNodeId 重解析
//     （节点脱离即失稳）、selector/text 走页内定位器；滚入视口后校验可见 /
//     禁用 / 遮挡，不再假成功
//   · wait 改 Node 侧轮询（上限 10 分钟，交接等登录等得起），等待期间挂起
//     空闲回收；scroll 以 scrollY 校验如实报未滚动；type 缺省替换；
//     logs 的 network 条目带 requestId；query / back / forward / reload 新动作
//   · 登录态跨源检查点（risk 面）：carriesIdentity × 非本机 origin 变化 → ask
//
// cr-1954 2026-12-23 有界面窗口三处根修（Agent 实测反馈）：
//   · auto-attach 的 target 恒先 runIfWaitingForDebugger——Edge 对新 target（window.open
//     弹窗尤甚）扣住等放行，事件回报 waitingForDebugger:false 不可信；不放行 = 弹窗空白
//     + opener 同步 window.open 永不返回（整页冻结）
//   · 有界面（login 窗口 / headless=false）不套仿真视口：页面跟随窗口尺寸（此前恒
//     1280×720，窗口拉大缩小页面不动）
//   · login 已是有界面时不重拉（重拉 = 整窗重开、页面状态全丢）；url 可省略沿用当前页；
//     重拉前快照各会话页、重拉后按 URL 恢复（与 background 同一恢复面）
//
// cr-2037 2026-12-26 起始页收编：launch 拉起的浏览器自带一个 about:blank 起始页（cr-2022
// 顶掉 Edge 的 newtab）——不是工作页但白挂一个页签 + 渲染进程，有界面 login 窗口里就是
// 多出来的那个空白页签。boot 末在自建窗口期从 auto-attach 延后的会话里认出它，按自建页
// 同款附着、登记为预备页；首个 openPage 消费它而不是再 createTarget。reuse / endpoint 不收编
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Service, type Context } from '@agentchat/cordis';
import {
  CdpClient, CdpPage, killTree, launchBrowser, loginProfileDir, profileHomeDir, removeProfileSettled, sweepStaleProfiles,
  browserPidOf, closeBrowserSettled, detachExternalBrowser,
  elementsCap, extractElements, extractText, serializeElements, type RefElement, type ElementLocate,
  DEFAULT_VIEWPORT, type LaunchedBrowser, type CdpTargetInfo,
} from 'ac-cdp-core';
import { BROWSER_SETTINGS_UNIT, DEFAULT_CONNECTION_MODE, isConnectionMode, type BrowserConnectionMode } from './defaults.ts';

export interface BrowserRowOptions {
  /** 显式覆盖浏览器可执行文件（测试/调试注入） */
  executablePath?: string;
  /**
   * 连接模式基线（装配轴）：per-Agent 设置 settings.browser.mode 在场则优先；
   * 缺省 = 给出 cdpEndpoint 即 endpoint，否则 launch。
   */
  mode?: BrowserConnectionMode;
  /** 本壳服务身份（ac-shell-rows rowOptionsFor 注入）：per-Agent 设置读取 + 持久 profile 目录锚 */
  agentId?: string;
  /**
   * 外接浏览器 ws 端点直连（endpoint 模式基线；也是测试注入 fake endpoint 的通道
   * ——替换真实拉起）。与 executablePath 互斥；给出时不再 spawn 浏览器。
   */
  cdpEndpoint?: string;

  /** 单动作缺省超时毫秒（缺省 35000） */
  timeoutMs?: number;
  /** boot 握手超时毫秒（缺省 60000；C4 拒绝式收束语义保留） */
  bootTimeoutMs?: number;
  /** 空闲回收毫秒（缺省 300000；0 = 不回收） */
  idleTimeoutMs?: number;
  /** 数据根显式覆盖（profile/截图落位；缺省 workspace root → ./data——测试注入） */
  dataRoot?: string;
  /** 按代一次性 profile（关闭即删，不留登录态）——测试 / 显式不留痕迹；缺省持久 login-<agentId>/（cr-1816） */
  ephemeral?: boolean;
  /** 有界面（缺省无界面——人要登录时经 `login` 动作显式开窗，cr-1816） */
  headful?: boolean;

  /** UA / locale / timezone 覆盖（缺省真实 UA 探测） */
  userAgent?: string;
  locale?: string;
  timezone?: string;
}

/** 单动作结果（序列化前的内部形；LLM 面截断纪律见 index.ts） */
export interface BrowserActionOutput {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: string;
}

interface LaunchConfig {
  executablePath?: string;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  bootTimeoutMs: number;
}

const DEFAULT_IDLE_MS = 300_000;
/** 条件等待缺省（有 text/selector 时）；纯计时缺省 1000 */
const WAIT_DEFAULT_COND_MS = 10_000;
/** wait 上限：交接场景（登录 / 人工介入）要等得起——轮询在 Node 侧，不受单命令超时约束 */
const WAIT_MAX_MS = 600_000;
/** resize 视口边长上限（防误传天文数字撑爆渲染器） */
const RESIZE_MAX_PX = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** login 交接回执的指引（两条路径同一句） */
const LOGIN_HINT = '窗口已打开——请用户在浏览器窗口完成登录；登录后调用 browser background 回到后台继续';

/**
 * open 动作的地址归一（cr-1712 2026-12-12；执行面与 risk 自评共用单源）：
 *   · 显式协议原样透传，限 http/https/file——file 是本地页面（自产 HTML 的
 *     预览/截图）。其余协议拒绝：data: / javascript: 可在 observe 档执行
 *     脚本（绕过 eval 的 inject 层级），chrome: 等特权页同理；
 *   · Windows 盘符路径（C:\x.html / C:/x.html）不是协议——按地址栏语义转
 *     file URL；
 *   · 主机:端口（localhost:3000）不是协议、其余裸主机/路径——补 https。
 * 旧判定只认 http(s)、其余一律加前缀：file:///C:/x.html 被改写成
 * https://file:///C:/x.html → 主机 file 解析失败，落 DNS 错误页。
 * @throws 带协议冒号却不属上述形态（白名单外协议）
 */
export function resolveOpenUrl(raw: string): string {
  const url = raw.trim();
  if (process.platform === 'win32' && /^[a-z]:[\\/]/i.test(url)) return pathToFileURL(url).href;
  if (/^(?:https?|file):/i.test(url)) return url;
  if (/^[^\s/?#]+:\d+(?:[/?#]|$)/.test(url)) return 'https://' + url;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (scheme) throw new Error(`browser open 不支持 ${scheme[1]!.toLowerCase()}: 协议（仅 http/https/file）`);
  return 'https://' + url;
}

/** URL 的 origin（scheme://host[:port]）；非法 URL 返回空串 */
export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** 本机地址（开发验证主工作流——登录态模式下不设跨源检查点） */
export function isLoopback(origin: string): boolean {
  return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin);
}

/** 连接计划（每次 boot 现算：设置改动在下次拉起时生效） */
export interface ConnectionPlan {
  mode: BrowserConnectionMode;
  /** endpoint 模式的浏览器级 ws 地址（其余模式为空串） */
  endpoint: string;
  /** 有界面：设置 headless（布尔，取反）> 行 options 显式 headful > 缺省无界面。
   * 登录态是磁盘上的 login-<agentId>/ profile，不依赖窗口在场；人要登录时经 `login` 动作显式开窗（cr-1816）。 */
  headful: boolean;

  /** 设置值非法的告警（调用方落日志；fail-soft 回落基线） */
  warning?: string;
}

function recordOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

/** profile（cr-1798）已退役为 launch 的别名（cr-1816）——行 options / 设置两处读到即归一并告警 */
const PROFILE_WARN = '[browser] 连接模式 profile 已并入 launch（登录态持久目录缺省化），按 launch 处理';

/**
 * 连接计划解析（纯函数——单测直测）：per-Agent 设置 settings.browser.{mode,endpoint,headless}
 * 覆盖行 options 基线（显式 mode > 注入端点即 endpoint > 缺省 launch）。profile 读到即
 * 归一为 launch 并 warn。forcedHeadful = login / background 重拉时的窗口形态（高于一切）。
 */
export function resolveConnection(
  options: Pick<BrowserRowOptions, 'mode' | 'cdpEndpoint' | 'headful'>,
  settings: unknown,
  forcedHeadful?: boolean,
): ConnectionPlan {
  const s = recordOf(settings);
  const fallbackRaw = options.mode ?? (options.cdpEndpoint ? 'endpoint' : DEFAULT_CONNECTION_MODE);
  const fallback = fallbackRaw === 'profile' ? 'launch' : fallbackRaw;
  let warning: string | undefined = fallbackRaw === 'profile' ? PROFILE_WARN : undefined;
  let mode: BrowserConnectionMode = fallback;
  if (s.mode !== undefined) {
    if (s.mode === 'profile') {
      mode = 'launch';
      warning = PROFILE_WARN;
    } else if (isConnectionMode(s.mode)) mode = s.mode;
    else warning = `[browser] 未知连接模式 ${JSON.stringify(s.mode)}，回落 ${fallback}`;
  }
  const endpoint = typeof s.endpoint === 'string' && s.endpoint.trim() ? s.endpoint.trim() : options.cdpEndpoint ?? '';
  // 窗口形态：forcedHeadful > 设置 browser.headless（布尔取反）> 行 options 显式 headful > 缺省无界面
  //（cr-1816：登录态在磁盘 login-<agentId>/ 不依赖窗口；人要登录经 `login` 动作显式开窗）；非布尔设置值回落并告警
  let headful = forcedHeadful ?? options.headful ?? false;
  if (s.headless !== undefined) {
    if (typeof s.headless === 'boolean') headful = !s.headless;
    else warning = `[browser] headless 须为布尔，回落 ${headful ? '有界面' : '无界面'}`;
  }
  return { mode, endpoint, headful, ...(warning ? { warning } : {}) };
}

export class BrowserService extends Service {

  private timeoutMs: number;
  private idleMs: number;
  private launchCfg: LaunchConfig;
  /** 行 options 基线：连接模式 / 显式 headful / 身份（settings.browser 在 boot 时覆盖） */
  private optionMode?: BrowserConnectionMode;
  private optionHeadful?: boolean;
  private agentId?: string;
  /** options.dataRoot（显式覆盖，测试注入通道） */
  private rootOverride?: string;
  /** options.ephemeral：按代一次性 profile（不留登录态——测试 / 显式不留痕迹） */
  private optionEphemeral = false;
  /** 当代是否处于 login 交接态（有界面等用户登录——挂起空闲回收，直到 background / close） */
  private loginHold = false;
  /** 本次 boot 强制的窗口形态（login / background 重拉用；缺省按连接计划） */
  private forcedHeadful?: boolean;
  /** 本代是否有界面（login 窗口 / 设置 headless=false）：页面跟随窗口尺寸，不套仿真视口（cr-1954） */
  private headful = false;
  /** 外接端点基线（cdpEndpoint 配置：endpoint 模式 / 测试注入 fake endpoint） */
  private endpointOverride?: string;
  /** 本代连接的所有权：launch 拥有浏览器进程；endpoint 只拥有连接与自己开的标签页 */
  private ownsBrowser = true;
  /** 本代 profile 目录是否持久（缺省是——teardown 不删；ephemeral 按代目录才删） */
  private persistProfile = false;

  /** 数据根（profile/截图落位）——workspace root → ./data（或 options.dataRoot） */
  private dataRoot?: string;
  /** 本代浏览器的专属 profile 目录（cr-1707）；null = 本代未开目录或已回收 */
  private profileHome: string | null = null;
  private launched: LaunchedBrowser | null = null;
  /** 本代浏览器主进程 pid（cr-1738：关闭的确认与强制都认它——launch 返回的
   *  ChildProcess 在 Windows 上是即退的启动器，杀不到真浏览器；注入端点时缺省） */
  private browserPid: number | undefined;
  private client: CdpClient | null = null;
  /** 全部已附着页面（targetId → 会话）：自己开的 + 弹窗跟随的 + tabs select 附着的 */
  private pages = new Map<string, CdpPage>();
  /** flat session → 页面（ws 事件按 sessionId 路由） */
  private sessions = new Map<string, CdpPage>();
  /** 本代由我们打开的 target（createTarget / 我们的页面打开的弹窗 / 收编的起始页）——外接 teardown 只收这些 */
  private createdTargets = new Set<string>();
  /** 预备页（cr-2037）：收编的 about:blank 起始页——首个 openPage 消费它而不是再 createTarget；页面销毁即失效 */
  private spare: CdpPage | null = null;
  /** 会话 → 该会话驱动的标签页栈（末项 = 活动页）。一壳一实例但多会话并行调用：
   *  页面与元素索引按会话隔离（cr-1813；旧实现单 page + 服务级索引互相覆盖） */
  private convTabs = new Map<string, string[]>();
  /** 最近一次调用的会话（risk 面的 currentOrigin 读它的活动页） */
  private lastCid: string | undefined;
  /** 正在自建 target 的窗口（auto-attach 对自建 target 的镜像会话延后处理，防重复附着） */
  private creating = 0;
  /** 自建中的 target（openPage 窗口期）——auto-attach 对它的镜像会话不重复附着 */
  private pending = new Set<string>();
  /** 附着在途的 target（adoptPage 窗口期）——同一 target 的第二次 attachedToTarget（opener 会话镜像）不重复附着 */
  private adopting = new Set<string>();
  private deferred: Array<{ sessionId: string; info: CdpTargetInfo }> = [];
  /** 每代浏览器判定一次：Mac 的全选是 Meta+A */
  private isMacPlatform: boolean | undefined;

  private bootPromise: Promise<void> | null = null;
  /** 最近一次 teardown（cr-1250：boot 开新代前 await 落定——句柄释放竞态） */
  private teardownPromise: Promise<void> = Promise.resolve();
  private generation = 0;
  /** 动作级互斥锁（导航/快照原子性——多会话共享一个浏览器） */
  private lock: Promise<unknown> = Promise.resolve();
  /** 在途互斥动作数（exclusive 内）：>0 期间不 arm 空闲计时 */
  private inflight = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 会话 → 最近一次 elements 索引（当帧有效；导航 / 切页即失效） */
  private lastElements = new Map<string, RefElement[]>();

  constructor(ctx: Context, options: BrowserRowOptions = {}) {
    super(ctx, 'browser');
    this.timeoutMs = options.timeoutMs ?? 35_000;
    this.idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.endpointOverride = options.cdpEndpoint;
    this.rootOverride = options.dataRoot;
    this.optionEphemeral = options.ephemeral === true;
    this.optionMode = options.mode;
    this.optionHeadful = options.headful;
    this.agentId = options.agentId;
    this.launchCfg = {
      executablePath: options.executablePath,
      userAgent: options.userAgent,
      locale: options.locale,
      timezone: options.timezone,
      bootTimeoutMs: options.bootTimeoutMs ?? 60_000,
    };
    // 注册即归属：服务卸载（行摘除/进程收尾）→ 按所有权收尾（拥有进程：关闭协议；外接：只断连接）
    this.ctx.fiber.effect(() => () => this.shutdown(), 'browser.chrome');
  }

  get running(): boolean {
    return this.client !== null && !this.client.closed && this.launched !== null;
  }

  /** 数据根（软依赖 workspace；缺省 cwd/data；options.dataRoot 显式覆盖——测试注入） */
  private root(): string {
    if (!this.dataRoot) {
      const ws = this.ctx.get('workspace', false) as { root: string } | undefined;
      this.dataRoot = this.rootOverride ?? ws?.root ?? path.resolve('./data');
    }
    return this.dataRoot;
  }

  private screenshotDir(): string {
    return path.join(this.root(), 'screenshots');
  }

  // ── risk 面读口（index.ts 的 risk 自评用；纯读，不拉起浏览器） ──

  /** 当前连接计划是否携带登录态：launch / endpoint 都可能（持久 login-<agentId>/ 缺省开启，cr-1816）；
   *  ephemeral（测试 / 不留痕迹）才无登录态可言 */
  carriesIdentity(): boolean {
    return !this.optionEphemeral;
  }

  /** 最近调用会话的活动页 origin；无页面 / 空白页 = 空串（= 尚未选定目的地） */
  currentOrigin(): string {
    const page = this.pageOf(this.lastCid ?? '_');
    return page && page.url !== 'about:blank' ? originOf(page.url) : '';
  }

  // ── 生命周期 ──────────────────────────────────────────────

  /**
   * 惰性启动（并发共享一次 boot；fail-loud）。按连接模式分流（doBoot）：
   * launch 回收无拥有者的遗留 profile → 取目录（按代专属 / 按 Agent
   * 持久——Chrome 136+ 自定义 user-data-dir 是调试端口开关生效的前提）→
   * spawn 或复用在役 → DevToolsActivePort 轮询 → /json/version → ws 连接；
   * endpoint 直连外接端点。三者末尾同一句：接事件 + 开 auto-attach。
   */
  private boot(conversationId?: string): Promise<void> {
    if (this.running) return Promise.resolve();
    if (this.bootPromise) return this.bootPromise;
    const gen = ++this.generation;
    this.bootPromise = this.doBoot(conversationId).then(
      () => { if (gen === this.generation) this.armIdleTimer(); },
      (err: unknown) => { void this.teardown(); throw err; },
    ).finally(() => { this.bootPromise = null; });
    return this.bootPromise;
  }

  private async doBoot(conversationId?: string): Promise<void> {
    const conn = this.connection(conversationId);
    // 上一代清理落定后再开新代（cr-1250）：idle 回收/失败 teardown 是异步
    // 清理，不等即「上代句柄未释放 × 本代 sweep 回收其目录」竞态（Windows EPERM）
    await this.teardownPromise;
    this.ownsBrowser = conn.mode !== 'endpoint';
    this.headful = conn.headful;
    // 登录态目录缺省持久（cr-1816）：launch 落 login-<agentId>/，跨会话 / 跨重启复用；
    // 按代一次性目录（p-<pid>-<n>）只在行 options 显式 ephemeral 时用（测试 / 不留痕迹）
    this.persistProfile = conn.mode !== 'endpoint' && !this.optionEphemeral;
    if (conn.mode === 'endpoint') {
      if (!conn.endpoint) {
        throw new Error('browser 连接模式 endpoint 需要浏览器 ws 地址——在 Agent 设置「行配置 → 浏览器行 → 外接浏览器地址」填写（取自该浏览器 /json/version 的 webSocketDebuggerUrl）');
      }
      // 外接浏览器：只拥有连接——在自己开的标签页上工作，teardown 走 detachExternalBrowser
      this.client = await CdpClient.connect(conn.endpoint, {
        connectTimeoutMs: Math.min(this.launchCfg.bootTimeoutMs, 10_000),
        commandTimeoutMs: this.timeoutMs,
      });
      this.launched = { child: null, webSocketDebuggerUrl: conn.endpoint };
    } else {
      // 每代浏览器一个专属 profile 目录（cr-1707 / ISSUE-47）：目录与生命周期
      // 所有者一一对应，别的壳持有什么都与本代无关——boot 开路不再清空共享
      // 目录。家目录（browser-profile/）下已无拥有者的遗留目录（硬退壳的
      // 孤儿浏览器 + profile）先行回收；持久登录目录（login-*）不在按代回收之列。
      const profileRoot = path.join(this.root(), 'browser-profile');
      fs.mkdirSync(profileRoot, { recursive: true });
      await sweepStaleProfiles(profileRoot, { logger: this.ctx.logger });
      fs.mkdirSync(this.screenshotDir(), { recursive: true });
      // 持久登录 profile：按 Agent 锚定（一 Agent 一壳 = 单拥有者），在役即复用
      //（硬退壳留下的同目录浏览器由此被本壳接管）；一次性 profile：按代专属目录
      this.profileHome = this.persistProfile
        ? loginProfileDir(profileRoot, this.agentId)
        : profileHomeDir(profileRoot, process.pid);
      this.launched = await launchBrowser({
        userDataDir: this.profileHome,
        executablePath: this.launchCfg.executablePath,
        headless: !conn.headful,
        bootTimeoutMs: this.launchCfg.bootTimeoutMs,
        reuse: this.persistProfile,
      });
      this.client = await CdpClient.connect(this.launched.webSocketDebuggerUrl, {
        connectTimeoutMs: Math.min(this.launchCfg.bootTimeoutMs, 10_000),
        commandTimeoutMs: this.timeoutMs,
      });
      this.browserPid = await browserPidOf(this.client);
    }
    this.wireEvents();
    // 新 page target 自动附着（弹窗 / 外接浏览器里用户新开的标签页）——waitForDebuggerOnStart
    // 关：页面照常起跑；waitingForDebugger 仍为真的 target 在 adoptPage 放行。
    // 窗口期（creating>0）：setAutoAttach 对既有 page 的会话先进 deferred——我们自己拉起的
    // 浏览器先把起始页收编为预备页（cr-2037，adoptStartupPage），其余由 flushDeferred 照旧附着
    this.creating++;
    try {
      await this.client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      if (this.launched.child) await this.adoptStartupPage(); // 复用在役浏览器（child=null）不收编
    } finally {
      this.creating--;
      if (this.creating === 0) this.flushDeferred();
    }
  }

  /**
   * 连接计划：use-time 软取 agents 服务（per-Agent 设置 settings.browser 覆盖行 options 基线）。
   * cr-1812：工作区层——settingsOf 第三参 = 发起本次拉起的会话键（W 层只在冷启动
   * 那一刻进链；运行中的一代不中途切换，见 browser-connection-modes §3.1 生效时机）。
   */
  private connection(conversationId?: string): ConnectionPlan {
    const agents = this.ctx.get('agents', false) as
      | { settingsOf(id: string, name: string, conversationId?: string): unknown }
      | undefined;
    const settings = this.agentId !== undefined ? agents?.settingsOf(this.agentId, BROWSER_SETTINGS_UNIT, conversationId) : undefined;
    const plan = resolveConnection(
      { mode: this.optionMode, cdpEndpoint: this.endpointOverride, headful: this.optionHeadful },
      settings,
      this.forcedHeadful,
    );

    if (plan.warning) this.ctx.logger.warn(plan.warning);
    return plan;
  }

  private emuOptions(): { userAgent?: string; locale: string; timezone: string; viewport?: { width: number; height: number } | null } {
    return {
      // 真实 UA（无覆盖时由 CDP 默认——headless new 模式 UA 自带 HeadlessChrome
      // 标记，显式覆盖去掉它是 stealth 基础项；浏览器自身 UA 经 evalExpr 取）
      userAgent: this.launchCfg.userAgent,
      locale: this.launchCfg.locale ?? 'zh-CN',
      timezone: this.launchCfg.timezone ?? 'Asia/Shanghai',
      // 有界面窗口不套仿真视口（cr-1954）：页面跟随窗口尺寸——login 交接窗里用户拉大
      // 缩小窗口，页面要跟着重排；缺省（无界面）仍按 DEFAULT_VIEWPORT 起，resize 可改
      ...(this.headful ? { viewport: null } : {}),
    };
  }

  /** ws 事件分发：页面会话事件按 sessionId 喂给对应页面；浏览器级事件处理 target 附着 / 销毁 */
  private wireEvents(): void {
    const client = this.client!;
    client.on('event', (ev: { method: string; params: Record<string, unknown>; sessionId?: string }) => {
      if (ev.sessionId) {
        const page = this.sessions.get(ev.sessionId);
        if (page) page.handleEvent(ev.method, ev.params);
        return;
      }
      switch (ev.method) {
        case 'Target.attachedToTarget': {
          const info = ev.params.targetInfo as CdpTargetInfo | undefined;
          const sessionId = String(ev.params.sessionId ?? '');
          if (!info || info.type !== 'page' || !sessionId) return;
          // cr-1954：恒先放行。Edge 对浏览器级 auto-attach 的新 target（window.open 弹窗尤甚）
          // 会扣住等 Runtime.runIfWaitingForDebugger——即便 setAutoAttach 传了 waitForDebuggerOnStart:false、
          // 事件也回报 waitingForDebugger:false。不放行 = 弹窗停在 about:blank、opener 的 window.open
          // 同步调用永不返回（同渲染进程整页冻结，click / eval 一起超时）。非等待态下本命令是 no-op
          void client.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
          if (this.pages.has(info.targetId) || this.pending.has(info.targetId) || this.adopting.has(info.targetId)) return;
          if (this.creating > 0) {
            this.deferred.push({ sessionId, info }); // 自建 target 的镜像会话：建完登记后再看
            return;
          }
          void this.adoptPage(sessionId, info).catch(() => undefined);
          return;
        }
        case 'Target.detachedFromTarget': {
          const page = ev.params.sessionId ? this.sessions.get(String(ev.params.sessionId)) : undefined;
          if (page) this.dropPage(page);
          return;
        }
        case 'Target.targetDestroyed': {
          const page = this.pages.get(String(ev.params.targetId ?? ''));
          if (page) this.dropPage(page);
          return;
        }
        default:
          return;
      }
    });
    client.on('close', () => {
      // 意外断线：世代推进 + 清状态（下次调用重新 boot——拒绝式收束）。
      // 只认自己这一代：reboot 的 teardown 先置 this.client = null、done 体再关旧 ws，
      // 而 reboot 的 boot 已把 this.client 换成新一代——close 事件迟到时不比对就会
      // 把刚起来的新一代 teardown 掉（cr-1954 实锤：background 后报「会话不可用」）
      if (this.client === client && this.launched) {
        this.generation++;
        void this.teardown();
      }
    });
  }

  private teardown(): Promise<void> {
    this.clearIdleTimer();
    // 关闭协议（cr-1738）：Browser.close → 等主进程退出 → 宽限内未退则核验
    // 身份后树杀。启动器 child 在 Windows 上是即退的（exitCode=0），killTree
    // 够不到真浏览器——认 browserPid 才等得到句柄释放、也才杀得到。
    // cr-1250：清理链记账（teardownPromise）——boot 开新代前 await 落定，
    // 防「上一代句柄未释放 × 本代 sweep 回收其目录」竞态（Windows EPERM）
    const client = this.client;
    const ownsBrowser = this.ownsBrowser;
    const persist = this.persistProfile;
    const child = this.launched?.child;
    const ours = [...this.pages.values()].filter((p) => this.createdTargets.has(p.targetId)).map((p) => p.targetId);
    this.client = null;
    this.pages.clear();
    this.sessions.clear();
    this.createdTargets.clear();
    this.spare = null;
    this.convTabs.clear();
    this.pending.clear();
    this.adopting.clear();
    this.deferred = [];
    this.lastElements.clear();
    this.isMacPlatform = undefined;
    this.loginHold = false;
    this.headful = false;
    this.launched = null;
    const profileHome = this.profileHome;
    this.profileHome = null;
    const browserPid = this.browserPid;
    this.browserPid = undefined;
    const done = (async () => {
      if (client && !client.closed) {
        if (ownsBrowser) {
          await closeBrowserSettled(client, { pid: browserPid, profileDir: profileHome ?? undefined, logger: this.ctx.logger });
        } else {
          // 外接：只收我们打开的标签页（含弹窗）+ 断连接——用户自己开的标签页不是我们的
          await detachExternalBrowser(client, ours);
        }
      }
      if (child) killTree(child);
      // 持久登录 profile 拥有进程不拥有数据：目录留给下一代（登录态所在）
      if (profileHome && !persist) await removeProfileSettled(profileHome, 5_000, this.ctx.logger);
    })();

    // 自吞错（调用方多为 fire-and-forget，不落 unhandled）；删除失败的残留
    // 目录由下次 boot 的 sweepStaleProfiles 回收
    this.teardownPromise = done.catch(() => undefined);
    return this.teardownPromise;
  }

  private shutdown(): void {
    this.generation++;
    void this.teardown();
  }

  /** 空闲回收（懒拉起：拉起时才 arm；收敛即清） */
  private armIdleTimer(): void {
    this.clearIdleTimer();
    if (this.idleMs <= 0 || this.loginHold || !this.running) return; // login 交接态：窗口是给用户登录的，不回收；无浏览器无可回收
    this.idleTimer = setTimeout(() => {
      this.ctx.logger.info('[browser] 空闲回收（%Cms）', this.idleMs);
      this.shutdown();
    }, this.idleMs);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /**
   * 互斥锁内执行动作（导航/快照原子性）。在途动作不算空闲：空闲计时从最后一个
   * 动作落定起算——此前在动作开始前 arm，动作耗时超过 idleMs 即被回收撕断在途
   * CDP 命令（cr-1916 实锤：满载下用例 200ms 回收撕断 open）
   */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    this.inflight++;
    this.clearIdleTimer();
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      if (--this.inflight === 0) this.armIdleTimer();
    }
  }

  // ── 页面管理（会话 → 标签页栈） ─────────────────────────────

  private pageOf(cid: string): CdpPage | undefined {
    const stack = this.convTabs.get(cid);
    const targetId = stack?.[stack.length - 1];
    return targetId ? this.pages.get(targetId) : undefined;
  }

  private async ensurePage(cid: string): Promise<CdpPage> {
    return this.pageOf(cid) ?? this.openPage(cid);
  }

  /** 会话新开标签页并登记为活动页：优先消费预备页（收编的起始页，cr-2037），没有才 createTarget 自建（about:blank） */
  private async openPage(cid: string): Promise<CdpPage> {
    const client = this.client;
    if (!client || client.closed) throw new Error('browser 会话不可用（启动失败）');
    const spare = this.spare;
    this.spare = null; // 一次性（页面销毁由 dropPage 清）
    if (spare) {
      this.selectPage(cid, spare);
      return spare;
    }
    this.creating++;
    try {
      const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      this.pending.add(targetId);
      try {
        const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
        const page = await CdpPage.attach(client, sessionId, targetId, this.emuOptions());
        this.register(page, true);
        this.selectPage(cid, page);
        return page;
      } finally {
        this.pending.delete(targetId);
      }
    } finally {
      this.creating--;
      if (this.creating === 0) this.flushDeferred();
    }
  }

  /** 附着既有 page target（弹窗跟随的 auto-attach 会话 / tabs select 的用户标签页） */
  private async adoptPage(sessionId: string, info: CdpTargetInfo): Promise<void> {
    const client = this.client;
    if (!client || client.closed || this.pages.has(info.targetId)) return;
    this.adopting.add(info.targetId);
    try {
      // 恒放行（cr-1954，见 wireEvents）：事件回报的 waitingForDebugger 不可信，非等待态下是 no-op
      await client.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
      // 弹窗按本服务视口策略附着（与自建页一致）；用户已开的标签页不覆盖视口（tabs select 路径）
      const ours = info.openerId !== undefined && this.createdTargets.has(info.openerId);
      const page = await CdpPage.attach(client, sessionId, info.targetId, ours ? this.emuOptions() : { ...this.emuOptions(), viewport: null });
      this.register(page, ours);
      // attach 窗口期的事件未被路由（注册在其后）：url 以当帧 location 为准——事件快照常是
      // 弹窗的初始 about:blank / 空串，而 background 的恢复清单与跨源检查点都读它
      if (info.url) page.url = info.url;
      await page.where().catch(() => undefined);
      if (ours) {
        // 弹窗跟随：打开者是某会话的活动页 → 该会话切到新页
        for (const [cid, stack] of this.convTabs) {
          if (stack[stack.length - 1] === info.openerId) {
            this.selectPage(cid, page);
            this.ctx.logger.info(`[browser] 跟随新标签页：${page.url.slice(0, 80)}`);
            break;
          }
        }
      }
    } finally {
      this.adopting.delete(info.targetId);
    }
  }

  private flushDeferred(): void {
    const list = this.deferred.splice(0);
    for (const { sessionId, info } of list) {
      if (this.pages.has(info.targetId) || this.pending.has(info.targetId)) continue;
      void this.adoptPage(sessionId, info).catch(() => undefined);
    }
  }

  /**
   * 收编起始页（cr-2037）：launch 拉起的浏览器自带一个 about:blank 起始页——不是工作页，
   * 但白挂一个页签 + 渲染进程（有界面 login 窗口里就是那个多出来的空白页签）。从延后的
   * auto-attach 会话里认出它（page / about:blank / 无 opener），按自建页同款视口附着、登记
   * 为我方页与预备页。附着失败 = 良定义降级（本代照旧自建，起始页留着）：它是省资源的
   * 优化，不该把 boot 拖失败。复用在役浏览器（reuse——child 为 null）不收编：页签归上一代 / 用户
   */
  private async adoptStartupPage(): Promise<void> {
    const i = this.deferred.findIndex(({ info }) => info.type === 'page' && info.url === 'about:blank' && info.openerId === undefined);
    if (i < 0) return;
    const [{ sessionId, info }] = this.deferred.splice(i, 1);
    const page = await CdpPage.attach(this.client!, sessionId, info.targetId, this.emuOptions()).catch((err: unknown) => {
      this.ctx.logger.warn(`[browser] 起始页收编失败，本代照旧自建标签页: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    if (!page) return;
    this.register(page, true);
    this.spare = page;
  }

  private register(page: CdpPage, ours: boolean): void {
    this.pages.set(page.targetId, page);
    this.sessions.set(page.sessionId, page);
    if (ours) this.createdTargets.add(page.targetId);
  }

  /** 切换会话活动页（栈内已有则提到栈顶） */
  private selectPage(cid: string, page: CdpPage): void {
    const stack = (this.convTabs.get(cid) ?? []).filter((t) => t !== page.targetId);
    stack.push(page.targetId);
    this.convTabs.set(cid, stack);
    this.lastElements.delete(cid);
  }

  private dropPage(page: CdpPage): void {
    this.pages.delete(page.targetId);
    this.sessions.delete(page.sessionId);
    this.createdTargets.delete(page.targetId);
    if (this.spare === page) this.spare = null;
    for (const [cid, stack] of this.convTabs) {
      const i = stack.indexOf(page.targetId);
      if (i >= 0) {
        stack.splice(i, 1);
        this.lastElements.delete(cid);
      }
    }
  }

  /** tabs select：附着第 n 个标签页为会话活动页（不覆盖视口——那是用户的窗口） */
  private async attachExisting(info: CdpTargetInfo): Promise<CdpPage> {
    const client = this.client;
    if (!client || client.closed) throw new Error('browser 会话不可用（启动失败）');
    this.creating++;
    try {
      const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId: info.targetId, flatten: true });
      const page = await CdpPage.attach(client, sessionId, info.targetId, { ...this.emuOptions(), viewport: null });
      if (info.url) page.url = info.url;
      this.register(page, false);
      return page;
    } finally {
      this.creating--;
      if (this.creating === 0) this.flushDeferred();
    }
  }

  // ── 动作执行 ──────────────────────────────────────────────

  /**
   * 执行单动作（LLM 工具面入口）。未知动作抛错（schema enum 已拦，
   * 双保险）。诊断动作（logs/response_body）不需 boot 页面（缓冲随
   * 会话存活）——但缓冲在 page 里，未 boot 时如实报未启动。
   * 页面按会话隔离（conversationId 缺省 '_'）：同一 Agent 的多个会话各有活动页。
   */
  async run(action: string, args: Record<string, unknown> = {}, conversationId?: string): Promise<BrowserActionOutput> {
    const cid = conversationId ?? '_';
    // close 短路径：不拉起、不建页（幂等回收语义）；运行中经锁收尾——等在途动作落定
    if (action === 'close') {
      if (this.running) await this.exclusive(async () => this.shutdown());
      return { ok: true, output: { closed: true } };
    }
    if (action === 'open' && !(typeof args.url === 'string' && args.url.trim())) throw new Error('open 需要 url（目标地址）');
    // open / login 的地址归一先于 boot：协议不被支持时不必为此拉起浏览器
    //（login 可省略 url——沿用当前页，cr-1954；空白串不归一，否则 'https://' 空主机落 DNS 错误页）
    if ((action === 'open' || action === 'login') && typeof args.url === 'string' && args.url.trim()) {
      args = { ...args, url: resolveOpenUrl(args.url) };
    }
    // login / background：换窗口形态要重拉浏览器——在锁外做（teardown → boot 是秒级，且 login 的「等用户」
    // 不是工具调用内的事：login 返回即交接，Agent 结束回合告诉用户）
    if (action === 'login' || action === 'background') return this.switchWindow(action, args, cid);
    try {
      await this.boot(cid);
    } catch (err: unknown) {
      throw new Error(`浏览器启动失败（下次调用将重试）: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.lastCid = cid;
    // wait 的等待段不占互斥锁：交接等登录可达数分钟，多会话并行时别的会话不该被
    // 卡住（页面按会话隔离，本会话的 ReAct 循环串行——同一页不会并发动作）
    if (action === 'wait') {
      const page = await this.exclusive(() => this.ensurePage(cid));
      return this.runWait(page, args);
    }
    return this.exclusive(async () => {
      const page = await this.ensurePage(cid);
      return this.runUnlocked(page, cid, action, args);
    });
  }

  /**
   * login / background（cr-1816）：换窗口形态。
   *   · login：以有界面重拉（登录态目录不变——login-<agentId>/），按快照恢复各会话页面、发起会话
   *     导航到 url（省略 = 沿用当前页，cr-1954），置交接态（挂起空闲回收）；返回后 Agent 告诉用户
   *     「窗口已开，登录后告诉我」并结束回合。本代已是有界面时不重拉（cr-1954：重拉 = 整窗重开、
   *     页面状态全丢，用户看到的是重新加载后的站点首页）——原窗原页切到前台，仅按需导航
   *   · background：确认 cookie 落盘（Chrome 写盘有延迟——Network.getAllCookies 触发 flush 后再等一拍），
   *     以无界面重拉，恢复各会话活动页的 URL
   * endpoint 模式下两者都无意义（浏览器由用户保持打开）→ 如实报错。
   */
  private async switchWindow(action: 'login' | 'background', args: Record<string, unknown>, cid: string): Promise<BrowserActionOutput> {
    const conn = this.connection(cid);
    if (conn.mode === 'endpoint') {
      throw new Error(`外接浏览器（endpoint）模式下 browser ${action} 无意义——浏览器由你保持打开，登录态与窗口形态归你管理`);
    }
    if (action === 'login') {
      // url 省略 = 沿用当前页（有页面可沿用即可，不必让 Agent 复述地址）
      const url = typeof args.url === 'string' && args.url.trim() ? args.url : '';
      const current = this.pages.get(this.convTabs.get(cid)?.at(-1) ?? '')?.url ?? '';
      const hasCurrent = Boolean(current) && current !== 'about:blank';
      if (!url && !hasCurrent) throw new Error('login 需要 url（要让用户登录的站点地址）——当前会话尚无页面可沿用');
      if (this.headful && this.running) {
        this.loginHold = true;
        this.armIdleTimer(); // 交接态：arm 即「挂起」（armIdleTimer 内判 loginHold）
        return this.exclusive(async () => {
          const page = await this.ensurePage(cid);
          if (url) await page.navigate(url, this.timeoutMs, 0); // 省略 = 原页原样（不重新加载）
          await this.activate(page);
          const now = await page.where();
          return { ok: true, output: { shown: true, url: now.url, title: now.title, hint: LOGIN_HINT } };
        });
      }
      const restore = this.snapshotRestore();
      await this.reboot({ headful: true }, cid);
      this.loginHold = true;
      this.armIdleTimer();
      return this.exclusive(async () => {
        const { page } = await this.restorePages(restore, cid, url);
        await this.activate(page);
        const now = await page.where();
        return { ok: true, output: { shown: true, url: now.url, title: now.title, hint: LOGIN_HINT } };
      });
    }
    // background：落盘确认 → 无界面重拉 → 恢复各会话页面
    await this.flushCookies();
    const restore = this.snapshotRestore();
    this.loginHold = false;
    await this.reboot({ headful: false }, cid);
    return this.exclusive(async () => {
      const { restored } = await this.restorePages(restore, cid, '');
      return { ok: true, output: { background: true, restored, hint: '已回后台；登录态在 login-<agentId>/ profile 里，下次启动直接复用' } };
    });
  }

  /** 各会话活动页快照（重拉前取——teardown 清页栈；login / background 重拉后按 URL 恢复） */
  private snapshotRestore(): Array<{ cid: string; url: string }> {
    return [...this.convTabs.entries()]
      .map(([c, stack]) => ({ cid: c, url: this.pages.get(stack[stack.length - 1] ?? '')?.url ?? '' }))
      .filter((x) => x.url && x.url !== 'about:blank');
  }

  /**
   * 重拉后按快照恢复各会话页面；发起会话 cid 带 target（login 显式给了 url）时改导航到它。
   * 返回 cid 的活动页与各会话落定 URL（background 回显）。
   */
  private async restorePages(restore: Array<{ cid: string; url: string }>, cid: string, target: string): Promise<{ page: CdpPage; restored: Array<{ conversation: string; url: string }> }> {
    const restored: Array<{ conversation: string; url: string }> = [];
    for (const r of restore) {
      const page = await this.ensurePage(r.cid);
      await page.navigate(r.cid === cid && target ? target : r.url, this.timeoutMs, 0).catch(() => undefined);
      restored.push({ conversation: r.cid, url: page.url });
    }
    const page = await this.ensurePage(cid);
    if (target && !restore.some((r) => r.cid === cid)) await page.navigate(target, this.timeoutMs, 0);
    return { page, restored };
  }

  /** 把页面切到其窗口前台（有界面交接：用户看到的就是会话活动页） */
  private async activate(page: CdpPage): Promise<void> {
    await this.client?.send('Target.activateTarget', { targetId: page.targetId }).catch(() => undefined);
  }

  /** 以指定窗口形态重拉浏览器（登录态目录不变；会话页栈清空，由调用方恢复 URL）。cid 同冷启动进 W 层（cr-1812） */
  private async reboot(options: { headful: boolean }, cid: string): Promise<void> {
    await this.teardown();
    this.forcedHeadful = options.headful;
    try {
      await this.boot(cid);
    } finally {
      this.forcedHeadful = undefined;
    }
  }

  /** cookie 落盘确认：读一次 getAllCookies 触发 Chrome flush，再等一拍（写盘是批量延迟的） */
  private async flushCookies(): Promise<void> {
    if (!this.client || this.client.closed) return;
    await this.client.send('Network.getAllCookies', {}, undefined, 5_000).catch(() => undefined);
    await sleep(1500);
  }

  /** wait：纯计时，或条件轮询（Node 侧——不受单命令超时约束；等待期间挂起空闲回收） */
  private async runWait(page: CdpPage, args: Record<string, unknown>): Promise<BrowserActionOutput> {
    const text = typeof args.text === 'string' ? args.text : '';
    const selector = typeof args.selector === 'string' ? args.selector : '';
    const conditional = Boolean(text || selector);
    const msRaw = Number(args.ms);
    const ms = Math.min(Number.isFinite(msRaw) ? msRaw : (conditional ? WAIT_DEFAULT_COND_MS : 1000), WAIT_MAX_MS);
    if (!conditional) {
      await sleep(ms);
      return { ok: true, output: { waited: ms } };
    }
    this.clearIdleTimer();
    const start = Date.now();
    try {
      const expr = text
        ? `!!(document.body && document.body.innerText.includes(${JSON.stringify(text)}))`
        : `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`;
      let found = false;
      while (Date.now() - start < ms) {
        if ((await page.evalExpr(expr)).value === true) { found = true; break; }
        await sleep(250);
      }
      return { ok: true, output: { found, ...(text ? { text } : { selector }), waitedMs: Date.now() - start } };
    } finally {
      this.armIdleTimer();
    }
  }

  /** 页面实际视口（附着用户标签页时不一定 1280×720） */
  private async viewportOf(page: CdpPage): Promise<{ width: number; height: number }> {
    const { value } = await page.evalExpr('[innerWidth, innerHeight]');
    const [w, h] = Array.isArray(value) ? value as number[] : [];
    return Number.isFinite(w) && Number.isFinite(h) && w! > 0 && h! > 0 ? { width: w!, height: h! } : DEFAULT_VIEWPORT;
  }

  /** 取当前索引（存为会话的当帧索引） */
  private async indexElements(page: CdpPage, cid: string, all: boolean): Promise<{ refs: RefElement[]; marker: number; cap: number }> {
    const snap = await page.snapshot();
    const refs = extractElements(snap, await this.viewportOf(page), { all });
    this.lastElements.set(cid, refs);
    return { refs, marker: page.marker, cap: elementsCap(all) };
  }

  private elementsOutput(refs: RefElement[], marker: number, cap: number, coords: boolean): Record<string, unknown> {
    return {
      count: refs.length, elements: serializeElements(refs, { coords }), marker,
      ...(refs.length >= cap ? { truncated: true } : {}),
    };
  }

  /** 变更类动作可选带回新索引（withElements——省一次 elements 往返；cdp-plan §5，token 成本由调用方决定） */
  private async followElements(page: CdpPage, cid: string): Promise<Record<string, unknown>> {
    const { refs, marker, cap } = await this.indexElements(page, cid, false);
    return this.elementsOutput(refs, marker, cap, false);
  }

  private async isMac(page: CdpPage): Promise<boolean> {
    if (this.isMacPlatform === undefined) {
      const { value } = await page.evalExpr('/Mac|iPhone|iPad/.test(navigator.platform)');
      this.isMacPlatform = value === true;
    }
    return this.isMacPlatform;
  }

  /** 可达性判定：不可见 / 禁用 / 被遮挡即拒（force 跳过禁用与遮挡）——不再假成功 */
  private assertReachable(m: ElementLocate, desc: string, args: Record<string, unknown>): void {
    if (!m.visible) throw new Error(`目标不可见（display:none / visibility:hidden / 零尺寸）: ${desc}`);
    if (m.disabled && args.force !== true) throw new Error(`目标已禁用（disabled）: ${desc}`);
    if (!m.hit && args.force !== true) {
      throw new Error(
        `目标被遮挡（坐标点上是最顶层元素 ${m.top ?? '?'}）: ${desc}` +
        (m.clone ? '——目标在表格固定列的克隆里，真身在主表（已被滚入视口失败时试 selector 定位主表列）' : '——先关闭遮挡层，或换可见目标') +
        '；force:true 可按坐标强点',
      );
    }
  }

  /**
   * 点击目标解析（click / hover / type 共用）：
   *   · ref：当帧重解析——按 backendNodeId 滚入视口并取视口 rect（节点已脱离即
   *     失稳报错），无 backendNodeId 时退化为索引坐标；
   *   · selector / text：页内定位器（文本精确匹配优先，exact=false 子串也命中），
   *     离屏先 scrollIntoView 再取 rect。
   * 三路都过可达性判定。
   */
  private async resolveTarget(page: CdpPage, cid: string, args: Record<string, unknown>, textTarget = true): Promise<{ x: number; y: number; desc: string }> {
    const ref = Number(args.ref);
    if (Number.isInteger(ref) && ref > 0) {
      const refs = this.lastElements.get(cid);
      if (!refs || ref > refs.length) throw new Error(`ref ${ref} 不在当前索引（elements 重取后再试）`);
      const stored = refs[ref - 1]!;
      const desc = `ref ${ref} <${stored.tag}>`;
      if (stored.backendNodeId === undefined) return { x: stored.x, y: stored.y, desc };
      const path = await page.pathOfBackend(stored.backendNodeId);
      const loc = await page.locate({ selector: path });
      if (!loc.ok) throw new Error(`ref ${ref} 已失稳（节点仍在但不可定位）——elements 重取后再试`);
      const m = loc.matches[0]!;
      this.assertReachable(m, desc, args);
      return { x: m.cx, y: m.cy, desc };
    }
    const selector = typeof args.selector === 'string' ? args.selector : '';
    // type 的 text 是要输入的文本——不能兼作定位文本
    const text = textTarget && typeof args.text === 'string' ? args.text : '';
    if (!selector && !text) throw new Error(textTarget ? '需要 ref（elements 索引）、selector 或 text 之一' : '需要 ref（elements 索引）或 selector 之一');
    const desc = selector ? `selector ${selector}` : `text "${text}"`;
    let loc = await page.locate(selector ? { selector } : { text, exact: args.exact === true });
    if (!loc.ok) throw new Error(this.locateError(loc.reason, selector, text, args.exact === true));
    let m = loc.matches[0]!;
    // 离屏、或被遮挡：先滚到视口中央再重判（横向滚动容器 / 固定列克隆——克隆在视口、真身在
    // 右侧滚动区外是 element-plus 常态；scrollIntoView inline:center 让容器横向滚到位）
    if (!m.inView || (!m.hit && args.force !== true)) {
      m = await this.relocateCentered(page, m.path, desc);
    }
    if (!m.hit && args.force !== true && m.clone) {
      // 克隆本身被主表盖住（z 序在主表之下）：找主表里的真身（同文本、非克隆）
      const real = await page.locate({ text, exact: args.exact === true, limit: 20 });
      const main = real.ok ? real.matches.find((x) => x.text === m.text && !x.clone) : undefined;
      if (main) {
        m = main.inView ? main : await this.relocateCentered(page, main.path, desc);
      }
    }
    this.assertReachable(m, desc, args);
    return { x: m.cx, y: m.cy, desc };
  }

  /** 把目标滚到视口中央（block/inline center——横向滚动容器也滚到位）并重取几何 */
  private async relocateCentered(page: CdpPage, path: string, desc: string): Promise<ElementLocate> {
    await page.evalExpr(`(() => { const e = document.querySelector(${JSON.stringify(path)}); if (e) e.scrollIntoView({ block: 'center', inline: 'center' }); })()`);
    const again = await page.locate({ selector: path });
    if (!again.ok) throw new Error(`目标滚动后失稳: ${desc}——重试`);
    return again.matches[0]!;
  }

  private locateError(reason: string, selector: string, text: string, exact: boolean): string {
    if (reason === 'invalid-selector') return `selector 不合法: ${selector}`;
    if (reason === 'not-found') {
      return selector
        ? `selector 无匹配: ${selector}`
        : `页面中没有文本 "${text}"${exact ? '（exact:true 只认精确匹配；省略 exact 可子串匹配）' : ''}`;
    }
    return `定位失败: ${reason}`;
  }

  private async runUnlocked(page: CdpPage, cid: string, action: string, args: Record<string, unknown>): Promise<BrowserActionOutput> {
    const str = (k: string, d = ''): string => (typeof args[k] === 'string' ? args[k] as string : d);
    const num = (k: string, d: number): number => {
      const v = Number(args[k]);
      return Number.isFinite(v) ? v : d;
    };
    const withElements = args.withElements === true;
    switch (action) {
      case 'open': {
        // 地址归一已在 run() 入口完成（resolveOpenUrl——risk 自评同源）
        const url = str('url');
        const markerBefore = page.marker;
        const nav = await page.navigate(url, this.timeoutMs, num('waitMs', 0));
        const errors = page.errorOverview(markerBefore);
        // 导航后旧元素索引全数失效（新页面新 DOM）——清空防误点击
        this.lastElements.delete(cid);
        // 正文摘要（cdp-plan §5：open 带 error 概览 + 摘要——多数浏览动作到 open 即可收束）。
        // 摘要是附加项：快照失败（页面已关 / 导航中）不让已成功的导航报错
        let excerpt = '';
        try {
          excerpt = extractText(await page.snapshot(), 200).text.replace(/\n/g, ' ');
        } catch { /* 无摘要不算失败 */ }
        return { ok: true, output: { url: nav.url, title: nav.title, ...errors, ...(excerpt ? { excerpt } : {}), marker: page.marker } };
      }
      case 'read': {
        const maxLen = Math.min(num('maxLen', 8000), 20_000);
        const offset = Math.max(0, Math.floor(num('offset', 0)));
        const { text, title, total, nextOffset } = extractText(await page.snapshot(), maxLen, offset);
        return { ok: true, output: { url: page.url, title, text, length: text.length, total, ...(nextOffset !== undefined ? { nextOffset } : {}) } };
      }
      case 'elements': {
        const { refs, marker, cap } = await this.indexElements(page, cid, args.all === true);
        return { ok: true, output: this.elementsOutput(refs, marker, cap, args.coords === true) };
      }
      case 'query': {
        const selector = str('selector');
        const text = str('text');
        if (!selector && !text) throw new Error('query 需要 selector 或 text 之一');
        const loc = await page.locate({
          ...(selector ? { selector } : { text, exact: args.exact === true }),
          limit: Math.min(num('limit', 10), 50),
        });
        if (!loc.ok) throw new Error(this.locateError(loc.reason, selector, text, args.exact === true));
        return {
          ok: true,
          output: {
            total: loc.total,
            matches: loc.matches.map((m) => ({
              tag: m.tag, text: m.text, rect: m.rect, inView: m.inView, visible: m.visible,
              ...(m.disabled ? { disabled: true } : {}),
              ...(m.visible && !m.hit ? { covered: m.top } : {}),
              ...(m.clone ? { clone: true } : {}),
            })),
          },
        };
      }
      case 'click': {
        const target = await this.resolveTarget(page, cid, args);
        await page.click(target.x, target.y);
        await sleep(300);
        const now = await page.where();
        return { ok: true, output: { clicked: target.desc, url: now.url, title: now.title, ...(withElements ? await this.followElements(page, cid) : {}) } };
      }
      case 'hover': {
        const target = await this.resolveTarget(page, cid, args);
        await page.hover(target.x, target.y);
        return { ok: true, output: { hovered: target.desc } };
      }
      case 'type': {
        const target = await this.resolveTarget(page, cid, args, false);
        await page.click(target.x, target.y);
        let replaced = false;
        if (args.append !== true) {
          // 全选后插入 = 替换（受控输入也认：trusted 键盘事件 + insertText）；Mac 的全选是 Meta+A
          await page.press((await this.isMac(page)) ? 'Meta+a' : 'Control+a');
          replaced = true;
        }
        await page.insertText(str('text'));
        return { ok: true, output: { typed: str('text').slice(0, 80), target: target.desc, replaced, ...(withElements ? await this.followElements(page, cid) : {}) } };
      }
      case 'press': {
        const key = str('key', 'Enter');
        await page.press(key);
        return { ok: true, output: { pressed: key, ...(withElements ? await this.followElements(page, cid) : {}) } };
      }
      case 'scroll': {
        const direction = str('direction', 'down') === 'up' ? 'up' : 'down';
        const amount = Math.min(num('amount', 600), 5000);
        const before = Number((await page.evalExpr('window.scrollY')).value ?? 0);
        await page.scroll(direction, amount, await this.viewportOf(page));
        await sleep(150);
        const [{ value: y }, { value: h }] = await Promise.all([
          page.evalExpr('window.scrollY'), page.evalExpr('document.body.scrollHeight'),
        ]);
        const after = Number(y ?? 0);
        const moved = after !== before;
        return {
          ok: true,
          output: {
            direction, amount, scrollY: after, pageHeight: Number(h ?? 0), scrolled: moved,
            ...(!moved ? { note: direction === 'down' ? '页面未滚动——已在页底，或鼠标下无可滚动区域' : '页面未滚动——已在页顶' } : {}),
            ...(withElements ? await this.followElements(page, cid) : {}),
          },
        };
      }
      case 'resize': {
        // 只改自建标签页的视口（attach 时即按仿真视口起）；tabs select 附着的用户标签页
        // 不动——那是用户窗口的渲染（attach 传 viewport:null 的同一裁决，cr-1831）
        if (!this.createdTargets.has(page.targetId)) {
          throw new Error('resize 只对 browser 自建的标签页生效（tabs select 附着的用户标签页不改视口）——用 open 新开标签页再 resize');
        }
        const mobile = args.mobile === true;
        // 有界面窗口的缺省 = 页面跟随窗口尺寸（cr-1954）：不带参数即回到该态，而非 1280×720 仿真
        if (this.headful && args.width === undefined && args.height === undefined) {
          await page.clearViewport();
          this.lastElements.delete(cid);
          await sleep(150);
          const vp = await this.viewportOf(page);
          return {
            ok: true,
            output: { width: vp.width, height: vp.height, mobile, innerWidth: vp.width, innerHeight: vp.height, followsWindow: true, ...(withElements ? await this.followElements(page, cid) : {}) },
          };
        }
        const px = (k: string, d: number): number => Math.min(RESIZE_MAX_PX, Math.max(1, Math.floor(num(k, d))));
        const width = px('width', DEFAULT_VIEWPORT.width);
        const height = px('height', DEFAULT_VIEWPORT.height);
        await page.setViewport({ width, height }, mobile);
        // 视口变了，旧索引坐标全数失效
        this.lastElements.delete(cid);
        await sleep(150);
        const vp = await this.viewportOf(page);
        return {
          ok: true,
          output: { width, height, mobile, innerWidth: vp.width, innerHeight: vp.height, ...(withElements ? await this.followElements(page, cid) : {}) },
        };
      }
      case 'wait':
        return this.runWait(page, args); // run() 已把 wait 分流到锁外（等待段不占互斥锁）
      case 'screenshot': {
        const name = str('name') || `shot_${Date.now().toString(36)}.png`;
        const safe = name.replace(/[^\w.-]/g, '_');
        const fullPage = args.fullPage === true;
        // 标注层：当前索引里视口内的条目画 ref 编号框（桥接「人看到的」与「Agent 能点的」）；整页截图不标
        const refs = args.annotate === true && !fullPage ? (this.lastElements.get(cid) ?? []).filter((r) => r.inView) : [];
        if (refs.length) await page.annotate(refs.map((r) => ({ ref: r.ref, x: r.x, y: r.y, w: r.w, h: r.h })));
        let data: string;
        try {
          data = await page.screenshot(fullPage);
        } finally {
          if (refs.length) await page.unannotate().catch(() => undefined);
        }
        const dir = this.screenshotDir();
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, safe.endsWith('.png') ? safe : safe + '.png');
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return {
          ok: true,
          output: {
            file, relPath: 'screenshots/' + path.basename(file),
            ...(args.annotate === true ? { annotated: refs.length, ...(!refs.length ? { hint: '无索引可标注——先 elements 取当前索引' } : {}) } : {}),
          },
        };
      }
      case 'logs': {
        const since = num('since', 0);
        const kind = str('kind', 'all');
        const level = str('level', '');
        const out: Record<string, unknown> = { marker: page.marker };
        if (kind === 'all' || kind === 'console') {
          const entries = page.consoleEntries(since, (level || undefined) as never);
          out.console = entries.map((e) => ({ seq: e.seq, level: e.level, kind: e.kind, text: e.text.slice(0, 400) }));
        }
        if (kind === 'all' || kind === 'network') {
          // requestId 必带（cr-1813：此前缺它，response_body 无从调用）；type 供筛 XHR/Fetch
          out.network = page.netEntries(since).map((e) => ({
            seq: e.seq, requestId: e.requestId, type: e.resourceType, method: e.method, url: e.url.slice(0, 200), status: e.status,
            state: e.state, ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          }));
        }
        if (kind === 'error') {
          const errs = page.consoleEntries(since, 'error');
          const failed = page.netEntries(since).filter((e) => e.state === 'failed');
          out.console = errs.map((e) => ({ seq: e.seq, level: e.level, text: e.text.slice(0, 400) }));
          out.network = failed.map((e) => ({ seq: e.seq, requestId: e.requestId, url: e.url.slice(0, 200), error: e.errorText }));
        }
        return { ok: true, output: out };
      }
      case 'response_body': {
        const body = await page.responseBody(str('requestId'), Math.min(num('maxLen', 4000), 20_000));
        return { ok: true, output: { ...body } };
      }
      case 'tabs': {
        // Target.getTargets 形状单源（ac-cdp-core 协议词汇——防零锁定的内联镜像走散）
        const targets = await this.client!.send<{ targetInfos: CdpTargetInfo[] }>('Target.getTargets');
        // 排序确定化（getTargets 的返回序不稳定——select:n / closeTab:n 两次调用间须可复现）；
        // 浏览器内部页（edge://newtab 等）不是工作页面，不列
        const pages = targets.targetInfos
          .filter((t) => t.type === 'page' && !/^(?:edge|chrome|chrome-extension|devtools):/i.test(t.url))
          .sort((a, b) => a.targetId.localeCompare(b.targetId));
        if (args.select !== undefined) {
          const idx = Math.floor(Number(args.select));
          const t = pages.at(idx);
          if (!t) throw new Error(`没有第 ${idx} 个标签页（共 ${pages.length} 个）`);
          const target = this.pages.get(t.targetId) ?? await this.attachExisting(t);
          this.selectPage(cid, target);
          return { ok: true, output: { selected: idx, url: target.url, title: t.title.slice(0, 80) } };
        }
        if (args.closeTab !== undefined) {
          const idx = Math.floor(Number(args.closeTab));
          const t = pages.at(idx);
          if (!t) throw new Error(`没有第 ${idx} 个标签页（共 ${pages.length} 个）`);
          await this.client!.send('Target.closeTarget', { targetId: t.targetId });
          return { ok: true, output: { closedTab: idx } };
        }
        const stack = this.convTabs.get(cid);
        const active = stack?.[stack.length - 1];
        return {
          ok: true,
          output: {
            tabs: pages.map((t, i) => ({
              index: i, id: t.targetId.slice(0, 8), title: t.title.slice(0, 80), url: t.url.slice(0, 120),
              active: t.targetId === active, attached: this.pages.has(t.targetId),
            })),
          },
        };
      }
      case 'back':
      case 'forward': {
        const r = await page.goHistory(action === 'back' ? -1 : 1, Math.min(this.timeoutMs, 10_000));
        this.lastElements.delete(cid);
        return { ok: true, output: { ...r, ...(withElements ? await this.followElements(page, cid) : {}) } };
      }
      case 'reload': {
        const r = await page.reload(this.timeoutMs);
        this.lastElements.delete(cid);
        return { ok: true, output: { ...r, ...(withElements ? await this.followElements(page, cid) : {}) } };
      }
      case 'eval': {
        // 结果保留 JSON 类型（数字/布尔/对象直出，不再字符串化——2026-10-09
        // 复盘：双重 stringify 迫使消费方手工 Number() 解包）。function/Promise
        // 误用在 evalExpr 层报可读错误（RemoteObject type/subtype 信号）；
        // awaitPromise 缺省开（cr-1813）——async IIFE 结果不再静默成 {}
        let r: { value: unknown };
        try {
          r = await page.evalExpr(str('js'), true);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          if (/Runtime\.evaluate/.test(message) && /超时/.test(message)) {
            throw new Error(`${message}——表达式返回的 Promise 未在超时内 resolve（或页面忙）；确认 async IIFE 内部会结束`);
          }
          throw err;
        }
        return { ok: true, output: { result: r.value } };
      }
      default:
        throw new Error(`unknown action: ${action}`);
    }
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 浏览器会话（ac-browser 提供）：动作执行 + dispose 树杀 Chrome */
    browser: BrowserService;
  }
}
