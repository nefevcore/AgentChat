<script setup lang="ts">
// ============================================================
// client/SessionSearchModal.vue —— 会话全文搜索弹层（会话列表搜索框「扩展」入口）
//
// 居中弹层搜索栏：输入即搜（300ms 防抖），经 singles/search 扫全部会话的
// 账本文本（发言 / 口述 / 思考——哪些字段算内容归服务端单源），结果按会话
// 聚合：标题行 + 最新在前的 ≤3 条命中片段（关键词高亮）。↑↓ 移动、Enter
// 进入、Esc 关闭（Modal 自带）；点选即发 select——导航归 SessionList.
// selectSingle（清 Agent / 群选中、退覆盖层、窄屏 push），弹层不重复持有。
// 扫描是全量 IO（千级会话秒级）：状态行常驻（扫描中 / N 个会话命中 / 无命中 /
// 失败就地呈现），扫描中旧结果留住降透明（不闪空）；改词丢弃迟到结果（序号判）。
// ============================================================
import { ref, computed, watch, nextTick, onUnmounted } from 'vue';
import { Modal, Icon, IconAction, BusyRing, StarAvatar, formatRelativeTime, starColor } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useThemeStore } from 'ac-client-ui-theme/client/api';
import type { SingleSearchHit, SingleSearchSnippet } from './index.ts';

const props = defineProps<{
  visible: boolean;
  /** 打开时预填的关键词（会话列表搜索框当前值——「扩展」= 把标题搜索扩到内容） */
  initialQuery?: string;
}>();
const emit = defineEmits<{ close: []; select: [id: string] }>();

const singlesBoard = useClientContext()?.singleBoard ?? null;
const roster = useRosterCore();
const themeStore = useThemeStore();

const inputEl = ref<HTMLInputElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const query = ref('');
const hits = ref<SingleSearchHit[]>([]);
const busy = ref(false);
const error = ref('');
const truncated = ref(false);
/** 键盘光标（结果行下标） */
const active = ref(0);
let timer: ReturnType<typeof setTimeout> | null = null;
let seq = 0; // 在途搜索序号：改词 / 关闭即递增，迟到结果按序丢弃

function reset(): void {
  if (timer !== null) { clearTimeout(timer); timer = null; }
  seq++;
  hits.value = [];
  busy.value = false;
  error.value = '';
  truncated.value = false;
  active.value = 0;
}

// 每次翻开重置（导航态不留跨次——EntryPickerModal 同款），预填当前关键词并聚焦
watch(() => props.visible, async (v) => {
  if (!v) { reset(); return; }
  reset();
  query.value = props.initialQuery ?? '';
  await nextTick();
  inputEl.value?.focus();
  inputEl.value?.select();
}, { immediate: true });
onUnmounted(() => { if (timer !== null) clearTimeout(timer); });

watch(query, (q) => {
  if (timer !== null) clearTimeout(timer);
  active.value = 0;
  const kw = q.trim();
  if (kw === '') { reset(); return; }
  busy.value = true;
  error.value = '';
  timer = setTimeout(() => { timer = null; void run(kw); }, 300);
});

async function run(kw: string): Promise<void> {
  const my = ++seq;
  const r = await singlesBoard?.searchContent(kw) ?? { hits: [], scanned: 0, truncated: false };
  if (my !== seq) return; // 已改词 / 已关闭
  hits.value = r.hits;
  busy.value = false;
  error.value = r.error ?? '';
  truncated.value = r.truncated;
  active.value = 0;
  listEl.value?.scrollTo({ top: 0 });
}

const status = computed((): { kind: 'busy' | 'error' | 'hint' | 'empty' | 'count'; text: string } => {
  if (error.value !== '') return { kind: 'error', text: '搜索失败：' + error.value };
  if (busy.value) return { kind: 'busy', text: '正在扫描全部会话的内容…' };
  const kw = query.value.trim();
  if (kw === '') return { kind: 'hint', text: '输入关键词，搜索全部会话的消息正文（含口述与思考）' };
  if (hits.value.length === 0) return { kind: 'empty', text: '没有会话内容匹配「' + kw + '」' };
  return { kind: 'count', text: hits.value.length + ' 个会话命中' + (truncated.value ? '（只列出最近的；换个更具体的词可缩小范围）' : '') };
});

/** 标题解析与列表行同源（board.titleOf） */
function titleOf(h: SingleSearchHit): string {
  return singlesBoard?.titleOf(h.single, (id) => roster.getAgentName(id) || id) ?? h.single.title ?? h.single.id;
}
function agentNameOf(h: SingleSearchHit): string {
  return h.single.agentId ? (roster.getAgentName(h.single.agentId) || h.single.agentId) : (roster.defaultPreset.value?.label || '标准');
}
function colorOf(id: string): string { return starColor(id, themeStore.theme === 'dark' ? 'nebula' : 'aurora'); }
function timeOf(v: string | undefined): string {
  const n = v !== undefined ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? formatRelativeTime(n) : '';
}
/** 片段来源标签：用户发言 / Agent 回复（口述——末步即终稿）/ 思考 */
function roleLabel(s: SingleSearchSnippet): string {
  if (s.role === 'user') return '我';
  return s.kind === 'reasoning' ? '思考' : '回复';
}
function escapeRegex(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** 片段按当前关键词（大小写不敏感）切段——命中段由模板高亮 */
function partsOf(text: string): Array<{ text: string; hit: boolean }> {
  const kw = query.value.trim();
  if (kw === '') return [{ text, hit: false }];
  const out: Array<{ text: string; hit: boolean }> = [];
  const re = new RegExp(escapeRegex(kw), 'gi');
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index;
    if (i > last) out.push({ text: text.slice(last, i), hit: false });
    out.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

function move(delta: number): void {
  if (hits.value.length === 0) return;
  active.value = (active.value + delta + hits.value.length) % hits.value.length;
  listEl.value?.children[active.value]?.scrollIntoView({ block: 'nearest' });
}
function pick(i: number): void {
  const h = hits.value.at(i);
  if (h !== undefined) emit('select', h.single.id);
}
</script>

<template>
  <Modal :visible="visible" title="搜索会话内容" :width="680" height="min(72vh, 620px)" @close="emit('close')">
    <template #head-extra>标题之外——扫全部会话的消息正文</template>
    <div class="ssr">
      <div class="ssr-input-row">
        <Icon class="ssr-input-icon" name="search" :size="16" />
        <input ref="inputEl" v-model="query" type="text" class="ssr-input" placeholder="搜索全部会话的消息、口述与思考…"
          autocomplete="off" spellcheck="false" role="combobox" aria-label="搜索全部会话内容" aria-controls="ssr-list"
          :aria-expanded="hits.length > 0" aria-autocomplete="list"
          @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="pick(active)" />
        <IconAction class="ssr-clear" icon="x" :size="14" label="清空" :disabled="query === ''" @click="query = ''; inputEl?.focus()" />
      </div>
      <div class="ssr-status" :class="'is-' + status.kind" role="status">
        <BusyRing v-if="busy" :size="12" />
        <span>{{ status.text }}</span>
      </div>
      <div id="ssr-list" ref="listEl" class="ssr-list" role="listbox" aria-label="搜索结果" :class="{ 'is-stale': busy }">
        <div v-for="(h, i) in hits" :key="h.single.id" class="ssr-item ui-row" :class="{ 'is-selected': i === active }"
          role="option" :aria-selected="i === active"
          :title="titleOf(h) + ' · ' + agentNameOf(h) + ' · ' + timeOf(h.single.lastActivity ?? h.single.updatedAt)"
          @click="pick(i)" @mousemove="active = i">
          <div class="ssr-avatar"><StarAvatar :src="roster.getAgentAvatar(h.single.agentId)" :name="agentNameOf(h)" :size="18" :color="colorOf(h.single.agentId)" fallback-icon="bot" plain-fallback /></div>
          <div class="ssr-body">
            <div class="ssr-head">
              <span class="ssr-title">{{ titleOf(h) }}</span>
              <span class="ssr-meta">{{ agentNameOf(h) }} · {{ timeOf(h.single.lastActivity ?? h.single.updatedAt) }} · {{ h.count }} 处</span>
            </div>
            <div v-for="(s, j) in h.snippets" :key="j" class="ssr-snippet">
              <span class="ssr-role" :class="s.role">{{ roleLabel(s) }}</span>
              <span class="ssr-text"><template v-for="(p, k) in partsOf(s.snippet)" :key="k"><mark v-if="p.hit" class="ssr-hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
/* 弹层体：搜索栏 / 状态行常驻在上，结果区滚动（Modal 定高——切换内容高度不跳变） */
.ssr{display:flex;flex-direction:column;flex:1;min-height:0;padding:var(--space-3) var(--space-4)}
.ssr-input-row{position:relative;display:flex;align-items:center;flex-shrink:0}
.ssr-input-icon{position:absolute;left:11px;color:var(--text-3);pointer-events:none}
/* 搜索栏：一档大于工具栏搜索框（弹层主控件——kit Input 同语系：边框形态、焦点主色 + 3px 光晕） */
.ssr-input{flex:1;min-width:0;height:var(--ctl-h-lg);padding:0 40px 0 34px;border:1px solid var(--line);border-radius:var(--r-md);background:transparent;color:var(--text-1);font-size:var(--fs-lg);font-family:var(--font-ui);outline:none;transition:border-color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out)}
.ssr-input:focus{border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-light)}
.ssr-clear{position:absolute;right:9px}
.ssr-status{display:flex;align-items:center;gap:6px;min-height:22px;padding:var(--space-1) 2px var(--space-1);font-size:var(--fs-sm);color:var(--text-3)}
.ssr-status.is-error{color:var(--err)}
.ssr-list{flex:1;min-height:0;overflow-y:auto;padding:1px 0;transition:opacity var(--dur-base) var(--ease-out)}
/* 扫描中旧结果留住降透明（不闪空） */
.ssr-list.is-stale{opacity:.55}
/* 结果行：kit .ui-row 底（hover / 选中态归 kit）——头像 + 标题行 + 片段列表 */
.ssr-item{display:flex;align-items:flex-start;gap:10px;padding:var(--space-2) 10px;cursor:pointer;margin-bottom:2px}
.ssr-avatar{flex-shrink:0;margin-top:1px}
.ssr-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.ssr-head{display:flex;align-items:baseline;gap:8px;min-width:0}
.ssr-title{font-size:var(--fs-md);font-weight:600;color:var(--text-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ssr-meta{flex-shrink:0;font-size:var(--fs-xs);color:var(--text-3)}
/* 片段：来源胶囊（我 / 回复 / 思考）+ 两行省略正文；命中段主色浅底 */
.ssr-snippet{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:var(--fs-sm);line-height:18px}
.ssr-role{flex-shrink:0;min-width:26px;text-align:center;padding:0 5px;border-radius:var(--r-full);font-size:var(--fs-2xs);line-height:16px;background:var(--bg-inset);color:var(--text-3)}
.ssr-role.user{background:var(--primary-light);color:var(--text-2)}
.ssr-text{flex:1;min-width:0;color:var(--text-2);overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;word-break:break-word}
.ssr-hit{background:var(--primary-light);color:var(--text-1);border-radius:2px;padding:0 1px}
</style>
