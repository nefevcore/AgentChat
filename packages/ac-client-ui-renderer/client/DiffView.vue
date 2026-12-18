<!-- ============================================================
  ac-client-ui-renderer/client/DiffView.vue —— diff / 全文行视图（cr-1827；cr-1830 改常见形态）

  layout prop（diff 视图）：
  · unified（单栏，缺省）：[符号][行号][正文]——del 带旧号、add 带新号、ctx 新号
    （GitHub unified 同款：一个号列，哪一侧的号由符号决定）；
  · split（双栏）：[旧号][旧文][新号][新文]——左旧右新；del 行右半留空、add 行左半
    留空（GitHub split 同款）；窄容器下不适用（宿主按宽度回落 unified）。
  plain = 全文模式：单号列（新号），无符号。
  行号列宽 = 最大行号位数（--num-w 容器变量一处算，不是每行一份内联 style）；
  行号与正文同行（折行时行号钉在行首恒对齐——行号独立列在折行下必错位）。
  maxLines = 渲染行上限（性能护栏；超出以计数提示行代替。0 = 不限）；
  wrap = 软换行（缺省横滚）。滚动面 = 根元素；边框 / 圆角 / 限高由宿主经 class 追加。
  语义色：行底 tint + 符号列墨色承载，正文恒码色（cr-141 方案 B；α 0.18 = cr-224
  实测 4.5 线安全上限）。
============================================================ -->
<script setup lang="ts">
import { computed } from 'vue';
import { diffNumWidth, type DiffViewLine } from './diffView.ts';

export type DiffLayout = 'unified' | 'split';

const props = withDefaults(defineProps<{
  /** 行模型（空 = 不渲染任何行） */
  lines?: DiffViewLine[];
  /** 软换行（缺省横滚） */
  wrap?: boolean;
  /** 全文模式：无符号，单号列（新号） */
  plain?: boolean;
  /** diff 布局：unified 单栏（缺省）/ split 双栏（plain 下无意义） */
  layout?: DiffLayout;
  /** 渲染行上限（性能护栏；超出以计数提示行代替。0 = 不限） */
  maxLines?: number;
}>(), { lines: () => [], wrap: false, plain: false, layout: 'unified', maxLines: 400 });

const SIGN: Record<DiffViewLine['kind'], string> = { add: '+', del: '-', ctx: ' ', sep: '' };

const shown = computed(() => (props.maxLines > 0 ? props.lines.slice(0, props.maxLines) : props.lines));
const hiddenCount = computed(() => props.lines.length - shown.value.length);
/** 双栏（plain 恒单栏） */
const split = computed(() => props.layout === 'split' && !props.plain);
/** 单栏行号：del 旧号、add 新号、ctx 新号（结构化行自带；文本来源 ctx 的新号由 parseDiffText 还原） */
function numOf(l: DiffViewLine): number | null {
  return l.kind === 'del' ? l.oldNum : l.newNum;
}
</script>

<template>
  <div class="dv" :class="{ wrap, plain, split }" :style="{ '--num-w': diffNumWidth(lines) }">
    <!-- 双栏：左旧右新——del 只画左半、add 只画右半、ctx 两侧同文 -->
    <template v-if="split">
      <div v-for="(l, i) in shown" :key="i" class="dv-cols" :class="'is-' + l.kind">
        <template v-if="l.kind === 'sep'">
          <span class="dv-num"></span><span class="dv-text dv-half">{{ l.text }}</span>
          <span class="dv-num"></span><span class="dv-text dv-half"></span>
        </template>
        <template v-else>
          <span class="dv-num">{{ l.kind === 'add' ? '' : l.oldNum ?? '' }}</span>
          <span class="dv-text dv-half" :class="{ 'is-empty': l.kind === 'add' }">{{ l.kind === 'add' ? '' : l.text }}</span>
          <span class="dv-num">{{ l.kind === 'del' ? '' : l.newNum ?? '' }}</span>
          <span class="dv-text dv-half" :class="{ 'is-empty': l.kind === 'del' }">{{ l.kind === 'del' ? '' : l.text }}</span>
        </template>
      </div>
      <div v-if="hiddenCount > 0" class="dv-cols is-more" role="note">
        <span class="dv-num"></span><span class="dv-text dv-half">… 仅渲染前 {{ shown.length }} 行（共 {{ lines.length }} 行）</span>
        <span class="dv-num"></span><span class="dv-text dv-half"></span>
      </div>
    </template>
    <!-- 单栏：[符号][行号][正文]（plain 无符号） -->
    <template v-else>
      <div v-for="(l, i) in shown" :key="i" class="dv-line" :class="'is-' + l.kind">
        <span v-if="!plain" class="dv-sign" aria-hidden="true">{{ SIGN[l.kind] }}</span>
        <span class="dv-num">{{ l.kind === 'sep' ? '' : numOf(l) ?? '' }}</span>
        <span class="dv-text">{{ l.kind === 'sep' ? '...' : l.text }}</span>
      </div>
      <div v-if="hiddenCount > 0" class="dv-line is-more" role="note">
        <span v-if="!plain" class="dv-sign" aria-hidden="true"></span>
        <span class="dv-num"></span>
        <span class="dv-text">… 仅渲染前 {{ shown.length }} 行（共 {{ lines.length }} 行）</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dv {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 2px 0;
  background: var(--code-bg);
  font-family: var(--font-mono);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.dv-line,
.dv-cols {
  display: flex;
  align-items: flex-start;
  min-height: 1.6em; /* 空行（各格皆空）不塌高 */
  white-space: pre;
}
.dv.wrap .dv-line,
.dv.wrap .dv-cols {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* 符号列：行左距在列内（行本身无横向 padding——tint 从行缘起、分界线贯通） */
.dv-sign {
  width: calc(16px + var(--space-3));
  flex-shrink: 0;
  padding-left: var(--space-3);
  text-align: center;
  user-select: none;
  border-right: 1px solid var(--line);
}
/* 行号列：列宽 = 最大行号位数（--num-w 容器变量），空格也占满。content-box 让
   width 只约束行号净宽——border-box 下 min-width 被 padding 吃掉、空格塌窄，
   del / add 行的列起点与正文起点会参差（cr-1829 实测） */
.dv-num {
  flex-shrink: 0;
  box-sizing: content-box;
  width: var(--num-w);
  padding: 0 6px;
  text-align: right;
  color: var(--text-3);
  user-select: none;
}
.dv-line .dv-num {
  border-right: 1px solid var(--line);
}
.dv-line .dv-num + .dv-text {
  padding-left: 6px;
}
.dv.plain .dv-line .dv-num {
  padding-left: var(--space-3);
}
.dv-text {
  flex: 1;
  min-width: 0;
  padding-right: var(--space-3);
  color: var(--text-1);
}
/* 双栏：两半各半宽；空半（对侧新增 / 删除）铺凹嵌底——看出"这一侧没有对应行"。
   min-width:0 必须显式归零——pre 行无断点，flex item 的自动 min-width = 内容宽，
   长行会把半栏撑出 50% basis 压到对侧文字上（cr-1830 实测第 43 行重叠）；
   nowrap 态溢出在半栏内裁切（整表横滚由 .dv 承担，两半同步滚动） */
.dv-half {
  flex: 0 0 50%;
  min-width: 0;
  overflow: hidden;
  border-left: 1px solid var(--line);
}
.dv-half.is-empty {
  background: var(--bg-inset);
}
.dv-cols .dv-num:first-child,
.dv-cols.is-more .dv-num:nth-child(3) {
  padding-left: var(--space-3);
}
/* 增删行：语义由行底 tint + 符号列承载，正文回归码色 */
.is-add {
  background: rgba(var(--ok-rgb), 0.18);
}
.is-add .dv-sign {
  color: var(--ok);
}
.is-del {
  background: rgba(var(--err-rgb), 0.18);
}
.is-del .dv-sign {
  color: var(--err);
}
.is-add .dv-text,
.is-del .dv-text {
  color: var(--code-text);
}
.dv-cols.is-add .dv-half:not(.is-empty),
.dv-cols.is-del .dv-half:not(.is-empty) {
  font-weight: 600;
}
.is-sep .dv-text,
.is-more .dv-text {
  color: var(--text-3);
  font-style: italic;
}
</style>