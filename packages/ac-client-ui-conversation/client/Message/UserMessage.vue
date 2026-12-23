<!-- UserMessage.vue -->
<script setup lang="ts">
import { computed, ref, nextTick } from 'vue';
import type { ChatMessage } from '../types.ts';
import { Avatar, Icon, IconAction, Tooltip, formatRelativeTime, formatFileSize } from '@agentchat/webui-kit';
import AttachmentThumb from './AttachmentThumb.vue';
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

// ---- 附件图片缩略图（多模态 M3）：image 附件走 /api/file 直链预览，加载失败
//      回退通用文件 chip（判定 / 直链单源 utils/media；回退逻辑与形态归
//      AttachmentThumb） ----
function isImageAttachment(f: { filename?: string; text?: string }): boolean {
    return isImageRef(f.text, f.filename);
}

function thumbSrc(f: { text?: string }): string | undefined {
    return f.text ? filePreviewUrl(f.text) : undefined;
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

// 复制钮内态（钮自身的图标 / 提示切换，非反馈条——FeedbackNotice 不适用）；
// 钮本体归 kit IconAction（cr-1985：命中区 --hit-min ≥ 24，与助手侧同件）
const copyState = ref<'idle' | 'copied' | 'error'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
const copyTip = computed(() => (copyState.value === 'copied' ? '已复制' : copyState.value === 'error' ? '复制失败' : '复制'));
const copyIcon = computed(() => (copyState.value === 'copied' ? 'check' : copyState.value === 'error' ? 'x' : 'copy'));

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
                      <!-- 附件列表（图片附件显示缩略图，点击预览；失败回退文件 chip——
                           形态与回退逻辑归 AttachmentThumb，cr-1985） -->
                      <div v-if="message.files && message.files.length > 0" class="user-files">
                        <AttachmentThumb
                          v-for="(f, fi) in message.files" :key="f.hash + fi"
                          :image="isImageAttachment(f)" :src="thumbSrc(f)" :filename="f.filename" :text="f.text"
                          @preview="f.text && emit('previewFile', f.text)"
                        >{{ f.filename }}<span v-if="f.filesize" class="user-file-size">{{ formatFileSize(f.filesize) }}</span></AttachmentThumb>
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
                <!-- 动作行是气泡体的子元素（气泡下方右对齐；.user-message 是行向 flex——
                     挂到它下面会跑到气泡右侧，cr-1985 验收 S1-2） -->
                <div v-if="!editing" class="user-btn-row">
                    <Tooltip :text="copyTip" placement="top">
                        <IconAction
                            class="user-copy-btn"
                            :class="{ copied: copyState === 'copied', error: copyState === 'error' }"
                            :icon="copyIcon"
                            :label="copyTip"
                            :size="14"
                            suppress-title
                            @click="copyContent"
                        />
                    </Tooltip>
                    <!-- 操作序：非破坏（复制/分支）→ 改写（修改）收尾（与 assistant 侧同原则） -->
                    <Tooltip v-if="showFork" text="从此处新建分支会话" placement="top">
                        <IconAction icon="git-branch" label="从此处新建分支会话" :size="14" suppress-title @click="emit('fork')" />
                    </Tooltip>
                    <!-- 作答行不可「修改」：改的是落账文本，答案事实不变 -->
                    <Tooltip v-if="!qa" text="修改" placement="top">
                        <IconAction icon="pencil" label="修改" :size="14" suppress-title @click="startEdit" />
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
    border-radius: var(--r-lg);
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
    font-size: var(--fs-xs);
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

/* 文本附件 chip 内的文件大小（chip 本体与图片缩略图归 AttachmentThumb） */
.user-file-size {
    color: var(--text-3);
    font-size: var(--fs-xs);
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

/* ===== 按钮行 ===== */
.user-btn-row {
    display: flex;
    justify-content: flex-end;
    margin-top: 4px;
    gap: 2px;
    padding-right: 2px;
}

/* 动作钮已归 kit IconAction（cr-1985：命中区 ≥ --hit-min，WCAG 2.2 · 2.5.8）；
   复制钮状态色经 scoped 修饰类保留（IconAction 本体恒中性，hover 档同写防被压回） */
.user-copy-btn.copied,
.user-copy-btn.copied:hover:not(:disabled) {
    color: var(--ok);
}

.user-copy-btn.error,
.user-copy-btn.error:hover:not(:disabled) {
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
    border-radius: var(--r-sm);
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
    font-size: var(--fs-xs);
    color: var(--text-3);
    margin-right: auto;
}

.edit-btn {
    padding: 2px 8px;
    font-size: var(--fs-sm);
    border-radius: var(--r-sm);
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
