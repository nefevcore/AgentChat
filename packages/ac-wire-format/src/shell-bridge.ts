// ============================================================
// ac-wire-format/src/shell-bridge.ts —— 移动壳桥契约纯逻辑（cr-2146）
//
// 与 Kotlin 侧 agentchat.noise.ShellBridge 同构（共享测试向量钉住字段）：
// 统一信封 {v, id, type, data}；web→native 调用类型白名单；native→web
// 事件名白名单；握手版本协商。本模块零状态（通道 bundle 内各存一份副本
// 无害），浏览器侧单例运行时住 ac-client-ui-layout/client/shellBridge.ts。
// ============================================================

export const SHELL_BRIDGE_VERSION = 1;
/** WebView 注入的 JS 接口名（window.AgentChatShell） */
export const SHELL_BRIDGE_CHANNEL = 'AgentChatShell';
/** native→web 推送入口名 */
export const SHELL_BRIDGE_RECEIVE = '__agentchatShellReceive';

export const SHELL_WEB_CALL_TYPES = [
  'shell/handshake',
  'shell/ready',
  'shell/notify',
  'shell/theme',
  'shell/open-update',
  'shell/state-get',
  'shell/state-set',
] as const;

export type ShellWebCallType = (typeof SHELL_WEB_CALL_TYPES)[number];

export const SHELL_NATIVE_EVENTS = [
  'ready',
  'theme',
  'link-state',
  'lifecycle',
  'back',
  'notify',
  'network',
] as const;

export type ShellNativeEvent = (typeof SHELL_NATIVE_EVENTS)[number];

export interface ShellEnvelope {
  v: number;
  id?: string;
  type: string;
  data?: Record<string, unknown>;
}

/** 编码 web → native 调用信封 */
export function encodeShellCall(
  type: ShellWebCallType | string,
  data?: Record<string, unknown>,
  id?: string,
): string {
  const env: ShellEnvelope = { v: SHELL_BRIDGE_VERSION, type };
  if (id !== undefined) env.id = id;
  if (data !== undefined) env.data = data;
  return JSON.stringify(env);
}

/** 解析任意方向信封；非对象 / 缺 type / 非数值 v 返回 null（宽容外部输入） */
export function parseShellEnvelope(raw: unknown): ShellEnvelope | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (obj === null || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.type !== 'string' || o.type === '') return null;
  const v = typeof o.v === 'number' && Number.isFinite(o.v) ? o.v : 0;
  const id = typeof o.id === 'string' ? o.id : undefined;
  const data = o.data !== null && typeof o.data === 'object' && !Array.isArray(o.data)
    ? (o.data as Record<string, unknown>)
    : undefined;
  return { v, id, type: o.type, data };
}

/** 版本协商：双方版本交集的最大值；无交集返回 null */
export function negotiateShellVersion(
  peerVersions: number[],
  nativeVersions: number[] = [SHELL_BRIDGE_VERSION],
): number | null {
  const native = new Set(nativeVersions);
  const common = peerVersions.filter((v) => native.has(v));
  return common.length > 0 ? Math.max(...common) : null;
}

/** native → web 事件是否合法（白名单校验） */
export function isShellNativeEvent(name: unknown): name is ShellNativeEvent {
  return typeof name === 'string' && (SHELL_NATIVE_EVENTS as readonly string[]).includes(name);
}
