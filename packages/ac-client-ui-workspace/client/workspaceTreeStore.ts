// ============================================================
// client/workspaceTreeStore.ts —— 工作区树域状态（M33 前端反馈）
//
// pinia store（id 'workspaceTree'——workspace 域自有）：
//   · 树数据 + 展开态 + 滚动位置：住 store 而非组件本地——aux 选区
//     volatile（区域收起/切换选区即卸载组件），树体在 store 里保活，
//     重开面板恢复原位（反馈 #2：预览跳转后回工作区保持位置）。
//   · 会话上下文定位（反馈 #1）：树基准 = 当前活跃会话上下文
//     （single > agent pair > group > 全局数据根），随上下文切换重定位；
//     per-context 记忆（树数据/展开态各自独立，切回即恢复）。
//   · 展开态跨刷新持久化：expanded 住 store 外另存 workspaceTreePrefs
//     （localStorage）——基准建册时读回，恢复链按深度序逐层懒加载
//     重铺；expand/collapse 即时写回。树数据/滚动/activePath 仍是
//     会话内瞬态（懒加载重取 + 滚动随高度变化）。
//
// 树节点 shape（TreeNode）单源住本 store（组件树消费）。
// 本 store 是数据的唯一事实源，组件只渲染 + 写回交互态。
// ============================================================
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { fetchWorkspaceTree } from './index.ts';
import { loadExpanded, saveExpanded } from './workspaceTreePrefs.ts';
import { collectFileExts } from './workspaceTreeIcons.ts';
import type { RpcClientFace } from 'ac-client-runtime';

/** 树节点（含懒加载运行时态；WorkspaceTreeNode/WorkspaceTree 消费——
 *  本 store 是 shape 单源，避免 .ts 链反向引 .vue）。文件大小不入树
 *  （前端反馈：意义不大）；预览头部尺寸由读面自带。 */
export interface TreeNode {
  name: string;
  type: 'dir' | 'file' | 'more';
  children?: TreeNode[];
}

/** 单个树基准的完整状态（数据 + 展开态 + 滚动位置） */
interface TreeContextState {
  /** 根子节点（懒加载首层） */
  root: TreeNode[];
  /** 展开的目录路径集合（相对树基准） */
  expanded: Set<string>;
  /** 树体滚动位置（px；面板卸载前快照） */
  scrollTop: number;
  /** 基准标签（服务端 root.label；空 = 前端回落「工作区」） */
  label: string;
  /** 数据加载态 */
  loading: boolean;
  error: string;
  /** 已激活文件（相对树基准路径） */
  activePath: string;
}

function freshState(): TreeContextState {
  return { root: [], expanded: new Set(), scrollTop: 0, label: '', loading: false, error: '', activePath: '' };
}

/** 建册态（含持久化展开态读回——刷新/新会话首触即回放） */
function registeredState(key: string): TreeContextState {
  return { ...freshState(), expanded: loadExpanded(key) };
}

/** per-path in-flight 守卫（双击同一目录不重复请求） */
const pendingDirs = new Set<string>();

// ── 原生关联图标（cr-833）：全局共享（跨树基准——同一 ext 图标不分基准）──

/** ext → dataURL（null = 无关联，前端回落静态表；缺席 = 未加载） */
const extIcons = ref<Record<string, string | null>>({});
/** 目录行图标（HKCR\Directory 系统文件夹图标 dataURL；null = folder 回落） */
const dirIcon = ref<string | null>(null);
/** 已请求过的 ext 集（增量差分——打开新目录才发增量请求） */
const requestedExts = new Set<string>();
let iconRpc: Pick<RpcClientFace, 'call'> | null = null;
/** 增量请求 in-flight 守卫 */
let iconLoading = false;

/** 树快照内出现的扩展名增量拉取（与已请求集差分；空差 = 零请求） */
async function ensureTreeIcons(root: readonly TreeNode[]): Promise<void> {
  if (iconRpc === null) return; // rpc 未注入（组件挂载前）——静态表回落
  if (iconLoading) return;
  const missing = [...collectFileExts(root)].filter((e) => !requestedExts.has(e));
  if (missing.length === 0) return;
  iconLoading = true;
  for (const e of missing) requestedExts.add(e);
  try {
    const r = await iconRpc.call<{ icons?: Record<string, string | null>; dirIcon?: string | null }>('workspace/assoc-icons', { exts: missing });
    if (r.icons) extIcons.value = { ...extIcons.value, ...r.icons };
    if (r.dirIcon) dirIcon.value = r.dirIcon;
  } catch {
    for (const e of missing) requestedExts.delete(e); // 失败可重试
  } finally {
    iconLoading = false;
  }
}

export const useWorkspaceTreeStore = defineStore('workspaceTree', () => {
  /** 各树基准状态（key = `${agentId}/${conversationId}` 归一形；'' = 全局） */
  const trees = ref<Partial<Record<string, TreeContextState>>>({});
  /** 当前树基准 key（由 WorkspaceTree 宿主组件按活跃会话写入） */
  const currentKey = ref('');

  const current = computed<TreeContextState>(() => trees.value[currentKey.value] ?? freshState());

  /** 基准 key 归一（会话优先，agent 兜底；两者皆空 = '' 全局） */
  function contextKey(agentId: string, conversationId: string): string {
    return conversationId ? `c:${conversationId}` : agentId ? `a:${agentId}` : '';
  }

  /** 切换/设定当前树基准（同 key 且状态在册且未出错 = 幂等；key 不在册则建空态、
   *  加载根层并重铺持久化展开态（恢复链按深度序逐层懒加载）。出错态不幂等：
   *  同 key 再入（面板收起重开 / 错误态重试钮）即重载根层——cr-1867 前幂等早退
   *  放过错误态，宿主重启期一次抖动的红字粘滞到换会话/刷新。 */
  async function setContext(agentId: string, conversationId: string): Promise<void> {
    const key = contextKey(agentId, conversationId);
    const st = trees.value[key];
    // 幂等判据 = key 相同且状态在册且未出错（初态 currentKey='' 与目标 '' 相同
    // 但无状态——不能早退，否则根层永不加载）
    if (currentKey.value === key && st && !st.error) return;
    currentKey.value = key;
    if (!st) trees.value[key] = registeredState(key);
    if (!st || st.error) {
      await loadDir(key, '', true);
      await restoreExpanded(key);
    }
  }

  /** 加载目录子项（isRoot=true 写回根层 + 驱动全局 loading/error——
   *  子目录懒加载行内占位不动整树；返回值供 expandDir 挂树） */
  async function loadDir(key: string, dirPath: string, isRoot = false): Promise<TreeNode[]> {
    const st = trees.value[key] ?? (trees.value[key] = registeredState(key));
    if (isRoot) {
      st.loading = true;
      st.error = '';
    }
    try {
      const q = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
      const ctx = key.startsWith('c:')
        ? { conversationId: key.slice(2) }
        : key.startsWith('a:')
          ? { agentId: key.slice(2) }
          : undefined;
      const d = await fetchWorkspaceTree(q, ctx);
      const children = d.children ?? [];
      if (isRoot) {
        st.root = children; // 根层写回（setContext 不接返回值——数据落 store）
        st.label = d.root?.label ?? '';
      }
      // 原生图标增量收集（cr-833）：新层 ext 差分拉取；失败静默（静态表回落）
      void ensureTreeIcons(children);
      return children;
    } catch (err: any) {
      if (isRoot) {
        st.error = err.message || String(err);
        st.root = [];
      }
      // 子目录失败：以行内占位呈现（不动整树）
      return [{ name: `加载失败：${err.message || String(err)}`, type: 'more' }];
    } finally {
      if (isRoot) st.loading = false;
    }
  }

  /** 懒加载子目录并挂到父节点（findNode 自根下钻） */
  async function expandDir(key: string, dirPath: string): Promise<void> {
    const st = trees.value[key];
    if (!st) return;
    st.expanded.add(dirPath);
    persistExpanded(st, key);
    const node = dirPath ? findNode(st.root, dirPath) : null;
    // 子层请求：节点未带 children 才发（per-path in-flight 守卫）
    if (node && node.type === 'dir' && !node.children) {
      if (pendingDirs.has(dirPath)) return;
      pendingDirs.add(dirPath);
      try {
        node.children = await loadDir(key, dirPath);
      } finally {
        pendingDirs.delete(dirPath);
      }
    }
  }

  /** rpc 注入口（WorkspaceTree 挂载时注入——store 不 import rpc 单例，保持纯 store） */
  function registerIconRpc(rpc: Pick<RpcClientFace, 'call'> | null): void {
    iconRpc = rpc;
  }

  function collapseDir(key: string, dirPath: string): void {
    const st = trees.value[key];
    if (!st) return;
    st.expanded.delete(dirPath);
    persistExpanded(st, key);
  }

  /** 展开集合写回持久层（满集合全量替换；去抖落盘见 prefs 模块） */
  function persistExpanded(st: TreeContextState, key: string): void {
    saveExpanded(key, st.expanded);
  }

  /** 刷新恢复链：持久化展开集合按深度序逐层懒加载重铺（父先子后，
   *  findNode 才逐级可寻）。恢复期并发 expandDir 会被 in-flight 守卫
   *  归一（pendingDirs 全局共享）；恢复完成后 store 集合即事实源，
   *  幽灵路径（目录已更名/删除）静默忽略——重铺找不到节点即止。 */
  async function restoreExpanded(key: string): Promise<void> {
    const st = trees.value[key];
    if (!st || st.expanded.size === 0) return;
    const byDepth = [...st.expanded].sort((a, b) => a.split('/').length - b.split('/').length);
    for (const p of byDepth) {
      const node = p ? findNode(st.root, p) : null;
      // 节点已带 children 或路径不命中（幽灵）——只补 expanded 标记
      if (!(node && node.type === 'dir' && !node.children)) continue;
      if (pendingDirs.has(p)) continue;
      pendingDirs.add(p);
      try {
        node.children = await loadDir(key, p);
      } finally {
        pendingDirs.delete(p);
      }
    }
  }

  /** 树内按路径找节点（'a/b/c' 下钻；'' = 不找——根层无节点壳） */
  function findNode(root: TreeNode[], dirPath: string): TreeNode | null {
    if (!dirPath) return null;
    let nodes = root;
    let found: TreeNode | null = null;
    for (const seg of dirPath.split('/')) {
      found = nodes.find((n) => n.name === seg && n.type === 'dir') ?? null;
      if (!found) return null;
      nodes = found.children ?? [];
    }
    return found;
  }

  /** 节点点击展开/收起（组件回调统一入口） */
  async function toggleDir(key: string, dirPath: string, isOpen: boolean): Promise<void> {
    if (isOpen) await expandDir(key, dirPath);
    else collapseDir(key, dirPath);
  }

  /** 记录滚动位置（面板卸载/滚动停点快照） */
  function saveScroll(key: string, scrollTop: number): void {
    const st = trees.value[key];
    if (st) st.scrollTop = scrollTop;
  }

  /** 记录激活文件 */
  function setActive(key: string, path: string): void {
    const st = trees.value[key];
    if (st) st.activePath = path;
  }

  return {
    trees, currentKey, current, extIcons, dirIcon,
    contextKey, setContext, loadDir, expandDir, collapseDir, toggleDir, saveScroll, setActive, findNode,
    registerIconRpc, ensureTreeIcons,
  };
});
