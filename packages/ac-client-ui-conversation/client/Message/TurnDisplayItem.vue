<!-- TurnDisplayItem.vue — 统一对话轮次 -->
<!-- 右 = settingsAgentId 的消息；左 = 其他 -->

<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useFeedStore } from '../feedStore.ts';
import { VIEWER_ID } from '../viewer.ts';
import AssistantMessage from './AssistantMessage.vue';
import ToolMessage from './ToolMessage.vue';
import UserMessage from './UserMessage.vue';
import InjectCardHost from './InjectCardHost.vue';
import { resolveMessageView, resolveMessageViewRenderer } from '../messageViews.ts';
import { noteChainExpanded, chainExpandInit } from '../viewParking.ts';
import { chainSteps, fmtElapsed } from '../feed.ts';
import { stepWindow } from './stepWindow.ts';
import { splitInjectSlots } from './injectSlots.ts';
import { Avatar, Icon } from '@agentchat/webui-kit';
import type { InjectCard, Turn, ChatMessage } from '../types.ts';

const props = defineProps<{
  turn: Turn; settingsAgentId: string; showActions?: boolean;
  /** 延续轮：前面仅隔插播 event 的同 agent 轮（run 被 event 分隔切开）——
   *  不再重复头像/名称，内容列对齐原块，读作同一 run 的连续片段 */
  continuation?: boolean;
  /** 所在会话键（M32 文件预览工作区推导——single = 会话 id；透传到
   *  previewFile payload，服务端按挂载工作区定位相对路径引用） */
  conversationId?: string;
  /** 分支能力接线（single 形态传 true——按钮实际可见性还需 final 行有
   *  服务端锚点 persistedMsgId，见 showFork computed） */
  canFork?: boolean;
  /** 渲染管线稳定轮键（A1 视图停靠：折叠位按它登记/取回——切会话重挂载
   *  后用户手动展开的链栏不再弹回默认折叠） */
  itemKey?: string;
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

const isSelf = computed(() => props.turn.agent_id === props.settingsAgentId);
const finalMsg = computed<ChatMessage | null>(() => props.turn.final);

/** 分支按钮门控：single 形态接线（宿主传 canFork）且 final 行有服务端
 *  锚点（persistedMsgId——收束行/历史行才有；直播行/本地行不可分支，
 *  按钮不渲染——分支以落盘消息为终点，在途内容无权威边界） */
const showFork = computed(() => props.canFork === true && !!finalMsg.value?.persistedMsgId);

/** 纯文本轮（无链）渲染消息：收束后 = final；loop 中 final 悬置（强生命
 *  周期）→ 渲染流式尾步消息（step 即消息本体，位置与收束后一致） */
const plainMsg = computed<ChatMessage | null>(() =>
  finalMsg.value ?? (props.turn.steps.at(-1)?.assistant ?? null));

/** 纯文本轮的非正常收束标注（cr-1618）：零步形态（起跑前拦截 veto——终稿即拦截说明）
 *  没有链栏可挂，标在气泡下方；收束重拉后在场（直播期缺席） */
const plainFinishLabel = computed(() => plainMsg.value?.finishLabel);

/** final 消息视图（由 messageViews 注册表解析） */
const finalViewId = computed(() => resolveMessageView(props.turn, finalMsg.value));

/** 插件注册的 final 消息渲染器（message-view slot）；内置 user/assistant 返回 null 走内建分支 */
const finalRenderer = computed(() => {
  const id = finalViewId.value;
  return id ? resolveMessageViewRenderer(id) : null;
});

// 链体承载的步（cr-946）：纯函数住 feed.ts（chainSteps）——有思考/工具的步
// 恒入链；纯正文步只在本轮另有活动时入链（中间口述：否则前一段 run 的终稿
// 被整段吞掉）。纯正文轮返回空 → 维持 final 气泡路径。
const meaningfulSteps = computed(() => chainSteps(props.turn.steps));

const hasChain = computed(() => meaningfulSteps.value.length > 0);

const stepCount = computed(() => meaningfulSteps.value.length);

// ── 链栏实时耗时（2026-09-21 计时反馈：前端计时 + 后端耗时覆盖续计）──
// 校准对取轮内任一步上的 runCalibMs/runCalibAt（派生时校准对挂在对应步的
// assistant 上；取「最新」——runCalibAt 最大者）。流式中每秒跳动（interval
// 驱动 nowTick → chainLabel 重算）；非流式（历史回放）不计时，返回 null
// 由 chainLabel 回落时间戳推导——历史步的 timestamp 间隔即权威值。
const nowTick = ref(0);
let liveTimer: ReturnType<typeof setInterval> | null = null;
function ensureLiveTimer() {
  if (liveTimer) return;
  liveTimer = setInterval(() => { nowTick.value = Date.now(); }, 1000);
}
function stopLiveTimer() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
}
const liveElapsedMs = computed<number | null>(() => {
  void nowTick.value; // 依赖：每秒触发重算
  if (!isStreaming.value) { stopLiveTimer(); return null; }
  ensureLiveTimer();
  let best: { ms: number; at: number } | null = null;
  for (const s of props.turn.steps) {
    const a = s.assistant as any;
    if (typeof a?.runCalibMs === 'number' && typeof a?.runCalibAt === 'number'
      && (!best || a.runCalibAt > best.at)) {
      best = { ms: a.runCalibMs, at: a.runCalibAt };
    }
  }
  if (best) return best.ms + Math.max(0, nowTick.value || Date.now()) - best.at;
  // 无校准锚：本 run 前端起点起纯前端计时（run-started 驻留；首个
  // after-step 校准到达前的过渡期）。多轮会话不串轮——严禁用轮首步
  // 时间戳/会话首条消息冒充（会把轮间间隔算进当前 run）
  const t0 = props.turn.steps.at(0)?.assistant.runStartAt
    ?? props.turn.steps.at(0)?.assistant.timestamp ?? 0;
  return t0 ? Math.max(0, (nowTick.value || Date.now()) - t0) : null;
});
onBeforeUnmount(stopLiveTimer);

const chainLabel = computed(() => {
  const steps = meaningfulSteps.value;
  const cnt = steps.length;
  const first = steps.at(0);
  const last = steps.at(cnt - 1);
  const firstTs = first?.assistant.timestamp ?? first?.tools.at(0)?.timestamp ?? 0;
  const lastTs = last?.assistant.timestamp ?? last?.tools.at(-1)?.timestamp ?? 0;
  // 耗时：流式期 = 校准锚 + 前端续计（每秒跳动；锚 = 后端 after-step 的
  // step.ts 权威收束时刻，见 types.ts ChatMessage.runCalibMs——每步覆盖，
  // 吸收帧传播延迟）；历史态优先 runMs（cr-772：终稿行 runMs 持久锚）；
  // 两者皆无回落时间戳推导
  const calib = liveElapsedMs.value;
  const runMsAnchor = (() => {
    for (const s of props.turn.steps) {
      const v = (s.assistant as { runMs?: number }).runMs;
      if (typeof v === 'number') return v;
    }
    return null;
  })();
  let elapsed = calib !== null
    ? Math.round(calib / 1000)
    : runMsAnchor !== null ? Math.round(runMsAnchor / 1000)
    : firstTs && lastTs ? Math.max(0, Math.round((lastTs - firstTs) / 1000)) : 0;
  // 时间戳推导为 0 时，从各 step 的 label（如 "已思考（用时 12 秒）"）中累加
  if (elapsed === 0 && cnt > 0 && calib === null) {
    for (const s of steps) {
      const m = ((s.assistant as any).label || '').match(/用时\s*([\d.]+)\s*秒/);
      if (m) elapsed += parseFloat(m[1]);
    }
  }
  // API 速率（输出口径：Σ步 completion / Σ步 API 流时间；after-step 逐步
  // 累计——run 未收束即实时可见）。不用 total：prompt 随上下文单调膨胀，
  // Σtotal/Σms 会持续虚高（反映上下文膨胀而非吞吐）；completion 是每步
  // 纯净新增，比率稳定收敛。分母 = dispatch 纯流时间（不含工具执行/编排）；
  // 旧数据无计时 → 段落省略
  let apiMs = 0;
  let apiCompletion = 0;
  for (const s of steps) {
    if (typeof s.assistant.apiMs === 'number' && typeof s.assistant.apiCompletion === 'number') {
      apiMs += s.assistant.apiMs;
      apiCompletion += s.assistant.apiCompletion;
    }
  }
  // 合并回复标注（cr-1544）：一次 run 消费 N 条排队信（cr-1543 合并消费）
  // ——排队行按 sentAt 落在轮前，回复与所答条目的因果视觉关系由此补回。
  // 取首步 mergedCount（历史终稿行首步在场——runMs 同款挂法）；直播期缺席。
  const mergedCount = steps.at(0)?.assistant.mergedCount;
  // 非正常收束标注（cr-1618）：run 以 max-steps / veto / error / interrupted 收束——读侧
  // 投影派生、收束重拉补齐（直播期缺席）。取轮内首个带标注的步（纯正文首步可能不入链，
  // 故扫全量步而非链步）；标注是词表单源的直出，前端不自建词表
  const finishLabel = props.turn.steps
    .find((s) => typeof s.assistant.finishLabel === 'string' && s.assistant.finishLabel)?.assistant.finishLabel;
  // 形态（段间统一以「·」连接——与思考行/工具卡同款构造）：
  // 思考过程 · X 步 · 合并回复 N 条 · 步数预算耗尽 · 用时 99h59m59s · 速率 12.3 t/s（各段按数据在场省略）
  const parts = [`思考过程 · ${cnt} 步`];
  if (typeof mergedCount === 'number' && mergedCount > 1) parts.push(`合并回复 ${mergedCount} 条`);
  if (finishLabel) parts.push(finishLabel);
  if (elapsed > 0) parts.push(`用时 ${fmtElapsed(elapsed)}`);
  if (apiMs > 0) parts.push(`速率 ${(apiCompletion / (apiMs / 1000)).toFixed(1)} t/s`);
  return parts.join(' · ');
});

const canEdit = computed(() => props.turn.agent_id === VIEWER_ID.value);

/** 重新推理/删除门控：assistant 轮同样允许（此前绑定 isSelf——settingsAgentId
 *  固定为 VIEWER，assistant 轮恒 false → 按钮渲染了但点击永不触发）。
 *  仅排除 system 分隔轮与流式进行中的轮。 */
const canRegenerate = computed(() => props.turn.agent_id !== 'system' && !isStreaming.value);

const senderAvatar = computed(() => {
  const aid = props.turn.agent_id;
  // 名册单源（预设/未命中 → null → Avatar 首字回退）；不再盲拼
  // /api/agents/:id/avatar 探测——__standard__ 等预设永不进名册，
  // 每条消息都会打一发注定 404 的请求刷控制台
  return aid ? roster.getAgentAvatar(aid) : null;
});
const senderName = computed(() => {
  const aid = props.turn.agent_id;
  if (!aid) return undefined;
  return roster.getAgentName(aid) || aid;
});

const isStreaming = computed(() => props.turn.steps.some(s => s.isStreaming));

/** 纯文本轮 loop 中的尾步流式态（分块渲染路径 + typing indicator）。
 *  final 强生命周期下收束物化时恒非流式——链轮/隐藏轮的流式渲染由
 *  步级 AssistantMessage 的 is-streaming 承担（见模板） */
const finalIsStreaming = computed(() => !hasChain.value && isStreaming.value && !finalMsg.value);
// 折叠不受流式过程控制：流式中创建的轮默认展开（实时阅读思考过程——
// 链内工具卡/思考消息各自默认折叠），历史轮默认折叠；此后仅用户手动
// 切换，收束时不再自动折叠。
// A1 停靠：初始折叠态先取停靠位（用户手动切换过的值），缺席回落默认
// （流式轮展开/历史轮折叠）。
const isExpanded = ref(chainExpandInit(props.itemKey ?? '', isStreaming.value));

// 行首图标位：hover 换折叠方向箭头，平时保持脑电波图标；链活动中且
// 非 hover 时整位让给旋转环（chain-spin-ring，模板 v-if 优先）。
const rowHover = ref(false);
const rowIcon = computed(() => {
  if (rowHover.value) return isExpanded.value ? 'chevron-up' : 'chevron-down';
  return 'chain';
});


function isThinkingStreamingNow(sIdx: number) {
  if (!isStreaming.value || sIdx !== meaningfulSteps.value.length - 1) return false;
  // 思考相位 = 仅思考文本在流入：正文或工具调用任一到场即思考收束
  // （思考消息 label 转「已思考 · XmYs」、思考计时定格——工具执行窗口
  // 不再被误标为思考中）
  const a = meaningfulSteps.value[sIdx].assistant;
  return !a.content.trim() && !a.toolCalls?.length;
}
const feed = useFeedStore();
/** 懒加载登记（cr-1511）：同 run 已发起不重复请求 */
const lazyRequested = new Set<string>();
function toggleExpand() {
  isExpanded.value = !isExpanded.value;
  // A1 停靠：登记用户手动切换（重挂载/切回时 chainExpandInit 取回）
  if (props.itemKey) noteChainExpanded(props.itemKey, isExpanded.value);
  // cr-1511 步懒加载：展开链栏时，轮内摘要行（stepsLazy）按 run 拉全量换身
  //（feed 侧按 run 扫分区定位——UI 层不持分区键）
  if (isExpanded.value) {
    for (const s of props.turn.steps) {
      const run = s.assistant.runId;
      if (run && s.assistant.stepsLazy === true && !lazyRequested.has(run)) {
        lazyRequested.add(run);
        void feed.loadRunSteps(run);
      }
    }
  }
}

// cr-1528 大 run 展开分段 → cr-1530 改按**卡数预算**切步 → cr-1546 折叠中间
//（头尾双窗）→ 两段式展开：首建头尾各 CARD_HEAD/CARD_TAIL 张卡；第一次点击两侧
// 各扩到 CARD_MID 张卡（中段仍折叠）；第二次点击全量。阅读意图多是看前后步骤、
// 中间略过——旧的「头部 + 链尾追加」把结尾一并藏掉，看结果要一路点。
// 量化（01a2346f 现场）：每张工具卡挂载 ≈ 11ms（useToolResult/parseArgs/label），
// 按步切 40 步 = 156 卡 ≈ 1.8s；按卡切 40 卡 ≈ 0.45s。子调用随步平铺（cr-1530），
// 预算自然覆盖它们。流式轮不分段（实时阅读尾步）。链栏 label 的步数仍取全量。
const CARD_HEAD = 14;
const CARD_TAIL = 14;
const CARD_MID = 48;
/** 展开阶段：0 = 首建窗口；1 = 第一次点击（部分展开）；2 = 第二次点击（全量） */
const expandStage = ref(0);
function budgetAt(stage: number): number {
  return stage === 0 ? CARD_HEAD : stage === 1 ? CARD_MID : Number.POSITIVE_INFINITY;
}
const chainWindow = computed(() => stepWindow(
  meaningfulSteps.value.length,
  (i) => meaningfulSteps.value[i].tools.length,
  budgetAt(expandStage.value),
  budgetAt(expandStage.value),
));
/** 渲染步列表（sIdx = meaningfulSteps 原索引——isThinkingStreamingNow /
 *  injectsByStep.afterStep / stepKey 都按原序寻址）；流式 = 全量原序 */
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

// cr-1530：子调用恢复紧跟宿主卡平铺（cr-760 原始形态——step.tools 由
// foldStepsOf 按「宿主 → 其子调用」序平铺，前端按序渲染即可）。cr-1529 曾改为
// 「随宿主卡展开才挂载」：省了链栏展开时的 724 张子调用卡，但看一个子调用从
// 1 次点击变 2 次、Label 列表（read/edit/grep）不再可扫——分段渲染
// 已把展开成本切到「首建头尾各 14 卡 + 两段式显示更多」，子调用随步一起分段，无需再藏。

// 挂靠注入卡（turn.injects——buildTurns 数据层归位）按落位分流（cr-1665，判据见
// injectSlots.ts）：链内卡随步循环插卡（afterStep=0 组在链头，其余在该步之后，
// 随链栏折叠）；链尾卡（run 收束后注入）渲染在终稿气泡之后、不受折叠门控
const injectSlots = computed(() => splitInjectSlots(props.turn.injects, meaningfulSteps.value.length));
const injectsByStep = computed(() => injectSlots.value.inChain);
/** 零步轮的轮头卡（日期锚 / 技能 / 系统状态——唤醒本轮的输入材料）：无链栏可挂，渲染在回复之前 */
const injectsBeforeFinal = computed(() => injectSlots.value.beforeFinal);
const injectsAfterFinal = computed(() => injectSlots.value.afterFinal);

/**
 * 步内正文/工具卡的相对渲染序（2026-09-12 顺序反馈）：
 * textBeforeTools = true（正文分片先于工具调用到达——模型先口述再调
 * 工具的偶见形态）→ 正文在前；缺省（工具先行，常见形态）→ 工具卡在
 * 前。思考卡恒定最前，不参与交换。
 */
function stepBodyOrder(step: { assistant: ChatMessage }): Array<'text' | 'tools'> {
  return step.assistant.textBeforeTools === true ? ['text', 'tools'] : ['tools', 'text'];
}

/** 折叠栏内步骤的稳定 key（step 身份 = assistant 消息 id + 时间戳）：
 *  外层 turn key 已稳定，此处若沿用数组下标，工具结果前插/步骤重建时
 *  仍会整组重挂载（工具卡片展开态丢失）。 */
function stepKey(step: { assistant: { id: string; timestamp: number } }, sIdx: number): string {
  const a = step.assistant;
  return a.id ? `step-${a.id}` : `step-idx-${a.timestamp}-${sIdx}`;
}
</script>

<template>
  <div class="turn-item" :class="isSelf ? 'turn-right' : 'turn-left'">

    <!-- ═══ 纯文本。final 强生命周期：loop 中悬置 → 渲染流式尾步（与收束后
         final 同位）；收束后 → final。
         cr-1666：agent 轮行结构与链分支同构（外置头像列 + 内容列）——此前头像/
         名称由 AssistantMessage 在气泡内自画，气泡外的轮头注入卡拿不到 42px
         缩进、贴在头像行上方左缘。用户视图轮不套行结构：turn-item 的右对齐靠
         align-items:flex-end，套 width:100% 的 flex 行会把气泡拉回左侧 -->
    <template v-if="!hasChain && plainMsg">
      <!-- 用户视图轮（注册面判定，出厂 = viewer）：插件 renderer / UserMessage 直出，
           右对齐由 turn-item 承担 -->
      <template v-if="finalViewId === 'user'">
        <div v-if="finalRenderer && finalMsg" class="turn-bubble turn-bubble-right">
          <component :is="finalRenderer" :turn="turn" :final="finalMsg" />
        </div>
        <div v-else-if="finalMsg" class="turn-bubble turn-bubble-right">
          <UserMessage
            :message="finalMsg"
            :sender-avatar="senderAvatar" :sender-name="senderName"
            :show-fork="showFork"
            @edit="canEdit ? (id: any, c: any) => emit('edit', id, c) : undefined"
            @fork="finalMsg?.persistedMsgId ? emit('forkFromMessage', finalMsg.persistedMsgId) : undefined"
            @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
          />
        </div>
      </template>
      <!-- agent 轮：头像列 + 内容列（轮头卡 → 气泡 → 收束标注） -->
      <div v-else class="turn-chain-row" :class="{ 'is-cont': continuation }">
        <div v-if="!continuation" class="turn-avatar">
          <Avatar :src="senderAvatar" :name="senderName" :size="32" fallback-icon="bot" plain-fallback />
        </div>
        <div class="turn-chain-col">
          <div v-if="senderName && !continuation" class="turn-sender-name">{{ senderName }}</div>
          <!-- 轮头注入卡（cr-1665）：零步轮无链栏——唤醒本轮的输入材料（日期锚 / 技能 /
               系统状态）常显在回复之前，与链内 afterStep=0 同语义 -->
          <InjectCardHost
            v-for="c in injectsBeforeFinal"
            :key="c.key"
            :card="c"
            :agent-id="turn.agent_id"
            :conversation-id="conversationId"
            @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
          />
          <!-- 插件 message-view 渲染器优先（仅收束后；内置 assistant 无 renderer） -->
          <div v-if="finalRenderer && finalMsg" class="turn-bubble turn-bubble-left">
            <component :is="finalRenderer" :turn="turn" :final="finalMsg" />
          </div>
          <div v-else class="turn-bubble turn-bubble-left">
            <!-- 头像/名称由外置行画（与链分支终稿气泡同款）——不再传给 AssistantMessage 内画 -->
            <AssistantMessage
              :message="plainMsg" :is-streaming="finalIsStreaming"
              :show-actions="showActions"
              :show-fork="showFork"
              @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
              @regenerate="finalMsg && canRegenerate && showActions ? emit('regenerate', finalMsg.id) : undefined"
              @delete-message="finalMsg && canRegenerate && showActions ? emit('deleteMessage', finalMsg.id) : undefined"
              @fork="finalMsg?.persistedMsgId ? emit('forkFromMessage', finalMsg.persistedMsgId) : undefined"
            />
          </div>
          <!-- 非正常收束标注（cr-1618）：零步轮（起跑前拦截）无链栏可挂——标在气泡下方 -->
          <div v-if="plainFinishLabel" class="turn-finish-note">{{ plainFinishLabel }}</div>
        </div>
      </div>
    </template>

    <!-- ═══ 含折叠栏 ═══ -->
    <template v-if="hasChain">
      <div class="turn-chain-row" :class="{ 'is-cont': continuation }">
        <!-- 左侧头像（延续轮不重复；无头像 = 纯 icon 占位，不打 404 探测） -->
        <div v-if="!isSelf && !continuation" class="turn-avatar">
          <Avatar :src="senderAvatar" :name="senderName" :size="32" fallback-icon="bot" plain-fallback />
        </div>
        <!-- 右侧列：名称 → 思维链 → 最终回复 -->
        <div class="turn-chain-col">
          <div v-if="!isSelf && senderName && !continuation" class="turn-sender-name">{{ senderName }}</div>

          <div
            class="chain-header"
            :class="{ 'chain-streaming': isStreaming, expanded: isExpanded }"
            @click="toggleExpand"
            @mouseenter="rowHover = true"
            @mouseleave="rowHover = false"
          >
            <!-- 图标位：链活动中且非 hover → 琥珀旋转环（2026-09-13 与思考卡/
                 工具卡同款选型，尾部 dots 退役）；hover 显示折叠箭头（交互优先） -->
            <span v-if="isStreaming && !rowHover" class="chain-spin-ring" aria-hidden="true"></span>
            <Icon v-else :name="rowIcon" :size="14" class="chain-icon" />
            <!-- 单行截断（容器窄时尾部省略不换行），title 悬浮看全文 -->
            <span class="chain-label" :title="chainLabel">{{ chainLabel }}</span>
      </div>

      <!-- v-if（2026-09-24 大会话切换卡顿终修）：历史轮默认折叠，此前 v-show
           仍全量构建链体组件树（大会话 470 步/923 工具卡 + markdown 渲染
           只是 display:none 藏着——切换卡 1-2s 的真正主体）。折叠 = 不构建，
           用户展开才付费；流式轮 isExpanded 恒 true，直播路径无变化。 -->
      <div v-if="isExpanded" class="chain-body">
        <!-- 挂靠注入卡（afterStep=0 组）：链体展开才构建（与步链同款付费策略）——
             宿主按 kind 查 inject-card:view 席位（cr-765 #4 问答卡） -->
        <InjectCardHost
          v-for="c in injectsByStep.get(0)"
          :key="c.key"
          :card="c"
          :agent-id="turn.agent_id"
          :conversation-id="conversationId"
          @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
        />
        <template v-for="{ step, sIdx } in shownSteps" :key="stepKey(step, sIdx)">
          <!-- cr-1546 中间折叠：头窗末步之后、尾窗首步之前——sIdx === tailStart 的
               这一迭代先出按钮再出该步；收口后 hiddenStepCount=0 不渲染 -->
          <div v-if="sIdx === chainWindow.tailStart && hiddenStepCount > 0" class="chain-more" @click="showMoreSteps">
            <Icon :name="nextIsShowAll ? 'chevron-down' : 'more-horizontal'" :size="12" class="chain-toggle-icon" />
            <span>{{ nextIsShowAll ? '显示全部' : '显示更多' }}（{{ nextIsShowAll ? '剩余' : '中间' }} {{ hiddenStepCount }} 步）</span>
          </div>
          <AssistantMessage
            :message="{ ...step.assistant, content: '', toolCalls: [] }"
            :is-streaming="isThinkingStreamingNow(sIdx)" :show-copy="false" compact
            @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
          />
          <!-- 步内正文/工具卡相对序：textBeforeTools=true（正文分片先到）→
               正文在前，工具卡随后；缺省（工具先行，常见形态）→ 工具卡在
               前。真实发生顺序与流式到达序一致（2026-09-12 顺序反馈） -->
          <template v-for="seg in stepBodyOrder(step)" :key="`${stepKey(step, sIdx)}-seg-${seg}`">
            <template v-if="seg === 'tools'">
              <ToolMessage
                v-for="(tool, tIdx) in step.tools" :key="`${stepKey(step, sIdx)}-tool-${tool.tool_call_id ?? tIdx}`"
                :message="tool"
                :conversation-id="conversationId"
              />
            </template>
            <div v-else-if="step.assistant.content?.trim() && step.assistant.content !== finalMsg?.content" class="chain-step-content">
              <!-- 修复：正文展示以「是否等于 final 气泡正文」为准，而非「是否最后一条 meaningful step」。
                   当 entry 末尾有纯文本消息（如 send_agent 投递）时，最后一条 meaningful step 的正文
                   既不是 final（final=末尾纯文本），也不应被吞掉，需在此展示。
                   loop 中 final 悬置（null）→ 流式正文在链内原位渲染（is-streaming 走分块路径）；
                   收束物化后与 final 同正文的步由此去重 -->
              <!-- flat：链内中间口述不用气泡包裹——与思考文本同为纯文本流，
                   视觉层级让位给收束后的 final 气泡 -->
              <AssistantMessage
                :message="{ ...step.assistant, thinking: '', reasoning_content: '', toolCalls: [] }"
                :show-copy="false" compact flat
                :is-streaming="!!step.isStreaming"
                @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
              />
            </div>
          </template>
          <!-- 挂靠注入卡（afterStep={sIdx+1} 组）：注入时刻落在该步之后的
               mid-run 注入——原位还原落盘序（宿主分流同上；链尾卡见终稿气泡之后，cr-1665） -->
          <InjectCardHost
            v-for="c in injectsByStep.get(sIdx + 1)"
            :key="c.key"
            :card="c"
            :agent-id="turn.agent_id"
            :conversation-id="conversationId"
            @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
          />
        </template>
      </div>

          <!-- 空 final（仅以工具调用收尾、无正文）不渲染：空 turn-bubble 会在
               turn-chain-col 的 flex gap 中多出一段空隙（与链内空壳消息同源）；
               插件 message-view renderer 除外（可能渲染自定义卡片） -->
          <div v-if="finalMsg && (finalRenderer || finalMsg.content?.trim())" :class="isSelf ? 'turn-bubble turn-bubble-right' : 'turn-bubble turn-bubble-left'">
            <component v-if="finalRenderer" :is="finalRenderer" :turn="turn" :final="finalMsg" />
            <AssistantMessage
              v-else
              :message="finalMsg" :is-streaming="finalIsStreaming"
              :show-actions="showActions"
              :show-fork="showFork"
              @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
              @regenerate="canRegenerate && showActions ? emit('regenerate', finalMsg.id) : undefined"
              @delete-message="canRegenerate && showActions ? emit('deleteMessage', finalMsg.id) : undefined"
              @fork="finalMsg?.persistedMsgId ? emit('forkFromMessage', finalMsg.persistedMsgId) : undefined"
            />
          </div>
          <!-- 链尾注入卡（cr-1665）：run 收束后注入（归档总结行 / 收束后记忆写入 /
               收束后到达的 silent 便签）——账本里排在终稿行之后，渲染序对齐：置于
               终稿气泡之后；终稿缺席（纯工具收尾）时直接衔接链体。常显，不随链栏折叠 -->
          <InjectCardHost
            v-for="c in injectsAfterFinal"
            :key="c.key"
            :card="c"
            :agent-id="turn.agent_id"
            :conversation-id="conversationId"
            @preview-file="(fp: string) => emit('previewFile', { filePath: fp, agentId: props.turn.agent_id, conversationId: props.conversationId })"
          />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* 气泡宽度单源管控（所有消息形态经此）：
   min(100%, max(70%, 440px)) —— 宽主区维持 70% 对话语境；主区被辅栏/主栏
   压缩时（视口不变，@media 断点不触发）占比平滑放大；内容宽 ≤440px 时
   完全填满（与手机视口窄形态行为统一）。 */
.turn-item { display: flex; flex-direction: column; gap: 8px; max-width: min(100%, max(70%, 440px)); }

/* 窄屏行宽放宽（cr-37）：行容器含头像列（32 + gap 10 = 42px），70% 上限下
   文本列被压到 ~209px（375 屏），另一侧却空 ~108px——「未考虑另一侧头像
   宽度」。88% + 两侧各 6% 呼吸边：文本列 ≈274px，对话密度正常。 */
@media (max-width: 768px) {
  .turn-item { max-width: 88%; }
}
/* 屏外轮次跳过布局与绘制（历史长会话首屏成本主项：整页 markdown/高亮
   结果一次性进 DOM layout+paint）。contain-intrinsic-size 给占位尺寸，
   滚动条不跳动；`auto` 关键字记住上次实测尺寸，回滚无重复估算。 */
.turn-item {
  content-visibility: auto;
  contain-intrinsic-size: auto 220px;
}
.turn-left  { align-items: flex-start; }
.turn-right { align-items: flex-end;   margin-left: auto; }
.turn-bubble { width: 100%; }







.turn-bubble-right :deep(.message-assistant) { align-items: flex-end !important; }
.turn-bubble-right :deep(.sender-name) { text-align: right !important; }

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
.turn-chain-row.is-cont, .turn-bubble.is-cont, .turn-finish-note.is-cont { padding-left: 42px; }
/* 非正常收束标注（cr-1618）：与链栏 header 同款小字弱色——只陈述收束事实，不用语义红
   （红只留给阻断/错误；error 收束另有红条行） */
.turn-finish-note { font-size: 12px; color: var(--text-2); padding: 0 2px; }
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
  font-size: 12px;
  color: var(--text-2);
  padding: 0 2px;
}

.chain-header {
  display: flex; align-items: center; gap: 6px;
  font-size: 12px; font-weight: 500;
  color: var(--text-2);
  user-select: none; cursor: pointer; padding: 2px 0; transition: color 0.15s;
  /* 允许随容器收缩（侧边栏压缩会话宽度时），label 单行省略 */
  min-width: 0;
}
/* 仅展开的思维链：折叠栏吸附在消息区顶部（抵消容器 padding），滚动途中可快速折叠。
   渐隐底色常驻 .expanded：吸附中，卷入 header 下缘的链体内容经此渐变带
   柔化淡出（macOS 式纯色渐变遮罩——header 恒居可视顶，遮罩常驻即可，
   无需 JS 判定吸附态）。底部 8px 遮蔽余量带（padding 撑高 + 负 margin
   抵消，不占布局）盖过 header 与 body 间的 6px gap——刚卷入的内容先
   经渐隐带淡出，而非在 header 下缘被硬切；未吸附（常态）时余量带
   覆于首卡上方，仅渐变尾端（alpha ≤25% 的 page 色）薄扫卡顶 ~2px，
   视觉不可辨。 */
.chain-header.expanded {
  position: sticky;
  top: calc(var(--space-md) * -1);
  z-index: 5;
  padding-bottom: 8px;
  margin-bottom: -8px;
  background: linear-gradient(to bottom, var(--bg-base) calc(100% - 8px), transparent);
}
.chain-header:hover, .chain-streaming .chain-label { color: var(--text-1); }
.chain-icon { width: 14px; height: 14px; flex-shrink: 0; color: var(--text-2); transition: opacity 0.12s ease; }
/* 链栏 label：单行截断——容器宽度不足时尾部「…」，悬浮 title 看全文 */
.chain-label {
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 链活动旋转环（2026-09-13 统一选型，替换尾部琥珀 dots）：链级「执行中」
 * 指示——与思考卡 think-spin-ring / 工具卡 tool-spin-ring 同色同款，
 * 全前端"忙"指示统一。环已入 prefers-reduced-motion 豁免清单（main.css）。 */
.chain-spin-ring {
  width: 13px; height: 13px; margin: 0.5px; /* 14px 图标位内居中 */
  border-radius: 50%;
  border: 2px solid var(--primary-border-soft);
  border-top-color: var(--primary);
  animation: chainSpin 0.8s linear infinite;
  flex-shrink: 0;
}
@keyframes chainSpin { to { transform: rotate(360deg); } }

/* cr-1528「显示更多」（cr-1546 起居中折叠位）：与 chain-header 同款小字弱色行 */
.chain-more {
  display: flex; align-items: center; gap: 6px; width: fit-content;
  font-size: 12px; color: var(--text-2);
  user-select: none; cursor: pointer; padding: 2px 0; transition: color 0.15s;
}
.chain-more:hover { color: var(--text-1); }
.chain-toggle-icon { width: 12px; height: 12px; flex-shrink: 0; }

.chain-body {
  display: flex; flex-direction: column; gap: 10px;
  /* flex item 收缩许可：链内卡（尤其 subcall 三层缩进后可用宽最窄）
     的长内容（代码最长行等 min-content）不再把链撑出容器宽被裁，
     横向滚动收进各卡自己的滚动区 */
  min-width: 0;
  border-left: 1px solid var(--line);
  margin-left: 7px; /* 对齐 chain-icon（14px）中心 */
  padding: 0 0 0 14px;

}

.chain-body :deep(.assistant-row) { max-width: 100% !important; }
/* 思维链内的 AI 气泡正文对齐 12px（与思维链内容一致） */
.chain-body :deep(.assistant-bubble .markdown-body) { font-size: 12px; }
/* 内联代码与代码块字号随之联动（默认 0.88em/13px，此处均压到 11px 视觉均衡） */
.chain-body :deep(.assistant-bubble .markdown-body) { --md-inline-fs: 11px; --md-code-fs: 11px; }

/* chain-step-content 在 chain-body 内部，无需额外缩进 */
.chain-step-content {
  display: flex; flex-direction: column; gap: 10px;
}
</style>
