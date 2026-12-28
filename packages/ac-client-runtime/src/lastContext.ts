// ============================================================
// ac-client-runtime/src/lastContext.ts —— 上次会话上下文持久化（刷新恢复）
//
// 统一记录用户最后所在的会话上下文（agent pair / group / single
// 三选一，最后写入者胜），刷新后据此恢复列表选中与对话视图。
// 兼容旧散键 agentchat.lastAgent / agentchat.lastGroup（读取时
// 自动迁移）。
//
// 归属：roster/groups/singles 三个域行 client 共用的
// 浏览器持久化小件——住客户端运行时包（行 client 互不 import，跨行
// 共享件归运行时；行 client 经包级出口消费）。
// localStorage 经结构化类型访问（不引 DOM lib——本包进根 tsc 程序）。
// ============================================================

type LastContextKind = 'agent' | 'group' | 'single';

export interface LastContext {
  kind: LastContextKind;
  id: string;
}

/** 结构化 localStorage 面（jsdom/node 环境缺省 undefined——既有 try/catch 兜底） */
interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
const store: StorageLike | undefined = (globalThis as { localStorage?: StorageLike }).localStorage;

const KEY = 'agentchat.lastContext';
const LEGACY_AGENT_KEY = 'agentchat.lastAgent';
const LEGACY_GROUP_KEY = 'agentchat.lastGroup';

/** 读取上次上下文（新键优先；缺省迁移旧键 agent→group 顺序） */
export function loadLastContext(): LastContext | null {
  try {
    const raw = store?.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw);
      if ((v?.kind === 'agent' || v?.kind === 'group' || v?.kind === 'single') && typeof v.id === 'string' && v.id) {
        return v as LastContext;
      }
    }
    // 旧键迁移（一次性写入新键；保留旧键不清除，避免降级回旧版本丢状态）
    const legacyAgent = store?.getItem(LEGACY_AGENT_KEY);
    if (legacyAgent) {
      const ctx: LastContext = { kind: 'agent', id: legacyAgent };
      saveLastContext(ctx);
      return ctx;
    }
    const legacyGroup = store?.getItem(LEGACY_GROUP_KEY);
    if (legacyGroup) {
      const ctx: LastContext = { kind: 'group', id: legacyGroup };
      saveLastContext(ctx);
      return ctx;
    }
  } catch { /* 损坏/不可用：无恢复 */ }
  return null;
}

/** 上次上下文持久化观察者（cr-2160 / R9：壳桥据此镜像到原生按宿主状态） */
export type LastContextSavedListener = (ctx: LastContext | null) => void;
const savedListeners = new Set<LastContextSavedListener>();

export function onLastContextSaved(fn: LastContextSavedListener): () => void {
  savedListeners.add(fn);
  return () => { savedListeners.delete(fn); };
}

function notifySaved(ctx: LastContext | null): void {
  for (const fn of [...savedListeners]) {
    try { fn(ctx); } catch { /* 单订阅者异常不殃及持久化 */ }
  }
}

export function saveLastContext(ctx: LastContext): void {
  try { store?.setItem(KEY, JSON.stringify(ctx)); } catch { /* ignore */ }
  notifySaved(ctx);
}

/** 仅当当前记录的 kind 匹配时清除（避免跨类型误清：如选会话时触发的 deselectGroup） */
export function clearLastContextIf(kind: LastContextKind): void {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return;
    const v = JSON.parse(raw);
    if (v?.kind === kind) {
      store?.removeItem(KEY);
      notifySaved(null);
    }
  } catch { /* ignore */ }
}
