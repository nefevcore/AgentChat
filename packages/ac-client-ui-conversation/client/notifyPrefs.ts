// ============================================================
// ac-client-ui-conversation/client/notifyPrefs.ts —— 通知偏好（cr-2160 / R9）
//
// 两键（notifyEnabled / notifyHideContent）：localStorage 为 WebView 侧
// 即时事实源，同时镜像到安卓壳桥按宿主隔离状态（shell/state-set）——
// 端口回退/清数据不丢，多宿主各自保留。首次装配时 localStorage 缺席从
// 原生回填（壳桥握手亦做同款恢复，两条路径幂等）。
// ============================================================
import { shellBridgeStateGet, shellBridgeStateSet } from 'ac-client-ui-layout/client/api';

export interface NotifyPrefs {
  /** 通知总开关（缺省开） */
  enabled: boolean;
  /** 锁屏/后台隐藏正文（缺省关：显示消息摘要） */
  hideContent: boolean;
}

const ENABLED_KEY = 'agentchat.notify.enabled';
const HIDE_KEY = 'agentchat.notify.hideContent';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function ls(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage;
  } catch {
    return undefined;
  }
}

function readFlag(localKey: string, nativeKey: string, fallback: boolean): boolean {
  try {
    const raw = ls()?.getItem(localKey);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    const native = shellBridgeStateGet(nativeKey);
    if (native === '1' || native === 'true') {
      try { ls()?.setItem(localKey, '1'); } catch { /* ignore */ }
      return true;
    }
    if (native === '0' || native === 'false') {
      try { ls()?.setItem(localKey, '0'); } catch { /* ignore */ }
      return false;
    }
  } catch { /* 存储不可用回落缺省 */ }
  return fallback;
}

export function loadNotifyPrefs(): NotifyPrefs {
  return {
    enabled: readFlag(ENABLED_KEY, 'notifyEnabled', true),
    hideContent: readFlag(HIDE_KEY, 'notifyHideContent', false),
  };
}

export function saveNotifyPrefs(prefs: NotifyPrefs): void {
  try {
    ls()?.setItem(ENABLED_KEY, prefs.enabled ? '1' : '0');
    ls()?.setItem(HIDE_KEY, prefs.hideContent ? '1' : '0');
  } catch { /* ignore */ }
  shellBridgeStateSet('notifyEnabled', prefs.enabled ? '1' : '0');
  shellBridgeStateSet('notifyHideContent', prefs.hideContent ? '1' : '0');
}
