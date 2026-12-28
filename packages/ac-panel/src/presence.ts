// ============================================================
// ac-panel/src/presence.ts —— 面板在场登记表（P3 能力面回传）
//
// 自定义面板（kind 'panel:<type>'）由前端行注册 type 渲染；模型侧 show_panel
// 只在该会话确有能渲染它的观看端时才有意义。前端注册的 panel types 随该会话
// 的 ws 订阅报给宿主，宿主经 admin 帧 panel-presence 广播到**全部活壳**，壳按
// 会话键（conversationId ?? agentId，与 ToolCall 同口径）存登记表：
//   · show_panel 的 execute 读该 type 是否在场（不在场 = 不开卡，错误指路
//     show_form / ask_questions）——cr-2126 起 discover 不读在场（瞬态运行期
//     状态不进工具面/前缀快照）。
//   · panel-call 读该 type 登记的 uses（反向调工具的 L1 白名单）。
// 在场只门控开卡，不门控持久：开卡后观看端掉线，记录照常等人（I1）。
// TTL 缺省 150s（与 ac-wire-format PANEL_PRESENCE_TTL_MS 同值——宿主帧每拍覆盖，此处
// 只是帧未带 ttlMs 时的兜底；两处须同改）——订阅即在场，短 TTL 容忍重连；过期即
// 不在场（宿主周期重报）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';

/** 在场 TTL 缺省（毫秒）：宿主每帧覆盖（wire-format 同名常量同值），掉线的观看端至多 2.5 分钟后视为离场 */
export const PANEL_PRESENCE_TTL_MS = 150_000;

/** panel type 词表：小写归一后 [a-z0-9_-]+、≤32——kind 'panel:<type>' 的 type 段，与前端行注册名对齐 */
export const PANEL_TYPE_MAX = 32;
const PANEL_TYPE_PATTERN = /^[a-z0-9_-]+$/;

/** 单个在场类型：type + 反向调工具白名单（uses 缺席 / 空 = 不约束） */
export interface PanelPresenceType {
  type: string;
  uses?: string[];
}

/** admin 帧 panel-presence 的载荷（宿主广播形）：会话键 = conversationId ?? agentId */
export interface PanelPresenceFrame {
  agentId: string;
  conversationId?: string;
  types: PanelPresenceType[];
  ttlMs?: number;
}

/** 在场登记项（lookup 返回形） */
export interface PanelPresenceEntry {
  type: string;
  /** 登记时声明的反向调工具白名单；缺席 = 未声明（不约束） */
  uses?: string[];
}

type PresenceEntry = { types: Map<string, string[] | undefined>; expiresAt: number };

/** type 归一：小写 + 词表校验；不合法 → null（调用方给模型可修的错误） */
export function normalizePanelType(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (s === '' || s.length > PANEL_TYPE_MAX || !PANEL_TYPE_PATTERN.test(s)) return null;
  return s;
}

/** uses 归一：字符串去重；空 → undefined（不约束） */
function normalizeUses(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = new Set<string>();
  for (const u of v) if (typeof u === 'string' && u.trim() !== '') out.add(u.trim());
  return out.size > 0 ? [...out] : undefined;
}

/**
 * ctx.panelPresence：壳内登记表（cordis Service——admin 帧经 ctx 取；行卸载即
 * 整表消失 = 无人在线，show_panel 调用即拒）。实例态而非模块级单例：
 * 测试里多个 Context 互不串台。
 */
export class PanelPresenceService extends Service {
  private readonly entries = new Map<string, PresenceEntry>();

  constructor(ctx: Context) {
    super(ctx, 'panelPresence');
  }

  /** 登记帧：types 空 = 离场（删键）；非空 = 整表覆盖（后到的帧即当前真相——重连 / 换页） */
  apply(frame: PanelPresenceFrame): void {
    const key = frame.conversationId ?? frame.agentId;
    if (!key) return;
    const types = new Map<string, string[] | undefined>();
    if (Array.isArray(frame.types)) {
      // 帧经 IPC 到达、形状不受类型约束：按 unknown 逐项校验
      for (const raw of frame.types as unknown[]) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as { type?: unknown; uses?: unknown };
        const type = normalizePanelType(item.type);
        if (type !== null) types.set(type, normalizeUses(item.uses));
      }
    }
    // 顺手清过期键（壳长活多会话不积压）
    const now = Date.now();
    for (const [k, e] of this.entries) if (now >= e.expiresAt) this.entries.delete(k);
    if (types.size === 0) {
      this.entries.delete(key);
      return;
    }
    const ttl = typeof frame.ttlMs === 'number' && Number.isFinite(frame.ttlMs) && frame.ttlMs > 0 ? frame.ttlMs : PANEL_PRESENCE_TTL_MS;
    this.entries.set(key, { types, expiresAt: now + ttl });
  }

  private entryOf(key: string): PresenceEntry | undefined {
    const e = this.entries.get(key);
    if (e === undefined) return undefined;
    if (Date.now() >= e.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  /** 会话键是否有在场观看端（任何类型）——诊断用（show_panel 的 execute 走 lookup 按 type 核） */
  present(key: string): boolean {
    return this.entryOf(key) !== undefined;
  }

  /** 该会话键该 type 的在场登记；undefined = 不在场 / 未报该 type（type 在此归一——admin 帧原样透传） */
  lookup(key: string, rawType: string): PanelPresenceEntry | undefined {
    const type = normalizePanelType(rawType);
    if (type === null) return undefined;
    const e = this.entryOf(key);
    if (e === undefined || !e.types.has(type)) return undefined;
    const uses = e.types.get(type);
    return { type, ...(uses !== undefined ? { uses } : {}) };
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 面板在场登记表（ac-panel 行提供）：admin panel-presence 写、show_panel execute 与 panel-call uses 约束读 */
    panelPresence: PanelPresenceService;
  }
}
