<!-- ============================================================
  ac-client-ui-renderer/client/MarkdownCard.vue —— markdown 渲染卡
  （cr-765 批次A §1.3）
  思考正文 / 注入正文 / 助手正文的统一渲染体：useMarkdown 管线
  （AssistantMessage 思考卡同款）+ 小字号档（12px 正文 / 标题降档）。
  - 纯渲染体：原「原文/渲染」切换（rawToggle 卡头钮 / cr-2048 受控 raw 态）
    于 cr-2049 退役——唯一消费方 ContextInjectCard 撤除该出口，排障走会话
    落账 jsonl / read_conversation。
  - streaming：流式/直播态——已提交前缀渲染 + 尾部纯文本追加
    （思考卡策略，未完成尾部不进 markdown 管线防闪烁）。
  markdown-body 样式由宿主 app 注入（AssistantMessage 同款约定）。
  ============================================================ -->
<script setup lang="ts">
import { computed } from 'vue';
import { useMarkdown } from './useMarkdown.ts';
import ScrollableViewport from './ScrollableViewport.vue';

const props = withDefaults(defineProps<{
  /** markdown 原文 */
  text?: string;
  /** 流式态：按行解析稳定前缀 + 尾块纯文本直渲 */
  streaming?: boolean;
  /** 小字号档（默认开：卡内正文 12px；气泡正文可关） */
  sm?: boolean;
}>(), { text: '', streaming: false, sm: true });

const { render } = useMarkdown();

/** 流式切分：稳定前缀进 markdown 管线，尾部（最后一个闭合 fence 之后、
 *  或尾部开着的半截 fence 整体）纯文本直渲——未完成段不进管线防闪烁。 */
const streamSplit = computed<{ prefix: string; tail: string }>(() => {
  if (!props.streaming) return { prefix: props.text, tail: '' };
  const lines = props.text.split('\n');
  // 单遍扫描：lastClosed = 最后一个闭合 fence 尾行+1；openStart = 当前未闭合 fence 首行
  let lastClosed = 0;
  let openStart = -1;
  let mark = '';
  for (const [i, line] of lines.entries()) {
    const m = /^\s*(```|~~~)/.exec(line);
    if (!m) continue;
    if (openStart >= 0) {
      if (line.trimStart().startsWith(mark)) { openStart = -1; lastClosed = i + 1; }
    } else {
      openStart = i;
      mark = m[1]!;
    }
  }
  const cut = openStart >= 0 ? openStart : lastClosed;
  return { prefix: lines.slice(0, cut).join('\n'), tail: lines.slice(cut).join('\n') };
});

const html = computed(() => render(streamSplit.value.prefix));
</script>

<template>
  <div class="markdown-card" :class="{ sm }">
    <ScrollableViewport>
      <div class="markdown-body mc-body" v-html="html" />
      <span v-if="streamSplit.tail" class="mc-tail">{{ streamSplit.tail }}</span>
    </ScrollableViewport>
  </div>
</template>

<style scoped>
/* 渲染态是结构化 HTML：显式归 normal——外层 CardFrame 正文视口为纯文本流带 pre-wrap，
   继承后标签间的 \n（</p>\n<ul>\n<li>…）会被渲染成空行，叠上 p/ul/li margin 即「一段一段
   的大空白」（cr-2050，注入卡「系统状态变化」实锤）。流式尾块 .mc-tail 自带 pre-wrap */
.markdown-card { min-width: 0; white-space: normal; }
/* 正文档位显式落在渲染体上（cr-2050）：全局 .markdown-body 是气泡 14px 档，
   继承式 13px 会被它直接命中覆盖——非 sm 档此前从未真正生效 */
.mc-body { font-size: 13px; }
.markdown-card.sm .mc-body { font-size: 12px; }
.mc-body :deep(h1), .mc-body :deep(h2), .mc-body :deep(h3) { font-size: 1em; }
.mc-tail { color: var(--text-2); white-space: pre-wrap; word-break: break-word; }
</style>