<script setup lang="ts">
// ============================================================
// client/SchedulePanel.vue —— 用户日程 aux 选区面板：Outlook 式月历（只读）
//
// 职责分层：
//   · 面板头：标题 + 月份导航（‹ 2026年12月 › / 今天 / 刷新）——工具条形态；
//   · 门禁效果行：此刻 gates 三谓词只画「有效果」的（差旅静默 / 人不可达攒批 /
//     在场窗内），全无 = 一枚 dim 徽章说明门全开——与 timer 门 / notify 攒批同口径
//    （ScheduleView 单源，不自行解释事件）；
//   · 月历格：周一起始 6×7，格内 ≤ 2 枚事项 chip（note 优先、缺则 kind 标签；
//     人不可达 = 琥珀状态档左条，进行中 = 主色 tint 底）+ 「+N」溢出；今天高亮；补位日弱化；
//   · 本月事项清单：kit .ui-row（事项文本 + 状态徽章；副行 = 窗 + 属性）。
// 只读：声明 / 撤销走 schedule 工具（Agent 代劳），空态指路到会话。
// 面板透明（aux 选区惯例——底色归宿主容器）。
// ============================================================
import { computed, ref } from 'vue';
import { Button, FeedbackNotice, IconAction } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import type { ScheduleViewItem, ScheduleView } from 'ac-schedule-core'; // type-only：库引 node:path，值进不了浏览器 bundle（标签走投影 kindLabel）
import { getSchedule } from './scheduleApi.ts';
import { eventsInMonth, eventsOnDay, monthCells, shiftMonth } from './monthGrid.ts';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
/** 格内最多 chip 数（余量折成 +N——格宽有限） */
const CHIPS_PER_CELL = 2;

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;
const now0 = new Date();
const cursor = ref({ year: now0.getFullYear(), month: now0.getMonth() });
const view = ref<ScheduleView | null>(null);
/** 就地反馈（读取失败） */
const notice = ref('');
/** 宿主无 schedule 行（纯机器域 / 未装） */
const unavailable = ref(false);

async function reload(): Promise<void> {
  if (!rpc) return;
  try {
    const r = await getSchedule(rpc);
    unavailable.value = !r.available;
    view.value = r.view ?? null;
    notice.value = '';
  } catch (err) {
    notice.value = `日程读取失败：${(err as Error).message}`;
  }
}
void reload();

const cells = computed(() => monthCells(cursor.value.year, cursor.value.month));
const monthLabel = computed(() => cursor.value.year + '年' + (cursor.value.month + 1) + '月');
const events = computed(() => view.value?.events ?? []);
const byDay = computed(() => {
  const m = new Map<string, ScheduleViewItem[]>();
  for (const c of cells.value) m.set(c.key, eventsOnDay(events.value, c));
  return m;
});
const monthEvents = computed(() => eventsInMonth(events.value, cells.value));

interface GateBadge { tone: 'ok' | 'warn' | 'dim'; text: string }
const gateBadges = computed<GateBadge[]>(() => {
  const g = view.value?.gates;
  if (g === undefined) return [];
  const out: GateBadge[] = [];
  if (g.busy) out.push({ tone: 'warn', text: '差旅静默中（timer busy 门关）' });
  if (!g.reachable) out.push({ tone: 'warn', text: '人不可达（通知攒批到窗后）' });
  if (g.available) out.push({ tone: 'ok', text: '在场窗内（timer available 门开）' });
  return out.length > 0 ? out : [{ tone: 'dim', text: '此刻无日程窗——门全开、通知直发' }];
});

function shift(delta: number): void {
  cursor.value = shiftMonth(cursor.value.year, cursor.value.month, delta);
}
function backToToday(): void {
  const t = new Date();
  cursor.value = { year: t.getFullYear(), month: t.getMonth() };
}
function statusOf(e: ScheduleViewItem): GateBadge {
  if (e.ongoing) return { tone: 'ok', text: '进行中' };
  return { tone: 'dim', text: e.untilMs < (view.value?.now ?? Date.now()) ? '已结束' : '未开始' };
}
const spanOf = (e: ScheduleViewItem): string => (e.from === e.until ? e.from : e.from + ' ~ ' + e.until);
/** chip 文本 = 事项（note；Outlook 式「主题」），缺 note 退回 kind 标签 */
const chipOf = (e: ScheduleViewItem): string => e.note || e.kindLabel;
const attrsOf = (e: ScheduleViewItem): string =>
  e.kindLabel + ' · ' + (e.expectOnline ? '机器开' : '机器关') + ' · ' + (e.expectReachable ? '人可达' : '人不可达');

defineExpose({ reload });
</script>

<template>
  <div class="sch-panel">
    <div class="sch-head">
      <span class="sch-title">日程</span>
      <div class="sch-nav">
        <IconAction icon="chevron-left" label="上个月" @click="shift(-1)" />
        <span class="sch-month">{{ monthLabel }}</span>
        <IconAction icon="chevron-right" label="下个月" @click="shift(1)" />
        <Button variant="ghost" size="sm" @click="backToToday">今天</Button>
        <IconAction icon="refresh-cw" label="刷新" @click="reload" />
      </div>
    </div>
    <div class="sch-body">
      <FeedbackNotice v-if="notice" :text="notice" tone="error" />
      <div v-if="unavailable" class="sch-empty">宿主未装 schedule 行——日程面不可用</div>
      <template v-else>
        <div class="sch-gates">
          <span v-for="b in gateBadges" :key="b.text" class="ui-badge" :class="b.tone" :title="'此刻门禁效果（与 timer 门 / 通知攒批同口径）'">{{ b.text }}</span>
        </div>
        <div class="sch-grid" role="grid" :aria-label="monthLabel">
          <span v-for="w in WEEKDAYS" :key="w" class="sch-wd">{{ w }}</span>
          <div v-for="c in cells" :key="c.key" class="sch-cell" :class="{ 'is-out': !c.inMonth, 'is-today': c.today }" role="gridcell" :title="c.key">
            <span class="sch-day">{{ c.day }}</span>
            <span
              v-for="e in (byDay.get(c.key) ?? []).slice(0, CHIPS_PER_CELL)"
              :key="e.id"
              class="sch-chip"
              :class="{ 'is-away': !e.expectReachable, 'is-ongoing': e.ongoing }"
              :title="e.summary"
            >{{ chipOf(e) }}</span>
            <span v-if="(byDay.get(c.key) ?? []).length > CHIPS_PER_CELL" class="sch-more">+{{ (byDay.get(c.key) ?? []).length - CHIPS_PER_CELL }}</span>
          </div>
        </div>
        <div class="sch-section-title">
          <span class="sch-section-label">本月事项</span>
          <span v-if="monthEvents.length > 0" class="ui-badge info sch-badge">{{ monthEvents.length }}</span>
        </div>
        <div v-if="monthEvents.length === 0" class="sch-empty">本月暂无日程——在会话里说出行程（如「11-27 到 11-30 我在呼市」），Agent 会代为声明</div>
        <div v-for="e in monthEvents" :key="e.id" class="ui-row sch-row" :title="e.summary">
          <div class="sch-row-main">
            <span class="sch-row-text">{{ chipOf(e) }}</span>
            <span class="ui-badge" :class="statusOf(e).tone">{{ statusOf(e).text }}</span>
          </div>
          <div class="sch-row-sub">{{ spanOf(e) }} · {{ attrsOf(e) }}</div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例——面板透明，底色归宿主 aux 容器；标题栏 = 工具条形态） */
.sch-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.sch-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: 10px 14px 6px; flex-shrink: 0; }
.sch-title { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.sch-nav { display: flex; align-items: center; gap: var(--space-1); margin-left: auto; min-width: 0; }
.sch-month { font-size: var(--fs-sm); color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.sch-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-1) var(--space-2) var(--space-3);
  display: flex; flex-direction: column; gap: var(--space-2);
}
/* 门禁效果行：徽章族单源（kit .ui-badge ok/warn/dim） */
.sch-gates { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: 0 6px; }
/* 月历格：7 列等宽；周标题 text-3；格内日号右上、chip 纵排 */
.sch-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.sch-wd { text-align: center; font-size: var(--fs-2xs); color: var(--text-3); padding: 2px 0; user-select: none; }
.sch-cell {
  position: relative; min-height: 52px; padding: 18px 2px 2px;
  border-radius: var(--r-sm); display: flex; flex-direction: column; gap: 2px; overflow: hidden;
}
.sch-cell.is-out { opacity: 0.45; }
.sch-cell.is-today { background: var(--primary-tint); }
.sch-day { position: absolute; top: 2px; right: 4px; font-size: var(--fs-2xs); color: var(--text-2); font-variant-numeric: tabular-nums; }
.is-today .sch-day { color: var(--primary-strong); font-weight: 600; }
.sch-chip {
  font-size: var(--fs-2xs); line-height: 16px; padding: 0 4px; border-radius: var(--r-sm);
  background: var(--bg-inset); color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  border-left: 2px solid transparent;
}
/* 人不可达 = 琥珀状态档左条（通知攒批——文字在 title / 清单副行） */
.sch-chip.is-away { border-left-color: var(--warn-status); }
.sch-chip.is-ongoing { background: var(--primary-tint); color: var(--primary-strong); }
.sch-more { font-size: var(--fs-2xs); color: var(--text-3); padding-left: 4px; }
.sch-section-title { display: flex; align-items: center; gap: var(--space-2); padding: 0 10px; }
.sch-section-label { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.sch-badge { flex-shrink: 0; font-variant-numeric: tabular-nums; }
/* 事项行（kit .ui-row 扁平行——滚动区 4 + 行 10 → 文字与标题栏标签对齐在距边 14） */
.sch-row { display: flex; flex-direction: column; gap: 2px; align-items: stretch; }
.sch-row-main { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.sch-row-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--text-1); }
.sch-row-sub { font-size: var(--fs-xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sch-empty { text-align: center; color: var(--text-3); font-size: var(--fs-sm); padding: 24px 14px; }
</style>
