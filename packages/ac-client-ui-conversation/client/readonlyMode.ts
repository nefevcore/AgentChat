// ============================================================
// ac-client-ui-conversation/client/readonlyMode.ts —— 只读会话模式开关
//（cr-2161 / S1）
//
// 单例 reactive 开关：开启后会话输入禁用（不看消息以外的写操作），
// 适合「只看不发言」场景（演示/旁观/丢机防范）。持久化 localStorage
// 单键 agentchat.readonlyMode；消费面 = ChatInput（输入禁用）与设置节。
// ============================================================
import { ref } from 'vue';

const KEY = 'agentchat.readonlyMode';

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

function read(): boolean {
  try {
    return ls()?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** 只读会话模式（单例 reactive，跨设置节/输入栏同实例） */
export const readonlyMode = ref<boolean>(read());

export function setReadonlyMode(on: boolean): void {
  readonlyMode.value = on;
  try {
    ls()?.setItem(KEY, on ? '1' : '0');
  } catch { /* ignore */ }
}
