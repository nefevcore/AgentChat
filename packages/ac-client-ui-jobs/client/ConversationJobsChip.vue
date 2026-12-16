// ============================================================
// client/ConversationJobsChip.vue —— 会话头任务清单入口（单种类）
//（会话区重构自 ac-client-ui-conversation 迁域归位：jobs 域组件住 jobs
//  行，经 conversation:header-widget 席位贡献——数据与组件同域
//  （ctx.jobBoard），conversation 只开席不持域资产。cr-1799 拆分：原单
//  chip 把「后台任务 / 子Agent 调用」两图标并列一格，读作一个控件、且一种
//  任务在场时另一种图标空占位——改为每种任务各自独立 chip（kind 由注册处
//  经 entry.props 注入：jobs-chip order 10 / subagent-chip order 12），按
//  本会话该类任务有无自隐（零占位）。）
//
// 各会话头（ConversationView header-actions）的后台任务 / 子Agent 调用
// 入口：按发起会话键（conversationId）过滤 jobs 域投影（ctx.jobBoard）——
// 本会话 run 里启动的 bash 后台与 subagent 委派（对桶键 / singles sid /
// 群 gid 同词表）。数据与侧边栏运行跟踪面板同源（单一域投影，
// job/started·settled 帧驱动刷新）。弹层形态对齐会话头 Token 仪表
// （token-panel：头部下挂 + 点外关闭）。
// ============================================================

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, toRef } from 'vue';
import { Icon, formatDurationMs } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import {
  jobIsSubagent,
  jobOutputPreview,
  jobStatusLabel,
  jobStatusIcon,
  jobsForConversation,
  splitJobs,
  subagentMeta,
  type WireJob,
} from './index.ts';

/** 清单种类词表（cr-1799）：图标承担种类象形，label 用于 title / 弹层标题 */
const KIND_META = {
  job: { icon: 'terminal', label: '后台任务' },
  subagent: { icon: 'bot', label: '子Agent 调用' },
} as const;
type ChipKind = keyof typeof KIND_META;

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    /** 本会话键（1v1 对桶键 / singles sid / 群 gid；null = 无会话不渲染——pair 无归属会话键即恒隐） */
    conversationId?: string | null;
  };
  /** 清单种类（注册处经 entry.props 注入；缺省后台任务） */
  kind?: ChipKind;
}>();

const isSub = computed(() => props.kind === 'subagent');
const kindMeta = computed(() => KIND_META[props.kind ?? 'job']);

const conversationId = toRef(() => props.data.conversationId);

const jobBoard = useClientContext()?.jobBoard;
const EMPTY_SET = new Set<string>();
onMounted(() => jobBoard?.ensureStarted()); // 域件未装载 → 静默跳过（可摘除性）

const open = ref(false);
/** 运行时长秒针：仅弹层展开期间走表（收起/无任务零定时器） */
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

function toggle() {
  open.value = !open.value;
  if (open.value) {
    now.value = Date.now();
    ticker ??= setInterval(() => {
      now.value = Date.now();
    }, 1000);
    // 点外关闭（弹层自身 @click.stop 拦截——内部点击不触发）
    setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  } else {
    close();
  }
}

function close() {
  open.value = false;
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

/** 会话切换即收起（弹层内数据已随 props 重算，避免旧会话清单残留在屏） */
watch(conversationId, close);
onUnmounted(close);

// ── 本会话清单（按种类收窄 → 拆运行 / 终态；与运行跟踪面板同款纯函数）──
/** 终态展示上限（会话头弹层比侧栏面板更紧凑） */
const SETTLED_CAP = 8;

const scoped = computed(() => jobsForConversation(jobBoard?.jobs.value ?? [], conversationId.value)
  .filter((j) => jobIsSubagent(j) === isSub.value));
const jobsSplit = computed(() => splitJobs(scoped.value));
const running = computed(() => jobsSplit.value.running);
const settledAll = computed(() => jobsSplit.value.settled);
const settled = computed(() => settledAll.value.slice(0, SETTLED_CAP));
const total = computed(() => scoped.value.length);
/** 入口 title / aria-label 单一来源（cr-1792：div role=button 补键盘可达与读屏语义） */
const chipLabel = computed(() => `本会话${kindMeta.value.label}（运行中 ${running.value.length} · 终态 ${settledAll.value.length}）`);
/** 行展示名：子 Agent 用 meta.name（缺省「子任务」），后台任务用意图标签 */
function displayName(j: WireJob): string {
  return isSub.value ? (subagentMeta(j).name ?? '子任务') : j.label;
}

/** 行 tooltip：身份 + 终态/输出预览（与面板同词汇，无名册解析——头部空间紧凑） */
function rowTitle(j: WireJob): string {
  // label = 意图优先的展示标签（bash 后台 description 传入）；meta.command
  // = 原始命令——label 与命令不同（意图形态）时补一行完整命令
  const command = typeof j.meta?.command === 'string' ? j.meta.command : '';
  const head = command && command !== j.label ? `${j.label}\n命令：${command}` : j.label;
  const lines = [head, `${j.id} · ${j.kind}`];
  if (j.status !== 'running' && j.status !== 'stopping') {
    lines.push(`${jobStatusLabel(j.status)}${j.detail ? `：${j.detail}` : ''}`);
    const preview = jobOutputPreview(j);
    if (preview) lines.push(`${jobIsSubagent(j) ? '结果' : '输出'}：${preview}`);
  }
  return lines.join('\n');
}

/** 终止（运行中行的 stop 按钮；killing 态由 store 管理） */
function doKill(id: string) {
  void jobBoard?.kill(id);
}
</script>

<template>
  <div
    v-if="total > 0"
    class="conv-jobs"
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
    <span class="cj-icon"><Icon :name="kindMeta.icon" :size="16" /></span>
    <span v-if="running.length > 0" class="ui-avatar-badge cj-count">{{ running.length }}</span>

    <transition name="fade">
      <div v-if="open" class="cj-panel" @click.stop>
        <div class="cj-head">
          <span class="cj-title">本会话{{ kindMeta.label }}</span>
          <span class="cj-sub">运行 {{ running.length }} · 终态 {{ settledAll.length }}</span>
        </div>

        <div class="cj-section">
          <div v-for="j in running" :key="j.id" class="cj-row" :title="rowTitle(j)">
            <span class="cj-st" :class="'st-' + j.status"><Icon :name="jobStatusIcon(j.status)" :size="12" /></span>
            <span class="cj-label">{{ displayName(j) }}</span>
            <span class="cj-dur">{{ formatDurationMs(now - j.startedAt) }}</span>
            <button class="cj-stop" :disabled="(jobBoard?.killing.value ?? EMPTY_SET).has(j.id)" :title="isSub ? '请求终止（abort 子 Agent）' : '请求终止（settle 为 killed）'" @click.stop="doKill(j.id)">
              <Icon name="stop" :size="9" />
            </button>
          </div>
          <div v-for="j in settled" :key="j.id" class="cj-row" :title="rowTitle(j)">
            <span class="cj-st" :class="'st-' + j.status"><Icon :name="jobStatusIcon(j.status)" :size="12" /></span>
            <span class="cj-label dim">{{ displayName(j) }}</span>
            <span class="cj-status" :class="'st-' + j.status">{{ jobStatusLabel(j.status) }}</span>
          </div>
          <div v-if="settledAll.length > settled.length" class="cj-more">仅显示最近 {{ settled.length }} 条（终态共 {{ settledAll.length }} 条）</div>
        </div>

        <div class="cj-note">仅本会话发起的任务；全局清单（含宿主任务）见侧边栏「运行跟踪」面板。</div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
/* 入口（cr-1792 对齐头部工具条规格：32px 命中盒 / --r-sm / 中性文本档 + hover 亮底） */
.conv-jobs{position:relative;display:flex;align-items:center;justify-content:center;height:var(--ctl-h-md);gap:4px;padding:0 8px;flex-shrink:0;cursor:pointer;color:var(--text-2);border-radius:var(--r-sm);user-select:none;transition:background-color var(--dur-fast),color var(--dur-fast)}
.conv-jobs:hover,.conv-jobs.is-open{background:var(--bg-hover);color:var(--text-1)}
/* 种类身份由象形（terminal / bot）承担——色轴随工具栏中性档（cr-1792） */
.cj-icon{display:flex;align-items:center;justify-content:center;color:inherit}
/* 计数角标配方 = kit badge.css .ui-avatar-badge（cr-157 归一，#ef4444 字面值退役）；
   cj-count 在行内流（非角标定位）——仅需覆盖回静态定位（cr-196 配方已收敛 14px） */
.cj-count{position:static}

/* 弹层（对齐 token-panel：头部下挂 + 右对齐） */
.cj-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:60;width:min(320px,86vw);max-height:min(420px,60vh);overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:var(--bg-base);border:1px solid var(--line-strong);border-radius:var(--r-md);box-shadow:var(--shadow-pop);cursor:default;text-align:left}
.cj-head{display:flex;align-items:center;justify-content:space-between}
.cj-title{font-size:12px;font-weight:600;color:var(--text-1)}
.cj-sub{font-size:11px;color:var(--text-3);font-variant-numeric:tabular-nums}

.cj-section{display:flex;flex-direction:column;gap:2px}

.cj-row{display:flex;align-items:center;gap:6px;min-height:24px;padding:1px 2px;border-radius:var(--r-sm);font-size:12px}
.cj-row:hover{background:var(--bg-hover)}
.cj-st{display:flex;align-items:center;justify-content:center;flex-shrink:0}
.cj-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-1)}
.cj-label.dim{color:var(--text-2)}
.cj-dur{font-size:11px;font-weight:600;color:var(--text-1);font-variant-numeric:tabular-nums;flex-shrink:0}
.cj-status{font-size:11px;font-weight:600;flex-shrink:0}
.cj-more{font-size:11px;color:var(--text-3);padding:0 2px}

/* 状态色（与运行跟踪面板 st-* 同词汇） */
.st-running{color:var(--warn-status)}
.st-stopping{color:var(--text-3)}
.st-completed{color:var(--ok-status)}
.st-failed{color:var(--err-status)}
.st-killed{color:var(--text-3)}

/* 终止按钮（hover 浮现） */
.cj-stop{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border:none;border-radius:var(--r-sm);background:none;color:var(--err);cursor:pointer;flex-shrink:0;opacity:0;transition:opacity var(--transition-fast)}
.cj-row:hover .cj-stop{opacity:1}
.cj-stop:hover:not(:disabled){background:rgba(var(--err-rgb),0.1)}
.cj-stop:disabled{opacity:.4;cursor:wait}

.cj-note{font-size:11px;line-height:1.5;color:var(--text-3);border-top:1px solid var(--line-strong);padding-top:6px}
</style>

