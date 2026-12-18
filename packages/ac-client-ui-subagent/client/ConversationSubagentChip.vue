// ============================================================
// client/ConversationSubagentChip.vue —— 会话头子Agent 调用入口（cr-1846）
//
// 承 cr-1799 拆出的 subagent-chip：当时归 jobs 行、按 jobBoard 的
// kind=subagent 过滤——但 cr-752 起子 Agent 清单主源已换 subagents/list，
// jobBoard 里再无 subagent 条目，chip 恒不渲染。本件归 subagent 行（谁的
// 数据谁供 chip），数据源 = ctx.subagentBoard 会话域清单（forConversation：
// 服务端按发起会话键过滤，不受全局限额截断；subagents/updated 帧驱动刷新）。
//
// 计数角标 = 本会话子 Agent 总数（运行 + 终态，cr-1845 口径）；红底只陈述
// 「有任务在跑」，全部收束退中性凹嵌档。弹层形态对齐会话头任务 chip
// （token-panel：头部下挂 + 点外关闭）。
// ============================================================

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, toRef, watch, type Ref } from 'vue';

import { Icon, StatusDot, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { subStatusLabel } from 'ac-client-ui-jobs/client';
import type { SubBoardEntry } from './board.ts';

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    /** 本会话键（1v1 对桶键 / singles sid / 群 gid；null = 无会话不渲染） */
    conversationId?: string | null;
  };
}>();

const conversationId = toRef(() => props.data.conversationId ?? null);
const ui = useUiStore();

const board = useClientContext()?.subagentBoard;
const EMPTY_SET = new Set<string>();
onMounted(() => board?.ensureStarted()); // 域件未装载 → 静默跳过（可摘除性）

// ── 会话域清单（键就位 / 切换即换 ref；旧键 release——投影表随在场会话数有界）──
// scoped 须是 shallowRef：computed 读它的 .value 才有响应式依赖——此前是普通变量，
// watch 赋值发生在 computed 首次求值之后时 computed 永远缓存 []（chip 间歇性不渲染。
// cr-1857 真机复现：slotRender 首帧 owner data 为空、下一帧才带 conversationId——键到达
// 时 computed 早已缓存 []；board 里会话域 ref 已就位 2 行、chip 仍 v-if 自隐）。
// 包一层对象：shallowRef 对 Ref 类型入参会自动解包，嵌套 Ref 的类型被拍扁
const scoped = shallowRef<{ inner: Ref<SubBoardEntry[] | null> | null }>({ inner: null });
watch(conversationId, (cur, prev) => {
  if (prev) board?.releaseConversation(prev);
  scoped.value = { inner: cur ? (board?.forConversation(cur) ?? null) : null };
}, { immediate: true });
onUnmounted(() => { if (conversationId.value) board?.releaseConversation(conversationId.value); });

const open = ref(false);
/** 根元素（触发器 + 面板同根——点外关闭的「自身区域」判定用） */
const rootRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside——与 ConversationJobsChip 同款）
useClickOutside(open, close, (t) => !!rootRef.value?.contains(t));

function toggle(): void {
  open.value = !open.value;
  if (!open.value) close();
}
function close(): void {
  open.value = false;
}
/** 会话切换即收起（弹层内数据已随 scoped 重算，避免旧会话清单残留在屏） */
watch(conversationId, close);

// ── 本会话清单（拆运行 / 终态——与运行跟踪面板同款判据）──
/** 终态展示上限（会话头弹层比侧栏面板更紧凑） */
const SETTLED_CAP = 8;
const subs = computed(() => scoped.value.inner?.value ?? []);

const running = computed(() => subs.value.filter((s) => s.displayStatus === 'running' && !s.deleted));
const settledAll = computed(() => subs.value
  .filter((s) => s.displayStatus !== 'running' || s.deleted)
  .sort((a, b) => b.updatedAt - a.updatedAt));
const settled = computed(() => settledAll.value.slice(0, SETTLED_CAP));
const total = computed(() => subs.value.length);
/** 角标读数（cr-1857「活跃数优先」，与 ConversationJobsChip 同口径）：有运行中子 Agent
 *  显活跃数，无活跃显总数；色调同判据：有活跃红底 / 无活跃中性档 */
const badgeCount = computed(() => (running.value.length > 0 ? running.value.length : total.value));
/** 入口 title / aria-label 单一来源（cr-1792：div role=button 补键盘可达与读屏语义） */
const chipLabel = computed(() => `本会话子Agent 调用（运行中 ${running.value.length} · 终态 ${settledAll.value.length}）`);

/** 行展示名：子 Agent 名 → 任务摘要（截短）→ 兜底词 */
function displayName(s: SubBoardEntry): string {
  const name = (s.name ?? '').trim();
  if (name) return name;
  return s.task ? s.task.slice(0, 40) : (s.kind === 'task' ? '任务会话' : '子 Agent');
}
/** 行 tooltip：名称/父 + 任务 + 状态（与运行跟踪面板 subTitle 同词汇） */
function rowTitle(s: SubBoardEntry): string {
  return [
    `${s.name ?? '子 Agent'} · 父 ${s.parentId ?? '?'}`,
    `任务：${s.task || '（无任务摘要）'}`,
    `${subStatusLabel(s.deleted ? 'deleted' : s.displayStatus)} · 已跑 ${s.runs} 轮`,
    '点击查看会话',
  ].join('\n');
}
/** 徽章词汇（墓碑优先；余同 displayStatus） */
function badgeWord(s: SubBoardEntry): string {
  return s.deleted ? 'deleted' : s.displayStatus;
}
/** 状态点档（StatusDot 词汇）：timeout 归 err 档（失败类终态） */
function dotStatus(word: string): 'running' | 'ok' | 'err' | 'offline' {
  return word === 'running' ? 'running' : word === 'done' ? 'ok' : word === 'error' || word === 'timeout' ? 'err' : 'offline';
}
/** 停止子 Agent 当前推理（subagents/stop RPC；实体保留可续聊） */
function doStop(id: string): void {
  void board?.stop(id);
}
/** 行点击 → 主区子 Agent 会话只读视角（运行跟踪面板同入口） */
function openView(s: SubBoardEntry): void {
  ui.openSubagentView(s.subId, s.name, s.parentId);
}
</script>

<template>
  <div
    v-if="total > 0"
    ref="rootRef"
    class="conv-subs"
    :class="{ 'is-open': open }"
    role="button"
    tabindex="0"
    :title="chipLabel"
    :aria-label="chipLabel"
    :aria-expanded="open"
    @click.stop="toggle"
    @keydown.enter.prevent="toggle"
    @keydown.space.prevent="toggle"
  >
    <span class="cs-icon"><Icon name="bot" :size="16" /></span>
    <span class="ui-avatar-badge cs-count" :class="{ 'is-idle': running.length === 0 }">{{ badgeCount }}</span>


    <transition name="fade">
      <div v-if="open" class="cs-panel" @click.stop>
        <div class="cs-head">
          <span class="cs-title">本会话子Agent 调用</span>
          <span class="cs-sub">运行 {{ running.length }} · 终态 {{ settledAll.length }}</span>
        </div>

        <div class="cs-section">
          <div v-for="s in running" :key="s.subId" class="cs-row" :title="rowTitle(s)" @click="openView(s)">
            <StatusDot status="running" :size="8" />
            <span class="cs-label">{{ displayName(s) }}</span>
            <span class="cs-dur">运行中</span>
            <button class="cs-stop" :disabled="(board?.stopping.value ?? EMPTY_SET).has(s.subId)" :title="s.kind === 'task' ? '请求终止（中断服务方 run）' : '请求终止（abort 子 Agent）'" @click.stop="doStop(s.subId)">
              <Icon name="stop" :size="9" />
            </button>
          </div>
          <div v-for="s in settled" :key="s.subId" class="cs-row" :title="rowTitle(s)" @click="openView(s)">
            <StatusDot :status="dotStatus(badgeWord(s))" :size="8" />
            <span class="cs-label dim">{{ displayName(s) }}</span>
            <span class="cs-status" :class="'st-' + badgeWord(s)">{{ subStatusLabel(badgeWord(s)) }}</span>
          </div>
          <div v-if="settledAll.length > settled.length" class="cs-more">仅显示最近 {{ settled.length }} 条（终态共 {{ settledAll.length }} 条）</div>
        </div>

        <div class="cs-note">仅本会话发起的子 Agent；全局清单（含跨会话与宿主直调）见侧边栏「运行跟踪」面板。</div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
/* 入口（cr-1792 对齐头部工具条规格：32px 命中盒 / --r-sm / 中性文本档 + hover 亮底；
   与 ConversationJobsChip 同配方） */
.conv-subs{position:relative;display:flex;align-items:center;justify-content:center;height:var(--ctl-h-md);gap:4px;padding:0 8px;flex-shrink:0;cursor:pointer;color:var(--text-2);border-radius:var(--r-sm);user-select:none;transition:background-color var(--dur-fast),color var(--dur-fast)}
.conv-subs:hover,.conv-subs.is-open{background:var(--bg-hover);color:var(--text-1)}
.cs-icon{display:flex;align-items:center;justify-content:center;color:inherit}
/* 计数角标配方 = kit badge.css .ui-avatar-badge；cs-count 在行内流——覆盖回静态定位。
   全部收束退中性凹嵌档（cr-1845 口径：红底只陈述「有任务在跑」） */
.cs-count{position:static}
.cs-count.is-idle{background:var(--bg-inset);color:var(--text-2)}

/* 弹层（对齐 token-panel：头部下挂 + 右对齐） */
.cs-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:60;width:min(320px,86vw);max-height:min(420px,60vh);overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:var(--bg-base);border:1px solid var(--line-strong);border-radius:var(--r-md);box-shadow:var(--shadow-pop);cursor:default;text-align:left}
.cs-head{display:flex;align-items:center;justify-content:space-between}
.cs-title{font-size:12px;font-weight:600;color:var(--text-1)}
.cs-sub{font-size:11px;color:var(--text-3);font-variant-numeric:tabular-nums}

.cs-section{display:flex;flex-direction:column;gap:2px}
.cs-row{display:flex;align-items:center;gap:6px;min-height:24px;padding:1px 2px;border-radius:var(--r-sm);font-size:12px;cursor:pointer}
.cs-row:hover{background:var(--bg-hover)}
.cs-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-1)}
.cs-label.dim{color:var(--text-2)}
/* 「运行中」时长位 = 状态小字 → 墨色档（cr-1850；原 warn-status 状态档在亮色底 3.16） */
.cs-dur{font-size:11px;font-weight:600;color:var(--warn);font-variant-numeric:tabular-nums;flex-shrink:0}
.cs-status{font-size:11px;font-weight:600;flex-shrink:0}
.cs-more{font-size:11px;color:var(--text-3);padding:0 2px}

/* 状态小字色（与运行跟踪面板 st-* 同词汇；cr-1850 取墨色档——本 chip 无
   状态图标位，行首 bot 象形随工具栏中性档 cr-1792） */
.cs-status.st-running,.cs-status.st-timeout{color:var(--warn)}
.cs-status.st-done{color:var(--ok)}
.cs-status.st-error{color:var(--err)}
.cs-status.st-stopped,.cs-status.st-idle,.cs-status.st-deleted{color:var(--text-3)}

/* 终止按钮（hover 浮现） */
.cs-stop{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border:none;border-radius:var(--r-sm);background:none;color:var(--err);cursor:pointer;flex-shrink:0;opacity:0;transition:opacity var(--transition-fast)}
.cs-row:hover .cs-stop{opacity:1}
.cs-stop:hover:not(:disabled){background:rgba(var(--err-rgb),0.1)}
.cs-stop:disabled{opacity:.4;cursor:wait}

.cs-note{font-size:11px;line-height:1.5;color:var(--text-3);border-top:1px solid var(--line-strong);padding-top:6px}
</style>
