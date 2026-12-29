<!-- AskCard.vue -->
<script setup lang="ts">
// ============================================================
// 问答卡：ask_questions 的注入行专用卡——Q/A 结构化渲染。
// 经 inject-card:view 席位（kind: durable-interaction）由 ac-client-ui-ask
// 行注册；payload 缺席（旧会话）→ 全量回落通用 ContextInjectCard
//（InjectCardHost 分流，本组件只在有 payload 时接手）。
// 形态（cr-2163）：
//   卡头：help-circle + 恒定标题「向用户提问」——卡的身份是问题，状态不进标题；
//   状态走 #meta 槽 kit 徽章（已回答 info / 等待中 dim / 未响应 warn），多题才画
//   题数；等待中 label 行走 running 环（kit「执行中」语言）。
//   体：题干 → 选项直落竖线体（左线归 CollapseBody，不嵌第二道、不设 ok 色块）。
//   已回答态所选行 = role-selected 底 + check（OptionRow 选中态同配方——用户在
//   dock 卡点的那行，时间线上同一张脸）、未选项弱化；自定义作答 / 跳过各补一行。
//   已回答态默认展开：作答经 interactionId 并回本卡，所选答案直接可见；用户手动
//   开合后不再被顶开（直播期 pending → answered 翻态亦如此）。
// ◻/✓ 符号用 kit Icon；「多选」胶囊用 .ui-badge（InteractionBar 同徽章族）。
// ============================================================
import { computed, ref, watch } from 'vue';
import { CardFrame, BusyRing, Icon } from '@agentchat/webui-kit';
import { formatAskAnswer, type InjectCard } from 'ac-client-ui-conversation/client/api';

const props = defineProps<{
  card: InjectCard;
  degraded?: boolean;
}>();

/** 终态：payload.outcome 在场 = 回执（已回答/未响应）；缺席 = 发起（等待中） */
const outcome = computed(() => props.card.payload?.outcome ?? 'pending');
const hasPayload = computed(() => !!props.card.payload?.questions?.length);
const canExpand = computed(() => hasPayload.value || !!props.card.content);
const isAnswered = computed(() => outcome.value === 'answered');
const isPending = computed(() => outcome.value === 'pending');
// 已回答态默认展开：所选答案直接可见，不藏在收起态后
const isExpanded = ref(outcome.value === 'answered');
const userToggled = ref(false);
watch(outcome, (o) => { if (o === 'answered' && !userToggled.value) isExpanded.value = true; });
function toggle(): void {
  userToggled.value = true;
  isExpanded.value = !isExpanded.value;
}

const questions = computed(() => props.card.payload?.questions ?? []);
const answers = computed(() => props.card.payload?.answers ?? []);

/** 状态徽章 [kit 徽章色调, 文案]——文字 + 色调双通道 */
const BADGE: Record<string, [string, string]> = {
  pending: ['dim', '等待中'],
  answered: ['info', '已回答'],
  timeout: ['warn', '未响应'],
};
const badge = computed(() => (hasPayload.value ? BADGE[outcome.value] ?? null : null));

/** 第 i 题的作答集合（单选归一为数组；未答 / 跳过 = 空集） */
const pickedOf = (i: number): string[] => {
  const a = answers.value[i];
  if (a == null) return [];
  return Array.isArray(a) ? a : [a];
};
const isSelected = (i: number, opt: string): boolean => isAnswered.value && pickedOf(i).includes(opt);
/** 不在选项内的作答（自定义输入）——选项之后逐条补行 */
const customOf = (i: number): string[] => pickedOf(i).filter((a) => !questions.value[i]?.options?.includes(a));
const isSkipped = (i: number): boolean => isAnswered.value && pickedOf(i).length === 0;
</script>

<template>
  <CardFrame
    class="ask-card"
    title="向用户提问"
    icon="help-circle"
    :meta="hasPayload && questions.length > 1 ? `${questions.length} 题` : ''"
    :running="isPending"
    :open="isExpanded"
    :can-expand="canExpand"
    @toggle="toggle"
  >
    <template #meta>
      <span v-if="badge" class="ui-badge" :class="badge[0]">{{ badge[1] }}</span>
      <span v-if="degraded" class="ui-badge dim" title="会话内无 agent 轮可挂——独立占一行">独立上下文</span>
    </template>
    <div v-if="hasPayload" class="ask-body">
      <div v-for="(q, i) in questions" :key="i" class="ask-q" :class="{ 'is-done': isAnswered }">
        <div class="ask-q-head"><span v-if="questions.length > 1" class="ask-q-idx">Q{{ i + 1 }}</span>{{ q.question }}<span v-if="q.multi" class="ui-badge dim ask-multi">多选</span></div>
        <div v-if="q.options?.length || customOf(i).length || isSkipped(i)" class="ask-opts">
          <div v-for="(o, j) in q.options ?? []" :key="j" class="ask-opt" :class="{ 'is-selected': isSelected(i, o) }"><Icon :name="isSelected(i, o) ? 'check' : 'square'" :size="12" class="ask-mark" />{{ o }}</div>
          <div v-for="(a, j) in customOf(i)" :key="`c${j}`" class="ask-opt is-selected"><Icon name="check" :size="12" class="ask-mark" />{{ a }}</div>
          <div v-if="isSkipped(i)" class="ask-opt is-skipped">{{ formatAskAnswer(null) }}</div>
        </div>
      </div>
      <div v-if="outcome === 'timeout'" class="ask-note is-timeout">未获响应</div>
      <div v-else-if="isPending" class="ask-note"><BusyRing :size="12" />等待用户回答</div>
    </div>
    <!-- payload 缺席兜底：正文纯文本（旧会话） -->
    <pre v-else-if="card.content" class="ask-raw">{{ card.content }}</pre>
  </CardFrame>
</template>

<style scoped>
.ask-card { min-width: 0; width: 100%; }
.ask-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
/* 题块直落竖线体；多题之间画线分隔 */
.ask-q { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ask-q + .ask-q { padding-top: 8px; border-top: 1px solid var(--line); }
.ask-q-head { font-size: var(--fs-sm); line-height: 1.5; color: var(--text-1); font-weight: 500; }
/* 已回答态：题面退为上下文（所选行才是这张卡现在要说的事） */
.ask-q.is-done .ask-q-head { color: var(--text-2); font-weight: 400; }
.ask-q-idx { font-size: var(--fs-2xs); color: var(--text-3); margin-right: 4px; }
/* 「多选」徽章形态归 kit .ui-badge（dim = 回执卡弱化档），此处只留题干内的位次 */
.ask-multi { margin-left: 6px; vertical-align: 1px; }
/* 选项行：缩进 8px 挂在题干下；行内图标随行色 */
.ask-opts { display: flex; flex-direction: column; gap: 2px; }
.ask-opt { display: flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: var(--r-sm); font-size: var(--fs-sm); line-height: 1.5; color: var(--text-2); }
.ask-mark { flex-shrink: 0; }
/* 已回答态：未选项弱化；所选行 = role-selected 底（kit OptionRow 选中态同配方） */
.ask-q.is-done .ask-opt { color: var(--text-3); }
.ask-q.is-done .ask-opt.is-selected { background: var(--role-selected-bg); color: var(--role-selected-text); }
/* 状态注记行：等待（环 + 弱化）/ 未响应（warn 墨色） */
.ask-note { display: flex; align-items: center; gap: 8px; font-size: var(--fs-sm); color: var(--text-3); }
.ask-note.is-timeout { color: var(--warn); }
.ask-raw { margin: 0; font-size: var(--fs-sm); line-height: 1.7; white-space: pre-wrap; word-break: break-word; font-family: var(--font-mono); color: var(--text-2); }
</style>
