<!-- TranscriptList.vue —— 会话消息区统一组件（会话区重构 B 路线抽取）
  原 DialogView / PairDialogView 各持一份的「滚动容器 + 分隔符 + 逐轮渲染 +
  回到底部 + 空态/加载指示」整块收拢单源；四视角（direct/group/single/
  pair·readonly）共用。滚动外壳（useChatShell）随容器住在本地——宿主经
  defineExpose 拿 scrollToBottom/reset/container（发送后滚底、切换会话重置、
  历史前插滚动补偿需要容器元素）。
  空态 gate：无消息 && 首载未回（firstLoadPending）→ 加载占位而非「开始
  对话」——首开有历史的会话不再被误导成空白新会话。 -->
<script setup lang="ts">
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue';
import { formatRelativeTime, eventLineExpandable } from './format.ts';
import { BusyRing, Icon, Modal, Tooltip } from '@agentchat/webui-kit';
import { useChatShell, type ScrollMode } from './useChatShell.ts';
import { holdPrependAnchor, type PrependAnchorHold } from './prependAnchor.ts';
import { scheduleFrame } from './frameScheduler.ts';
import type { DisplayItem } from './types.ts';
import TurnDisplayItem from './Message/TurnDisplayItem.vue';
import InjectCardHost from './Message/InjectCardHost.vue';

const props = defineProps<{
  /** 渲染管线产物（useTurnDisplayItems） */
  items: DisplayItem[];
  /** 消息总数（空态 gate） */
  messageCount: number;
  /** 流式尾部长度（滚动跟随信号——流式期间不判「用户上翻」） */
  streamingTailLen: number;
  /** 上翻阈值回调（宿主编排历史加载：direct 续拉 / group·pair 前插） */
  onTopThreshold: () => void;
  /** 顶部加载指示（续拉/加载进行中；空态时由加载占位承担，避免双重提示） */
  loading: boolean;
  /** 首载未回（无消息且加载中 → 加载占位） */
  firstLoadPending: boolean;
  /** 空态文案（形态各异，宿主供） */
  emptyText: string;
  /** 轮内操作（regenerate/edit/…；group 与 readonly 形态传 false） */
  showActions: boolean;
  /** 左右对齐基准（用户消息靠右——镜像 TurnDisplayItem 同名 prop，透传） */
  settingsAgentId: string;
  /** 所在会话键（M32 文件预览工作区推导；透传 TurnDisplayItem） */
  conversationId?: string;
  /** 分支能力接线（single 形态传 true；透传 TurnDisplayItem.canFork） */
  canFork?: boolean;
  /** 用户侧气泡形态 / 介入标注（cr-1890；透传 TurnDisplayItem——宿主按会话身份派生） */
  userVariant?: 'operator';
  operatorNote?: string;
  /** 事件分隔行过滤（cr-1890：返回 false 的行不画——前台判定会话隐去「入向消息」
   *  信封行：入站原文已由入站气泡陈述，信封是给判定者的材料；展开查看的需求让位） */
  eventFilter?: (text: string) => boolean;
  /** 可视区裁剪量（px，cr-778/788）——wrapper 的 padding-bottom 与回到底部按钮抬升 */
  bottomInset: number;
  /** 尾部留白（px，cr-797）——滚到底时最后一条要停在**整个 composer 栈之上**：
   *  dock 列（排队/审批/任务…，高度随时可变）会盖住它的尾巴。
   *  = 内容浮在栈后的深度（宿主实测：输入卡上缘 − 栈顶 + 重叠量）。 */
  bottomTail: number;
}>();

const emit = defineEmits<{
  (e: 'preview-file', payload: string | { filePath: string; agentId?: string; conversationId?: string }): void;
  (e: 'regenerate', msgId: string): void;
  (e: 'delete-message', msgId: string): void;
  (e: 'edit', msgId: string, newContent: string): void;
  (e: 'fork-from-message', msgId: string): void;
}>();

// ── 事件行全文弹窗（cr-1820 2026-12-17）：长事件行（判据 eventLineExpandable——
// 含换行 / 超阈值，jobs 回执等多段通知）行内单行省略为可点按钮，点击后弹窗显式
// 全文；短行不走此态（纯文本分隔无可点语义） ──
const expandedEvent = ref<{ text: string; timestamp?: number } | null>(null);

/** 事件行是否被宿主过滤（cr-1890 eventFilter：前台判定会话隐去入向消息信封行） */
function eventHidden(item: DisplayItem): boolean {
  return !!props.eventFilter && item.timeText !== undefined && !props.eventFilter(item.timeText);
}

const messagesContainer = ref<HTMLElement>();

/** 外壳底部内边距 = composer 浮层实测高度（cr-785）：把滚动可视区裁到浮层顶缘。
 *  container 的 height:100% 相对 wrapper 的 content box，因此 padding-bottom 一加，
 *  可视高度就减掉浮层那段——滚到底时最后一条天然停在浮层上方，内容不在输入区
 *  背后继续移动。副产物：滚动条也只在可视区内，不会伸到浮层后面。 */
const wrapperStyle = computed(() =>
  props.bottomInset > 0 ? { paddingBottom: `${props.bottomInset}px` } : undefined,
);

// ── 滚动外壳（统一四形态；signal = 渲染条目数 + 流式尾长——条目粒度
// 对「新增矮卡」敏感，原始消息数不敏感：step 行挂进既有轮次，消息数与
// 尾长都不变（cr-1537））──
const shell = useChatShell({
  container: messagesContainer,
  onTopThreshold: () => props.onTopThreshold(),
  signal: () => [props.items.length, props.streamingTailLen] as const,
});
const isUserScrolledUp = computed(() => shell.isUserScrolledUp.value);

// ── 上翻前插锚（cr-2052）：续拉 / 补挂把条目前插到内容顶部时，按「首个可见
// 条目」的视口偏移校正 scrollTop（高度差补偿会把指示器 / content-visibility
// 占位展开等非前插增长全算成补偿——机制与实测见 prependAnchor.ts）。同一
// 时刻只持有一个锚：新持即释放旧的；会话切换 / reveal 定位 / 卸载即释放。──
let anchorHold: PrependAnchorHold | null = null;
function holdAnchor(): PrependAnchorHold | null {
  anchorHold?.release();
  const box = messagesContainer.value;
  anchorHold = box ? holdPrependAnchor(box, shell.writeScrollTop) : null;
  return anchorHold;
}
function releaseAnchor(): void {
  anchorHold?.release();
  anchorHold = null;
}

// ── 窗口化挂载（2026-01-00 首载分帧引入；2026-09-24 收口为「首载窗口 + 上翻分帧」）──
// 背景：历史首载时页内全部 thinking/正文/工具输出在同一次 Vue flush 里同步跑
// markdown-it + highlight.js（基准实测重页 ~60ms 主线程阻塞；大会话 800+ 条
// 单帧挂载 = 秒级卡顿）。现行语义：
//   · 切入/首载只挂尾部 INITIAL_WINDOW 条（最新消息在视口内）；
//   · 更旧条目仅当用户上翻时分帧补挂（REFILL_BATCH × 16ms 让出主线程）；
//   · 补挂按「用户是否在底部」二选一补偿——贴底态重贴底（视口静止）；
//     上翻态保持距顶偏移（不跳）。
// 流式追加与续拉前插不回退窗口（renderFrom 归零后不再置位）。
const INITIAL_WINDOW = 24;
const REFILL_BATCH = 24;

/** 渲染窗口起始索引（0 = 全量已挂） */
const renderFrom = ref(0);
/** 补挂下一批是否已登记到调度器（cr-1287 P4-2：原 setTimeout 节拍归一） */
let refillQueued = false;

function clearRefill() {
  // 已登记的任务不自撤（调度器无按任务取消的持有句柄）；用 refillQueued
  // 标志失效——任务执行时见标志为 false 即自行退出，等价于取消
  refillQueued = false;
}

/** 分帧补挂进行中（重入短路判据：进行中的分帧说明本会话尚未完整挂载） */
function refilling(): boolean {
  return refillQueued;
}

/** 逐批补挂（cr-1287 P4-2：批次间隔归一为帧节拍——调度器 scroll 阶段，
 *  与滚动引擎同帧有序：补挂产生的高度变化当帧即被滚动修正吸收。
 *  补齐即停；归零登记见 renderFrom watch） */
function scheduleRefill() {
  if (refillQueued || renderFrom.value === 0) return;
  refillQueued = true;
  scheduleFrame('scroll', () => {
    if (!refillQueued) return; // 已被 clearRefill 失效
    refillQueued = false;
    if (renderFrom.value === 0) return;
    const box = messagesContainer.value;
    const keepBottom = !shell.isUserScrolledUp.value;
    const prevHeight = box?.scrollHeight ?? 0;
    const prevTop = box?.scrollTop ?? 0;
    // 上翻态：补挂前持锚（锚缺席——无可见条目——回落高度差）
    const hold = keepBottom ? null : holdAnchor();
    renderFrom.value = Math.max(0, renderFrom.value - REFILL_BATCH);
    void nextTick(() => {
      const el = messagesContainer.value;
      if (el) {
        if (keepBottom) el.scrollTop = el.scrollHeight - el.clientHeight; // 贴底：视口静止
        else if (hold) hold.settle();                                    // 上翻：锚点原位
        else el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
      }
      scheduleRefill();
    });
  });
}

// fullyMounted = 本组件实例内「已完整挂载过」的会话键记忆：同实例切回
//（single→single，DOM 还在）命中即不重置 renderFrom——已挂组件树零重建。
// 组件重挂（视角切换 talk↔single）后记忆随实例消亡——重挂恒窗口化是
// 有意为之（旧 DOM 已销毁，全量重建没有意义；「切回即全量恢复」曾按
// 模块级记忆实现过，方向反了——窗口化才是切换的预期成本）。
const fullyMounted = new Set<string>();
const currentCid = computed(() => props.conversationId);
// watch immediate 覆盖重挂路径（视角切换后分区缓存已就位、items 挂载即
// 全量）：首调 prevCid undefined → switched=false 走 firstLoad 窗口化——
// 此前无 immediate 时 mount 首触发不跑，renderFrom 保持 0 = 单帧全量挂载。
watch(
  [() => props.conversationId, () => props.items.length],
  ([cid, len], [prevCid, prevLen]) => {
    const switched = cid !== prevCid && prevCid !== undefined;
    const firstLoad = (prevLen ?? 0) === 0 && len > 0;
    if (!switched && !firstLoad) return;
    // 重入短路（仅同实例切换）：已完整挂载过且窗口未越界 → 不重置
    // renderFrom（已挂组件树零重建）。越界守卫：上个会话是大列表时窗口
    // 起点可能已超本会话条数——不拦会一条不渲染且无人再调度补挂。
    // 重挂场景（immediate 首调 prevCid undefined）不走短路——恒窗口化。
    if (switched && typeof cid === 'string' && fullyMounted.has(cid) && !refilling()
      && renderFrom.value < len) {
      return;
    }
    clearRefill();
    // 首载窗口化：只挂尾部 INITIAL_WINDOW 条，不自动逐批补挂（自动补挂
    // 的逐批强制 layout 是切换卡顿主体）；用户上翻时才分帧补挂。
    renderFrom.value = len > INITIAL_WINDOW ? len - INITIAL_WINDOW : 0;
    if (renderFrom.value === 0 && typeof cid === 'string') fullyMounted.add(cid); // 小列表天然全量
  },
  { immediate: true },
);
// 补挂归零（用户上翻分帧补完）→ 登记当前会话为已完整挂载
watch(
  () => renderFrom.value,
  (from) => { if (from === 0 && currentCid.value) fullyMounted.add(currentCid.value); },
);

// 用户上翻：分帧补挂剩余条目（旧语义「立即全量」在大会话 = 一次性渲染
// 千余组件的长任务；复用 16ms 分帧让出主线程，滚动保持跟手）
watch(() => shell.isUserScrolledUp.value, (up) => {
  if (!up || renderFrom.value === 0) return;
  clearRefill();
  scheduleRefill();
});

onBeforeUnmount(() => { clearRefill(); releaseAnchor(); });

/** 滚动定位到指定条目（视图停靠原位复位——viewParking；机制立于 cr-230）：
 *  按 item key 找 DOM 锚。窗口化挂载（renderFrom > 0 = 更旧条目未挂）时先
 *  全量挂载再定位——目标可能在窗口外，须 await nextTick 等 v-if 重渲染。
 *  锚缺席（条目已不在 items）→ false，调用方静默。 */
async function reveal(key: string): Promise<boolean> {
  releaseAnchor(); // 显式定位优先于锚定（全量挂载会整体重排）
  if (renderFrom.value !== 0) {
    clearRefill();
    renderFrom.value = 0; // 定位优先于分帧性能（一次性全挂）
    await nextTick();
  }
  const box = messagesContainer.value;
  if (!box) return false;
  const el = box.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(key)}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  return true;
}

defineExpose({
  scrollToBottom: (mode?: ScrollMode) => shell.scrollToBottom(mode),
  reset: () => { releaseAnchor(); shell.reset(); },
  container: () => messagesContainer.value,
  reveal,
  /** 上翻前插持锚（cr-2052）：续拉落地前调用，nextTick 后 settle；锚缺席 null */
  anchorPrepend: holdAnchor,
});
</script>

<template>
  <!-- 可视区裁剪在 composer 浮层顶缘（cr-785）：wrapper 的 padding-bottom =
       浮层实测高度，.messages-container（height:100%）因此只到浮层上缘——
       消息滚到边界即被裁掉，不会在输入区背后继续移动（「遮挡错觉」的来源）。
       wrapper 的 overflow:hidden 让它成为真正的裁剪边界。 -->
  <div class="messages-wrapper" :style="wrapperStyle">
    <div ref="messagesContainer" class="messages-container" @scroll="shell.onScroll">
      <div class="messages-content">
        <!-- 空态 gate（首载未回 = 加载占位，不显示「开始对话」） -->
        <div v-if="messageCount === 0" class="empty-state">
          <template v-if="firstLoadPending">
            <BusyRing :size="28" class="empty-state-spinner" />
            <p>正在加载历史消息…</p>
          </template>
          <template v-else>
            <Icon name="message-square" :size="48" class="empty-state-icon" />
            <p>{{ emptyText }}</p>
          </template>
        </div>

        <template v-for="(item, idx) in items" :key="item.key ?? `${item.type}-${idx}`">
          <!-- 首载分帧：窗口外的（更旧）条目在后续帧补挂；data-item-key =
               reveal 定位锚（视图停靠原位复位） -->
          <template v-if="idx >= renderFrom">
          <div v-if="item.type === 'time-separator'" class="time-separator">
            <span class="time-separator-text">{{ item.timeText }}</span>
          </div>
          <!-- 事件行（cr-1820）：长文本（含换行 / 超阈值——jobs 回执等多段通知）单行
               省略为可点按钮，点击弹窗显式全文；短行维持纯文本分隔 -->
          <template v-else-if="item.type === 'event'">
          <!-- 过滤命中（eventFilter）的行整体不画——仍占 v-else-if 分支，不得落到
               末尾 TurnDisplayItem（turn 缺席即崩，cr-1890 真机实锤） -->
          <div v-if="!eventHidden(item)" class="event-separator" :class="{ 'event-separator--inline': item.midRun }">
            <span v-if="item.timestamp && item.showTime !== false" class="event-separator-time">{{ formatRelativeTime(item.timestamp) }}</span>
            <button
              v-if="eventLineExpandable(item.timeText ?? '')"
              type="button"
              class="event-separator-text is-expandable"
              title="点击查看全文"
              @click="expandedEvent = { text: item.timeText ?? '', timestamp: item.timestamp }"
            >
              <span class="event-separator-text-body">{{ item.timeText }}</span>
              <Icon name="chevron-right" :size="12" class="event-separator-expand-icon" />
            </button>
            <span v-else class="event-separator-text">{{ item.timeText }}</span>
          </div>
          </template>
          <div v-else-if="item.type === 'error'" class="error-separator">
            <span v-if="item.timestamp && item.showTime !== false" class="error-separator-time">{{ formatRelativeTime(item.timestamp) }}</span>
            <span class="error-separator-text">{{ item.timeText }}</span>
          </div>
          <!-- 注入卡独立降级位（前后皆无 agent 轮可挂——会话仅机制行/失败
               run 收尾）：与挂轮卡同组件，占独立一行；外框与轮次同宽同缩进
               （cr-2047：此前 width:100% 横跨会话宽，与 70% 轮次列错位） -->
          <div v-else-if="item.type === 'inject' && item.inject" class="standalone-inject">
            <InjectCardHost
              :card="item.inject"
              :agent-id="item.inject?.agent_id"
              :conversation-id="conversationId"
              degraded
              @preview-file="(fp: string) => emit('preview-file', { filePath: fp, agentId: item.inject?.agent_id, conversationId })"
            />
          </div>
          <!-- data-item-key 透传组件根 .turn-item = reveal 定位锚 -->
          <TurnDisplayItem
            v-else
            :data-item-key="item.key"
            :item-key="item.key"
            :turn="item.turn!"
            :settings-agent-id="settingsAgentId"
            :show-actions="showActions"
            :continuation="item.continuation"
            :conversation-id="conversationId"
            :can-fork="canFork"
            :user-variant="userVariant"
            :operator-note="operatorNote"
            @regenerate="emit('regenerate', $event)"
            @delete-message="emit('delete-message', $event)"
            @edit="(msgId: any, newContent: any) => emit('edit', msgId, newContent)"
            @preview-file="emit('preview-file', $event)"
            @fork-from-message="emit('fork-from-message', $event)"
          />
          </template>
        </template>

        <!-- 尾部留白（cr-795/796/798）：可视区底边压在输入卡上缘再往下 overlap
             那一段（浮层观感的来源），所以滚到底时内容会落进 composer 栈里。
             留白高度 = bottomTail（宿主实测「输入卡上缘 − 栈顶 + overlap」）——
             **dock 列有多少张卡、多高都自动算进去**，最后一条恒停在栈顶之上。
             再叠 --composer-extra 作为额外呼吸位：默认值声明在 apps/ui 布局令牌里
             （:root 0px，可见可覆盖），这里的 var() 第二参是同值兜底——本包被别的
             宿主装配、没那套令牌时也成立。两者都不受 ResizeObserver 覆盖。 -->
        <div
          v-if="bottomInset > 0"
          class="composer-spacer"
          aria-hidden="true"
          :style="{ height: `calc(${bottomTail}px + var(--composer-extra, 0px))` }"
        />
      </div>
    </div>

    <!-- 顶部加载指示（cr-2052）：浮层，不进滚动内容——在流内会随出现 / 落地
         消失各推内容一次（~53px），且污染续拉落地时刻的补偿测量。空态时由
         容器内的加载占位承担（避免双重提示）。 -->
    <div v-if="messageCount > 0 && loading" class="history-loading" role="status">
      <BusyRing :size="16" />
      <span class="history-loading-text">加载历史消息中…</span>
    </div>

    <!-- 定位锚与 Tooltip 分层（2026-10-04 cr-222）：kit Tooltip 根 span 是
         position:relative（::after 提示的锚），直接包 abs 按钮会劫持其包含块
         ——按钮漂出 wrapper 被 overflow:hidden 裁剪。锚 div 独立承担悬浮定位，
         按钮回归文档流。 -->
    <Transition name="scroll-btn">
      <!-- 抬升 = bottomInset + bottomTail（= 整个 composer 栈高，cr-797）：只抬
            bottomInset 的话按钮会落在「输入卡上缘 + overlap」那条带里，正好被
            dock 列 / 输入卡盖住点不到；两者相加才是栈顶，按钮恒在可见区之上。 -->
      <div
        v-if="isUserScrolledUp"
        class="scroll-to-bottom-anchor"
        :style="{ bottom: 12 + bottomInset + bottomTail + 'px' }"
      >
        <Tooltip text="回到底部" placement="top">
          <button class="scroll-to-bottom-btn" aria-label="回到底部" @click="shell.scrollToBottom('glide')">
            <Icon name="chevron-down" :size="20" />
          </button>
        </Tooltip>
      </div>
    </Transition>

    <!-- 事件行全文弹窗（cr-1820）：行内单行省略的机制通知点击后在此显式全文
         （pre-wrap 保段落换行）；head-extra = 行时刻 -->
    <Modal :visible="expandedEvent !== null" title="系统事件" :width="560" @close="expandedEvent = null">
      <template #head-extra>
        <span v-if="expandedEvent?.timestamp">{{ formatRelativeTime(expandedEvent.timestamp) }}</span>
      </template>
      <div v-if="expandedEvent" class="event-full-text">{{ expandedEvent.text }}</div>
    </Modal>
  </div>
</template>

<style scoped>
/* 消息区外壳：占满 chat-main 剩余高度 + 裁切。padding-bottom 由 inline style 给
   （cr-785/788）——.messages-container（height:100%）的底边因此落在
   「输入卡上缘 + overlap」：滚动中的内容会从 dock 列背后经过（真浮层），
   而**滚到底**时由尾部 .composer-spacer 把最后一条顶回输入卡上缘之上。 */
.messages-wrapper { flex: 1; position: relative; overflow: hidden; }
/* 底部留白归内容尾部的 .composer-spacer（cr-778/794）——不放滚动容器的 padding：
   padding 是「容器自己的」空间，在 border-box + overflow 组合里容易与
   box-sizing/min-height 相互作用，且 scoped 特异性会压掉 DevTools 手改；
   做在内容元素上是「内容的一部分」，加大它就必然加长可滚动距离 */
.messages-container {
  height: 100%;
  overflow-y: auto;
  /* 自管滚动视口禁浏览器滚动锚定：贴底跟随期间上方内容收缩（思考卡
     收折/markdown 重排）时锚定会自动下调 scrollTop 补偿锚点，与跟随
     引擎的写入打架且派发 scroll 事件——在净高度不变的帧被方向判定
     误读为用户上滚 → 跟随永久死亡（贴底时新卡不上屏滚动）。塌缩
     补偿由 useChatShell 豁免逻辑自管，锚定是多余的第二引擎。 */
  overflow-anchor: none;
  overflow-x: hidden;
  padding: var(--space-4);
}
.messages-content { display: flex; flex-direction: column; gap: var(--space-2); width: 100%; max-width: 100%; margin: 0 auto; min-height: 100%; }
/* 尾部留白块：基础高度 = bottomTail（inline，= 内容浮在 composer 栈后的深度，
   dock 高度已含在内），额外呼吸位吃 --composer-extra（默认 0，声明在
   apps/ui 布局令牌）；flex: none 保证不被压缩 */
.composer-spacer { flex: none; }
/* 滚动条配方与悬停 / 滚动显隐归 kit 全站单源（tokens.css + installAutoHideScrollbars，
   cr-1773）——此前此处 :hover 驱动显隐，Chromium 不重算 :hover 离开后的滚动条伪元素样式，
   指针移走 thumb 仍停在显色态 */

.empty-state { text-align: center; padding: 40px; color: var(--text-3); }
/* 空态气泡：kit Icon（cr-1985 原内联 SVG 同图）；弱化到 0.2 不透明度 */
.empty-state-icon { margin-bottom: 12px; opacity: 0.2; }
.empty-state p { font-size: var(--fs-lg); }

.time-separator { display: flex; align-items: center; justify-content: center; user-select: none; }
.time-separator-text { font-size: var(--fs-sm); color: var(--text-3); padding: 2px 12px; letter-spacing: 0.5px; }
/* 事件行：容器居中（max-width + auto margin）+ 内容左对齐（cr-1535 2026-12-02）——
   居中排版下多行事件文本每行起点漂移、与消息列阅读线不齐；时间与正文共用容器
   内衬这条左边线（正文 span 不再自带横向 padding），主区 ≥420px 时恰与轮次
   文本列（头像 32 + 间距 10）齐平 */
.event-separator { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; user-select: none; width: 100%; max-width: 720px; margin: 4px auto; padding-left: min(42px, 10%); padding-right: min(42px, 10%); }
/* run 中插播事件（前后均为同 agent 轮）：紧凑——文字直接复用下方通用
   .event-separator-text（无背景/边框，与时间分隔控件同视觉，只要文字）；
   仅收紧行距与隐藏时间，弱化对阅读流的切断感；内衬沿用基础行，与紧随的
   延续轮（is-cont 同为 42px）文本列同线 */
.event-separator--inline { margin: 1px auto; }
.event-separator--inline .event-separator-time { display: none; }
.event-separator-time { font-size: var(--fs-xs); color: var(--text-3); letter-spacing: 0.3px; line-height: 1.4; }
/* 事件文本（cr-1820 起单行省略）：短行 = 纯文本 span；长行（is-expandable，判据
   eventLineExpandable）= 复位原生 button——文本体省略 + 尾随 chevron 示可点，点击
   弹窗显式全文（多段 jobs 回执不再把会话流撑成长列；原生 button 键盘可达） */
.event-separator-text { font-size: var(--fs-sm); color: var(--text-3); padding: 2px 0; letter-spacing: 0.5px; white-space: nowrap; text-align: left; max-width: 100%; }
.event-separator-text:not(.is-expandable) { display: block; overflow: hidden; text-overflow: ellipsis; }
.event-separator-text.is-expandable { display: inline-flex; align-items: center; gap: 4px; min-width: 0; border: 0; background: transparent; margin: 0; font-family: inherit; line-height: inherit; cursor: pointer; }
.event-separator-text.is-expandable:hover { color: var(--text-1); }
.event-separator-text-body { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.event-separator-expand-icon { flex-shrink: 0; color: var(--text-3); }
.event-separator-text.is-expandable:hover .event-separator-expand-icon { color: var(--text-1); }
/* 弹窗全文：pre-wrap 保留通知的段落换行；可选可复制（分隔行本体 user-select:none） */
.event-full-text { padding: 14px 16px; font-size: var(--fs-md); line-height: 1.6; color: var(--text-1); white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; user-select: text; }
/* 错误行：与事件行同构（cr-1985 对齐——左对齐 + 同容器内衬；原居中排版多行起点
   漂移，cr-1535 事件行已改而错误行未跟进）。正文 err 墨色，时间 err 70% */
.error-separator { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; user-select: none; width: 100%; max-width: 720px; margin: 4px auto; padding-left: min(42px, 10%); padding-right: min(42px, 10%); }
.error-separator-time { font-size: var(--fs-xs); color: rgba(var(--err-rgb), 0.7); letter-spacing: 0.3px; line-height: 1.4; }
.error-separator-text { font-size: var(--fs-sm); color: var(--err); padding: 2px 0; letter-spacing: 0.5px; text-align: left; word-break: break-word; }

/* 注入卡独立降级位外框（cr-2047）：与 .turn-item 同宽约束 + 头像列 42px 内衬——
   独立卡与轮次文本列同线，不再横跨会话宽 */
.standalone-inject {
  max-width: min(100%, max(70%, 440px));
  padding-left: 42px;
}

/* 顶部加载指示浮层（cr-2052）：贴可视区顶缘居中的胶囊——盖在首条可见内容上，
   实底 + 阴影保证可读；z 低于回到底部按钮锚（50） */
.history-loading {
  position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 40;
  display: flex; align-items: center; gap: 8px; padding: 4px 12px;
  border: 1px solid var(--line); border-radius: 999px;
  background: var(--bg-base); color: var(--text-3); font-size: var(--fs-md);
  box-shadow: var(--shadow-pop); pointer-events: none;
}
/* 空态加载占位（kit BusyRing 居中大号；对齐空态 svg 的 margin-bottom） */
.empty-state-spinner { margin-bottom: 12px; }
.history-loading-text { user-select: none; }

/* 悬浮定位归锚（cr-222）：inset/z-index 在锚上，按钮回归文档流外观件 */
.scroll-to-bottom-anchor { position: absolute; bottom: 12px; right: 16px; z-index: 50; }
.scroll-to-bottom-btn {
  width: 40px; height: 40px; border: 1px solid var(--line-strong);
  border-radius: 50%; background: var(--bg-base); color: var(--text-2);
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  box-shadow: var(--shadow-pop); padding: 0;
  transition: box-shadow var(--dur-base), transform var(--dur-base), background var(--dur-base);
}
.scroll-to-bottom-btn:hover { transform: translateY(-1px); background: var(--bg-surface); }
.scroll-to-bottom-btn:active { transform: translateY(0); }
.scroll-btn-enter-active, .scroll-btn-leave-active { transition: opacity var(--dur-base), transform var(--dur-base); }
.scroll-btn-enter-from, .scroll-btn-leave-to { opacity: 0; transform: translateY(8px); }

@media (max-width: 768px) {
  .messages-container { padding: var(--space-2); }
  .scroll-to-bottom-anchor { right: 12px; }
  .standalone-inject { max-width: 88%; }
}
</style>
