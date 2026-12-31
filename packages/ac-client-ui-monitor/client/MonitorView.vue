<script setup lang="ts">
// ============================================================
// client/MonitorView.vue —— 主区进程监控视图（main 席位 #monitor）
//
// 结构：头部工具条 → 概览卡（宿主内存 / 壳在线与内存 sparkline / 状态计数）
// → 进程表（host / system / shell，可展开 detail）→ 挂载服务表 → 内部告警（只读）→ 最近系统事件。
// 轮询 2s；页面隐藏 / 暂停时不拉；RPC 失败保留上一拍快照并出 FeedbackNotice。
// ============================================================
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Button, ConfirmBody, FeedbackNotice, Icon, IconAction, Modal } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { closeMonitorView } from './monitorState.ts';
import {
  ALERT_EXIT_LABEL, ALERT_KIND_LABEL, ALERT_ORIGIN_LABEL, ALERT_SEVERITY_BADGE_CLASS, ALERT_SEVERITY_LABEL,
  DETAIL_LABEL, KIND_LABEL, STATUS_BADGE_CLASS, STATUS_LABEL,
  canRestartItem, fetchMonitorAlerts, fetchMonitorSnapshot, fmtAge, fmtCounts, fmtCpu, fmtDetailValue, fmtMemory,
  fmtTime, fmtUptime, restartMonitorTarget, totalMemoryMb,
  type AlertOpenItem, type MonitorAlerts, type MonitorEvent, type MonitorItem, type MonitorSnapshot,
} from './monitorApi.ts';
import Sparkline from './Sparkline.vue';

const POLL_MS = 2000;
const HISTORY_LEN = 60;

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;

const snapshot = ref<MonitorSnapshot | null>(null);
const alerts = ref<MonitorAlerts | null>(null);
const loading = ref(false);
const paused = ref(false);
const error = ref('');
const expanded = ref<string[]>([]);
const hostRssHistory = ref<number[]>([]);
const shellRssHistory = ref<number[]>([]);
const restartTarget = ref<MonitorItem | null>(null);
const restarting = ref(false);
const restartNotice = ref<{ text: string; tone: 'ok' | 'info' | 'error' } | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

async function refresh(): Promise<void> {
  if (loading.value || !rpc) return;
  loading.value = true;
  try {
    const snap = await fetchMonitorSnapshot(rpc);
    snapshot.value = snap;
    error.value = '';
    const hostRss = snap.items.find((i) => i.kind === 'host')?.memory?.rssMb;
    if (typeof hostRss === 'number') {
      hostRssHistory.value = [...hostRssHistory.value, hostRss].slice(-HISTORY_LEN);
    }
    const shellRss = totalMemoryMb(snap.items, ['shell']);
    if (typeof shellRss === 'number') {
      shellRssHistory.value = [...shellRssHistory.value, shellRss].slice(-HISTORY_LEN);
    }
    try {
      alerts.value = await fetchMonitorAlerts(rpc);
    } catch (alertErr) {
      // 告警面是只读旁挂：失败不打断监控快照，就地提示
      alerts.value = { available: false, error: '告警统计读取失败：' + ((alertErr as Error).message || String(alertErr)) };
    }
  } catch (err) {
    error.value = '监控快照读取失败：' + ((err as Error).message || String(err));
  } finally {
    loading.value = false;
  }
}

function togglePause(): void {
  paused.value = !paused.value;
}

function toggleDetail(id: string): void {
  expanded.value = expanded.value.includes(id)
    ? expanded.value.filter((x) => x !== id)
    : [...expanded.value, id];
}

function openRestart(item: MonitorItem): void {
  if (!rpc || !canRestartItem(item) || restarting.value) return;
  restartTarget.value = item;
}

function closeRestart(): void {
  if (restarting.value) return;
  restartTarget.value = null;
}

function restartTitle(item: MonitorItem): string {
  return item.kind === 'host' ? '重启宿主进程' : '重启壳进程';
}

function restartConfirmText(item: MonitorItem): string {
  if (item.kind === 'host') {
    return '宿主将优雅退出并以重启码 42 重载（保壳保 run——在途会话不受影响）。WebUI 会短暂断连，通常数秒内恢复。';
  }
  return '壳进程将优雅重启（重启码 42，宿主立即重拉，不计崩溃熔断）。在途 run 会在自然收束后执行重启；停在审批停点的 run 会被中断并按检查点续跑。';
}

function restartDisabledReason(item: MonitorItem): string {
  if (item.kind === 'system') return 'supervisor 由外部监护进程管理，不支持面板重启';
  if (item.kind === 'shell' && item.detail?.phase === 'spawning') return '壳正在拉起中，请稍后再操作';
  return '该进程不支持面板重启';
}

async function confirmRestart(): Promise<void> {
  const target = restartTarget.value;
  if (target === null || rpc === null || restarting.value) return;
  restarting.value = true;
  try {
    const res = await restartMonitorTarget(rpc, target.id);
    restartNotice.value = { tone: 'ok', text: (res.note ?? '重启请求已受理') + '：' + target.label };
    restartTarget.value = null;
    // 壳重启后尽快刷新一拍（宿主重启则 WS 断连恢复后重拉）；卸载时随轮询 timer 一并清
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = null; if (!paused.value) void refresh(); }, 800);
  } catch (err) {
    restartNotice.value = { tone: 'error', text: '重启失败：' + ((err as Error).message || String(err)) };
    restartTarget.value = null;
  } finally {
    restarting.value = false;
  }
}

onMounted(() => {
  if (!rpc) {
    error.value = 'RPC 不可用——无法读取监控快照';
    return;
  }
  void refresh();
  timer = setInterval(() => {
    if (!paused.value && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void refresh();
    }
  }, POLL_MS);
});

onUnmounted(() => {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
});

const items = computed<MonitorItem[]>(() => snapshot.value?.items ?? []);
const processItems = computed(() => items.value.filter((i) => i.kind !== 'service'));
const serviceItems = computed(() => items.value.filter((i) => i.kind === 'service'));
const events = computed<MonitorEvent[]>(() => [...(snapshot.value?.events ?? [])].reverse());
const summary = computed(() => snapshot.value?.summary ?? { total: 0, up: 0, degraded: 0, down: 0, off: 0 });
const hostItem = computed(() => items.value.find((i) => i.kind === 'host'));
const shellItems = computed(() => items.value.filter((i) => i.kind === 'shell'));
const shellUp = computed(() => shellItems.value.filter((i) => i.status === 'up').length);
const shellUpText = computed(() => shellUp.value + ' / ' + shellItems.value.length);
const hostRss = computed(() => hostItem.value?.memory?.rssMb);
const shellRss = computed(() => totalMemoryMb(items.value, ['shell']));
const updatedAt = computed(() => (snapshot.value ? fmtTime(snapshot.value.generatedAt) : '—'));
const headerTip = computed(() => (snapshot.value ? '数据根 ' + snapshot.value.dataRoot : ''));
const alertAvailable = computed(() => alerts.value?.available === true);
const alertOpenItems = computed<AlertOpenItem[]>(() => alerts.value?.open?.items ?? []);
const alertOpenCount = computed(() => (alerts.value?.open?.count ?? 0));
const alertDaily = computed(() => alerts.value?.daily ?? []);
const alertOpenSummary = computed(() =>
  '开卷 ' + String(alertOpenCount.value)
  + '（' + fmtCounts(alerts.value?.open?.by_severity, ALERT_SEVERITY_LABEL) + '）'
  + ' · 近 24h 事件 ' + String(alerts.value?.last_24h?.events ?? 0)
  + ' / 闭卷 ' + String(alerts.value?.last_24h?.resolved ?? 0));
const alertOriginSummary = computed(() =>
  '近 24h：' + fmtCounts(alerts.value?.last_24h?.by_origin, ALERT_ORIGIN_LABEL)
  + ' · provider ' + fmtCounts(alerts.value?.last_24h?.by_provider, {}, 3));

function severityClass(sev: string | undefined): string {
  return 'ui-badge ' + (ALERT_SEVERITY_BADGE_CLASS[sev ?? 'info'] ?? 'dim');
}

function severityLabel(sev: string | undefined): string {
  return ALERT_SEVERITY_LABEL[sev ?? 'info'] ?? (sev ?? '—');
}

function alertKindLabel(kind: string): string {
  return ALERT_KIND_LABEL[kind] ?? kind;
}

function alertExitLabel(exit: string | undefined): string {
  return exit === undefined ? '—' : (ALERT_EXIT_LABEL[exit] ?? exit);
}

function originLabel(origin: string | undefined): string {
  return ALERT_ORIGIN_LABEL[origin ?? 'unknown'] ?? (origin ?? '—');
}

function parentLabel(parent: string | undefined): string {
  if (!parent) return '';
  if (parent === 'host') return '宿主';
  if (parent.startsWith('shell:')) return '壳 · ' + parent.slice('shell:'.length);
  return parent;
}

function detailEntries(item: MonitorItem): Array<{ key: string; label: string; value: string }> {
  return Object.entries(item.detail ?? {}).map(([key, value]) => ({
    key,
    label: DETAIL_LABEL[key] ?? key,
    value: fmtDetailValue(value),
  }));
}

function serviceSummary(item: MonitorItem): string {
  if (item.error) return item.error;
  const parts = detailEntries(item).slice(0, 2).map((d) => d.label + ': ' + d.value);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

function statusClass(status: MonitorItem['status']): string {
  return 'ui-badge mp-status ' + STATUS_BADGE_CLASS[status];
}

function kindLabel(kind: MonitorItem['kind']): string {
  return KIND_LABEL[kind] || kind;
}

function kindIcon(kind: MonitorItem['kind']): string {
  if (kind === 'host') return 'cpu';
  if (kind === 'system') return 'shield';
  return 'terminal';
}
</script>

<template>
  <div class="mp-view">
    <header class="mp-head">
      <div class="mp-head-title">
        <span class="mp-head-icon"><Icon name="activity" :size="18" /></span>
        <h1>进程监控</h1>
        <span class="mp-head-sub">host · supervisor · agent shells · services</span>
      </div>
      <div class="mp-head-actions">
        <span class="mp-updated" :title="headerTip">更新 {{ updatedAt }}</span>
        <Button size="sm" :icon="paused ? 'play' : 'pause'" @click="togglePause">{{ paused ? '继续' : '暂停' }}</Button>
        <Button size="sm" icon="refresh-cw" :loading="loading" :disabled="!rpc" @click="refresh">刷新</Button>
        <IconAction icon="x" label="关闭监控" @click="closeMonitorView" />
      </div>
    </header>

    <div class="mp-scroll">
      <FeedbackNotice v-if="error" :text="error" tone="error" />
      <FeedbackNotice v-if="restartNotice" :text="restartNotice.text" :tone="restartNotice.tone" />
      <FeedbackNotice v-if="paused" text="轮询已暂停——点「继续」或「刷新」获取最新快照" tone="info" />

      <section class="mp-summary" aria-label="概览">
        <div class="mp-card">
          <div class="mp-card-head">
            <span>宿主内存</span>
            <Sparkline v-if="hostRssHistory.length > 0" :values="hostRssHistory" />
          </div>
          <div class="mp-card-value">{{ fmtMemory(hostRss) }}</div>
          <div class="mp-card-sub">堆 {{ fmtMemory(hostItem?.memory?.heapUsedMb) }} / {{ fmtMemory(hostItem?.memory?.heapTotalMb) }} · CPU {{ fmtCpu(hostItem?.cpuPercent) }}</div>
        </div>
        <div class="mp-card">
          <div class="mp-card-head">
            <span>Agent 壳</span>
            <Sparkline v-if="shellRssHistory.length > 0" :values="shellRssHistory" />
          </div>
          <div class="mp-card-value">{{ shellUpText }}</div>
          <div class="mp-card-sub">在线 / 已观测 · 壳内存 {{ fmtMemory(shellRss) }}</div>
        </div>
        <div class="mp-card">
          <div class="mp-card-head"><span>运行中</span></div>
          <div class="mp-card-value mp-tone-ok">{{ summary.up }}</div>
          <div class="mp-card-sub">进程 / 服务正常</div>
        </div>
        <div class="mp-card">
          <div class="mp-card-head"><span>降级</span></div>
          <div class="mp-card-value mp-tone-warn">{{ summary.degraded }}</div>
          <div class="mp-card-sub">心跳超时 / 探测无应答</div>
        </div>
        <div class="mp-card">
          <div class="mp-card-head"><span>异常</span></div>
          <div class="mp-card-value mp-tone-err">{{ summary.down }}</div>
          <div class="mp-card-sub">进程不在 / 熔断</div>
        </div>
        <div class="mp-card">
          <div class="mp-card-head"><span>未运行</span></div>
          <div class="mp-card-value mp-tone-dim">{{ summary.off }}</div>
          <div class="mp-card-sub">未启用 / 未建连</div>
        </div>
      </section>

      <section class="mp-section">
        <div class="mp-section-head">
          <h2>进程</h2>
          <span class="ui-badge info">{{ processItems.length }}</span>
        </div>
        <div class="mp-table" role="table">
          <div class="mp-tr mp-tr-head" role="row">
            <span>名称</span><span>状态</span><span>PID</span><span>运行时长</span>
            <span>内存</span><span>CPU</span><span>心跳</span><span>操作</span><span></span>
          </div>
          <template v-for="it in processItems" :key="it.id">
            <div
              class="mp-tr mp-tr-body" role="row" tabindex="0"
              :aria-expanded="expanded.includes(it.id)" @click="toggleDetail(it.id)"
              @keydown.enter.prevent="toggleDetail(it.id)" @keydown.space.prevent="toggleDetail(it.id)"
            >
              <span class="mp-name">
                <Icon :name="kindIcon(it.kind)" :size="15" />
                <span class="mp-name-text" :title="it.label">{{ it.label }}</span>
                <span class="ui-badge tag">{{ kindLabel(it.kind) }}</span>
              </span>
              <span><span :class="statusClass(it.status)">{{ STATUS_LABEL[it.status] }}</span></span>
              <span class="mp-mono">{{ it.pid ?? '—' }}</span>
              <span class="mp-mono">{{ fmtUptime(it.uptimeMs) }}</span>
              <span class="mp-mono">{{ fmtMemory(it.memory?.rssMb) }}</span>
              <span class="mp-mono">{{ fmtCpu(it.cpuPercent) }}</span>
              <span class="mp-mono">{{ fmtAge(it.heartbeatAgeMs) }}</span>
              <span class="mp-act" @click.stop>
                <IconAction
                  v-if="canRestartItem(it)"
                  icon="rotate-ccw"
                  :label="'重启 ' + it.label"
                  :disabled="restarting || !rpc"
                  @click="openRestart(it)"
                />
                <span v-else class="mp-act-na" :title="restartDisabledReason(it)">
                  <Icon name="rotate-ccw" :size="14" />
                </span>
              </span>
              <span class="mp-chev"><Icon :name="expanded.includes(it.id) ? 'chevron-up' : 'chevron-down'" :size="14" /></span>
            </div>
            <div v-if="it.error" class="mp-error-row">
              <Icon name="alert-circle" :size="14" /><span>{{ it.error }}</span>
            </div>
            <div v-if="expanded.includes(it.id)" class="mp-detail-row">
              <dl class="mp-detail-grid">
                <template v-for="d in detailEntries(it)" :key="d.key">
                  <dt>{{ d.label }}</dt>
                  <dd :title="d.value">{{ d.value }}</dd>
                </template>
                <template v-if="it.startedAt">
                  <dt>启动时刻</dt><dd>{{ fmtTime(it.startedAt) }}</dd>
                </template>
                <template v-if="it.heartbeatAt">
                  <dt>心跳时刻</dt><dd>{{ fmtTime(it.heartbeatAt) }}</dd>
                </template>
              </dl>
            </div>
          </template>
          <div v-if="!snapshot" class="mp-empty">{{ loading ? '读取中…' : '暂无数据' }}</div>
          <div v-else-if="processItems.length === 0" class="mp-empty">无进程项</div>
        </div>
      </section>

      <section class="mp-section">
        <div class="mp-section-head">
          <h2>挂载服务</h2>
          <span class="ui-badge info">{{ serviceItems.length }}</span>
        </div>
        <div class="mp-table" role="table">
          <div class="mp-tr mp-tr-svc mp-tr-head" role="row">
            <span>名称</span><span>状态</span><span>归属</span><span>详情</span><span></span>
          </div>
          <template v-for="it in serviceItems" :key="it.id">
            <div
              class="mp-tr mp-tr-svc mp-tr-body" role="row" tabindex="0"
              :aria-expanded="expanded.includes(it.id)" @click="toggleDetail(it.id)"
              @keydown.enter.prevent="toggleDetail(it.id)" @keydown.space.prevent="toggleDetail(it.id)"
            >
              <span class="mp-name">
                <Icon name="settings-2" :size="15" />
                <span class="mp-name-text" :title="it.label">{{ it.label }}</span>
              </span>
              <span><span :class="statusClass(it.status)">{{ STATUS_LABEL[it.status] }}</span></span>
              <span class="mp-mono mp-clip" :title="parentLabel(it.parent)">{{ parentLabel(it.parent) }}</span>
              <span class="mp-svc-desc" :title="serviceSummary(it)">{{ serviceSummary(it) }}</span>
              <span class="mp-chev"><Icon :name="expanded.includes(it.id) ? 'chevron-up' : 'chevron-down'" :size="14" /></span>
            </div>
            <div v-if="expanded.includes(it.id)" class="mp-detail-row">
              <dl class="mp-detail-grid">
                <template v-for="d in detailEntries(it)" :key="d.key">
                  <dt>{{ d.label }}</dt>
                  <dd :title="d.value">{{ d.value }}</dd>
                </template>
              </dl>
            </div>
          </template>
          <div v-if="snapshot && serviceItems.length === 0" class="mp-empty">无挂载服务</div>
        </div>
      </section>

      <section class="mp-section">
        <div class="mp-section-head">
          <h2>内部告警</h2>
          <span class="ui-badge info">{{ alertOpenCount }}</span>
          <span class="mp-section-sub">{{ alertOpenSummary }}</span>
        </div>
        <div v-if="alerts && !alertAvailable" class="mp-empty">{{ alerts.error ?? alerts.note ?? '告警行未装载' }}</div>
        <template v-else>
          <div class="mp-alert-sub">{{ alertOriginSummary }}</div>
          <div class="mp-table" role="table">
            <div class="mp-tr mp-tr-alert mp-tr-head" role="row">
              <span>严重度</span><span>类</span><span>归属</span><span>主体</span><span>签名</span>
              <span>出口</span><span>次数</span><span>会话</span><span>最近</span>
            </div>
            <div
              v-for="a in alertOpenItems" :key="a.alert_id" class="mp-tr mp-tr-alert mp-tr-body" role="row"
              :title="a.detail ?? a.alert_id"
            >
              <span><span :class="severityClass(a.severity)">{{ severityLabel(a.severity) }}</span></span>
              <span>{{ alertKindLabel(a.kind) }}</span>
              <span>{{ originLabel(a.origin) }}</span>
              <span class="mp-mono mp-clip" :title="a.subject">{{ a.subject }}</span>
              <span class="mp-mono mp-clip" :title="a.sig ?? ''">{{ a.sig ?? '—' }}</span>
              <span class="mp-mono">{{ alertExitLabel(a.route) }}</span>
              <span class="mp-mono">{{ a.count }}</span>
              <span class="mp-mono">{{ a.convs }}</span>
              <span class="mp-mono">{{ fmtTime(a.last_at) }}</span>
            </div>
            <div v-if="alerts && alertOpenItems.length === 0" class="mp-empty">暂无开卷告警</div>
            <div v-if="!alerts" class="mp-empty">{{ loading ? '读取中…' : '暂无数据' }}</div>
          </div>
          <div v-if="alertDaily.length > 0" class="mp-alert-daily">
            <div class="mp-alert-daily-title">近 7 日报（事件 / 闭卷 · 主要归属 · provider）</div>
            <div v-for="d in alertDaily" :key="d.date" class="mp-alert-day">
              <span class="mp-mono">{{ d.date }}</span>
              <span class="mp-mono">{{ d.events }} / {{ d.resolved }}</span>
              <span class="mp-svc-desc">{{ fmtCounts(d.by_origin, ALERT_ORIGIN_LABEL) }} · {{ fmtCounts(d.by_provider, {}, 3) }}</span>
            </div>
          </div>
        </template>
      </section>

      <section class="mp-section">
        <div class="mp-section-head">
          <h2>最近系统事件</h2>
          <span class="ui-badge info">{{ events.length }}</span>
        </div>
        <div class="mp-events">
          <div v-for="ev in events" :key="ev.seq" class="mp-event-row">
            <span class="mp-mono mp-event-time">{{ fmtTime(ev.ts) }}</span>
            <span>{{ ev.text }}</span>
          </div>
          <div v-if="events.length === 0" class="mp-empty">暂无系统事件</div>
        </div>
      </section>
    </div>

    <Modal :visible="restartTarget !== null" :width="420" @close="closeRestart">
      <ConfirmBody
        v-if="restartTarget"
        :title="restartTitle(restartTarget)"
        :confirm-text="restarting ? '重启中…' : '确认重启'"
        danger
        :busy="restarting"
        @confirm="confirmRestart"
        @cancel="closeRestart"
      >
        <div class="mp-confirm">
          <p><strong>{{ restartTarget.label }}</strong>（PID {{ restartTarget.pid ?? '—' }}）</p>
          <p>{{ restartConfirmText(restartTarget) }}</p>
        </div>
      </ConfirmBody>
    </Modal>
  </div>
</template>

<style scoped>
.mp-view {
  flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0;
  height: 100%; background: var(--bg-base); overflow: hidden;
}
.mp-head {
  display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap;
  padding: var(--space-3) var(--space-4); flex-shrink: 0;
  background: var(--bg-surface); border-bottom: 1px solid var(--line);
}
.mp-head-title { display: flex; align-items: center; gap: var(--space-2); min-width: 0; flex: 1 1 auto; }
.mp-head-icon { display: inline-flex; color: var(--primary); flex-shrink: 0; }
.mp-head-title h1 { margin: 0; font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); white-space: nowrap; }
.mp-head-sub { font-size: var(--fs-xs); color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mp-head-actions { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }
.mp-updated { font-size: var(--fs-xs); color: var(--text-3); font-variant-numeric: tabular-nums; margin-right: var(--space-1); white-space: nowrap; }

.mp-scroll {
  flex: 1; min-height: 0; overflow: auto; padding: var(--space-4);
  display: flex; flex-direction: column; gap: var(--space-4);
}

.mp-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(168px, 1fr)); gap: var(--space-3); }
.mp-card {
  display: flex; flex-direction: column; gap: var(--space-1); min-width: 0;
  background: var(--bg-surface); border: 1px solid var(--line); border-radius: var(--r-md);
  padding: var(--space-3);
}
.mp-card-head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
  font-size: var(--fs-xs); color: var(--text-3); font-weight: 600; letter-spacing: 0.4px;
}
.mp-card-value {
  font-size: var(--fs-xl); font-weight: 600; color: var(--text-1);
  line-height: 1.2; font-variant-numeric: tabular-nums;
}
.mp-card-sub { font-size: var(--fs-xs); color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mp-tone-ok { color: var(--ok-status); }
.mp-tone-warn { color: var(--warn-status); }
.mp-tone-err { color: var(--err-status); }
.mp-tone-dim { color: var(--text-3); }

.mp-section {
  background: var(--bg-surface); border: 1px solid var(--line); border-radius: var(--r-md);
  overflow: hidden; flex-shrink: 0;
}
.mp-section-head {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--line);
}
.mp-section-head h2 { margin: 0; font-size: var(--fs-sm); font-weight: 600; color: var(--text-2); letter-spacing: 0.4px; }

.mp-table { display: flex; flex-direction: column; min-width: 0; overflow-x: auto; }
.mp-tr {
  display: grid; align-items: center; gap: var(--space-2);
  grid-template-columns: minmax(170px, 1.6fr) 76px 66px 88px 90px 64px 64px 34px 22px;
  min-width: 810px; padding: 8px var(--space-3);
  font-size: var(--fs-sm); color: var(--text-1); text-align: left;
  font-family: inherit;
}
.mp-tr-svc { grid-template-columns: minmax(180px, 1.4fr) 78px 130px minmax(140px, 1fr) 22px; min-width: 580px; }
.mp-tr-alert {
  width: 100%; grid-template-columns: 76px minmax(84px, 0.9fr) 54px minmax(110px, 1.3fr) minmax(84px, 1fr) 88px 44px 42px 62px;
  min-width: 760px;
}
.mp-tr-alert.mp-tr-body { cursor: default; }
.mp-section-sub { font-size: var(--fs-xs); color: var(--text-3); margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mp-alert-sub { padding: 6px var(--space-3); font-size: var(--fs-xs); color: var(--text-3); border-bottom: 1px solid var(--line); }
.mp-alert-daily { border-top: 1px solid var(--line); padding: var(--space-2) var(--space-3); display: flex; flex-direction: column; gap: 4px; }
.mp-alert-daily-title { font-size: var(--fs-xs); color: var(--text-3); font-weight: 600; }
.mp-alert-day { display: flex; gap: var(--space-3); align-items: baseline; font-size: var(--fs-xs); color: var(--text-2); }
.mp-tr-head {
  font-size: var(--fs-xs); color: var(--text-3); letter-spacing: 0.3px;
  padding-top: 6px; padding-bottom: 6px; background: var(--bg-inset);
}
.mp-tr-body {
  width: 100%; border: 0; border-bottom: 1px solid var(--line);
  background: transparent; cursor: pointer;
  transition: background var(--dur-fast) var(--ease-out);
}
.mp-tr-body:hover { background: var(--bg-hover); }
.mp-name { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.mp-name > :first-child { color: var(--text-3); flex-shrink: 0; }
.mp-name-text { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-mono {
  font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--text-2);
  font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mp-clip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-status { white-space: nowrap; }
.mp-chev { display: flex; justify-content: center; color: var(--text-3); }
.mp-act { display: flex; align-items: center; justify-content: center; }
.mp-act-na {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; color: var(--text-3); opacity: 0.35; cursor: not-allowed;
}
.mp-svc-desc { font-size: var(--fs-xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.mp-error-row {
  display: flex; align-items: center; gap: var(--space-2);
  padding: 6px var(--space-3) 8px; font-size: var(--fs-xs); color: var(--err);
  background: rgba(var(--err-rgb), 0.08); border-bottom: 1px solid var(--line);
}
.mp-error-row > :first-child { flex-shrink: 0; }
.mp-detail-row { padding: 8px var(--space-3) 12px; border-bottom: 1px solid var(--line); background: var(--bg-inset); }
.mp-detail-row:last-child { border-bottom: 0; }
.mp-detail-grid {
  display: grid; grid-template-columns: minmax(90px, max-content) minmax(0, 1fr);
  gap: 4px var(--space-3); margin: 0; font-size: var(--fs-xs);
}
.mp-detail-grid dt { color: var(--text-3); white-space: nowrap; }
.mp-detail-grid dd {
  margin: 0; color: var(--text-1); font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.mp-events { display: flex; flex-direction: column; }
.mp-event-row {
  display: flex; align-items: baseline; gap: var(--space-3);
  padding: 7px var(--space-3); font-size: var(--fs-sm); color: var(--text-2);
  border-bottom: 1px solid var(--line);
}
.mp-event-row:last-child { border-bottom: 0; }
.mp-event-time { color: var(--text-3); flex-shrink: 0; }

.mp-empty { padding: var(--space-4); text-align: center; color: var(--text-3); font-size: var(--fs-sm); }

.mp-confirm p { margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--text-2); line-height: 1.5; }
.mp-confirm p:last-child { margin-bottom: 0; }
.mp-confirm strong { color: var(--text-1); }
</style>
