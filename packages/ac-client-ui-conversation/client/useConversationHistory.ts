// ============================================================
// client/useConversationHistory.ts —— 会话历史装载编排
//（conversation-view-split-plan ③：自 ConversationView 整体迁入的历史
//  装载块——三条 load-more 路径 + 全部装载 watch。**全部踩坑注释逐字
//  随迁**（immediate 三连 / 取消守卫 / 8s 超时 / 群聊无限递归防护——它们
//  是行为规约的一部分，见 docs/design/archive/session/conversation-view-split-plan.md §四）。
// ============================================================

import { ref, watch, nextTick, computed, type Ref } from 'vue';
import { groupDialog, pairDialog } from './feed.ts';
import { isGroupKey } from 'ac-conv-keys'; // 群键词形判定单源（cr-1328 P4a 群下钻 convKey 推导）
import { VIEWER_ID } from './viewer.ts';
import { traceSwitch } from './switchTrace.ts';
import { useChatStore } from './chatStore.ts';
import { useFeedStore } from './feedStore.ts';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { parkView, takeParkedView, clearParkedView, captureViewAnchor } from './viewParking.ts';
import { TOP_THRESHOLD, type ScrollMode } from './useChatShell.ts';
import type { PrependAnchorHold } from './prependAnchor.ts';
import type { ConversationViewProps, ConversationIdentity } from './useConversationIdentity.ts';

/** TranscriptList expose 面的结构化声明（.ts 不导 .vue 组件类型）
 *  ——组件实际定义：TranscriptList.vue defineExpose。
 *  可选性：fresh 开场（isSingleFresh）下不渲染，挂载时序晚于 watch
 *  immediate 首调 → transcript.value?. 可选链容错必须保持。 */
export interface TranscriptListHandle {
  /** 滚底（模式语义见 useChatShell.ScrollMode；宿主发送后传 'snap'） */
  scrollToBottom(mode?: ScrollMode): void;
  reset(): void;
  container(): HTMLElement | undefined;
  /** 定位到指定 item key（视图停靠原位复位——viewParking）；锚缺席返回 false */
  reveal(key: string): Promise<boolean>;
  /** 上翻前插持锚（cr-2052）：续拉发出前调用，落地 nextTick 后 settle——按首个
   *  可见条目原位校正；锚缺席（无可见条目）null，调用方回落高度差补偿 */
  anchorPrepend(): PrependAnchorHold | null;
}

export function useConversationHistory(opts: {
  props: ConversationViewProps;
  /** 身份派生层产物（useConversationIdentity） */
  identity: ConversationIdentity;
  /** TranscriptList 组件实例（expose 面 = TranscriptListHandle） */
  transcript: Ref<TranscriptListHandle | undefined>;
}) {
  const { props, identity, transcript } = opts;
  const chatStore = useChatStore();
  const feed = useFeedStore();
  const roster = useRosterCore();
  const { dialogId, rawMessages, feedDialog, isGroup, isSingle, isPair } = identity;

  // ── 历史加载（三路径：direct 续拉 / group 前插 / pair 前插）──
  const isLoadingMore = ref(false);

  /** 首屏请求在途（用户可见装载 / 静默收敛）。此刻分页状态未定（应答可能
   *  整体替换分区的首屏区间），上翻意图不立即执行；滚到顶的触发改由首屏收口
   *  补判接管（下方 firstPageSettleCount watch，cr-1647）。 */
  const firstPageBusy = computed(() => {
    const status = feedDialog.value?.status;
    return status === 'loading' || status === 'converging';
  });

  /** A1 视图停靠：本次切换已按泊位原位复位的会话（抑制首载完成后的自动
   * 滚底——复位位优先于「新会话默认滚底」；direct 首载完成时清空，下次
   * 切换重新判定）。 */
  const restoredFor = ref<string | null>(null);

  /** direct：触发加载更多历史并保持滚动位置（新消息插入顶部，视口原位）。
   *  原位校正走前插锚（cr-2052：首个可见条目 + 沉降窗——高度差补偿把指示器 /
   *  content-visibility 占位展开等非前插增长全算成补偿，视口被推离锚点千余
   *  像素，见 prependAnchor.ts）；锚缺席回落高度差。 */
  async function triggerLoadMore() {
    if (isGroup.value || isPair.value) return; // 群/pair 走前插路径
    if (isLoadingMore.value) return;
    if (!chatStore.hasMoreHistory || firstPageBusy.value) return;
    traceSwitch('load-more', `${dialogId.value}（内容不满一屏自动续拉 → 加载指示器再次出现）`);
    isLoadingMore.value = true;
    const container = transcript.value?.container();
    if (!container) { isLoadingMore.value = false; return; }
    const hold = transcript.value?.anchorPrepend() ?? null;
    const prevScrollTop = container.scrollTop;
    const prevScrollHeight = container.scrollHeight;
    // 身份守卫：await 期间切换会话（同一 DOM 容器复用）时，迟到恢复不得
    // 按新会话的内容校正（锚已随切换 reset 释放；高度差会把无关变化当作
    // "新插入历史"）
    const dialogAtStart = dialogId.value;

    chatStore.loadMoreHistory();
    await waitForHistoryLoaded();
    await nextTick();

    if (dialogId.value === dialogAtStart) {
      if (hold) hold.settle();
      else container.scrollTop = prevScrollTop + (container.scrollHeight - prevScrollHeight);
    } else hold?.release();
    isLoadingMore.value = false;

    // 内容仍不足一屏且还有更多 → 继续续拉
    if (dialogId.value === dialogAtStart && Boolean(chatStore.hasMoreHistory) && container.scrollHeight <= container.clientHeight) {
      await nextTick();
      void triggerLoadMore();
    }
  }

  /** 等待历史加载完成（8s 超时兜底）。
   *  此前无超时：WS 断线期间在途 history.request 永无响应 → loadingHistory
   *  永远为 true → 本 Promise 永不 resolve → isLoadingMore 卡死、顶部 spinner
   *  不消失、后续 triggerLoadMore 全被守卫挡掉（"偶发卡死"根源之一）。 */
  function waitForHistoryLoaded(): Promise<void> {
    return new Promise((resolve) => {
      if (!chatStore.loadingHistory) { resolve(); return; }
      const stop = watch(() => chatStore.loadingHistory, (val) => {
        if (!val) { cleanup(); resolve(); }
      });
      const timer = setTimeout(() => { cleanup(); resolve(); }, 8000);
      function cleanup() {
        clearTimeout(timer);
        stop();
      }
    });
  }

  /** group：上翻加载更早历史（委托 feed 前插，保持滚动位置） */
  async function loadOlderGroupHistory() {
    if (!props.group || !dialogId.value || isLoadingMore.value) return;
    isLoadingMore.value = true;
    try {
      const container = transcript.value?.container();
      // cr-2052：原位校正走前插锚（锚缺席回落高度差）
      const hold = transcript.value?.anchorPrepend() ?? null;
      const prevHeight = container ? container.scrollHeight : 0;
      const older = await feed.loadOlderGroupHistory(dialogId.value, props.group.group_id);
      if (older && older.length > 0) {
        nextTick(() => {
          if (hold) hold.settle();
          else if (container) container.scrollTop = container.scrollHeight - prevHeight;
        });
      } else hold?.release();
    } finally {
      isLoadingMore.value = false;
    }
  }

  /** pair：上翻加载更早历史（REST /api/history 前插，保持滚动位置——自
   *  PairDialogView 并入；feedDialog 三态守卫同款） */
  async function loadOlderPairHistory() {
    if (!isPair.value || !dialogId.value || isLoadingMore.value) return;
    if (feedDialog.value?.status === 'loading' || !feedDialog.value?.hasMore) return;
    isLoadingMore.value = true;
    try {
      const container = transcript.value?.container();
      // cr-2052：原位校正走前插锚（锚缺席回落高度差）
      const hold = transcript.value?.anchorPrepend() ?? null;
      const prevHeight = container ? container.scrollHeight : 0;
      const a = props.a!;
      // cr-1328 P4a：群下钻（a = gid）上翻同传原序键
      const older = await feed.loadOlderPairHistory(dialogId.value, a, props.b!, isGroupKey(a) ? a + '~' + props.b! : undefined);
      if (older && older.length > 0) {
        nextTick(() => {
          if (hold) hold.settle();
          else if (container) container.scrollTop = container.scrollHeight - prevHeight;
        });
      } else hold?.release();
    } finally {
      isLoadingMore.value = false;
    }
  }

  /** 滚动到顶部阈值：按形态加载更早历史 */
  function onTopThreshold() {
    if (isGroup.value) {
      void loadOlderGroupHistory();
    } else if (isPair.value) {
      void loadOlderPairHistory();
    } else {
      void triggerLoadMore();
    }
  }

  // ════════════ 历史装载 watches（四形态）════════════

  /** pair 首屏装载（切换 / 刷新共用）：cr-1328 P4a——a 是 gid（g- 词形，群成员
   *  下钻）时会话键 = gid~member 原序（键库规格 member 恒最右，sort 重排指错
   *  目录）——convKey 直传。 */
  function loadPairFirstPage(): Promise<void> {
    const a = props.a!;
    const b = props.b!;
    const convKey = isGroupKey(a) ? a + '~' + b : undefined;
    return feed.loadPairHistory(pairDialog(a, b), a, b, false, convKey);
  }

  /** pair：切换格子（或首挂）→ 加载该会话对历史 + 滚底（自 PairDialogView 并入）。 */
  watch(() => [props.a, props.b], async ([a, b], _old, onCleanup) => {
    if (!a || !b) return;
    transcript.value?.reset(); // 清掉滚动外壳闭包残留
    const state = { cancelled: false };
    onCleanup(() => { state.cancelled = true; });
    await loadPairFirstPage();
    if (state.cancelled) return;
    nextTick(() => transcript.value?.scrollToBottom());
  }, { immediate: true });

  /** group：切换群组 → 加载该群历史（实时 group.message 由 feed.ingest 统一处理） */
  watch(() => props.group?.group_id, (newId, oldId, onCleanup) => {
    if (newId && newId !== oldId) {
      // 取消守卫：快速 A→B 切群时，A 的迟到回调不得对 B 的视图滚底
      let cancelled = false;
      onCleanup(() => { cancelled = true; });
      feed.loadGroupHistory(groupDialog(newId), newId).then(() => {
        if (!cancelled) nextTick(() => transcript.value?.scrollToBottom());
      });
    }
  }, { immediate: true });

  /** 会话切换：重置滚动外壳闭包状态 + 滚动到底部（四形态同管线——
   *  useChatShell 的 isUserScrolledUp/lastScrollTop 是闭包状态，不重置会
   *  跨会话残留：新会话不足一屏时 scroll 事件不触发，残留的"用户上翻"
   *  标志会停掉自动滚底并悬浮"回到底部"按钮） */
  watch(dialogId, (newId, oldId) => {
    traceSwitch('view-switch', `${dialogId.value}（DOM 更新前的 watch）`);
    // A1 视图停靠：切走先泊位。本 watch flush:'pre'——DOM 仍是旧会话内容，
    // 锚点此刻可捕获；分区条数须显式取旧 dialogId（dialogId 已变，rawMessages
    // computed 已指向新分区）。
    if (oldId) {
      const c = transcript.value?.container();
      const anchor = c ? captureViewAnchor(c) : null;
      const oldCount = feed.getRaw(oldId).length;
      if (anchor && oldCount > 0) parkView(oldId, { ...anchor, msgCount: oldCount });
      else clearParkedView(oldId); // 容器缺席/空会话：不驻留旧位
    }
    transcript.value?.reset();
    // 切回复位：泊位在场且切走期间无新消息（msgCount 相等 = fingerprint
    // unchanged 短路的视图侧等价判据——后台分区若收到直播帧，条数已变）
    // → reveal 原位复位不滚底；否则滚底读新。restoredFor 抑制首载完成后的
    // 自动滚底（loadingHistory watch），否则复位被后到的滚底覆盖。
    const parked = newId ? takeParkedView(newId) : undefined;
    if (newId && parked && parked.msgCount === rawMessages.value.length && rawMessages.value.length > 0) {
      restoredFor.value = newId;
      void nextTick(async () => {
        const ok = await transcript.value?.reveal(parked.anchorKey);
        const c = transcript.value?.container();
        if (ok && c && dialogId.value === newId) c.scrollTop = parked.scrollTop; // 像素级复位（reveal 只保证入屏）
      });
    } else {
      restoredFor.value = null;
      transcript.value?.scrollToBottom();
    }
    nextTick(() => {
      traceSwitch('dom-updated', `${dialogId.value} → ${rawMessages.value.length} 条消息上屏`);
    });
  });

  /** 切换 Agent（direct）：统一加载历史 + 滚动到底部。
   *  历史加载收敛于此（与 single 模式对齐）——此前分散在 AgentList/RunTracking/
   *  RunTrackingPanel/chat.ts 四处调用方，任何新导航入口漏调即"空白会话直到刷新"。
   *  保留的重复调用（矩阵入口的同 id 重入、chat.ts 恢复路径）由 feed 的
   *  requestId 时序守卫去重，不产生错误合并。
   *  immediate（2026-09-12 前端反馈）：视角是 keyed 选举席——single/group ↔
   *  talk 互切时本视图整体重挂载，挂载时 activeAgentId 早已就位（早在
   *  AgentList 点击时刻赋值）。缺 immediate 时挂载首调不触发，direct 分区
   *  停留在 showInbound 实时推入的入站消息——「收到主动消息点进会话只见
   *  该条、历史要刷新才回来」的根源（single watch 同款已有 immediate）。
   *  重复 loadHistory 由 feed 的 requestId 时序守卫去重，无重复合并风险。 */
  const isInitialHistoryLoad = ref(true);
  watch(() => roster.activeAgentId.value, (id) => {
    if (isGroup.value || isSingle.value || isPair.value) return;
    traceSwitch('view-watch', `activeAgentId=${id || '(空)'}`);
    isInitialHistoryLoad.value = true;
    if (id) chatStore.loadHistory(VIEWER_ID.value, id);
    transcript.value?.scrollToBottom();
  }, { immediate: true });

  /** single 切换：加载该会话历史（feed 分区 singleDialog；WS 流事件按 dialogId 自动路由） */
  watch(() => props.single?.id, (newId, oldId) => {
    if (!newId || newId === oldId) return;
    traceSwitch('view-watch', `single=${newId.slice(-8)}`);
    isInitialHistoryLoad.value = true;
    chatStore.loadHistory(VIEWER_ID.value, props.single!.agentId, newId);
    transcript.value?.scrollToBottom();
  }, { immediate: true });

  // 每次历史请求收口（分区 loading / converging → ready）：首次加载 → 滚动到
  // 底部；续拉 → 保持位置；内容不足一屏且还有更早历史 → 自动续拉。
  // 群聊不走此 direct 自动续拉逻辑（否则空群聊 hasMore=true + 内容不足一屏会无限递归
  // triggerLoadMore → 页面卡死）；群聊上翻由 loadOlderGroupHistory 按滚动触发。
  // 收口按分区状态判，不按 loadingHistory 布尔翻转判（cr-1647）：静默收敛
  //（converging）的落地同样可能让「不满一屏」的分区重新拥有更早历史——只认
  // loading 翻转会漏掉它的自动续拉（不满一屏 = 滚不动 = 无滚动事件，上翻入口全死）。
  watch(() => feedDialog.value?.status, (status, prev) => {
    if (isGroup.value || isPair.value || status !== 'ready') return;
    if (prev !== 'loading' && prev !== 'converging') return;
    traceSwitch('loading(false)', `${dialogId.value} 首屏=${isInitialHistoryLoad.value} hasMore=${chatStore.hasMoreHistory}`);
    if (isInitialHistoryLoad.value) {
      isInitialHistoryLoad.value = false;
      // A1 停靠：已按泊位复位的会话不被首载滚底覆盖（复位发生在 DOM 更新
      // 后、首载完成前——晚到的滚底会把它冲掉）；消费即清空。
      if (restoredFor.value === dialogId.value) restoredFor.value = null;
      else nextTick(() => transcript.value?.scrollToBottom());
    }
    if (chatStore.hasMoreHistory) {
      nextTick(() => {
        const el = transcript.value?.container();
        if (el && el.scrollHeight <= el.clientHeight && !isLoadingMore.value) void triggerLoadMore();
      });
    }
  });
  // 首屏请求收口（merged / unchanged / 失败皆计——feed 分区 firstPageSettleCount）
  // → 顶部阈值补判（cr-1647）。两种「视口停在阈值内、仍有更早历史、却无人
  // 触发」的形态：① 收口前滚到顶——triggerLoadMore 被在途窗口挡下（分页状态
  // 未定）且之后无重触发；② 泊位复位恰落在顶部——程序写 scrollTop 值未变时
  // 不派发 scroll 事件。只在首屏收口时刻补判（四形态同口径，经 onTopThreshold
  // 分发）：续拉落地由滚动补偿接管视口，在此重触发会与空页响应成环。
  watch(
    () => [dialogId.value, feedDialog.value?.firstPageSettleCount ?? 0] as const,
    ([id, settled], [prevId, prevSettled]) => {
      if (!id || id !== prevId || settled <= prevSettled) return;
      nextTick(() => {
        const el = transcript.value?.container();
        if (el && el.scrollTop <= TOP_THRESHOLD && !isLoadingMore.value) void onTopThreshold();
      });
    },
  );
  // loading=true 的时刻（加载指示器出现的时刻；click→此点 = 首帧未更新的时长）
  watch(() => chatStore.loadingHistory, (loading) => {
    if (loading && !isGroup.value && !isPair.value) traceSwitch('loading(true)', `${dialogId.value}（加载指示器应当出现）`);
  });

  /** TranscriptList 显示态（形态各异项收拢） */
  const topLoading = computed(() => isLoadingMore.value || (isPair.value ? feedDialog.value?.status === 'loading' : chatStore.loadingHistory));
  const firstLoadPending = computed(() => (isPair.value ? feedDialog.value?.status === 'loading' : chatStore.loadingHistory));

  /** 首屏收敛（cr-1869 头部刷新钮 / 右键菜单的会话面；页面级全量对账由
   *  ConversationView.refreshPage 叠加，cr-1996）：重拉首屏收敛到服务端权威。
   *  direct / single 走 convergeDialog(force)——禁指纹短路（本地直播行可能从未
   *  落盘，服务端「未变」时也要换回权威行）；pair / group 的内容源不走收敛写口，
   *  直接重拉首屏。首屏在途时 no-op（与上翻同一互斥口径）。收口姿势同首载：
   *  direct / single 置 isInitialHistoryLoad 让既有 status watch 滚底 + 不满一屏
   *  自动续拉；pair / group 的 status watch 早退，装载完显式滚底（切换会话后
   *  迟到的收口不滚）。 */
  function refreshHistory(): void {
    if (firstPageBusy.value) return;
    const id = dialogId.value;
    if (!id) return;
    /** pair / group 装载完滚底（身份守卫：await 期间切走的迟到收口不滚） */
    const settle = (): void => {
      if (dialogId.value === id) nextTick(() => transcript.value?.scrollToBottom());
    };
    if (isGroup.value) {
      const gid = props.group?.group_id;
      if (gid) void feed.loadGroupHistory(groupDialog(gid), gid).then(settle);
      return;
    }
    if (isPair.value) {
      void loadPairFirstPage().then(settle);
      return;
    }
    isInitialHistoryLoad.value = true;
    feed.convergeDialog(id, true);
  }

  return {
    isLoadingMore,
    onTopThreshold,
    topLoading,
    firstLoadPending,
    firstPageBusy,
    refreshHistory,
  };
}

export type ConversationHistory = ReturnType<typeof useConversationHistory>;