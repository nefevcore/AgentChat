// ============================================================
// client/panelFrame.ts —— 工具结构化面板帧合并（cr-2118）
//
// 工具体经 call.panel.patch 推 snapshot（全量替换）/ delta（JSON Patch：add ·
// replace · remove，JSON Pointer 路径，/arr/- 追加）；中央接线盖 rev。本模块是
// 纯函数：按 rev 门控 + 合并到工具消息的 panel 字段（rev 键由前端维护，工具体
// 勿用）。终值在工具结果 output.panel——面板生命期 = 调用生命期，刷新后从
// 结果重建，流时序帧不落盘。
// ============================================================

export interface JsonPatchOp {
  op: 'add' | 'replace' | 'remove';
  path: string;
  value?: unknown;
}

export interface PanelFrame {
  rev: number;
  snapshot?: Record<string, unknown>;
  delta?: JsonPatchOp[];
}

/** JSON Pointer 段解码（~1 → /，~0 → ~） */
function segmentsOf(path: string): string[] {
  return path.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** 应用 JSON Patch（结构共享不做——面板状态小，克隆后原地改最直白）；根路径替换 = 返回 value */
export function applyJsonPatch<T>(target: T, ops: JsonPatchOp[]): T {
  // eslint-disable-next-line no-restricted-syntax -- 面板状态是 JSON 无损数据（工具体约定），JSON 克隆即可
  const root = JSON.parse(JSON.stringify(target ?? {})) as unknown;
  let cur: unknown = root;
  for (const op of ops) {
    const segs = segmentsOf(op.path);
    if (segs.length === 0) {
      if (op.op !== 'remove') cur = op.value;
      continue;
    }
    let node: unknown = cur;
    for (let i = 0; i < segs.length - 1; i++) node = (node as Record<string, unknown> | undefined)?.[segs[i]!];
    const last = segs[segs.length - 1]!;
    if (Array.isArray(node)) {
      if (op.op === 'remove') {
        const idx = Number(last);
        if (!Number.isNaN(idx)) node.splice(idx, 1);
      } else if (last === '-') {
        node.push(op.value);
      } else {
        const idx = Number(last);
        if (!Number.isNaN(idx)) node[idx] = op.value;
      }
    } else if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (op.op === 'remove') delete obj[last];
      else obj[last] = op.value;
    }
  }
  return cur as T;
}

/**
 * 帧合并：snapshot 优先（全量替换），否则 delta 打补丁；rev 不高于当前 = 迟到旧帧，
 * 原样返回 prev（多端 / 重连窗口的乱序防线）。
 */
export function mergePanelFrame(prev: Record<string, unknown> | undefined, frame: PanelFrame): Record<string, unknown> {
  const prevRev = typeof prev?.rev === 'number' ? (prev.rev as number) : 0;
  if (frame.rev <= prevRev) return prev ?? {};
  if (frame.snapshot) return { ...frame.snapshot, rev: frame.rev };
  const next = frame.delta ? applyJsonPatch<Record<string, unknown>>({ ...(prev ?? {}) }, frame.delta) : { ...(prev ?? {}) };
  return { ...next, rev: frame.rev };
}
