<script setup lang="ts">
// ============================================================
// client/QuotaPanel.vue —— 模型额度 / 余额 aux 选区面板
//
// 面板骨架取 aux 选区惯例（面板透明、标题栏工具条形态、滚动区内边距 4 + 行 10
// → 文字与标题栏标签对齐距边 14）。每连接一行（kit .ui-row）：主行 = 连接名 +
// 套餐徽章 + 状态徽章（kit .ui-badge ok/warn/err/dim——文字 + 颜色双通道即由它
// 承担，不另画色点：StatusDot 的词表是会话忙闲语义，无静态「偏低」档）+ 读数
// （余额金额 / 窗口剩余%），副行 = 细进度条（剩余）+ 重置时刻。三态如实呈现：error 行文字 --err、unavailable
// 行 text-3 弱化——失败不当零。用尽（exhausted）窗口同样报重置时刻：exhausted 与 resetsAt 正交（适配器对
// 用尽窗口也给 resetsAt，null 才是未知），用尽时「何时恢复」正是要看的。
// 状态表达 = 文字 + 颜色双通道（webui-style 铁律 3）；判读阈值与 admin 巡检同口径。
// 窄侧栏布局：主行两段——名字行（连接名 + 套餐 / 状态徽章）与读数行（大号读数），
// 窗口行的重置时刻另起副行（窄列放不下「标签 | 条 | 文字」三栏不折行）。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import { FeedbackNotice, IconAction, Progress } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { fetchQuota, fetchQuotaDaily, fmtBalance, fmtCny, fmtCountdown, fmtPctChange, fmtReset, fmtTokens, levelOfDoc, levelOfRemaining, windowLabel, type QuotaCheckResult, type QuotaDailyResult, type QuotaDoc, type QuotaLevel, type QuotaWindow } from './quotaApi.ts';

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;

const result = ref<QuotaCheckResult | null>(null);
const daily = ref<QuotaDailyResult | null>(null);
const dailyError = ref('');
const loading = ref(false);
const notice = ref('');

async function load() {
  if (!rpc) { result.value = null; notice.value = 'RPC 不可用'; return; }
  loading.value = true;
  dailyError.value = '';
  try {
    // 余额与日消耗并行拉取：日消耗失败不阻塞余额显示（三态不把失败当零）
    const [quotaR, dailyR] = await Promise.allSettled([fetchQuota(rpc), fetchQuotaDaily(rpc)]);
    if (quotaR.status === 'fulfilled') {
      result.value = quotaR.value;
      notice.value = '';
    } else {
      notice.value = `额度读取失败：${(quotaR.reason as Error).message}`;
    }
    if (dailyR.status === 'fulfilled') {
      daily.value = dailyR.value;
    } else {
      daily.value = null;
      dailyError.value = `日消耗读取失败：${(dailyR.reason as Error).message}`;
    }
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  void load();
}
defineExpose({ reload });
onMounted(() => { void load(); });

const docs = computed(() => result.value?.results ?? []);
const skipped = computed(() => result.value?.skipped ?? []);
const refreshedAt = computed(() => (result.value ? fmtReset(result.value.checkedAt) : ''));

const LEVEL_TEXT: Record<QuotaLevel, string> = { ok: '正常', warn: '偏低', err: '告急', dim: '无额度' };

/** 状态徽章类：kit .ui-badge 四态同名（ok / warn / err / dim） */
function badgeClass(level: QuotaLevel): string {
  return level === 'dim' ? 'dim' : level;
}

/** 状态墨色类（文字通道；条色经 .is-err 下覆 --err-status）——ok 不加类 */
function levelClass(level: QuotaLevel): string {
  return level === 'ok' ? '' : `is-${level}`;
}

function windowText(w: QuotaWindow): string {
  if (w.exhausted) return '已用尽';
  return `剩 ${w.remainingPct}%`;
}

function docHeadline(doc: QuotaDoc): string {
  if (doc.status === 'error') return '查询失败';
  if (doc.status === 'unavailable') return doc.error ?? '无额度';
  if (doc.kind === 'balance') {
    return doc.balances.length ? doc.balances.map((b) => fmtBalance(b.amount, b.currency)).join('，') : '无币种条目';
  }
  return doc.windows.length ? doc.windows.map(windowText).join(' · ') : '无窗口';
}

/** 重置副行：适配器给了 resetsHint（如 MiniMax 未用 5h「首次使用起算」）优先；否则按 resetsAt 报时刻 + 倒计时 */
function windowResetText(w: QuotaWindow): string {
  if (w.resetsHint !== undefined) return w.resetsHint;
  if (!w.resetsAt) return '';
  return `重置 ${fmtReset(w.resetsAt)}（${fmtCountdown(w.resetsAt)}）`;
}

/** 同连接某窗口已用尽时，弱化另一窗口的「剩 100%」（满额假象——配额已受别窗约束） */
function isMutedWindow(doc: QuotaDoc, w: QuotaWindow): boolean {
  if (w.exhausted || w.remainingPct < 100) return false;
  return doc.windows.some((x) => x.exhausted);
}
</script>

<template>
  <div class="qp-panel">
    <div class="qp-head">
      <span class="qp-title">模型额度</span>
      <span v-if="refreshedAt" class="qp-refreshed" :title="`刷新于 ${refreshedAt}`">{{ refreshedAt }}</span>
      <IconAction icon="refresh-cw" label="刷新额度" :disabled="!rpc || loading" @click="reload" />
    </div>
    <div class="qp-body">
      <FeedbackNotice v-if="notice" class="qp-notice" :text="notice" tone="error" />
      <div v-if="!rpc" class="qp-empty">RPC 不可用——无法查询额度</div>
      <div v-else-if="!result && !notice" class="qp-empty">{{ loading ? '读取中…' : '暂无数据' }}</div>
      <template v-else>
        <div v-if="docs.length === 0 && !notice" class="qp-empty">模型池无可识别的连接（支持 DeepSeek / MiniMax / 智谱）</div>
        <div v-for="doc in docs" :key="doc.account" class="ui-row qp-row">
          <div class="qp-main">
            <div class="qp-line1">
              <span class="qp-name" :title="doc.account">{{ doc.account }}</span>
              <span v-if="doc.plan" class="ui-badge tag qp-plan">{{ doc.plan }}</span>
              <span class="ui-badge qp-level" :class="badgeClass(levelOfDoc(doc))">{{ LEVEL_TEXT[levelOfDoc(doc)] }}</span>
            </div>
            <div class="qp-value" :class="levelClass(levelOfDoc(doc))">{{ docHeadline(doc) }}</div>
            <div v-if="doc.status === 'error'" class="qp-reason">{{ doc.error }}</div>
            <div v-for="w in doc.windows" :key="w.name" class="qp-window" :class="[levelClass(levelOfRemaining(w.remainingPct, w.exhausted)), isMutedWindow(doc, w) ? 'is-muted' : '']">
              <div class="qp-wline">
                <span class="qp-wlabel">{{ windowLabel(w.name) }}</span>
                <Progress class="qp-bar" :value="w.remainingPct" tone="primary" />
                <span class="qp-wtext">{{ windowText(w) }}</span>
              </div>
              <div v-if="windowResetText(w)" class="qp-wreset">{{ windowResetText(w) }}</div>
            </div>
            <div v-if="doc.provider === 'deepseek' && doc.kind === 'balance'" class="qp-daily">
              <template v-if="daily">
                <div class="qp-daily-main">
                  今日 {{ fmtCny(daily.today.costCny) }} · {{ daily.today.runs }} run · {{ fmtTokens(daily.today.inputTokens + daily.today.outputTokens) }} tok · 命中 {{ (daily.today.cacheHitRate * 100).toFixed(1) }}%
                </div>
                <div class="qp-daily-sub">
                  昨日全天 {{ fmtCny(daily.yesterday.costCny) }}（{{ fmtPctChange(daily.today.costCny, daily.yesterday.costCny) }}）· 峰 {{ fmtCny(daily.today.costPeakCny) }} / 闲 {{ fmtCny(daily.today.costOffPeakCny) }}
                </div>
              </template>
              <div v-else-if="dailyError" class="qp-daily-sub">{{ dailyError }}</div>
            </div>
          </div>
        </div>
        <div v-if="skipped.length" class="qp-skipped">未检查（暂无适配器）：{{ skipped.join('，') }}</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例——面板透明，底色归宿主 aux 容器；标题栏 = 工具条形态） */
.qp-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.qp-head { display: flex; align-items: center; gap: var(--space-2); padding: 10px 10px 6px 14px; flex-shrink: 0; }
.qp-title { flex: 1; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.qp-refreshed { font-size: var(--fs-xs); color: var(--text-3); }
.qp-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-1) var(--space-1) var(--space-3);
  display: flex; flex-direction: column; gap: 2px;
}
.qp-empty { padding: 24px 14px; text-align: center; font-size: var(--fs-sm); color: var(--text-3); }
.qp-skipped { padding: var(--space-2) 14px 0; font-size: var(--fs-xs); color: var(--text-3); }
.qp-notice { margin: 0 var(--space-2); }
/* 连接行：kit .ui-row 打底；名字行 + 读数行 + 窗口块 */
.qp-row { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-2) 10px var(--space-3); }
.qp-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.qp-line1 { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.qp-name { min-width: 0; font-size: var(--fs-sm); font-weight: 600; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qp-plan { flex-shrink: 0; }
.qp-level { flex-shrink: 0; margin-left: auto; }
.qp-value { font-size: var(--fs-md); font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text-1); }
.qp-reason { font-size: var(--fs-xs); color: var(--err); word-break: break-all; }
/* 窗口块：首行 = 标签 | 条 | 文字（条随宽度伸缩）；副行 = 重置时刻 */
.qp-window { display: flex; flex-direction: column; gap: 2px; margin-top: 2px; }
.qp-wline { display: grid; grid-template-columns: 48px 1fr auto; align-items: center; gap: var(--space-2); }
.qp-wlabel { font-size: var(--fs-xs); color: var(--text-3); }
.qp-bar { min-width: 32px; }
.qp-wtext { font-size: var(--fs-xs); color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.qp-wreset { padding-left: calc(48px + var(--space-2)); font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
/* 状态墨色（文字通道）与条色（告急 / 用尽窗口的条覆 --err-status；偏低覆 --warn-status） */
.is-warn { color: var(--warn); }
.is-err { color: var(--err); }
.is-dim { color: var(--text-3); }
.qp-window.is-warn .qp-bar :deep(.ui-progress-fill) { background: var(--warn-status); }
.qp-window.is-err .qp-bar :deep(.ui-progress-fill) { background: var(--err-status); }
.qp-window.is-muted { opacity: 0.5; }
.qp-daily { margin-top: 4px; padding-top: 4px; border-top: 1px dashed var(--line); display: flex; flex-direction: column; gap: 2px; }
.qp-daily-main { font-size: var(--fs-xs); color: var(--text-2); font-variant-numeric: tabular-nums; }
.qp-daily-sub { font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
</style>
