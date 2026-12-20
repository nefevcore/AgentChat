<!-- UserMessage.vue -->
<script setup lang="ts">
import { computed, ref, nextTick } from 'vue';
import type { ChatMessage } from '../types.ts';
import { Avatar, Chip, Icon, Tooltip, formatRelativeTime } from '@agentchat/webui-kit';
import { isImageRef, filePreviewUrl } from '../media.ts';
import { formatAskAnswer, isAskAnswer } from '../feed.ts';

const props = defineProps<{
    message: ChatMessage;
    senderAvatar?: string | null;
    senderName?: string;
    /** 分支按钮可见性（single 形态 + 行有服务端锚点时宿主传入 true） */
    showFork?: boolean;
    /** 用户侧气泡形态（cr-1890）：缺省 = 我（primary-light）；'operator' = 介入——
     *  运营者在 Agent / 通道开立的会话里发言（会话身份 reception / task）：
     *  raised 底 + warn 描边 + 发送者行「介入 · <operatorNote> · 时刻」 */
    variant?: 'operator';
    /** 介入标注（发送者行）：判定会话「不经判定」/ 任务会话「注入任务」 */
    operatorNote?: string;
}>();

const emit = defineEmits<{
    edit: [msgId: string, newContent: string];
    /** 预览附件（点击文件名） */
    previewFile: [filePath: string];
    /** 会话分支：以此消息（含）为终点复制出新会话 */
    fork: [];
}>();

// ask 作答行（cr-1737：user 域出站行载荷带问答 Q/A）→ QA 两行专用气泡；普通
// 发言 / 存量行（无载荷）→ 纯文本气泡（载荷是数据——不依赖 ask 前端行在场）
const qa = computed(() => (isAskAnswer(props.message.payload)
    ? { questions: props.message.payload.questions, answers: props.message.payload.answers ?? [] }
    : null));

const editing = ref(false);
const editText = ref('');
const editInput = ref<HTMLTextAreaElement | null>(null);

// ---- 附件图片缩略图（多模态 M3）：image 附件走 /api/file 直链预览，
//      加载失败回退通用文件 chip 图标（判定/直链单源 utils/media） ----
const thumbFailed = ref(new Set<string>());

function isImageAttachment(f: { filename?: string; text?: string }): boolean {
    return isImageRef(f.text, f.filename);
}

function thumbSrc(f: { text?: string }): string | undefined {
    return f.text ? filePreviewUrl(f.text) : undefined;
}

function onThumbError(key: string) {
    thumbFailed.value.add(key);
    thumbFailed.value = new Set(thumbFailed.value);
}

function startEdit() {
    editText.value = props.message.content;
    editing.value = true;
    nextTick(() => editInput.value?.focus());
}

function confirmEdit() {
    const trimmed = editText.value.trim();
    if (!trimmed || trimmed === props.message.content) {
        editing.value = false;
        return;
    }
    emit('edit', props.message.id, trimmed);
    editing.value = false;
}

function cancelEdit() {
    editing.value = false;
}

function onEditKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        confirmEdit();
    }
    if (e.key === 'Escape') {
        cancelEdit();
    }
}

const copyState = ref<'idle' | 'copied' | 'error'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | null = null;

function copyContent() {
    navigator.clipboard.writeText(props.message.content).then(() => {
        copyState.value = 'copied';
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyState.value = 'idle'; }, 2000);
    }).catch(() => {
        copyState.value = 'error';
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyState.value = 'idle'; }, 2000);
    });
}
</script>

<template>
    <div class="message-item message-user">
        <div class="user-message">
            <div class="user-msg-body">
                <!-- 介入发送者行（cr-1890）：身份靠发送者行 + 描边区分——同一右侧位 -->
                <div v-if="variant === 'operator'" class="user-from">
                    <Icon name="megaphone" :size="11" />
                    <span>介入<template v-if="operatorNote"> · {{ operatorNote }}</template><template v-if="message.timestamp"> · {{ formatRelativeTime(message.timestamp) }}</template></span>
                </div>
                <div class="user-bubble" :class="{ 'user-bubble--qa': qa, 'user-bubble--operator': variant === 'operator' }">
                    <!-- 编辑模式 -->
                    <div v-if="editing" class="edit-area">
                        <textarea
                            ref="editInput"
                            v-model="editText"
                            class="edit-input"
                            rows="2"
                            @keydown="onEditKeydown"
                        />
                        <div class="edit-actions">
                            <span class="edit-hint">Enter 确认 · Esc 取消</span>
                            <button class="edit-btn confirm" @click="confirmEdit">确认</button>
                            <button class="edit-btn cancel" @click="cancelEdit">取消</button>
                        </div>
                    </div>
                    <!-- 正常显示 -->
                    <template v-else>
                      <!-- 附件列表（图片附件显示缩略图，点击预览；失败回退文件 chip） -->
                      <div v-if="message.files && message.files.length > 0" class="user-files">
                        <template v-for="(f, fi) in message.files" :key="f.hash + fi">
                          <!-- 图片附件：只显缩略图（文件名退 hover 提示，点击预览大图） -->
                          <div
                            v-if="isImageAttachment(f) && !thumbFailed.has(f.hash + fi) && thumbSrc(f)"
                            class="user-file-chip--image"
                            :title="f.filename || f.text"
                            @click="f.text && emit('previewFile', f.text)"
                          >
                            <img class="user-file-thumb" :src="thumbSrc(f)" :alt="f.filename" @error="onThumbError(f.hash + fi)" />
                          </div>
                          <Chip
                            v-else dim icon="paperclip"
                            :title="f.text || f.filename"
                            @click="f.text && emit('previewFile', f.text)"
                          >{{ f.filename }}<span v-if="f.filesize" class="user-file-size">{{ (f.filesize / 1024).toFixed(1) }}KB</span></Chip>
                        </template>
                      </div>
                      <!-- ask 作答（cr-1737）：QA 两行专用气泡，多题之间画线分隔；
                           复制仍取 message.content（answerLines 文本） -->
                      <div v-if="qa" class="user-qa">
                        <div v-for="(q, i) in qa.questions" :key="i" class="user-qa-pair">
                          <div class="user-qa-q">{{ q.question }}</div>
                          <div class="user-qa-a">{{ formatAskAnswer(qa.answers[i]) }}</div>
                        </div>
                      </div>
                      <p v-else class="user-text">{{ message.content }}</p>
                    </template>
                </div>
            <div v-if="!editing" class="user-btn-row">
                <Tooltip :text="copyState === 'copied' ? '已复制' : copyState === 'error' ? '复制失败' : '复制'" placement="top">
                    <button
                        class="user-msg-btn"
                        :class="{ copied: copyState === 'copied', error: copyState === 'error' }"
                        :aria-label="copyState === 'copied' ? '已复制' : copyState === 'error' ? '复制失败' : '复制'"
                        @click="copyContent"
                    >
                        <svg v-if="copyState === 'idle'" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                        </svg>
                        <svg v-else-if="copyState === 'copied'" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"/>
                        </svg>
                        <svg v-else xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                        </svg>
                    </button>
                </Tooltip>
                <!-- 操作序：非破坏（复制/分支）→ 改写（修改）收尾（与 assistant 侧同原则） -->
                <Tooltip v-if="showFork" text="从此处新建分支会话" placement="top">
                    <button
                        class="user-msg-btn"
                        aria-label="从此处新建分支会话"
                        @click="emit('fork')"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="6" cy="6" r="3"/>
                            <circle cx="6" cy="18" r="3"/>
                            <circle cx="18" cy="6" r="3"/>
                            <path d="M18 9a9 9 0 0 1-9 9"/>
                            <path d="M6 9v6"/>
                        </svg>
                    </button>
                </Tooltip>
                <!-- 作答行不可「修改」：改的是落账文本，答案事实不变 -->
                <Tooltip v-if="!qa" text="修改" placement="top">
                    <button
                        class="user-msg-btn"
                        aria-label="修改"
                        @click="startEdit"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                    </button>
                </Tooltip>
            </div>
            </div>
            <div class="msg-avatar" v-if="senderAvatar">
                <Avatar :src="senderAvatar" :name="senderName" :size="32" />
            </div>
        </div>
    </div>
</template>

<style scoped>
.message-item {
    display: flex;
    flex-direction: column;
    width: 100%;
}

.message-user {
    align-items: flex-end;
}

.user-message {
    display: flex;
    justify-content: flex-end;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
    max-width: 100%;
    /* width 由 TurnDisplayItem 的 .turn-item max-width:70% 统一管控 */
}


.user-msg-body {
    order: -1;
    min-width: 0;
    max-width: 100%;
}

.user-bubble {
    background: var(--primary-light);
    border-radius: var(--radius-lg, 14px);
    padding: 12px 16px;
    box-shadow: var(--shadow-hover);
    /* 防止超长内容（URL/文本）撑破气泡 */
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
}

.user-text {
    font-size: 14px;
    line-height: 1.5;
    color: var(--text-1);
    white-space: pre-wrap;
    word-break: break-word;
}

/* ask 作答气泡（cr-1737）：与普通发言气泡区分——tint 底 + 主色描边；QA 两行，
   多题之间画线分隔 */
.user-bubble--qa {
    background: var(--primary-tint);
    border: 1px solid var(--primary-border-soft);
    box-shadow: none;
}

/* 介入气泡（cr-1890 三种用户侧气泡之三）：raised 底 + warn 描边（原型 v3
   .u-bubble.operator）；发送者行 warn 墨色标注「不经判定 / 注入任务」 */
.user-bubble--operator {
    background: var(--bg-raised);
    border: 1px solid rgba(var(--warn-rgb), 0.45);
    box-shadow: var(--elev-hairline);
}

.user-from {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 4px 2px;
    font-size: 11px;
    line-height: 1.4;
    color: var(--warn);
}

.user-qa {
    display: flex;
    flex-direction: column;
}

.user-qa-pair {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.user-qa-pair + .user-qa-pair {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line-strong);
}

.user-qa-q {
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--text-2);
}

.user-qa-a {
    font-size: var(--fs-md);
    line-height: 1.5;
    color: var(--text-1);
    font-weight: 500;
}

/* ===== 附件列表 ===== */
.user-files {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

/* 仅在正文跟随时留间距（纯附件消息 content 已剥离为空，chips 兜底不留白） */
.user-files:not(:last-child) {
    margin-bottom: 6px;
}

/* 文本附件 chip 已迁 kit Chip dim（cr-157）；图片附件（点击预览大图）形态特异保留 */
.user-file-chip--image {
    display: inline-flex;
    cursor: pointer;
    border-radius: var(--radius-sm);
}

.user-file-thumb {
    display: block;
    width: 132px;
    height: 88px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line);
    background: var(--bg-surface);
}

.user-file-chip--image:hover .user-file-thumb {
    border-color: var(--primary);
}

.user-file-size {
    color: var(--text-3);
    font-size: 11px;
    flex-shrink: 0;
}

.msg-avatar {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    overflow: hidden;
    flex-shrink: 0;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
}
.msg-avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    position: relative;
    z-index: 1;
}
.avatar-fallback {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    font-weight: 600;
    color: var(--primary);
}

/* ===== 按钮行 ===== */
.user-btn-row {
    display: flex;
    justify-content: flex-end;
    margin-top: 4px;
    gap: 2px;
    padding-right: 2px;
}

.user-msg-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 3px;
    color: var(--text-3);
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: color 0.15s ease;
    line-height: 0;
}

.user-msg-btn:hover {
    color: var(--text-2);
}

.user-msg-btn.copied {
    color: var(--ok);
}

.user-msg-btn.error {
    color: var(--err);
}

/* ===== 编辑模式 ===== */
.edit-area {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.edit-input {
    width: 100%;
    min-width: 200px;
    padding: 6px 8px;
    font-size: 14px;
    line-height: 1.5;
    color: var(--text-1);
    background: var(--bg-base);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    resize: vertical;
    font-family: inherit;
    outline: none;
}

.edit-input:focus {
    border-color: var(--primary);
}

.edit-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
}

.edit-hint {
    font-size: 11px;
    color: var(--text-3);
    margin-right: auto;
}

.edit-btn {
    padding: 2px 8px;
    font-size: 12px;
    border-radius: var(--radius-sm);
    border: none;
    cursor: pointer;
    transition: background 0.15s;
}

.edit-btn.confirm {
    background: var(--primary);
    color: var(--on-primary);
}

.edit-btn.confirm:hover {
    opacity: 0.85;
}

.edit-btn.cancel {
    background: transparent;
    color: var(--text-2);
    border: 1px solid var(--line-strong);
}

.edit-btn.cancel:hover {
    background: var(--bg-surface);
}
</style>
