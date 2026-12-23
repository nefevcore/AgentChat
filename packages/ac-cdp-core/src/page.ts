// ============================================================
// ac-cdp-core/src/page.ts —— 页面会话（单标签页 + 诊断采集）
//
// 一个 CdpPage = 一个 flat session（Target.attachToTarget flatten），
// 经同一条浏览器级连接路由。诊断采集（M3）在 session 建立时订阅：
// Network 请求生命周期（只记 method/url/status/耗时——默认不记
// header，防 cookie/token 入 LLM 上下文）、Runtime 控制台与异常、
// Log.entryAdded（CORS/网络层错误的来源）。环形缓冲 + marker 游标
// （logs since 语义）。弹窗自动 dismiss，但 dismiss 事实入 console 缓冲
// （kind=dialog——此前静默取消，Agent 不知情）。
//
// cr-1813 2026-12-17 感知-动作环修正（评估见 cr/logs/cr-1813.md）：
//   · scroll 方向：CDP yDistance 正值 = 向上——旧实现 down 取正值，
//     在页顶 no-op、up 反而向下；手势锚点改视口中心
//   · press 支持修饰键（Control+A 等；Ctrl 组合映射编辑命令 commands）
//   · evalExpr 缺省 awaitPromise——async IIFE 不再静默返回 {}
//   · attach（附着既有 target——弹窗跟随 / tabs select）与 open 同一
//     域启用链；url 随导航事件跟踪（open 的跨源审批检查点读它）
//   · locate：页内 JS 定位器（selector / 可见文本）——返回视口 rect、
//     可见性、遮挡命中与 CSS 路径，click/type/query 共用单源
// cr-1831 2026-12-18：setViewport（运行时改视口——browser resize 动作；设备度量
//   参数与 attach 初始化同源 deviceMetricsParams）；缺省视口 DEFAULT_VIEWPORT 单源
// ============================================================
import type { CdpClient } from './client.ts';
import type { CdpRemoteObject, CdpSnapshotDoc } from './protocol.ts';

/** 控制台/日志条目（console + exception + Log + dialog 四源归一） */
export interface DiagConsoleEntry {
  seq: number;
  t: number;
  kind: 'console' | 'exception' | 'log' | 'dialog';
  level: 'verbose' | 'info' | 'warning' | 'error';
  text: string;
  location?: string;
}

/** 网络请求条目（生命周期态：pending → done/failed） */
export interface DiagNetEntry {
  seq: number;
  requestId: string;
  method: string;
  url: string;
  resourceType: string;
  status?: number;
  durationMs?: number;
  state: 'pending' | 'done' | 'failed';
  errorText?: string;
  size?: number;
  /** 内部计时（不面向 LLM 序列化裁剪） */
  startT: number;
}

export interface CdpPageOptions {
  /** 环形缓冲容量（缺省 500） */
  bufferCapacity?: number;
  /** 单条文本截断（缺省 4000 字符） */
  textTruncate?: number;
}

const CONSOLE_LEVEL: Record<string, DiagConsoleEntry['level']> = {
  log: 'info', debug: 'verbose', info: 'info', warning: 'warning',
  error: 'error', assert: 'error', clear: 'info', dir: 'verbose',
  table: 'verbose', trace: 'verbose',
};

const KEY_CODES: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46,
  ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Home: 36, End: 35, PageUp: 33, PageDown: 34, Space: 32,
};

/** 修饰键名 → CDP modifiers 位（Alt=1 Ctrl=2 Meta=4 Shift=8） */
const MODIFIER_BITS: Record<string, number> = {
  Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8,
};

/** Ctrl 组合键 → 编辑命令（Input.dispatchKeyEvent commands：由渲染进程直接执行，不依赖页面处理快捷键） */
const CTRL_COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' };

/** 按键名解析：`Control+A` / `Shift+Tab` / `Enter` / 单字符 → CDP 事件字段 */
function parseKey(key: string): { modifiers: number; key: string; code: number; text: string; commands: string[] } {
  const parts = key.split('+').map((s) => s.trim()).filter(Boolean);
  let modifiers = 0;
  for (const part of parts.slice(0, -1)) {
    const bit = MODIFIER_BITS[part];
    if (!bit) throw new Error(`不支持的修饰键: ${part}（可用 Control/Ctrl、Shift、Alt、Meta/Cmd）`);
    modifiers |= bit;
  }
  const name = parts[parts.length - 1] ?? '';
  const code = KEY_CODES[name] ?? (name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0);
  if (!code) {
    throw new Error(`不支持的按键: ${key}（可用：Enter/Tab/Escape/Backspace/Delete/Arrow*/Home/End/PageUp/PageDown/Space、单字符键，及 Control+A / Shift+Tab 等组合）`);
  }
  const printable = name.length === 1;
  const keyName = name === 'Space' ? ' ' : (printable && (modifiers & 8) ? name.toUpperCase() : name);
  // 非 Shift 修饰按住时不送 text（Ctrl+V 的字符不该被插入）；Shift+字符送大写
  const text = printable ? keyName : (name === 'Space' ? ' ' : '');
  const commands: string[] = [];
  if (modifiers === 2 && printable) {
    const cmd = CTRL_COMMANDS[name.toLowerCase()];
    if (cmd) commands.push(cmd);
  } else if (modifiers === 10 && name.toLowerCase() === 'z') commands.push('redo');
  else if (modifiers === 0 && name === 'Backspace') commands.push('deleteBackward');
  else if (modifiers === 0 && name === 'Delete') commands.push('deleteForward');
  return { modifiers, key: keyName, code, text, commands };
}

// ---- 页内定位器（evalExpr 注入；click / type / query 单源） ----
// CSS 路径（nth-child 链，当帧唯一）：backendNodeId 侧经 callFunctionOn 求得后，
// 仍走 locate(selector=path) 取 rect / 遮挡命中——定位逻辑不写两份。
const PATH_OF_FN = 'function pathOf(el) {' +
  'var parts = []; var e = el;' +
  'while (e && e.nodeType === 1 && e !== document.documentElement) {' +
  'var i = 1; var s = e; while ((s = s.previousElementSibling)) i++;' +
  "parts.unshift(e.tagName.toLowerCase() + ':nth-child(' + i + ')'); e = e.parentElement; }" +
  "return 'html' + (parts.length ? ' > ' + parts.join(' > ') : ''); }";

/** locate 的页内实现（序列化为表达式调用；args 经 JSON 注入） */
const LOCATE_SRC = '(function (args) {' + PATH_OF_FN +
  'function clip(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }' +
  'function ownText(e) { var s = ""; for (var i = 0; i < e.childNodes.length; i++) { var n = e.childNodes[i]; if (n.nodeType === 3) s += n.textContent; } return s.replace(/\\s+/g, " ").trim(); }' +
  'function fullText(e) { return (e.innerText || "").replace(/\\s+/g, " ").trim(); }' +
  'function visible(e) { var r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; var cs = getComputedStyle(e); return cs.visibility !== "hidden" && cs.display !== "none"; }' +
  'function info(e) {' +
  '  var r = e.getBoundingClientRect(); var cx = clip(r.x + r.width / 2, 1, innerWidth - 1), cy = clip(r.y + r.height / 2, 1, innerHeight - 1);' +
  '  var top = document.elementFromPoint(cx, cy);' +
  '  return { tag: e.tagName.toLowerCase(), text: fullText(e).slice(0, 120), path: pathOf(e),' +
  '    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },' +
  '    cx: Math.round(cx), cy: Math.round(cy),' +
  '    inView: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, visible: visible(e),' +
  '    disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true",' +
  // 固定列克隆：element-plus / antd 表格把列克隆到类名含 fixed 的容器（.el-table__fixed-right / .ant-table-fixed-right / .fixed-right…），真身在主表（克隆与真身同文本同按钮）

  '    clone: !!function () { for (var p = e.parentElement; p && p !== document.body; p = p.parentElement) { var cn = typeof p.className === "string" ? p.className : ""; if (/fixed/i.test(cn) && /table|column|right|left/i.test(cn)) return true; } return false; }(),' +
  '    hit: !!top && (top === e || e.contains(top)),' +
  '    top: top ? (top.tagName.toLowerCase() + (top.id ? "#" + top.id : "") + (typeof top.className === "string" && top.className ? "." + top.className.trim().split(/\\s+/).slice(0, 2).join(".") : "")) : null }; }' +
  'var list = [];' +
  'function clickableAnc(e) { for (var p = e.parentElement; p && p !== document.body; p = p.parentElement) { if (/^(BUTTON|A|LABEL|SUMMARY)$/.test(p.tagName) || (p.getAttribute("role") && /^(button|link|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem|switch)$/.test(p.getAttribute("role"))) || p.hasAttribute("tabindex")) return p; } return null; }' +
  // 容器（tr / td / div / section）不是点击目标：只在子串模式下作为候选（文本「附近有」），且面积大于 want 长度合理范围的精确容器不算精确命中
  'function isContainer(e) { return /^(TR|TD|TH|TBODY|THEAD|TABLE|DIV|SECTION|UL|LI|OL|NAV|FORM|MAIN|ASIDE|ARTICLE|HEADER|FOOTER|SPAN)$/.test(e.tagName); }' +
  // 文本归一：空白折叠 + trim——element-plus 的 <button><span> 开机 </span></button> 的 textContent 是 " 开机 "
  'function norm(s) { return String(s == null ? "" : s).replace(/\\s+/g, " ").trim(); }' +
  'if (args.selector) { try { list = Array.prototype.slice.call(document.querySelectorAll(args.selector)); } catch (err) { return { ok: false, reason: "invalid-selector", message: String(err.message || err) }; } }' +
  'else if (args.text != null) {' +
  '  var want = norm(args.text); var hits = [];' +
  '  var all = document.querySelectorAll("body *");' +
  '  for (var i = 0; i < all.length; i++) {' +
  '    var e = all[i]; if (clickableAnc(e)) continue; var own = norm(e.textContent); var score = 0;' +
  '    if (own === want) score = 4; else if (!args.exact && own.indexOf(want) >= 0) score = 2;' +
  '    if (!score) continue; var v = info(e);' +
  // 可见性档（可见在视口 3 > 可见离屏 2 > 不可见 1）；克隆与容器恒降到最低——固定列克隆是「看」的，真身在主表；容器不是点击目标
  '    var rank = v.visible ? (v.inView ? 3 : 2) : 1; if (v.clone || isContainer(e)) rank = Math.min(rank, 1);' +
  '    hits.push({ e: e, score: score, rank: rank, area: v.rect.w * v.rect.h });' +
  '  }' +
  // 精确命中 > 可见性 > 面积：
  // 「开机」精确命中 button，而 tr / 容器只是「含 开机 更多」的子串命中——精确必须先于可见性，否则离屏真身永远排在在视口的容器之后
  '  hits.sort(function (a, b) { return (b.score - a.score) || (b.rank - a.rank) || (a.area - b.area); });' +
  '  list = hits.map(function (h) { return h.e; });' +
  '} else return { ok: false, reason: "no-criteria" };' +
  'var limit = args.limit || 1; var out = [];' +
  'for (var j = 0; j < list.length && out.length < limit; j++) out.push(info(list[j]));' +
  'if (!out.length) return { ok: false, reason: "not-found", total: 0 };' +
  'return { ok: true, matches: out, total: list.length };' +
  '})';

/** 截图标注层（视口坐标；pointer-events:none 不改页面交互；capture 后移除） */
const ANNOTATE_SRC = '(function (boxes) {' +
  'var old = document.getElementById("__ac_annotate"); if (old) old.remove();' +
  'var root = document.createElement("div"); root.id = "__ac_annotate";' +
  'root.setAttribute("style", "position:fixed;inset:0;z-index:2147483647;pointer-events:none;");' +
  'for (var i = 0; i < boxes.length; i++) { var b = boxes[i];' +
  '  var d = document.createElement("div");' +
  '  d.setAttribute("style", "position:absolute;box-sizing:border-box;border:2px solid #ff2d6f;border-radius:4px;background:rgba(255,45,111,0.14);" +' +
  '    "left:" + (b.x - b.w / 2) + "px;top:" + (b.y - b.h / 2) + "px;width:" + b.w + "px;height:" + b.h + "px;");' +
  '  var l = document.createElement("span"); l.textContent = String(b.ref);' +
  '  l.setAttribute("style", "position:absolute;left:-2px;top:-17px;font:bold 12px/15px sans-serif;background:#ff2d6f;color:#fff;padding:0 4px;border-radius:3px;white-space:nowrap;");' +
  '  d.appendChild(l); root.appendChild(d); }' +
  'document.documentElement.appendChild(root); return boxes.length; })';

/** 定位结果（单个匹配的视口几何 + 可达性判定） */
export interface ElementLocate {
  tag: string;
  text: string;
  /** CSS 路径（nth-child 链——当帧唯一，用于二次定位） */
  path: string;
  rect: { x: number; y: number; w: number; h: number };
  /** 可点的视口坐标（rect 中心裁剪到视口内） */
  cx: number;
  cy: number;
  inView: boolean;
  visible: boolean;
  disabled: boolean;
  /** elementFromPoint(cx,cy) 是否命中本元素或其祖先/后代（false = 被遮挡） */
  hit: boolean;
  /** 遮挡时顶层元素的简述 */
  top: string | null;
  /** 元素住在表格固定列克隆里（element-plus / antd——真身在主表，同文本同按钮；克隆是「看」的不是「点」的） */
  clone: boolean;
}

export type LocateResult =
  | { ok: true; matches: ElementLocate[]; total: number }
  | { ok: false; reason: 'invalid-selector' | 'not-found' | 'no-criteria'; message?: string; total?: number };

/** 缺省视口（attach 未指定时；browser resize 不带参数即恢复到它） */
export const DEFAULT_VIEWPORT: { width: number; height: number } = { width: 1280, height: 720 };

/** 弹窗会从 opener 继承的覆盖项（attach 时重复设置报 already in effect，视为已到位） */
const INHERITED_EMULATION = new Set(['Emulation.setLocaleOverride', 'Emulation.setTimezoneOverride']);

/** 设备度量参数——attach 初始化与运行时 setViewport 同一形状（cr-1831） */
function deviceMetricsParams(viewport: { width: number; height: number }, mobile: boolean): Record<string, unknown> {
  return { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile };
}

export class CdpPage {
  readonly client: CdpClient;
  readonly sessionId: string;
  readonly targetId: string;
  /** 当前页面 URL（导航事件跟踪——open 审批检查点比对 origin 用） */
  url = 'about:blank';
  private cap: number;
  private truncateLen: number;
  private consoleBuf: DiagConsoleEntry[] = [];
  private netBuf: DiagNetEntry[] = [];
  private netIndex = new Map<string, DiagNetEntry>();
  private seqCounter = 0;

  private constructor(client: CdpClient, sessionId: string, targetId: string, options: CdpPageOptions) {
    this.client = client;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.cap = options.bufferCapacity ?? 500;
    this.truncateLen = options.textTruncate ?? 4_000;
  }

  /** 事件接驳：owner 在 client 'event' 分发时喂入本 session 的事件 */
  handleEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Network.requestWillBeSent': {
        const rid = String(params.requestId ?? '');
        const req = (params.request ?? {}) as { method?: string; url?: string };
        const cur = this.netIndex.get(rid);
        if (cur) {
          // 重定向链复用 requestId：条目更新为最终目的地
          cur.method = String(req.method ?? cur.method);
          cur.url = String(req.url ?? cur.url);
        } else {
          const entry: DiagNetEntry = {
            seq: ++this.seqCounter,
            requestId: rid,
            method: String(req.method ?? 'GET'),
            url: String(req.url ?? ''),
            resourceType: String(params.type ?? 'Other'),
            state: 'pending',
            startT: Date.now(),
          };
          this.netBuf.push(entry);
          this.netIndex.set(rid, entry);
          if (this.netBuf.length > this.cap) {
            const dropped = this.netBuf.shift();
            if (dropped) this.netIndex.delete(dropped.requestId);
          }
        }
        return;
      }
      case 'Network.responseReceived': {
        const res = (params.response ?? {}) as { status?: number };
        const cur = this.netIndex.get(String(params.requestId ?? ''));
        if (cur && cur.state === 'pending') {
          cur.status = Number(res.status ?? 0);
          cur.durationMs = Date.now() - cur.startT;
          cur.state = 'done'; // 乐观态；getResponseBody 的硬门槛（loadingFinished）在取体侧校验
        }
        return;
      }
      case 'Network.loadingFinished': {
        const cur = this.netIndex.get(String(params.requestId ?? ''));
        if (cur) {
          cur.state = 'done';
          cur.size = Number(params.encodedDataLength ?? cur.size ?? 0);
        }
        return;
      }
      case 'Network.loadingFailed': {
        const cur = this.netIndex.get(String(params.requestId ?? ''));
        if (cur) {
          cur.state = 'failed';
          cur.errorText = String(params.errorText ?? 'failed');
          cur.durationMs = Date.now() - cur.startT;
        }
        return;
      }
      case 'Runtime.consoleAPICalled': {
        const parts = ((params.args ?? []) as Array<{ value?: unknown; description?: string }>)
          .map((a) => (a.value !== undefined ? String(a.value) : String(a.description ?? '')));
        this.pushConsole({
          seq: ++this.seqCounter,
          t: Date.now(),
          kind: 'console',
          level: CONSOLE_LEVEL[String(params.type ?? 'log')] ?? 'info',
          text: this.trunc(parts.join(' ')),
        });
        return;
      }
      case 'Runtime.exceptionThrown': {
        const d = (params.exceptionDetails ?? {}) as {
          text?: string; exception?: { description?: string; className?: string };
        };
        this.pushConsole({
          seq: ++this.seqCounter,
          t: Date.now(),
          kind: 'exception',
          level: 'error',
          text: this.trunc(d.exception?.description ?? (`${d.exception?.className ?? ''} ${d.text ?? ''}`.trim() || 'exception')),
        });
        return;
      }
      case 'Log.entryAdded': {
        const e = (params.entry ?? {}) as { level?: string; text?: string; url?: string; lineNumber?: number };
        this.pushConsole({
          seq: ++this.seqCounter,
          t: Date.now(),
          kind: 'log',
          level: e.level === 'warning' || e.level === 'error' ? e.level : 'info',
          text: this.trunc(String(e.text ?? '')),
          location: e.url ? `${e.url}:${e.lineNumber ?? 0}` : undefined,
        });
        return;
      }
      case 'Page.javascriptDialogOpening': {
        // 自动 dismiss（不 accept——accept 可能触发下载/导航），但取消事实入缓冲：
        // 此前静默取消，Agent 据 click 的成功回执继续走，不知道「确定删除」被替它点了取消
        const type = String(params.type ?? 'dialog');
        const message = String(params.message ?? '');
        this.pushConsole({
          seq: ++this.seqCounter,
          t: Date.now(),
          kind: 'dialog',
          level: 'warning',
          text: this.trunc(`[${type}] ${message} —— 已自动取消（dismiss；accept 可能触发下载/导航）`),
        });
        void this.client.send('Page.handleJavaScriptDialog', { accept: false }, this.sessionId).catch(() => undefined);
        return;
      }
      case 'Page.frameNavigated': {
        const frame = params.frame as { parentId?: string; url?: string } | undefined;
        if (frame && !frame.parentId && typeof frame.url === 'string') this.url = frame.url;
        return;
      }
      default:
        return;
    }
  }

  private pushConsole(entry: DiagConsoleEntry): void {
    this.consoleBuf.push(entry);
    if (this.consoleBuf.length > this.cap) this.consoleBuf.shift();
  }

  private trunc(s: string): string {
    return s.length > this.truncateLen ? s.slice(0, this.truncateLen) + '…' : s;
  }

  /** 当前 marker（logs since 语义的游标基线） */
  get marker(): number {
    return this.seqCounter;
  }

  /** 控制台条目（seq > since；level 起滤——'error' 含以上即仅 error） */
  consoleEntries(since: number, level?: DiagConsoleEntry['level']): DiagConsoleEntry[] {
    const order: DiagConsoleEntry['level'][] = ['verbose', 'info', 'warning', 'error'];
    const minIdx = level ? order.indexOf(level) : 0;
    return this.consoleBuf.filter((e) => e.seq > since && order.indexOf(e.level) >= minIdx);
  }

  /** 网络条目（seq > since） */
  netEntries(since: number): DiagNetEntry[] {
    return this.netBuf.filter((e) => e.seq > since);
  }

  /** error 概览（open 摘要）：console error 数 + 失败请求数 */
  errorOverview(since: number): { consoleErrors: number; failedRequests: number } {
    return {
      consoleErrors: this.consoleEntries(since, 'error').length,
      failedRequests: this.netEntries(since).filter((e) => e.state === 'failed').length,
    };
  }

  // ── 会话建立与域启用 ──────────────────────────────────────

  /** 新建标签页并建立 flat session（诊断域全启用 + Emulation 一致性初始化） */
  static async open(
    client: CdpClient,
    options: CdpPageOptions & {
      userAgent?: string;
      locale?: string;
      timezone?: string;
      viewport?: { width: number; height: number };
    } = {},
  ): Promise<CdpPage> {
    const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    return CdpPage.attach(client, sessionId, targetId, options);
  }

  /**
   * 附着既有 target（弹窗跟随的 auto-attach 会话 / tabs select 用户已开标签页）：
   * 与 open 同一域启用链（Page/Runtime/Network/Log/DOM）+ Emulation 初始化。
   */
  static async attach(
    client: CdpClient,
    sessionId: string,
    targetId: string,
    options: CdpPageOptions & {
      userAgent?: string;
      locale?: string;
      timezone?: string;
      /** null = 不覆盖视口（附着用户已开的标签页——外接浏览器里改它等于改用户窗口的渲染） */
      viewport?: { width: number; height: number } | null;
    } = {},
  ): Promise<CdpPage> {
    const page = new CdpPage(client, sessionId, targetId, options);
    const s = sessionId;
    await Promise.all([
      client.send('Page.enable', {}, s),
      client.send('Runtime.enable', {}, s),
      client.send('Network.enable', {}, s),
      client.send('Log.enable', {}, s),
      client.send('DOM.enable', {}, s),
    ]);
    // Emulation 一致性初始化（光改 UA 字符串会造成指纹自相矛盾）
    const emu: Array<[string, Record<string, unknown>]> = [];
    if (options.userAgent) {
      emu.push(['Emulation.setUserAgentOverride', { userAgent: options.userAgent }]);
    }
    if (options.locale) emu.push(['Emulation.setLocaleOverride', { locale: options.locale }]);
    if (options.timezone) emu.push(['Emulation.setTimezoneOverride', { timezoneId: options.timezone }]);
    const vp = options.viewport === undefined ? DEFAULT_VIEWPORT : options.viewport;
    if (vp) emu.push(['Emulation.setDeviceMetricsOverride', deviceMetricsParams(vp, false)]);
    for (const [method, params] of emu) {
      await client.send(method, params, s).catch((err: unknown) => {
        // cr-1954：window.open 弹窗继承 opener 的 locale / 时区覆盖——对它再设即报
        // "already in effect"（Chromium 按 target 记该状态，不按 session）：目标态已到位，
        // 不是失败；attach 若在此抛出，弹窗就不会被登记跟随。其余错误照常抛
        if (INHERITED_EMULATION.has(method) && /already in effect/i.test(String(err instanceof Error ? err.message : err))) return;
        throw err;
      });
    }
    return page;
  }

  /** 会话级命令捷径 */
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    return this.client.send<T>(method, params, this.sessionId, timeoutMs);
  }

  // ── 页面操作 ──────────────────────────────────────────────

  /** 导航（domcontentloaded 语义：loadEventFired 或超时即返回；settleMs 额外静置） */
  async navigate(url: string, timeoutMs = 30_000, settleMs = 0): Promise<{ url: string; title: string }> {
    const loaded = this.client.waitForEvent('Page.loadEventFired', this.sessionId, timeoutMs);
    await this.send('Page.navigate', { url });
    await loaded;
    if (settleMs > 0) await new Promise<void>((r) => setTimeout(r, settleMs));
    return this.where(url);
  }

  /** 当前页地址 + 标题（同时更新 url 跟踪；href 取不到时回落 fallback） */
  async where(fallback = this.url): Promise<{ url: string; title: string }> {
    const [{ value: href }, { value: title }] = await Promise.all([
      this.evalExpr('location.href'), this.evalExpr('document.title'),
    ]);
    this.url = String(href ?? fallback);
    return { url: this.url, title: String(title ?? '') };
  }

  /**
   * 前进 / 后退（历史项切换）。不等待 load 事件——SPA / bfcache 的历史导航
   * 未必触发 load；改以 location.href 变化 + readyState 轮询（上限 timeoutMs）。
   * 越界（无更早 / 更晚历史）返回 moved:false，不报错。
   */
  async goHistory(delta: -1 | 1, timeoutMs = 10_000): Promise<{ moved: boolean; url: string; title: string }> {
    const history = await this.send<{ currentIndex: number; entries: Array<{ id: number; url: string }> }>('Page.getNavigationHistory');
    const target = history.currentIndex + delta;
    if (target < 0 || target >= history.entries.length) {
      return { moved: false, url: this.url, title: String((await this.evalExpr('document.title')).value ?? '') };
    }
    const before = String((await this.evalExpr('location.href')).value ?? '');
    await this.send('Page.navigateToHistoryEntry', { entryId: history.entries[target]!.id });
    const deadline = Date.now() + timeoutMs;
    // 先等 href 变化（同 URL 历史项也算即刻满足），再等 readyState complete
    while (Date.now() < deadline) {
      const { value } = await this.evalExpr('location.href');
      if (String(value ?? '') !== before) break;
      await new Promise<void>((r) => setTimeout(r, 50));
    }
    while (Date.now() < deadline) {
      const { value } = await this.evalExpr('document.readyState');
      if (value === 'complete') break;
      await new Promise<void>((r) => setTimeout(r, 50));
    }
    return { moved: true, ...(await this.where()) };
  }

  /** 重载（reload 恒触发 load；等待上限 timeoutMs，超时如实返回当前页） */
  async reload(timeoutMs = 30_000): Promise<{ url: string; title: string }> {
    const loaded = this.client.waitForEvent('Page.loadEventFired', this.sessionId, timeoutMs);
    await this.send('Page.reload');
    await loaded;
    return this.where();
  }

  /**
   * 表达式求值（returnByValue；undefined 结果返回 null）。
   * 缺省 awaitPromise（cr-1813：async IIFE 此前静默返回 {}——returnByValue 下
   * 未等待的 Promise 序列化为空对象，守卫从未命中）。function 结果带可读
   * 报错（IIFE 漏写调用括号的高频笔误——2026-10-09 复盘决断）。
   */
  async evalExpr(expression: string, awaitPromise = true): Promise<{ value: unknown }> {
    const r = await this.send<{ result: CdpRemoteObject; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise },
    );
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description ?? d.text ?? 'evaluate 失败');
    }
    const ro = r.result;
    if (ro.type === 'function') {
      throw new Error('eval 返回了 function 本体而非调用结果——疑似 IIFE 漏写调用括号：`(() => { ... })` 应为 `(() => { ... })()`（末尾缺 ()）');
    }
    if (ro.subtype === 'promise') {
      throw new Error('eval 返回了未等待的 Promise——本调用未开启 awaitPromise；改用 (async () => { ... })() 并在内部 await 后返回结果');
    }
    if (ro.unserializableValue !== undefined) {
      return { value: Number.isNaN(Number(ro.unserializableValue)) ? ro.unserializableValue : Number(ro.unserializableValue) };
    }
    return { value: ro.value ?? null };
  }

  /** DOM 快照（布局 + 绘制序 + cursor 样式——交互性启发用） */
  async snapshot(): Promise<CdpSnapshotDoc> {
    const doc = await this.send<CdpSnapshotDoc>('DOMSnapshot.captureSnapshot', {
      computedStyles: ['cursor'], includeDOMRects: true, includePaintOrder: true,
    });
    if (!Array.isArray(doc.documents) || !doc.documents.length) {
      throw new Error('DOMSnapshot 返回异常（无 documents）——页面可能已关闭或尚在导航中');
    }
    return doc;
  }

  /**
   * 页内定位（selector 或可见文本；exact=false 时子串也命中，精确匹配优先）。
   * 返回视口 rect / 可见性 / 遮挡命中 / CSS 路径——click / type / query 单源。
   */
  async locate(args: { selector?: string; text?: string; exact?: boolean; limit?: number }): Promise<LocateResult> {
    const { value } = await this.evalExpr('(' + LOCATE_SRC + ')(' + JSON.stringify(args) + ')', false);
    return value as LocateResult;
  }

  /** backendNodeId → CSS 路径（先滚入视口；节点已脱离文档即抛错——ref 失稳的下游形态） */
  async pathOfBackend(backendNodeId: number): Promise<string> {
    try {
      await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
    } catch {
      throw new Error('目标已不在页面中（DOM 已变化）——先 elements 重取索引');
    }
    const { object } = await this.send<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId });
    if (!object.objectId) throw new Error('目标已不在页面中（DOM 已变化）——先 elements 重取索引');
    try {
      // functionDeclaration 按函数表达式求值——须包成一个函数体，不能是「声明; 语句」序列
      const r = await this.send<{ result: CdpRemoteObject }>('Runtime.callFunctionOn', {
        objectId: object.objectId, functionDeclaration: '(function(){' + PATH_OF_FN + ' return pathOf(this); })', returnByValue: true,
      });
      return String(r.result.value ?? '');
    } finally {
      void this.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined);
    }
  }

  /** 截图标注层：按视口坐标画 ref 编号框（pointer-events:none；capture 后 unannotate） */
  async annotate(boxes: Array<{ ref: number; x: number; y: number; w: number; h: number }>): Promise<void> {
    await this.evalExpr('(' + ANNOTATE_SRC + ')(' + JSON.stringify(boxes) + ')', false);
  }

  async unannotate(): Promise<void> {
    await this.evalExpr('(function(){ var e = document.getElementById("__ac_annotate"); if (e) e.remove(); })()', false);
  }

  /** 坐标点击（Input 合成 trusted 事件） */
  async click(x: number, y: number): Promise<void> {
    const common = { x, y, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { ...common, type: 'mousePressed' });
    await this.send('Input.dispatchMouseEvent', { ...common, type: 'mouseReleased' });
  }

  /** 移动悬停 */
  async hover(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { x, y, type: 'mouseMoved' });
  }

  /** 插入文本（触发完整输入事件链） */
  async insertText(text: string): Promise<void> {
    await this.send('Input.insertText', { text });
  }

  /**
   * 按键（含修饰键组合：`Control+A` / `Shift+Tab`）。未映射键（如 F1/PrintScreen）
   * fail-loud 抛错——旧形态回 code 0 合成无 keydown 的 rawKeyDown，页面无输入
   * 且工具面报成功（假成功）。可打印字符送 text 走 keyDown（字符事件），
   * Ctrl 组合映射编辑命令 commands。
   */
  async press(key: string): Promise<void> {
    const { modifiers, key: keyName, code, text, commands } = parseKey(key);
    const withText = Boolean(text) && !(modifiers & ~8); // 只有 Shift 修饰时才送字符（Ctrl+V 的字符不该被插入）
    const common = {
      modifiers, key: keyName, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(withText ? { text, unmodifiedText: text } : {}),
      ...(commands.length ? { commands } : {}),
    };
    await this.send('Input.dispatchKeyEvent', { ...common, type: withText ? 'keyDown' : 'rawKeyDown' });
    await this.send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
  }

  /**
   * 滚动（trusted 手势）。CDP yDistance 正值 = 向上（Input.synthesizeScrollGesture
   * 语义）——cr-1813 修正方向：此前 down 取正值，在页顶 no-op、up 反而向下。
   * 手势锚在视口中心：锚 (0,0) 可能落在不可滚动的固定层边角。
   */
  async scroll(direction: 'up' | 'down', amountPx: number, viewport: { width: number; height: number } = DEFAULT_VIEWPORT): Promise<void> {
    await this.send('Input.synthesizeScrollGesture', {
      x: Math.floor(viewport.width / 2), y: Math.floor(viewport.height / 2),
      yDistance: direction === 'down' ? -Math.abs(amountPx) : Math.abs(amountPx),
      speed: 4000,
    });
  }

  /**
   * 运行时改视口（cr-1831 browser resize 动作）。mobile=true 让页面按手机处理
   * viewport meta（无 meta 的桌面页布局视口回落 ≈980px，而非桌面模式的 375px）；
   * 只改设备度量，不动 UA / 触摸 / DPR（移动端布局调试，不是设备仿真）。
   */
  async setViewport(viewport: { width: number; height: number }, mobile = false): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', deviceMetricsParams(viewport, mobile));
  }

  /** 清除设备度量覆盖：页面回到跟随窗口尺寸（有界面窗口的缺省态，cr-1954） */
  async clearViewport(): Promise<void> {
    await this.send('Emulation.clearDeviceMetricsOverride');
  }

  /** 截图（base64 PNG） */
  async screenshot(fullPage: boolean): Promise<string> {
    const r = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png', ...(fullPage ? { captureBeyondViewport: true } : {}),
    });
    return r.data;
  }

  /**
   * 取响应体。协议硬约束：仅可在该 requestId 的 loadingFinished 之后
   * 调用（快速 XHR 竞态必报 -32000）——缓冲里 state!=='done' 或已逐出
   * 时如实报原因（fail-soft 带原因，不重试掩盖）。
   */
  async responseBody(requestId: string, maxLen: number): Promise<{ body: string; truncated: boolean }> {
    const entry = this.netIndex.get(requestId);
    if (!entry) throw new Error(`无此请求 ${requestId}（缓冲已逐出或未发出）`);
    if (entry.state === 'pending') throw new Error(`请求 ${requestId} 尚未完成（loadingFinished 后才可取体）`);
    if (entry.state === 'failed') throw new Error(`请求 ${requestId} 已失败: ${entry.errorText ?? ''}`);
    const r = await this.send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody', { requestId },
    ).catch((err: unknown) => {
      // 导航清空后缓冲逐出语义：-32000 统一转可读原因
      throw new Error(`取响应体失败（${requestId}）: ${err instanceof Error ? err.message : String(err)}`);
    });
    const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf-8') : r.body;
    return { body: body.length > maxLen ? body.slice(0, maxLen) : body, truncated: body.length > maxLen };
  }
}
