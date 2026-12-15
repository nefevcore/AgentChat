<script setup lang="ts">
// ============================================================
// TimerPane.vue —— Agent 定时任务清单（cr-1164 v3 换轨；cr-1734 行式归一；
// cr-1735 行结构抽 TimerRow——与全局任务共用）
//
// 脚本编辑器退役：条目 = 声明式触发词汇（when/gates/until/missed/
// action）。行 = TimerRow（kit .ui-row 扁平行上的两行式条目——设置域条目
// 清单的统一行语言，同「模型管理」连接清单；条目行不是字段行，不装
// FieldGroup）：主行 = 名称（标签，缺省回落唤醒文本）+ 停用徽章；副行 =
// 触发摘要（timerSummary 纯函数）；行尾 = 启停开关 + 编辑 / 删除图标动作。
// 弹窗 = kit FieldGroup
// flat 标准表单（触发词汇分栏：kind once/daily/weekly/every + 门 + 终结 +
// 停机策略）。hideHeader=true 供 Agent 设置分区与 aux 聚合面板复用（段头
// 由宿主出）。多触发器条目编辑首格（其余保留——Agent 经 LLM 面编排复合
// 条目）。
// ============================================================
import { ref } from 'vue';
import type { TimerEntry, WhenTrigger } from 'ac-timer-core';
import { Button, Checkbox, FieldGroup, FieldRow, IconAction, Input, Modal, Select, Textarea } from '@agentchat/webui-kit';
import { timerMeta, timerTitle } from './timerSummary.ts';
import { newTimerId } from './timerApi.ts';
import TimerRow from './TimerRow.vue';

const props = withDefaults(defineProps<{ entries: TimerEntry[]; saving?: boolean; hideHeader?: boolean }>(), { hideHeader: false });
const emit = defineEmits<{ (e: 'update:entries', v: TimerEntry[]): void; (e: 'save'): void }>();

const editing = ref<TimerEntry | null>(null);
const timerError = ref('');
/** 纯源条目（无时间触发器）：表单不含触发分栏——保存保留原 when（不静默注入时间触发器） */
const sourceOnly = ref(false);

// ── 表单草稿（触发器首格 + 门 + 终结 + 停机策略） ──
const kind = ref<'once' | 'daily' | 'weekly' | 'every'>('daily');
const atDate = ref(''); // once：datetime-local
const atTime = ref('09:00'); // daily/weekly/every 锚
const dow = ref('1');
const iv = ref('30m');
const baseKind = ref<'wall' | 'after-last' | 'anchor'>('wall');
const jitter = ref('');
const gateWorkday = ref(false);
const gateHoliday = ref(false);
const hoursOn = ref(false);
const hoursFrom = ref('08:00');
const hoursTo = ref('22:00');
const untilKind = ref<'none' | 'count' | 'date'>('none');
const untilCount = ref(1);
const untilDate = ref('');
const missed = ref<'' | 'skip' | 'catchup-once' | 'catchup-all'>('');
const actionText = ref('');

const KIND_OPTIONS = [
  { value: 'once', label: '单次' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'every', label: '间隔' },
];
const DOW_OPTIONS = [
  { value: '0', label: '周日' }, { value: '1', label: '周一' }, { value: '2', label: '周二' },
  { value: '3', label: '周三' }, { value: '4', label: '周四' }, { value: '5', label: '周五' },
  { value: '6', label: '周六' },
];
const BASE_OPTIONS = [
  { value: 'wall', label: '墙钟网格（对齐整点/半点）' },
  { value: 'anchor', label: '显式锚时刻' },
  { value: 'after-last', label: '链式（上次投递起算）' },
];
const UNTIL_OPTIONS = [
  { value: 'none', label: '不终结' },
  { value: 'count', label: '满 N 次' },
  { value: 'date', label: '至日期' },
];
const MISSED_OPTIONS = [
  { value: '', label: '停机策略（缺省）' },
  { value: 'skip', label: '错过跳过' },
  { value: 'catchup-once', label: '错过补投一次' },
  { value: 'catchup-all', label: '错过逐格补跑' },
];

function loadDraft(t: WhenTrigger | undefined) {
  if (t === undefined) { kind.value = 'daily'; atDate.value = ''; atTime.value = '09:00'; dow.value = '1'; iv.value = '30m'; baseKind.value = 'wall'; jitter.value = ''; return; }
  switch (t.kind) {
    case 'once': {
      kind.value = 'once';
      const d = new Date(t.at);
      atDate.value = isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      break;
    }
    case 'daily': kind.value = 'daily'; atTime.value = t.at; break;
    case 'weekly': kind.value = 'weekly'; dow.value = String(t.dow); atTime.value = t.at; break;
    case 'every':
      kind.value = 'every'; iv.value = t.iv; jitter.value = t.jitter ?? '';
      if (t.base === undefined || t.base === 'wall') baseKind.value = 'wall';
      else if (t.base === 'after-last') baseKind.value = 'after-last';
      else baseKind.value = 'anchor', atTime.value = typeof t.base === 'object' ? t.base.at : atTime.value;
      break;
    case 'source': kind.value = 'daily'; break; // 源触发不在表单词汇（Agent 经 LLM 面编排）——回落 daily 不落盘覆盖（保存时保留原 when）
  }
}

/** 新建入口（缺省模板：每天 09:00） */
function addTimer() {
  editing.value = {
    id: newTimerId('t'), enabled: true,
    label: '',
    when: [{ kind: 'daily', at: '09:00' }],
    action: { text: '' },
  };
  loadDraft(editing.value.when[0]);
  sourceOnly.value = false;
  gateWorkday.value = false; gateHoliday.value = false; hoursOn.value = false;
  untilKind.value = 'none'; missed.value = ''; actionText.value = '';
  timerError.value = '';
}

function editTimer(entry: TimerEntry) {
  editing.value = { ...entry, action: { ...entry.action } };
  const first = entry.when.find((w) => w.kind !== 'source');
  sourceOnly.value = first === undefined;
  loadDraft(first);
  gateWorkday.value = entry.gates?.some((g) => g.kind === 'workday') ?? false;
  gateHoliday.value = entry.gates?.some((g) => g.kind === 'holiday') ?? false;
  const hours = entry.gates?.find((g) => g.kind === 'hours');
  hoursOn.value = hours !== undefined;
  if (hours !== undefined) { hoursFrom.value = hours.from; hoursTo.value = hours.to; }
  if (entry.until === undefined) untilKind.value = 'none';
  else if ('count' in entry.until) { untilKind.value = 'count'; untilCount.value = entry.until.count; }
  else { untilKind.value = 'date'; untilDate.value = entry.until.date.slice(0, 10); }
  missed.value = entry.missed ?? '';
  actionText.value = entry.action.text;
  timerError.value = '';
}

function removeTimer(id: string) {
  emit('update:entries', props.entries.filter(e => e.id !== id));
}

function toggleTimer(id: string, on: boolean) {
  emit('update:entries', props.entries.map(t => t.id === id ? { ...t, enabled: on } : t));
}

function buildTrigger(): WhenTrigger | string {
  switch (kind.value) {
    case 'once':
      if (!atDate.value) return '单次触发需要时刻';
      return { kind: 'once', at: new Date(atDate.value).toISOString() };
    case 'daily':
      if (!/^\d{1,2}:\d{2}$/.test(atTime.value)) return '每天触发需要 HH:mm 时刻';
      return { kind: 'daily', at: atTime.value.padStart(5, '0') };
    case 'weekly':
      if (!/^\d{1,2}:\d{2}$/.test(atTime.value)) return '每周触发需要 HH:mm 时刻';
      return { kind: 'weekly', dow: Number(dow.value), at: atTime.value.padStart(5, '0') };
    case 'every': {
      if (!/^\d+(\.\d+)?(ms|s|m|h|d)$/.test(iv.value.trim())) return "间隔需为 '30m' / '2h30m' / '7d' 形态";
      if (jitter.value.trim() && !/^\d+(\.\d+)?(ms|s|m|h|d)$/.test(jitter.value.trim())) return '抖动需为间隔串形态';
      if (jitter.value.trim() && baseKind.value === 'after-last') return '抖动不与链式组合（会越漂越远）';
      const base = baseKind.value === 'wall' ? undefined
        : baseKind.value === 'after-last' ? 'after-last' as const
        : { at: atTime.value.padStart(5, '0') };
      return { kind: 'every', iv: iv.value.trim(), ...(base !== undefined ? { base } : {}), ...(jitter.value.trim() ? { jitter: jitter.value.trim() } : {}) };
    }
  }
}

function saveTimer() {
  if (!editing.value) return;
  if (!actionText.value.trim()) { timerError.value = '唤醒文本不能为空（时间到投给 Agent 的消息）'; return; }
  const trigger = sourceOnly.value ? null : buildTrigger();
  if (trigger !== null && typeof trigger === 'string') { timerError.value = trigger; return; }
  if (untilKind.value === 'count' && (!Number.isInteger(untilCount.value) || untilCount.value < 1)) { timerError.value = '终结次数须为正整数'; return; }
  if (untilKind.value === 'date' && !untilDate.value) { timerError.value = '终结日期不能为空'; return; }
  const gates: TimerEntry['gates'] = [
    ...(gateWorkday.value ? [{ kind: 'workday' } as const] : []),
    ...(gateHoliday.value ? [{ kind: 'holiday' } as const] : []),
    ...(hoursOn.value ? [{ kind: 'hours', from: hoursFrom.value.padStart(5, '0'), to: hoursTo.value.padStart(5, '0') } as const] : []),
  ];
  const until = untilKind.value === 'none' ? undefined
    : untilKind.value === 'count' ? { count: untilCount.value } as const
    : { date: untilDate.value } as const;
  // 源触发器保留在 when 尾部（表单只编辑首个时间触发器）；纯源条目原样保留 when
  const sourceTriggers = editing.value.when.filter((w): w is Extract<WhenTrigger, { kind: 'source' }> => w.kind === 'source');
  const next: TimerEntry = {
    ...editing.value,
    when: trigger === null ? editing.value.when : [trigger, ...sourceTriggers],
    ...(gates.length > 0 ? { gates } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(missed.value !== '' ? { missed: missed.value } : {}),
    action: { ...editing.value.action, text: actionText.value.trim() },
  };
  const idx = props.entries.findIndex(t => t.id === next.id);
  const list = [...props.entries];
  if (idx >= 0) list[idx] = next;
  else list.push(next);
  emit('update:entries', list);
  editing.value = null;
  timerError.value = '';
}

/** 分区头「添加」按钮经模板 ref 调用（hideHeader 复用态的入口） */
defineExpose({ addTimer });
</script>

<template>
  <div class="timer-pane">
    <div v-if="!hideHeader" class="timer-head">
      <div>
        <div class="timer-title">定时任务</div>
        <div class="timer-desc">声明式触发词汇（到点唤醒 Agent），无脚本</div>
      </div>
      <div class="timer-head-actions">
        <Button v-if="entries.length > 0" variant="primary" size="sm" :disabled="saving" @click="emit('save')">{{ saving ? '保存中...' : '保存定时配置' }}</Button>
        <Button variant="ghost" size="sm" icon="plus" @click="addTimer()">添加</Button>
      </div>
    </div>

    <!-- 条目行（TimerRow）：名称 + 摘要两行，行尾启停 / 编辑 / 删除。
         hint = 完整唤醒文本（副行单行省略——悬停读全文） -->
    <div v-if="entries.length > 0" class="timer-list">
      <TimerRow
        v-for="entry in entries"
        :key="entry.id"
        :title="timerTitle(entry)"
        :meta="timerMeta(entry)"
        :badge="entry.enabled ? '' : '已停用'"
        :paused="!entry.enabled"
        :hint="entry.action.text"
      >
        <label class="ui-switch">
          <input
            type="checkbox"
            :checked="entry.enabled"
            :aria-label="`${timerTitle(entry)}：${entry.enabled ? '停用' : '启用'}`"
            @change="toggleTimer(entry.id, ($event.target as HTMLInputElement).checked)"
          >
          <span class="ui-switch-track"><span class="ui-switch-dot"></span></span>
        </label>
        <IconAction icon="pencil" :label="`编辑「${timerTitle(entry)}」`" @click="editTimer(entry)" />
        <IconAction class="timer-del" icon="trash" :label="`删除「${timerTitle(entry)}」`" @click="removeTimer(entry.id)" />
      </TimerRow>
    </div>
    <div v-else class="timer-empty">暂无定时任务，点右上角「添加」创建</div>

    <!-- 编辑弹窗：触发词汇分栏表单（FieldGroup flat——弹窗面板自身已是成框面，
         组不自框，cr-1725） -->
    <Modal :visible="editing !== null" :title="(entries.find(t => t.id === editing?.id) ? '编辑' : '新增') + '定时任务'" :width="560" :z-index="1200" @close="editing = null; timerError = ''">
      <div v-if="editing" class="timer-form">
        <FieldGroup flat>
          <FieldRow label="标签" description="可选——清单里显示的名字；留空则显示唤醒文本">
            <Input v-model="editing.label" placeholder="如：晨间简报" />
          </FieldRow>
          <!-- 源触发条目：触发不在表单词汇内（Agent 经 timer 工具编排）——收成单行提示
               （说明位），不出控件（同 cr-1719「行未装备」的收法） -->
          <FieldRow v-if="sourceOnly" label="触发" description="源触发——由外部状态变化唤醒，经 Agent 的 timer 工具编排；此处不可编辑" />
          <FieldRow v-else label="触发" description="到点唤醒 Agent。间隔可按墙钟网格 / 显式锚 / 链式（上次投递起算）排布，可加抖动">
            <div class="timer-grid">
              <Select v-model="kind" :options="KIND_OPTIONS" />
              <Input v-if="kind === 'once'" v-model="atDate" type="datetime-local" aria-label="触发时刻" />
              <Select v-if="kind === 'weekly'" v-model="dow" :options="DOW_OPTIONS" />
              <Input v-if="kind === 'daily' || kind === 'weekly'" v-model="atTime" aria-label="时刻" placeholder="09:00" />
              <template v-if="kind === 'every'">
                <Input v-model="iv" aria-label="间隔" placeholder="30m" />
                <Select v-model="baseKind" :options="BASE_OPTIONS" />
                <!-- 锚时刻紧跟基准下拉（基准 = 显式锚时才出现） -->
                <Input v-if="baseKind === 'anchor'" v-model="atTime" aria-label="锚时刻" placeholder="09:00" />
                <Input v-if="baseKind !== 'after-last'" v-model="jitter" class="timer-input-wide" aria-label="抖动" placeholder="抖动（可选，如 5m）" />
              </template>
            </div>
          </FieldRow>
          <FieldRow label="时间门" description="AND——门不命中的刻度直接跳过；时段支持跨午夜（起晚于止）">
            <div class="timer-gates">
              <Checkbox v-model="gateWorkday">工作日</Checkbox>
              <Checkbox v-model="gateHoliday">节假日</Checkbox>
              <Checkbox v-model="hoursOn">时段</Checkbox>
              <template v-if="hoursOn">
                <Input v-model="hoursFrom" aria-label="时段起" placeholder="08:00" />
                <span class="timer-sep">→</span>
                <Input v-model="hoursTo" aria-label="时段止" placeholder="22:00" />
              </template>
            </div>
          </FieldRow>
          <FieldRow label="终结与停机策略" description="终结：到期后不再触发；停机策略：错过的触发点如何处置">
            <div class="timer-grid">
              <Select v-model="untilKind" :options="UNTIL_OPTIONS" />
              <Input v-if="untilKind === 'count'" v-model.number="untilCount" aria-label="终结次数" type="number" min="1" />
              <Input v-else-if="untilKind === 'date'" v-model="untilDate" aria-label="终结日期" type="date" />
              <Select v-model="missed" :options="MISSED_OPTIONS" />
            </div>
          </FieldRow>
          <FieldRow label="唤醒文本" description="时间到投给 Agent 的消息——唤醒只是「时间到」，值不值得做、做什么由 Agent 判定">
            <Textarea v-model="actionText" :rows="3" placeholder="晨间简报时间到，请汇总昨日动态" />
          </FieldRow>
        </FieldGroup>
        <div v-if="timerError" class="timer-error">{{ timerError }}</div>
      </div>
      <template #footer>
        <Button variant="ghost" @click="editing = null; timerError = ''">取消</Button>
        <Button variant="primary" @click="saveTimer">确认</Button>
      </template>
    </Modal>
  </div>
</template>

<script lang="ts">
export default { name: 'TimerPane' };
</script>

<style scoped>
.timer-pane { display: flex; flex-direction: column; gap: var(--space-2); }

/* 自带头部（hideHeader=false——宿主未出段头时用；标题 / 说明取 Agent 设置
   分区头与尾注的字号档） */
.timer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
.timer-title { font-size: var(--fs-lg); font-weight: 600; line-height: var(--lh-tight); color: var(--text-1); }
.timer-desc { margin-top: 2px; font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-3); }
.timer-head-actions { display: flex; align-items: center; gap: var(--space-2); flex-shrink: 0; }

/* 条目行 / 清单容器 / 空态的样式归 TimerRow（cr-1735：行结构单源）；行内边距
   横向由宿主经 --timer-row-px 声明语境（Agent 设置分区 16 / 侧栏面板 10） */

/* 弹窗表单：kit Modal 的 body 无内边距（各弹窗自给——同新建 Agent 弹窗的 20） */
.timer-form { padding: var(--space-5); display: flex; flex-direction: column; gap: var(--space-4); }
.timer-error { color: var(--err); font-size: var(--fs-sm); }

/* 触发 / 终结控件格：kit Select 与 Input 缺省通栏——并排格子里各取所需宽度
   （放不下自动折行）。下拉宽随文案、下限 96px（与同行 Input 同档）：首格类型下拉
   四档文案皆 ≤ 3 字（≤ 81px）落在下限内——切换选项仍不跳；长文案（基准 / 停机
   策略）按内容伸展、max-width 收敛。cr-1758 2026-12-15：原首格定宽 120 致 2 字文案
   留 52px 死空间——下拉「间隙大」的根因在此；触发器箭头（固定 22px）评估后保留
   （cr-181 去填充底后箭头是 Select 与 Input 唯一视觉区分） */
.timer-grid { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.timer-grid :deep(.ui-sel) { flex: 0 0 auto; width: auto; min-width: 96px; max-width: 100%; }
.timer-grid :deep(.ui-input) { flex: 0 0 96px; }
.timer-grid :deep(input[type='datetime-local']) { flex-basis: 190px; }
.timer-grid .timer-input-wide { flex-basis: 190px; }
/* 时间门：勾选项 + 时段起止 */
.timer-gates { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.timer-gates :deep(.ui-input) { flex: 0 0 84px; }
.timer-sep { color: var(--text-3); }
</style>
