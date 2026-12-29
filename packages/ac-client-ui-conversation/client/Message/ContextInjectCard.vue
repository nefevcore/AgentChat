<!-- ContextInjectCard.vue -->
<script setup lang="ts">
// ============================================================
// 注入卡：context 注入行（source:skill 等）的卡片渲染——label 收起行
// + 展开体（注入体 markdown 渲染，限高滚动）。
// 骨架 CardFrame：kind → 语义图标（skill/book-open 等，与工具卡图标位语言对齐），
// 注入体走 MarkdownCard（思考卡同款渲染管线）。展开体是纯内容流（附件区 +
// 渲染态正文，与思考行同形），不设「原文」出口——会话落账 jsonl /
// read_conversation 已是排障路径。
// 挂位：TurnDisplayItem chain-body 头/尾（随链栏折叠）或 TranscriptList
// 独立降级位——本组件无位置假设，数据即 InjectCard。
// 附件缩略图归 AttachmentThumb（与 UserMessage 同件）；载入态字节数走
// kit formatFileSize；独立降级位标记走 kit 徽章；error kind 走 CardFrame tone 整行红。
// ============================================================
import { ref, computed, watch } from 'vue';
import { CardFrame, Chip, formatFileSize } from '@agentchat/webui-kit';
import { MarkdownCard } from 'ac-client-ui-renderer/client/api';
import { useFeedStore } from '../feedStore.ts';
import type { FileAttachment, InjectCard } from '../types.ts';
import { isImageRef, filePreviewUrl } from '../media.ts';
import AttachmentThumb from './AttachmentThumb.vue';

/** kind（= 存储 source 决策词）→ 语义图标：注入卡与工具卡 / 思考卡的
 *  「图标位」语言对齐——未识别 kind 落 puzzle 不空白。图标名一律取
 *  icons.ts 注册名。 */
const INJECT_ICONS: Record<string, string> = {
  skill: 'book-open',            // 技能正文
  memory: 'scroll-text',         // 记忆材料（增量）
  'memory-timeline': 'history',  // 记忆时间线
  'ask-question': 'help-circle', // 向用户提问（发起）
  'durable-interaction': 'messages-square', // 用户答复/交互回执
  event: 'info',                 // 机制通知
  // 事件行卡 kind = 成因词（RunOrigin——steer 忙路径注入 / silent 便签）；
  // 词表开放，未列词落 injectIcon 兜底 puzzle
  timer: 'alarm-clock',          // 定时唤醒
  job: 'loader-circle',          // 后台任务回执
  subagent: 'bot',                // 子 Agent 任务回执（与 job 同链的事件行）
  archive: 'file-archive',       // 归档整理
  dream: 'file-archive',         // dream 整理（维护指令同族）
  interaction: 'messages-square', // 交互回投
  mechanism: 'refresh-cw',       // 重启/环境机制通知
  error: 'alert-circle',         // 错误语义
};
const injectIcon = (kind?: string) => (kind && INJECT_ICONS[kind]) || 'puzzle';

const props = defineProps<{
  card: InjectCard;
  /** 独立降级位（会话无 agent 轮可挂）：label 右侧挂「独立上下文」徽章 */
  degraded?: boolean;
  /** 读面上下文（附件缩略图直链——数据根外的文件按会话 / Agent 基准定位） */
  agentId?: string;
  conversationId?: string;
}>();

const emit = defineEmits<{
  /** 预览附件（点击缩略图/chip——与 UserMessage 附件同款出口） */
  previewFile: [filePath: string];
}>();

// 注入附件（read_image 图片注入）：图片附件直接渲染为缩略图
// （卡默认展开——图片即注入体本体，不藏在收起态后）；非图片附件退文件
// chip；缩略图加载失败回退 chip（形态与回退归 AttachmentThumb）。
const isImage = (f: FileAttachment) => isImageRef(f.text, f.filename);
const images = computed(() => (props.card.files ?? []).map((f, i) => ({ f, i })).filter(({ f }) => isImage(f)));
const others = computed(() => (props.card.files ?? []).filter((f) => !isImage(f)));
const thumbSrc = (f: FileAttachment): string | undefined =>
  f.text ? filePreviewUrl(f.text, { agentId: props.agentId, conversationId: props.conversationId }) : undefined;

// 默认折叠（与工具卡一致：仅用户点击展开）。直播载入行（content 缺席 +
// bytes 在场——直播帧按瘦身纪律不带正文，权威行靠重拉同锚吸收）同样可点：
// 点开即亮「载入中」展开体，并经 feed.loadInjectBodies 立即强制重拉该分区
//（cr-2164 2026-12-29：此前载入行 canExpand=false——点击无反应，且 bytes 被
// 壳/桥白名单剥落时连「载入中」提示都没有，看似已就位却点不开）。
// 例外：图片附件在场即默认展开（含直播行经同锚吸收补进 files 的
// 迟到路径）；用户手动开合后展开态锁定，后续到的图片不顶开。
// CardFrame 是受控形态（open prop + toggle 事件）：canExpand 为假时
// toggle 不写回，展开态恒不成立。
const feed = useFeedStore();
const isExpanded = ref(false);
const userToggled = ref(false);
watch(images, (list) => { if (list.length > 0 && !userToggled.value) isExpanded.value = true; }, { immediate: true });
const hasBody = () => !!props.card.content || images.value.length > 0 || others.value.length > 0;
// 直播载入态：content 缺席窗口（落账 → 重拉吸收完成）——label「载入中 · N KB」
// + 旋转环（running 语义）；附件已在场（图片注入）即非载入
const isLoading = () => !hasBody() && !!props.card.bytes;
const canExpand = () => hasBody() || isLoading();
const toggle = () => {
  if (!canExpand()) return;
  userToggled.value = true;
  isExpanded.value = !isExpanded.value;
  // 用户手势优先：不等 500ms 延迟重拉、不受指纹短路（重拉在途互斥由 feed 持）
  if (isExpanded.value && isLoading()) feed.loadInjectBodies(props.agentId, props.conversationId);
};
</script>

<template>
  <CardFrame
    class="inject-card"
    :title="card.label"
    :icon="injectIcon(card.kind)"
    :meta="isLoading() ? `载入中 · ${formatFileSize(card.bytes ?? 0)}` : ''"
    :tone="card.kind === 'error' ? 'err' : ''"
    :open="isExpanded"
    :running="isLoading()"
    :can-expand="canExpand()"
    @toggle="toggle"
  >
    <!-- 独立降级位标记：kit 徽章替代裸 meta 文字；与载入态 meta 可共存 -->
    <template v-if="degraded" #meta>
      <span class="ui-badge dim" title="会话内无 agent 轮可挂——独立占一行">独立上下文</span>
    </template>
    <!-- 展开体：纯内容流——附件区 + 渲染态正文直接落在竖线体内，
         与思考行展开同形（无面板底、无切换钮） -->
    <div v-if="images.length > 0 || others.length > 0" class="inject-files">
      <AttachmentThumb
        v-for="{ f, i } in images" :key="i"
        image :src="thumbSrc(f)" :filename="f.filename" :text="f.text"
        @preview="f.text && emit('previewFile', f.text)"
      />
      <Chip v-for="f in others" :key="f.text" dim icon="paperclip" :title="f.text || f.filename" @click="f.text && emit('previewFile', f.text)">{{ f.filename }}</Chip>
    </div>
    <!-- 正文对齐思考卡弱化档：sm 12px 卡内档 + markdown.css
         .md-quiet（text-2，strong/code/th 一并降）——材料是给人复核的参考信息，弱于正文 -->
    <MarkdownCard v-if="card.content" class="md-quiet" :text="card.content" />
    <!-- 载入窗口点开（cr-2164）：展开体先亮载入占位，正文由按需重拉同锚吸收后
         MarkdownCard 自然接替 -->
    <div v-else-if="isLoading()" class="inject-loading">载入中…</div>
  </CardFrame>
</template>

<style scoped>
/* 卡片根：占位与链体内其余卡同宽（无独立背景——链内嵌卡不浮面）；
   标签行/左竖线/限高视口由 CardFrame 提供 */
.inject-card {
  min-width: 0;
  width: 100%;
}

/* 注入附件：图片缩略图 / 文件 chip 形态归 AttachmentThumb（与
   UserMessage 同件）；本处只留附件区排布 */
.inject-files {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.inject-files:not(:last-child) {
  margin-bottom: 6px;
}

/* 载入占位：弱化档（fs-2xs / text-3）——label 行旋转环 + 「载入中」meta 同拍 */
.inject-loading {
  font-size: var(--fs-2xs);
  color: var(--text-3);
  font-family: var(--font-ui);
}
</style>
