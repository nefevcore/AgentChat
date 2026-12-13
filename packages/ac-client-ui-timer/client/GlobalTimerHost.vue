<script setup lang="ts">
// ============================================================
// client/GlobalTimerHost.vue —— 全局定时任务段（2026-09-13 重设计；
// cr-1735 行式归一；cr-1736 数据面根修）
//
// 原形态：自带「定时任务」大标题头 + 段内描述 + 添加按钮（settings
// 节时代遗产）。重设计：头部整体撤去——aux 聚合面板（TimersPanel）里
// 段头/添加按钮由面板侧统一渲染。
// cr-1735：行结构归 TimerRow（与 Agent 定时器同一件——主行 = 任务名 +
//「系统」徽章，副行 = 触发摘要 · 目标，行尾 = 编辑 / 删除图标动作）；编辑
// 弹窗改 kit FieldGroup flat 标准表单。
// cr-1736：数据面走宿主 timers 行（timerApi 的 getGlobalTimers /
// saveGlobalTimers——不带 agentId 即全局 owner，保存即校验 / 落盘 / 重排）。
// 此前借 settings 的共享配置状态：那套状态随 store 退役后本组件拿到的是
// 无人装载的空壳——读不到既有任务、保存只改内存不落盘。编辑面只动三个
// 字段（时刻 / 类型 / 目标），条目的其余字段（启停 / 标签 / 门 / 终结 /
// 其余触发器 / 投递落点）原样保留——此前把整表压成简化形状写回，v3 专属
// 字段在编辑一次后即丢。
// 随之退役的三项空头承诺（仓内无实现）：占位符 {{now}} / {{time}} / {{date}}、
// 内置任务删除保护（v3 条目无内置标记，仓内也无产出它的地方）、「提示内容
// 留空用默认报时文本」（宿主校验要求唤醒文本非空）。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import type { TimerEntry } from 'ac-timer-core';
import { Button, FeedbackNotice, FieldGroup, FieldRow, IconAction, Input, Modal, Select, Textarea } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { timerMeta, timerTitle, triggerText } from './timerSummary.ts';
import { getGlobalTimers, newTimerId, saveGlobalTimers } from './timerApi.ts';
import TimerRow from './TimerRow.vue';

/** 机制任务（宿主直调机制，不走 LLM）——键 = 条目 action.task；text = 机制标识串（与迁移落盘形态一致） */
const MECH = {
  'archive-all': { label: '全局归档', desc: '批量归档所有活跃 1:1 会话（不走 LLM）', text: '__archive_all__' },
  'backup-all': { label: '数据备份', desc: '自动打包备份全部数据（不走 LLM）', text: '__backup_all__' },
} as const;
type MechKey = keyof typeof MECH;
type TaskType = 'custom' | MechKey;

const TASK_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'custom', label: '自定义报时' },
  ...Object.entries(MECH).map(([value, m]) => ({ value, label: `${m.label}（系统）` })),
];

const rpc = useClientContext()?.rpc ?? null;

/** 全局条目（v3 原样——编辑只动时刻 / 类型 / 目标，其余字段随条目保留） */
const entries = ref<TimerEntry[]>([]);
const saving = ref(false);
/** 段内就地反馈（读取 / 删除失败）；弹窗内的保存在弹窗里报 */
const notice = ref('');

const gTaskEditing = ref(false);
const gTaskEditIdx = ref<number | null>(null);
const gTaskError = ref('');
// ── 草稿 ──
const draftTime = ref('');
const draftType = ref<TaskType>('custom');
const draftHint = ref('');
const draftTargetsText = ref('');

async function load(): Promise<void> {
  if (!rpc) return;
  try {
    entries.value = (await getGlobalTimers(rpc)).entries;
    notice.value = '';
  } catch (err) {
    notice.value = `全局任务读取失败：${(err as Error).message}`;
  }
}
onMounted(() => void load());

// ── 行呈现 ──
/** 行主行：机制任务取机制标签，其余 = 标签（缺省回落唤醒文本） */
function rowTitle(e: TimerEntry): string {
  return e.action.task !== undefined ? MECH[e.action.task].label : timerTitle(e);
}
/** 行副行 = 触发摘要 · 门 · 终结 · 目标（target 缺席 = 全部 Agent） */
function rowMeta(e: TimerEntry): string {
  const targets = (e.action.target ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return `${timerMeta(e, { withoutText: true })} · ${targets.length > 0 ? '→ ' + targets.join(', ') : '→ 全部'}`;
}
/** 行悬停提示 = 机制说明 / 完整唤醒文本（副行单行省略——悬停读全文） */
function rowHint(e: TimerEntry): string {
  return e.action.task !== undefined ? MECH[e.action.task].desc : e.action.text;
}

// ── 编辑 ──
/** 正在编辑的条目（undefined = 新建） */
const editing = computed(() => (gTaskEditIdx.value === null ? undefined : entries.value.at(gTaskEditIdx.value)));
/** 条目的可编辑时刻：首触发器是「每天」才有——其余触发词汇不在本表单内 */
function dailyTimeOf(e: TimerEntry): string | undefined {
  const first = e.when[0];
  return first.kind === 'daily' ? first.at : undefined;
}
const timeEditable = computed(() => editing.value === undefined || dailyTimeOf(editing.value) !== undefined);
/** 非每日触发条目的触发摘要（时间行收成说明位时呈现） */
const lockedTriggerText = computed(() => (editing.value !== undefined && !timeEditable.value ? triggerText(editing.value.when[0]) : ''));
/** 选中类型的机制说明（自定义 = 无） */
const mechDesc = computed(() => (draftType.value === 'custom' ? '' : MECH[draftType.value].desc));

/** 面板段头「添加」按钮经模板 ref 调用 */
function startAddTask(): void {
  if (!rpc || saving.value) return;
  gTaskEditIdx.value = null;
  draftTime.value = ''; draftType.value = 'custom'; draftHint.value = ''; draftTargetsText.value = '';
  gTaskError.value = '';
  gTaskEditing.value = true;
}

function startEditTask(idx: number): void {
  const e = entries.value.at(idx);
  if (e === undefined || saving.value) return;
  gTaskEditIdx.value = idx;
  draftType.value = e.action.task ?? 'custom';
  draftTime.value = dailyTimeOf(e) ?? '';
  draftHint.value = e.action.task === undefined ? e.action.text : '';
  draftTargetsText.value = (e.action.target ?? '').split(',').filter(Boolean).join('\n');
  gTaskError.value = '';
  gTaskEditing.value = true;
}

/** 整表写回宿主（校验 / 落盘 / 重排归 timers 行）；返回错误文案，null = 成功 */
async function persist(next: TimerEntry[]): Promise<string | null> {
  if (!rpc) return '定时任务面不可用（client runtime 缺席）';
  saving.value = true;
  try {
    await saveGlobalTimers(next, rpc);
    entries.value = next;
    return null;
  } catch (err) {
    return (err as Error).message || String(err);
  } finally {
    saving.value = false;
  }
}

async function saveTask(): Promise<void> {
  if (saving.value) return; // 在途守卫：保存钮忙态下的重复触发不并发写
  const time = draftTime.value.trim();
  if (timeEditable.value && !/^\d{2}:\d{2}$/.test(time)) { gTaskError.value = '时间格式需为 HH:mm（如 08:30）'; return; }
  const mech = draftType.value === 'custom' ? undefined : draftType.value;
  const text = mech !== undefined ? MECH[mech].text : draftHint.value.trim();
  if (text === '') { gTaskError.value = '提示内容不能为空（到点投给目标 Agent 的消息）'; return; }
  const targets = draftTargetsText.value.split(/[\n,，]/).map((s) => s.trim()).filter(Boolean);
  const base = editing.value;
  const when = base?.when ?? [{ kind: 'daily' as const, at: time }];
  // 只动首触发器的时刻（新建即每日；编辑时仅当首触发器是每日）；其余触发器 /
  // 门 / 终结 / 启停 / 标签与投递落点随条目保留；类型与目标由表单决定
  const nextWhen = base === undefined || when[0].kind === 'daily'
    ? [{ kind: 'daily' as const, at: time }, ...when.slice(1)]
    : when;

  const prev = base?.action;
  const action: TimerEntry['action'] = {
    text,
    ...(prev?.conversationId !== undefined ? { conversationId: prev.conversationId } : {}),
    ...(prev?.to !== undefined ? { to: prev.to } : {}),
    ...(prev?.channel !== undefined ? { channel: prev.channel } : {}),
    ...(mech !== undefined ? { task: mech } : {}),
    ...(targets.length > 0 ? { target: targets.join(',') } : {}),
  };
  const entry: TimerEntry = {
    ...(base ?? { id: newTimerId('g'), enabled: true }),
    when: nextWhen,
    action,
  };
  const next = [...entries.value];
  if (gTaskEditIdx.value === null) next.push(entry);
  else next[gTaskEditIdx.value] = entry;
  gTaskError.value = '';
  const err = await persist(next);
  if (err !== null) { gTaskError.value = `保存失败：${err}`; return; }
  gTaskEditing.value = false;
}

async function removeTask(idx: number): Promise<void> {
  if (saving.value) return;
  const err = await persist(entries.value.filter((_, i) => i !== idx));
  if (err !== null) notice.value = `删除失败：${err}`;
}

defineExpose({ startAddTask, reload: load });
</script>

<template>
  <div class="g-timer">
    <FeedbackNotice v-if="notice" class="g-timer-notice" :text="notice" tone="error" />
    <!-- 全局任务行（TimerRow）：主行 = 任务名 +「系统」徽章；副行 = 触发摘要 · 目标。
         hint = 机制说明 / 完整唤醒文本（副行单行省略——悬停读全文） -->
    <div v-if="entries.length > 0" class="timer-list">
      <TimerRow
        v-for="(e, i) in entries"
        :key="e.id"
        :title="rowTitle(e)"
        :meta="rowMeta(e)"
        :badge="!e.enabled ? '已停用' : (e.action.task !== undefined ? '系统' : '')"
        :badge-tone="e.enabled ? 'info' : 'dim'"
        :paused="!e.enabled"
        :hint="rowHint(e)"
      >
        <IconAction icon="pencil" :label="`编辑「${rowTitle(e)}」`" :disabled="saving" @click="startEditTask(i)" />
        <IconAction class="timer-del" icon="trash" :label="`删除「${rowTitle(e)}」`" :disabled="saving" @click="removeTask(i)" />
      </TimerRow>
    </div>
    <!-- 读取失败时不出空态（错误不被「暂无」掩盖——反馈条已在上方） -->
    <div v-else-if="!notice" class="timer-empty">暂无全局任务</div>
  </div>

  <!-- 编辑弹窗（kit Modal + FieldGroup flat——面板自身已成框，组不自框，cr-1725） -->
  <Modal :visible="gTaskEditing" :title="gTaskEditIdx !== null ? '编辑全局任务' : '新建全局任务'" :width="520" :z-index="1200" @close="gTaskEditing = false">
    <div class="g-timer-form">
      <FieldGroup flat>
        <FieldRow v-if="timeEditable" label="时间" description="每天的此刻触发，格式 HH:mm">
          <Input v-model="draftTime" placeholder="08:30" />
        </FieldRow>
        <!-- 非每日触发（每周 / 间隔 / 源——经 Agent 的 timer 工具编排）：收成说明位，不出控件 -->
        <FieldRow v-else label="时间" :description="`触发为「${lockedTriggerText}」——非每日触发不在本表单的词汇内，此处不可编辑`" />
        <FieldRow label="任务类型" description="系统任务为纯机制操作（不走 LLM）；自定义任务为报时提醒">
          <Select v-model="draftType" :options="TASK_TYPE_OPTIONS" />
        </FieldRow>
        <FieldRow v-if="draftType === 'custom'" label="提示内容" description="到点投给目标 Agent 的消息——写明要它做什么">
          <Textarea v-model="draftHint" :rows="3" placeholder="如：早上好，请汇总今日待办并列出需要我确认的事项" />
        </FieldRow>
        <FieldRow v-else label="机制说明" :description="mechDesc" />
        <FieldRow label="目标 Agent" description="每行一个 Agent ID；留空 = 全部 Agent">
          <Textarea v-model="draftTargetsText" :rows="3" placeholder="agent_chat_dev&#10;news" />
        </FieldRow>
      </FieldGroup>
      <div v-if="gTaskError" class="g-timer-error">{{ gTaskError }}</div>
    </div>
    <template #footer>
      <Button variant="ghost" :disabled="saving" @click="gTaskEditing = false">取消</Button>
      <Button variant="primary" :loading="saving" @click="saveTask">保存</Button>
    </template>
  </Modal>
</template>

<style scoped>
.g-timer { display: flex; flex-direction: column; gap: var(--space-2); }

/* 弹窗表单：kit Modal 的 body 无内边距（各弹窗自给——同新建 Agent 弹窗的 20） */
.g-timer-form { padding: var(--space-5); display: flex; flex-direction: column; gap: var(--space-4); }
/* 就地反馈条位（本体归 kit FeedbackNotice）：错误文案可长——解除 chip 的单行省略 */
.g-timer-notice { align-self: stretch; max-width: 100%; white-space: normal; }
.g-timer-notice :deep(.feedback-text) { white-space: normal; overflow: visible; }
.g-timer-error { color: var(--err); font-size: var(--fs-sm); }
</style>
