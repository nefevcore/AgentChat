<!-- WorkspaceTree.vue —— 工作区目录树面板（懒加载 + 点击预览；M28 P1 自 layout 随域迁入 workspace）
  M33 前端反馈：树数据/展开态/滚动位置住 workspaceTreeStore（pinia）——
  aux 选区 volatile（区域收起/切换即卸载组件），store 保活重开恢复原位；
  树基准随活跃会话上下文定位（single 会话 > agent pair > group > 数据根）。
  cr-1867 归一（右侧栏逐面板整理）：标题栏改 aux 工具条形态（RunTrackingPanel /
  TimersPanel 同款）——自建关闭钮退役（窄清单面板口径：rail 二次点击收起，
  窄屏 Sheet 自带关闭）；窄屏 fixed 覆盖层退役（cr-30 起窄屏由 AuxSidebarHost
  全屏 Sheet 承载——残留的 fixed 铺满会盖住 Sheet 标题栏与底部 tab 栏）；
  根层加载失败可重试（setContext 幂等早退此前放过错误态——收起重开面板也
  不重载）。 -->
<script setup lang="ts">
import { computed, ref, watch, onMounted, nextTick } from 'vue';
import { storeToRefs } from 'pinia';
import { useClientContext } from 'ac-client-runtime';
import { BusyRing, Button, Icon } from '@agentchat/webui-kit';
import WorkspaceTreeNode from './WorkspaceTreeNode.vue';
import { useWorkspaceTreeStore, type TreeNode } from './workspaceTreeStore.ts';
import { useOpenWithMenu } from './openWithMenu.ts';

const emit = defineEmits<{
  (e: 'previewFile', filePath: string, agentId: string, conversationId: string): void;
}>();

const ctx = useClientContext();
const store = useWorkspaceTreeStore();

// ── 树基准定位：活跃会话上下文（single > agent pair > group > 全局）──
// 与 runview 主区让位 watch 同款探测姿势（root runtime 可选探测——本件
// fiber 未 inject roster/singleBoard，自身 ctx 属性访问会抛）。
const contextAgentId = computed(() => (ctx?.roster as { core: { activeAgentId: { value: string } } } | undefined)?.core.activeAgentId.value ?? '');
const contextConversationId = computed(() => ctx?.get('singleBoard')?.activeSingleId.value ?? '');

// 首次挂载即定位当前基准（无活跃上下文 = 全局数据根树）
onMounted(() => {
  void store.setContext(contextAgentId.value, contextConversationId.value);
});

// 上下文切换 → 重定位树基准（per-context 记忆：切回即恢复展开/滚动）
watch([contextAgentId, contextConversationId], ([agentId, conversationId]) => {
  void store.setContext(agentId, conversationId);
});

/** 错误态重试 = 同基准再入（store 的出错态不幂等——重载根层 + 回放展开态） */
function retryLoad() {
  void store.setContext(contextAgentId.value, contextConversationId.value);
}

const treeKey = computed(() => store.currentKey);
const { current: st } = storeToRefs(store);
const rootNodes = computed<TreeNode[]>(() => st.value.root);
const rootLabel = computed(() => st.value.label || '工作区');

// ── 滚动位置保持（反馈 #2）：树体滚动容器 ──
const bodyRef = ref<HTMLElement | null>(null);
let restoring = false;

// 挂载后恢复上次滚动位置（面板重开时——nextTick 等树体渲染完）
onMounted(async () => {
  await nextTick();
  if (bodyRef.value && st.value.scrollTop > 0) {
    restoring = true;
    bodyRef.value.scrollTop = st.value.scrollTop;
    // 恢复完成的标记延一帧清除（避免 scroll 事件回写同值）
    requestAnimationFrame(() => { restoring = false; });
  }
});

function onScroll() {
  if (restoring || !bodyRef.value) return;
  store.saveScroll(treeKey.value, bodyRef.value.scrollTop);
}

/** 展开/收起切换（isOpen = 目标态；懒加载/守卫在 store 内） */
function onToggle(node: TreeNode, parentPath: string, isOpen: boolean) {
  if (node.type !== 'dir') return;
  void store.toggleDir(treeKey.value, parentPath ? `${parentPath}/${node.name}` : node.name, isOpen);
}

function onFileClick(node: TreeNode, parentPath: string) {
  const full = parentPath ? `${parentPath}/${node.name}` : node.name;
  store.setActive(treeKey.value, full);
  // 树基准上下文随行（树随会话定位后，点击路径相对基准——预览读面
  // 同基准推导：数据根树仍可 files/<id>/ 前缀直通）
  const agentId = treeKey.value.startsWith('a:') ? treeKey.value.slice(2) : '';
  const conversationId = treeKey.value.startsWith('c:') ? treeKey.value.slice(2) : '';
  emit('previewFile', full, agentId, conversationId);
}

// ── 原生关联图标（cr-833）：rpc 注入 store，树加载/展开后增量拉取 ──
const rpc = ctx?.rpc ?? null;
// 标题图标（cr-836）：文件资源管理器原生图标（openWithMenu explorer 条目
// 复用——cr-831 已提取，零新请求；null = kit folder 线性图标回落）
const menu = useOpenWithMenu();
const headerIcon = computed(() => menu.targets.value.find((t) => t.id === 'explorer')?.icon ?? null);

onMounted(() => {
  store.registerIconRpc(rpc);
  if (rpc) void menu.load(rpc); // explorer 图标随目标清单一次取到
});
</script>

<template>
  <div class="workspace-tree">
    <!-- 标题栏（aux 工具条形态）：树基准名 + 原生 explorer 图标（kit folder 回落） -->
    <div class="wt-toolbar">
      <span class="wt-title" :title="rootLabel">
        <img v-if="headerIcon" :src="headerIcon" alt="" class="wt-title-icon" draggable="false" />
        <Icon v-else name="folder" :size="14" />
        <span class="wt-label">{{ rootLabel }}</span>
      </span>
    </div>
    <div v-if="st.loading" class="wt-loading"><BusyRing :size="16" /><span>加载中…</span></div>
    <div v-else-if="st.error" class="wt-error">
      <span class="wt-error-msg">{{ st.error }}</span>
      <Button variant="ghost" size="sm" @click="retryLoad">重试</Button>
    </div>
    <div v-else class="wt-body" ref="bodyRef" @scroll.passive="onScroll">
      <WorkspaceTreeNode
        v-for="node in rootNodes"
        :key="node.name"
        :node="node"
        :parent-path="''"
        :active-path="st.activePath"
        :expanded-paths="st.expanded"
        @toggle="onToggle"
        @file-click="onFileClick"
      />
    </div>
  </div>
</template>

<style scoped>
.workspace-tree {
  display: flex; flex-direction: column;
  flex-shrink: 0; min-width: 0; height: 100%;
  overflow: hidden;
  /* 左缘分界线退役：分界统一由布局骨架 ResizeHandle 细线担当（重叠曾呈双线） */
  /* 底色归宿 aux 容器（cr-230 惯例）：面板透明，不叠表面底；宽度由
     ui.auxPaneStyle 单源内联给（窄屏 100% / 宽屏 auxWidth），面板不自设 */
}
/* 标题栏（aux 工具条形态：内边距 10/14/6、标签 12px·600·字距 0.5·text-3——
   TimersPanel 同款）；无关闭钮：窄清单面板口径，rail 二次点击收起 */
.wt-toolbar { display: flex; align-items: center; gap: var(--space-2); padding: 10px 14px 6px; flex-shrink: 0; }
.wt-title { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--text-3); user-select: none; }
.wt-title-icon { width: 14px; height: 14px; object-fit: contain; display: block; flex-shrink: 0; }
.wt-label { font-size: var(--fs-sm); font-weight: 600; letter-spacing: 0.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 滚动区：内边距 4 + 行内边距 10（WorkspaceTreeNode）→ 图标列与标题栏标签同落距边 14 */
.wt-body { flex: 1; min-height: 0; overflow-y: auto; padding: var(--space-1); }
/* 加载 / 错误态：居中弱化文本（aux 面板口径 24px 14px · fs-sm · text-3） */
.wt-loading, .wt-error {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--space-2); padding: 24px 14px; text-align: center;
  color: var(--text-3); font-size: var(--fs-sm);
}
.wt-error-msg { color: var(--err); word-break: break-all; }
</style>
