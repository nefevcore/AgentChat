<script setup lang="ts">
// ============================================================
// client/TokenUsage.vue —— Token 用量面板（辅助侧边栏 'usage' 选区）
//（cr-1567 原生 SVG 重绘：去 uplot / d3-chord——宽度随容器响应式重绘，
//  系列色经 CSS 令牌落地，暗亮主题切换零重算）
//
// 数据：usage/tokens RPC → UsageSummary（usageApi.ts，日期筛选客户端执行）。
// 视图（cr-1570 按流水实测重排；cr-1573 单页堆叠）：KPI（输入〔缓存命中比〕/
// 输出 / 请求 / 速率）→ 页签「总览」= 每日模型份额折线 → 区间构成 / 排行 →
// 日 × 小时负载热力图（两张时间轴图共用日期范围，纵向堆叠、页内滚动）；
// 「协作」= Agent 间 1v1 流量弦图。
// 退役的「每日 token 堆叠柱」：run 级 token 重尾（均值 = 中位 4.5 倍）使日高
// 度被少数巨型 run 左右；缓存三段占比 30 天恒在 95~99%——两维都是伪堆叠。
//
// 根元素纪律：模板必须保持单元素根、且不得有根级注释——宿主
// TokenUsagePanelHost 经 :style 透传 ui.auxPaneStyle（宽度）；根级注释会把
// 根编译成 Fragment，prod 运行时不透传 attrs（cr-1567：侧栏把手拖动无效的根因）。
// ============================================================
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Button, Checkbox, DatePicker, Select, Tabs, Tooltip } from '@agentchat/webui-kit';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { fetchUsageTokens, type UsageRangeParams, type UsageSummary } from './usageApi.ts';
import { formatNumber, formatPct, paletteColor } from './usageChart.ts';
import AgentChord from './AgentChord.vue';
import Heatmap from './Heatmap.vue';
import ShareLines from './ShareLines.vue';

type Tab = 'overview' | 'collab';
type Day = UsageSummary['by_day'][number];
type Pair = UsageSummary['by_pair'][number];

const TABS: Array<{ id: string; label: string }> = [
  { id: 'overview', label: '总览' },
  { id: 'collab', label: '协作' },
];
/** 「其他」归并系列色（分类板中性灰，非语义色） */
const OTHER_COLOR = 'var(--text-3)';
/** 模型页签最多具名序列（其余归并「其他」保持可读） */
const MAX_MODEL_SERIES = 7;

const roster = useRosterCore();

// ── 数据加载（序号守卫：快速切范围 / 定时与手动刷新并发时旧响应不落地）──
const loading = ref(false);
const error = ref('');
const data = ref<UsageSummary | null>(null);
const activeTab = ref<Tab>('overview');
/** 弦图：是否包含 user / self 流量（默认排除——聚焦 Agent 间协作） */
const includeUserSelf = ref(false);
const lastUpdated = ref('');
let refreshTimer: ReturnType<typeof setInterval> | null = null;
const AUTO_REFRESH_MS = 30_000;

// ── 日期筛选（默认近 30 天）──
type RangeMode = '7' | '30' | '90' | 'all' | 'custom';
/* value/label 形状直供 kit Select（options 契约） */
const RANGE_PRESETS: Array<{ value: RangeMode; label: string }> = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: '90', label: '近 90 天' },
  { value: 'all', label: '全部' },
  { value: 'custom', label: '自定义' },
];
const rangeMode = ref<RangeMode>('30');
const customFrom = ref('');
const customTo = ref('');
/** 自定义日期已修改但未点「应用」 */
const customDirty = ref(false);
/** 当前生效的数据覆盖区间（来自响应） */
const appliedRange = ref<{ from: string | null; to: string | null } | null>(null);

function dayStr(d: Date): string { return d.toISOString().slice(0, 10); }
function initCustomDates() {
  const to = new Date();
  const from = new Date();
  from.setUTCDate(from.getUTCDate() - 29);
  customFrom.value = dayStr(from);
  customTo.value = dayStr(to);
  customDirty.value = false;
}
const DATE_FMT = /^\d{4}-\d{2}-\d{2}$/;
const customValid = computed(() => DATE_FMT.test(customFrom.value) && DATE_FMT.test(customTo.value));
/** 自定义区间参数（起止颠倒自动交换） */
const customRangeParam = computed<UsageRangeParams>(() => {
  let f = customFrom.value, t = customTo.value;
  if (f > t) [f, t] = [t, f];
  return { from: f, to: t };
});
/** 当前筛选对应的请求参数（未选完整时回退 30 天） */
function currentRangeParams(): UsageRangeParams {
  if (rangeMode.value === 'all') return {};
  if (rangeMode.value === 'custom') return customValid.value ? customRangeParam.value : { days: 30 };
  return { days: Number(rangeMode.value) };
}

let loadSeq = 0;
async function loadData() {
  const seq = ++loadSeq;
  loading.value = true; error.value = '';
  try {
    const summary = await fetchUsageTokens(currentRangeParams()) as UsageSummary;
    if (seq !== loadSeq) return;
    data.value = summary;
    appliedRange.value = summary.range ?? null;
    lastUpdated.value = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (err: any) {
    if (seq !== loadSeq) return;
    console.error('[TokenUsage] 加载失败:', err);
    error.value = '加载失败: ' + (err.message || err);
  } finally { if (seq === loadSeq) loading.value = false; }
}

// 挂载即加载 + 每 30s 自动刷新。选区 keepAlive（v-show 常驻）——页签/筛选状态跨让位保留。
onMounted(() => {
  if (!customFrom.value || !customTo.value) initCustomDates();
  loadData();
  if (!refreshTimer) refreshTimer = setInterval(loadData, AUTO_REFRESH_MS);
});
// 预设切换立即生效；自定义等「应用」
watch(rangeMode, (m) => {
  if (m === 'custom') { if (!customFrom.value || !customTo.value) initCustomDates(); return; }
  loadData();
});
watch([customFrom, customTo], () => { customDirty.value = true; });
function applyCustomRange() {
  if (!customValid.value) return;
  customDirty.value = false;
  loadData();
}
onUnmounted(() => {
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
});

// ── KPI（口径：prompt = 缓存命中 + 未命中；速率 = completion ÷ 纯 API 流时间）──
const overall = computed(() => data.value?.overall);
const totalInput = computed(() => overall.value?.total_prompt_tokens ?? 0);
const cacheHitVal = computed(() => overall.value?.total_cache_hit ?? 0);
// 命中率 = 命中 / 输入（prompt = 命中 + 未命中）。后端两字段若口径不一（旧流水），
// 显示侧钳到 100%——数据原值仍在 title 提示里可见
const cachePct = computed(() => {
  if (totalInput.value <= 0) return 0;
  return Math.min(100, (cacheHitVal.value / totalInput.value) * 100);
});
const totalCompletion = computed(() => overall.value?.total_completion_tokens ?? 0);
const avgOutPerReq = computed(() => {
  const o = overall.value;
  return o && o.total_records > 0 ? o.total_completion_tokens / o.total_records : null;
});
// 速率（token/s，输出口径）：总补全 token ÷ API 流时间合计。不用 total：prompt 随
// 上下文单调膨胀，Σtotal/Σms 会持续虚高（反映上下文膨胀而非吞吐）；completion 是
// 每步纯净新增，比率稳定收敛。分母 = 纯 LLM API 流时间（工具执行/编排/重试退避
// 不计入）。旧数据无计时（0ms）→ null 不显示。
const apiSeconds = computed(() => {
  const ms = overall.value?.total_elapsed_ms ?? 0;
  return ms > 0 ? ms / 1000 : null;
});
const apiTps = computed(() => (apiSeconds.value === null ? null : totalCompletion.value / apiSeconds.value));

// ── 时间轴（升序连续日期，含零用量日——热力图空行 / 面积图空档都要占位）──
const dataDays = computed<Day[]>(() => [...(data.value?.by_day ?? [])].sort((a, b) => a.date.localeCompare(b.date)));
/** 窗口内连续日期：以数据实际覆盖的首末日为准（服务端展示时区日键——cr-1751 前
 *  是 UTC 日键，浏览器本地日期在跨日时段会与数据日键错位：早上 8 点前 UTC 仍是
 *  昨天，按本地"今天"推轴会多出一列永远空的格子；日键与浏览器时区不同时同样
 *  以数据日为准）。预设范围从末个数据日倒推 N 天。 */
const dates = computed<string[]>(() => {
  const ds = dataDays.value;
  if (ds.length === 0) return [];
  const to = ds[ds.length - 1].date;
  let from = ds[0].date;
  const mode = rangeMode.value;
  if (mode !== 'all' && mode !== 'custom') {
    const d = new Date(to + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - (Number(mode) - 1));
    from = dayStr(d);
  }
  const out: string[] = [];
  const cur = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  for (let i = 0; i <= 400 && cur <= end; i++) {
    out.push(dayStr(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
});
const dayTotalOf = computed(() => new Map(dataDays.value.map((d) => [d.date, d] as const)));

// ── 负载热力图：日 × 小时桶（by_day_hour；旧后端无此维 → undefined）──
const hourCells = computed(() => data.value?.by_day_hour ?? []);
const hasHourDim = computed(() => data.value?.by_day_hour !== undefined);
/** 日均 / 峰值日（有数据日口径——零用量日不拉低均值） */
const dailyMean = computed(() => {
  const ds = dataDays.value;
  return ds.length > 0 ? ds.reduce((s, d) => s + d.total_tokens, 0) / ds.length : 0;
});
const peakDay = computed(() => dataDays.value.reduce<Day | null>((p, d) => (!p || d.total_tokens > p.total_tokens ? d : p), null));

// ── 模型（跨版本写法归一化合并；区间总量 top N 具名，其余归并「其他」）──
interface ModelRow { label: string; color: string; total: number; values: number[]; other: boolean }
/** 模型名归一化：去掉 provider 前缀（deepseek/deepseek-v4-flash vs deepseek-v4-flash 合并） */
function normalizeModelName(llm: string): string {
  const i = llm.lastIndexOf('/');
  return i >= 0 ? llm.slice(i + 1) : llm;
}
const modelRows = computed<ModelRow[]>(() => {
  const cell = new Map<string, number>(); // date|model → total_tokens
  const totals = new Map<string, number>();
  for (const r of data.value?.by_day_llm ?? []) {
    const m = normalizeModelName(r.llm);
    const k = r.date + '|' + m;
    cell.set(k, (cell.get(k) ?? 0) + r.total_tokens);
    totals.set(m, (totals.get(m) ?? 0) + r.total_tokens);
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  const rest = ranked.slice(MAX_MODEL_SERIES);
  const named = ranked.slice(0, MAX_MODEL_SERIES).sort((a, b) => a.localeCompare(b));
  const rows: ModelRow[] = named.map((m) => ({
    label: m, color: paletteColor(m), total: totals.get(m) ?? 0, other: false,
    values: dates.value.map((d) => cell.get(d + '|' + m) ?? 0),
  }));
  if (rest.length > 0) {
    rows.push({
      label: '其他（' + rest.length + ' 个模型）', color: OTHER_COLOR,
      total: rest.reduce((s, m) => s + (totals.get(m) ?? 0), 0), other: true,
      values: dates.value.map((d) => rest.reduce((s, m) => s + (cell.get(d + '|' + m) ?? 0), 0)),
    });
  }
  return rows;
});
const modelTotal = computed(() => modelRows.value.reduce((s, r) => s + r.total, 0));
/** 排行 = 按区间总量降序（构成条与排行同序） */
const modelRank = computed(() => [...modelRows.value].sort((a, b) => b.total - a.total));
/** 面积图堆叠序列 = 自下而上：按区间总量降序（大块在底、面积边界可读） */
const modelSeries = computed(() => modelRank.value.map(({ label, color, values }) => ({ label, color, values })));

// ── 协作弦图口径：self / 群聊 / 预设 / 名册外端点恒排除；user 视勾选 ──
const isGroupCp = (id: string) => id.startsWith('group') || id.startsWith('room');
/** 预设 Agent（标准/创造模式等）：用户单会话的运行模式，不是协作端点 */
const isPresetCp = (id: string) => roster.isPreset(id);
/** 端点白名单 = 名册 Agent（'user' 结构性端点恒可用）；名册外一律剔除——实测
 *  by_pair 混有迁移期会话 UUID 与遗留预设 id。名册拉取失败（空）时不启用，避免整图误杀 */
const knownChordIds = computed<Set<string> | null>(() => {
  const s = new Set(roster.agents.value.map((a) => a.id));
  return s.size > 0 ? s : null;
});
const isKnownCp = (id: string) => id === 'user' || (knownChordIds.value?.has(id) ?? true);
const pairUsable = (p: Pair) => p.a !== p.b
  && !isGroupCp(p.a) && !isGroupCp(p.b)
  && !isPresetCp(p.a) && !isPresetCp(p.b)
  && isKnownCp(p.a) && isKnownCp(p.b);
const chordPairs = computed<Pair[]>(() => (data.value?.by_pair ?? [])
  .filter((p) => pairUsable(p) && (includeUserSelf.value || (p.a !== 'user' && p.b !== 'user'))));
const hasChordFlow = computed(() => chordPairs.value.length > 0);
/** 弦图端点：名册内非预设 Agent + user 伪节点（勾选且有 user 流量而 by_agent 无 user 行时合成） */
const chordNodes = computed(() => {
  const rows = (data.value?.by_agent ?? []).filter((a) => !isPresetCp(a.agent) && isKnownCp(a.agent));
  const out = rows.map((a) => ({ id: a.agent, name: roster.getAgentName(a.agent) || a.agent }));
  const userFlow = (data.value?.by_pair ?? [])
    .filter((p) => pairUsable(p) && (p.a === 'user' || p.b === 'user'))
    .reduce((s, p) => s + p.total_tokens, 0);
  if (includeUserSelf.value && userFlow > 0 && !rows.some((a) => a.agent === 'user')) {
    out.push({ id: 'user', name: roster.getAgentName('user') || 'user' });
  }
  return out;
});
</script>

<template>
  <div class="tup-panel">
    <div class="tup-head">
      <span class="tup-title">Token 用量</span>
      <Select class="tup-range" :options="RANGE_PRESETS" :model-value="rangeMode" title="统计范围（默认近 30 天）" @update:model-value="rangeMode = $event as RangeMode" />
      <span v-if="appliedRange?.from" class="tup-coverage" :title="'数据覆盖 ' + appliedRange.from + ' ~ ' + appliedRange.to">{{ appliedRange.from }}~{{ appliedRange.to?.slice(5) }}</span>
      <span v-else class="tup-coverage" />
      <Tooltip :text="lastUpdated ? '刷新（更新于 ' + lastUpdated + '）' : '刷新'" placement="bottom">
        <Button variant="ghost" size="sm" icon="refresh-cw" :loading="loading" aria-label="刷新" @click="loadData" />
      </Tooltip>
    </div>
    <div v-if="rangeMode === 'custom'" class="tup-custom">
      <DatePicker :model-value="customFrom" @update:model-value="customFrom = $event" />
      <span class="range-sep">~</span>
      <DatePicker :model-value="customTo" @update:model-value="customTo = $event" />
      <Button variant="primary" size="sm" :disabled="!customValid || !customDirty" @click="applyCustomRange">应用</Button>
    </div>
    <div class="tup-body">
      <div v-if="loading && !data" class="status-msg">加载中...</div>
      <div v-else-if="error && !data" class="status-msg error">{{ error }}</div>
      <template v-else-if="data">
        <div class="tup-kpis">
          <div class="tup-kpi" title="总输入（prompt = 缓存命中 + 未命中）；条 = 命中占比">
            <span class="tup-kpi-label">输入</span>
            <strong class="tup-kpi-value">{{ formatNumber(totalInput) }}</strong>
            <span class="tup-ratio"><i class="hit" :style="{ width: cachePct + '%' }" /></span>
            <span class="tup-kpi-sub">缓存命中 {{ formatPct(cacheHitVal, totalInput) }} · {{ formatNumber(cacheHitVal) }}</span>
          </div>
          <div class="tup-kpi" title="补全 token 合计">
            <span class="tup-kpi-label">输出</span>
            <strong class="tup-kpi-value">{{ formatNumber(totalCompletion) }}</strong>
            <span class="tup-kpi-sub">均 {{ avgOutPerReq === null ? '--' : formatNumber(avgOutPerReq) }} / 请求</span>
          </div>
          <div class="tup-kpi" title="API 请求（run）数与 ReAct 步数；归档整理轮（压缩机制成本：计入请求与 token，cr-1751 起入账）单列——次数 · 占窗口 token 比">
            <span class="tup-kpi-label">请求</span>
            <strong class="tup-kpi-value">{{ formatNumber(data.overall.total_records) }}</strong>
            <span class="tup-kpi-sub">{{ formatNumber(data.overall.total_react_steps) }} 步<span v-if="(data.overall.archive_runs ?? 0) > 0"> · 压缩 {{ formatNumber(data.overall.archive_runs ?? 0) }} 次 {{ formatPct(data.overall.archive_tokens ?? 0, data.overall.total_tokens) }}</span></span>
          </div>
          <div class="tup-kpi" title="API 输出速率：补全 token ÷ API 流时间（不含工具执行/编排耗时；不含 prompt——上下文膨胀会虚高）">
            <span class="tup-kpi-label">速率</span>
            <strong class="tup-kpi-value">{{ apiTps === null ? '--' : apiTps.toFixed(1) + ' t/s' }}</strong>
            <span class="tup-kpi-sub">{{ apiSeconds === null ? '无计时数据' : 'API 流 ' + apiSeconds.toFixed(0) + 's' }}</span>
          </div>
        </div>

        <Tabs variant="line" class="tup-tabs" :items="TABS" :model-value="activeTab" @update:model-value="activeTab = $event as Tab" />

        <div v-if="activeTab === 'overview'" class="tup-tab">
          <div class="tup-section">
            <span class="tup-section-title">模型份额</span>
            <span class="tup-section-meta">{{ modelRank.length }} 个模型 · {{ formatNumber(modelTotal) }} tokens · 迁移时间线</span>
          </div>
          <template v-if="modelRank.length > 0">
            <ShareLines :dates="dates" :series="modelSeries" :height="140" aria-label="每日模型份额" />
            <div class="tup-compo">
              <span v-for="r in modelRank" :key="r.label" :style="{ width: (r.total / modelTotal * 100) + '%', background: r.color }" :title="r.label + ' ' + formatNumber(r.total) + '（' + formatPct(r.total, modelTotal) + '）'" />
            </div>
            <ul class="tup-rank">
              <li v-for="r in modelRank" :key="r.label">
                <i :style="{ background: r.color }" />
                <span class="tup-rank-name" :title="r.label">{{ r.label }}</span>
                <span class="tup-rank-val">{{ formatNumber(r.total) }}</span>
                <span class="tup-rank-pct">{{ formatPct(r.total, modelTotal) }}</span>
              </li>
            </ul>
          </template>
          <div v-else class="status-msg">暂无模型维度数据</div>

          <div class="tup-heat">
            <div class="tup-section">
              <span class="tup-section-title">负载分布</span>
              <span class="tup-section-meta">日均 {{ formatNumber(dailyMean) }} · 峰值 {{ peakDay ? peakDay.date.slice(5) + ' ' + formatNumber(peakDay.total_tokens) : '--' }}</span>
            </div>
            <Heatmap v-if="hasHourDim" :cells="hourCells" :dates="dates" inline-legend />
            <div v-else class="status-msg">当前后端无小时维度数据（需 ac-usage 升级）</div>
          </div>
        </div>

        <div v-else class="tup-tab">
          <Checkbox v-model="includeUserSelf" class="tup-toggle" title="取消勾选可排除 user↔agent 与自身(self)对话流量">包含 user / self 流量</Checkbox>
          <AgentChord v-if="hasChordFlow" :pairs="chordPairs" :nodes="chordNodes" />
          <div v-else class="status-msg">
            <div>当前范围内没有 Agent 间 1v1 协作流量</div>
            <div class="tup-empty-sub">可勾选「包含 user / self 流量」或调整统计范围</div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tup-panel {
  display: flex; flex-direction: column;
  height: 100%; min-width: 0; overflow: hidden;
  background: var(--bg-raised);
}

.tup-head {
  display: flex; align-items: center; gap: 8px;
  height: var(--layout-header-height, 48px); padding: 0 12px 0 16px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.tup-title { font-size: var(--fs-md); font-weight: 600; color: var(--text-1); flex-shrink: 0; }
.tup-range { flex: 0 1 108px; min-width: 84px; }
.tup-coverage {
  flex: 1; min-width: 0; font-size: var(--fs-2xs); color: var(--text-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.tup-custom { display: flex; align-items: center; gap: 6px; padding: 8px 12px; flex-wrap: wrap; flex-shrink: 0; border-bottom: 1px solid var(--line); }

.tup-body {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 8px;
  padding: 8px 12px 6px;
}
.status-msg { text-align: center; padding: 32px 12px; color: var(--text-3); font-size: var(--fs-md); }
.status-msg.error { color: var(--err-status); }
.tup-empty-sub { font-size: var(--fs-sm); margin-top: 4px; }

/* ── KPI：扁平统计块（窄宽自动换行）── */
.tup-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px 16px; flex-shrink: 0; }
.tup-kpi { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.tup-kpi-label { font-size: var(--fs-xs); color: var(--text-3); }
.tup-kpi-value { font-size: var(--fs-xl); font-weight: 600; color: var(--text-1); font-variant-numeric: tabular-nums; line-height: 1.2; }
.tup-kpi-sub { font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 命中比条：底 = 未缓存（主色淡档），填充 = 命中（状态档绿） */
.tup-ratio { display: block; height: 3px; border-radius: var(--r-full); background: var(--primary-tint-strong); overflow: hidden; margin: 1px 0; }
.tup-ratio .hit { display: block; height: 100%; background: var(--ok-status); border-radius: var(--r-full); }

/* ── 页签与分区 ── */
.tup-tabs { flex-shrink: 0; }
.tup-tab { display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; }
/* 热力图段吃剩余高度（高屏格子放大填满；矮屏内容高撑开 body 滚动）；
   段内 hm-wrap 高度预算 = 容器实测高——格子边长由宽 / 高双约束取小 */
.tup-heat { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.tup-heat > :deep(.hm-wrap) { flex: 1 1 auto; min-height: 0; }
.tup-section { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.tup-section-title { font-size: var(--fs-sm); font-weight: 600; color: var(--text-2); }
.tup-section-meta { font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
.tup-rank i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; flex-shrink: 0; }
.tup-toggle { align-self: flex-start; font-size: var(--fs-sm); }

/* ── 模型：构成条 + 排行 ── */
.tup-compo { display: flex; gap: 2px; height: 10px; border-radius: var(--r-sm); overflow: hidden; }
.tup-compo span { display: block; height: 100%; min-width: 2px; }
.tup-rank { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.tup-rank li {
  display: flex; align-items: center; gap: 8px;
  font-size: var(--fs-sm); color: var(--text-2); padding: 2px 4px; border-radius: var(--r-sm);
}
.tup-rank li:hover { background: var(--bg-hover); }
.tup-rank-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-1); }
.tup-rank-val, .tup-rank-pct { font-variant-numeric: tabular-nums; flex-shrink: 0; }
.tup-rank-pct { width: 48px; text-align: right; color: var(--text-3); }
</style>
