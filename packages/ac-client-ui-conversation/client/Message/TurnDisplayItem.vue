<!-- TurnDisplayItem.vue — 统一对话轮次 -->
<!-- 右 = settingsAgentId 的消息；左 = 其他 -->

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useFeedStore } from '../feedStore.ts';
import { VIEWER_ID } from '../viewer.ts';
import AssistantMessage from './AssistantMessage.vue';
import ToolMessage from './ToolMessage.vue';
import UserMessage from './UserMessage.vue';
import InjectCardHost from './InjectCardHost.vue';
import InjectGroupCard from './InjectGroupCard.vue';
import { resolveMessageView, resolveMessageViewRenderer } from '../messageViews.ts';
import { noteChainExpanded, chainExpandInit, chainExpandHas } from '../viewParking.ts';
import { chainSteps } from '../feed.ts';
import { chainLabelOf } from './chainLabel.ts';
import { stepWindow } from './stepWindow.ts';
import { splitInjectSlots, groupInjectCards, isInjectGroup } from './injectSlots.ts';
import { Avatar, CollapseBody, CollapseLabel, Icon } from '@agentchat/webui-kit';
import type { Turn, TurnStep, ChatMessage } from '../types.ts';

const props = defineProps<{
  turn: Turn; settingsAgentId: string; showActions?: boolean;
  /** 延续轮：前面仅隔插播 event 的同 agent 轮（run 被 event 分隔切开）——
   *  不重复头像/名称，内容列对齐同 run 首块，读作同一 run 的连续片段 */
  continuation?: boolean;
  /** 所在会话键（文件预览工作区推导——single = 会话 id；透传到
   *  previewFile payload，服务端按挂载工作区定位相对路径引用） */
  conversationId?: string;
  /** 分支能力接线（single 形态传 true——按钮实际可见性还需 final 行有
   *  服务端锚点 persistedMsgId，见 showFork computed） */
  canFork?: boolean;
  /** 渲染管线稳定轮键（视图停靠：折叠位按它登记/取回——切会话重挂载
   *  后用户手动展开的链栏保持展开，不弹回默认折叠） */
  itemKey?: string;
  /** 用户侧气泡形态：'operator' = 介入（运营者在 Agent / 通道开立的
   *  会话里发言——会话身份 reception / task；宿主按 single.origin 派生） */
  userVariant?: 'operator';
  /** 介入标注（UserMessage 发送者行：不经判定 / 注入任务） */
  operatorNote?: string;
}>();

const emit = defineEmits<{
  regenerate: [msgId: string];
  deleteMessage: [msgId: string];
  edit: [msgId: string, newContent: string];
  previewFile: [payload: { filePath: string; agentId?: string; conversationId?: string }];
  /** 会话分支：以此消息（含）为终点复制出新独立会话（载荷 = 服务端锚点
   *  message_id——final.id 多步轮下是合成 sid，不能当锚点用） */
  forkFromMessage: [anchorId: string];
}>();

const roster = useRosterCore();
const feed = useFeedStore();

// ── 轮形态判定 ──
const isSelf = computed(() => props.turn.agent_id === props.settingsAgentId);
const finalMsg = computed<ChatMessage | null>(() => props.turn.final);
const isStreaming = computed(() => props.turn.steps.some(s => s.isStreaming));

/** 分支按钮门控：single 形态接线（宿主传 canFork）且 final 行有服务端
 *  锚点（persistedMsgId——收束行/历史行才有；直播行/本地行不可分支，
 *  按钮不渲染——分支以落盘消息为终点，在途内容无权威边界） */
const showFork = computed(() => props.canFork === true && !!finalMsg.value?.persistedMsgId);

/** 纯文本轮（无链）渲染消息：收束后 = final；loop 中 final 悬置（强生命
 *  周期）→ 渲染流式尾步消息（step 即消息本体，位置与收束后一致） */
const plainMsg = computed<ChatMessage | null>(() =>
  finalMsg.value ?? (props.turn.steps.at(-1)?.assistant ?? null));

/** final 消息视图（由 messageViews 注册表解析）；插件注册的渲染器（message-view
 *  slot）——内置 user/assistant 返回 null 走内建分支 */
const finalViewId = computed(() => resolveMessageView(props.turn, finalMsg.value));
const finalRenderer = computed(() => {
  const id = finalViewId.value;
  return id ? resolveMessageViewRenderer(id) : null;
});

// 链体承载的步：纯函数住 feed.ts（chainSteps）——有思考/工具的步
// 恒入链；纯正文步只在本轮另有活动时入链（中间口述：否则前一段 run 的终稿
// 被整段吞掉）。纯正文轮返回空 → 维持 final 气泡路径。
const meaningfulSteps = computed(() => chainSteps(props.turn.steps));
const hasChain = computed(() => meaningfulSteps.value.length > 0);

/** 纯文本轮 loop 中的尾步流式态（分块渲染路径 + typing indicator）。
 *  final 强生命周期下收束物化时恒非流式——链轮/隐藏轮的流式渲染由
 *  步级 AssistantMessage 的 is-streaming 承担（见模板） */
const finalIsStreaming = computed(() => !hasChain.value && isStreaming.value && !finalMsg.value);

/** 纯文本轮的非正常收束标注：零步形态（起跑前拦截 veto——终稿即拦截说明）
 *  没有链栏可挂，标在气泡下方；收束重拉后在场（直播期缺席）。链轮不出——
 *  标注已在链栏 label 里。 */
const plainFinishLabel = computed(() => (hasChain.value ? undefined : plainMsg.value?.finishLabel));

/** 占位轮（cr-2141）：run 首步前到窗——材料已挂轮头、回复未到（零步无终稿
 *  的 agent 轮，buildTurns 由 run 键卡聚成）：只画头像 / 名称 + 轮头卡，链栏与
 *  终稿待首步行到达后由真轮接替（同 turnId 键，不重挂载）。此前此形态整轮
 *  渲染为空（卡随 plainMsg=null 一起消失）。 */
const headOnly = computed(() => plainMsg.value === null
  && !!props.turn.agent_id && props.turn.agent_id !== 'system' && props.turn.agent_id !== VIEWER_ID.value
  && (props.turn.injects?.length ?? 0) > 0);

/** 终稿气泡门控：链轮空 final（仅以工具调用收尾、无正文）不渲染——空 turn-bubble
 *  会在 turn-chain-col 的 flex gap 中多出一段空隙（与链内空壳消息同源）；插件
 *  message-view renderer 除外（可能渲染自定义卡片）。纯文本轮不设门：final
 *  悬置期的流式 typing indicator 需要空气泡。占位轮无消息可画 → 不设气泡。 */
const showFinalBubble = computed(() => {
  if (plainMsg.value === null) return false;
  if (!hasChain.value) return true;
  const f = finalMsg.value;
  return !!f && (!!finalRenderer.value || f.content.trim() !== '');
});

const senderAvatar = computed(() => {
  const aid = props.turn.agent_id;
  // 名册单源（预设/未命中 → null → Avatar 首字回退）；不盲拼
  // /api/agents/:id/avatar 探测——__standard__ 等预设永不进名册，
  // 每条消息都会打一发注定 404 的请求刷控制台
  return aid ? roster.getAgentAvatar(aid) : null;
});
const senderName = computed(() => {
  const aid = props.turn.agent_id;
  if (!aid) return undefined;
  return roster.getAgentName(aid) || aid;
});

const canEdit = computed(() => props.turn.agent_id === VIEWER_ID.value);

/** 重新推理/删除门控：assistant 轮同样允许（gate 不能绑定 isSelf——settingsAgentId
 *  固定为 VIEWER，assistant 轮恒 false → 按钮渲染了但点击永不触发）。
 *  仅排除 system 分隔轮与流式进行中的轮。 */
const canRegenerate = computed(() => props.turn.agent_id !== 'system' && !isStreaming.value);

// ── 事件转发（模板各处的统一出口；门控同各分支内联表达式）──
function onPreviewFile(filePath: string): void {
  emit('previewFile', { filePath, agentId: props.turn.agent_id, conversationId: props.conversationId });
}
function onFork(): void {
  const anchor = finalMsg.value?.persistedMsgId;
  if (anchor) emit('forkFromMessage', anchor);
}
function onRegenerate(): void {
  if (finalMsg.value && canRegenerate.value && props.showActions) emit('regenerate', finalMsg.value.id);
}
function onDelete(): void {
  if (finalMsg.value && canRegenerate.value && props.showActions) emit('deleteMessage', finalMsg.value.id);
}
function onEdit(msgId: string, newContent: string): void {
  if (canEdit.value) emit('edit', msgId, newContent);
}

// ── 链栏 label 与实时耗时（前端计时 + 后端耗时覆盖续计）──
// label 派生住 chainLabel.ts（纯函数、单测覆盖）；本处只持计时器：流式期间
// 每秒跳动（interval 驱动 nowTick → chainLabel 重算），非流式（历史回放）
// 不计时，label 回落 runMs / 时间戳推导。
const nowTick = ref(0);
let liveTimer: ReturnType<typeof setInterval> | null = null;
watch(() => hasChain.value && isStreaming.value, (live) => {
  if (live && !liveTimer) {
    liveTimer = setInterval(() => { nowTick.value = Date.now(); }, 1000);
  } else if (!live && liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
}, { immediate: true });
onBeforeUnmount(() => { if (liveTimer) clearInterval(liveTimer); });
const chainLabel = computed(() =>
  chainLabelOf(props.turn, meaningfulSteps.value, isStreaming.value ? (nowTick.value || Date.now()) : null));

// ── 链栏折叠 ──
// 折叠不受流式过程控制：流式中创建的轮默认展开（实时阅读思考过程——链内
// 工具卡/思考消息各自默认折叠），历史轮默认折叠；此后仅用户手动切换，收束
// 时不自动折叠。停靠：初始折叠态先取停靠位（用户手动切换过的值），
// 缺席回落默认。
const chainKey = props.itemKey ?? '';
const parkedExpand = chainExpandHas(chainKey);
const isExpanded = ref(chainExpandInit(chainKey, isStreaming.value));
// 占位轮接替（cr-2176 2026-12-29）：cr-2141 的占位轮（材料先到、首步未到）
// 在非流式态下创建 → 折叠位按「历史轮默认折叠」初始化；首步到达后同键复用
// 本实例，流式链栏却停留在折叠态——直播期思考过程与链头注入卡全部不可见
//（用户现场：整理轮跑完一步才见注入卡）。出生于占位形态的轮，流式链首次
// 在场时按流式轮默认展开；用户手动切换过（本实例或停靠位）则尊重。
const userToggled = ref(false);
const bornAsPlaceholder = headOnly.value;
watch(isStreaming, (live) => {
  if (live && bornAsPlaceholder && !parkedExpand && !userToggled.value) isExpanded.value = true;
}, { immediate: true });

// 行首图标位（hover 换折叠箭头 / 链活动中让给忙指示环）与 label 行配方归 kit
// CollapseLabel——与工具卡 / 思考行 / CardFrame 同件。

function isThinkingStreamingNow(sIdx: number): boolean {
  if (!isStreaming.value || sIdx !== meaningfulSteps.value.length - 1) return false;
  // 思考相位 = 仅思考文本在流入：正文或工具调用任一到场即思考收束
  //（思考消息 label 转「已思考 · XmYs」、思考计时定格——工具执行窗口
  // 不被误标为思考中）
  const a = meaningfulSteps.value[sIdx].assistant;
  return !a.content.trim() && !a.toolCalls?.length;
}

/** 懒加载在途登记：同 run 请求在途不重复；落地即释放——收束
 *  重拉把已换身的行再换成摘要行时（stepsLazy 复现）须能再次发起 */
const lazyRequested = new Set<string>();
function toggleExpand(): void {
  userToggled.value = true;
  isExpanded.value = !isExpanded.value;
  // 停靠：登记用户手动切换（重挂载/切回时 chainExpandInit 取回）
  if (props.itemKey) noteChainExpanded(props.itemKey, isExpanded.value);
}
/** 步懒加载：链栏展开 ∧ 轮内有摘要行（stepsLazy）→ 按 run 拉全量换身
 *  （feed 侧按 run 扫分区定位——UI 层不持分区键）。watch 驱动：「展开」不止
 *  用户点击一入口——流式轮默认展开、停靠位展开重挂载、展开态下收束重拉换入
 *  摘要行，都会绕过 toggleExpand，须由此补拉，否则工具卡停在占位。 */
function requestLazySteps(): void {
  if (!isExpanded.value) return;
  for (const s of props.turn.steps) {
    const run = s.assistant.runId;
    if (!run || s.assistant.stepsLazy !== true || lazyRequested.has(run)) continue;
    lazyRequested.add(run);
    void feed.loadRunSteps(run).finally(() => { lazyRequested.delete(run); });
  }
}
watch(
  [isExpanded, () => props.turn.steps.some((s) => s.assistant.stepsLazy === true)],
  requestLazySteps,
  { immediate: true },
);

// ── 大 run 分段（按卡数预算，头尾双窗）──
// 头尾双窗 + 两段式展开：首建头尾各 14 张卡；第一次点击两侧各扩到 48 张
//（中段仍折叠）；第二次点击全量。阅读意图多是看前后步骤、中间略过。预算
// 按**卡数**计（每张工具卡挂载 ≈ 11ms：useToolResult/parseArgs/label——40 步
// = 156 卡 ≈ 1.8s，按卡切 40 卡 ≈ 0.45s）；子调用随宿主卡平铺，
// 预算自然覆盖。流式轮不分段（实时阅读尾步）。链栏 label 的步数仍取全量。
/** 各展开阶段的单侧卡数预算：首建窗口 / 第一次点击 / 第二次点击（全量） */
const CARD_BUDGET = [14, 48, Number.POSITIVE_INFINITY] as const;
const expandStage = ref(0);
const cardBudget = computed(() => CARD_BUDGET[expandStage.value]);
const chainWindow = computed(() => stepWindow(
  meaningfulSteps.value.length,
  (i) => meaningfulSteps.value[i].tools.length,
  cardBudget.value,
  cardBudget.value,
));
/** 渲染步列表（sIdx = meaningfulSteps 原索引——isThinkingStreamingNow /
 *  injectSlots.inChain / stepKey 都按原序寻址）；流式 = 全量原序 */
const shownSteps = computed(() => {
  const idx = isStreaming.value ? meaningfulSteps.value.map((_, i) => i) : chainWindow.value.shownIdx;
  return idx.map((i) => ({ step: meaningfulSteps.value[i], sIdx: i }));
});
const hiddenStepCount = computed(() => isStreaming.value ? 0 : chainWindow.value.hidden);
/** 下一次点击是否为「显示全部」（阶段 1 → 2），按钮文案据此切换 */
const nextIsShowAll = computed(() => expandStage.value === 1);
function showMoreSteps(): void {
  expandStage.value = Math.min(2, expandStage.value + 1);
}

// ── 注入卡三落位（判据见 injectSlots.ts）──
// 链内卡随步循环插卡（afterStep=0 组在链头，其余在该步之后，随链栏折叠）；
// 轮头卡（零步轮——唤醒本轮的输入材料：时间信息 / 技能 / 系统状态）与链尾卡
//（run 收束后注入）常显，分别在回复气泡之前 / 终稿气泡之后。
const injectSlots = computed(() => splitInjectSlots(props.turn.injects, meaningfulSteps.value.length));
// 链头 / 轮头位连续通用材料卡合成一张组卡（规则见 injectSlots.groupInjectCards
// ——专用卡 / error 卡 / 载荷卡独立；链尾与步间卡不合成）
const chainHeadEntries = computed(() => groupInjectCards(injectSlots.value.inChain.get(0)));
const headEntries = computed(() => groupInjectCards(injectSlots.value.beforeFinal));

/**
 * 步内正文/工具卡的相对渲染序：
 * textBeforeTools = true（正文分片先于工具调用到达——模型先口述再调
 * 工具的偶见形态）→ 正文在前；缺省（工具先行，常见形态）→ 工具卡在
 * 前。思考卡恒定最前，不参与交换。
 */
function stepBodyOrder(step: TurnStep): Array<'text' | 'tools'> {
  return step.assistant.textBeforeTools === true ? ['text', 'tools'] : ['tools', 'text'];
}

/** 折叠栏内步骤的稳定 key（step 身份 = assistant 消息 id + 时间戳）：
 *  外层 turn key 已稳定，此处若沿用数组下标，工具结果前插/步骤重建时
 *  仍会整组重挂载（工具卡片展开态丢失）。 */
function stepKey(step: TurnStep, sIdx: number): string {
  const a = step.assistant;
  return a.id ? `step-${a.id}` : `step-idx-${a.timestamp}-${sIdx}`;
}
</script>

<template>
  <div class="turn-item" :class="isSelf ? 'turn-right' : 'turn-left'">

    <!-- ═══ 用户视图轮（注册面判定，出厂 = viewer；无链）：插件 renderer / UserMessage
         直出，右对齐由 turn-item 承担。不套行结构：turn-item 的右对齐靠
         align-items:flex-end，套 width:100% 的 flex 行会把气泡拉回左侧 -->
    <template v-if="finalViewId === 'user' && !hasChain && plainMsg">
      <div v-if="finalRenderer && finalMsg" class="turn-bubble turn-bubble-right">
        <component :is="finalRenderer" :turn="turn" :final="finalMsg" />
      </div>
      <div v-else-if="finalMsg" class="turn-bubble turn-bubble-right">
        <UserMessage
          :message="finalMsg"
          :sender-avatar="senderAvatar" :sender-name="senderName"
          :show-fork="showFork"
          :variant="userVariant"
          :operator-note="operatorNote"
          @edit="onEdit"
          @fork="onFork"
          @preview-file="onPreviewFile"
        />
      </div>
    </template>

    <!-- ═══ agent 轮：单骨架（头像列 + 内容列：轮头卡 → 链栏 → 终稿 → 链尾卡），纯文本
         轮与链轮共用——差异只有 hasChain 出链栏、isSelf 定终稿侧。final 强生命周期：
         loop 中 final 悬置 → 终稿位渲染流式尾步（plainMsg，与收束后同位）；收束后 → final。
         链轮 final 悬置时流式正文在链体内原位渲染（chain-step-content），终稿位留空 -->
    <div v-else-if="plainMsg || headOnly" class="turn-chain-row" :class="{ 'is-cont': continuation }">
      <div v-if="!isSelf && !continuation" class="turn-avatar">
        <Avatar :src="senderAvatar" :name="senderName" :size="32" fallback-icon="bot" plain-fallback />
      </div>
      <div class="turn-chain-col">
        <div v-if="!isSelf && senderName && !continuation" class="turn-sender-name">{{ senderName }}</div>

        <!-- 轮头注入卡：零步轮无链栏——唤醒本轮的输入材料（时间信息 / 技能 /
             系统状态）常显在回复之前，与链内 afterStep=0 同语义（链轮此位恒空；
             占位轮 = 材料已到、首步未到的同位形态）。连续通用材料卡合成一张
             组卡（cr-2141），专用卡独立 -->
        <template v-for="e in headEntries" :key="e.key">
          <InjectGroupCard
            v-if="isInjectGroup(e)"
            :cards="e.cards"
            :agent-id="turn.agent_id"
            :conversation-id="conversationId"
            @preview-file="onPreviewFile"
          />
          <InjectCardHost
            v-else
            :card="e"
            :agent-id="turn.agent_id"
            :conversation-id="conversationId"
            @preview-file="onPreviewFile"
          />
        </template>

        <template v-if="hasChain">
          <!-- 链栏 label 行：kit CollapseLabel（图标位 = 脑电波 ⇄ 折叠箭头 / 链活动中
               忙指示环；标题单行截断，title 悬浮看全文） -->
          <CollapseLabel
            class="chain-header"
            :class="{ 'chain-streaming': isStreaming, expanded: isExpanded }"
            :label="chainLabel"
            :title="chainLabel"
            icon="chain"
            :open="isExpanded"
            :running="isStreaming"
            @toggle="toggleExpand"
          />

          <!-- v-if：历史轮默认折叠，v-show 会全量构建链体组件树（大会话 470 步 /
               923 工具卡 + markdown 渲染只是 display:none 藏着——切换卡顿的主体）。
               折叠 = 不构建，用户展开才付费；流式轮 isExpanded 恒 true，直播路径无变化。 -->
          <CollapseBody v-if="isExpanded" class="chain-body">
            <!-- 挂靠注入卡（afterStep=0 组）：链体展开才构建（与步链同款付费策略）——
                 宿主按 kind 查 inject-card:view 席位（如问答卡）；连续通用材料卡
                 合成一张组卡（cr-2141） -->
            <template v-for="e in chainHeadEntries" :key="e.key">
              <InjectGroupCard
                v-if="isInjectGroup(e)"
                :cards="e.cards"
                :agent-id="turn.agent_id"
                :conversation-id="conversationId"
                @preview-file="onPreviewFile"
              />
              <InjectCardHost
                v-else
                :card="e"
                :agent-id="turn.agent_id"
                :conversation-id="conversationId"
                @preview-file="onPreviewFile"
              />
            </template>
            <template v-for="{ step, sIdx } in shownSteps" :key="stepKey(step, sIdx)">
              <!-- 中间折叠：头窗末步之后、尾窗首步之前——sIdx === tailStart 的
                   这一迭代先出按钮再出该步；收口后 hiddenStepCount=0 不渲染 -->
              <div v-if="sIdx === chainWindow.tailStart && hiddenStepCount > 0" class="chain-more" @click="showMoreSteps">
                <Icon :name="nextIsShowAll ? 'chevron-down' : 'more-horizontal'" :size="12" class="chain-toggle-icon" />
                <span>{{ nextIsShowAll ? '显示全部' : '显示更多' }}（{{ nextIsShowAll ? '剩余' : '中间' }} {{ hiddenStepCount }} 步）</span>
              </div>
              <AssistantMessage
                :message="{ ...step.assistant, content: '', toolCalls: [] }"
                :is-streaming="isThinkingStreamingNow(sIdx)" :show-copy="false" compact
                :agent-id="turn.agent_id" :conversation-id="conversationId"
                @preview-file="onPreviewFile"
              />
              <!-- 步内正文/工具卡相对序：textBeforeTools=true（正文分片先到）→
                   正文在前，工具卡随后；缺省（工具先行，常见形态）→ 工具卡在
                   前。真实发生顺序与流式到达序一致 -->
              <template v-for="seg in stepBodyOrder(step)" :key="`${stepKey(step, sIdx)}-seg-${seg}`">
                <template v-if="seg === 'tools'">
                  <ToolMessage
                    v-for="(tool, tIdx) in step.tools" :key="`${stepKey(step, sIdx)}-tool-${tool.tool_call_id ?? tIdx}`"
                    :message="tool"
                    :conversation-id="conversationId"
                  />
                </template>
                <div v-else-if="step.assistant.content?.trim() && step.assistant.content !== finalMsg?.content" class="chain-step-content">
                  <!-- 正文展示以「是否等于 final 气泡正文」为准，而非「是否最后一条 meaningful step」：
                       entry 末尾有纯文本消息（如 send_agent 投递）时，最后一条 meaningful step 的正文
                       既不是 final（final=末尾纯文本），也不应被吞掉。loop 中 final 悬置（null）→
                       流式正文在链内原位渲染（is-streaming 走分块路径）；收束物化后与 final 同正文的
                       步由此去重 -->
                  <!-- flat：链内中间口述不用气泡包裹——与思考文本同为纯文本流，
                       视觉层级让位给收束后的 final 气泡 -->
                  <AssistantMessage
                    :message="{ ...step.assistant, thinking: '', reasoning_content: '', toolCalls: [] }"
                    :show-copy="false" compact flat
                    :is-streaming="!!step.isStreaming"
                    :agent-id="turn.agent_id" :conversation-id="conversationId"
                    @preview-file="onPreviewFile"
                  />
                </div>
              </template>
              <!-- 挂靠注入卡（afterStep={sIdx+1} 组）：注入时刻落在该步之后的
                   mid-run 注入——原位还原落盘序（链尾卡见终稿气泡之后） -->
              <InjectCardHost
                v-for="c in injectSlots.inChain.get(sIdx + 1)"
                :key="c.key"
                :card="c"
                :agent-id="turn.agent_id"
                :conversation-id="conversationId"
                @preview-file="onPreviewFile"
              />
            </template>
          </CollapseBody>
        </template>

        <!-- 终稿气泡：插件 message-view 渲染器优先（仅收束后；内置 assistant 无 renderer）；
             头像/名称由外置行画——不传给 AssistantMessage 内画。门控见 showFinalBubble -->
        <div v-if="showFinalBubble" :class="isSelf ? 'turn-bubble turn-bubble-right' : 'turn-bubble turn-bubble-left'">
          <component v-if="finalRenderer && finalMsg" :is="finalRenderer" :turn="turn" :final="finalMsg" />
          <AssistantMessage
            v-else-if="plainMsg"
            :message="plainMsg" :is-streaming="finalIsStreaming"
            :show-actions="showActions"
            :show-fork="showFork"
            :agent-id="turn.agent_id" :conversation-id="conversationId"
            @preview-file="onPreviewFile"
            @regenerate="onRegenerate"
            @delete-message="onDelete"
            @fork="onFork"
          />
        </div>
        <!-- 非正常收束标注：零步轮（起跑前拦截）无链栏可挂——标在气泡下方 -->
        <div v-if="plainFinishLabel" class="turn-finish-note">{{ plainFinishLabel }}</div>
        <!-- 链尾注入卡：run 收束后注入（归档总结行 / 收束后记忆写入 /
             收束后到达的 silent 便签）——账本里排在终稿行之后，渲染序对齐：置于
             终稿气泡之后；终稿缺席（纯工具收尾）时直接衔接链体。常显，不随链栏折叠（纯文本轮
             此位恒空——零步轮的卡按定义全是轮头卡） -->
        <InjectCardHost
          v-for="c in injectSlots.afterFinal"
          :key="c.key"
          :card="c"
          :agent-id="turn.agent_id"
          :conversation-id="conversationId"
          @preview-file="onPreviewFile"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 气泡宽度单源管控（所有消息形态经此）：
   min(100%, max(70%, 440px)) —— 宽主区维持 70% 对话语境；主区被辅栏/主栏
   压缩时（视口不变，@media 断点不触发）占比平滑放大；内容宽 ≤440px 时
   完全填满（与手机视口窄形态行为统一）。 */
/* 屏外轮次跳过布局与绘制（历史长会话首屏成本主项：整页 markdown/高亮
   结果一次性进 DOM layout+paint）。contain-intrinsic-size 给占位尺寸，
   滚动条不跳动；`auto` 关键字记住上次渲染尺寸，回滚无重复估算。 */
.turn-item {
  display: flex; flex-direction: column; gap: 8px;
  max-width: min(100%, max(70%, 440px));
  content-visibility: auto;
  contain-intrinsic-size: auto 220px;
}

/* 窄屏行宽放宽：行容器含头像列（32 + gap 10 = 42px），70% 上限下
   文本列被压到 ~209px（375 屏），另一侧却空 ~108px——「未考虑另一侧头像
   宽度」。88% + 两侧各 6% 呼吸边：文本列 ≈274px，对话密度正常。 */
@media (max-width: 768px) {
  .turn-item { max-width: 88%; }
}
.turn-left  { align-items: flex-start; }
.turn-right { align-items: flex-end;   margin-left: auto; }
.turn-bubble { width: 100%; }
.turn-bubble-right :deep(.message-assistant) { align-items: flex-end !important; }

/* 气泡内文本换行 */
.turn-bubble :deep(.assistant-col) { min-width: 0 !important; }
.turn-bubble :deep(.assistant-bubble) { overflow-wrap: break-word !important; word-break: break-word !important; }

/* 含折叠栏 turn：左右区域（左侧头像 + 右侧列：名称 → 思维链 → 最终回复） */
.turn-chain-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
/* 延续轮（前仅隔插播 event 的同 agent 轮）：不重复头像/名称，内容列对齐
   原块（头像 32 + 间距 10）——与上一段读作同一 run 的连续片段 */
.turn-chain-row.is-cont { padding-left: 42px; }
/* 非正常收束标注：与链栏 header 同款小字弱色——只陈述收束事实，不用语义红
   （红只留给阻断/错误；error 收束另有红条行） */
.turn-finish-note { font-size: var(--fs-sm); color: var(--text-2); padding: 0 2px; }
.turn-chain-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.turn-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  overflow: hidden;
  flex-shrink: 0;
}
.turn-sender-name {
  font-size: var(--fs-sm);
  color: var(--text-2);
  padding: 0 2px;
}

/* label 行配方（flex / gap / 字号 / hover / 单行省略 / 图标位切换）归 kit
   CollapseLabel；本处只留链栏专属的 sticky 渐隐与直播态着色。
   仅展开的思维链：折叠栏吸附在消息区顶部（抵消容器 padding），滚动途中可快速折叠。
   渐隐底色常驻 .expanded：吸附中，卷入 header 下缘的链体内容经此渐变带
   柔化淡出（macOS 式纯色渐变遮罩——header 恒居可视顶，遮罩常驻即可，
   无需 JS 判定吸附态）。底部 8px 遮蔽余量带（padding 撑高 + 负 margin
   抵消，不占布局）盖过 header 与 body 间的 6px gap——刚卷入的内容先
   经渐隐带淡出，而非在 header 下缘被硬切；未吸附（常态）时余量带
   覆于首卡上方，仅渐变尾端（alpha ≤25% 的 page 色）薄扫卡顶 ~2px，
   视觉不可辨。 */
.chain-header.expanded {
  position: sticky;
  top: calc(var(--space-4) * -1);
  z-index: 5;
  padding-bottom: 8px;
  margin-bottom: -8px;
  background: linear-gradient(to bottom, var(--bg-base) calc(100% - 8px), transparent);
}
/* 直播态：标题提亮到 text-1（hover 提亮归 CollapseLabel） */
.chain-streaming :deep(.cl-title) { color: var(--text-1); }

/* 「显示更多」（居中折叠位）：与 chain-header 同款小字弱色行 */
.chain-more {
  display: flex; align-items: center; gap: 6px; width: fit-content;
  font-size: var(--fs-sm); color: var(--text-2);
  user-select: none; cursor: pointer; padding: 2px 0; transition: color 0.15s;
}
.chain-more:hover { color: var(--text-1); }
.chain-toggle-icon { width: 12px; height: 12px; flex-shrink: 0; }

/* 左竖线体形态归 kit CollapseBody（margin 7 / border-left / padding-left 14 /
   min-width 0）；v-if 不建树的折叠策略不变；
   本处只留链内排布。flex item 收缩许可让链内卡（尤其 subcall 三层缩进后
   可用宽最窄）的长内容不撑出容器宽被裁，横向滚动收进各卡自己的滚动区 */
.chain-body { display: flex; flex-direction: column; gap: 10px; }

.chain-body :deep(.assistant-row) { max-width: 100% !important; }
/* 思维链内的 AI 气泡正文对齐 12px（与思维链内容一致）；内联代码与代码块
   字号随之联动（默认 0.88em/13px，此处均压到 11px 视觉均衡） */
.chain-body :deep(.assistant-bubble .markdown-body) { font-size: var(--fs-sm); --md-inline-fs: var(--fs-xs); --md-code-fs: var(--fs-xs); }
/* chain-step-content 在 chain-body 内部，无需额外缩进 */
.chain-step-content {
  display: flex; flex-direction: column; gap: 10px;
}
</style>
