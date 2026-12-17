<script setup lang="ts">
// ============================================================
// client/FileEditsPanel.vue —— 文件编辑 aux 选区面板
//
// cr-1822 范式重构：文件版本优先（钻取式，替代 cr-86 的「抬头工具行 +
// 单文件视图」）。
//   层级 1 概览：本会话触及的文件——清单 = fileSnapshots/list 首见快照
//     （服务端事实，含新建文件）∪ 消息流编辑事件路径（快照 RPC 缺席兜底；
//     sessionFilesOf）；每行 = 基名 / 目录 / 本会话编辑次数 / 末次时刻。
//   层级 2 钻取：单文件版本列表（宿主落盘版本链 fileVersions/chain——
//     跨会话 / 跨 Agent / 外部修改；buildVersions 节点模型）+ 右侧 diff /
//     全文（fileVersions/diff|content）。
//     · 列表最新在上（git log 心智）；按「写入会话 × 写入者」分段
//       （groupVersions）；本会话段内置「本会话净变更」聚合行
//       （sessionDeltaOf：首写 parent → 末写 hash）= 默认选中；
//     · 点行 = 看该次变更（相对父版本）；「设为基准」钉住一行后点其他
//       行 = 两版对比（显式、可预期——替代原「点三下重置」隐式状态机）；
//     · 外部产生的版本（read 锚点新哈希 / 归因缺席）成行；链缺口
//       （条目 prev ≠ 前一哈希）画分隔行，diff 附注「含中间外部修改」。
//   原会话消息流重放层（按工具参数逆向重推内容）退役：内容事实源只有
//   版本链；消息流只剩路径补全与计数。
//
// 选中态语义（2026-09-23 裁决承袭）：链刷新（写工具完成 / run 收束）
// 是追加式——同下标节点哈希未变即保持用户正在看的版本。
// ============================================================
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { IconAction, Icon, Segmented, Tooltip, toastError, BusyRing } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { openLocalFile, openWith } from 'ac-client-ui-workspace/client/api';
import { useOpenWithMenu, optionsFor, effectiveMainChoice } from 'ac-client-ui-workspace/client/api';
import { OpenWithButton } from 'ac-client-ui-workspace/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { parseDialogId } from './feed.ts';
import { useFeedStore } from './feedStore.ts';
import {
  extractFileEdits, sessionFilesOf, buildVersions, groupVersions, sessionDeltaOf, timelineTruncation, fingerprint, sessionTitlesOf,
  type FileEditEvent, type VersionEntryLike, type VersionNode, type VersionGroup,
  type SessionDelta, type VersionLimits, type TimelineTruncation,
} from './fileEdits.ts';

/** 绝对路径形态（Windows 盘符 / POSIX 根）——相对路径需会话工作区上下文才能寻址 */
const ABS_PATH_RE = /^([a-zA-Z]:[\\/]|\/)/;

const feed = useFeedStore();
const ui = useUiStore();
const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;

/**
 * 会话键（快照桶键 = 版本链 conv 匹配键）：pair = 对桶键（feed 内部键即
 * conversationId 词表）、single = sid、group = 群 id——与工具执行时 loop
 * 装配的 call.conversationId 同源。
 */
const conversationId = computed<string | null>(() => {
  const id = feed.activeDialogId;
  if (!id) return null;
  const { kind: k, key } = parseDialogId(id);
  if (k === 'pair') {
    const partner = feed.activeDialog?.partner;
    return partner ? [partner, 'user'].sort().join('~') : key.replace('|', '~');
  }
  return key;
});

// ── 消息流编辑事件（防抖 250ms：analysisCore 管线随每条流式消息重算，
//    尾沿合并——流式 chunk 高频到达时面板不逐条重提）──
const eventsLive = computed(() => extractFileEdits(feed.activeDialog?.rawMessages ?? []));
const events = ref<FileEditEvent[]>([]);
let evTimer: ReturnType<typeof setTimeout> | null = null;
watch(eventsLive, (list) => {
  if (evTimer) clearTimeout(evTimer);
  evTimer = setTimeout(() => { evTimer = null; events.value = list; }, 250);
}, { immediate: true });
onBeforeUnmount(() => { if (evTimer) clearTimeout(evTimer); });
const kind = computed(() => feed.activeDialog?.kind ?? null);
/** shell 直改提示：命令造成的变更不经写工具——不在首见快照清单（链上有归因本流 shell 的条目） */
const hasShellCalls = computed(() =>
  (feed.activeDialog?.rawMessages ?? []).some((m) =>
    m.role === 'agent' && Array.isArray(m.toolCalls) &&
    (m.toolCalls as Array<{ name?: string }>).some((tc) => tc.name === 'bash' || tc.name === 'pwsh'),
  ),
);

// ── 层级 1：会话文件清单（快照路径 ∪ 事件路径）──
/** 读面推导上下文（与 ConversationView.handlePreviewFile 同口径）：
 *  会话键（single = 会话 id，pair = 对桶键）——相对路径按会话挂载工作区定位 */
const readContext = computed(() => {
  const dialog = feed.activeDialog;
  if (!dialog) return {};
  const { kind: k, key } = parseDialogId(dialog.id as never);
  if (k === 'single') return { conversationId: key };
  if (k === 'group') return {};
  const parts = key.split('|');
  if (parts.length === 2) return { conversationId: [parts[0], parts[1]].sort().join('~') };
  return {};
});

const snapshotPaths = ref<string[]>([]);
async function refreshSnapshots(): Promise<void> {
  const cid = conversationId.value;
  if (!cid || !rpc) { snapshotPaths.value = []; return; }
  try {
    const r = await rpc.call<{ snapshots?: Array<{ absPath: string }> }>('fileSnapshots/list', { conversationId: cid, metaOnly: true });
    snapshotPaths.value = Array.isArray(r.snapshots) ? r.snapshots.map((s) => s.absPath) : [];
  } catch {
    snapshotPaths.value = []; // RPC 缺席（行未装）= 事件路径兜底
  }
}
const files = computed(() => sessionFilesOf(snapshotPaths.value, events.value));
const totalFiles = computed(() => files.value.length);
const totalEdits = computed(() => events.value.filter((e) => e.ok).length);

/** 清单行本会话净变更行数（cr-1823）：按文件查链取 sessionDelta 的 from→to
 *  行数。链只能「已知路径查链」——每个文件一趟 chain RPC，清单行数即趟数：
 *  串行限流（一次一趟）避免长会话几十文件并发打宿主；失败 / 无 delta 留空。
 *  路径键缓存（会话切换重拉；写工具完成只刷钻取中的链——概览统计下次进入时刷新）。 */
const deltaStats = ref<Map<string, { added: number; removed: number }>>(new Map());
const deltaFailed = ref<Set<string>>(new Set());
let deltaSeq = 0;
async function refreshDeltaStats(): Promise<void> {
  const seq = ++deltaSeq;
  deltaStats.value = new Map();
  deltaFailed.value = new Set();
  if (!rpc) return;
  for (const entry of files.value) {
    if (seq !== deltaSeq) return; // 会话切换 / 清单重拉——停手
    const key = entry.path.replace(/\\/g, '/');
    try {
      const abs = ABS_PATH_RE.test(entry.path) ? entry.path.replace(/\\/g, '/') : null;
      const r = await rpc.call<{ pathKey: string; entries?: VersionEntryLike[] }>(
        'fileVersions/chain',
        abs !== null ? { absPath: abs } : { path: entry.path, ...readContext.value },
      );
      if (seq !== deltaSeq) return;
      const d = sessionDeltaOf(buildVersions(Array.isArray(r.entries) ? r.entries : [], conversationId.value));
      if (d === null) continue;
      if (d.from === null) {
        // 本会话新建：全文皆新增——拉终版数行
        const c = await rpc.call<{ available: boolean; content?: string }>('fileVersions/content', { pathKey: r.pathKey, hash: d.to });
        if (seq !== deltaSeq) return;
        const lines = c.available ? (c.content ?? '').split('\n').length - ((c.content ?? '').endsWith('\n') ? 1 : 0) : 0;
        deltaStats.value.set(key, { added: lines, removed: 0 });
        continue;
      }
      const x = await rpc.call<{ available: boolean; added?: number; removed?: number }>(
        'fileVersions/diff', { pathKey: r.pathKey, from: d.from, to: d.to },
      );
      if (seq !== deltaSeq) return;
      if (x.available) deltaStats.value.set(key, { added: x.added ?? 0, removed: x.removed ?? 0 });
      else deltaFailed.value.add(key);
    } catch {
      deltaFailed.value.add(key);
    }
  }
}
function statOfPath(path: string): { added: number; removed: number } | null {
  return deltaStats.value.get(path.replace(/\\/g, '/')) ?? null;
}
/** 会话标题映射（他会话段头：用户认标题不认键）——single 会话的 conv = singles id */
const sessionTitles = ref<Map<string, string>>(new Map());
async function refreshSessionTitles(): Promise<void> {
  if (!rpc) return;
  try {
    const r = await rpc.call<{ singles?: Array<{ id: string; title?: string }> }>('singles/list', { limit: 500 });
    sessionTitles.value = sessionTitlesOf(r.singles ?? []);
  } catch { /* RPC 缺席 = 段头回落键 */ }
}
watch(conversationId, () => void refreshSessionTitles(), { immediate: true });
function convLabel(conv: string | null): string {
  if (conv === null) return '';
  return sessionTitles.value.get(conv) ?? conv;
}

// ── 钻取 ──
const drillPath = ref<string | null>(null);
const drillEntry = computed(() => files.value.find((f) => f.path === drillPath.value) ?? null);
function drill(path: string): void { drillPath.value = path; }
function back(): void { drillPath.value = null; }
// 清单项消失（会话切换 / 快照刷新）→ 回概览
watch(drillEntry, (e) => { if (!e && drillPath.value !== null) drillPath.value = null; });
// 清单行本会话 +N/-N：概览层可见时才拉（钻取中不刷；回概览再拉）——
// 置于 drillPath 声明之后（immediate watch 读它，前置即 TDZ）
watch([files, drillPath, conversationId], ([, drill]) => {
  if (drill === null && files.value.length > 0) void refreshDeltaStats();
  else deltaSeq++; // 不可见即作废在途
}, { immediate: true });

// ── 层级 2：版本链 ──
interface Chain {
  pathKey: string;
  nodes: VersionNode[];
  groups: VersionGroup[];
  delta: SessionDelta | null;
  limits: VersionLimits;
  truncation: TimelineTruncation;
  /** 链上条目总数（含被跳过的 read 观察锚点——节点空而有条目 = 只有读取） */
  rawCount: number;
}
const chain = ref<Chain | null>(null);
const chainFailed = ref(false);
const chainLoading = ref(false);
let chainSeq = 0;

/** 选中态：delta = 本会话净变更；node = 某版（base null = 相对父版本，否则相对钉住的基准） */
type Sel = { kind: 'delta' } | { kind: 'node'; index: number; base: number | null } | null;
const sel = ref<Sel>(null);
/** 钉住的对比基准（节点下标）——粘性（cr-1823）：钉住后连续对比多行，
 *  再点基准行 / Esc / 提示条 ✕ 解除（VS Code「Compare with Selected」语义） */
const baseIdx = ref<number | null>(null);
/** 右栏模式：false = 变更（diff）；true = 全文 */
const fullText = ref(false);

function defaultSel(): Sel {
  const c = chain.value;
  if (!c || c.nodes.length === 0) return null;
  return c.delta !== null ? { kind: 'delta' } : { kind: 'node', index: c.nodes.length - 1, base: null };
}

/** 拉取钻取文件的版本链（路径口径与宿主 fileVersions/chain 一致：绝对形态直传；
 *  相对形态带会话上下文由宿主按挂载工作区定位） */
async function refreshChain(): Promise<void> {
  const path = drillPath.value;
  const seq = ++chainSeq;
  if (!rpc || !path) { chain.value = null; chainFailed.value = false; chainLoading.value = false; return; }
  chainLoading.value = chain.value === null || chainFailed.value;
  const abs = ABS_PATH_RE.test(path) ? path.replace(/\\/g, '/') : null;
  try {
    const r = await rpc.call<{ pathKey: string; entries?: VersionEntryLike[]; limits: VersionLimits }>(
      'fileVersions/chain',
      abs !== null ? { absPath: abs } : { path, ...readContext.value },
    );
    if (seq !== chainSeq) return; // 钻取文件已换——丢弃迟到响应
    const entries = Array.isArray(r.entries) ? r.entries : [];
    const nodes = buildVersions(entries, conversationId.value);
    // 选中态保持：同下标节点哈希未变（链追加式——刷新不抢用户正在看的版本）
    const sameAt = (i: number | null): boolean => i !== null && chain.value?.nodes[i]?.hash === nodes[i]?.hash;
    const prevSel = sel.value;
    const prevBase = baseIdx.value;
    chain.value = {
      pathKey: r.pathKey, nodes, groups: groupVersions(nodes), delta: sessionDeltaOf(nodes),
      limits: r.limits, truncation: timelineTruncation(entries, r.limits), rawCount: entries.length,
    };
    chainFailed.value = false;
    chainLoading.value = false;
    baseIdx.value = sameAt(prevBase) ? prevBase : null;
    if (prevSel?.kind === 'node' && sameAt(prevSel.index)) {
      sel.value = { kind: 'node', index: prevSel.index, base: prevSel.base !== null && sameAt(prevSel.base) ? prevSel.base : null };
    } else if (prevSel?.kind === 'delta' && chain.value.delta !== null) {
      sel.value = { kind: 'delta' };
    } else {
      sel.value = defaultSel();
    }
  } catch {
    if (seq !== chainSeq) return;
    chain.value = null; chainFailed.value = true; chainLoading.value = false;
  }
}
watch([drillPath, conversationId], ([, cid], [, prevCid]) => {
  if (cid !== prevCid) drillPath.value = null; // 会话切换 → 回概览（同一路径在新会话下的链无意义再拉）
  baseIdx.value = null; fullText.value = false; sel.value = null;
  if (drillPath.value === null) { chain.value = null; chainSeq++; chainFailed.value = false; chainLoading.value = false; return; }
  chain.value = null; chainFailed.value = false;
  void refreshChain();
}, { immediate: true });
watch(conversationId, () => void refreshSnapshots(), { immediate: true });

// 收束/落盘刷新：run 收束（loop/after-run）+ 写工具执行完毕（tool/after-execute
// ——快照 / 链按工具落盘，本会话写工具完成即刻可见）。事件均带会话键，异会话跳过。
const offEvents = rpc?.onEvent((type: string, args: unknown[]) => {
  const cid = (args[0] as { conversationId?: string } | undefined)?.conversationId;
  if (!cid || cid !== conversationId.value) return;
  if (type === 'tool/after-execute') {
    const name = (args[0] as { name?: string } | undefined)?.name ?? '';
    if (name !== 'write' && name !== 'edit' && name !== 'str_replace_editor') return;
  } else if (type !== 'loop/after-run') {
    return;
  }
  void refreshSnapshots();
  if (drillPath.value !== null) void refreshChain();
}) ?? (() => undefined);
onBeforeUnmount(() => offEvents());

// ── 选中交互 ──
function clickNode(i: number): void {
  const b = baseIdx.value;
  if (b === null) { sel.value = { kind: 'node', index: i, base: null }; return; }
  if (i === b) { baseIdx.value = null; sel.value = { kind: 'node', index: i, base: null }; return; } // 点基准行 = 取消
  sel.value = { kind: 'node', index: i, base: b }; // 基准保持——可继续点其他行对比
}
/** 钉住 / 再点已钉行 = 解除（pin 钮常驻，cr-1824——v-if 切换曾致行高突变） */
function pinBase(i: number): void { baseIdx.value = baseIdx.value === i ? null : i; }
function unpinBase(): void { baseIdx.value = null; }
function selectDelta(): void { baseIdx.value = null; sel.value = { kind: 'delta' }; }
// Esc 取消基准（仅钉住期间监听；不 preventDefault——不抢弹层 / 输入件的 Esc）
function onKey(e: KeyboardEvent): void { if (e.key === 'Escape' && baseIdx.value !== null) baseIdx.value = null; }
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

/** 步进：node = 游标 ±1（基准保持；+1 = 更新）；delta → +1 展开到首个本会话写入 */
function step(dir: 1 | -1): void {
  const c = chain.value;
  const s = sel.value;
  if (!c) return;
  if (s?.kind === 'node') {
    const n = s.index + dir;
    if (n < 0 || n >= c.nodes.length) return;
    sel.value = { kind: 'node', index: n, base: s.base };
    return;
  }
  if (s?.kind === 'delta' && dir === 1 && c.delta) sel.value = { kind: 'node', index: c.delta.writes[0], base: null };
}
function stepDisabled(dir: 1 | -1): boolean {
  const c = chain.value;
  const s = sel.value;
  if (!c || !s) return true;
  if (s.kind === 'node') return dir < 0 ? s.index === 0 : s.index >= c.nodes.length - 1;
  return dir < 0 ? true : c.delta === null;
}

// ── 右窗格：比对区间 → diff / 全文 ──
/** 比对区间（from null = 无基准版本——全文皆新增） */
const range = computed<{ from: string | null; to: string } | null>(() => {
  const c = chain.value;
  const s = sel.value;
  if (!c || !s) return null;
  if (s.kind === 'delta') return c.delta ? { from: c.delta.from, to: c.delta.to } : null;
  const n = c.nodes.at(s.index);
  if (!n) return null;
  const base = s.base !== null ? c.nodes[s.base] : null;
  return { from: base ? base.hash : n.parent, to: n.hash };
});
const toNode = computed(() => {
  const r = range.value;
  return r ? chain.value?.nodes.find((n) => n.hash === r.to) ?? null : null;
});

type PaneKind = 'diff' | 'content' | 'added' | 'unavailable';
interface Pane { kind: PaneKind; text: string; added: number; removed: number; note: string }
const NONE_PANE: Pane = { kind: 'unavailable', text: '', added: 0, removed: 0, note: '' };
const pane = ref<Pane>(NONE_PANE);
const paneLoading = ref(false);
const paneCache = new Map<string, Pane>();
const contentCache = new Map<string, string>();
let paneSeq = 0;

/** 比对附注（读面诚实性）：净变更区间穿插了非本会话变更 / 单版基准不连续 */
const rangeNote = computed(() => {
  const c = chain.value;
  const s = sel.value;
  if (!c || !s) return '';
  if (s.kind === 'delta') return c.delta && c.delta.interleaved > 0 ? `区间内含 ${c.delta.interleaved} 处非本会话变更` : '';
  const n = c.nodes.at(s.index);
  return n && !n.contiguous && s.base === null ? '含中间未归因的外部修改' : '';
});

const paneKey = computed<string | null>(() => {
  const c = chain.value;
  const r = range.value;
  if (!c || !r) return null;
  return `${c.pathKey}:${r.from ?? ''}:${r.to}:${fullText.value ? 'full' : 'diff'}`;
});

/** 版本全文（缓存；null = 未留档） */
async function contentOf(pathKey: string, hash: string): Promise<string | null> {
  if (!rpc) return null;
  const k = pathKey + ':' + hash;
  const hit = contentCache.get(k);
  if (hit !== undefined) return hit;
  const r = await rpc.call<{ available: boolean; content?: string }>('fileVersions/content', { pathKey, hash });
  if (!r.available) return null;
  if (contentCache.size >= 100) contentCache.delete(contentCache.keys().next().value as string);
  contentCache.set(k, r.content ?? '');
  return r.content ?? '';
}

watch(paneKey, (key) => void loadPane(key), { immediate: true });
async function loadPane(key: string | null): Promise<void> {
  const c = chain.value;
  const r = range.value;
  if (!key || !c || !r || !rpc) { pane.value = NONE_PANE; paneLoading.value = false; return; }
  const seq = ++paneSeq;
  const cached = paneCache.get(key);
  if (cached !== undefined) { pane.value = cached; paneLoading.value = false; return; }
  const target = toNode.value;
  if (!target || !target.blob) {
    pane.value = { ...NONE_PANE, note: '内容未留档——该版本写入时超出留存上限或为二进制，只记录了内容哈希' };
    paneLoading.value = false;
    return;
  }
  paneLoading.value = true;
  const put = (p: Pane): void => {
    if (paneCache.size >= 100) paneCache.delete(paneCache.keys().next().value as string);
    paneCache.set(key, p);
    pane.value = p;
    paneLoading.value = false;
  };
  try {
    if (fullText.value) {
      const text = await contentOf(c.pathKey, r.to);
      if (seq !== paneSeq) return;
      put(text === null ? { ...NONE_PANE, note: '内容未留档' } : { kind: 'content', text, added: 0, removed: 0, note: '' });
      return;
    }
    if (r.from === null) {
      // 无基准版本（本会话新建 / 链首）——全文皆新增
      const text = await contentOf(c.pathKey, r.to);
      if (seq !== paneSeq) return;
      const lines = text === null ? 0 : text.split('\n').length;
      put(text === null ? { ...NONE_PANE, note: '内容未留档' }
        : { kind: 'added', text, added: lines, removed: 0, note: sel.value?.kind === 'delta' ? '本会话新建——全文皆新增' : '' });
      return;
    }
    const d = await rpc.call<{ available: boolean; diff?: string; added?: number; removed?: number }>(
      'fileVersions/diff', { pathKey: c.pathKey, from: r.from, to: r.to },
    );
    if (seq !== paneSeq) return;
    if (d.available) { put({ kind: 'diff', text: d.diff ?? '', added: d.added ?? 0, removed: d.removed ?? 0, note: '' }); return; }
    // 基准内容未留档（外部修改后的中间态只记哈希）——回落终版全文
    const text = await contentOf(c.pathKey, r.to);
    if (seq !== paneSeq) return;
    put(text === null ? { ...NONE_PANE, note: '内容未留档' }
      : { kind: 'content', text, added: 0, removed: 0, note: '基准版本内容未留档——显示该版全文' });
  } catch {
    if (seq === paneSeq) { pane.value = NONE_PANE; paneLoading.value = false; }
  }
}

/** 右窗格标签（所看版本的名——时间 + 身份，不用会漂的序号） */
const paneLabel = computed(() => {
  const c = chain.value;
  const s = sel.value;
  if (!c || !s) return '';
  // 全文模式只显目标版本（全文不是对比——基准不进标签）
  if (fullText.value) {
    if (s.kind === 'delta') return `本会话终版 · ${timeLabel(toNode.value?.ts ?? 0)} · 全文`;
    const n = c.nodes.at(s.index);
    return n ? `${toolLabel(n)} · ${timeLabel(n.ts)} · 全文` : '';
  }
  if (s.kind === 'delta') return `本会话净变更 · ${c.delta?.writes.length ?? 0} 次写入`;
  const n = c.nodes.at(s.index);
  const b = s.base !== null ? c.nodes.at(s.base) : undefined;
  if (!n) return '';
  if (b) return `${timeLabel(b.ts)} → ${timeLabel(n.ts)}`;
  return `${toolLabel(n)} · ${timeLabel(n.ts)}`;

});

// ── 左列表：分组视图（最新在上）──
interface GroupView { group: VersionGroup; nodes: VersionNode[]; day: string }
const groupViews = computed<GroupView[]>(() => {
  const c = chain.value;
  if (!c) return [];
  return c.groups.slice().reverse().map((g) => ({
    group: g,
    nodes: c.nodes.slice(g.first, g.last + 1).reverse(),
    day: dayLabel(c.nodes[g.first].ts),
  }));
});
/** 段头（他会话段）：会话标题优先（用户认标题不认键，cr-1823）——single 会话
 *  经 singles/list 标题映射；对桶 / 群 / 查不到回落键原形；写入者另起一行 */
function groupTitle(g: VersionGroup): string {
  if (g.kind === 'external') return '外部修改';
  if (g.inCurrentSession) return '本会话';
  return convLabel(g.conv) || '未知会话';
}
/** 段头副文 = 写入者（外部段无） */
function groupSub(g: VersionGroup): string {
  return g.kind === 'external' ? '' : g.agentName ?? g.agent ?? '';
}
function rowClass(n: VersionNode): Record<string, boolean> {
  return {
    'in-session': n.inCurrentSession,
    external: n.kind === 'external',
    'is-selected': sel.value?.kind === 'node' && sel.value.index === n.index,
    // 基准 = 锚定项 → kit 树行「当前项」配方（.ui-row--tree.is-active = primary-light）
    'is-active': baseIdx.value === n.index,
  };
}
function rowTitle(n: VersionNode): string {
  const who = n.kind === 'external' ? '外部产生的版本' : `${n.agentName ?? n.agent}（${n.conv ?? '?'}）`;
  const stat = n.added === null || n.removed === null ? '' : ` · +${n.added}/-${n.removed}`;
  return `${timeLabel(n.ts)} · ${who} · ${toolLabel(n)}${stat}`;
}
/** GC 截断 / 保留期标注（读面诚实性——cr-1664 方案 A：接受截断、如实标注） */
const tlNotes = computed(() => {
  const c = chain.value;
  if (!c) return [];
  const out: string[] = [];
  if (c.truncation.expiresInDays !== null) out.push(`整条版本链 ${c.truncation.expiresInDays} 天后超出保留期（${c.limits.maxAgeDays} 天）被清理`);
  return out;
});

/** 版本列表滚动到选中行（步进 / 刷新后游标可见） */
const listEl = ref<HTMLElement | null>(null);
watch(sel, async () => {
  await nextTick();
  const i = sel.value?.kind === 'node' ? sel.value.index : null;
  if (i === null || !listEl.value) return;
  listEl.value.querySelector(`[data-idx="${i}"]`)?.scrollIntoView({ block: 'nearest' });
});

// ── diff 行解析（generateDiffString 输出：'- 12 内容' / '+ 12 内容' / '  12 内容' / '...'）
interface DiffLine { kind: 'add' | 'del' | 'ctx' | 'sep' | 'plain'; sign: string; num: string; text: string }
const DIFF_LINE_RE = /^([+\- ]) (\d+)(?: (.*))?$/;
function parseDiffLine(raw: string): DiffLine {
  // CRLF 文件：split('\n') 后行尾残留 '\r'——先剥（否则正则失配全落容错分支）
  const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  if (line === '...') return { kind: 'sep', sign: '', num: '', text: line };
  const m = DIFF_LINE_RE.exec(line);
  if (m) {
    const sign = m[1] === ' ' ? '' : m[1];
    return { kind: sign === '+' ? 'add' : sign === '-' ? 'del' : 'ctx', sign, num: m[2], text: String(m[3]) }; // 可选组缺席时 exec 得 null——String() 归空串
  }
  return { kind: 'ctx', sign: '', num: '', text: line }; // 非约定格式（容错）：整行入正文列
}
const lines = computed<DiffLine[]>(() => {
  const p = pane.value;
  if (p.kind === 'diff') return p.text.split('\n').map(parseDiffLine);
  if (p.kind === 'content' || p.kind === 'added') {
    return p.text.split('\n').map((text, i): DiffLine => ({ kind: p.kind === 'added' ? 'add' : 'plain', sign: p.kind === 'added' ? '+' : '', num: String(i + 1), text }));
  }
  return [];
});
/** 行号列宽：按渲染行最大行号位数动态（定宽在多位数下溢出与正文重叠）。
 *  全局 border-box：width 须含 padding(6+10) + border(1)，数字净宽 N×1ch 之外补 17px 常量 */
const NUM_COL_EXTRA_PX = 17;
const numColWidth = computed(() => {
  let max = 0;
  for (const l of lines.value) if (l.num.length > max) max = l.num.length;
  return `calc(${Math.max(max, 2)}ch + ${NUM_COL_EXTRA_PX}px)`;
});

const TOOL_LABEL: Record<string, string | undefined> = { write: '写入', edit: '编辑', str_replace_editor: '替换', pwsh: 'shell 命令', bash: 'shell 命令' };
function toolLabel(n: VersionNode): string {
  if (n.kind === 'external') return '外部版本';
  return (n.tool !== null ? TOOL_LABEL[n.tool] : undefined) ?? n.tool ?? '编辑';
}
function baseName(p: string): string { return p.split(/[/\\]/).pop() || p; }
function dirName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx > 0 ? p.slice(0, idx + 1) : '';
}
const pad2 = (v: number): string => String(v).padStart(2, '0');
/** 日期标签：当年 MM-DD；跨年附年 */
function dayLabel(ts: number): string {
  const d = new Date(ts);
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}-${md}`;
}
/** 时刻标签：当天只显时分；跨天附月日；跨年附年 */
function timeLabel(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${dayLabel(ts)} ${hm}`;
}

// ── 本地打开（系统默认程序；服务端按会话 / Agent 工作区基准定位路径）──
const openState = ref<'idle' | 'opening' | 'error'>('idle');
/** 该文件最近一次成功编辑的执行者（打开时的 Agent 上下文） */
function agentOfPath(path: string): string {
  const key = path.replace(/\\/g, '/');
  return [...events.value].reverse().find((e) => e.ok && e.path.replace(/\\/g, '/') === key && e.agentId)?.agentId ?? '';
}
// 「打开方式」菜单（cr-829）：与预览面板 / 工作区树共享清单与记住的选择
const menu = useOpenWithMenu();
onMounted(() => { if (rpc) void menu.load(rpc); });
const openOptions = computed(() => optionsFor('file', menu.targets.value));
const chosenId = computed(() => effectiveMainChoice('file', menu.targets.value, menu.remembered.value));

async function openLocally(id = chosenId.value): Promise<void> {
  const path = drillPath.value;
  if (!rpc || !path || openState.value === 'opening') return;
  openState.value = 'opening';
  let errMsg = '';
  try {
    const agent = agentOfPath(path);
    const c = { ...readContext.value, ...(agent ? { agentId: agent } : {}) };
    const r = id === '' ? await openLocalFile(path, c, rpc) : await openWith(id, path, c, rpc);
    if (r.error) errMsg = r.error;
    else openState.value = 'idle';
  } catch (err: any) {
    errMsg = err?.message ?? String(err);
  }
  if (errMsg) {
    openState.value = 'error';
    toastError(`打开失败：${errMsg}`, { key: 'open-local', duration: 4000 });
  }
}
/** 弹层换默认应用（只持久化选择，不触发打开——dsh 分体语义） */
function openWithChoice(id: string): void { menu.persistChoice(id); }

// ── 复制（右栏所见版本的全文；copied / error 态 2s 复位）──
const copyState = ref<'idle' | 'copied' | 'error'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
function flashCopy(state: 'copied' | 'error'): void {
  copyState.value = state;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copyState.value = 'idle'; }, 2000);
}
async function copyVersion(): Promise<void> {
  const c = chain.value;
  const r = range.value;
  if (!c || !r) return;
  const text = await contentOf(c.pathKey, r.to);
  if (text === null) { flashCopy('error'); return; }
  navigator.clipboard.writeText(text).then(() => flashCopy('copied'), () => flashCopy('error'));
}
onBeforeUnmount(() => { if (copyTimer) clearTimeout(copyTimer); });

/** diff 自动换行（缺省关 = 横向滚动——与预览页代码视图同语义；深行对照时开启软换行） */
const wrap = ref(false);
const MODES = [{ id: 'diff', label: '变更' }, { id: 'full', label: '全文' }];
</script>

<template>
  <div class="fe-panel">
    <div class="fe-head">
      <span class="fe-title">文件编辑</span>
      <span class="fe-ctx">
        <template v-if="kind === 'group'">群聊视角<template v-if="totalFiles > 0"> · {{ totalFiles }} 个文件</template></template>
        <template v-else-if="totalFiles > 0">{{ totalFiles }} 个文件 · {{ totalEdits }} 次编辑</template>
        <template v-else>当前会话</template>
      </span>
      <!-- 关闭面板（区域级收起；keepAlive 选区——重开恢复状态）。与 FilePreviewPanel
           头部关闭钮同语义：ui.auxVisible=false -->
      <Tooltip text="关闭面板" placement="bottom">
        <IconAction icon="x" label="关闭面板" :size="14" suppress-title @click="ui.auxVisible = false" />
      </Tooltip>
    </div>

    <div class="fe-body">
      <!-- 空态 -->
      <div v-if="totalFiles === 0" class="fe-empty">
        <Icon name="file-diff" :size="28" />
        <p>本会话暂无文件编辑记录</p>
        <p class="fe-empty-sub">Agent 使用 write / edit / str_replace_editor 修改文件时会在此汇总</p>
      </div>

      <!-- 层级 1：文件概览（本会话触及的文件） -->
      <template v-else-if="!drillEntry">
        <div class="fe-list-hint">本会话触及的文件 · 点开查看版本变迁</div>
        <div class="fe-file-list">
          <div
            v-for="f in files"
            :key="f.path"
            class="fe-file-row ui-row"
            role="button"
            tabindex="0"
            :title="f.path"
            @click="drill(f.path)"
            @keydown.enter.prevent="drill(f.path)"
            @keydown.space.prevent="drill(f.path)"
          >
            <Icon name="file" :size="14" class="fe-file-icon" />
            <span class="fe-file-name">{{ baseName(f.path) }}</span>
            <span class="fe-file-dir">{{ dirName(f.path) }}</span>
            <span v-if="statOfPath(f.path)" class="fe-tl-stat" :title="'本会话净变更行数'"><span class="fe-add-num">+{{ statOfPath(f.path)!.added }}</span><span class="fe-del-num">/-{{ statOfPath(f.path)!.removed }}</span></span>
            <span class="fe-file-meta">
              <span v-if="f.edits > 0">{{ f.edits }} 次</span>
              <span v-else class="fe-file-nocount">快照</span>
              <span v-if="f.lastAt > 0" class="fe-file-time">{{ timeLabel(f.lastAt) }}</span>
            </span>
          </div>
        </div>
        <div v-if="hasShellCalls" class="fe-shell-note">本会话还执行过 shell 命令——shell 直接改动的文件不在上方清单，其版本记录在相关文件的版本列表内</div>
      </template>

      <!-- 层级 2：单文件版本列表 + diff / 全文 -->
      <template v-else>
        <div class="fe-toolbar">
          <Tooltip text="返回文件列表" placement="bottom">
            <IconAction icon="arrow-left" label="返回文件列表" :size="13" suppress-title @click="back" />
          </Tooltip>
          <span class="fe-drill-name" :title="drillEntry.path">{{ baseName(drillEntry.path) }}</span>
          <span class="fe-view-nav">
            <Tooltip text="更新的版本" placement="top">
              <IconAction icon="chevron-up" label="更新的版本" :size="13" suppress-title :disabled="stepDisabled(1)" @click="step(1)" />
            </Tooltip>
            <Tooltip text="更早的版本" placement="top">
              <IconAction icon="chevron-down" label="更早的版本" :size="13" suppress-title :disabled="stepDisabled(-1)" @click="step(-1)" />
            </Tooltip>
          </span>
          <Tooltip :text="wrap ? '自动换行：开 · 点击关闭' : '自动换行：关 · 点击开启'" placement="bottom">
            <IconAction icon="wrap-text" label="自动换行" :size="14" suppress-title :class="{ on: wrap }" @click="wrap = !wrap" />
          </Tooltip>
          <!-- 复制右栏所见版本的全文（copied 态绿勾 2s） -->
          <Tooltip :text="copyState === 'copied' ? '已复制' : copyState === 'error' ? '复制失败' : '复制该版本全文'" placement="bottom">
            <IconAction
              :icon="copyState === 'copied' ? 'check' : copyState === 'error' ? 'alert-circle' : 'copy'"
              label="复制该版本全文"
              :size="14"
              suppress-title
              :class="{ ok: copyState === 'copied', error: copyState === 'error' }"
              @click="copyVersion"
            />
          </Tooltip>
          <!-- 打开方式（cr-829 分体形态）：主按钮 = 用记住的应用立即打开；箭头 = 换默认应用 -->
          <OpenWithButton
            :options="openOptions"
            :model-value="chosenId"
            :state="openState"
            action="打开"
            @open="openLocally(chosenId)"
            @select="openWithChoice"
          />
        </div>
        <div class="fe-meta">
          <span class="fe-file-path" :title="drillEntry.path">{{ drillEntry.path }}</span>
          <span v-if="chain" class="fe-count">{{ chain.nodes.length }} 版<template v-if="chain.delta"> · 本会话写入 {{ chain.delta.writes.length }} 次</template></span>
        </div>

        <div v-if="chainFailed" class="fe-tl-hint">无法读取版本链——文件路径无法定位到磁盘（相对路径需会话工作区上下文）</div>
        <div v-else-if="!chain" class="fe-tl-hint"><BusyRing :label="chainLoading ? '读取版本链' : ''" /></div>
        <div v-else-if="chain.nodes.length === 0" class="fe-tl-hint">
          <template v-if="chain.rawCount > 0">此文件只有读取记录，尚无版本</template>
          <template v-else>暂无版本链——自文件首次被工具写入起记录</template>
        </div>
        <!-- 双栏：左版本列表（最新在上）+ 右 diff。窄面板（<560px）上下堆叠 -->
        <div v-else class="fe-timeline" :class="{ stacked: ui.auxWidth < 560 }">
          <!-- 左栏 = 固定头（净变更一键还原 + 钉住提示）+ 滚动列表（cr-1824：
               聚合行原在列表内随段滚动——滚到深处即不可见） -->
          <div class="fe-tl-side">
            <div class="fe-tl-side-head">
              <div
                v-if="chain.delta"
                class="fe-tl-delta ui-row ui-row--tree"
                :class="{ 'is-selected': sel?.kind === 'delta' }"
                role="button"
                tabindex="0"
                title="本会话全部写入的净效果：首个写入前的版本 → 最后一次写入的版本"
                @click="selectDelta"
                @keydown.enter.prevent="selectDelta"
                @keydown.space.prevent="selectDelta"
              >
                <span class="fe-tl-delta-label">本会话净变更</span>
                <span class="ui-badge dim">{{ chain.delta.writes.length }} 次</span>
              </div>
              <div v-if="baseIdx !== null" class="fe-tl-pin-hint">
                基准 {{ chain ? fingerprint(chain.nodes[baseIdx]?.hash ?? '') : '' }}——点其他版本对比，Esc 取消
                <IconAction icon="x" label="取消基准" :size="12" suppress-title @click="unpinBase" />
              </div>
            </div>
          <div ref="listEl" class="fe-tl-list">
            <div v-for="note in tlNotes" :key="note" class="fe-tl-note">{{ note }}</div>
            <template v-for="g in groupViews" :key="g.group.first">
              <div class="fe-tl-group-head" :class="{ 'in-session': g.group.inCurrentSession, external: g.group.kind === 'external' }">
                <span class="fe-tl-group-title" :title="groupTitle(g.group)">{{ groupTitle(g.group) }}<template v-if="groupSub(g.group)"> · {{ groupSub(g.group) }}</template></span>
                <span class="fe-tl-group-day">{{ g.day }}</span>
                <span class="ui-badge dim">{{ g.group.last - g.group.first + 1 }}</span>
              </div>
              <template v-for="n in g.nodes" :key="n.index">
                <div
                  class="fe-tl-row ui-row ui-row--tree"
                  :class="rowClass(n)"
                  :data-idx="n.index"
                  role="button"
                  tabindex="0"
                  :title="rowTitle(n)"
                  @click="clickNode(n.index)"
                  @keydown.enter.prevent="clickNode(n.index)"
                  @keydown.space.prevent="clickNode(n.index)"
                >
                  <div class="fe-tl-l1">
                    <span class="fe-tl-time">{{ timeLabel(n.ts) }}</span>
                    <span class="fe-tl-tool">{{ toolLabel(n) }}</span>
                    <span v-if="n.added !== null && n.removed !== null" class="fe-tl-stat"><span class="fe-add-num">+{{ n.added }}</span><span class="fe-del-num">/-{{ n.removed }}</span></span>
                    <span v-if="!n.blob" class="fe-tl-noblob">未留档</span>
                    <!-- 对比标记（本行正与基准比：行尾 vs 标注） -->
                    <span v-if="sel?.kind === 'node' && sel.index === n.index && sel.base !== null" class="fe-tl-base-from">vs {{ timeLabel(chain.nodes[sel.base].ts) }}</span>
                    <!-- 钉住基准：常驻（IconAction 根 button 自带 click.stop——不冒泡到行点击；禁用事件修饰符，cr-1664）；
                         已钉行 = 激活态 + 行底色（cr-1824——v-if 切换致行高突变） -->
                    <IconAction class="fe-tl-pin" :class="{ on: baseIdx === n.index }" icon="target" :label="baseIdx === n.index ? '取消基准' : '设为对比基准'" :size="12" suppress-title @click="pinBase(n.index)" />
                  </div>
                  <div v-if="n.kind === 'external'" class="fe-tl-l2">{{ n.observedBy ? `由 ${n.observedBy} 读取时发现` : '写入者未归因' }}</div>
                  <div class="fe-tl-l2"><span class="fe-tl-fp" title="内容指纹（哈希前 8 位）">{{ fingerprint(n.hash) }}</span></div>
                </div>
                <!-- 链缺口：此版之前有未归因的外部修改（列表最新在上——分隔画在行下） -->
                <div v-if="!n.contiguous" class="fe-tl-gap">外部修改（未归因）</div>
              </template>
            </template>
            <div v-if="chain.truncation.capped" class="fe-tl-note fe-tl-foot">更早的版本已超出保留上限（{{ chain.limits.keepPerFile }} 版）被清理</div>
          </div>
          </div>

          <div class="fe-tl-pane">
            <div class="fe-diff-meta">
              <span class="fe-view-label">{{ paneLabel }}</span>
              <span class="fe-pane-tools">
                <span v-if="pane.kind === 'diff' || pane.kind === 'added'" class="fe-diff-stat">+{{ pane.added }} / -{{ pane.removed }}</span>
                <Segmented :items="MODES" :model-value="fullText ? 'full' : 'diff'" @update:model-value="(v) => (fullText = v === 'full')" />
              </span>
            </div>
            <div v-if="rangeNote || pane.note" class="fe-pane-note">{{ [rangeNote, pane.note].filter(Boolean).join('；') }}</div>
            <div class="fe-diff">
              <div v-if="paneLoading" class="fe-tl-hint"><BusyRing label="读取版本内容" /></div>
              <template v-else-if="lines.length > 0">
                <!-- 渲染行截断（性能护栏）：超大 diff / 全文只渲染首 400 行；剩余行以计数提示代替 -->
                <div
                  v-for="(line, i) in lines.slice(0, 400)"
                  :key="i"
                  class="fe-diff-line"
                  :class="[wrap ? 'wrap' : '', 'fe-' + line.kind]"
                ><span class="fe-diff-sign">{{ line.sign }}</span><span class="fe-diff-num" :style="{ width: numColWidth }">{{ line.num }}</span><span class="fe-diff-text">{{ line.text }}</span></div>
                <div v-if="lines.length > 400" class="fe-diff-line ctx">
                  <span class="fe-diff-sign"></span><span class="fe-diff-num" :style="{ width: numColWidth }"></span>
                  <span class="fe-diff-text">… 仅渲染前 400 行（共 {{ lines.length }} 行）——完整内容请复制或本地打开</span>
                </div>
              </template>
              <div v-else-if="pane.kind === 'unavailable'" class="fe-tl-hint">{{ pane.note || '内容未留档' }}</div>
              <div v-else class="fe-tl-hint">空文件</div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script lang="ts">
export default { name: 'FileEditsPanel' };
</script>

<style scoped>
.fe-panel {
  display: flex; flex-direction: column;
  height: 100%; min-width: 0; overflow: hidden;
  background: var(--bg-base);
}
.fe-head {
  display: flex; align-items: center; gap: var(--space-2);
  height: var(--layout-header-height, 48px); padding: 0 16px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.fe-title { font-size: var(--fs-md); font-weight: 600; flex-shrink: 0; }
/* 副标（统计 / 视角）：与 aux 同族面板头部副标同档（spp-sub / tk-sub = fs-2xs text-3） */
.fe-ctx { font-size: var(--fs-2xs); color: var(--text-3); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 单列填满布局：.fe-body 不滚动——列表 / diff 区 flex:1 吸收剩余高度并自带滚动，
   其余行按内容收缩 */
.fe-body { flex: 1; min-height: 0; padding: var(--space-3); display: flex; flex-direction: column; gap: var(--space-2); }

/* 空态（aux 面板口径：居中弱化文本 fs-sm text-3——图标 + 一句说明 + 一句引导；
   副句不叠 opacity〔text-3 已是弱档〕） */
.fe-empty { padding: var(--space-6) var(--space-3); text-align: center; color: var(--text-3); display: flex; flex-direction: column; align-items: center; gap: var(--space-2); }
.fe-empty p { margin: 0; font-size: var(--fs-sm); }
.fe-empty-sub { font-size: var(--fs-xs); }

/* ── 层级 1：文件概览 ── */
.fe-list-hint { font-size: var(--fs-2xs); color: var(--text-3); flex-shrink: 0; }
.fe-file-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 1px; }
/* 文件行：kit .ui-row 承担 hover / 焦点环（row.css 单源——cr-1825）；本组件只排版 */
.fe-file-row { gap: var(--space-2); min-width: 0; padding: var(--space-1) var(--space-2); cursor: pointer; flex-shrink: 0; }
.fe-file-icon { flex-shrink: 0; color: var(--text-3); }
.fe-file-name { font-size: var(--fs-xs); color: var(--text-1); flex-shrink: 0; }
/* 目录段弱化、截长——基名优先可见 */
.fe-file-dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--text-3); }
.fe-file-meta { display: flex; align-items: center; gap: var(--space-2); flex-shrink: 0; font-size: var(--fs-2xs); color: var(--text-3); }
.fe-file-time { font-family: var(--font-mono); }
.fe-file-nocount { color: var(--text-3); }

/* ── 层级 2 工具行（返回 + 基名 + 步进 + 换行 + 复制 + 打开方式——控件本体 kit）── */
/* 可折行：面板可拖至 180px（uiStore MIN_AUX）——不折行时尾部动作钮被 overflow 裁掉 */
.fe-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); flex-shrink: 0; }
.fe-drill-name { font-size: var(--fs-sm); font-weight: 600; color: var(--text-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto; margin-right: var(--space-1); }
.fe-view-nav { display: inline-flex; gap: 2px; flex-shrink: 0; }
/* IconAction 宿主态：失败红标 / 复制成功绿标 / 换行开 primary 高亮 */
.fe-toolbar :deep(.ui-icon-action.error) { color: var(--err); }
.fe-toolbar :deep(.ui-icon-action.ok) { color: var(--ok); }
.fe-toolbar :deep(.ui-icon-action.on) { color: var(--primary); background: var(--primary-light); }
/* 打开方式（外访动作）贴行尾 */
.fe-toolbar :deep(.owb) { margin-left: auto; }

.fe-meta { display: flex; align-items: center; gap: var(--space-2); min-width: 0; flex-shrink: 0; }
.fe-file-path {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-xs); font-family: var(--font-mono);
  color: var(--text-2);
}
.fe-count { font-size: var(--fs-xs); color: var(--text-3); flex-shrink: 0; }

.fe-shell-note { font-size: var(--fs-xs); color: var(--text-3); text-align: center; padding: var(--space-2) var(--space-1); border-top: 1px dashed var(--line); flex-shrink: 0; }

/* ── 层级 2 双栏：左版本列表 + 右 diff。comfyWidth 720（cr-1822）并排；
   窄面板（<560px，模板 stacked 类）上下堆叠——列表限高、diff 区吸收剩余 ── */
.fe-timeline { flex: 1; min-height: 0; display: flex; gap: var(--space-2); }
.fe-timeline.stacked { flex-direction: column; }
/* 左栏 = 固定头 + 滚动列表（cr-1824）。去盒装（cr-1826）：无边框、透明底——.ui-row 行语言
   本就是「透明底 + 无边框」，盒装卡片是铁律 6 禁新增的形态；面板底色归宿主 aux 容器 */
.fe-tl-side {
  flex: 0 0 236px; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
}
.fe-tl-side-head { flex-shrink: 0; padding: var(--space-1) 0 0; display: flex; flex-direction: column; gap: var(--space-1); }
.fe-tl-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; padding-bottom: var(--space-1); }
.fe-timeline.stacked .fe-tl-side { flex: 0 1 auto; max-height: 40%; }
/* GC 标注 / 页脚说明（读面诚实性——纯说明行，非警示） */
.fe-tl-note { font-size: var(--fs-2xs); color: var(--text-3); padding: var(--space-1) var(--space-2); line-height: 1.5; }
.fe-tl-foot { border-top: 1px solid var(--line); margin-top: var(--space-1); padding-top: var(--space-2); }
/* 钉住基准期间的提示条（含取消钮）：常驻提示非瞬时反馈——配色对齐 .ui-badge.info 口径
   （primary-strong 墨 + primary-strong-rgb 0.08 底），不自配 tint 档 */
.fe-tl-pin-hint { display: flex; align-items: center; gap: var(--space-1); font-size: var(--fs-2xs); color: var(--primary-strong); background: rgba(var(--primary-strong-rgb), 0.08); padding: var(--space-1) var(--space-2); margin: 0 var(--space-1); border-radius: var(--r-sm); font-family: var(--font-mono); }
/* 段头（写入会话 × 写入者）：对齐 SessionList 桶头形态——24px 轻量小字行、text-3 600、
   计数走 .ui-badge dim（cr-1825：原自建左缘竖条 + 主色文字退役；本会话段以主色墨区分） */
.fe-tl-group-head {
  display: flex; align-items: center; gap: var(--space-1); min-width: 0;
  height: 24px; margin: var(--space-1) 0 0; padding: 0 var(--space-2);
  font-size: var(--fs-2xs); font-weight: 600; color: var(--text-3);
  border-top: 1px solid var(--line); user-select: none;
}
.fe-tl-group-head:first-child { border-top: none; }
.fe-tl-group-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fe-tl-group-head.in-session .fe-tl-group-title { color: var(--primary-strong); }
.fe-tl-group-head.external .fe-tl-group-title { color: var(--warn); }
.fe-tl-group-day { flex-shrink: 0; font-family: var(--font-mono); font-weight: 400; }
/* 本会话净变更聚合行：kit .ui-row--tree（hover / 选中 / 焦点环由 row.css 单源——cr-1825）；
   常态 primary-tint 底与版本行区分（它是聚合项不是某次写入） */
.fe-tl-delta { flex-shrink: 0; margin: 0 var(--space-1); padding: var(--space-1) var(--space-2); gap: var(--space-2); cursor: pointer; background: var(--primary-tint); }
.fe-tl-delta.is-selected { background: var(--role-selected-bg); }
.fe-tl-delta-label { font-size: var(--fs-xs); font-weight: 600; color: var(--primary-strong); flex: 1; min-width: 0; }
/* 链缺口分隔行：此版之前有未归因外部修改（列表最新在上——画在行下）；线取 --line */
.fe-tl-gap { font-size: var(--fs-2xs); color: var(--warn); text-align: center; padding: 2px var(--space-2); border-top: 1px dashed var(--line); margin: 0 var(--space-2); }
/* 版本行（可点：role=button）：kit .ui-row--tree 承担 hover / 选中 / 焦点环；本组件只排版
   （两行纵向列 + 左缩进与段头对齐） */
.fe-tl-row { flex-direction: column; align-items: stretch; gap: 1px; min-width: 0; cursor: pointer; padding-left: var(--space-3); }
/* 基准行 = 锚定项 → kit 树行「当前项」配方（.ui-row--tree.is-active = primary-light 底）；
   与选中态 role-selected-bg 区分：基准是比较的锚，选中是正在看的 */
.fe-tl-row.is-active { background: var(--primary-light); }

/* 外部产生的版本：工具名走 warn 墨 */

.fe-tl-row.external .fe-tl-tool { color: var(--warn); }
.fe-tl-l1 { display: flex; align-items: center; gap: var(--space-1); min-width: 0; font-size: var(--fs-xs); color: var(--text-1); }
.fe-tl-time { flex-shrink: 0; font-family: var(--font-mono); color: var(--text-3); }
.fe-tl-tool { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 行级统计 +N/-M：墨色档（与 diff 符号列同源——状态档是图形档，作小字破 4.5 线） */
.fe-tl-stat { font-family: var(--font-mono); flex-shrink: 0; font-size: var(--fs-2xs); }
.fe-add-num { color: var(--ok); }
.fe-del-num { color: var(--err); }
.fe-tl-noblob { color: var(--warn); flex-shrink: 0; font-size: var(--fs-2xs); }
/* 钉住基准：常驻弱化（触屏无 hover），行 hover 加深；已钉行 = 激活态（primary 墨 + light 底，
   与行 .is-active 底色双通道——cr-1824） */
.fe-tl-pin { margin-left: auto; flex-shrink: 0; opacity: 0.3; }
.fe-tl-row:hover .fe-tl-pin { opacity: 0.9; }
.fe-tl-row .fe-tl-pin.on { opacity: 1; color: var(--primary-strong); background: var(--primary-light); }
.fe-tl-base-from { font-size: var(--fs-2xs); color: var(--text-3); flex-shrink: 0; margin-left: auto; }
.fe-tl-l2 { font-size: var(--fs-2xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fe-tl-fp { font-family: var(--font-mono); }
.fe-file-row .fe-tl-stat { font-size: var(--fs-2xs); flex-shrink: 0; }
/* 右窗格：标题行 + 复用 .fe-diff 滚动区 */
.fe-tl-pane { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: var(--space-1); }
.fe-timeline.stacked .fe-tl-pane { flex: 1 1 0; }
.fe-diff-meta { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--fs-xs); color: var(--text-3); flex-shrink: 0; min-width: 0; }
/* 视图标签（所看版本的名）比右侧统计数字高一档墨色——标题 / 数值的层次 */
.fe-view-label { color: var(--text-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fe-pane-tools { display: flex; align-items: center; gap: var(--space-2); flex-shrink: 0; }
.fe-diff-stat { font-family: var(--font-mono); }
/* 比对附注（净变更穿插非本会话变更 / 基准不连续 / 回落全文）——warn 墨小字 */
.fe-pane-note { font-size: var(--fs-2xs); color: var(--warn); flex-shrink: 0; }

.fe-diff {
  flex: 1; min-height: 0;
  border: 1px solid var(--line); border-radius: var(--r-md);
  background: var(--code-bg); overflow: auto;
}
.fe-diff-line { display: flex; padding: 1px var(--space-3); font-family: var(--font-mono); font-size: var(--fs-sm); line-height: 1.6; white-space: pre; }
/* 自动换行：软换行替代横向滚动 */
.fe-diff-line.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
/* 三列分块：符号列窄定宽 / 行号列右对齐+右分界线 / 正文列 flex:1 */
.fe-diff-sign {
  width: 16px; flex-shrink: 0; text-align: center; user-select: none;
  margin-left: calc(var(--space-3) * -1); padding-left: 2px; /* 行左距让给符号列着色 */
  border-right: 1px solid var(--line);
}
/* 全文视图无 +/- 符号——空符号列不画分界线（列宽保留：行号列与 diff 视图同位对齐） */
.fe-plain .fe-diff-sign { border-right-color: transparent; }
/* 行号列：宽度随最大行号位数动态（内联 :style 单源）。text-3 直用不叠 opacity */
.fe-diff-num {
  flex-shrink: 0; text-align: right; padding: 0 10px 0 6px;
  color: var(--text-3); user-select: none;
  border-right: 1px solid var(--line);
}
.fe-diff-text { flex: 1; min-width: 0; }
/* 行底色铺满三列；正文回归码色（语义由行底 tint + 符号列承载——大段红绿文字是色噪）。
   α 0.18 = cr-224 实测 4.5 线安全上限 */
.fe-add { background: rgba(var(--ok-rgb), 0.18); }
.fe-add .fe-diff-sign { color: var(--ok); }
.fe-add .fe-diff-text { color: var(--code-text); }
.fe-del { background: rgba(var(--err-rgb), 0.18); }
.fe-del .fe-diff-sign { color: var(--err); }
.fe-del .fe-diff-text { color: var(--code-text); }
.fe-ctx .fe-diff-text { color: var(--text-1); }
.fe-sep .fe-diff-text { color: var(--text-3); font-style: italic; }
.fe-plain .fe-diff-text { color: var(--text-1); }

/* 提示 / 等待位（版本链空态、读取中、内容未留档）：在面板 body 内 flex:1 竖向居中；
   落在 .fe-diff 滚动框内（block 容器——flex:1 无效）时以 min-height 撑满框体居中 */
.fe-tl-hint { font-size: var(--fs-xs); color: var(--text-3); padding: var(--space-3); display: flex; align-items: center; justify-content: center; text-align: center; gap: var(--space-2); flex: 1; min-height: 0; }
.fe-diff > .fe-tl-hint { min-height: 100%; }
</style>
