// ============================================================
// ac-client-ui-layout/client/shellBridge.ts —— 移动壳桥浏览器侧运行时（cr-2146）
//
// 契约纯逻辑（信封/版本协商/事件白名单）住 ac-wire-format/shell-bridge.ts；
// 本模块是**模块级单例**（住宿主 main bundle / 共享面种子，跨 channel bundle
// 经 ac-client-ui-layout/client/api 引用同一实例——不复制状态）：
//   · 探测 window.AgentChatShell（原生注入 JS 接口），握手协商协议版本；
//   · web → native：shell/notify（通知直推）、shell/theme（状态栏同步）、
//     shell/ready（boot 就绪）——取代三路 1s/500ms 轮询；
//   · native → web：注册 window.__agentchatShellReceive 消费 shell/event；
//   · 旧全局（__agentchatBootReady / __agentchatNotifyQueue）保留为旧壳兼容
//     与桥缺席时的降级路径（壳侧 10s 低频兜底）。
// 桥缺席（桌面浏览器 / 旧壳）时所有出口静默降级返回 false，不抛错。
// ============================================================
import {
  SHELL_BRIDGE_RECEIVE,
  SHELL_BRIDGE_VERSION,
  encodeShellCall,
  parseShellEnvelope,
  type ShellEnvelope,
} from 'ac-wire-format';
import { onLastContextSaved } from 'ac-client-runtime';

interface NativeShell {
  post(raw: string): string;
}

interface WindowLike {
  AgentChatShell?: NativeShell;
  __agentchatShellReceive?: (env: unknown) => void;
  __agentchatBootReady?: boolean;
  addEventListener?: (type: string, listener: (ev: unknown) => void) => void;
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  document?: {
    documentElement?: { classList?: { contains(name: string): boolean } };
  };
}

type ShellEventListener = (event: string, payload: Record<string, unknown>) => void;

let negotiated = false;
let caps: string[] = [];
let seq = 0;
const listeners = new Set<ShellEventListener>();

function win(): WindowLike | undefined {
  return (globalThis as { window?: WindowLike }).window;
}

function nextId(): string {
  seq += 1;
  return `web-${seq}-${Date.now().toString(36)}`;
}

function callNative(type: string, data?: Record<string, unknown>): ShellEnvelope | null {
  const native = win()?.AgentChatShell;
  if (!native || typeof native.post !== 'function') return null;
  try {
    const raw = native.post(encodeShellCall(type, data, nextId()));
    return parseShellEnvelope(raw);
  } catch {
    return null;
  }
}

function currentDark(): boolean | null {
  const doc = win()?.document;
  const cls = doc?.documentElement?.classList;
  if (!cls || typeof cls.contains !== 'function') return null;
  return cls.contains('dark');
}

function dispatchEvent(event: string, payload: Record<string, unknown>): void {
  for (const fn of [...listeners]) {
    try {
      fn(event, payload);
    } catch { /* 单订阅者异常不殃及 */ }
  }
}

function installReceiver(): void {
  const w = win();
  if (!w) return;
  w.__agentchatShellReceive = (raw: unknown) => {
    const env = parseShellEnvelope(raw);
    if (!env || env.type !== 'shell/event') return;
    const event = env.data?.event;
    if (typeof event !== 'string') return;
    const payload = (env.data?.payload !== null && typeof env.data?.payload === 'object')
      ? (env.data.payload as Record<string, unknown>)
      : {};
    dispatchEvent(event, payload);
  };
  if (typeof w.addEventListener === 'function') {
    // ThemeCore 每次主题落定都会派发 theme-changed（含构造期 immediate）——
    // 监听该事件即完成「主题切换主动上报」，无需修改 theme 包（无反向依赖）
    w.addEventListener('theme-changed', (ev: unknown) => {
      const theme = (ev as { detail?: { theme?: unknown } } | undefined)?.detail?.theme;
      if (theme === 'dark' || theme === 'light') {
        shellBridgeTheme(theme === 'dark');
        // 按宿主隔离原生状态镜像（cr-2155 / R9）：主题持久化脱离端口分区
        shellBridgeStateSet('theme', theme);
      }
    });
    // 色板主题变更镜像（cr-2160 / R9）
    w.addEventListener('theme-id-changed', (ev: unknown) => {
      const id = (ev as { detail?: { themeId?: unknown } } | undefined)?.detail?.themeId;
      if (typeof id === 'string' && id) shellBridgeStateSet('themeId', id);
    });
  }
}

// 最近会话上下文镜像（cr-2160 / R9）：lastContext 持久化时同步到原生按宿主
// 状态（lastConversationId 形如 `kind:id`；lastAgentId 仅 kind=agent）。
onLastContextSaved((ctx) => {
  if (ctx === null) {
    shellBridgeStateSet('lastConversationId', '');
    shellBridgeStateSet('lastAgentId', '');
    return;
  }
  shellBridgeStateSet('lastConversationId', `${ctx.kind}:${ctx.id}`);
  shellBridgeStateSet('lastAgentId', ctx.kind === 'agent' ? ctx.id : '');
});

/** 原生按宿主隔离状态读取（cr-2155）：桥不可用/键未设置返回 null */
export function shellBridgeStateGet(key: string): string | null {
  if (!shellBridgeHandshake()) return null;
  const ack = callNative('shell/state-get', { key });
  const data = ack?.data;
  if (!ack || ack.type !== 'shell/ack' || data === undefined || data.ok !== true) return null;
  const value = data.value;
  return typeof value === 'string' ? value : null;
}

/** 原生按宿主隔离状态写入（cr-2155）：白名单键，成功返回 true */
export function shellBridgeStateSet(key: string, value: string): boolean {
  if (!shellBridgeHandshake()) return false;
  const ack = callNative('shell/state-set', { key, value });
  const data = ack?.data;
  return ack?.type === 'shell/ack' && data !== undefined && data.ok === true;
}

/** 原生状态键 → localStorage 键（首次启动 localStorage 缺席时回填；cr-2155/2160） */
const STATE_RESTORE_MAP: Array<{ native: string; local: string }> = [
  { native: 'theme', local: 'agentchat.theme' },
  { native: 'themeId', local: 'agentchat.theme.id' },
  { native: 'notifyEnabled', local: 'agentchat.notify.enabled' },
  { native: 'notifyHideContent', local: 'agentchat.notify.hideContent' },
];

/**
 * 首次启动从原生按宿主状态恢复（cr-2155 / cr-2160）：仅当 localStorage 尚无
 * 对应键时回填——不覆盖 WebView 现存量，旧数据平滑迁移到原生。
 */
function restoreStateFromNative(): void {
  try {
    const ls = win()?.localStorage;
    if (!ls) return;
    for (const { native, local } of STATE_RESTORE_MAP) {
      if (ls.getItem(local) !== null) continue;
      const saved = shellBridgeStateGet(native);
      if (saved !== null && saved !== '') ls.setItem(local, saved);
    }
    // 最近会话上下文（agentchat.lastContext = {kind, id}）
    if (ls.getItem('agentchat.lastContext') === null) {
      const conv = shellBridgeStateGet('lastConversationId');
      if (conv) {
        const idx = conv.indexOf(':');
        const kind = idx > 0 ? conv.slice(0, idx) : '';
        const id = idx > 0 ? conv.slice(idx + 1) : '';
        if (id && (kind === 'single' || kind === 'group' || kind === 'agent')) {
          ls.setItem('agentchat.lastContext', JSON.stringify({ kind, id }));
        }
      } else {
        const agent = shellBridgeStateGet('lastAgentId');
        if (agent) ls.setItem('agentchat.lastContext', JSON.stringify({ kind: 'agent', id: agent }));
      }
    }
  } catch { /* 存储不可用静默 */ }
}

/** 握手（幂等）：成功缓存协商版本与能力集；桥缺席/版本不支持返回 false */
export function shellBridgeHandshake(): boolean {
  if (negotiated) return true;
  const ack = callNative('shell/handshake', {
    versions: [SHELL_BRIDGE_VERSION],
    caps: ['ready', 'theme', 'notify', 'link-state'],
  });
  if (!ack || ack.type !== 'shell/ack' || ack.v !== SHELL_BRIDGE_VERSION) return false;
  const version = Number(ack.data?.version);
  if (!Number.isFinite(version) || version < 1) return false;
  negotiated = true;
  const rawCaps = ack.data?.caps;
  caps = Array.isArray(rawCaps) ? rawCaps.filter((c): c is string => typeof c === 'string') : [];
  // 首次启动从原生按宿主状态恢复（cr-2155/2160；localStorage 缺席时才回填）
  restoreStateFromNative();
  // 握手即同步当前主题（替代 1s 主题轮询的首采）
  const dark = currentDark();
  if (dark !== null) callNative('shell/theme', { dark });
  return true;
}

/** 桥是否可用（已完成版本协商） */
export function shellBridgeAvailable(): boolean {
  return shellBridgeHandshake();
}

/** 协商得到的能力集（桥不可用为空数组） */
export function shellBridgeCaps(): string[] {
  return shellBridgeHandshake() ? [...caps] : [];
}

/** web → native：系统通知直推（壳侧去轮询直出 NotificationPresenter） */
export function shellBridgeNotify(payload: { title: string; body: string; tag: string }): boolean {
  if (!shellBridgeHandshake()) return false;
  const ack = callNative('shell/notify', {
    title: payload.title,
    body: payload.body,
    tag: payload.tag,
  });
  return ack?.type === 'shell/ack';
}

/** web → native：主题切换（状态栏跟随） */
export function shellBridgeTheme(dark: boolean): void {
  if (!shellBridgeHandshake()) return;
  callNative('shell/theme', { dark });
}

/** web → native：boot 就绪（同时保留旧全局真值兼容旧壳） */
export function shellBridgeReady(): void {
  const w = win();
  if (w) w.__agentchatBootReady = true;
  if (!shellBridgeHandshake()) return;
  callNative('shell/ready', {});
}

/** web → native：打开更新检查面板（可选能力） */
export function shellBridgeOpenUpdate(): boolean {
  if (!shellBridgeHandshake()) return false;
  const ack = callNative('shell/open-update', {});
  return ack?.type === 'shell/ack';
}

/** 订阅 native → web 事件（返回注销函数） */
export function onShellBridgeEvent(fn: ShellEventListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// 模块装载即注册接收面并尝试握手（框架层已注入 AgentChatShell 的形态下
// 前端无需显式 init；测试环境无 window 时静默跳过）
if (typeof window !== 'undefined') {
  installReceiver();
  shellBridgeHandshake();
}

export const SHELL_BRIDGE_RECEIVE_NAME = SHELL_BRIDGE_RECEIVE;
