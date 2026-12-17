// ============================================================
// client/workspaceSettings.ts —— 工作区设置层编辑的纯函数（cr-1803）
//
// 草稿模型与 Agent 设置同款（ui-agents rosterApi units diff）：草稿 = 单元 → 字段
// （只收对象单元），保存按单元 diff——改了 / 新增 = 对象整体替换（服务端单元整体
// 写语义，与 Agent 单元文件同款），删尽 = null 删单元。零 Vue 依赖，可单测。
// ============================================================

/** 草稿 / 落盘的单元视图：单元 → 字段对象（非对象单元值不进编辑面） */
export type UnitDraft = Record<string, Record<string, unknown>>;

/** 设置层整表 → 对象单元视图（拷贝——草稿与落盘互不串改） */
export function objectUnitsOf(s: Record<string, unknown> | undefined): UnitDraft {
  const out: UnitDraft = {};
  for (const [k, v] of Object.entries(s ?? {})) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) out[k] = { ...(v as Record<string, unknown>) };
  }
  return out;
}

/** 草稿改键：v 为 undefined = 删键；单元删空 = 单元从草稿消失（返回新草稿，不改入参） */
export function setUnitKey(draft: UnitDraft, unit: string, name: string, v: unknown): UnitDraft {
  const u = { ...(draft[unit] ?? {}) };
  if (v === undefined) delete u[name]; else u[name] = v;
  const next = { ...draft };
  if (Object.keys(u).length === 0) delete next[unit]; else next[unit] = u;
  return next;
}

/** 草稿 vs 落盘按单元 diff → PATCH 载荷（settings.<unit>：对象 = 替换 / null = 删）；无差 = {} */
export function settingsPatchOf(draft: UnitDraft, saved: UnitDraft): Record<string, unknown | null> {
  const patch: Record<string, unknown | null> = {};
  for (const unit of new Set([...Object.keys(draft), ...Object.keys(saved)])) {
    // 索引签名不表达缺席——以单元在场判定（删尽 = 草稿无该单元）
    if (JSON.stringify(draft[unit]) === JSON.stringify(saved[unit])) continue;
    patch[unit] = unit in draft ? draft[unit] : null;
  }
  return patch;
}
