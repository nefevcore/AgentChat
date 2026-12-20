// ============================================================
// ac-client-ui-tickets/client/panelEntry.ts —— 前台面板入口策略
//（cr-1893 立于 ReceptionPanel 组件内；cr-1896 迁出并泛化为壳 meta.enter 契约——
// 前台 / Agent 列表 / 会话列表三面板同一机制，壳管时序与覆盖层，域行只管落点）
//
// 进前台面板 → 主区不在前台相关会话时落判定会话；已在前台则不动（从任务会话
// 切回面板不该被顶回）。前台相关 = 判定会话 ∪ 票的派活会话；落点 = 第一棵有
// 判定会话的根（buildReceptionTree 按通道序——多通道 / 隔离态稳定取首个）。
// 两份数据就绪缺一不可：票账快照（落点来源）与 singles 列表 loaded（未 loaded
// 时 selectSingle 对前缀外会话静默返回，cr-1774）——两刷新均共享在途航班（与
// 面板挂载补拉 / 壳 singles-boot 同一趟，不多发 RPC）。归属判据读 activeSingle
//（真实可渲染行）而非 activeSingleId：列表 refresh 会把前缀外的会话挤掉——id
// 仍在而 activeSingle 为 null 时主区是空态，不算「在前台」（cr-1893 坑 ④）。
// 落点前清 Agent / 群选中（互斥——与各列表点击同口径）。
// ============================================================
import type { Ref } from 'vue';
import { buildReceptionTree, webuiChannelIdOf } from './ticketsApi.ts';
import type { TicketsStore } from './ticketsStore.ts';

/** 入口策略依赖面（壳 ctx 可选服务的结构子集——跨行不引用对方类型） */
export interface ReceptionEntryDeps {
  store: Pick<TicketsStore, 'snapshot' | 'refresh' | 'ticketOf'>;
  board?: {
    refresh(): Promise<void>;
    activeSingle: Ref<{ id: string } | null>;
    selectSingle(conversationId: string): void;
  } | null;
  roster?: { clearSelection(): void } | null;
  groups?: { deselectGroup(): void } | null;
}

/** 进前台面板：返回落点会话 id（已在前台 / 快照不可用 / 无判定会话 / singles
 *  行缺席 → null 不动） */
export async function enterReceptionPanel(d: ReceptionEntryDeps): Promise<string | null> {
  const { store, board } = d;
  await Promise.all([store.refresh(), board?.refresh() ?? Promise.resolve()]);
  const snapshot = store.snapshot.value;
  if (snapshot === null || board == null) return null;
  const id = board.activeSingle.value?.id ?? null;
  if (id !== null && (snapshot.reception.some((r) => r.conversationId === id) || store.ticketOf(id) !== undefined)) return null;
  // 运营者前台（channel:webui，cr-1898）在场即优先落它——运营者进面板是去自己的前台；否则第一棵有判定会话的根
  const tree = buildReceptionTree(snapshot);
  const webui = webuiChannelIdOf(snapshot);
  const target = tree.find((r) => r.channel === webui && r.reception !== undefined)?.reception
    ?? tree.find((r) => r.reception !== undefined)?.reception;
  if (target === undefined) return null;
  d.roster?.clearSelection();
  d.groups?.deselectGroup();
  board.selectSingle(target.conversationId);
  return target.conversationId;
}
