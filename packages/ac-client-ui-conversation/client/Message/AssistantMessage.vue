<!-- AssistantMessage.vue -->
<script setup lang="ts">
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue';
import { useMarkdown, type MarkdownRenderEnv } from 'ac-client-ui-renderer/client/api';
import { useChunkedMarkdown } from '../useChunkedMarkdown.ts';
import { CollapseLabel, CollapseBody, IconAction, Tooltip } from '@agentchat/webui-kit';
import { fmtElapsed } from '../feed.ts';
import { previewUrlPath } from '../media.ts';
import type { ChatMessage } from '../types.ts';

const props = withDefaults(defineProps<{
    message: ChatMessage;
    isStreaming?: boolean;
    showCopy?: boolean;
    /** 是否显示操作按钮（重新推理/删除）；群聊等只读场景传 false */
    showActions?: boolean;
    /** 在 ThinkingToolGroup 内使用时不额外加 padding（由外层提供） */
    compact?: boolean;
    /** 去气泡壳模式：链内中间口述等场景——正文退化为纯文本流（无底色/
        边框/阴影/内边距），仅保留 markdown 渲染与流式能力 */
    flat?: boolean;
    /** 分支按钮可见性（single 形态 + 收束行有服务端锚点时宿主传入 true） */
    showFork?: boolean;
    /** 读面上下文（正文图片 raw 直链随链携带——数据根外的文件按会话
     *  挂载工作区/Agent 专用空间定位，见 renderer useMarkdown render env） */
    agentId?: string;
    conversationId?: string;
}>(), {
    showCopy: true,
    showActions: true,
    compact: false,
    flat: false,
});

const emit = defineEmits<{
    previewFile: [filePath: string];
    /** 重新推理（重试） */
    regenerate: [];
    /** 删除此消息 */
    deleteMessage: [];
    /** 会话分支：以此消息（含）为终点复制出新会话 */
    fork: [];
}>();

const { render, renderPlain } = useMarkdown();
// 读面上下文绑定进渲染（闭包读 props——每次渲染取当下值，流式期间会话切换不串）
const renderCtx = (): MarkdownRenderEnv => ({ agentId: props.agentId, conversationId: props.conversationId });
const renderWithCtx = (content: string) => render(content, renderCtx());
const renderPlainWithCtx = (content: string) => renderPlain(content, renderCtx());

// ── markdown 渲染结果缓存（性能优化核心） ──
// 流式输出每次 token 都会触发重渲染；若直接在 v-html 里调 render()，
// 每条消息每帧都会全量重跑 markdown-it + highlight.js，出字卡顿。
//
// 分块渲染：内容切成"已提交前缀 + 待提交尾部"——
//             已提交部分仅在跨越安全边界（代码围栏外的空行）时增长，HTML 缓存复用；
//             待提交尾部转义后以纯文本追加显示（几乎零成本）。
//             每帧渲染成本 ≈ 增量而非全部内容（每帧全量重渲染长消息呈 O(n²)）；
//             与内容无关的更新命中缓存，不重渲染。
const {
  html: contentHtml,
  pendingText: contentPendingText,
  update: updateContentRender,
  flush: flushContentRender,
} = useChunkedMarkdown(renderWithCtx);
const {
  html: reasoningHtml,
  pendingText: reasoningPendingText,
  update: updateReasoningRender,
  flush: flushReasoningRender,
} = useChunkedMarkdown(renderPlainWithCtx);

const reasoningText = computed(() => props.message.reasoning_content || props.message.thinking || '');

watch(() => props.message.content, (v) => updateContentRender(v, !!props.isStreaming), { immediate: true });
watch(reasoningText, (v) => updateReasoningRender(v, !!props.isStreaming), { immediate: true });
// 流式结束 → 立即全量渲染一次，保证最终输出与完整渲染完全一致
watch(() => props.isStreaming, (v) => {
  if (!v) {
    flushContentRender(props.message.content || '');
    flushReasoningRender(props.message.reasoning_content || props.message.thinking || '');
  }
});

const hasThinking = computed(() => {
    const rc = props.message.reasoning_content || props.message.thinking || '';
    return rc.trim().length > 0;
});

const hasOnlyThinking = computed(() => {
    return hasThinking.value && (!props.message.content || props.message.content.trim() === '');
});

const hasContent = computed(() => {
    return !!(props.message.content && props.message.content.trim().length > 0);
});

// 终稿投递标记（delivered:'final'）：IM 白名单模式的终稿行徽标——
// 观察打标显示面（chat 档同样可见——字段透明透传）。
const deliveredFinal = computed(() => props.message.delivered === 'final');

// ── 思考消息折叠态与 label ──
// 折叠不受流式过程控制：默认折叠（与链内工具卡一致——链栏流式默认展开
// 时，折叠态 label 以预览文本实时反映思考进展），仅用户点击切换。
const showThinking = ref(false);

// label 行（图标位 hover 换折叠方向箭头 / 思考中旋转环 / 标题省略）归 kit
// CollapseLabel——与 ToolMessage 工具卡、TurnDisplayItem 链栏同件。

function toggleThinking() {
    showThinking.value = !showThinking.value;
}

// ── 思考卡限高滚动 + 流式平滑跟随 ──
// 展开态思考正文超长时收进固定高度视口内滚动；流式跟随为视口控制器
// 同款算法的卡片级微缩：token 突发/代码块提交造成的高度跳变经 rAF 指数
// 缓动追赶柔化（一顿一顿 → 连续流动），距底极近时直接吸收增量（视口
// 视觉静止）；程序写入与用户滚动按「记账对账」区分——用户上滚帧粒度
// 即察觉并停机让位，滚回底部附近自动恢复跟随。
// 展开体是 kit CollapseBody（左竖线体形态归 kit）；本组件自管滚动，
// 元素经其透出的 el 取。
const thinkBodyRef = ref<InstanceType<typeof CollapseBody> | null>(null);
const thinkBodyEl = () => thinkBodyRef.value?.el ?? null;

/** 用户停在底部附近（scroll 事件回读；跟随拉起的意图门槛） */
const thinkAtBottom = ref(true);

/** 指数缓动时间常数（ms）——与 viewportController GLIDE_TAU 一致 */
const THINK_GLIDE_TAU = 80;
/** 距底容差（px）：scroll 事件判定「仍在底部附近」的阈值 */
const THINK_BOTTOM_EPS = 16;
/** 用户上滚察觉容差（px）：忽略亚像素/触控板噪声 */
const THINK_USER_EPS = 2;
let thinkFollowRaf = 0;
let thinkGlideY = 0;
let thinkGlideT = 0;
/** 最近一次程序写入的 scrollTop（scroll 回声对账基线） */
let thinkExpectedTop = NaN;
/** 系统减弱动效偏好：跳过缓动，仅贴底吸收（rAF 写入不受 CSS 豁免管辖） */
const thinkReduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function syncThinkScrollState() {
    const el = thinkBodyEl();
    if (!el) return;
    thinkAtBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < THINK_BOTTOM_EPS;
}

/** 跟随心跳：向实时底部指数逼近（目标随流式增长每帧重读 scrollHeight）；
 *  用户上滚（当前值低于记账值超容差且未贴最大值）→ 帧粒度停机让位，
 *  用户向下助力 → 从用户当前位置续接缓动 */
function thinkFollowTick() {
    const el = thinkBodyEl();
    if (!el) { thinkFollowRaf = 0; return; }
    const cur = el.scrollTop;
    if (cur < thinkExpectedTop - THINK_USER_EPS && cur < el.scrollHeight - el.clientHeight - THINK_USER_EPS) {
        thinkFollowRaf = 0;
        return;
    }
    if (cur > thinkGlideY + 0.5) thinkGlideY = cur;
    const now = performance.now();
    const target = el.scrollHeight - el.clientHeight;
    const dt = Math.max(1, now - thinkGlideT);
    let y = thinkGlideY + (target - thinkGlideY) * (1 - Math.exp(-dt / THINK_GLIDE_TAU));
    if (y > target) y = target;
    el.scrollTop = y;
    thinkExpectedTop = el.scrollTop;
    thinkGlideY = el.scrollTop;
    thinkGlideT = now;
    if (target - thinkGlideY <= 0.5) { thinkFollowRaf = 0; return; }
    thinkFollowRaf = requestAnimationFrame(thinkFollowTick);
}

/** 流式增量到达：用户在底部附近 → 距底极小直接吸收（视觉静止），否则
 *  平滑缓动追赶；用户在阅读上文 → 不打扰 */
watch(reasoningText, () => {
    requestAnimationFrame(() => {
        const el = thinkBodyEl();
        if (!el || !isThinkingLive.value || !thinkAtBottom.value) return;
        if (thinkFollowRaf) return; // 引擎在跑：目标每帧重读，自动追新增量
        const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
        if (thinkReduceMotion || dist <= 1) {
            el.scrollTop = el.scrollHeight; // 贴底吸收
            thinkExpectedTop = el.scrollTop;
        } else {
            thinkGlideY = el.scrollTop;
            thinkGlideT = performance.now();
            thinkFollowRaf = requestAnimationFrame(thinkFollowTick);
        }
    });
});

// 展开初始化（nextTick 等 v-show 完成 display 切换，display:none 下
// scrollHeight 恒为 0 读不到真实值）：历史思考停在顶部；流式思考中
// 展开 → 吸底直接看最新输出。收起时停机跟随引擎。
watch(showThinking, (expanded) => {
    if (!expanded) {
        if (thinkFollowRaf) { cancelAnimationFrame(thinkFollowRaf); thinkFollowRaf = 0; }
        return;
    }
    nextTick(() => {
        const el = thinkBodyEl();
        if (!el) return;
        if (isThinkingLive.value) {
            el.scrollTop = el.scrollHeight;
            thinkExpectedTop = el.scrollTop;
        }
        syncThinkScrollState();
    });
});

// 思考相位 = 流式中且思考文本在场（由 TurnDisplayItem 步级判定：正文或
// 工具调用任一到场即思考收束，经 isStreaming 传入）。label 形态（段间
// 统一以「·」连接——与工具卡「执行命令 · npm test」同款构造）：
//   展开态：思考中 / 已思考 · XmYs
//   折叠态：思考中 · <思考内容随流式输出不断更新>
//           已思考 · XmYs · <思考内容前置部分文本>
// 耗时（XmYs）由 feed 在思考收束时定格写入 message.label（随消息驻留，
// 跨步重建/组件重挂载不丢失）；无计时信息（历史/中断）→ 仅「已思考」。
const isThinkingLive = computed(() => props.isStreaming && hasThinking.value);

// ── 思考中实时耗时：「思考中 · 12s」每秒跳动 ──
// 起点复用直播相位源（feed 的 StreamState.reasoningStartAt 派生入口）——
// 组件无直接访问；此处用消息落位时刻近似（onThinkingStart 建占位/首片
// 到达即挂 thinking），误差 ≤1 个 tick 且收束时被后端 reasoningMs 覆盖。
const thinkNow = ref(Date.now());
let thinkTimer: ReturnType<typeof setInterval> | null = null;
watch(isThinkingLive, (live) => {
  if (live && !thinkTimer) {
    thinkTimer = setInterval(() => { thinkNow.value = Date.now(); }, 1000);
  } else if (!live && thinkTimer) {
    clearInterval(thinkTimer);
    thinkTimer = null;
  }
}, { immediate: true });
/** 思考中已耗时（秒；不足 1s 显示空——与「已思考」1s 门槛一致） */
const thinkingElapsedSec = computed(() => {
  if (!isThinkingLive.value) return 0;
  // 起点同源（feed 首个 reasoning 片到达时驻留；与收束 label/后端
  // reasoningMs 同源定义）——缺省回落消息落位时刻（历史/重放兜底）
  const t0 = props.message.reasoningStartAt ?? props.message.timestamp;
  const sec = Math.floor((thinkNow.value - t0) / 1000);
  return sec >= 1 ? sec : 0;
});

/** 折叠态预览文本：单行化后截断——思考中看最新尾部（随流式输出不断
 *  更新），已思考看前置部分文本 */
const THINKING_PREVIEW_CHARS = 80;
const thinkingPreview = computed(() => {
    if (showThinking.value) return '';
    const flat = reasoningText.value.replace(/\s+/g, ' ').trim();
    if (!flat) return '';
    if (isThinkingLive.value) {
      return flat.length > THINKING_PREVIEW_CHARS ? `…${flat.slice(-THINKING_PREVIEW_CHARS)}` : flat;
    }
    return flat.length > THINKING_PREVIEW_CHARS ? `${flat.slice(0, THINKING_PREVIEW_CHARS)}…` : flat;
});

const thinkingLabel = computed(() => {
    if (isThinkingLive.value) {
      // 思考中带实时秒数（每秒跳动；无预览文本时也单独可见）：
      // 「思考中 · 12s」/「思考中 · 12s · …最新预览」
      const sec = thinkingElapsedSec.value;
      const head = sec > 0 ? `思考中 · ${fmtElapsed(sec)}` : '思考中';
      return thinkingPreview.value ? `${head} · ${thinkingPreview.value}` : head;
    }
    const head = props.message.label?.trim() || '已思考';
    return thinkingPreview.value ? `${head} · ${thinkingPreview.value}` : head;
});

// markdown 内容事件委托（文件路径链接点击 + 工作区图片点击开预览面板；
// 代码块复制按钮归渲染管线的 document 级委托，见 useMarkdown.ts）
const messageRoot = ref<HTMLElement | null>(null);

function handleMarkdownClick(e: Event) {
    const target = e.target as HTMLElement;

    // 文件路径链接点击（正则匹配的路径）
    const fileLink = target.closest('.file-path-link') as HTMLElement | null;
    if (fileLink) {
        const path = fileLink.dataset.filePath;
        if (path) {
            e.preventDefault();
            e.stopPropagation();
            emit('previewFile', path);
        }
        return;
    }

    // 工作区图片点击 → 右侧预览面板（src 是 renderer 重写的 raw 直链，
    // 逆解出 path 走同一 previewFile 链——TurnDisplayItem 补读面上下文）。
    // 外站图 / 内嵌 data: 非工作区文件，previewUrlPath 返回 null 不处理
    const img = target.closest('img') as HTMLImageElement | null;
    if (img) {
        const path = previewUrlPath(img.getAttribute('src') ?? '');
        if (path) {
            e.preventDefault();
            e.stopPropagation();
            emit('previewFile', path);
        }
    }
}

watch(messageRoot, (el, oldEl) => {
    // 根节点随 v-if 显隐（空消息不渲染）：元素可能在挂载之后才出现/消失
    // （如 final 气泡先空后出正文），不能只在 onMounted 一次性绑定
    if (oldEl) oldEl.removeEventListener('click', handleMarkdownClick);
    if (el) el.addEventListener('click', handleMarkdownClick);
});

// 是否渲染根节点。多步轮次中"仅工具调用、无思考无正文"的 step（以及仅以
// 工具调用收尾的空 final）会得到一个全空壳消息：占位骨架在思维链 flex gap
// 中产生多余空隙（微妙错位）→ 整个节点不渲染。
// （流式活动指示统一由链栏 header 的 dots 承担，本组件不渲染
//  typing dots/typing indicator）
const shouldRender = computed(() => hasThinking.value || hasContent.value);

// 判断是否为错误消息
const isError = computed(() => props.message.isError === true);

// 复制消息全文（钮内态：图标 / 提示随 copyState 切换——钮本体归 kit
// IconAction，与 UserMessage 同件）
const copyState = ref<'idle' | 'copied' | 'error'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
const copyTip = computed(() => (copyState.value === 'copied' ? '已复制' : copyState.value === 'error' ? '复制失败' : '复制全文'));
const copyIcon = computed(() => (copyState.value === 'copied' ? 'check' : copyState.value === 'error' ? 'x' : 'copy'));

function copyMessageContent() {
    const text = props.message.content || '';
    navigator.clipboard.writeText(text).then(() => {
        copyState.value = 'copied';
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyState.value = 'idle'; }, 2000);
    }).catch(() => {
        copyState.value = 'error';
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyState.value = 'idle'; }, 2000);
    });
}

onBeforeUnmount(() => {
    if (copyTimer) clearTimeout(copyTimer);
    if (thinkTimer) { clearInterval(thinkTimer); thinkTimer = null; }
    if (thinkFollowRaf) { cancelAnimationFrame(thinkFollowRaf); thinkFollowRaf = 0; }
});
</script>

<template>
    <div v-if="shouldRender" ref="messageRoot" class="message-item message-assistant">
        <div class="assistant-row">
            <!-- 右侧列：思维链 → 最终回复（头像/名称由 TurnDisplayItem 轮头外置画；
                 三处调用均不传 sender） -->
            <div class="assistant-col">
                <!-- ① 思考过程：label 行归 kit CollapseLabel -->
                <div v-if="hasThinking" class="think-content-section" :class="{ 'in-group': compact, 'no-content-below': hasOnlyThinking && !isStreaming }">
                    <CollapseLabel
                        class="think-content-label"
                        :label="thinkingLabel"
                        :title="thinkingLabel"
                        icon="thought"
                        :open="showThinking"
                        :running="isThinkingLive"
                        @toggle="toggleThinking"
                    />
                    <CollapseBody
                        v-show="showThinking"
                        ref="thinkBodyRef"
                        class="think-content-body markdown-body md-quiet"
                        @scroll="syncThinkScrollState"
                    >
                        <div class="think-content-rendered" v-html="reasoningHtml" />
                        <span v-if="reasoningPendingText" class="streaming-pending">{{ reasoningPendingText }}</span>
                    </CollapseBody>
                </div>

                <!-- ② AI 回复正文（md-bleed：启用代码块全出血等气泡调和样式；
                     flat：去气泡壳——链内中间口述为纯文本流，全出血/裁剪一并关闭） -->
                <div v-if="hasContent" class="assistant-bubble" :class="flat ? 'is-flat' : 'md-bleed'">
                    <div v-if="isError" class="markdown-body error-message" v-html="contentHtml" />
                    <div v-else class="markdown-body" v-html="contentHtml" />
                    <span v-if="contentPendingText" class="streaming-pending">{{ contentPendingText }}</span>
                </div>

                <!-- 终稿投递标记：delivered:'final' 徽标（观察打标显示面——chat/im 双档可见） -->
                <div v-if="deliveredFinal" class="delivered-final-tag" title="终稿投递标记（delivered:'final'——白名单词汇）">已投递 · 终稿</div>

                <!-- ③ 动作行：操作序 非破坏（复制/分支）→ 改写（重新推理）→ 破坏（删除）收尾；
                     全部 kit IconAction -->
                <div v-if="showCopy !== false && hasContent" class="copy-btn-row">
                    <Tooltip :text="copyTip" placement="top">
                        <IconAction
                            class="copy-message-btn"
                            :class="{ copied: copyState === 'copied', error: copyState === 'error' }"
                            :icon="copyIcon"
                            :label="copyTip"
                            :size="14"
                            suppress-title
                            @click="copyMessageContent"
                        />
                    </Tooltip>
                    <Tooltip v-if="showFork" text="从此处新建分支会话" placement="top">
                        <IconAction
                            icon="git-branch"
                            label="从此处新建分支会话"
                            :size="14"
                            suppress-title
                            :disabled="isStreaming"
                            @click="emit('fork')"
                        />
                    </Tooltip>
                    <Tooltip v-if="showActions" text="重新推理" placement="top">
                        <IconAction
                            icon="refresh-cw"
                            label="重新推理"
                            :size="14"
                            suppress-title
                            :disabled="isStreaming"
                            @click="emit('regenerate')"
                        />
                    </Tooltip>
                    <Tooltip v-if="showActions" text="删除消息" placement="top">
                        <IconAction
                            class="msg-action-btn danger"
                            icon="trash"
                            label="删除消息"
                            :size="14"
                            suppress-title
                            :disabled="isStreaming"
                            @click="emit('deleteMessage')"
                        />
                    </Tooltip>
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.message-item {
    display: flex;
    flex-direction: column;
    width: 100%;
    /* chain-body 的 flex item：允许收缩（长内容不撑破容器宽） */
    min-width: 0;
}

.message-assistant {
    align-items: flex-start;
}

/* 内容列（思维链 → 最终回复）：width 由 TurnDisplayItem 的 .turn-item
   max-width:70% 统一管控 */
.assistant-row {
    display: flex;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
    max-width: 100%;
}

.assistant-col {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

/* 终稿投递标记徽标：轻量小字标签（与文本次要色同档——观察面非装饰） */
.delivered-final-tag {
    font-size: var(--fs-xs);
    line-height: 1;
    color: var(--text-3);
    user-select: none;
    align-self: flex-start;
    padding: 0 2px;
}

.assistant-bubble {
    padding: 12px 16px;
    background: var(--bg-surface);
    /* 描边与气泡底色一致，视觉上无描边感 */
    border: 1px solid var(--bg-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-hover);
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
}

/* flat：去气泡壳（链内中间口述）——无底色/描边/阴影/内边距/圆角/裁剪，
   纯文本流；不带 md-bleed（无内边距可出血），代码块为方正轻块 */
.assistant-bubble.is-flat {
    padding: 0;
    background: transparent;
    border: none;
    border-radius: 0;
    box-shadow: none;
    overflow: visible;
}
.assistant-bubble.is-flat .md-code-block {
    margin: 8px 0;
    border-radius: 0;
}
.assistant-bubble.is-flat .md-code-block pre {
    padding: 8px 12px;
    border-radius: 0;
}
.assistant-bubble.is-flat .md-code-block-banner {
    height: 24px;
}
.assistant-bubble.is-flat .streaming-pending {
    display: inline;
}

/* 流式待提交尾部：转义纯文本，等下一个安全边界并入已提交区 */
.streaming-pending {
    white-space: pre-wrap;
    word-break: break-word;
    opacity: 0.85;
}
.think-content-rendered {
    min-width: 0;
}

.error-message {
    color: var(--err);
    background: rgba(var(--err-rgb), 0.08);
    padding: 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--err);
}

/* ===== 思考过程 ===== */
/* 群聊（in-group）思考区必须约束宽度，否则被内部代码块（hljs-string 超长）撑破
   父级 turn-item 的 70% 限制，溢出屏幕（如 impc-dev 群聊 1148px > 容器 589px） */
.think-content-section {
    min-width: 0;
    max-width: 100%;
}
.think-content-section:not(.in-group) {
    /* width 由 TurnDisplayItem 统一管控；头像已移至顶部 header，此处与气泡左对齐 */
    padding: 0;
    margin-bottom: 8px;
}

/* 思考正文：kit CollapseBody 给左竖线体（margin 7 / border-left / padding-left 14），
   本处只留滚动视口与排版 */
.think-content-body {
    font-size: var(--fs-sm);
    line-height: 1.7;
    display: flex;
    flex-direction: column;
    min-height: calc(12px * 1.7 + 12px);
    /* 限高滚动：超长思考收进固定视口（--card-viewport-max 统一令牌——
       与各工具卡同高，流式随输出自动吸底见 script），不把消息流撑出
       数屏。justify-content: center 在滚动容器中会把溢出内容两端
       裁掉（无法滚到顶部），故不设 */
    max-height: var(--card-viewport-max);
    overflow-y: auto;
    /* 同主容器（TranscriptList）：自管跟随引擎的视口禁锚定——锚定
       补偿下调 scrollTop 会与贴底吸收写入打架并误触发让位逻辑 */
    overflow-anchor: none;
    overscroll-behavior: contain;
    /* 槽位常驻：滚动条出现/消失时内容宽度不跳变 */
    scrollbar-gutter: stable;
    /* 右侧避让滚动条（左侧 14px 归 CollapseBody） */
    padding-right: 8px;
    /* 防止思考区代码块（含 hljs-string 超长）撑破 */
    max-width: 100%;
}
/* 滚动条配方与显隐归 kit 全站单源 */

.think-content-body :deep(p) {
    /* 对齐全局行距节奏（--md-gap-line）：换行/分段等距 */
    margin: var(--md-gap-line, 7px) 0;
}

.think-content-body :deep(p:first-child) {
    margin-top: 0;
}

.think-content-body :deep(p:last-child) {
    margin-bottom: 0;
}

.think-content-body :deep(code) {
    font-size: var(--fs-xs);
}

/* 思考卡内代码块：字号与行内 code 同档（11px，经 --md-code-fs 联动），
   间距/内边距/横幅同步收紧——与链内口述正文（is-flat）同款紧凑节奏，
   消除"12px 正文旁嵌 13px 大代码块"的割裂感 */
.think-content-body {
    --md-code-fs: var(--fs-xs);
}
.think-content-body :deep(.md-code-block) {
    margin: 8px 0;
}
.think-content-body :deep(.md-code-block pre) {
    padding: 8px 12px;
}
.think-content-body :deep(.md-code-block-banner) {
    height: 24px;
}

.think-content-body :deep(h1),
.think-content-body :deep(h2),
.think-content-body :deep(h3) {
    font-size: var(--fs-sm);
    font-weight: 600;
    margin: 8px 0 4px;
}

.think-content-body :deep(ul),
.think-content-body :deep(ol) {
    /* 缩进对齐正文基准（markdown.css：ul/ol padding-left 4px + li 24px）——
       多余的左内边距会让每级列表比正文多缩进，嵌套列表累积错位 */
    padding-left: 4px;
    margin: 4px 0;
}

.think-content-section.no-content-below {
    margin-bottom: 0;
}

/* ===== 动作行 ===== */
.copy-btn-row {
    display: flex;
    justify-content: flex-start;
    margin-top: 4px;
    padding-left: 2px;
    gap: 2px;
}

/* 复制钮状态色（IconAction 本体恒中性；成功 ok / 失败 err 经修饰类保留，
   hover 档同写防被 kit hover 色压回） */
.copy-message-btn.copied,
.copy-message-btn.copied:hover:not(:disabled) {
    color: var(--ok);
}

.copy-message-btn.error,
.copy-message-btn.error:hover:not(:disabled) {
    color: var(--err);
}

/* 删除钮 danger hover 经 scoped 修饰类保留（IconAction 本体恒中性） */
.msg-action-btn.danger:hover:not(:disabled) {
    color: var(--err);
}

/* ===== 文件路径链接 ===== */
:deep(.file-path-link) {
    padding: 1px 6px;
    font-family: var(--font-mono);
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border-radius: var(--r-sm);
    background: var(--primary-light);
    color: var(--primary);
    cursor: pointer;
    font-size: 0.9em;
    text-decoration: none;
    border: 1px solid transparent;
    transition: all 0.15s ease;
    word-break: break-all;
}
:deep(.file-path-link):hover {
    background: var(--primary-light);
    border-color: var(--primary);
    color: var(--primary-strong);
    text-decoration: underline;
}

</style>
