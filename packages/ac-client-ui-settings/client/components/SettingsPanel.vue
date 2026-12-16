<script setup lang="ts">
// ============================================================
// SettingsPanel.vue —— 统一设置面板（替代 GlobalSettings + AgentSettings）
// 纯壳：左树（叶自 settings:section 席位派生 ∪ 声明目录节，cr-1757；按 group
// 分块——常用置顶字重加粗、其余以分隔线相接，cr-1771）+ 节选举
// （域行节 / 目录派生节 / 域行节追加声明组）+ 全局保存编排
// 数据：域节/插件页签自理取数，壳层只编排全局配置（agent 编辑已迁
// ui-agents——M29 P1-3b）
// ============================================================
import { ref, computed, watch, nextTick, onBeforeUnmount, defineAsyncComponent } from 'vue';
import { useSettings } from '../useSettings.ts';
import { Button, Icon, StatusDot, toastOk } from '@agentchat/webui-kit';
import ConfirmDialog from './ConfirmDialog.vue';
import { sortedSettingsTabs, resolveTabProps } from '../extensionTabs.ts';
import { mergeSectionLeaves, groupSectionLeaves, type SectionLeaf } from '../sectionTree.ts';
import { useClientContext } from 'ac-client-runtime';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import type { SlotEntry } from 'ac-client-slots';

const props = defineProps<{ visible: boolean; initialAgentId?: string; initialSection?: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();

/** 声明节泛化渲染器（cr-1757）：目录派生节整节 / 域行节追加路由组（异步：壳不求值视图链） */
const DeclaredGroupsAsync = defineAsyncComponent(() => import('./DeclaredGroupsSection.vue'));

const settings = useSettings();
const clientCtx = useClientContext();
const ui = useUiStore();

// ── 状态 ──
const selectedNode = ref('agents');
/** 窄屏节下拉开合（cr-37：横滚胶囊 tab 不好用——长清单滚不出全貌；改头部下拉） */
const navOpen = ref(false);
const saving = ref(false);
const restarting = ref(false);
/** 右区滚动容器（切节回顶，cr-1715） */
const mainRef = ref<HTMLElement | null>(null);
const errorText = computed(() => settings.error.value);

// ── 树（2026-09-11 左树数据化）：域行叶自 settings:section 席位条目派生
//    （贡献 meta.section/meta.label + 顶层 order，见 sectionTree.ts）∪ 声明目录
//    节叶（config/schema 的 globalConfigSections——组级 section 路由的目标节，
//    cr-1757；同 id 域行优先、同轴 order 合并），动态全局插件页签
//    （settings-tab:global）order 升序追加其后 ──

// settings:section 版本计数轴（D14）：声明/注册/撤销/退位均递增——
// 左树叶与右区节选举共用的响应式锚（域行装卸 → 叶/节即时出现/消失）
const sectionVersion = ref(clientCtx?.slots.version('settings:section') ?? 0);
const offSectionSlot = clientCtx?.on('slots/changed', (key: string) => {
  if (key === 'settings:section') sectionVersion.value++;
});
onBeforeUnmount(() => offSectionSlot?.());

const sectionEntries = computed<readonly SlotEntry[]>(() => {
  void sectionVersion.value; // 依赖锚
  return clientCtx?.slots.entries('settings:section') ?? [];
});

const tree = computed<SectionLeaf[]>(() => [
  ...mergeSectionLeaves(sectionEntries.value, settings.schemaSections.value),
  ...sortedSettingsTabs.value.map(tab => ({ id: `ui-tab:${tab.id}`, label: tab.label })),
]);

/** 左树分块（cr-1771）：常用区置顶字重加粗、其余区以分隔线相接——左树与
 *  窄屏下拉同一份块序；插件页签（ui-tab:*）未认领分区，落次级区尾（order 100） */
const treeBlocks = computed(() => groupSectionLeaves(tree.value));

// 默认选中守卫：选中叶不在场（行卸载 / 初始默认缺席）→ 回落偏好叶
// （agents——壳 UX 偏好常量，非域知识）否则首叶；深链
// initialSection/initialAgentId 经 visible watch 置位，叶在场时不被覆盖
watch(tree, (nodes) => {
  if (nodes.some(n => n.id === selectedNode.value)) return;
  selectedNode.value = nodes.find(n => n.id === 'agents')?.id ?? nodes.at(0)?.id ?? '';
}, { immediate: true });

/** 当前选中的插件全局设置页签（若 selectedNode 命中 ui-tab:*） */
const currentPluginSettingsTab = computed(() => {
  if (!selectedNode.value.startsWith('ui-tab:')) return null;
  return sortedSettingsTabs.value.find(t => `ui-tab:${t.id}` === selectedNode.value) ?? null;
});

const globalPluginTabProps = computed<Record<string, unknown>>(() => {
  const tab = currentPluginSettingsTab.value;
  if (!tab) return {};
  return resolveTabProps(tab, {
    globalConfig: settings.globalConfig.value,
    pools: settings.pools.value,
  });
});

const currentTitle = computed(() => tree.value.find(n => n.id === selectedNode.value)?.label ?? '');
/** 当前节的节头说明（settings:section 贡献 meta.description，cr-1716；未贡献 = 无节头） */
const currentDescription = computed(() => tree.value.find(n => n.id === selectedNode.value)?.description ?? '');
// 切节回顶（cr-1715）：.sp-main 跨节常驻——不归零则新节从旧滚动位置看起（内容更短时
// 节尾对齐、更长得从半截开始）。选中叶一变即回顶，含深链定位与选中守卫回落
watch(selectedNode, () => { void nextTick(() => mainRef.value?.scrollTo({ top: 0 })); });

function selectNode(id: string) {
  navOpen.value = false; // 窄屏下拉：选择即收（cr-37）
  // 节切换守护：正在编辑的 Agent 有未保存编辑时先确认——节宿主卸载即
  // resetAgent（「已放弃」的编辑不复活），不拦会静默丢失（与关闭守护同款）
  if (id !== selectedNode.value && ui.agentEditorDirty) {
    void confirmDiscard().then((ok) => { if (ok) selectedNode.value = id; });
    return;
  }
  selectedNode.value = id;
}

// ── 域行大件节选举席（M28 P2 + 2026-09-11 左树数据化）：settings:section
//    贡献携带 meta.section 与 selectedNode 匹配（模型管理 ← ui-llm-pool、
//    搜索引擎 ← ui-search-pool 等）；左树叶与节选举同源（sectionEntries
//    共用版本轴，D14）——域行装卸时节与叶同步即时出现/消失；无贡献 =
//    空态，壳不残废 ──
const domainSection = computed<SlotEntry | null>(
  () => sectionEntries.value.find((e) => e.meta?.section === selectedNode.value) ?? null,
);

// ── 声明目录节（cr-1757）：config/schema 的组按 section 路由到节 ──
//    目录派生节 = 声明目录有、无域行认领（domainSection 缺席）→ 整节 = 泛化渲染器；
//    域行节在场且有路由组 → 域组件在上、泛化渲染器追加其后（如「远程设备」：
//    设备管理面 + 远程链路组）；通用节 = settings 行的席位条目（自带泛化渲染器）
//    且无组声明 section 'general'——不会追加 ──
const catalogSection = computed(
  () => settings.schemaSections.value.find((s) => s.id === selectedNode.value) ?? null,
);
/** 当前节有声明组路由到（域行节追加的判据） */
const routedToNode = computed(
  () => settings.schemaGroups.value.some((g) => g.section === selectedNode.value),
);
/** 当前节词条（组名与节名同名时行标签不加前缀——rowLabelOf） */
const currentNodeLabel = computed(
  () => tree.value.find((n) => n.id === selectedNode.value)?.label ?? '',
);

// （M28 P2：池更新/默认同步/定向落盘编排随 PoolManager 迁
//  ac-client-ui-llm-pool——LlmPoolsHost 自理（搜索引擎节 2026-09-11
//  再拆 ui-search-pool——SearchPoolsHost 随行走）；
//  Agent 设置节迁 ui-agents（AgentSettingsHost 自理列表/编辑双态））

// （M28 P2：全局定时任务节迁 ui-timer——GlobalTimerHost 自理节 + 编辑弹窗）

// ── 保存 / 重启 / 关闭 ──
//（M29 P1-3b：agent 编辑编排归 ui-agents（AgentSettingsHost/useAgentSettings
//  自足 + 编辑器内保存钮）——壳层 saveAll 只管全局配置；agent dirty 经
//  uiStore.agentEditorDirty 发布（发布方 = AgentSettingsHost watch），壳层
//  关闭/切节守护消费）

/** 壳层保存钮管辖面：域行大件节（settings:section 贡献）自理保存——
 *  Agent 编辑器内置保存钮、池管理即时落盘、定时/插件库同理；壳层保存
 *  只对插件全局页签（ui-tab:*——props 带 globalConfig 的表单页）有
 *  意义。域节在场时隐藏壳层保存钮，避免与域内保存动作形成「两个保存
 *  配置」的歧义。（M22 D1 并入插件库后左树已无 ns.* 叶——2026-10-15
 *  随 ns 面清理收口） */
const shellSaveRelevant = computed(() => selectedNode.value.startsWith('ui-tab:'));

async function saveAll() {
  if (!settings.globalDirty.value) return; // 无可保存：不弹假「已保存」
  saving.value = true;
  settings.error.value = '';
  const ok = await settings.saveGlobal();
  if (ok) toastOk('全局配置已保存 · 下次运行生效');
  saving.value = false;
}

const isDirty = computed(() => settings.globalDirty.value);

// ── 通用确认弹窗（ConfirmDialog 组件，替代原生 confirm） ──
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

/** 未保存守护的统一询问（全局配置 + Agent 编辑——M29 收口余留：agent
 *  编辑态住节宿主，壳层此前只看 globalDirty，带编辑关面板/切节静默丢失） */
async function confirmDiscard(): Promise<boolean> {
  return (await confirmRef.value?.ask({
    title: '放弃未保存的更改？',
    message: '有未保存的更改，离开后这些更改将丢失。是否仍要离开？',
    confirmLabel: '放弃更改并离开',
    danger: true,
  })) ?? false;
}

async function requestClose() {
  if (isDirty.value || ui.agentEditorDirty) {
    if (!(await confirmDiscard())) return;
  }
  emit('close');
}

function requestRestart() {
  if (restarting.value) return;
  void confirmRef.value?.ask({
    title: '重启后端？',
    message: '将完全重启后端，进行中的任务会被中断，几秒后自动恢复。',
    confirmLabel: '确认重启',
  }).then((ok) => {
    if (!ok) return;
    restarting.value = true;
    // 兜底解锁：此前只有 send 同步抛错才复位——WS 事件链路无回调时按钮永久
    // 卡在"正在重启"（后端 15s 内未发 systemRestarting 或事件丢失的场合）
    if (restartResetTimer) clearTimeout(restartResetTimer);
    restartResetTimer = setTimeout(() => { restarting.value = false; }, 30_000);
    try {
      settings.restartBackend();
    } catch {
      restarting.value = false;
    }
  });
}
let restartResetTimer: ReturnType<typeof setTimeout> | null = null;

// ── 加载 ──
watch([() => props.visible, () => props.initialAgentId, () => props.initialSection], ([v, agentId, section]) => {
  if (v) {
    settings.error.value = '';
    settings.loadMeta();
    settings.loadGlobal();
    // 定位到指定 Agent（来自聊天页/侧边栏的入口）：选中 agents 节——
    // 编辑态定位由 ui-agents AgentSettingsHost 经 uiStore.settingsAgentTarget 自理
    if (agentId) selectedNode.value = 'agents';
    // 定位到指定设置页签（如 /timer 快捷命令 → sys.timer 定时任务）
    if (section) selectedNode.value = section;
  }
  // 关闭：agent 编辑态随节宿主卸载自清（M29 P1-3b 编排归域）
});
</script>

<template>
  <Transition name="modal">
    <div v-if="visible" class="sp-overlay" @mousedown.self="requestClose()">
      <div class="sp-panel" @click.stop>
        <!-- Header -->
        <div class="sp-header">
          <span class="sp-accent"></span>
          <h3 class="sp-title">设置</h3>
          <!-- 窄屏节选择器（cr-37：替代横滚胶囊 tab——10+ 节横向滚不出全貌、
               宽度未满；下拉展开全节竖列，所见即全部） -->
          <button v-if="currentTitle" class="sp-nav-toggle" @click="navOpen = !navOpen">
            <span class="sp-nav-current">{{ currentTitle }}</span>
            <Icon name="chevron-down" :size="14" class="sp-nav-chev" :class="{ open: navOpen }" />
          </button>
          <span v-if="isDirty || ui.agentEditorDirty" class="ui-badge warn sp-dirty-badge"><StatusDot status="thinking" :size="7" /> 未保存</span>
          <button class="sp-close" @click="requestClose()" title="关闭"><Icon name="x" :size="15" /></button>
        </div>

        <!-- 窄屏节下拉面板（全节竖列；选择即收） -->
        <Transition name="sp-nav">
          <div v-if="navOpen" class="sp-nav-drop">
            <template v-for="(block, bi) in treeBlocks" :key="block.group">
              <div v-if="bi > 0" class="sp-nav-divider" role="separator" />
              <button
                v-for="node in block.leaves" :key="node.id"
                class="sp-nav-item" :class="{ active: selectedNode === node.id, 'is-main': node.group === 'main' }" :aria-current="selectedNode === node.id ? 'true' : undefined"
                @click="selectNode(node.id)"
              >{{ node.label }}</button>
            </template>          </div>
        </Transition>

        <div class="sp-body">
          <!-- 左侧树（2026-09-11 左树数据化：平铺叶自 settings:section 席位派生 +
               settings-tab:global 动态页签追加——行卸载叶同步退场） -->
          <nav class="sp-tree" aria-label="设置分区">
            <!-- 分块渲染（cr-1771）：常用区叶字重加粗；其余区以分隔线相接、不画区名 -->
            <template v-for="(block, bi) in treeBlocks" :key="block.group">
              <div v-if="bi > 0" class="sp-tree-divider" role="separator" />
              <button
                v-for="node in block.leaves" :key="node.id"
                type="button"
                class="sp-tree-leaf sp-root-leaf"
                :aria-current="selectedNode === node.id ? 'true' : undefined"
                :class="{ active: selectedNode === node.id, 'is-main': node.group === 'main' }"
                @click="selectNode(node.id)"
              >{{ node.label }}</button>
            </template>
          </nav>

          <!-- 右侧内容 -->
          <div ref="mainRef" class="sp-main">
            <!-- 节头（cr-1716）：节名 + 一句说明——说明自 settings:section 贡献的
                 meta.description 派生（与左树叶同源）；未贡献的节（自带头部的域节 /
                 插件全局页签）不画。窄屏节名由头部下拉承担，只留说明 -->
            <header v-if="currentDescription" class="sp-head">
              <h3 class="sp-head-title">{{ currentTitle }}</h3>
              <p class="sp-head-desc">{{ currentDescription }}</p>
            </header>
            <div v-if="settings.loading.value" class="sp-status">加载中...</div>
            <template v-else>
              <!-- 域行大件节（settings:section 选举席——M28 P2：Agent 设置 ←
                   ui-agents、模型管理 ← ui-llm-pool、搜索引擎 ← ui-search-pool、
                   插件库 ← ui-plugin-registry；贡献携带 meta.section 与
                   selectedNode 匹配，无贡献 = 空态）。声明组路由到本节时追加在
                   域组件之后（cr-1757；sp-append 收紧顶距） -->
              <template v-if="domainSection">
                <component :is="domainSection.component" />
                <DeclaredGroupsAsync
                  v-if="routedToNode"
                  class="sp-append"
                  :section="selectedNode"
                  :section-label="currentNodeLabel"
                />
              </template>

              <!-- 目录派生节（cr-1757）：声明目录有、无域行认领——整节 = 泛化渲染器 -->
              <DeclaredGroupsAsync
                v-else-if="catalogSection"
                :section="catalogSection.id"
                :section-label="catalogSection.label"
              />

              <!-- 插件全局设置页签（settings-tab:global slot——props 带
                   globalConfig/pools，表单页由壳层保存钮管辖） -->
              <div v-else-if="currentPluginSettingsTab" class="plugin-settings-tab">
                <component :is="currentPluginSettingsTab.component" v-bind="globalPluginTabProps" />
              </div>

            </template>
          </div>
        </div>

        <!-- Footer -->
        <div class="sp-footer">
          <div class="sp-footer-left">
            <span v-if="errorText" class="sp-error">{{ errorText }}</span>
            <span v-else-if="isDirty && !errorText" class="sp-hint">有未保存的更改</span>
            <button
              class="sp-restart-minor" :disabled="restarting"
              @click="requestRestart" title="完全重启后端（会中断所有进行中的任务，几秒后自动恢复）"
            >{{ restarting ? '正在重启…' : '重启后端' }}</button>
          </div>
          <div class="sp-footer-actions">
            <Button variant="ghost" @click="requestClose()">关闭</Button>
            <!-- 壳层保存只管全局配置（ns.* / 插件全局页签）：域节自理保存，
                 隐藏壳层钮——消「两个保存配置」歧义；文案点明管辖面 -->
            <Button
              v-if="shellSaveRelevant"
              variant="primary" :disabled="saving || !isDirty"
              :title="isDirty ? '保存全局配置（Agent 等域节用各自编辑器内的保存钮）' : '无未保存更改'"
              @click="saveAll"
            >{{ saving ? '保存中...' : '保存全局配置' }}</Button>
          </div>
        </div>

        <!-- 通用确认弹窗（未保存关闭 / 重启后端，替代原生 confirm） -->
        <ConfirmDialog ref="confirmRef" />
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* ── Shell ── */
.sp-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; z-index: 1000; }

.sp-panel {
  width: 82vw; max-width: 1100px; height: 82vh; max-height: 88vh;
  background: var(--bg-raised); border: 1px solid var(--line);
  border-radius: var(--r-lg); box-shadow: var(--shadow-panel);
  display: flex; flex-direction: column; overflow: hidden;
}

/* 窄屏形态规则统一住文件末尾（cr-37 顺序纪律——媒体查询不提升特异性，
   覆盖块必须在被覆盖的基础规则之后；本文件已两次栽在顺序上）。见尾部。 */

.sp-header { display: flex; align-items: center; gap: 10px; padding: 9px 16px; border-bottom: 1px solid var(--line); flex-shrink: 0; }
.sp-accent { width: 4px; height: 14px; border-radius: 2px; background: var(--primary); flex-shrink: 0; }
.sp-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-1); }
.sp-subtitle { font-size: 11px; color: var(--text-3); }
/* cr-129 R3：未保存标记 = ui-badge warn（形状/配色归 kit，此处只留编排） */
.sp-dirty-badge { margin-left: 4px; gap: 4px; }
.sp-close { margin-left: auto; background: none; border: none; color: var(--text-3); cursor: pointer; padding: 0 4px; line-height: 1; display: inline-flex; align-items: center; }
.sp-close:hover { color: var(--text-1); }

/* ── 窄屏节下拉（cr-37）── */
/* 桌面隐藏节选择器（桌面用左侧树导航） */
.sp-nav-toggle { display: none; }
.sp-nav-current { font-size: 14px; font-weight: 600; color: var(--text-1); }
.sp-nav-chev { color: var(--text-3); transition: transform var(--dur-fast); }
.sp-nav-chev.open { transform: rotate(180deg); }
.sp-nav-drop {
  display: none; /* 窄屏 @media 内改 flex */
  flex-direction: column;
  border-bottom: 1px solid var(--line);
  max-height: 45dvh; overflow-y: auto;
  padding: 4px 8px;
}
.sp-nav-item {
  text-align: left; padding: 10px 14px; border: 0; border-radius: var(--r-md);
  background: none; color: var(--text-2); font-size: 14px; cursor: pointer;
}
.sp-nav-item.active { background: var(--role-selected-bg); color: var(--text-1); font-weight: 500; }
/* 窄屏下拉同款分块（cr-1771）：常用叶加粗 + 区间分隔线（缩进对齐叶文字） */
.sp-nav-item.is-main { font-weight: 600; color: var(--text-1); }
.sp-nav-divider { height: 1px; flex-shrink: 0; margin: var(--space-1) 14px 0; background: var(--line); }/* 窄屏 toggle/drop 显示规则并入文件末尾统一媒体块（cr-37 顺序纪律） */
.sp-nav-enter-active, .sp-nav-leave-active { transition: opacity var(--dur-fast), transform var(--dur-fast); }
.sp-nav-enter-from, .sp-nav-leave-to { opacity: 0; transform: translateY(-6px); }

/* ── 窄屏全屏 + 头部下拉形态（cr-33/42/43）——置于全部基础规则之后（顺序即生效）。 */
@media (max-width: 768px) {
  .sp-overlay { align-items: stretch; padding: 0; }
  .sp-panel {
    width: 100vw; max-width: none; height: 100dvh; max-height: none;
    border-radius: 0; border: 0;
    padding-top: var(--safe-top, 0px);
  }
  .sp-body { flex-direction: column; }
  .sp-tree { display: none; }
  .sp-subtitle { display: none; }
  .sp-title { display: none; }
  .sp-accent { display: none; }
  .sp-header { padding: 8px 12px; }
  .sp-nav-toggle {
    display: inline-flex; align-items: center; gap: 4px;
    background: none; border: none; cursor: pointer; padding: 2px 4px;
  }
  .sp-nav-drop { display: flex; }
}

/* 注意：ChatView 非 scoped 的 .sp-body { padding:16px 20px } 会泄漏全局，
   这里显式 padding:0 覆盖（scoped 特异性更高） */
.sp-body { flex: 1; overflow: hidden; display: flex; padding: 0; }

/* ── 左侧树（平铺叶）── 叶是原生 button：键盘可达 + 吃全局焦点环（cr-1715；此前 div 不可聚焦） ── */
.sp-tree {
  width: 200px; flex-shrink: 0; overflow-y: auto;
  border-right: 1px solid var(--line);
  padding: var(--space-5) 8px var(--space-3);
}
.sp-tree-leaf {
  width: 100%; padding: 6px 10px 6px 24px; font: inherit; font-size: var(--fs-md); text-align: left;
  background: transparent; color: var(--text-2); cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  border-radius: var(--r-md); margin: 1px 0;
  border: 1px solid transparent;
  transition: background var(--dur-fast), color var(--dur-fast), border-color var(--dur-fast), box-shadow var(--dur-fast);
}
/* 选中态对齐会话/Agent 列表（.list-item.active）：--role-selected-bg
   主色系底 + 透明边框 + 无阴影（原 --bg-surface+--line-strong 描边
   规格与独立会话侧边栏选中态不一致）；hover 维持 --bg-hover */
.sp-tree-leaf:hover { background: var(--bg-hover); color: var(--text-1); }
.sp-tree-leaf.active {
  background: var(--role-selected-bg);
  color: var(--text-1); font-weight: 500;
  border-color: transparent;
  box-shadow: none;
}
.sp-root-leaf { padding-left: 10px; }
/* 分块（cr-1771）：常用区叶字重加粗——规则置于 .active 之后（同特异性靠顺序：
   选中态的 500 不得把常用叶压回常规）；区与区之间只画分隔线、不画区名 */
.sp-tree-leaf.is-main { font-weight: 600; color: var(--text-1); }
.sp-tree-divider { height: 1px; margin: var(--space-2) 10px; background: var(--line); }

/* cr-33 横滚胶囊叶样式已随 cr-37 下拉形态退役（树窄屏整体隐藏） */

/* ── 右侧内容 ── */
.sp-main { flex: 1; overflow-y: auto; }
/* 移除 sp-body 外层留白：内容组件根容器统一紧凑内边距（避免贴死面板边缘） */
/* 内容区内边距（cr-1715：纵 20 / 横 24——原 12/16 纵向松、横向紧；八个节共用的基线） */
.sp-main > * { padding: var(--space-5) var(--space-6) var(--space-5); }
/* 节头（cr-1716）：与内容同处一个内边距块——头不留底距，其后首个内容块收紧顶距。
   标题 = fs-xl + 紧凑行高；
   字重显式 600——全局已把 h3 字重抹平为 400，页标题不得轻于其下的分组标题
   （fs-lg / 600）。说明沿用原节内引导句规格（fs-sm / text-3 / 1.6） */
.sp-main > .sp-head { padding-bottom: 0; }
.sp-main > .sp-head + * { padding-top: var(--space-4); }
/* 追加在域组件之后的声明组（cr-1757）：间距由域组件底距承担，不再叠一份顶距 */
.sp-main > .sp-append { padding-top: 0; }
.sp-head-title { margin: 0; font-size: var(--fs-xl); font-weight: 600; line-height: var(--lh-tight); color: var(--text-1); }
.sp-head-desc { margin: var(--space-1) 0 0; font-size: var(--fs-sm); line-height: 1.6; color: var(--text-3); }
/* 窄屏收一档（置于基础规则之后——同特异性靠顺序覆盖，cr-37 顺序纪律）；窄屏节名
   由头部下拉（sp-nav-current）承担——节头只留说明，不重复标题 */
@media (max-width: 768px) {
  .sp-main > * { padding: var(--space-4) var(--space-4) var(--space-6); }
  .sp-main > .sp-head + * { padding-top: var(--space-3); }
  .sp-head-title { display: none; }
}
.sp-status { text-align: center; padding: 40px; color: var(--text-3); font-size: 14px; }

/* ── Footer ── */
.sp-footer { display: flex; align-items: center; justify-content: space-between; padding: 9px 16px; border-top: 1px solid var(--line); flex-shrink: 0; }
.sp-footer-left { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.sp-restart-minor {
  padding: 2px 8px; border: none; border-radius: var(--r-md);
  background: transparent; color: var(--text-3); font-size: 11px; cursor: pointer;
  transition: all var(--dur-fast); margin-left: 4px;
}
.sp-restart-minor:hover:not(:disabled) { background: var(--role-active-bg); color: var(--warn); }
.sp-restart-minor:disabled { opacity: .5; cursor: not-allowed; }
.sp-error { color: var(--err); font-size: 12px; }
.sp-hint { color: var(--warn); font-size: 12px; }
.sp-footer-actions { display: flex; gap: 8px; flex-shrink: 0; }

/* ── 全局定时任务 ── */
/* （g-timer/sp-modal 族样式随 GlobalTimerHost 迁 ui-timer） */

.modal-enter-active, .modal-leave-active { transition: opacity .2s ease; }
.modal-enter-active .sp-panel, .modal-leave-active .sp-panel { transition: transform .2s ease; }
.modal-enter-from, .modal-leave-to { opacity: 0; }
.modal-enter-from .sp-panel { transform: scale(.96) translateY(8px); }
.modal-leave-to .sp-panel { transform: scale(.96) translateY(8px); }
</style>
