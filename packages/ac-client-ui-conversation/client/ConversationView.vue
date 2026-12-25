<script setup lang="ts">
// ============================================================
// client/ConversationView.vue —— 统一会话视图内核（四形态单一组件）
//
// 会话区重构产物（原 DialogView.vue 更名扩容）：
//   · group prop 非空 → 群聊（成员抽屉已迁 aux-sidebar 选区 / 改名随群域）
//   · single prop 非空 → 独立会话（消息渲染/direct 输入复用）
//   · a/b + readonly → 只读会话对（pair 视角：仅阅读消息，禁止编辑类
//     操作——无输入框/无 dock/无仪表/轮内动作关闭；原 PairDialogView
//     并入，消息渲染链经 TranscriptList/useTurnDisplayItems 单源共享）
//   · 皆空 → direct 会话（激活 Agent 对桶）
//
// conversation-view-split-plan（2026-09-24 拆分精简）后本视图 = 纯组合壳，
// 细节各归其位（方案：docs/design/archive/conversation-view-split-plan.md）：
//   · useConversationIdentity —— 四形态判定/对话寻址/头部目标/标题徽标/
//     席位与 dock 键的纯 computed 族
//   · useConversationHistory —— 三条 load-more 路径 + 全部装载 watch
//     （守卫与踩坑注释随迁在该文件）
//   · useGroupSend —— 群发 RPC + 发送锁（10s 兜底）
//   · header/ConversationHeader —— 头部模板与样式整块（pair 双端点头/
//     思维链开关/席位/反馈 chip 悬挂锚）
// 消息区住 TranscriptList（B 路线抽取）；滚动外壳随其在本地，本视图经
// ref 拿 scrollToBottom/reset/container（expose 面声明 = useConversationHistory
// 的 TranscriptListHandle）。
// 头部动作区开 conversation:header-widget 席位（list，order 序）：jobs chip
//（jobs 行）/ Token 仪表·System Prompt 预览（本行出厂）/ Agent·single 动作
//（agents/singles 行）经贡献自取 ownerProps；System Prompt 预览弹窗走
// overlay 席位（conversation 出厂贡献，开关态住 ui store）。
// ============================================================

import { ref, computed, inject, watch, onMounted, onBeforeUnmount, type Ref } from 'vue';
import type { Turn } from './types.ts';
import { VIEWER_ID } from './viewer.ts';
import { useChatStore } from './chatStore.ts';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useClientContext } from 'ac-client-runtime';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { bucketKey } from './feed.ts';
import { useQueueSeat } from './useQueuedMessages.ts';
import TranscriptList from './TranscriptList.vue';
import ConversationHeader from './header/ConversationHeader.vue';
import ComposerDock from './ComposerDock.vue';
import ChatInput from './ChatInput.vue';
import { useTurnDisplayItems } from './useTurnDisplayItems.ts';
import { useConversationIdentity, type ConversationViewProps } from './useConversationIdentity.ts';
import { operatorNoteOf, sessionRoleOf } from './sessionRole.ts';
import { useGroupSend } from './useGroupSend.ts';
import { useFeedStore } from './feedStore.ts';
import { useConversationHistory, type TranscriptListHandle } from './useConversationHistory.ts';

const props = defineProps<ConversationViewProps>();
const chatStore = useChatStore();
const roster = useRosterCore();
// feed 统一信息流（本视图剩余用点：isSingleFresh 空判定 / turns 渲染源；
// 历史装载路径的 feed 用点已随 useConversationHistory 迁出）
const feed = useFeedStore();
const ui = useUiStore();
/** 消息左右对齐基准（用户消息靠右；pair = viewer：两端非 user 全左气泡） */
const settingsAgentId = inject<Ref<string>>('settingsAgentId', ref(VIEWER_ID.value));

// ── 身份派生层（conversation-view-split-plan ①：四形态判定/对话寻址/头部
//    目标/标题徽标/席位与 dock 键的纯 computed 族单源）──
const identity = useConversationIdentity(props);
const {
  isGroup, isSingle, isPair,
  dialogId, rawMessages,
  presetChipLabel, title,
  jobsConversationId, headerWidgetData,
  dockAgentId, dockConversationId,
} = identity;

/** 会话身份（cr-1890）：single.origin（注册表 meta 透传）→ user / reception / task——
 *  用户侧气泡形态（我 / 介入）与介入标注的派生源；非 single 形态恒 user */
const sessionRole = computed(() => sessionRoleOf(props.single?.origin));
/** 前台判定会话隐去「入向消息」信封分隔行（克制版 v3：入站气泡已陈述原文） */
const RECEPTION_EVENT_FILTER = (text: string): boolean => !text.startsWith('[入向消息 · ');
const eventFilter = computed(() => (sessionRole.value === 'reception' ? RECEPTION_EVENT_FILTER : undefined));

/** 消息区 ref（TranscriptList 持滚动外壳，本视图经 expose 面驱动；
 *  类型 = TranscriptListHandle 结构化声明——见 useConversationHistory） */
const transcript = ref<TranscriptListHandle>();



// ── next-turn 排队面（座位键 = 身份派生层 dock 键；useQueueSeat 与
//    QueueDockHost 贡献同轴同实例，行级动作在贡献容器内编排——本视图
//    仅消费计数/整队列插话〔ChatInput 接线〕；agentId 兜底踩坑注释已
//    随键迁 useConversationIdentity）──
const queued = useQueueSeat(dockConversationId, dockAgentId);
const queuedItems = computed(() => queued.value?.items.value ?? []);

/** 整队列插话（DSH 手势：空草稿 + Cmd/Ctrl+Enter → FIFO 全部插话进运行中轮次） */
async function steerAllQueued() {
  if (!chatStore.contextBusy || !queued.value) return;
  for (;;) {
    const first = queued.value.items.value.at(0);
    if (!first) break;
    const outcome = await queued.value.steer(first.id);
    if (outcome !== 'steered') break; // 窗口已关/条目失效：停止（不报失败）
    chatStore.appendOwnSteered(first.preview);
  }
}

// ── 群发路径（conversation-view-split-plan ④：RPC group/send + 发送锁
//    迁 useGroupSend；direct/single 走 ChatInput 默认 store.sendMessage）──
const { groupTurnInProgress, sendGroupMessage } = useGroupSend(props);

/** 用户发送完成（ChatInput sent——三输入形态统一：direct/single 默认路径、
 *  group 自定义 onSend）：消息区立即贴底（cr-1536）——snap 瞬达 + 窗口期内
 *  增长（本地气泡 flush 上屏 / 群回显到达）持续贴底。fresh 开场首条消息时
 *  TranscriptList 尚未挂载（可选链静默；首条不足一屏无需滚）。 */
function onUserSent() {
  transcript.value?.scrollToBottom('snap');
}

// ── 历史装载编排（conversation-view-split-plan ③：三条 load-more 路径与
//    全部装载 watch 迁 useConversationHistory——守卫与踩坑注释逐字随迁）──
const { onTopThreshold, topLoading, firstLoadPending, firstPageBusy, refreshHistory } = useConversationHistory({ props, identity, transcript });

// ── 会话页右键菜单（cr-1869）：入口在页面根（头部 + 消息区 + composer 空白），
// 菜单本体住会话头（视图选择器模型 / ownerData 在那里——经 expose openContextMenu
// 转交）。两类落点让位原生菜单：可编辑目标（输入框 / contenteditable——粘贴是
// 比页面菜单更高频的意图）与选中文本（复制）。
const headerRef = ref<{ openContextMenu: (e: MouseEvent) => void }>();
function onContextMenu(e: MouseEvent) {
  const t = e.target instanceof Element ? e.target : null;
  if (t instanceof HTMLElement && (t.isContentEditable || t.closest('input, textarea'))) return;
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  if (sel && !sel.isCollapsed) return;
  headerRef.value?.openContextMenu(e);
}

// ── 渲染模型（useTurnDisplayItems 单源管线——B 路线抽取）──
const turns = computed<Turn[]>(() => (dialogId.value ? feed.getTurns(dialogId.value).value : []));
const turnDisplayItems = useTurnDisplayItems(turns);

/* ── 新会话开场（2026-09-18 布局重设计）──
 * single 空会话：输入框区域整体居中呈现（工作区选择 | 预设模式选择
 * 置于输入卡上方）。首条消息后回到常规底部布局。direct/群/pair 无此面。
 * 空判定与 ChatInput.sessionLocked 同源口径：无 lastActivity 且 feed
 * 分区无消息（首轮流式期间文件未落盘，feed 先看到）。 */
const isSingleFresh = computed(() =>
  isSingle.value
  && !props.single!.lastActivity
  && (!dialogId.value || feed.getRaw(dialogId.value).length === 0));

const streamingTailLen = computed(() => {
  const msgs = rawMessages.value;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'agent' && m.isStreaming) {
      return m.content.length + (m.reasoning_content?.length ?? 0) + (m.thinking?.length ?? 0);
    }
  }
  return 0;
});

/** TranscriptList 显示态（topLoading/firstLoadPending 由 history 层供给） */
const emptyText = computed(() => {
  if (isPair.value) return '这两个对象之间暂无会话记录';
  return isGroup.value ? '群聊开始 — 发送第一条消息吧' : '开始对话 — 发送第一条消息吧';
});
const showTurnActions = computed(() => !isGroup.value && !isPair.value);

/** 文件预览（全局单例：stores/ui.ts）。context 三来源（M32 工作区推导）：
 *  payload 显式（消息链透传——说话者 Agent + 所在会话键）> 视图形态
 *  （single = 会话 id；pair = 任一端点作 fallback）> 激活 Agent。 */
function handlePreviewFile(payload: string | { filePath: string; agentId?: string; conversationId?: string }) {
  const fallbackAgent = isPair.value
    ? (props.a || props.b || '')
    : (roster.activeAgentId.value || '');
  const fallbackConv = props.single
    ? props.single.id
    : (roster.activeAgentId.value ? bucketKey(VIEWER_ID.value, roster.activeAgentId.value) : '');
  if (typeof payload === 'string') {
    ui.openPreview(payload, fallbackAgent, fallbackConv);
  } else {
    ui.openPreview(
      payload.filePath,
      payload.agentId || fallbackAgent,
      payload.conversationId || fallbackConv,
    );
  }
}

// ── 会话分支（single 形态专用）：气泡分支按钮 → singleBoard.fork。
// 锚点 = 落盘行 message_id（persistedMsgId；TurnDisplayItem 已挡本地/直播
// 行——分支以落盘消息为终点，在途内容无权威边界）。分支成功即切进新会话
//（selectSingle → single watch 加载历史 + 滚底）；失败静默（服务方法已 warn）。
const clientCtx = useClientContext();
async function forkFromMessage(msgId: string) {
  if (!isSingle.value || !props.single || chatStore.contextBusy) return;
  await clientCtx?.get('singleBoard')?.fork(props.single.id, msgId);
}

// ── 手动刷新（cr-1869 刷新钮 / 溢出菜单项 / 右键菜单项——三入口同一）：
//    当前会话首屏收敛到服务端权威 + 页内全量对账（cr-1996）。刷新此前只覆盖
//    首屏——会话列表 / 群 / runs / jobs / 子 Agent / 票 / 装配视图 / pending
//    交互停在陈旧态时只能 F5。对账走 rpc.reconcile = 宿主换代的同一条恢复链
//    （各域幂等重拉）；feed 例外——断供收口不适用于 run 在途的人工刷新，由
//    上面的首屏收敛承担。名册走 RosterCore 公开面（与 AgentList 下拉刷新
//    同源）。首屏在途时入口已禁用（firstPageBusy）。──
function refreshPage(): void {
  refreshHistory();
  void roster.requestAgents();
  clientCtx?.rpc.reconcile?.();
}

// ── composer 浮层栈测高（cr-778 → 787）──
// 栈内含数量不定的 dock 卡 + 高度可变的输入卡（多行输入/附件/mention 弹层），
// 高度必须实测。ResizeObserver 在内容变更时同步回写。
//
// cr-788 起量的不再是「栈高」而是「可视区底边」：底边落在输入卡上缘再往下
// 重叠一段（COMPOSER_OVERLAP）。这样 dock 列是真浮层（消息从状态行背后经过），
// 但消息不会完全穿过输入卡——只在它上缘露出一条，读得出「下面还有内容」而
// 不至于把输入框糊满。
const composerStack = ref<HTMLElement>();
/** ChatInput 组件实例（取 cardEl 作输入卡元素——它的上缘就是可视区基准；
 *  cr-789：ChatInput 是多根 fragment 组件，$el 是占位文本节点，元素必须
 *  经 defineExpose 显式暴露） */
const composerInput = ref<{ cardEl?: HTMLElement } | null>(null);
const composerInset = ref(0);
/** 消息尾部留白（px）：滚到底时最后一条要停在**整个栈之上**，否则 dock 卡
 *  （排队/审批/任务…，高度随时可变）会盖住它的尾巴（cr-797 用户反馈）。
 *  = 内容浮在栈后的深度 = 输入卡上缘 − 栈顶 + OVERLAP。dock 列不存在时为
 *  OVERLAP，与旧行为一致。 */
const composerTail = ref(0);
let stackRO: ResizeObserver | null = null;

/** 可视区底边相对输入卡上缘的下沉量（px）：16px ≈ 让出一条「露出内容」的窄缝。
 *  想调大/调小就改这里——它就是「消息能压进输入框多少」的唯一旋钮。 */
const COMPOSER_OVERLAP = 16;

/** 实测并回写（nextTick 兜首次渲染，RO 兜后续一切变化；window resize 兜
 *  视口变化下 dock 卡换行这类 RO 未必捕获的抖动）。
 *
 *  两个量的关系（同一份实测的两个侧面）：
 *    inset 决定「可视区底边在哪」→ 内容能浮到栈后多深（浮层观感的来源）；
 *    tail  决定「滚到底时最后一条落在哪」→ 必须 ≥ 那个深度，否则被 dock 盖住。
 *  只算 inset 不算 tail，就是 cr-797 那个 bug：dock 列越高，被盖得越多。 */
function syncComposerInset() {
  const stack = composerStack.value;
  if (!stack) {
    composerInset.value = 0;
    composerTail.value = 0;
    return;
  }
  const stackRect = stack.getBoundingClientRect();
  const inputEl = composerInput.value?.cardEl;
  if (!inputEl) {
    // 无输入卡（正常不该发生）：退化为整栈高，等同「完全不重叠」
    composerInset.value = stack.offsetHeight;
    composerTail.value = 0;
    return;
  }
  const inputTop = inputEl.getBoundingClientRect().top;
  composerInset.value = Math.max(0, Math.round(stackRect.bottom - inputTop - COMPOSER_OVERLAP));
  composerTail.value = Math.max(0, Math.round(inputTop - stackRect.top + COMPOSER_OVERLAP));
}

watch(composerStack, (el) => {
  stackRO?.disconnect();
  stackRO = null;
  if (!el) {
    composerInset.value = 0;
    composerTail.value = 0;
    return;
  }
  stackRO = new ResizeObserver(syncComposerInset);
  stackRO.observe(el);
  syncComposerInset();
}, { flush: 'post' });

function onViewportResize() { syncComposerInset(); }
onMounted(() => {
  syncComposerInset();
  window.addEventListener('resize', onViewportResize);
});
onBeforeUnmount(() => {
  stackRO?.disconnect();
  window.removeEventListener('resize', onViewportResize);
});

</script>

<template>
  <div v-if="dialogId" class="chat-view" @contextmenu="onContextMenu">
    <!-- ═══ 头部（conversation-view-split-plan ②迁 header/ConversationHeader：
         pair 双端点 / 标题+徽标 / 思维链开关 / 席位 / 反馈 chip 悬挂锚）═══ -->
    <ConversationHeader
      ref="headerRef"
      :first-page-busy="firstPageBusy"
      @refresh="refreshPage"
      :is-pair="isPair"
      :is-group="isGroup"
      :a="props.a"
      :b="props.b"
      :title="title"
      :preset-chip-label="presetChipLabel"
      :owner-data="headerWidgetData"
      :members="props.group?.participants ?? null"
      :group-id="props.group?.group_id ?? null"
    />

    <div class="chat-body">
      <div class="chat-main" :class="{ 'composer-centered': isSingleFresh }">
        <!-- 消息区（fresh 开场模式不渲染：空滚动外壳 flex:1 会占满主区把
             输入卡压到底部——开场画面 = 居中的输入卡本身；首条消息后
             isSingleFresh 翻 false 挂载，滚动/装载链路由既有 watch 接管） -->
        <TranscriptList
          v-if="!isSingleFresh"
          ref="transcript"
          :items="turnDisplayItems"
          :message-count="rawMessages.length"
          :streaming-tail-len="streamingTailLen"
          :on-top-threshold="onTopThreshold"
          :loading="topLoading"
          :first-load-pending="firstLoadPending"
          :empty-text="emptyText"
          :show-actions="showTurnActions"
          :settings-agent-id="settingsAgentId"
          :conversation-id="jobsConversationId ?? undefined"
          :can-fork="isSingle"
          :user-variant="sessionRole === 'user' ? undefined : 'operator'"
          :operator-note="sessionRole === 'user' ? undefined : operatorNoteOf(sessionRole)"
          :event-filter="eventFilter"
          :bottom-inset="composerInset"
          :bottom-tail="composerTail"
          @preview-file="handlePreviewFile"
          @regenerate="chatStore.regenerateMessage"
          @delete-message="chatStore.deleteMessage"
          @edit="(msgId: any, newContent: any) => chatStore.editMessage(msgId, newContent)"
          @fork-from-message="forkFromMessage"
        />

        <!-- composer 浮层栈（cr-778）：dock 列 + 输入区脱离布局流，绝对定位
             贴底覆盖在消息区之上——消息区因此占满全高、内容真的从浮层底下滚过
             （此前三者同处 flex 列抢同一份高度，消息区底边被物理截断在 dock
             上缘，dock 透明与否都改变不了「像被遮挡」的观感）。高度由
             ResizeObserver 实测后写进 --composer-inset，消息区据此留出底部
             内边距（最后一条能滚出浮层），浮层顶缘另挂渐隐带。
             群视角 dock 隐藏（多成员无单一归属桶）；pair 只读无 composer。 -->
        <div
          v-if="!isPair && !isSingleFresh"
          ref="composerStack"
          class="composer-stack"
        >
          <div v-if="!isGroup" class="composer-dock-slot">
            <ComposerDock
              :agent-id="dockAgentId"
              :conversation-id="dockConversationId"
            />
          </div>

          <!-- 输入区（单实例条件接线：group = RPC 群发路径；direct/single =
               store.sendMessage 默认路径 + 排队手势） -->
          <ChatInput
            ref="composerInput"
            class="composer-input"
            :disabled="isGroup && groupTurnInProgress"
            :placeholder="isGroup ? (groupTurnInProgress ? 'Agent 回复中...' : '输入消息发送到群聊...') : undefined"
            :on-send="isGroup ? sendGroupMessage : undefined"
            :single="isGroup ? null : (props.single ?? null)"
            :queued-count="isGroup ? 0 : queuedItems.length"
            :on-steer-all-queued="isGroup ? undefined : steerAllQueued"
            @sent="onUserSent"
          />
        </div>

        <!-- single 空会话：fresh 模式（顶部工作区|预设选择行 + 输入卡，
             整体垂直居中；首条消息后回常规底部布局）——开场无 dock、不浮层 -->
        <ChatInput
          v-else-if="isSingleFresh && !isPair"
          fresh
          :single="props.single ?? null"
          :queued-count="queuedItems.length"
          :on-steer-all-queued="steerAllQueued"
          @sent="onUserSent"
        />
      </div>
      <!-- 群视角右侧抽屉已迁 aux-sidebar 选区（ui-group 经 aside 区域贡献） -->
    </div>
  </div>

  <!-- 无对话（direct 未选中 / 无群组）空态 -->
  <div v-else class="chat-view empty-chat">
    <div class="empty-state">
      <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" opacity="0.15">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <p>{{ isGroup ? '选择一个群组开始聊天' : '选择一个 Agent 开始对话' }}</p>
    </div>
  </div>
</template>

<style scoped>
.chat-view {
  flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden;
  background: var(--bg-base);
}
.empty-chat { align-items: center; justify-content: center; color: var(--text-3); }
.empty-state { text-align: center; padding: 40px; }
.empty-state svg { margin-bottom: 12px; }
.empty-state p { font-size: 15px; }

.chat-body { flex: 1; display: flex; overflow: hidden; }
/* 消息区与 composer 浮层栈的包含块（浮层 absolute 的锚）。
   min-height: 0 是浮层定位的前提：flex 项默认 min-height:auto 会被内容撑高，
   main 一旦超出父高，absolute bottom:0 的浮层就被锚到「看不见的下方」 */
.chat-main { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; }
/* ── 新会话开场居中（single 空会话）：消息区不渲染，composer 区块
   垂直居中——视觉焦点聚在"开始会话"这一步 ── */
.chat-main.composer-centered { justify-content: center; }

/* ── composer 浮层栈（cr-778）：dock 列 + 输入区脱流贴底，覆盖在消息区之上。
   消息区不再被压缩（占满全高），内容真的从浮层底下穿过；--composer-inset
   由 ResizeObserver 实测写入，供消息区尾部留白与回到底部按钮抬升消费。
   z-index 让浮层恒在消息之上（滚动条/悬浮按钮另行抬升）。 ── */
.composer-stack {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 10;
}
/* dock 列：相对定位 —— 卡自带 margin 需要包含块，避免外边距向栈外塌陷 */
.composer-dock-slot {
  position: relative;
  display: flow-root;
}
/* 渐隐带（cr-781/785/788）：**不要**在栈顶加渐隐带。cr-788 起消息真的从 dock
   列背后经过（可视区底边落在输入卡上缘 + 16px），带子若留在栈顶会形成一圈
   「淡出→又满强度」的空洞；浮层边缘的硬切线由浮层自身承担（dock 卡与输入卡
   都是不透明面），这正是真浮层的正常观感。 */
</style>
