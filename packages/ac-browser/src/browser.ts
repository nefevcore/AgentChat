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
// cr-1798 2026-12-17 连接模式（docs/design/platform/browser-connection-modes.md）
// ——登录态绕不过去的根因是「每代全新 profile + 关闭即删」，按连接所有权分三态：
//   · launch（缺省）：一次性 profile，全拥有（关进程 + 删目录）
//   · profile：持久登录 profile（browser-profile/login-<agentId>，缺省有界面）
//     ——拥有进程、不拥有数据：在役即复用，teardown 不删目录
//   · endpoint：外接浏览器 ws 端点——只拥有连接与自己开的标签页，
//     teardown 不 Browser.close、不杀进程
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Service, type Context } from '@agentchat/cordis';
import {
  CdpClient, CdpPage, killTree, launchBrowser, loginProfileDir, profileHomeDir, removeProfileSettled, sweepStaleProfiles,
  browserPidOf, closeBrowserSettled, detachExternalBrowser,
  extractElements, extractText, serializeElements,
  type LaunchedBrowser, type CdpTargetInfo,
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
  /** 有界面（缺省 headless；profile 模式缺省 headful——人要能在窗口里登录） */
  headful?: boolean;

  /** UA / locale / timezone 覆盖（缺省真实 UA 探测） */
  userAgent?: string;
  locale?: string;
  timezone?: string;
}

/** 单动作结果（序列化前的内部形；LLM 面截断纪律见 index.ts） */
interface BrowserActionOutput {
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
  if (scheme) throw new Error(`browser open 不支持 ${scheme[1].toLowerCase()}: 协议（仅 http/https/file）`);
  return 'https://' + url;
}

/** 连接计划（每次 boot 现算：设置改动在下次拉起时生效） */
export interface ConnectionPlan {
  mode: BrowserConnectionMode;
  /** endpoint 模式的浏览器级 ws 地址（其余模式为空串） */
  endpoint: string;
  /** 有界面：profile 缺省 true（人要能在窗口里登录），其余缺省 false；显式 headful 选项恒优先 */
  headful: boolean;
  /** 设置值非法的告警（调用方落日志；fail-soft 回落基线） */
  warning?: string;
}

function recordOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

/**
 * 连接计划解析（纯函数——单测直测）：per-Agent 设置 settings.browser.{mode,endpoint}
 * 覆盖行 options 基线（显式 mode > 注入端点即 endpoint > 缺省 launch）。
 */
export function resolveConnection(
  options: Pick<BrowserRowOptions, 'mode' | 'cdpEndpoint' | 'headful'>,
  settings: unknown,
): ConnectionPlan {
  const s = recordOf(settings);
  const fallback = options.mode ?? (options.cdpEndpoint ? 'endpoint' : DEFAULT_CONNECTION_MODE);
  let warning: string | undefined;
  let mode = fallback;
  if (s.mode !== undefined) {
    if (isConnectionMode(s.mode)) mode = s.mode;
    else warning = `[browser] 未知连接模式 ${JSON.stringify(s.mode)}，回落 ${fallback}`;
  }
  const endpoint = typeof s.endpoint === 'string' && s.endpoint.trim() ? s.endpoint.trim() : options.cdpEndpoint ?? '';
  return { mode, endpoint, headful: options.headful ?? mode === 'profile', ...(warning ? { warning } : {}) };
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
  /** 外接端点基线（cdpEndpoint 配置：endpoint 模式 / 测试注入 fake endpoint） */
  private endpointOverride?: string;
  /** 本代连接的所有权：launch / profile 拥有浏览器进程；endpoint 只拥有连接与自己开的标签页 */
  private ownsBrowser = true;
  /** 本代 profile 目录是否持久（profile 模式：teardown 不删） */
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
  private page: CdpPage | null = null;
  private bootPromise: Promise<void> | null = null;
  /** 最近一次 teardown（cr-1250：boot 开新代前 await 落定——句柄释放竞态） */
  private teardownPromise: Promise<void> = Promise.resolve();
  private generation = 0;
  /** 动作级互斥锁（导航/快照原子性——多会话共享单页面） */
  private lock: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastElements: ReturnType<typeof extractElements> = [];

  constructor(ctx: Context, options: BrowserRowOptions = {}) {
    super(ctx, 'browser');
    this.timeoutMs = options.timeoutMs ?? 35_000;
    this.idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.endpointOverride = options.cdpEndpoint;
    this.rootOverride = options.dataRoot;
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

  /**
   * 惰性启动（并发共享一次 boot；fail-loud）。按连接模式分流（doBoot）：
   * launch / profile 回收无拥有者的遗留 profile → 取目录（按代专属 / 按 Agent
   * 持久——Chrome 136+ 自定义 user-data-dir 是调试端口开关生效的前提）→
   * spawn 或复用在役 → DevToolsActivePort 轮询 → /json/version → ws 连接；
   * endpoint 直连外接端点。三者末尾同一句：开页面会话。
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
    this.persistProfile = conn.mode === 'profile';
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
      this.wireEvents();
      this.page = await CdpPage.open(this.client, this.emuOptions());
      return;
    }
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
    this.wireEvents();
    this.page = await CdpPage.open(this.client, this.emuOptions());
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
    );
    if (plan.warning) this.ctx.logger.warn(plan.warning);
    return plan;
  }


  private emuOptions() {
    return {
      // 真实 UA（无覆盖时由 CDP 默认——headless new 模式 UA 自带 HeadlessChrome
      // 标记，显式覆盖去掉它是 stealth 基础项；浏览器自身 UA 经 evalExpr 取）
      userAgent: this.launchCfg.userAgent,
      locale: this.launchCfg.locale ?? 'zh-CN',
      timezone: this.launchCfg.timezone ?? 'Asia/Shanghai',
      viewport: { width: 1280, height: 720 },
    };
  }

  /** ws 事件分发：全部事件先喂诊断缓冲（sessionId 匹配才进 page） */
  private wireEvents(): void {
    this.client!.on('event', (ev: { method: string; params: Record<string, unknown>; sessionId?: string }) => {
      if (this.page && ev.sessionId === this.page.sessionId) this.page.handleEvent(ev.method, ev.params);
    });
    this.client!.on('close', () => {
      // 意外断线：世代推进 + 清状态（下次调用重新 boot——拒绝式收束）
      if (this.client?.closed && this.launched) {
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
    const targetId = this.page?.targetId;
    this.client = null;
    this.page = null;
    this.lastElements = [];
    const ownsBrowser = this.ownsBrowser;
    const persist = this.persistProfile;
    const child = this.launched?.child;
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
          await detachExternalBrowser(client, targetId); // 外接：只收自己的标签页 + 断连接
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
    if (this.idleMs <= 0) return;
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

  /** 互斥锁内执行动作（导航/快照原子性） */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    this.armIdleTimer();
    return run;
  }

  /**
   * 执行单动作（LLM 工具面入口）。未知动作抛错（schema enum 已拦，
   * 双保险）。诊断动作（logs/response_body）不需 boot 页面（缓冲随
   * 会话存活）——但缓冲在 page 里，未 boot 时如实报未启动。
   */
  async run(action: string, args: Record<string, unknown>, conversationId?: string): Promise<BrowserActionOutput> {
    // close 短路径：未启动时无需先拉起浏览器再关（幂等回收语义）
    if (action === 'close' && !this.running) return { ok: true, output: { closed: true } };
    // open 的地址归一先于 boot：协议不被支持时不必为此拉起浏览器
    if (action === 'open') args = { ...args, url: resolveOpenUrl(typeof args.url === 'string' ? args.url : '') };
    try {
      await this.boot(conversationId);
    } catch (err: unknown) {
      throw new Error(`浏览器启动失败（下次调用将重试）: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!this.page) throw new Error('browser 会话不可用（启动失败）');
    return this.exclusive(() => this.runUnlocked(action, args));
  }

  private async runUnlocked(action: string, args: Record<string, unknown>): Promise<BrowserActionOutput> {
    const p = this.page!;
    const str = (k: string, d = ''): string => (typeof args[k] === 'string' ? args[k] as string : d);
    const num = (k: string, d: number): number => {
      const v = Number(args[k]);
      return Number.isFinite(v) ? v : d;
    };
    switch (action) {
      case 'open': {
        // 地址归一已在 run() 入口完成（resolveOpenUrl——risk 自评同源）
        const url = str('url');
        const markerBefore = p.marker;
        const nav = await p.navigate(url, this.timeoutMs, num('waitMs', 0));
        const errors = p.errorOverview(markerBefore);
        // 导航后旧元素索引全数失效（新页面新 DOM）——清空防误点击
        this.lastElements = [];
        return { ok: true, output: { url: nav.url, title: nav.title, ...errors, marker: p.marker } };
      }
      case 'read': {
        const maxLen = Math.min(num('maxLen', 8000), 20_000);
        const snap = await p.snapshot();
        const { text, title } = extractText(snap, maxLen);
        return { ok: true, output: { url: (await p.evalExpr('location.href')).value, title, text, length: text.length } };
      }
      case 'elements': {
        const snap = await p.snapshot();
        const refs = extractElements(snap, { width: 1280, height: 720 });
        this.lastElements = refs;
        const lines = serializeElements(refs); // 上限 100 由 extractElements 的 MAX_REFS 单源保证
        return { ok: true, output: { count: refs.length, elements: lines, marker: p.marker } };
      }
      case 'click': {
        const target = await this.resolveClickTarget(args);
        await p.click(target.x, target.y);
        await new Promise<void>((r) => setTimeout(r, 300));
        const [{ value: href }, { value: title }] = await Promise.all([
          p.evalExpr('location.href'), p.evalExpr('document.title'),
        ]);
        return { ok: true, output: { clicked: target.desc, url: String(href ?? ''), title: String(title ?? '') } };
      }
      case 'hover': {
        const target = await this.resolveClickTarget(args);
        await p.hover(target.x, target.y);
        return { ok: true, output: { hovered: target.desc } };
      }
      case 'type': {
        const target = await this.resolveClickTarget(args);
        await p.click(target.x, target.y);
        await p.insertText(str('text'));
        return { ok: true, output: { typed: str('text').slice(0, 80) } };
      }
      case 'press': {
        await p.press(str('key', 'Enter'));
        return { ok: true, output: { pressed: str('key', 'Enter') } };
      }
      case 'scroll': {
        const direction = str('direction', 'down') === 'up' ? 'up' : 'down';
        const amount = Math.min(num('amount', 600), 5000);
        await p.scroll(direction, amount);
        await new Promise<void>((r) => setTimeout(r, 250));
        const [{ value: y }, { value: h }] = await Promise.all([
          p.evalExpr('window.scrollY'), p.evalExpr('document.body.scrollHeight'),
        ]);
        return { ok: true, output: { direction, amount, scrollY: Number(y ?? 0), pageHeight: Number(h ?? 0) } };
      }
      case 'wait': {
        const ms = Math.min(num('ms', 1000), 30_000);
        const text = str('text');
        if (text) {
          const found = await p.evalExpr(
            'new Promise((resolve) => {' +
              'const t = setTimeout(() => { obs.disconnect(); resolve(false); }, ' + Math.min(ms, this.timeoutMs) + ');' +
              'const finish = (v) => { clearTimeout(t); obs.disconnect(); resolve(v); };' +
              'let obs = new MutationObserver(() => { if (document.body && document.body.innerText.includes(' + JSON.stringify(text) + ')) finish(true); });' +
              'if (document.body && document.body.innerText.includes(' + JSON.stringify(text) + ')) finish(true);' +
              'else obs.observe(document, { subtree: true, childList: true, characterData: true });' +
              '})',
            true,
          );
          return { ok: true, output: { found: Boolean(found.value), text } };
        }
        await new Promise<void>((r) => setTimeout(r, ms));
        return { ok: true, output: { waited: ms } };
      }
      case 'screenshot': {
        const name = str('name') || `shot_${Date.now().toString(36)}.png`;
        const safe = name.replace(/[^\w.-]/g, '_');
        const data = await p.screenshot(args.fullPage === true);
        const dir = this.screenshotDir();
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, safe.endsWith('.png') ? safe : safe + '.png');
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return { ok: true, output: { file, relPath: 'screenshots/' + path.basename(file) } };
      }
      case 'logs': {
        const since = num('since', 0);
        const kind = str('kind', 'all');
        const level = str('level', '');
        const out: Record<string, unknown> = { marker: p.marker };
        if (kind === 'all' || kind === 'console') {
          const entries = p.consoleEntries(since, (level || undefined) as never);
          out.console = entries.map((e) => ({ seq: e.seq, level: e.level, kind: e.kind, text: e.text.slice(0, 400) }));
        }
        if (kind === 'all' || kind === 'network') {
          out.network = p.netEntries(since).map((e) => ({
            seq: e.seq, method: e.method, url: e.url.slice(0, 200), status: e.status,
            state: e.state, ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          }));
        }
        if (kind === 'error') {
          const errs = p.consoleEntries(since, 'error');
          const failed = p.netEntries(since).filter((e) => e.state === 'failed');
          out.console = errs.map((e) => ({ seq: e.seq, level: e.level, text: e.text.slice(0, 400) }));
          out.network = failed.map((e) => ({ seq: e.seq, url: e.url.slice(0, 200), error: e.errorText }));
        }
        return { ok: true, output: out };
      }
      case 'response_body': {
        const body = await p.responseBody(str('requestId'), Math.min(num('maxLen', 4000), 20_000));
        return { ok: true, output: { ...body } };
      }
      case 'tabs': {
        // Target.getTargets 形状单源（ac-cdp-core 协议词汇——防零锁定的内联镜像走散）
        const targets = await this.client!.send<{ targetInfos: CdpTargetInfo[] }>('Target.getTargets');
        const pages = targets.targetInfos.filter((t) => t.type === 'page');
        return { ok: true, output: { tabs: pages.map((t, i) => ({ index: i, id: t.targetId.slice(0, 8), title: t.title.slice(0, 80), url: t.url.slice(0, 120), active: t.targetId === this.page?.targetId })) } };
      }
      case 'eval': {
        // 结果保留 JSON 类型（数字/布尔/对象直出，不再字符串化——2026-10-09
        // 复盘：双重 stringify 迫使消费方手工 Number() 解包）。function/Promise
        // 误用在 evalExpr 层报可读错误（RemoteObject type/subtype 信号）
        const r = await p.evalExpr(str('js'), false);
        return { ok: true, output: { result: r.value } };
      }
      case 'close': {
        this.shutdown();
        return { ok: true, output: { closed: true } };
      }
      default:
        throw new Error(`unknown action: ${action}`);
    }
  }

  /**
   * 点击目标解析：ref 优先（元素索引坐标——当帧有效），selector 降级
   * （evalExpr 解析中心点；覆盖不到 shadow 节点时 ref 是主路径）。
   */
  private async resolveClickTarget(args: Record<string, unknown>): Promise<{ x: number; y: number; desc: string }> {
    const ref = Number(args.ref);
    if (Number.isInteger(ref) && ref > 0) {
      if (ref > this.lastElements.length) throw new Error(`ref ${ref} 不在当前索引（elements 重取后再试）`);
      const el = this.lastElements[ref - 1]!;
      return { x: el.x, y: el.y, desc: `ref ${ref} <${el.tag}>` };
    }
    const selector = typeof args.selector === 'string' ? args.selector : '';
    if (selector) {
      const r = await this.page!.evalExpr(
        '(() => { const e = document.querySelector(' + JSON.stringify(selector) + ');' +
        'if (!e) return null; const r = e.getBoundingClientRect();' +
        'return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()',
      );
      const v = r.value as { x: number; y: number; w: number; h: number } | null;
      if (!v || v.w <= 0 || v.h <= 0) throw new Error(`selector 无匹配或不可见: ${selector}`);
      return { x: Math.round(v.x), y: Math.round(v.y), desc: `selector ${selector}` };
    }
    throw new Error('click 需要 ref（elements 索引）或 selector 之一');
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 浏览器会话（ac-browser 提供）：动作执行 + dispose 树杀 Chrome */
    browser: BrowserService;
  }
}
