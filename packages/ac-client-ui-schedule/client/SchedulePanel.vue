<script setup lang="ts">
// ============================================================
// client/SchedulePanel.vue —— 用户日程 aux 选区面板（只读）：月历 + 日视图下钻
//
// 职责分层：
//   · 面板头：工具条形态——月视图 = 标题 + 月份导航（‹ 2026年12月 ›）；日视图 =
//     返回月视图 + 日标题（12月28日 周一）+ 前后日导航；两态共有「今天 / 刷新」；
//   · 门禁效果行：此刻 gates 三谓词只画「有效果」的（差旅静默 / 人不可达攒批 /
//     在场窗内），全无 = 一枚 dim 徽章说明门全开——与 timer 门 / notify 攒批同口径
//    （ScheduleView 单源，不自行解释事件）；
//   · 月历格：周一起始 6×7；格内 = 日号 + 黄历短标签（节日 > 节气 > 初一月名 >
//     农历日名，lunar.ts）+ 事项标识点（人不可达 = 琥珀状态档、进行中 = ok 状态档、
//     其余主色；超 3 枚折 +N）——格宽有限不画事项文本，全文在 title / 清单 / 日视图；
//     有事项的格是按钮（点格下钻），空格是静态 div（hover / 按压有反馈但不导航——
//     在月历上随意点不会被带走）；
//   · 日视图：副行（月 · 干支生肖 · 农历 · 今日节日 / 节气）+ 全天段 + 24 小时
//     时间轴（窗按当日交集裁剪落位、重叠分泳道；今天画此刻线）+ 当日事项清单；
//   · 清单：kit .ui-row（事项文本 + 状态徽章；副行 = 窗 + 属性）；月清单行点击 =
//     下钻到该事项起始日。
// 只读：声明 / 撤销走 schedule 工具（Agent 代劳），空态指路到会话。
// 面板透明（aux 选区惯例——底色归宿主容器）。
// ============================================================
import { computed, nextTick, ref } from 'vue';
import { Button, FeedbackNotice, IconAction } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import type { ScheduleViewItem, ScheduleView } from 'ac-schedule-core'; // type-only：库引 node:path，值进不了浏览器 bundle（标签走投影 kindLabel）
import { getSchedule } from './scheduleApi.ts';
import { almanacOf } from './lunar.ts';
import { dayBlocks, dayRangeOf, dayTitleOf, shiftDay, type DayBlock } from './dayGrid.ts';
import { WEEKDAY_NAMES, dayKeyOf, eventsInMonth, eventsOnDay, monthCells, shiftMonth, type DayCell } from './monthGrid.ts';

/** 月视图周标题（周一起始；WEEKDAY_NAMES 按 getDay 序） */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0].map((i) => WEEKDAY_NAMES[i]);
/** 格内最多标识点数（余量折成 +N） */
const DOTS_PER_CELL = 3;
/** 时间轴小时行高（px）——块落位用占当日比例（dayGrid top/height），行高可独立改 */
const HOUR_HEIGHT = 28;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

const ctx = useClientContext();
const rpc = ctx?.rpc ?? null;
const now0 = new Date();
const cursor = ref({ year: now0.getFullYear(), month: now0.getMonth() });
/** 日视图锚点（本地零点 ms）；null = 月视图 */
const dayMs = ref<number | null>(null);
const view = ref<ScheduleView | null>(null);
/** 就地反馈（读取失败） */
const notice = ref('');
/** 宿主无 schedule 行（纯机器域 / 未装） */
const unavailable = ref(false);
/** 客户端钟（今天标记 / 此刻线；reload 时刷新） */
const nowMs = ref(Date.now());
/** 快照钟：事项状态（进行中 / 已结束 / 未开始）与 ongoing 同出 ScheduleView.now，缺省回落客户端钟 */
const refNow = computed(() => view.value?.now ?? nowMs.value);

async function reload(): Promise<void> {
  if (!rpc) return;
  try {
    const r = await getSchedule(rpc);
    unavailable.value = !r.available;
    view.value = r.view ?? null;
    nowMs.value = Date.now();
    notice.value = '';
  } catch (err) {
    notice.value = `日程读取失败：${(err as Error).message}`;
  }
}
void reload();

const cells = computed(() => monthCells(cursor.value.year, cursor.value.month, nowMs.value));
const monthLabel = computed(() => cursor.value.year + '年' + (cursor.value.month + 1) + '月');
const events = computed(() => view.value?.events ?? []);
const byDay = computed(() => {
  const m = new Map<string, ScheduleViewItem[]>();
  for (const c of cells.value) m.set(c.key, eventsOnDay(events.value, c));
  return m;
});
const monthEvents = computed(() => eventsInMonth(events.value, cells.value));

/* ---------- 日视图（下钻） ---------- */
const dayRange = computed(() => (dayMs.value === null ? null : dayRangeOf(dayMs.value)));
const dayTitle = computed(() => (dayMs.value === null ? null : dayTitleOf(dayMs.value)));
const dayAlmanac = computed(() => {
  if (dayMs.value === null) return null;
  const d = new Date(dayMs.value);
  return almanacOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
});
const blocks = computed(() => (dayRange.value === null ? [] : dayBlocks(events.value, dayRange.value)));
const allDayBlocks = computed(() => blocks.value.filter((b) => b.allDay));
const timedBlocks = computed(() => blocks.value.filter((b) => !b.allDay));
const dayEvents = computed(() => (dayRange.value === null ? [] : eventsOnDay(events.value, dayRange.value)));
const todayKey = computed(() => dayKeyOf(nowMs.value));
const dayIsToday = computed(() => dayMs.value !== null && dayKeyOf(dayMs.value) === todayKey.value);
const nowTop = computed(() =>
  dayRange.value === null ? 0 : (nowMs.value - dayRange.value.startMs) / (dayRange.value.endMs + 1 - dayRange.value.startMs),
);

const bodyRef = ref<HTMLElement | null>(null);
const tlRef = ref<HTMLElement | null>(null);

function openDay(ms: number): void {
  dayMs.value = dayRangeOf(ms).startMs;
  const d = new Date(dayMs.value);
  cursor.value = { year: d.getFullYear(), month: d.getMonth() }; // 返回月视图时落在该日所在月
  void nextTick(() => {
    // 首个时间块滚进视口（晚间事项不滚看不到）；时间轴 24 行 = 672px，块位 = 占当日比例 × 行高
    const body = bodyRef.value;
    const tl = tlRef.value;
    const first = timedBlocks.value.at(0);
    if (body === null || tl === null || first === undefined) return;
    // 时间轴在滚动区内的偏移 = 两者对同一 offsetParent 的差；块上方留两行小时刻度做上下文
    const target = tl.offsetTop - body.offsetTop + first.top * HOUR_HEIGHT * 24 - HOUR_HEIGHT * 2;
    if (target > 0) body.scrollTop = target;
  });
}
function closeDay(): void {
  dayMs.value = null;
}
function shiftSel(delta: number): void {
  if (dayMs.value !== null) openDay(shiftDay(dayMs.value, delta));
}
function goToday(): void {
  const t = new Date();
  if (dayMs.value !== null) {
    openDay(t.getTime());
    return;
  }
  cursor.value = { year: t.getFullYear(), month: t.getMonth() };
}
function shift(delta: number): void {
  cursor.value = shiftMonth(cursor.value.year, cursor.value.month, delta);
}

/** 有事项的格才可下钻（空格静态） */
const hasEvents = (c: DayCell): boolean => (byDay.value.get(c.key) ?? []).length > 0;

/** 格提示：日键 · 农历（节日 / 节气）· 事项摘要（格内不画文本，全文在此） */
function cellTitle(c: DayCell): string {
  const a = c.almanac;
  const head = c.key + (a === null ? '' : ' · ' + a.lunar + (a.festival !== undefined ? ' ' + a.festival : '') + (a.term !== undefined ? ' ' + a.term : ''));
  const list = byDay.value.get(c.key) ?? [];
  return list.length === 0 ? head + ' · 无日程' : head + ' · ' + list.length + ' 项日程：' + list.map((e) => e.summary).join(' / ');
}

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

function statusOf(e: ScheduleViewItem): GateBadge {
  if (e.ongoing) return { tone: 'ok', text: '进行中' };
  return { tone: 'dim', text: e.untilMs < refNow.value ? '已结束' : '未开始' };
}
const spanOf = (e: ScheduleViewItem): string => (e.from === e.until ? e.from : e.from + ' ~ ' + e.until);
/** 事项文本（note；Outlook 式「主题」），缺 note 退回 kind 标签 */
const chipOf = (e: ScheduleViewItem): string => e.note || e.kindLabel;
const attrsOf = (e: ScheduleViewItem): string =>
  e.kindLabel + ' · ' + (e.expectOnline ? '机器开' : '机器关') + ' · ' + (e.expectReachable ? '人可达' : '人不可达');
/** 标识点色：人不可达（琥珀状态档）> 进行中（ok 状态档）> 主色 */
const dotClass = (e: ScheduleViewItem): Record<string, boolean> => ({ 'is-away': !e.expectReachable, 'is-ongoing': e.ongoing && e.expectReachable });
/** 时间块态：人不可达左条 / 进行中强调 / 已结束弱化 */
const blockClass = (b: DayBlock): Record<string, boolean> => ({
  'is-away': !b.event.expectReachable,
  'is-ongoing': b.event.ongoing,
  'is-past': !b.event.ongoing && b.event.untilMs < refNow.value,
});
/** 时间轴块落位（占当日比例 → 百分比；最小高度保证短窗可读） */
function blockStyle(b: DayBlock): Record<string, string> {
  const w = 100 / b.lanes;
  return {
    top: b.top * 100 + '%',
    height: 'max(' + b.height * 100 + '%, 20px)',
    left: 'calc(' + b.lane * w + '% + 2px)',
    width: 'calc(' + w + '% - 4px)',
  };
}
const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};
/** 块内时间：裁到日末的窗标 24:00（它延续到次日） */
function timeOf(b: DayBlock): string {
  if (b.allDay) return '全天';
  const end = dayRange.value !== null && b.untilMs >= dayRange.value.endMs ? '24:00' : hhmm(b.untilMs);
  return hhmm(b.fromMs) + '–' + end;
}

defineExpose({ reload });
</script>

<template>
  <div class="sch-panel">
    <div class="sch-head">
      <template v-if="dayMs === null">
        <span class="sch-title">日程</span>
        <div class="sch-nav">
          <IconAction icon="chevron-left" label="上个月" @click="shift(-1)" />
          <span class="sch-month">{{ monthLabel }}</span>
          <IconAction icon="chevron-right" label="下个月" @click="shift(1)" />
        </div>
      </template>
      <template v-else>
        <IconAction icon="arrow-left" label="返回月视图" @click="closeDay" />
        <span class="sch-day-title">{{ dayTitle?.date }}<span class="sch-day-wk">{{ dayTitle?.weekday }}</span></span>
        <div class="sch-nav">
          <IconAction icon="chevron-left" label="前一天" @click="shiftSel(-1)" />
          <IconAction icon="chevron-right" label="后一天" @click="shiftSel(1)" />
        </div>
      </template>
      <div class="sch-nav sch-nav-tail">
        <Button variant="ghost" size="sm" @click="goToday">今天</Button>
        <IconAction icon="refresh-cw" label="刷新" @click="reload" />
      </div>
    </div>
    <div ref="bodyRef" class="sch-body">
      <FeedbackNotice v-if="notice" :text="notice" tone="error" />
      <div v-if="unavailable" class="sch-empty">宿主未装 schedule 行——日程面不可用</div>
      <template v-else>
        <div class="sch-gates">
          <span v-for="b in gateBadges" :key="b.text" class="ui-badge" :class="b.tone" :title="'此刻门禁效果（与 timer 门 / 通知攒批同口径）'">{{ b.text }}</span>
        </div>

        <!-- 月视图 -->
        <template v-if="dayMs === null">
          <div class="sch-grid" role="grid" :aria-label="monthLabel">
            <span v-for="w in WEEKDAYS" :key="w" class="sch-wd">{{ w }}</span>
            <div
              v-for="c in cells"
              :key="c.key"
              class="sch-cell"
              :class="{ 'is-out': !c.inMonth, 'is-today': c.today }"
              role="gridcell"
              :title="cellTitle(c)"
            >
              <!-- 只有有事项的格是按钮（可下钻）；空格是静态 div——有 hover / 按压反馈，但在月历上随意点不触发导航 -->
              <component
                :is="hasEvents(c) ? 'button' : 'div'"
                class="sch-cell-btn"
                :class="{ 'is-static': !hasEvents(c) }"
                v-bind="hasEvents(c) ? { type: 'button', 'aria-label': cellTitle(c) } : {}"
                v-on="hasEvents(c) ? { click: () => openDay(c.startMs) } : {}"
              >
                <span class="sch-cell-top">
                  <span class="sch-day">{{ c.day }}</span>
                  <span class="sch-dots">
                    <i v-for="e in (byDay.get(c.key) ?? []).slice(0, DOTS_PER_CELL)" :key="e.id" class="sch-dot" :class="dotClass(e)" />
                    <span v-if="(byDay.get(c.key) ?? []).length > DOTS_PER_CELL" class="sch-more">+{{ (byDay.get(c.key) ?? []).length - DOTS_PER_CELL }}</span>
                  </span>
                </span>
                <span v-if="c.almanac !== null" class="sch-lunar" :class="'is-' + c.almanac.kind">{{ c.almanac.label }}</span>
              </component>
            </div>
          </div>
          <div class="sch-section-title">
            <span class="sch-section-label">本月事项</span>
            <span v-if="monthEvents.length > 0" class="ui-badge info sch-badge">{{ monthEvents.length }}</span>
          </div>
          <div v-if="monthEvents.length === 0" class="sch-empty">本月暂无日程——在会话里说出行程（如「11-27 到 11-30 我在呼市」），Agent 会代为声明</div>
          <button v-for="e in monthEvents" :key="e.id" type="button" class="ui-row sch-row" :title="e.summary + '（点击看当日）'" @click="openDay(e.fromMs)">
            <div class="sch-row-main">
              <span class="sch-row-text">{{ chipOf(e) }}</span>
              <span class="ui-badge" :class="statusOf(e).tone">{{ statusOf(e).text }}</span>
            </div>
            <div class="sch-row-sub">{{ spanOf(e) }} · {{ attrsOf(e) }}</div>
          </button>
        </template>

        <!-- 日视图（下钻） -->
        <template v-else>
          <div v-if="dayAlmanac !== null" class="sch-day-sub">
            <span>{{ monthLabel }}</span>
            <span>{{ dayAlmanac.yearName }}</span>
            <span>{{ dayAlmanac.lunar }}</span>
            <span
              v-if="dayAlmanac.festival ?? dayAlmanac.term"
              class="sch-day-feat"
              :class="dayAlmanac.festival !== undefined ? 'is-festival' : 'is-term'"
            >{{ dayAlmanac.festival ?? dayAlmanac.term }}</span>
          </div>
          <div v-if="allDayBlocks.length > 0" class="sch-allday">
            <span class="sch-tl-label">全天</span>
            <div v-for="b in allDayBlocks" :key="b.event.id" class="sch-block is-allday" :class="blockClass(b)" :title="b.event.summary">{{ chipOf(b.event) }}</div>
          </div>
          <div ref="tlRef" class="sch-tl" :style="{ '--hour-h': HOUR_HEIGHT + 'px' }">
            <div class="sch-tl-gutter">
              <span v-for="h in HOURS" :key="h" class="sch-tl-hour">{{ String(h).padStart(2, '0') }}</span>
            </div>
            <div class="sch-tl-body">
              <span v-for="h in HOURS" :key="h" class="sch-tl-line" :style="{ top: (h / 24 * 100) + '%' }" />
              <div
                v-for="b in timedBlocks"
                :key="b.event.id"
                class="sch-block is-timed"
                :class="blockClass(b)"
                :style="blockStyle(b)"
                :title="b.event.summary"
              >
                <span class="sch-block-text">{{ chipOf(b.event) }}</span>
                <span class="sch-block-time">{{ timeOf(b) }}</span>
              </div>
              <div v-if="dayIsToday" class="sch-now" :style="{ top: (nowTop * 100) + '%' }" :title="'此刻 ' + hhmm(nowMs)"><i /></div>
            </div>
          </div>
          <div class="sch-section-title">
            <span class="sch-section-label">当日事项</span>
            <span v-if="dayEvents.length > 0" class="ui-badge info sch-badge">{{ dayEvents.length }}</span>
          </div>
          <div v-if="dayEvents.length === 0" class="sch-empty">当日暂无日程——在会话里说出行程，Agent 会代为声明</div>
          <div v-for="e in dayEvents" :key="e.id" class="ui-row sch-row" :title="e.summary">
            <div class="sch-row-main">
              <span class="sch-row-text">{{ chipOf(e) }}</span>
              <span class="ui-badge" :class="statusOf(e).tone">{{ statusOf(e).text }}</span>
            </div>
            <div class="sch-row-sub">{{ spanOf(e) }} · {{ attrsOf(e) }}</div>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架（aux 选区惯例——面板透明，底色归宿主 aux 容器；标题栏 = 工具条形态） */
.sch-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.sch-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: 10px 14px 6px; flex-shrink: 0; }
.sch-title { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.sch-day-title { min-width: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-1); white-space: nowrap; }
.sch-day-wk { margin-left: var(--space-1); font-size: var(--fs-sm); font-weight: 400; color: var(--text-3); }
.sch-nav { display: flex; align-items: center; gap: var(--space-1); margin-left: auto; min-width: 0; }
.sch-month { font-size: var(--fs-sm); color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.sch-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-1) var(--space-2) var(--space-3);
  display: flex; flex-direction: column; gap: var(--space-2);
}
/* 门禁效果行：徽章族单源（kit .ui-badge ok/warn/dim） */
.sch-gates { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: 0 6px; }
/* 月历格：7 列等宽；有事项的格 = 下钻按钮（顶行日号 + 标识点，次行黄历标签），空格静态 */
.sch-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.sch-wd { text-align: center; font-size: var(--fs-2xs); color: var(--text-3); padding: 2px 0; user-select: none; }
.sch-cell { position: relative; border-radius: var(--r-sm); overflow: hidden; }
.sch-cell.is-out { opacity: 0.45; }
.sch-cell.is-today { background: var(--primary-tint); }
.sch-cell-btn {
  display: flex; flex-direction: column; gap: 3px; width: 100%; min-height: 50px; padding: 5px 5px 6px;
  border: 0; border-radius: var(--r-sm); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
}
/* 全部格都有按压反馈（hover 亮底 / 按压 = 选中角色底 / 指针手型）；空格只是不导航 */
.sch-cell-btn:hover { background: var(--bg-hover); }
.sch-cell-btn:active { background: var(--role-selected-bg); }
/* 顶行 = 日号（左）+ 标识点（右）；次行 = 黄历标签（独占整行宽——三字节节日名也放得下） */
.sch-cell-top { display: flex; align-items: center; justify-content: space-between; gap: 3px; min-width: 0; min-height: 14px; }
.sch-day { flex-shrink: 0; font-size: var(--fs-sm); color: var(--text-2); font-variant-numeric: tabular-nums; }
.is-today .sch-day { color: var(--primary-strong); font-weight: 600; }
/* 黄历标签：节日 = 主色强调、节气 = ok 墨色档、农历日名 = text-3 */
.sch-lunar { display: block; min-width: 0; min-height: 12px; font-size: var(--fs-2xs); line-height: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sch-lunar.is-festival { color: var(--primary-strong); font-weight: 600; }
.sch-lunar.is-term { color: var(--ok); }
.sch-dots { display: flex; align-items: center; gap: 3px; min-height: 10px; }
.sch-dot { width: 6px; height: 6px; border-radius: var(--r-full); background: var(--primary); }
.sch-dot.is-away { background: var(--warn-status); }
.sch-dot.is-ongoing { background: var(--ok-status); }
.sch-more { font-size: var(--fs-2xs); color: var(--text-3); }
/* 日视图 */
.sch-day-sub { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: 0 10px; font-size: var(--fs-xs); color: var(--text-3); }
.sch-day-feat.is-festival { color: var(--primary-strong); font-weight: 600; }
.sch-day-feat.is-term { color: var(--ok); }
.sch-allday { display: flex; align-items: center; gap: var(--space-2); padding: 0 10px; }
.sch-tl-label { flex-shrink: 0; width: 28px; padding-right: 6px; text-align: right; font-size: var(--fs-2xs); color: var(--text-3); user-select: none; }
/* 时间块：主色 tint 底；人不可达 = 琥珀状态档左条；进行中 = 主色 light 强调；已结束 = 凹嵌底弱化 */
.sch-block {
  min-width: 0; overflow: hidden; font-size: var(--fs-xs); line-height: 1.3;
  border-radius: var(--r-sm); background: var(--primary-tint); color: var(--primary-strong); border-left: 2px solid transparent;
}
.sch-block.is-away { border-left-color: var(--warn-status); }
.sch-block.is-ongoing { background: var(--primary-light); font-weight: 600; }
.sch-block.is-past { background: var(--bg-inset); color: var(--text-3); }
.sch-block.is-allday { flex: 1; padding: 3px 8px; white-space: nowrap; text-overflow: ellipsis; }
.sch-tl { display: flex; padding: 0 10px; }
.sch-tl-gutter { display: flex; flex-direction: column; flex-shrink: 0; width: 34px; }
.sch-tl-hour {
  height: var(--hour-h); line-height: var(--hour-h); padding-right: 6px; text-align: right;
  font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; user-select: none;
}
.sch-tl-body { position: relative; flex: 1; min-width: 0; height: calc(24 * var(--hour-h)); }
.sch-tl-line { position: absolute; left: 0; right: 0; border-top: 1px solid var(--line); pointer-events: none; }
.sch-block.is-timed { position: absolute; z-index: 1; padding: 2px 6px; }
.sch-block-text { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sch-block-time { display: block; font-size: var(--fs-2xs); color: var(--text-3); }
.sch-now { position: absolute; left: 0; right: 0; z-index: 2; border-top: 1px solid var(--primary); pointer-events: none; }
.sch-now i { position: absolute; left: -3px; top: -3px; width: 6px; height: 6px; border-radius: var(--r-full); background: var(--primary); }
.sch-section-title { display: flex; align-items: center; gap: var(--space-2); padding: 0 10px; }
.sch-section-label { flex-shrink: 0; font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; color: var(--text-3); user-select: none; }
.sch-badge { flex-shrink: 0; font-variant-numeric: tabular-nums; }
/* 事项行（kit .ui-row 扁平行——滚动区 4 + 行 10 → 文字与标题栏标签对齐在距边 14）；月清单行是按钮（点击下钻） */
.sch-row { display: flex; flex-direction: column; gap: 2px; align-items: stretch; }
button.sch-row { width: 100%; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.sch-row-main { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.sch-row-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--text-1); }
.sch-row-sub { font-size: var(--fs-xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sch-empty { text-align: center; color: var(--text-3); font-size: var(--fs-sm); padding: 24px 14px; }
</style>
