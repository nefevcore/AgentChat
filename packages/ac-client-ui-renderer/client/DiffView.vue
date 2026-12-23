<!-- ============================================================
  ac-client-ui-renderer/client/DiffView.vue —— diff / 全文行视图（cr-1827；cr-1830 改常见形态；
  cr-1832 代码容器升级；cr-1917 双栏 sticky 列不透明复合底）

  layout prop（diff 视图）：
  · unified（单栏，缺省）：[符号][行号][正文]——del 带旧号、add 带新号、ctx 新号
    （GitHub unified 同款：一个号列，哪一侧的号由符号决定）；替换块 del 块在前、
    add 块在后（行序即宿主行模型）；
  · split（双栏，cr-1836）：两个独立滚动容器（.dv-pane-old / .dv-pane-new，grid 各 50%）——
    各自复用单栏行布局（行宽 max-content 底色贯通 + 各自横滚，左右互不干扰）；
    替换块的 del / add 按位配对成两侧的第 k 行（行号在同一 y 对齐），余量单侧的
    对面画空行（铺凹嵌底）；窄容器下不适用（宿主按宽度回落 unified）。
  plain = 全文模式：单号列（新号），无符号。
  lang = 语法高亮语言（hljs 名；空 = 纯文本）：diff 态旧侧（ctx + del）/ 新侧
    （ctx + add）各自成文一次高亮再切行（跨行标签平衡——highlightLinesOf），
    全文态整篇高亮；行文本经 v-html 渲染（转义在 highlightLinesOf 单源）。
  行内变更区间（cr-1832）：配对 del / add 的词级差异以 .dv-chg 叠在语法 span 之内
    （两层独立——buildDiffRows / markRanges）——行 tint 之上再铺同语义色 α 0.30
    加深一档，字色不动（cr-1833 的 multiply 已于 cr-1840 撤：两层叠加再乘行底过深）。
  横向滚动（cr-1833）：行宽 max-content ≥ 容器（短行底色贯通到容器右缘、长行外扩到最宽行尾）；
    单栏滚 .dv，双栏两侧各自滚 .dv-pane（曾试同行两半 50% + 裁切 / 整表横滚 / 两半 JS
    同步——见样式段注释）。
  行号列宽 = 最大行号位数（--num-w 容器变量一处算，不是每行一份内联 style）；
  行号与正文同行（折行时行号钉在行首恒对齐——行号独立列在折行下必错位）。
  maxLines = 首批渲染行上限（性能护栏；超出以提示行代替，点提示行显示全部——
  不静默截断；0 = 不限）。lines 变化 = 上限复位 + 滚动回顶（切换版本后不停在旧滚动位）。
  滚动面 = 根元素（单栏）/ 两个 .dv-pane（双栏）；边框 / 圆角 / 限高由宿主经 class 追加。
  语义色：行底 tint + 符号列墨色承载，正文恒码色（cr-141 方案 B；α 0.18 = cr-224
  实测 4.5 线安全上限）；行内区间 = 同语义色 α 0.30 单层叠在行 tint 上；双栏 sticky
  符号/号列 = code-bg 实底 + 同 tint 单层（不透明遮横滚、不与行 tint 叠深，cr-1917）。

============================================================ -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUpdate, ref, watch } from 'vue';
import { buildDiffRows, diffNumWidth, splitSides, type DiffLayout, type DiffViewLine } from './diffView.ts';

import { escapeHtml, highlightLinesOf, markRanges, type TextRange } from './highlightLines.ts';
import { ensureHljsTheme } from './useMarkdown.ts';

const props = withDefaults(defineProps<{
  /** 行模型（空 = 不渲染任何行） */
  lines?: DiffViewLine[];
  /** 软换行（缺省横滚） */
  wrap?: boolean;
  /** 全文模式：无符号，单号列（新号） */
  plain?: boolean;
  /** diff 布局：unified 单栏（缺省）/ split 双栏（plain 下无意义） */
  layout?: DiffLayout;
  /** 首批渲染行上限（性能护栏；提示行可点显示全部。0 = 不限） */
  maxLines?: number;
  /** 语法高亮语言（hljs 名，langOfPath 派生；空 = 纯文本） */
  lang?: string;
}>(), { lines: () => [], wrap: false, plain: false, layout: 'unified', maxLines: 400, lang: '' });

const SIGN: Record<DiffViewLine['kind'], string> = { add: '+', del: '-', ctx: ' ', sep: '' };

// hljs 主题 <style> 幂等装配（纯 diff 面板可能从未走过 markdown 渲染）
ensureHljsTheme();

// ── 渐进显示：首批 maxLines 行，提示行点开显示全部；lines 变化即复位 ──
const limit = ref(props.maxLines);
const shown = computed(() => (limit.value > 0 ? props.lines.slice(0, limit.value) : props.lines));
const hiddenCount = computed(() => props.lines.length - shown.value.length);
function showAll(): void { limit.value = 0; }
watch(() => props.maxLines, (v) => { limit.value = v; });

// 滚动回顶：内容切换（切换版本 / 切换比对）后不停在旧滚动位（单栏滚根、双栏滚两个 pane）
const rootEl = ref<HTMLElement | null>(null);
watch(() => props.lines, async () => {
  limit.value = props.maxLines;
  await nextTick();
  if (!rootEl.value) return;
  for (const el of [rootEl.value, ...Array.from(rootEl.value.querySelectorAll<HTMLElement>('.dv-pane'))]) el.scrollTop = 0;
});

// ── 双栏纵向同步滚动（cr-1837）：两 pane 行序对齐（第 k 行同 y），纵向应一起走——以正在滚的
//    那个为源把 scrollTop 写给另一个（写同值不触发对方 scroll 事件）；横向各自独立不同步
//    （左看旧长行尾、右看新行首是常见对照姿态）。pane 采集：函数 ref 每次渲染补丁回调——
//    渲染前清空、渲染后即全集
const panes: HTMLElement[] = [];
let paneSyncing = false;
function setPane(el: unknown): void {
  const h = el as HTMLElement | null;
  if (h && !panes.includes(h)) panes.push(h);
}
onBeforeUpdate(() => { panes.length = 0; });
function onPaneScroll(e: Event): void {
  if (paneSyncing) return;
  const top = (e.target as HTMLElement).scrollTop;
  paneSyncing = true;
  for (const p of panes) if (p.scrollTop !== top) p.scrollTop = top;
  paneSyncing = false;
}

/** 双栏（plain 恒单栏） */
const split = computed(() => props.layout === 'split' && !props.plain);

// ── 行模型：配对 + 行内区间（单栏 / 双栏共用）──
const model = computed(() => buildDiffRows(shown.value));
/** 双栏左右投影（cr-1836）：两侧各一条按下标的数组，对侧缺席 = null（空行撑高对齐） */
const sides = computed(() => splitSides(model.value.rows));

// ── 语法高亮：按 lines 下标对齐的逐行 HTML（undefined = 该行不在此侧）──
const html = computed(() => {
  const ls = shown.value;
  const lang = props.lang;
  if (props.plain) {
    const pages = highlightLinesOf(ls.map((l) => l.text).join('\n'), lang);
    return { old: pages, new: pages };
  }
  // 旧侧 = ctx + del 成文、新侧 = ctx + add 成文（sep 不进文本——hunk 间上下文直接相接）
  const oldIdx: number[] = [];
  const newIdx: number[] = [];
  const oldText: string[] = [];
  const newText: string[] = [];
  ls.forEach((l, i) => {
    if (l.kind === 'ctx') { oldIdx.push(i); newIdx.push(i); oldText.push(l.text); newText.push(l.text); }
    else if (l.kind === 'del') { oldIdx.push(i); oldText.push(l.text); }
    else if (l.kind === 'add') { newIdx.push(i); newText.push(l.text); }
  });
  const oldHtml: string[] = [];
  const newHtml: string[] = [];
  highlightLinesOf(oldText.join('\n'), lang).forEach((h, k) => { oldHtml[oldIdx[k]] = h; });
  highlightLinesOf(newText.join('\n'), lang).forEach((h, k) => { newHtml[newIdx[k]] = h; });
  return { old: oldHtml, new: newHtml };
});

type Side = 'old' | 'new';
/** 行正文 HTML：高亮体 + 行内变更区间（无高亮 = 转义纯文本） */
function textHtml(i: number, side: Side): string {
  const line = shown.value.at(i);
  if (!line) return '';
  const base = html.value[side][i] ?? escapeHtml(line.text);
  const ranges = side === 'old' ? model.value.del[i] : model.value.add[i];
  return ranges ? markRanges(base, ranges) : base;
}
/** 单栏行号：del 旧号、add 新号、ctx 新号（结构化行自带；文本来源 ctx 的新号由 parseDiffText 还原） */
function numOf(l: DiffViewLine): number | null {
  return l.kind === 'del' ? l.oldNum : l.newNum;
}
const lineAt = (i: number | null): DiffViewLine | null => (i === null ? null : shown.value[i] ?? null);
/** 双栏侧行号：旧侧只画 del / ctx 的旧号、新侧只画 add / ctx 的新号（另一侧号缺席） */
function numAt(i: number | null, side: Side): string | number {
  const l = lineAt(i);
  if (!l || l.kind === 'sep') return '';
  return side === 'old' ? (l.kind === 'add' ? '' : l.oldNum ?? '') : (l.kind === 'del' ? '' : l.newNum ?? '');
}
const sideOf = (kind: DiffViewLine['kind']): Side => (kind === 'del' ? 'old' : 'new');
</script>

<template>
  <div ref="rootEl" class="dv" :class="{ wrap, plain, split }" :style="{ '--num-w': diffNumWidth(lines) }">
    <!-- 双栏（cr-1836）：两个独立滚动容器（左旧 / 右新），各自复用单栏行布局——行宽 max-content
         底色贯通 + 各自横滚；两侧第 k 行等高（单侧缺席画空行）→ 行号在同一 y 对齐 -->
    <div v-if="split" class="dv-split">
      <div :ref="setPane" class="dv-pane dv-pane-old" @scroll="onPaneScroll">
        <template v-for="(idx, k) in sides.left" :key="k">
          <div v-if="lineAt(idx)?.kind === 'sep'" class="dv-line is-sep"><span class="dv-num"></span><span class="dv-text">...</span></div>
          <div v-else-if="idx === null" class="dv-line is-empty"><span class="dv-sign" aria-hidden="true"></span><span class="dv-num"></span><span class="dv-text"></span></div>
          <div v-else class="dv-line" :class="'is-' + lineAt(idx)!.kind">
            <span class="dv-sign" aria-hidden="true">{{ SIGN[lineAt(idx)!.kind] }}</span>
            <span class="dv-num">{{ numAt(idx, 'old') }}</span>
            <span class="dv-text" v-html="textHtml(idx, 'old')"></span>
          </div>
        </template>
      </div>
      <div :ref="setPane" class="dv-pane dv-pane-new" @scroll="onPaneScroll">
        <template v-for="(idx, k) in sides.right" :key="k">
          <div v-if="lineAt(idx)?.kind === 'sep'" class="dv-line is-sep"><span class="dv-num"></span><span class="dv-text"></span></div>
          <div v-else-if="idx === null" class="dv-line is-empty"><span class="dv-sign" aria-hidden="true"></span><span class="dv-num"></span><span class="dv-text"></span></div>
          <div v-else class="dv-line" :class="'is-' + lineAt(idx)!.kind">
            <span class="dv-sign" aria-hidden="true">{{ SIGN[lineAt(idx)!.kind] }}</span>
            <span class="dv-num">{{ numAt(idx, 'new') }}</span>
            <span class="dv-text" v-html="textHtml(idx, 'new')"></span>
          </div>
        </template>
      </div>
      <button v-if="hiddenCount > 0" type="button" class="dv-line is-more dv-more dv-split-more" @click="showAll">
        <span class="dv-text">… 仅渲染前 {{ shown.length }} 行（共 {{ lines.length }} 行）· 显示全部</span>
      </button>
    </div>
    <!-- 单栏：[符号][行号][正文]（plain 无符号） -->
    <template v-else>
      <div v-for="(l, i) in shown" :key="i" class="dv-line" :class="'is-' + l.kind">
        <span v-if="!plain" class="dv-sign" aria-hidden="true">{{ SIGN[l.kind] }}</span>
        <span class="dv-num">{{ l.kind === 'sep' ? '' : numOf(l) ?? '' }}</span>
        <span v-if="l.kind === 'sep'" class="dv-text">...</span>
        <span v-else class="dv-text" v-html="textHtml(i, sideOf(l.kind))"></span>
      </div>
      <button v-if="hiddenCount > 0" type="button" class="dv-line is-more dv-more" @click="showAll">
        <span v-if="!plain" class="dv-sign" aria-hidden="true"></span>
        <span class="dv-num"></span>
        <span class="dv-text">… 仅渲染前 {{ shown.length }} 行（共 {{ lines.length }} 行）· 显示全部</span>
      </button>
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
/* 单栏行 = flex：[符号][行号][正文 flex:1] + 行宽 max-content、min-width 100%——
   短行：行被 min-width 撑满，正文 flex:1 吃掉余量 → tint 贯通到容器右缘；
   长行：正文 min-width:0 下的 flex-basis auto = 内容宽，行外扩到最宽行尾 → .dv 横滚
   （cr-1833：原 flex 行无 min-width，行宽只到内容宽——拖到后半截底色断）。
   曾试 grid（auto auto auto）：每行是独立 grid 容器，auto 轨按本行内容各自算宽——
   符号列 / 号列行与行之间不对齐（cr-1834 实测号列 x 漂 16px）。行间列对齐只有两条路：
   全表一个 grid（display: contents 让行共享轨道——v-for 每行一个元素做不到跨行共享）
   或 flex + 定宽号列（--num-w 容器变量，cr-1829 既有解）。 */
.dv-line {
  display: flex;
  align-items: flex-start;
  width: max-content;
  min-width: 100%;
  min-height: 1.6em; /* 空行（各格皆空）不塌高 */
  white-space: pre;
}


.dv.wrap .dv-line {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* wrap 态：行宽回 auto（折行后 = 容器宽，无横向滚动） */
.dv.wrap .dv-line {
  width: auto;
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
.dv.plain .dv-line .dv-num,
.dv-pane .dv-line .dv-num {
  padding-left: var(--space-3);
}
.dv-text {
  flex: 1;
  min-width: 0;
  padding-right: var(--space-3);
  color: var(--text-1);
}
/* 双栏（cr-1836）：两个独立滚动容器——.dv-split 两列 grid 各 50%（容器对齐，不随内容
   漂移：grid 轨 50% 相对 .dv-split 宽，而 .dv-split 宽 = .dv 宽、不 max-content），
   每列 .dv-pane 是完整滚动面（overflow auto，复用单栏 .dv-line 行布局：行宽 max-content
   底色贯通 + 各自横滚——左右互不干扰，不再要求两半在同一 DOM 行里对齐）。
   行对齐：两侧第 k 行 = 配对行序的第 k 项（单侧缺席画 is-empty 空行），行 min-height
   相同 → 同一行号在同一 y。wrap 态行宽 auto 不横滚（与单栏同）。
   取代 cr-1830「同行两半 50% + 裁切」（用户：像一行内容 / 无法横滚）与 cr-1833/1834
   的整表横滚尝试（50% 基准随行宽漂移）。 */
.dv.split {
  display: flex;
  overflow: hidden; /* 滚动归两个 .dv-pane */
}
.dv-split {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: 50% 50%;
}
.dv-pane {
  min-width: 0;
  overflow: auto;
}
.dv-pane-new {
  border-left: 2px solid var(--line-strong); /* 中缝线：两容器边界（--line 在双主题下与 code-bg 几乎同明度） */
}
/* 双栏行号列 + 符号列 sticky 左锚：pane 横滚时行号恒可见——两栏对照靠行号锚定
   （单栏不锚：单栏横滚是看长行尾部，行号随行走是既有语义；pane 内是真正的单滚动
   容器，sticky 生效——cr-1833 两半各自滚动方案里 sticky 失效是因为半格 overflow hidden） */
.dv-pane .dv-sign,
.dv-pane .dv-num {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--code-bg);
}
/* 侧行号列：两侧同底（sticky 盒需不透明底遮住横滚内容，取 code-bg；cr-1837 去掉左侧灰底——
   用户反馈「灰色底色奇怪」，两栏区分交给中缝线 + 符号列）。增删行跟行 tint，但 sticky 盒不能
   直设半透明 tint：它铺在行自身的同色 tint 之上，两层叠成 ≈ α 0.33 的深块（cr-1917 用户反馈；
   cr-1840 的 .dv-chg 是同类叠加）。改 code-bg 实底 + 单层 tint 的双层 background——叠出的色
   恰等于行 tint 单层，整体仍不透明、遮得住横滚内容（不走 color-mix：cr-180 基线闸 + WebView 92
   需回退；solid linear-gradient 叠实底是最老的半透明着色写法）。
   diff 底色走 tokens.css --diff-* 族（cr-1985 仅令牌化，色值不动）。 */
.dv-pane .dv-line.is-del > .dv-num,
.dv-pane .dv-line.is-del > .dv-sign {
  background-color: var(--code-bg);
  background-image: linear-gradient(var(--diff-del-bg), var(--diff-del-bg));
}
.dv-pane .dv-line.is-add > .dv-num,
.dv-pane .dv-line.is-add > .dv-sign {
  background-color: var(--code-bg);
  background-image: linear-gradient(var(--diff-add-bg), var(--diff-add-bg));
}
/* 对侧缺席的空行（单侧新增 / 删除的对面）：淡中性 tint——看出"这一侧没有对应行"。
   bg-inset 实底太重会夺焦点（cr-1837 用户反馈），改 text-1 低 α（双主题随令牌走） */
.dv-line.is-empty {
  background: rgba(var(--text-1-rgb), 0.05);
}
.dv-line.is-empty > .dv-num,
.dv-line.is-empty > .dv-sign {
  background: transparent; /* sticky 盒不吃 code-bg——让空行 tint 贯通 */
}
/* 增删行：语义由行底 tint + 符号列承载，正文回归码色 */
.is-add {
  background: var(--diff-add-bg);
}
.is-add .dv-sign {
  color: var(--ok);
}
.is-del {
  background: var(--diff-del-bg);
}
.is-del .dv-sign {
  color: var(--err);
}
.is-add .dv-text,
.is-del .dv-text {
  color: var(--code-text);
}
.is-sep .dv-text,
.is-more .dv-text {
  color: var(--text-3);
  font-style: italic;
}
/* 行内变更区间（cr-1832）：叠在语法 span 之上的第二层——行 tint（α 0.18）之上再铺一层
   同语义色 α 0.30，叠出「加深一档」；字色不动。
   曾试 multiply（cr-1833）：区间底先半透明叠在行 tint 上、再乘行底——亮色下 del 行
   区间乘成深红块（cr-1840 F12 实证，两层叠加 ≈ .63 再 multiply）；暗色下更是吞字
   （cr-1834）。它要换的「token 色相保留」不值这个代价——normal 混合下语法 span 的
   字色本来就原样透出。明暗同 α（实测两主题皆可辨）。 */
.dv :deep(.dv-chg) {
  border-radius: 2px;
  background: var(--diff-del-mark);
}
.dv-line.is-add :deep(.dv-chg) {
  background: var(--diff-add-mark);
}




/* 双栏渐进显示按钮（cr-1836）：横跨两容器之上、贴底常驻（.dv-split 内 grid 单列——
   两 pane 各自滚动，按钮不随任一侧滚走） */
.dv-split {
  grid-template-rows: minmax(0, 1fr) auto;
}
.dv-split > .dv-pane {
  grid-row: 1;
}
.dv-split > .dv-pane-new {
  grid-column: 2;
}
.dv-split-more {
  grid-row: 2;
  grid-column: 1 / -1;
}
/* 渐进显示提示行（cr-1832）：可点显示全部——非静默截断；按钮重置后沿用行排版 */
.dv-more {
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dv-more:hover {
  background: var(--bg-hover);
}
.dv-more:hover .dv-text {
  color: var(--text-2);
}
</style>
