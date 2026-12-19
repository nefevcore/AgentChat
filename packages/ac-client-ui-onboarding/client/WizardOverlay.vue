<script setup lang="ts">
// ============================================================
// client/WizardOverlay.vue —— 首启向导壳（overlay 席位宿主）
//
// 形态（plan §3.1）：kit Modal 承载（cr-1871——ESC / 遮罩点击 / 层级 /
// 窄屏全屏归壳；此前手搓 overlay 无 ESC、自选 z 1100）。头部 = 标题 +
// 模型状态（head-extra）+ 关闭；面板内左步骤条（序号/✓/副标题）、右内容
// 区（eyebrow + 标题 + 导语 + 步骤件）；底栏 = 跳过引导 / 上一步 / 下一步
//（纯导航）/ 表单步主按钮（调步骤件 submit——落盘成功经 saved 事件推进；
// 与「下一步」分家：填了表单点下一步不再看似保存）。✕ / ESC / 遮罩 =
// 跳过引导；未配模型跳过 → 壳内确认一次（§3.4——不叠 Modal：嵌套 Modal
// 的 ESC 会同时关两层）。
//
// 首启触发（cr-1871 根修）：v3 入口的 app.mount 在 bootUiClientV3 之后——
// 本组件 onMounted 时通道行已全部装配，直接判定首启标记。旧码等
// __agentchatBootReady / boot-ready 事件，二者自 cr-703 起无人置位。
//
// ✓ 与状态文案：连接计数派生（onboardingState stepDone / stepSub /
// stepLead）——步骤件只在落盘成功时 emit saved（壳刷新计数并推进），不再
// 上报「完成」。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import type { Component } from 'vue';
import { Button, Modal, Progress } from '@agentchat/webui-kit';
import { getPools } from 'ac-client-ui-settings/client/api';
import ProfileStep from './steps/ProfileStep.vue';
import LlmStep from './steps/LlmStep.vue';
import SearchStep from './steps/SearchStep.vue';
import AgentStep from './steps/AgentStep.vue';
import TourStep from './steps/TourStep.vue';
import { readMark, writeMark, ONBOARDING_STEPS, STEP_META, shouldConfirmSkip, stepDone, stepSub, stepLead, poolCountOf, type OnboardingStepId, type PoolCounts } from './onboardingState.ts';
import { useOnboardingBus } from './onboardingBus.ts';

// ── 打开态与步骤游标 ──
const open = ref(false);
const stepIndex = ref(0);

const stepId = computed<OnboardingStepId>(() => ONBOARDING_STEPS[stepIndex.value]);
const isLast = computed(() => stepIndex.value === ONBOARDING_STEPS.length - 1);
const eyebrow = computed(() => `第 ${stepIndex.value + 1} 步 / 共 ${ONBOARDING_STEPS.length} 步`);
const progress = computed(() => Math.round(((stepIndex.value + 1) / ONBOARDING_STEPS.length) * 100));

const STEP_COMPONENTS: Record<OnboardingStepId, Component> = {
  profile: ProfileStep,
  llm: LlmStep,
  search: SearchStep,
  agent: AgentStep,
  tour: TourStep,
};
const currentComponent = computed<Component>(() => STEP_COMPONENTS[stepId.value]);

/** 步骤件编排面：表单步 expose submit（底栏主按钮调用；校验失败 / 守门
 *  否决时步骤件不出 saved 事件即不推进） */
const stepRef = ref<{ submit?: () => void } | null>(null);

// ── 连接计数（✓ 判据 + 状态行 + 状态感知文案；-1 = 未探得）──
const counts = ref<PoolCounts>({ llm: -1, search: -1 });
const llmStatus = computed(() => (counts.value.llm > 0 ? '模型：已配置' : '模型：未配置'));
async function probePools(): Promise<void> {
  try {
    const pools = await getPools();
    counts.value = { llm: poolCountOf(pools.llmProviders), search: poolCountOf(pools.searchProviders) };
  } catch {
    counts.value = { llm: -1, search: -1 }; // RPC 失败静默降级（不确认、不标 ✓）
  }
}

// ── 跳过确认（§3.4/D5：无 llm 连接时拦一次）──
const skipConfirmVisible = ref(false);
const skipConfirmedOnce = ref(false);

function requestSkip(): void {
  if (skipConfirmVisible.value) return; // 确认已开（ESC 再按）不重入
  // llmCount 原值直传：-1 = 探测失败按「未确认过也不拦」静默降级（cr-479 哨兵契约）
  if (shouldConfirmSkip(counts.value.llm, skipConfirmedOnce.value)) {
    skipConfirmVisible.value = true;
    return;
  }
  finish();
}

function confirmSkip(): void {
  skipConfirmedOnce.value = true;
  finish();
}

/** 回去配置（确认框主按钮）：跳回第 2 步 */
function backToLlm(): void {
  skipConfirmVisible.value = false;
  stepIndex.value = ONBOARDING_STEPS.indexOf('llm');
}

/** 走完/跳过：写标记 + 关闭 */
function finish(): void {
  writeMark(window.localStorage);
  open.value = false;
  skipConfirmVisible.value = false;
}

// ── 首启触发：mount 即判定（见头注释）──
onMounted(() => {
  void probePools();
  if (!readMark(window.localStorage)) open.value = true;
});

// ── 重播入口（更多菜单「新手引导」经模块级事件面打开——onboardingBus）──
useOnboardingBus(() => {
  stepIndex.value = 0; // 重播重置到第 1 步
  skipConfirmedOnce.value = false;
  open.value = true;
  void probePools();
});

function goNext(): void {
  if (!isLast.value) stepIndex.value += 1;
  else finish();
}
function goPrev(): void {
  if (stepIndex.value > 0) stepIndex.value -= 1;
}
/** 底栏主按钮：交步骤件 submit；落盘成功后步骤件 emit saved → onSaved */
function submitStep(): void {
  stepRef.value?.submit?.();
}
function onSaved(): void {
  void probePools();
  goNext();
}
</script>

<template>
  <Modal :visible="open" title="新手引导" :width="940" height="min(640px, 100%)" :z-index="1200" @close="requestSkip">
    <template #head-extra>
      <span class="ob-status" :class="{ 'is-ok': counts.llm > 0 }">{{ llmStatus }}</span>
    </template>

    <div class="ob-shell">
      <!-- 左侧步骤条（✓ 由连接计数派生） -->
      <aside class="ob-steps">
        <button
          v-for="(id, i) in ONBOARDING_STEPS" :key="id"
          type="button" class="ob-step" :class="{ active: i === stepIndex, done: stepDone(id, counts) }"
          :aria-current="i === stepIndex ? 'step' : undefined"
          @click="stepIndex = i"
        >
          <span class="ob-step-no">{{ stepDone(id, counts) ? '✓' : i + 1 }}</span>
          <span class="ob-step-text">
            <span class="ob-step-title">{{ STEP_META[id].title }}</span>
            <span class="ob-step-sub">{{ stepSub(id, counts) }}</span>
          </span>
        </button>
      </aside>

      <!-- 右侧内容区 -->
      <div class="ob-main">
        <div class="ob-head">
          <span class="ob-eyebrow">{{ eyebrow }}</span>
          <h2 class="ob-title">{{ STEP_META[stepId].title }}</h2>
          <p class="ob-lead">{{ stepLead(stepId, counts) }}</p>
        </div>
        <div class="ob-body">
          <component :is="currentComponent" :key="stepId" ref="stepRef" @saved="onSaved" />
        </div>
      </div>

      <!-- 跳过确认（§3.4/D5）：壳内卡片，盖住面板两栏 -->
      <div v-if="skipConfirmVisible" class="ob-confirm" role="alertdialog" aria-label="确认跳过">
        <div class="ob-confirm-card">
          <h3>还没配置模型连接</h3>
          <p>现在跳过的话，Agent 将无法回复任何消息。之后可以在<b>设置 → 模型管理</b>补配，或在<b>更多 → 新手引导</b>重新打开。</p>
          <div class="ob-confirm-actions">
            <Button variant="primary" @click="backToLlm">回去配置</Button>
            <Button variant="ghost" @click="confirmSkip">仍然跳过</Button>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ob-foot">
        <span class="ob-progress" :title="`${progress}%`"><Progress :value="progress" tone="primary" /></span>
        <span class="ob-foot-spacer" />
        <Button variant="ghost" :disabled="skipConfirmVisible" @click="requestSkip">跳过引导</Button>
        <Button v-if="stepIndex > 0" variant="ghost" :disabled="skipConfirmVisible" @click="goPrev">上一步</Button>
        <Button :variant="STEP_META[stepId].primary ? 'ghost' : 'primary'" :disabled="skipConfirmVisible" @click="goNext">
          {{ isLast ? '完成' : '下一步' }}
        </Button>
        <Button v-if="STEP_META[stepId].primary" variant="primary" :disabled="skipConfirmVisible" @click="submitStep">
          {{ STEP_META[stepId].primary }}
        </Button>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
/* 面板内两栏：Modal body 是 flex 列（overflow-y:auto），本壳 flex:1 + min-height:0
   占满并自管滚动（右栏 .ob-body）；跳过确认盖住两栏 */
.ob-shell { flex: 1; min-height: 0; display: flex; position: relative; }
.ob-status.is-ok { color: var(--ok); }

.ob-steps {
  width: 220px; flex-shrink: 0; border-right: 1px solid var(--line);
  background: var(--bg-surface); padding: 12px 10px; display: flex; flex-direction: column; gap: 4px;
}
.ob-step {
  display: flex; align-items: center; gap: 10px; padding: 8px; border: none;
  border-radius: var(--r-md); background: none; cursor: pointer; text-align: left;
  color: var(--text-3); transition: background var(--dur-fast);
}
.ob-step:hover { background: var(--bg-hover); }
.ob-step.active { background: var(--role-selected-bg); color: var(--text-1); }
.ob-step.done { color: var(--text-2); }
.ob-step-no {
  width: 22px; height: 22px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
  border-radius: 50%; border: 1px solid var(--line-strong); font-size: var(--fs-2xs);
}
.ob-step.done .ob-step-no { border-color: var(--ok); color: var(--ok); background: rgba(var(--ok-rgb), 0.12); }
.ob-step.active .ob-step-no { border-color: var(--primary); color: var(--primary); }
.ob-step-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ob-step-title { font-size: var(--fs-sm); font-weight: 500; }
.ob-step-sub { font-size: var(--fs-2xs); opacity: 0.85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ob-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.ob-head { padding: 20px 24px 0; }
.ob-eyebrow { font-size: var(--fs-2xs); color: var(--primary); font-weight: 600; letter-spacing: 0.04em; }
.ob-title { margin: 4px 0 0; font-size: var(--fs-xl); font-weight: 700; color: var(--text-1); }
.ob-lead { margin: 8px 0 0; font-size: var(--fs-sm); color: var(--text-2); }
.ob-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 24px; }

.ob-foot { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.ob-progress { width: 120px; flex-shrink: 0; }
.ob-foot-spacer { flex: 1; }

/* 跳过确认：壳内卡片（不叠 Modal——嵌套 Modal 的 ESC 会同时关两层）；底栏按钮
   经 disabled 锁住 */
.ob-confirm { position: absolute; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.4); }
.ob-confirm-card {
  width: min(400px, 90%); background: var(--bg-raised); border: 1px solid var(--line);
  border-radius: var(--r-md); box-shadow: var(--shadow-panel); padding: 20px;
}
.ob-confirm-card h3 { margin: 0 0 8px; font-size: var(--fs-md); color: var(--text-1); }
.ob-confirm-card p { margin: 0 0 16px; font-size: var(--fs-sm); color: var(--text-2); line-height: 1.6; }
.ob-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }

/* 窄屏（≤768px，Modal 已全屏）：步骤条横向滚动、文字收起；进度条让位给四个按钮 */
@media (max-width: 768px) {
  .ob-shell { flex-direction: column; }
  .ob-steps { width: auto; flex-direction: row; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--line); padding: 10px 12px; }
  .ob-step { flex-shrink: 0; padding: 6px; }
  .ob-step-text { display: none; }
  .ob-head { padding: 14px 16px 0; }
  .ob-body { padding: 12px 16px; }
  .ob-progress { display: none; }
}
</style>
