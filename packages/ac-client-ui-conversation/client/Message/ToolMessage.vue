<!-- ToolMessage.vue -->
<script setup lang="ts">
import { ref, computed } from 'vue';
import type { ChatMessage } from '../types.ts';
import { useToolResult } from '../useToolResult.ts';
import { toolDisplayLabel, toolDiffStat } from 'ac-client-ui-tool/client/api';
import { fmtElapsed } from '../feed.ts';
import { toolIconName } from 'ac-client-ui-tool/client/api';
import { resolveToolLabelAction } from 'ac-client-ui-tool/client/api';
import { CollapseLabel, CollapseBody, Icon, RawCard } from '@agentchat/webui-kit';
import { CodeCard } from 'ac-client-ui-renderer/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';

const props = defineProps<{
    message: ChatMessage;
    /** 所在会话键（M32 文件预览工作区推导——透传写类工具卡展开读取） */
    conversationId?: string;
}>();

// 思维链内工具卡默认折叠（无流式自动展开等其他控制），仅用户点击展开
const isExpanded = ref(false);
const ui = useUiStore();

/** write 目标文件路径：结果回传 path 优先；结果未返回（调用中/流式中）回落
 *  工具参数 file_path——流式期间点击 Label 即可预览（不等结果）。 */
const writeFilePath = computed(() => {
  const args = parseArgs(props.message.arguments);
  return String(parsed.value?.data?.path || args.file_path || args.path || args.filePath || '');
});

const isWriteTool = computed(() => {
  const name = props.message.toolName || props.message.name;
  return name === 'write' && !!writeFilePath.value;
});

/** web_search：Label 点击直达搜索侧边栏（write 直达 preview 同款交互）。
 *  仅在有可展示结果时接管（结果未回/失败走默认展开体）；结果数据取
 *  resultData（参数+结果合并面——与卡内摘要行同源）。 */
const isSearchTool = computed(() => {
  const name = props.message.toolName || props.message.name;
  return name === 'web_search' && Array.isArray(resultData.value.results) && (resultData.value.results as unknown[]).length > 0;
});

// 注意：不能用 `toRef(props.message, 'content')` —— 它只捕获初始 message 对象。
// 流式期间派生 turn 每次重建都会产生"新对象"的 tool 消息（buildTurnsIncremental
// 只重建最后一个 turn），toRef 仍指向旧对象 → parsed/isJson 读到过期内容，
// 导致工具结果返回后卡片无法实时升级为专用视图（仅刷新后正常）。
// 改为 computed 每次读取 props.message.content，跟随最新的 message 对象。
const contentRef = computed(() => props.message.content);
const { parsed, isJson, component: ResultComponent, renderOnError: resultRenderOnError } = useToolResult(
    contentRef,
    computed(() => props.message.toolName || props.message.name),
);

/** 是否正在执行（调用中/流式中），用于卡片 loading 态 */
const isRunning = computed(() =>
    props.message.isStreaming === true || props.message.status === 'running'
);

/** run_code 子调用（2026-09-17 方向 B）：平铺卡片带缩进样式——视觉
 *  归属 run_code 程序卡（紧跟其后、缩进 + 左侧竖线锚） */
const isSubcall = computed(() => props.message.subcall === true);

/** 工具参数（可能是对象或 OpenAI 风格的 JSON 字符串） */
function parseArgs(args: unknown): Record<string, unknown> {
    if (!args) return {};
    if (typeof args === 'string') {
        try { return JSON.parse(args) as Record<string, unknown>; } catch { return {}; }
    }
    return (typeof args === 'object' ? args : {}) as Record<string, unknown>;
}

const displayName = computed(() => {
    if (props.message.toolCalls?.length && !props.message.label && !props.message.name) {
        return props.message.toolCalls.map(tc => tc.function.name).join(', ');
    }
    // label 契约在轨道转正时丢失（各数据面 label=name）→ 按工具名+参数
    // 合成友好标签（"读取文件 src/main.ts"）；显式 label（如"正在调用工具: X"）优先
    return toolDisplayLabel(props.message.toolName || props.message.name, props.message.label, props.message.arguments);
});

/** 工具图标：按工具语义取特有 icon（聚合多工具 / 未知工具回落 wrench） */
const iconName = computed(() => toolIconName(props.message.toolName || props.message.name));

/** fs 写类工具的行变更统计（结果 JSON 内 diff_added/diff_removed；旧记录
 *  回落解析 diff 文本）——Label 尾缀 +N -M 数据源。运行中无结果 → null */
const diffStat = computed(() => toolDiffStat(props.message.content));

/** 工具执行耗时（cr-766，历史展开行 durationMs / 直播 toolCalls 终值）：
 *  非运行中且 ≥1s 才显示（与「已思考」1s 门槛同款产品约定）——Label 尾缀 */
const durationText = computed(() => {
    const ms = (props.message as { durationMs?: number }).durationMs
        ?? (props.message.toolCalls?.[0] as { durationMs?: number } | undefined)?.durationMs;
    if (typeof ms !== 'number' || ms < 1000 || isRunning.value) return '';
    return fmtElapsed(ms / 1000);
});

/** 失败红：error（含结果 error）/ blocked 时 label 整行红字（无徽章） */
const isFailed = computed(() => {
    if (props.message.isStreaming) return false;
    if (props.message.status === 'error' || props.message.isError) return true;
    if (parsed.value?.status === 'error' || parsed.value?.status === 'blocked') return true;
    return false;
});

const resultTitle = computed(() => {
    return parsed.value?.title || null;
});

/** 错误文案统一下发（cr-765 A-1）：信封错误（parsed.message）不在 data 里——
 *  卡片从 data.error 恒读不到（run_code rc-error 分支曾是死代码）。
 * 所有结果卡经本 prop 读错误面；run_code 将其作为 return 区状态渲染（#11）。 */
const errorText = computed(() =>
    parsed.value?.status === 'error' ? (parsed.value.message || '') : ''
);

const resultData = computed(() => {
    const args = parseArgs(props.message.arguments);
    // 已有结构化结果 → 结果数据渲染；工具参数层并入（结果字段优先）——
    // 卡片普遍依赖参数性字段（path/file 等），run_code 的程序体（code）也
    // 在参数里：结果不含程序体（上下文纪律——落盘只有 programHash），
    // 不并入则收束/刷新后程序段直接消失（实测复盘 4cd1a90d）。
    if (parsed.value) return { ...args, ...(parsed.value.data || parsed.value) };
    // 结果未返回（调用中/流式中）：用工具参数构造预览，调用阶段即可显示
    // 命令/文件路径等；流式中的原始输出喂给 output（bash 终端卡实时显示输出）。
    const preview: Record<string, unknown> = { ...args };
    if (props.message.content) preview.output = props.message.content;
    return preview;
});

/** 无输出卡（cr-765 #7）：结果终态无内容（content 空 + 非 running）——
 *  label 标黄尾缀「无输出」，展开体不渲染（有 error/note 不算无输出——
 *  那属于有内容）。isRunning 期间仍可展开看流式。 */
const hasContent = computed(() => !!props.message.content);

/** 兜底分支的 json 文本（反馈 #5）：CodeCard 需要 string——stringify 失败回落 RawCard */
const fallbackJson = computed(() => {
    try { return JSON.stringify(parsed.value?.data ?? null, null, 2); } catch { return ''; }
});
// 无输出判定收窄：有专用结果卡且参数携带可展示内容（run_code 的 code——程序体已流式到场、
// 结果未回的窗口）→ 允许展开看程序写了什么，不落「无输出」锁死。
const noOutput = computed(() => {
    if (hasContent.value || isRunning.value || parsed.value?.message) return false;
    if (ResultComponent.value && Object.keys(parseArgs(props.message.arguments)).some(k => k === 'code')) return false;
    return true;
});

/** label 行可展开：非直达动作行（write→预览 / web_search→侧栏）且非无输出卡
 *  （#7：无输出卡不响应展开——点开只有一句话占位） */
const canExpandLabel = computed(() => !isWriteTool.value && !isSearchTool.value && !noOutput.value);
/** label 整行色：失败红 / 无输出黄（与失败红区分——执行了但空手而归 vs 报错） */
const labelTone = computed(() => (isFailed.value ? 'err' : noOutput.value ? 'warn' : ''));

function handleLabelClick() {
  if (isWriteTool.value) {
    // write：点击直达文件预览（全局单例 uiStore——宽屏右侧辅助侧边栏
    // preview 选区，窄屏全屏 Modal）。工具结果体不展开：Label 即终点。
    ui.openPreview(writeFilePath.value, props.message.agent_id || '', props.conversationId || '');
    return;
  }
  // 域行直达动作（web_search 直达搜索侧栏等）：经 tool-card:result-view
  // 席位 def 的 onLabelClick 钩子（2026-09-21 R7 相位整改——base 不 import
  // domain 行；窄屏 helper 返 false → 走默认展开；行卸载 → def 消失 →
  // 回落展开，可摘除性保持）。
  if (isSearchTool.value) {
    const action = resolveToolLabelAction(props.message.toolName || props.message.name);
    if (action?.(resultData.value as Record<string, unknown>)) return;
  }
  toggleExpand();
}
function toggleExpand() {
    if (noOutput.value) return; // #7：无输出卡不响应展开（点开只有一句话占位）
    isExpanded.value = !isExpanded.value;
}
</script>

<template>
    <div class="message-item message-tool" :class="{ 'tool-subcall': isSubcall }">
        <div class="tool-section">
            <!-- 标签栏（kit CollapseLabel，cr-1985）：图标位 = 工具图标 ⇄ 折叠箭头（hover 切换）；
                 失败（error/blocked）label 整行红字、无输出整行黄字，不渲染 OK/ERR 状态徽章 -->
            <CollapseLabel
                class="tool-label"
                :class="{ 'is-direct': isWriteTool || isSearchTool }"
                :label="noOutput ? displayName + ' · 无输出' : displayName"
                :title="displayName"
                :icon="iconName"
                :open="isExpanded"
                :running="isRunning"
                :can-expand="canExpandLabel"
                :tone="labelTone"
                @click="handleLabelClick"
            >
                <!-- Label 尾缀进 #meta 槽（标题后、控件前）：CollapseLabel 不渲染默认插槽——
                     cr-1985 首轮误放默认插槽致 diff-stat / 耗时 / 直达提示整段静默消失（验收 S1-1） -->
                <template #meta>
                    <!-- fs 写类工具：行变更统计 +N -M（增绿删红，GitHub 风格；
                         结果返回后出现——运行中不显示） -->
                    <span v-if="diffStat" class="tool-diff-stat" aria-hidden="true">
                        <span v-if="diffStat.added > 0" class="diff-stat-add">+{{ diffStat.added }}</span>
                        <span v-if="diffStat.removed > 0" class="diff-stat-remove">-{{ diffStat.removed }}</span>
                    </span>

                    <!-- 执行耗时（cr-766）：历史/收束后的 Label 尾缀，≥1s 才显示 -->
                    <span v-if="durationText" class="tool-diff-stat" aria-hidden="true">· {{ durationText }}</span>

                    <!-- write 工具：点击预览图标 -->
                    <span v-if="isWriteTool" class="tool-label-hint" title="点击预览文件">
                      <Icon name="file" :size="13" />
                    </span>
                    <!-- web_search 工具：点击侧边栏查看图标 -->
                    <span v-if="isSearchTool" class="tool-label-hint" title="点击在侧边栏查看搜索结果">
                      <Icon name="search" :size="13" />
                    </span>
                </template>
            </CollapseLabel>

            <!-- 内容体（#7：无输出时不渲染；左竖线体归 kit CollapseBody，cr-1985） -->
            <CollapseBody v-show="isExpanded && !noOutput" class="tool-body">
                <!-- JSON 结构化结果 -->
                <template v-if="isJson && parsed">
                    <!-- 状态条（cr-765 #15：三态统一——图标 + 短语 + 正文，语义分层：
                         error=执行了但报错（err）；blocked=未执行（err 语义更重）；
                         warning=执行了但需注意（warn） -->
                    <div v-if="parsed.status === 'error'" class="tool-status-note is-error">
                        <Icon name="alert-circle" :size="12" class="tsn-icon" />
                        <span class="tsn-flow"><span class="tsn-word">失败</span><span class="tsn-text">{{ parsed.message || parsed.data?.message || '(命令执行失败，见下方输出)' }}</span></span>
                    </div>
                    <div v-else-if="parsed.status === 'blocked'" class="tool-status-note is-blocked">
                        <Icon name="ban" :size="12" class="tsn-icon" />
                        <span class="tsn-flow"><span class="tsn-word">已拦截</span><span class="tsn-text">{{ parsed.message || parsed.data?.message }}</span></span>
                    </div>
                    <div v-else-if="parsed.status === 'warning'" class="tool-status-note is-warning">
                        <Icon name="alert-circle" :size="12" class="tsn-icon" />
                        <span class="tsn-flow"><span class="tsn-word">需要注意</span><span class="tsn-text">{{ parsed.message || parsed.data?.message }}</span></span>
                    </div>
                    <!-- 成功 / info：已知工具用专用组件，未知工具按普通文本渲染 -->
                    <!-- 注意：部分专用卡的 status=error 仍需渲染（终端输出 / 已成功 steps / 程序错误摘要 / 候选 id 指路）——
                         由卡自述 def.renderOnError（cr-1967），本处不再枚举工具名 -->
                    <template v-if="parsed.status !== 'error' || resultRenderOnError">
                        <div v-if="resultTitle" class="tool-json-title">{{ resultTitle }}</div>
                        <component
                            v-if="ResultComponent"
                            :is="ResultComponent"
                            :data="resultData"
                            :loading="false"
                            :error-text="errorText"
                            :tool-name="message.name"
                            :agent-id="message.agent_id"
                            :conversation-id="conversationId"
                        />
                        <!-- 无专用卡兜底（A-6 + 反馈 #5）：可解析结果走 CodeCard json 高亮
                             （自定义树状 JsonCard 效果一般且数组不可展开——直接 json 文本渲染
                             更实用；信封已由 useToolResult 剥掉），原始载荷值喂 RawCard；
                             原始文本亦走 RawCard（限高 + 流式吸底归卡内，cr-1985 并源） -->
                        <CodeCard v-else-if="parsed.data && fallbackJson" :code="fallbackJson" lang="json" title="output" />
                        <RawCard v-else-if="hasContent" :text="message.content" />
                    </template>
                </template>

                <!-- 已知工具但结果未返回（调用中/流式中）：立即渲染对应专用卡片
                     （bash 终端 / edit diff / read 代码…），用工具参数展示命令/路径 + loading 态 -->
                <template v-else-if="ResultComponent">
                    <component
                        :is="ResultComponent"
                        :data="resultData"
                        :loading="isRunning"
                        :error-text="errorText"
                        :tool-name="message.name"
                        :agent-id="message.agent_id"
                        :conversation-id="conversationId"
                    />
                </template>

                <!-- 非 JSON 原始文本（未知工具）——RawCard 兜底（A-6，流式吸底归卡内）；
                     无内容时体为空（忙指示已在 label 行，不再写文字——cr-1985） -->
                <RawCard v-else-if="hasContent" :text="message.content" />
            </CollapseBody>
        </div>
    </div>
</template>

<style scoped>
.message-item {
    display: flex;
    flex-direction: column;
    width: 100%;
    /* chain-body 的 flex item：允许收缩（长内容不撑破容器宽——
       subcall 卡三层缩进可用宽最窄，最先暴露右侧裁剪） */
    min-width: 0;
}

.message-tool {
    align-items: flex-start;
}

/* run_code 子调用平铺卡（方向 B）：缩进 + 左侧竖线——视觉归属 run_code
   程序卡（不进其折叠体，紧跟其后独立成卡）。与 chain-body 同款竖线
   （1px / margin 7 / padding 14——对齐 chain-icon 中心的既有节奏）。
   width: auto 覆盖 .message-item 的 width:100%：显式宽 + margin-left
   总占位 = 父宽 + 7px，右缘恒被 messages-container 裁 7px（F12 实证）；
   auto 让 margin 吃进宽度——缩进视觉不变，右缘对齐父容器 */
.message-item.tool-subcall {
    width: auto;
    margin-left: 7px;
    padding-left: 14px;
    border-left: 1px solid var(--line);
}

.tool-section {
    width: 100%;
    min-width: 0;
}

/* label 行配方归 kit CollapseLabel（cr-1985）。直达动作行（write→预览 /
   web_search→侧栏）：无展开体但可点——pointer 从 no-expand 的 default 拉回 */
.tool-label.is-direct { cursor: pointer; }

.tool-label-hint {
  display: flex; align-items: center; opacity: 0;
  transition: opacity 0.15s; color: var(--primary-strong); flex-shrink: 0;
}
.tool-label:hover .tool-label-hint { opacity: 1; }

/* fs 写类工具 diff 统计（Label 尾缀 +N -M）：增绿删红，配色与卡内 diff
   行（diff-add/diff-del）同源；不参与收缩——固定宽度尾缀，优先保 Label 文本 */
.tool-diff-stat {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 600;
    line-height: 1;
    user-select: none;
}

.diff-stat-add { color: var(--ok-status); white-space: nowrap; }
.diff-stat-remove { color: var(--err-status); white-space: nowrap; }

.tool-body {
    margin-top: 4px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: calc(12px * 1.7 + 12px);
}

/* 各专用结果卡根（本组件 scoped 命中子组件根元素）：同样允许收缩——
   卡内长内容（代码最长行 / 长命令）交由卡自己的横向滚动区承接，
   不再把卡撑出容器宽被 messages-container 裁掉 */
.tool-body > * {
    min-width: 0;
}

/* 滚动条配方与显隐归 kit 全站单源（cr-1773；原 5px 自写变体退役） */

/* 状态条（#15）：底色 + 描边分层——err 底 8%；blocked 底 10%（未执行比
   error 更重）；warn 底 8%。文字走墨色档（4.5 线）。底/描边走 rgba(var(--x-rgb), α)
   （badge.css 同配方；cr-1985 去 color-mix 直写）。
   反馈 #2 对齐：首行整体基线对齐（图标与首行文字同高），文本换行悬挂
   缩进到词后——icon 居中 + 文本顶对齐的旧组合在长文本下错位。 */
.tool-status-note {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    font-size: var(--fs-sm);
    padding: 5px 8px;
    border-radius: var(--r-sm);
    border: 1px solid transparent;
    min-width: 0;
}
/* 图标随首行（top 对齐 + 半行下移居中于首行文字高度）——长文本换行不再错位 */
.tool-status-note .tsn-icon { flex-shrink: 0; align-self: flex-start; margin-top: 2px; }
/* 词 + 文本同行流式（display:inline 包裹）——文本换行从词右侧续排 */
.tool-status-note .tsn-flow { min-width: 0; overflow-wrap: anywhere; }
.tool-status-note .tsn-word { font-weight: 600; margin-right: 2px; }
.tool-status-note.is-error {
    color: var(--err);
    background: rgba(var(--err-rgb), 0.08);
    border-color: rgba(var(--err-rgb), 0.24);
}
.tool-status-note.is-blocked {
    color: var(--err);
    background: rgba(var(--err-rgb), 0.1);
    border-color: rgba(var(--err-rgb), 0.28);
}
.tool-status-note.is-warning {
    color: var(--warn);
    background: rgba(var(--warn-rgb), 0.08);
    border-color: rgba(var(--warn-rgb), 0.24);
}

.tool-json-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-1);
    margin-bottom: 4px;
}
</style>
