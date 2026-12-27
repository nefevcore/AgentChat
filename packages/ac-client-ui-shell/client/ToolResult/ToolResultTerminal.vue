<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue';
import { ScrollableViewport } from 'ac-client-ui-renderer/client/api';
import { Icon, IconAction, Tooltip } from '@agentchat/webui-kit';
import { useChatStore } from 'ac-client-ui-conversation/client/api';

const props = defineProps<{ data: Record<string, unknown>; loading?: boolean; panel?: Record<string, unknown> }>();

// ---- 结构化面板状态条（cr-2118）：执行期 live（tool/panel 帧 → message.panel）/
// 收束后读结果 output.panel（固化源）——运行中给停止钮（取消 = 中断本轮 run） ----
const chatStore = useChatStore();
const panel = computed<Record<string, unknown> | undefined>(() => {
  if (props.panel && typeof props.panel === 'object') return props.panel;
  const p = props.data.panel;
  return p && typeof p === 'object' ? (p as Record<string, unknown>) : undefined;
});
const panelPhase = computed(() => String(panel.value?.phase ?? ''));
const panelRunning = computed(() => panelPhase.value === 'running');
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval> | undefined;
watch(panelRunning, (on) => {
  if (on && tick === undefined) tick = setInterval(() => { now.value = Date.now(); }, 1000);
  if (!on && tick !== undefined) { clearInterval(tick); tick = undefined; }
}, { immediate: true });
onUnmounted(() => { if (tick !== undefined) clearInterval(tick); });
function fmtBytes(n: unknown): string {
  const b = typeof n === 'number' ? n : 0;
  return b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;
}
function fmtDur(ms: number): string {
  return ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}
const PHASE_WORD: Record<string, string> = { done: '已完成', error: '失败', aborted: '已中止', timeout: '超时', handoff: '已转后台' };
const statusText = computed(() => {
  const p = panel.value;
  if (!p) return '';
  if (panelRunning.value) {
    const startedAt = typeof p.startedAt === 'number' ? p.startedAt : now.value;
    return [`运行中 · 已用 ${fmtDur(Math.max(0, now.value - startedAt))}`,
      fmtBytes(p.outputBytes),
      ...(typeof p.pid === 'number' ? [`pid ${p.pid}`] : []),
    ].join(' · ');
  }
  return [
    PHASE_WORD[panelPhase.value] ?? panelPhase.value,
    ...(typeof p.elapsedMs === 'number' ? [`用时 ${fmtDur(p.elapsedMs)}`] : []),
    ...(typeof p.exitCode === 'number' ? [`exit ${p.exitCode}`] : []),
    ...(p.outputBytes !== undefined ? [fmtBytes(p.outputBytes)] : []),
  ].filter(Boolean).join(' · ');
});

// 终端输入（命令工具返回 command）+ 执行环境
const command = computed(() => String(props.data.command || ''));
const cwd = computed(() => String(props.data.cwd || ''));
// 会话工作目录基线与异地判定：cwd_is_default === false →
// 渲染「PS <cwd>」提示符行；true/缺席（旧记录）→ 整行省略不猜
const workdir = computed(() => String(props.data.workdir || ''));
const cwdIsDefault = computed(() => props.data.cwd_is_default === true || props.data.cwd_is_default === undefined);
// 目录敏感命令（cd/pushd/chdir 前缀）：即使同目录也渲染 PS 行——该次调用
// 改变了后续执行上下文
const dirSensitive = computed(() => /^\s*(cd|pushd|chdir|Set-Location)\b/i.test(command.value));
const showPrompt = computed(() => !!cwd.value && !cwdIsDefault.value || (!!cwd.value && dirSensitive.value));
// Unix→PowerShell 翻译产物（pwsh 工具 fail-closed 翻译层）：实际执行的
// 命令与请求命令不同时展示，归因落回真实执行物
const translated = computed(() => String(props.data.translated_command || ''));
const exitCode = computed(() => {
  const c = props.data.exit_code;
  return c === undefined || c === null ? null : Number(c);
});
const stdout = computed(() => String(props.data.stdout || props.data.output || ''));
const stderr = computed(() => String(props.data.stderr || ''));
// 非错误提示（notice）：成功形附带的说明文案——后台启动通知（handoff 的
// output.message）、command-feedback 引导（note，含译文归因）等；真失败的
// 错误信息走 error 键（ok:false 信封的 error 字段，历史回放形可见）
const notice = computed(() => {
  const n = props.data.note || props.data.message || '';
  return typeof n === 'string' ? n : '';
});
const errorMessage = computed(() => {
  const e = props.data.error || '';
  return typeof e === 'string' ? e : '';
});
const truncated = computed(() => Boolean(props.data.truncated));
const timedOut = computed(() => Boolean(props.data.timed_out));
const hasCommand = computed(() => !!command.value);
const hasOutput = computed(() => !!(stdout.value || stderr.value));
const isError = computed(() => exitCode.value !== null && exitCode.value !== 0);

/** OUT 区是否渲染（有输出 / 执行中 / 有提示；无 command 时也兜底渲染避免整卡空白） */
const showOut = computed(() =>
  hasOutput.value || !!errorMessage.value || !!notice.value || !!props.loading || !hasCommand.value,
);
/** IN/OUT 之间的 --- 分隔线（两侧都有内容时才有意义） */
const showDivider = computed(() => hasCommand.value && showOut.value);

// ---- 流式输出自动贴底：执行中（loading）新输出到达时滚到底部；
// 用户向上滚动查看历史时不抢滚动位置（松手回到接近底部后恢复贴底）。
const viewportRef = ref<{ $el?: HTMLElement }>();
const stickToBottom = ref(true);
function onScroll(e: Event) {
  const el = e.target as HTMLElement;
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
}
watch([stdout, stderr, () => props.loading], async () => {
  if (!props.loading || !stickToBottom.value) return;
  await nextTick();
  const el = viewportRef.value?.$el;
  if (el) el.scrollTop = el.scrollHeight;
});
</script>

<template>
  <div class="tool-result-terminal">
    <!-- 单卡片终端：IN / --- / OUT 以文本标记区分输入与输出 -->
    <div class="term-card">
      <ScrollableViewport ref="viewportRef" class="term-scroll" @scroll="onScroll">
        <!-- IN：输入命令；被翻译过 → 下一行展示实际执行的 PowerShell 命令 -->
        <!-- PS 提示符行：异地 workdir 或目录敏感命令时独占一行（长路径整行可读），
             同目录普通命令整行省略 -->
        <div v-if="showPrompt" class="term-row term-prompt">
          <span class="term-ps">PS</span>
          <span class="term-path" :title="cwd">{{ cwd }}</span>
        </div>
        <div v-if="hasCommand" class="term-row term-in">
          <span class="term-gutter term-gutter-in">&gt;&gt;&gt;</span>
          <code class="term-cmd">{{ command }}</code>
        </div>
        <div v-if="hasCommand && translated" class="term-row term-translated">
          <span class="term-trans-mark">↳ PS:</span>
          <code class="term-cmd">{{ translated }}</code>
        </div>

        <!-- ---：IN/OUT 分隔线，非零退出码以徽标居中呈现 -->
        <div v-if="showDivider" class="term-divider">
          <span class="term-rule"></span>
          <span v-if="isError" class="term-exit">exit {{ exitCode }}</span>
          <span class="term-rule"></span>
        </div>

        <!-- OUT：输出结果 -->
        <div v-if="showOut" class="term-row term-out">
          <span class="term-gutter term-gutter-out">&gt;&gt;&gt;</span>
          <div class="term-out-body">
            <pre v-if="stdout"><code>{{ stdout }}</code></pre>
            <pre v-if="stderr" class="term-stderr"><code>{{ stderr }}</code></pre>

            <!-- 执行中：label 行已有琥珀环，卡内只留灰字（避免双环） -->
            <div v-if="loading && !hasOutput" class="term-loading">
              <span class="term-loading-text">正在执行...</span>
            </div>

            <!-- 失败信息：无输出时红色展示；有输出时作黄色提示展示，避免吞掉修复引导 -->
            <div v-if="errorMessage && !hasOutput" class="term-error">{{ errorMessage }}</div>
            <div v-if="errorMessage && hasOutput" class="term-guidance">{{ errorMessage }}</div>
            <!-- 成功形附带提示（后台启动通知 / command-feedback 引导）——非错误，黄色提示 -->
            <div v-if="notice && !errorMessage" class="term-guidance">{{ notice }}</div>

            <div v-if="truncated || timedOut" class="term-truncated">
              <Icon name="alert-circle" :size="12" /> {{ truncated ? '输出已截断' : '' }}{{ truncated && timedOut ? '；' : '' }}{{ timedOut ? '命令超时' : '' }}
            </div>

            <div v-if="!hasCommand && !hasOutput && !errorMessage && !notice && !loading" class="term-empty">(无输出)</div>
          </div>
        </div>
      </ScrollableViewport>
      <!-- 面板状态条：执行中（已用 / 字节 / pid + 停止）→ 收束（终态 / 用时 / exit / 字节） -->
      <div
        v-if="statusText"
        class="term-status"
        :class="{ 'is-running': panelRunning, 'is-error': panelPhase === 'error' || panelPhase === 'timeout' }"
      >
        <span class="term-status-text">{{ statusText }}</span>
        <Tooltip v-if="panelRunning" text="停止命令（中断本轮 run）" placement="top">
          <IconAction icon="square" :size="12" label="停止命令（中断本轮 run）" suppress-title @click="chatStore.interruptGeneration()" />
        </Tooltip>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-result-terminal {
  padding: 4px 0;
}

/* ---- 单卡片终端 ---- */
/* 终端皮肤：恒暗底 + 固定调色板——终端是跨主题同貌的
   仿真面（真实终端不随系统明暗换肤）；此处色值**不可**换语义令牌：亮色主题的
   墨色档（--ok/--warn/--err）在 #0f1117 暗底上对比低于 3.0，换令牌必失读。
   该色族为终端分类色板（IN/OUT/cwd/exit/stderr/提示），非 UI 状态色。 */
.term-card {
  background: #0f1117;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: var(--r-md);
  padding: 10px 14px;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.65;
}

.term-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

/* 面板状态条（终端分类色板：运行中琥珀 / 失败红 / 终态灰——同皮肤不换语义令牌） */
.term-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed rgba(148, 163, 184, 0.16);
  color: #94a3b8;
  font-size: 11px;
  line-height: 18px;
}
.term-status.is-running { color: #fbbf24; }
.term-status.is-error { color: #f87171; }
.term-status-text { flex: 1; min-width: 0; }
.term-status :deep(.ui-icon-action) { color: inherit; }

/* >>> 轨道：同宽同列 3 字符 mono，左缘成竖线贯穿；
   IN 绿、OUT 蓝 ×0.7 透明——方向靠颜色，层级靠透明度 */
.term-gutter {
  font-weight: 700;
  flex-shrink: 0;
  user-select: none;
  letter-spacing: 0.3px;
  font-family: inherit;
}
.term-gutter-in { color: #4ade80; }
.term-gutter-out { color: rgba(56, 189, 248, 0.7); }

/* PS 提示符行：PS 粗体 + 路径灰蓝；整行省略号 + title 兜底极端长路径 */
.term-prompt {
  margin-bottom: 2px;
  gap: 6px;
  align-items: baseline;
}
.term-ps {
  color: #64748b;
  font-weight: 700;
  flex-shrink: 0;
  user-select: none;
}
.term-path {
  color: #94a3b8;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.term-trans-mark {
  color: #64748b;
  font-weight: 700;
  flex-shrink: 0;
  user-select: none;
  font-size: 11px;
}

/* ---- IN 行 ---- */
.term-cmd {
  flex: 1 1 auto;
  min-width: 0;
  color: #e2e8f0;
  font-family: inherit;
  white-space: pre-wrap;
  word-break: break-all;
}

/* ---- 译文行（IN 与分隔线之间；与 IN 同族但弱一档） ---- */
.term-translated {
  margin-top: 2px;
}
.term-translated .term-cmd {
  color: #94a3b8;
}

/* ---- --- 分隔线 ---- */
.term-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
}

.term-rule {
  flex: 1;
  border-top: 1px dashed rgba(148, 163, 184, 0.3);
}

.term-exit {
  color: #f87171;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
  user-select: none;
}

/* ---- OUT 行 ---- */
.term-out-body {
  flex: 1 1 auto;
  min-width: 0;
}

.term-out-body pre {
  margin: 0;
  color: #cbd5e1;
  font-family: inherit;
  white-space: pre-wrap;
  word-break: break-word;
}

.term-out-body pre code {
  font-family: inherit;
  color: inherit;
}

.term-stderr {
  color: #f87171 !important;
}

/* ---- 错误 / 提示 ---- */
.term-error {
  color: #f87171;
  white-space: pre-wrap;
  word-break: break-word;
}

.term-guidance {
  color: #fbbf24;
  white-space: pre-wrap;
  word-break: break-word;
}

.term-truncated {
  color: #fbbf24;
  font-size: 11px;
  display: flex;
  align-items: center;
  gap: 5px;
}

.term-empty {
  color: #64748b;
  user-select: none;
}

/* ---- 执行中 loading ---- */
.term-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #94a3b8;
  user-select: none;
}
/* 忙指示唯一源是 BusyRing（label 行琥珀环），卡内只留文字 */
.term-loading-text { margin-left: 2px; }
</style>