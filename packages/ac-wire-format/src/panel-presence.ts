// ============================================================
// ac-wire-format/src/panel-presence.ts —— 面板在场回报的入站线格式
//
// P3 自定义面板（cr-2120）：前端会话激活期间每 30s 回报「本会话键上有
// 观看者、装了哪些 panel type」，宿主转广播壳侧 panelPresence 登记表
//（show_panel 的 discover 门控）。bridge-events 目录只收出站（emit → 帧）；
// 入站的登记方式 = RPC 方法（ac-web-server 只分发 rpc/call，其余入站类型
// 静默丢弃），本文件是该入站载荷的单源解析：
//   · 两形皆认：rpc/call params 直给 { key, types }，或帧形 data
//     { args: [{ key, types }, …] }（共享契约原形——逐项解析，前端切会话时
//     一帧带「旧键撤场 + 新键在场」两条）；
//   · types 空 / 缺席 = 离场；条目只留 { type, uses? }（type 非空串才留，
//     uses 只认字符串数组）——壳侧登记表不需要其他字段；
//   · TTL 由宿主打戳（PANEL_PRESENCE_TTL_MS = 5 × 30s 心跳：容忍 4 拍
//     丢失 / 重连窗口，壳侧按到期自清）。
// ============================================================

/** 面板 type 的能力声明：uses = 该面板可直调的工具名（L1 读面门控在壳侧） */
export interface PanelTypeUse {
  type: string;
  uses?: string[];
}

/** 归一后的在场回报（conversationId 由宿主落帧——此处只管 key / types） */
export interface PanelPresenceWire {
  key: string;
  types: PanelTypeUse[];
}

/** 入站方法名（= rpc/call method；与共享契约的帧 type 同词） */
export const PANEL_PRESENCE_FRAME = 'panel/presence';

/** 在场 TTL（ms）：前端 30s 心跳 × 5 */
export const PANEL_PRESENCE_TTL_MS = 150_000;

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v !== '';
}

function typesOf(raw: unknown): PanelTypeUse[] {
  if (!Array.isArray(raw)) return [];
  const out: PanelTypeUse[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const r = item as { type?: unknown; uses?: unknown };
    if (!nonEmpty(r.type)) continue;
    out.push({
      type: r.type,
      ...(Array.isArray(r.uses) ? { uses: r.uses.filter(nonEmpty) } : {}),
    });
  }
  return out;
}

function entryOf(raw: unknown): PanelPresenceWire | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as { key?: unknown; types?: unknown };
  if (!nonEmpty(r.key)) return null;
  return { key: r.key, types: typesOf(r.types) };
}

/** 解析在场回报载荷 → 回报条目（0..n）：契约帧形 { args: [record, …] } 逐项
 *  解析（前端切会话时一次发「旧键撤场 + 新键在场」两条，与出站帧 args 序
 *  同构）；直给形 { key, types } 即单条。非法条目（缺 key / 非对象）跳过；
 *  无任何合法条目 = 空数组，调用方 fail-loud。 */
export function parsePanelPresence(params: unknown): PanelPresenceWire[] {
  if (params === null || typeof params !== 'object') return [];
  const p = params as { args?: unknown };
  const raws: unknown[] = Array.isArray(p.args) ? p.args : [p];
  const out: PanelPresenceWire[] = [];
  for (const raw of raws) {
    const entry = entryOf(raw);
    if (entry !== null) out.push(entry);
  }
  return out;
}
