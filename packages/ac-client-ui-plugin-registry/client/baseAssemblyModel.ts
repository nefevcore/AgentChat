// ============================================================
// baseAssemblyModel.ts —— 基座装配视图的纯函数模型（cr-1682）
//
// 基座 = 装配域：host（宿主进程）/ webui（界面）/ shell（Agent 壳，下辖
// Agent 基座）。本模块只做数据归并——零 rpc、零 Vue：
//   · mergeCatalog：base/catalog 行目录 ∪ agents/assembly 工具目录（行 →
//     工具名清单；按注册方行 owner 归并——行 id 与 owner 多为包名，映射
//     经 path 尾段对齐）
//   · 分类：壳能力行按 id 词表归类（与原型 CAT_OF 同口径——分类是展示
//     语义，无后端真值，住前端）
//   · 值格式化 / 层条目查找
// ============================================================
import type { BaseRow } from './pluginApi.ts';

/** 行的丰富视图（行目录 + 工具面归并） */
export interface RichRow extends BaseRow {
  /** 该行注册的工具名（agents/assembly 的 owner 归并；骨架 / 宿主行恒空） */
  tools: string[];
}

/** 能力行分类（展示语义——原型 CAT_OF 词表；未命中 = 'other'） */
export type RowCategory =
  | 'tools' | 'web' | 'collab' | 'personal' | 'integ' | 'orch' | 'dev' | 'third' | 'other';

export const CATEGORY_ORDER: RowCategory[] = ['tools', 'web', 'collab', 'personal', 'integ', 'orch', 'dev', 'third'];

export const CATEGORY_LABELS: Record<RowCategory, string> = {
  tools: '工具面', web: 'Web 与浏览器', collab: '协作与委派', personal: '效率与记忆',
  integ: '外部集成', orch: '编排与拦截', dev: '开发域', third: '第三方', other: '其他',
};

/** 分类图标（kit icons 已注册名） */
export const CATEGORY_ICONS: Record<RowCategory, string> = {
  tools: 'wrench', web: 'globe', collab: 'users', personal: 'target',
  integ: 'link', orch: 'git-branch', dev: 'terminal', third: 'puzzle', other: 'package',
};

const CATEGORY_OF: Record<string, RowCategory> = {
  artifacts: 'orch', 'ask-questions': 'collab', 'auto-title': 'orch', bench: 'dev',
  browser: 'web', 'fs-search': 'tools', 'fs-tools': 'tools', goal: 'personal',
  'harness-tools': 'dev', 'issue-tools': 'integ', math: 'tools', mcp: 'integ',
  memory: 'personal', 'messaging-tools': 'collab', 'plugin-dev': 'dev', restart: 'dev',
  'run-code': 'tools', 'sap-adt': 'integ', 'session-query': 'personal', 'shell-tools': 'tools',
  skill: 'personal', 'str-replace-editor': 'tools', 'subagent': 'collab', todo: 'personal',
  'web-tools': 'web',
};

export function categoryOf(row: Pick<BaseRow, 'id' | 'plugin'>): RowCategory {
  if (row.plugin !== undefined) return 'third';
  return CATEGORY_OF[row.id] ?? 'other';
}

/**
 * 行目录 ∪ 工具目录 → 丰富行视图。
 * 工具归并判据：owner = 行 id ∨ owner 尾段 = 行 path 尾段。**同包多行不归并**
 * （工具目录的 owner 是包名——同包声明多行时 owner 无法区分行，宁可留空
 * 不误导；一包一行是现行常态）。
 */
export function mergeCatalog(
  rows: BaseRow[],
  tools: Array<{ name: string; owner?: string }>,
): { byTree: Record<'host' | 'shell', RichRow[]>; byId: Map<string, RichRow> } {
  const tailOf = (s: string): string => s.replace(/^.*\//, '');
  const toolsByRow = new Map<string, string[]>();
  const rowByTail = new Map<string, string[]>();
  for (const r of rows) {
    if (r.path === undefined) continue;
    const list = rowByTail.get(tailOf(r.path));
    if (list !== undefined) list.push(r.id);
    else rowByTail.set(tailOf(r.path), [r.id]);
  }
  for (const t of tools) {
    const owner = t.owner ?? '';
    const byId = rows.find((r) => r.id === owner);
    const byTail = rowByTail.get(tailOf(owner));
    // 同包多行（byTail 多于 1）且未按行 id 精确命中 → 不归并
    const rowId = byId !== undefined ? byId.id : byTail !== undefined && byTail.length === 1 ? byTail[0] : undefined;
    if (rowId === undefined) continue;
    const list = toolsByRow.get(rowId);
    if (list !== undefined) list.push(t.name);
    else toolsByRow.set(rowId, [t.name]);
  }
  const rich = rows.map((r) => ({ ...r, tools: toolsByRow.get(r.id) ?? [] }));
  return {
    byTree: {
      host: rich.filter((r) => r.tree === 'host'),
      shell: rich.filter((r) => r.tree === 'shell'),
    },
    byId: new Map(rich.map((r) => [r.id, r])),
  };
}

/** 用户层条目查找——只按 id 命中，其余字段原样透传（字面量数组传参需过多余属性检查） */
export function layerEntryOf(entries: ReadonlyArray<{ id: string } & Record<string, unknown>>, id: string): { id: string; disabled?: boolean; except?: string[]; config?: Record<string, unknown> } | undefined {
  return entries.find((e) => e.id === id);
}

/** 值格式化（配置芯片 / 归因行共用） */
export function fmtVal(v: unknown): string {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'boolean') return v ? '开' : '关';
  if (Array.isArray(v)) return v.length > 0 ? v.map(String).join('、') : '（空）';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return String(v);
}

/** 对象守卫（非对象 / 数组 → undefined） */
export function recordOf(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}

/** 行内 config 键面：声明的 configKeys 优先；未自述 = Agent 差异 ∪ 全局默认两层的键并集 */
export function configKeysOf(row: Pick<BaseRow, 'id' | 'configKeys'>, agentUnit: unknown, globalUnit: unknown): string[] {
  if (row.configKeys !== undefined && row.configKeys.length > 0) return [...row.configKeys];
  const keys = new Set<string>();
  for (const o of [recordOf(agentUnit), recordOf(globalUnit)]) {
    for (const k of Object.keys(o ?? {})) keys.add(k);
  }
  return [...keys].sort();
}