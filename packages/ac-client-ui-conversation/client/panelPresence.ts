// ============================================================
// ac-client-ui-conversation/client/panelPresence.ts —— 面板在场回报
//（cr-2120 P3：能力面按会话在场回传，interactive-panel §3.5）
//
// 宿主 show_panel 的 execute 只对「有人看且报了该 type」的会话键开卡（cr-2126：
// discover 不读在场——瞬态不进工具面）；在场
// = 本端正在看该会话（活跃分区）+ 该 type 有渲染贡献（panel:view 账本）。
// 规则：激活期间每 30s 重报（宿主侧短 TTL 容忍重连）；切走 / 贡献消失时发
// 一次空 types 让宿主立刻撤场（不等 TTL）并停表；重连（onOpen）即重报。
// 线形 = RPC 形 panel/presence（rpc/call，params { args: [{ key, types: [{ type, uses? }] }] }
// ——宿主 ws 入站只分发 rpc/call；每拍 requestId 新铸过 30s 去重窗，回执不认领）；
// notify 断线静默——丢一拍由下一拍补齐（在场是周期重报的软态）。
// ============================================================
import { watch } from 'vue';
import { pairHasViewer, pairConversationKey, parseDialogId, type DialogId } from './feed.ts';

export const PANEL_PRESENCE_INTERVAL_MS = 30_000;
export const PANEL_PRESENCE_FRAME = 'panel/presence';

export interface PanelPresenceType {
  type: string;
  uses?: string[];
}

/** 在场帧条目（与 pending 条目 key 同词表：single = sessionId；pair = 对桶键 viewer~agent） */
export interface PanelPresenceEntry {
  key: string;
  types: PanelPresenceType[];
}

/**
 * 活跃分区 → 在场会话键：single = sid；直答 pair（含 viewer）= 对桶键 a~b。
 * 群 / 不含 viewer 的只读 pair 不是用户可作答的会话 → null（不报在场——
 * 面板开在那种会话里也没人能答）。
 */
export function presenceKeyOfDialog(active: DialogId | null): string | null {
  if (!active) return null;
  const { kind, key } = parseDialogId(active);
  if (kind === 'single') return key;
  if (kind === 'pair' && pairHasViewer(key)) return pairConversationKey(key);
  return null;
}

export interface PanelPresenceDeps {
  /** 传输面（ctx.rpc 契约子集：notify 可选——桩 / 旧宿主无此面即不上报） */
  rpc: { notify?(type: string, args: unknown[]): void; onOpen?(handler: () => void): () => void };
  /** 当前在场会话键（null = 无活跃可作答会话）——响应式读面 */
  keyOf: () => string | null;
  /** 在场面板类型（panel:view 账本派生；空 = 无面板行）——响应式读面 */
  typesOf: () => PanelPresenceType[];
  /** 重报周期（缺省 30s） */
  intervalMs?: number;
}

/** 启动在场回报；返回停表函数（随本行 fiber 回收——不再回报即由宿主 TTL 撤场） */
export function createPanelPresence(deps: PanelPresenceDeps): () => void {
  const intervalMs = deps.intervalMs ?? PANEL_PRESENCE_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** 正在被周期重报的会话键（null = 当前无在场）——切走 / 账本清空时对它发空 types 撤场 */
  let reported: string | null = null;
  /** 已停表：停表后迟到的重连回调 / 响应式触发一律不再发言（撤场已交宿主 TTL） */
  let stopped = false;

  const send = (entries: PanelPresenceEntry[]): void => { deps.rpc.notify?.(PANEL_PRESENCE_FRAME, entries); };
  const stopTimer = (): void => {
    if (timer !== null) { clearInterval(timer); timer = null; }
  };

  function refresh(): void {
    if (stopped) return;
    stopTimer();
    const key = deps.keyOf();
    const types = deps.typesOf();
    const entries: PanelPresenceEntry[] = [];
    // 切走（会话键变了）：先替旧键撤场——宿主立即撤销在场，不等 TTL
    if (reported !== null && reported !== key) {
      entries.push({ key: reported, types: [] });
      reported = null;
    }
    if (key !== null && types.length > 0) {
      reported = key;
      entries.push({ key, types });
      timer = setInterval(() => { send([{ key, types }]); }, intervalMs);
    } else if (reported !== null) {
      // 留在原会话但贡献消失（面板行卸载）：对当前键撤场一次
      entries.push({ key: reported, types: [] });
      reported = null;
    }
    if (entries.length > 0) send(entries);
  }

  const stopWatch = watch(() => [deps.keyOf(), deps.typesOf()] as const, () => refresh(), { immediate: true });
  // 重连即重报：断连窗口宿主可能已按 TTL 撤场（订阅即在场，短 TTL 容忍重连）
  const offOpen = deps.rpc.onOpen?.(() => refresh());
  return () => {
    stopped = true;
    stopWatch();
    offOpen?.();
    stopTimer();
    reported = null;
  };
}
