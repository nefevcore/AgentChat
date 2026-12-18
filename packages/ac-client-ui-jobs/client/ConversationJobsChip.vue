// ============================================================
// client/ConversationJobsChip.vue —— 会话头后台任务清单入口
//（会话区重构自 ac-client-ui-conversation 迁域归位：jobs 域组件住 jobs
//  行，经 conversation:header-widget 席位贡献——数据与组件同域
//  （ctx.jobBoard），conversation 只开席不持域资产。cr-1799 曾按 kind 拆出
//  子Agent 调用 chip 共用本组件——cr-1846 换源 subagentBoard 后迁回
//  subagent 行，本组件回归单种类，按本会话任务有无自隐〔零占位〕。）
//
// 各会话头（ConversationView header-actions）的后台任务入口：按发起会话键
// （conversationId）过滤 jobs 域投影（ctx.jobBoard）——本会话 run 里启动的
// bash / pwsh 后台（对桶键 / singles sid / 群 gid 同词表）。数据与侧边栏运行
// 跟踪面板同源（单一域投影，job/started·settled 帧驱动刷新）。弹层形态对齐
// 会话头 Token 仪表（token-panel：头部下挂 + 点外关闭）。
// 计数角标（cr-1845）：回显本会话任务总数（运行 + 终态）——此前只在有运行中
// 任务时出现且只数活动数，任务全部收束后入口计数归空；现随 chip 在场恒显，
// 红底只陈述「有任务在跑」，无运行任务时退中性凹嵌档。
// ============================================================

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, toRef } from 'vue';
import { Icon, formatDurationMs, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import {
  jobOutputPreview,
  jobStatusLabel,
  jobStatusIcon,
  jobsForConversation,
  splitJobs,
  type WireJob,
} from './index.ts';

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    /** 本会话键（1v1 对桶键 / singles sid / 群 gid；null = 无会话不渲染——pair 无归属会话键即恒隐） */
    conversationId?: string | null;
  };
}>();

const conversationId = toRef(() => props.data.conversationId);

const jobBoard = useClientContext()?.jobBoard;
const EMPTY_SET = new Set<string>();
onMounted(() => jobBoard?.ensureStarted()); // 域件未装载 → 静默跳过（可摘除性）

const open = ref(false);
/** 运行时长秒针：仅弹层展开期间走表（收起/无任务零定时器） */
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
/** 根元素（触发器 + 面板同根——点外关闭的「自身区域」判定用） */
const rootRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside——此前手写 document 冒泡监听，
// 触发器 @click.stop 挡住别的弹层的关闭信号，两弹层重叠）
useClickOutside(open, close, (t) => !!rootRef.value?.contains(t));

function toggle() {
  open.value = !open.value;
  if (open.value) {
    now.value = Date.now();
    ticker ??= setInterval(() => {
      now.value = Date.now();
    }, 1000);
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

// ── 本会话清单（拆运行 / 终态；与运行跟踪面板同款纯函数）──
/** 终态展示上限（会话头弹层比侧栏面板更紧凑） */
const SETTLED_CAP = 8;

const scoped = computed(() => jobsForConversation(jobBoard?.jobs.value ?? [], conversationId.value));
const jobsSplit = computed(() => splitJobs(scoped.value));
const running = computed(() => jobsSplit.value.running);
const settledAll = computed(() => jobsSplit.value.settled);
const settled = computed(() => settledAll.value.slice(0, SETTLED_CAP));
const total = computed(() => scoped.value.length);
/** 角标读数（cr-1857「活跃数优先」）：有运行中任务显活跃数——此刻用户关心「几个在跑」，
 *  总数在 title / 弹层头；无活跃显总数（在场性回显）。色调同判据：有活跃红底 / 无活跃中性档 */
const badgeCount = computed(() => (running.value.length > 0 ? running.value.length : total.value));
/** 入口 title / aria-label 单一来源（cr-1792：div role=button 补键盘可达与读屏语义） */
const chipLabel = computed(() => `本会话后台任务（运行中 ${running.value.length} · 终态 ${settledAll.value.length}）`);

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
    if (preview) lines.push(`输出：${preview}`);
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
    ref="rootRef"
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
    <span class="cj-icon"><Icon name="terminal" :size="16" /></span>
    <span class="ui-avatar-badge cj-count" :class="{ 'is-idle': running.length === 0 }">{{ badgeCount }}</span>

    <transition name="fade">
      <div v-if="open" class="cj-panel" @click.stop>
        <div class="cj-head">
          <span class="cj-title">本会话后台任务</span>
          <span class="cj-sub">运行 {{ running.length }} · 终态 {{ settledAll.length }}</span>
        </div>

        <div class="cj-section">
          <div v-for="j in running" :key="j.id" class="cj-row" :title="rowTitle(j)">
            <span class="cj-st" :class="'st-' + j.status"><Icon :name="jobStatusIcon(j.status)" :size="12" /></span>
            <span class="cj-label">{{ j.label }}</span>
            <span class="cj-dur">{{ formatDurationMs(now - j.startedAt) }}</span>
            <button class="cj-stop" :disabled="(jobBoard?.killing.value ?? EMPTY_SET).has(j.id)" title="请求终止（settle 为 killed）" @click.stop="doKill(j.id)">

              <Icon name="stop" :size="9" />
            </button>
          </div>
          <div v-for="j in settled" :key="j.id" class="cj-row" :title="rowTitle(j)">
            <span class="cj-st" :class="'st-' + j.status"><Icon :name="jobStatusIcon(j.status)" :size="12" /></span>
            <span class="cj-label dim">{{ j.label }}</span>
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
/* 全部收束（cr-1845）：计数回显总数不随终态消失，只换色调——红底留给「有任务
   在跑」，无运行任务退中性凹嵌档（bg-inset 底 + text-2 字，形状不变） */
.cj-count.is-idle{background:var(--bg-inset);color:var(--text-2)}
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

/* 状态色（与运行跟踪面板 st-* 同词汇；cr-1850 按 kit 三档口径按位拆档——
   图标位 .cj-st 取状态档〔*-status，3.0 线〕、状态小字 .cj-status 取墨色档
   〔--ok/--warn/--err，4.5 线〕；此前一条规则两处共用，小字在亮色底仅 3.16） */
.cj-st.st-running{color:var(--primary)}
.cj-st.st-completed{color:var(--ok-status)}
.cj-st.st-failed{color:var(--err-status)}
.cj-st.st-stopping,.cj-st.st-killed{color:var(--text-3)}
.cj-status.st-running{color:var(--warn)}
.cj-status.st-completed{color:var(--ok)}
.cj-status.st-failed{color:var(--err)}
.cj-status.st-stopping,.cj-status.st-killed{color:var(--text-3)}

/* 终止按钮（hover 浮现） */
.cj-stop{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border:none;border-radius:var(--r-sm);background:none;color:var(--err);cursor:pointer;flex-shrink:0;opacity:0;transition:opacity var(--transition-fast)}
.cj-row:hover .cj-stop{opacity:1}
.cj-stop:hover:not(:disabled){background:rgba(var(--err-rgb),0.1)}
.cj-stop:disabled{opacity:.4;cursor:wait}

.cj-note{font-size:11px;line-height:1.5;color:var(--text-3);border-top:1px solid var(--line-strong);padding-top:6px}
</style>

