<script setup lang="ts">
// ============================================================
// client/SystemPromptPanel.vue —— System Prompt aux 选区面板
//（A1：对照会话阅读，边聊边看 prompt；入口 = 辅助活动栏 rail——
// 会话头按钮已撤 cr-244〔冗余〕）
//
// 数据：chatStore systemPrompt 族。当选兜底请求覆盖 rail 直开场景
// （选区激活且无内容时补一次）；keepAlive 语义：内容常驻，切换会话
// 时由目标切换 watch 清空重取。
//
// cr-1802 改版——预览升级为「组成透视」：
//   · agents/system-prompt 回执携带段清单（name / order / owner / text）
//   · 两种呈现：全文（单块文本 + 行级轻着色）/ 组成（按段折叠 + 来源行 +
//     token 占比条）；拦截链整体改写或旧宿主回执时 sections 为空 → 只呈现
//     全文（切换钮隐藏）。
//   · 行级着色只分色不改字节——复制出去的仍是精确全文。
//   · 复制反馈收回面板局部（chatStore.copyFeedback 退役——它只剩本面板消费）。
//
// cr-1992 引导归位——第三视图「工具面」：工具 schema 与 system prompt 是两个独立的模型
// 输入面（schema 走 request.tools → provider tools[]，不进 system），此前前端没有任何面
// 展示 schema 正文、TokenGauge 只拿它算 token 数——纪律塞进 schema 就成了预览盲区。
// 现归位：行为纪律住 PromptSection（组成视图可审），schema 只留选型 + 调用语义，并由本视图
// 按工具折叠呈现（数据 = agents/tool-defs 模型面：摘要 + 参数首分句，与真 run 同口径压缩
// cr-1819；全文经 help 工具按需取回，不在此呈现）。
// ============================================================
import { computed, ref, watch } from 'vue';
import { BusyRing, Icon, IconAction, Segmented, Tooltip } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useChatStore } from './chatStore.ts';
import type { SystemPromptSection } from './chat-core.ts';
import { estimateTokens, fmtTokenCount } from './tokens.ts';
import { toolRowsOf } from './promptTools.ts';

const ctx = useClientContext();
const roster = useRosterCore();
const singlesBoard = ctx?.singleBoard;
const ui = useUiStore();
const chatStore = useChatStore();

/** 群成员下钻（cr-1328 P4a / cr-1750 头部下拉）：ui.pairView 携群上下文
 *（members 非空 = 从群进入的只读视角；真实 agent 对无此字段）。a = gid、
 *  b = 所下钻成员。 */
const drill = computed<{ gid: string; member: string; label?: string } | null>(() => {
  const pv = ui.pairView;
  return pv && pv.members && pv.members.length > 0 ? { gid: pv.a, member: pv.b, label: pv.label } : null;
});
const groupsFace = computed(() => ctx?.groups as
  | { activeGroupId: { value: string }; groups: { value: Array<{ group_id: string; participants: string[] }> } }
  | undefined);
/** 当前会话目标 Agent（与会话头 headerAgentId 同款解析：single 承载
 *  Agent 优先，回落活跃 1v1 Agent；群成员下钻 = 所下钻成员（cr-1802 修：
 *  此前恒取首成员，头部切成员轨迹面板不跟随）；群 IM 视角 = 代表成员
 *  〔首成员——cr-4 群主退役〕。 */
const agentId = computed(() => {
  const sid = singlesBoard?.activeSingleId.value;
  if (sid) {
    const meta = singlesBoard.singles.value.find((s) => s.id === sid);
    return meta?.agentId || roster.defaultPresetId.value;
  }
  const d = drill.value;
  if (d) return d.member;
  const groups = groupsFace.value;
  const gid = groups?.activeGroupId.value;
  if (gid) {
    const g = groups.groups.value.find((r) => r.group_id === gid);
    return g?.participants[0] || null;
  }
  return roster.activeAgentId.value || null;
});
/** 群视角会话键：下钻 = gid~member 原序（成员恒最右——useConversationHistory
 *  同推导，服务端按该键解析该成员的会话域装配）；群 IM = gid。 */
const groupConversationId = computed(() => {
  const d = drill.value;
  if (d) return d.gid + '~' + d.member;
  return groupsFace.value?.activeGroupId.value || null;
});
const agentName = computed(() => {
  const id = agentId.value;
  return id ? (roster.getAgentName(id) || id) : '';
});
/** 标题徽章：群 IM 视角 / 成员下钻（带群名） */
const viewBadge = computed(() => {
  const d = drill.value;
  if (d) return d.label ? '成员视角 · ' + d.label : '成员视角';
  return groupsFace.value?.activeGroupId.value ? '群成员视角' : '';
});
const inGroupView = computed(() => !agentId.value && !!groupsFace.value?.activeGroupId.value);

/** 按当前视角发起请求（群带 gid） */
function requestForView() {
  const id = agentId.value;
  if (!id) return;
  if (groupConversationId.value) chatStore.requestSystemPrompt(id, { conversationId: groupConversationId.value });
  else chatStore.requestSystemPrompt(id);
}
/** 工具面请求（cr-1992）：target / 会话键推导同 requestForView；toolDefs 是 chatStore
 *  全局态（TokenGauge 亦写）——每次进面 / 刷新重取，不信任可能属别的 Agent 的存量 */
function requestToolsForView() {
  const id = agentId.value;
  if (!id) return;
  if (groupConversationId.value) chatStore.requestToolDefs(id, { conversationId: groupConversationId.value });
  else chatStore.requestToolDefs(id);
}
/** 刷新钮：system prompt 恒重取；工具面视图下连工具定义一起重取 */
function refreshAll() {
  requestForView();
  if (view.value === 'tools') requestToolsForView();
}

/** 会话工具调用模式变化（ChatInput 写口 bump——run 间隙生效）→ 重取： */
watch(() => chatStore.convToolMode, () => {
  if (agentId.value) requestForView();
});

/** 选区激活时兜底请求（rail 直开场景——内容请求唯一入口） */
watch(() => [ui.auxPanel, ui.auxVisible, agentId.value, groupConversationId.value] as const, ([panel, visible]) => {
  if (panel === 'prompt' && visible && agentId.value && !chatStore.systemPromptContent
    && !chatStore.systemPromptLoading && !chatStore.systemPromptError) {
    requestForView();
  }
}, { immediate: true });

/** 目标切换（会话切换）→ 内容清空重取（旧 Agent 的 prompt 不残留） */
watch(() => [agentId.value, groupConversationId.value] as const, ([id, gid], old) => {
  if ((id !== old[0] || gid !== old[1]) && id) {
    chatStore.clearSystemPrompt();
    requestForView();
  }
});

// ── 呈现模式：'text' 全文 / 'sections' 组成 / 'tools' 工具面（cr-1992）──
type ViewMode = 'text' | 'sections' | 'tools';
const sections = computed<SystemPromptSection[]>(() => chatStore.systemPromptSections);
/** 段清单可用（拦截链未整体改写且宿主为 cr-1802+）——否则只能看全文 */
const sectionsAvailable = computed(() => sections.value.length > 0);
/** 用户显式选择（null = 未选）。生效视图 = 显式选择 ?? 缺省：段清单可用 → 组成
 *  视图（用户裁决：打开先看结构），不可用 → 全文。加载中 sections 为空时不会把
 *  缺省锁死成全文（此前 immediate watch 在挂载瞬间把 view 永久写成 text）。
 *  cr-1992 加「工具面」：只经显式选择进入（不参与缺省推导——缺省仍是先看 prompt 结构）。 */
const userView = ref<ViewMode | null>(null);
const view = computed<ViewMode>(() => userView.value ?? (sectionsAvailable.value ? 'sections' : 'text'));
const viewItems = computed(() => [
  { id: 'text', label: '全文' },
  { id: 'sections', label: '组成', disabled: !sectionsAvailable.value },
  { id: 'tools', label: '工具面' },
]);
function setView(mode: string) {
  userView.value = mode as ViewMode;
}

/** 段级派生：token 估算 + 占比（展示口径与 TokenGauge 固定开销拆分一致） */
interface SectionRow { sec: SystemPromptSection; tokens: number; pct: number }
const sectionRows = computed<SectionRow[]>(() => {
  const total = sections.value.reduce((n, s) => n + estimateTokens(s.text), 0);
  return sections.value.map((sec) => {
    const tokens = estimateTokens(sec.text);
    return { sec, tokens, pct: total > 0 ? Math.round((tokens / total) * 100) : 0 };
  });
});
/** 折叠态：null = 缺省全折叠（用户裁决：先看结构再展开）；非 null = 用户已操作，
 *  按段名记显式集合。新内容到达（会话切换）回缺省全折叠——旧 Agent 的段名不残留。 */
const collapsed = ref<Set<string> | null>(null);
watch(sectionsAvailable, (ok) => { if (ok) collapsed.value = null; });
function toggleSection(name: string) {
  const cur = collapsed.value ?? new Set(sectionRows.value.map((r) => r.sec.name));
  const next = new Set(cur);
  if (next.has(name)) next.delete(name); else next.add(name);
  collapsed.value = next;
}
function isCollapsed(name: string): boolean {
  return collapsed.value === null || collapsed.value.has(name);
}
/** 全部折叠 / 全部展开（至少一段折叠时 = 全展开动作）——组成 / 工具面两视图共用（各折叠各的集合） */
const anyCollapsed = computed(() => view.value === 'tools'
  ? toolRows.value.some((r) => isToolCollapsed(r.name))
  : sectionRows.value.some((r) => isCollapsed(r.sec.name)));
function toggleAll() {
  if (view.value === 'tools') toolCollapsed.value = toolRows.value.some((r) => isToolCollapsed(r.name)) ? new Set() : null;
  else collapsed.value = anyCollapsed.value ? new Set() : null;
}

// ── 工具面视图（cr-1992）：agents/tool-defs 模型面按工具折叠 + 参数表——行派生住 promptTools.ts（纯函数可单测）──
const toolRows = computed(() => toolRowsOf(chatStore.toolDefs));
const toolTokensTotal = computed(() => toolRows.value.reduce((n, r) => n + r.tokens, 0));
/** 工具折叠态（缺省全折叠——先看面有哪些工具，再按需展开参数表） */
const toolCollapsed = ref<Set<string> | null>(null);
watch(toolRows, () => { toolCollapsed.value = null; });
function toggleTool(name: string) {
  const cur = toolCollapsed.value ?? new Set(toolRows.value.map((r) => r.name));
  const next = new Set(cur);
  if (next.has(name)) next.delete(name); else next.add(name);
  toolCollapsed.value = next;
}
function isToolCollapsed(name: string): boolean {
  return toolCollapsed.value === null || toolCollapsed.value.has(name);
}
/** 进入工具面即拉取（显式选择才进——缺省视图不付这笔请求） */
watch(view, (mode) => { if (mode === 'tools') requestToolsForView(); });

// ── 全文行级着色（纯分色：文本字节不动） ──
type LineKind = 'tag' | 'heading' | 'label' | 'body' | 'blank';
interface PromptLine { kind: LineKind; text: string; label?: string; body?: string }
const TAG_LINE = /^<\/?[a-zA-Z][\w-]*>$/;
const HEADING = /^#{1,6} \S/;
const LABEL_LEAD = /^\[([^\]]{1,24})\](.*)$/;
/** 行分类（纯分色：text 保留整行原文，label 行另带拆出的标签 / 正文供模板分 span 渲染） */
const lines = computed<PromptLine[]>(() => {
  const raw = chatStore.systemPromptContent;
  if (raw === '') return [];
  return raw.split('\n').map((text): PromptLine => {
    if (TAG_LINE.test(text.trim())) return { kind: 'tag', text };
    if (HEADING.test(text)) return { kind: 'heading', text };
    const m = LABEL_LEAD.exec(text);
    if (m !== null) return { kind: 'label', text, label: '[' + m[1] + ']', body: m[2] };
    return text.trim() === '' ? { kind: 'blank', text } : { kind: 'body', text };
  });
});
const totalTokens = computed(() => estimateTokens(chatStore.systemPromptContent));
const charCount = computed(() => chatStore.systemPromptContent.length.toLocaleString('en-US'));

// ── 复制（反馈面板局部——cr-1802 自 chatStore.copyFeedback 收回） ──
const copied = ref<'' | 'all' | string>('');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
async function copyText(text: string, key: 'all' | string): Promise<void> {
  try {
    if (window.isSecureContext) await navigator.clipboard.writeText(text);
    else fallbackCopy(text);
    copied.value = key;
    if (copyTimer !== null) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = ''; }, 2000);
  } catch { /* 剪贴板不可用——静默 */ }
}
function fallbackCopy(text: string) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error('execCommand copy failed');
}

/** 段来源行展示：owner 去 ac- 前缀（「来自 ac-persona 行」→ persona）；CALLER =
 *  调用方前缀；其余 owner 缺席 = cr-1802 前物化的存量快照（注册段恒有 owner） */
function ownerLabel(owner: string | null, name: string): string {
  if (owner !== null) return owner.replace(/^ac-/, '');
  return name === 'CALLER' ? '调用方前缀' : '快照';
}
/** 段名 → 中文可读名（核心惯例段；动态段回落段名本身） */
const SECTION_LABEL: Record<string, string> = {
  CALLER: '调用方前缀',
  PERSONA: '人格',
  SUBAGENT_CONTEXT: '子 Agent 身份语境',
  CONVERSATION: '会话上下文',
  ENV_HOST: '宿主环境',
  ENV_MODEL: '模型能力',
  ENV_APPROVAL: '审批档位',
  ENV_WORKDIR: '工作目录',
  ENV_PLATFORM: '平台环境',
  GUIDELINES_SHELL: '命令执行',
  GUIDELINES_RESTART: '安全重启',
  GUIDELINES_JOBS: '后台任务',
  GUIDELINES_FS: '文件操作',
  GUIDELINES_BROWSER: '浏览器',
  GUIDELINES_TIMER: '定时任务',
  DIRECT_IM_CONTRACT: 'IM 直答契约',
  REFERENCE_AGENT: 'Agent 引用',
  GUIDELINES_ASK: '不可逆操作',
  GUIDELINES_GOAL: '目标与待办',
  GUIDELINES_TODO: '待办清单',
  GUIDELINES_PTC: '程序化纪律',
  GUIDELINES_WEB: '网络结果',
  GUIDELINES_SUBAGENT: '子 Agent 委派',
  REFERENCE_FS: '文件引用',
  REFERENCE_SESSION: '会话引用',
  TERMINOLOGY: '术语约定',
  CONDUCT: '行为规范',
  PTC_SDK: '程序化 SDK',
};
function sectionLabel(name: string): string {
  return SECTION_LABEL[name] ?? name;
}
</script>

<template>
  <div class="spp-panel">
    <div class="spp-head">
      <span class="spp-title">System Prompt</span>
      <span class="spp-sub">{{ agentName || '未选择' }}</span>
      <Segmented :items="viewItems" :model-value="view" @update:model-value="setView" />
      <span v-if="viewBadge" class="ui-badge info">{{ viewBadge }}</span>
      <div class="spp-actions">
        <Tooltip text="刷新（重新组装当前 Agent 提示词；工具面视图下连工具定义一起重取）" placement="bottom">
          <IconAction icon="refresh-cw" label="刷新（重新组装当前 Agent 提示词）" :disabled="chatStore.systemPromptLoading || !agentId" @click="refreshAll()">
            <template #icon><BusyRing v-if="chatStore.systemPromptLoading" :size="13" /><Icon v-else name="refresh-cw" :size="14" /></template>
          </IconAction>
        </Tooltip>
        <Tooltip v-if="chatStore.systemPromptContent" :text="copied === 'all' ? '已复制' : '复制全文'" placement="bottom">
          <IconAction :icon="copied === 'all' ? 'check' : 'copy'" label="复制全文" :class="{ ok: copied === 'all' }" @click="copyText(chatStore.systemPromptContent, 'all')" />
        </Tooltip>
      </div>
    </div>

    <div v-if="(view === 'sections' && sectionsAvailable) || view === 'tools'" class="spp-toolbar">
      <button class="spp-fold-all" type="button" @click="toggleAll">{{ anyCollapsed ? '全部展开' : '全部折叠' }}</button>
      <span class="spp-toolbar-meta">{{ view === 'tools' ? toolRows.length + ' 个工具' : sections.length + ' 段' }}</span>
    </div>

    <div class="spp-body">
      <div v-if="inGroupView && view !== 'tools'" class="spp-empty">群聊无单一 System Prompt——切换到 1v1 或独立会话查看</div>
      <template v-else>
        <!-- 工具面视图（cr-1992）：schema 面独立于 system prompt——按工具折叠 + 参数表 -->
        <template v-if="view === 'tools'">
          <div v-if="chatStore.toolDefsLoading" class="spp-state"><BusyRing :size="13" /><span>正在拉取工具面…</span></div>
          <div v-else-if="toolRows.length === 0" class="spp-empty">工具面为空（tc-none 会话 / 未装配工具行）——程序化会话的 LLM 面只有 run_code 入口，其余工具见「程序化 SDK」段</div>
          <section v-for="row in toolRows" :key="row.name" class="spp-sec" :class="{ collapsed: isToolCollapsed(row.name) }">
            <div class="spp-sec-head" role="button" tabindex="0" :aria-expanded="!isToolCollapsed(row.name)" @click="toggleTool(row.name)" @keydown.enter.prevent="toggleTool(row.name)" @keydown.space.prevent="toggleTool(row.name)">
              <Icon name="chevron-down" :size="12" class="spp-sec-chevron" />
              <span class="spp-sec-name spp-tool-name">{{ row.name }}</span>
              <span class="spp-tool-desc" :title="row.description">{{ row.description }}</span>
              <span class="spp-sec-tokens">{{ fmtTokenCount(row.tokens) }} tok</span>
            </div>
            <div v-show="!isToolCollapsed(row.name)" class="spp-tool-body">
              <p v-if="row.description" class="spp-tool-full">{{ row.description }}</p>
              <table v-if="row.params.length > 0" class="spp-params">
                <thead><tr><th>参数</th><th>类型</th><th>说明</th></tr></thead>
                <tbody>
                  <tr v-for="p in row.params" :key="p.name">
                    <td class="spp-param-name">{{ p.name }}<span v-if="p.required" class="spp-req" title="必填">★</span></td>
                    <td class="spp-param-type">{{ p.type }}</td>
                    <td>{{ p.description }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
        <div v-else-if="chatStore.systemPromptLoading" class="spp-state"><BusyRing :size="13" /><span>正在组装 System Prompt…</span></div>
        <div v-else-if="chatStore.systemPromptError" class="spp-error">
          <div>{{ chatStore.systemPromptError }}</div>
          <button class="spp-retry" type="button" @click="requestForView()">点此重试</button>
        </div>
        <!-- 组成视图：按段折叠 + 来源行 + token 占比 -->
        <template v-else-if="sectionsAvailable && view === 'sections'">
          <section v-for="row in sectionRows" :key="row.sec.name" class="spp-sec" :class="{ collapsed: isCollapsed(row.sec.name) }">
            <!-- 段头 = div[role=button]（内含 IconAction 复制钮——button 不可嵌套 button） -->
            <div class="spp-sec-head" role="button" tabindex="0" :aria-expanded="!isCollapsed(row.sec.name)" @click="toggleSection(row.sec.name)" @keydown.enter.prevent="toggleSection(row.sec.name)" @keydown.space.prevent="toggleSection(row.sec.name)">
              <Icon name="chevron-down" :size="12" class="spp-sec-chevron" />
              <span class="spp-sec-name">{{ sectionLabel(row.sec.name) }}</span>
              <span class="ui-badge kind spp-sec-owner">{{ ownerLabel(row.sec.owner, row.sec.name) }}</span>
              <span class="spp-sec-tokens">{{ fmtTokenCount(row.tokens) }} tok</span>
              <span class="spp-sec-bar" aria-hidden="true"><i :style="{ width: row.pct + '%' }" /></span>
              <span class="spp-sec-pct">{{ row.pct }}%</span>
              <IconAction :icon="copied === row.sec.name ? 'check' : 'copy'" label="复制本段" :class="{ ok: copied === row.sec.name }" @click="copyText(row.sec.text, row.sec.name)" />
            </div>
            <pre v-show="!isCollapsed(row.sec.name)" class="spp-sec-text">{{ row.sec.text }}</pre>
          </section>
        </template>
        <!-- 全文视图：单块文本 + 行级轻着色 -->
        <div v-else-if="chatStore.systemPromptContent" class="spp-content" role="document">
          <template v-for="(line, i) in lines" :key="i">
            <div v-if="line.kind === 'blank'" class="spp-blank" />
            <div v-else-if="line.kind === 'label'" class="spp-line label"><span class="spp-label">{{ line.label }}</span><span class="spp-line-body">{{ line.body }}</span></div>
            <div v-else class="spp-line" :class="line.kind">{{ line.text }}</div>
          </template>
        </div>
        <div v-else class="spp-empty">{{ groupConversationId ? '群成员未解析——请检查群成员配置' : agentId ? '点击右上刷新组装当前 Agent 的完整提示词' : '在主侧边栏选择一个 Agent 后查看其 System Prompt' }}</div>
      </template>
    </div>

    <div v-if="view === 'tools'" class="spp-foot">
      {{ toolRows.length }} 个工具 · ≈ {{ fmtTokenCount(toolTokensTotal) }} tokens
      <span class="spp-foot-note">· 模型面 = 摘要 + 参数首分句（与真 run 同口径压缩）；用法全文经 help 按需取回</span>
    </div>
    <div v-else-if="chatStore.systemPromptContent" class="spp-foot">
      {{ charCount }} 字符 · ≈ {{ fmtTokenCount(totalTokens) }} tokens
      <span v-if="chatStore.systemPromptContent && !sectionsAvailable" class="spp-foot-note">· 段清单不可用（拦截链改写或宿主旧版）</span>
    </div>
  </div>
</template>

<style scoped>
.spp-panel {
  display: flex; flex-direction: column;
  height: 100%; min-width: 0; overflow: hidden;
  background: var(--bg-base);
}
.spp-head {
  display: flex; align-items: center; gap: var(--space-2);
  height: var(--layout-header-height, 48px); padding: 0 16px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.spp-title { font-size: var(--fs-md); font-weight: 600; flex-shrink: 0; }
.spp-sub { font-size: var(--fs-2xs); color: var(--text-3); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spp-actions { display: flex; gap: 2px; flex-shrink: 0; }
.spp-actions :deep(.ui-icon-action.on) { color: var(--primary); background: var(--primary-light); }
.spp-actions :deep(.ui-icon-action.ok) { color: var(--ok); }

/* 组成视图工具行：全部折叠 / 段数 */
.spp-toolbar {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-1) 10px var(--space-1) 14px; flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}
.spp-fold-all {
  min-height: var(--hit-min); padding: 0 var(--space-2);
  border: none; border-radius: var(--r-sm); background: transparent;
  color: var(--primary-strong); font-size: var(--fs-xs); cursor: pointer;
}
.spp-fold-all:hover { background: var(--bg-hover); }
.spp-toolbar-meta { margin-left: auto; font-size: var(--fs-2xs); color: var(--text-3); font-family: var(--font-mono); }

.spp-body { flex: 1; min-height: 0; overflow: auto; }

/* ── 组成视图：段块 ── */
.spp-sec { border-bottom: 1px solid var(--line); }
.spp-sec:last-child { border-bottom: none; }
.spp-sec-head {
  display: flex; align-items: center; gap: var(--space-2); width: 100%;
  min-height: 32px; padding: var(--space-1) 10px var(--space-1) 6px;
  text-align: left; cursor: pointer;
  color: var(--text-1); font: inherit;
}
.spp-sec-head:hover { background: var(--bg-hover); }
.spp-sec-head:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: calc(-1 * var(--focus-ring-offset)); }
.spp-sec-head :deep(.ui-icon-action.ok) { color: var(--ok); }
.spp-sec-chevron { flex-shrink: 0; color: var(--text-3); transition: transform var(--dur-fast) var(--ease-out); }
.spp-sec.collapsed .spp-sec-chevron { transform: rotate(-90deg); }
.spp-sec-name { font-size: var(--fs-sm); font-weight: 600; flex-shrink: 0; }
.spp-sec-owner { flex-shrink: 0; }
.spp-sec-tokens { margin-left: auto; font-size: var(--fs-2xs); color: var(--text-3); font-family: var(--font-mono); flex-shrink: 0; }
.spp-sec-bar { width: 56px; height: 4px; border-radius: var(--r-full); background: var(--bg-inset); overflow: hidden; flex-shrink: 0; }
.spp-sec-bar i { display: block; height: 100%; background: var(--primary); border-radius: inherit; transition: width var(--dur-base) var(--ease-out); }
.spp-sec-pct { width: 36px; text-align: right; font-size: var(--fs-2xs); color: var(--text-3); font-family: var(--font-mono); flex-shrink: 0; }
.spp-sec-text {
  margin: 0; padding: var(--space-1) 16px var(--space-3) 24px;
  font-size: var(--fs-sm); line-height: 1.7;
  font-family: var(--font-mono);
  white-space: pre-wrap; word-break: break-word;
  color: var(--text-1);
}

/* ── 工具面视图（cr-1992）：工具行摘要省略 + 参数表 ── */
.spp-tool-name { font-family: var(--font-mono); font-size: var(--fs-xs); }
.spp-tool-desc { flex: 1; min-width: 0; margin-left: var(--space-2); font-size: var(--fs-2xs); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spp-tool-body { padding: var(--space-1) 16px var(--space-3) 24px; }
.spp-tool-full { margin: 0 0 var(--space-2); font-size: var(--fs-sm); line-height: 1.7; color: var(--text-1); white-space: pre-wrap; word-break: break-word; }
.spp-params { width: 100%; border-collapse: collapse; font-size: var(--fs-xs); }
.spp-params th { text-align: left; padding: 2px var(--space-2) 2px 0; color: var(--text-3); font-weight: 500; border-bottom: 1px solid var(--line); }
.spp-params td { vertical-align: top; padding: 3px var(--space-2) 3px 0; line-height: 1.5; color: var(--text-2); }
.spp-param-name { font-family: var(--font-mono); color: var(--text-1); white-space: nowrap; }
.spp-param-type { font-family: var(--font-mono); color: var(--primary-strong); white-space: nowrap; }
.spp-req { color: var(--primary); margin-left: 2px; }

/* ── 全文视图：单块文本 + 行级着色（分色不改字节） ── */
.spp-content {
  padding: var(--space-3) 16px;
  font-size: var(--fs-sm); line-height: 1.7;
  font-family: var(--font-mono);
  color: var(--text-2);
}
.spp-line { white-space: pre-wrap; word-break: break-word; }
.spp-blank { height: 0.6em; }
.spp-line.tag { color: var(--primary-strong); margin-top: var(--space-2); padding-top: var(--space-2); border-top: 1px solid var(--line); }
.spp-line.heading { color: var(--text-1); font-weight: 600; }
.spp-line.label .spp-label { color: var(--primary-strong); }
.spp-line.label .spp-line-body { color: var(--text-2); }

/* ── 状态 ── */
.spp-state, .spp-empty {
  display: flex; align-items: center; justify-content: center; gap: var(--space-2);
  padding: 24px 14px; color: var(--text-3); font-size: var(--fs-sm);
  text-align: center;
}
.spp-error { padding: 24px 14px; color: var(--err); font-size: var(--fs-sm); display: flex; flex-direction: column; align-items: center; gap: var(--space-2); text-align: center; }
.spp-retry {
  min-height: var(--hit-min); padding: 0 var(--space-3);
  border: 1px solid var(--line); border-radius: var(--r-sm); background: transparent;
  color: var(--primary-strong); font-size: var(--fs-xs); cursor: pointer;
}
.spp-retry:hover { background: var(--bg-hover); border-color: var(--primary-border); }

.spp-foot {
  padding: var(--space-1) 16px; flex-shrink: 0;
  border-top: 1px solid var(--line);
  font-size: var(--fs-2xs); color: var(--text-3); font-family: var(--font-mono);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.spp-foot-note { font-family: inherit; }
</style>
