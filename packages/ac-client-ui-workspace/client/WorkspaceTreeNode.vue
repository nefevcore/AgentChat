<!-- WorkspaceTreeNode.vue —— 递归树节点（纯 script setup 自引用）
  M33：展开态上提到 workspaceTreeStore（expanded 集合）——props 传入，
  点击 emit 目标态；不再持本地 isOpen（卸载重挂可恢复展开位）。
  cr-1867：文件类型静态图标表迁 workspaceTreeIcons.fileIconOf（纯模块——表住
  模块级，不再每次渲染新建）；行内边距 10：滚动区 4 + 10 = 14，图标列与
  标题栏标签对齐。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@agentchat/webui-kit';
import { useWorkspaceTreeStore, type TreeNode } from './workspaceTreeStore.ts';
import { extOf, fileIconOf } from './workspaceTreeIcons.ts';

// 递归自引用：通过 import 自身模块
import WorkspaceTreeNode from './WorkspaceTreeNode.vue';

// 原生关联图标（cr-833）：store 全局共享（ext → dataURL；null = 无关联回落）
const treeStore = useWorkspaceTreeStore();

const props = defineProps<{
  node: TreeNode;
  parentPath: string;
  activePath: string;
  /** 展开目录集合（store expanded——相对树基准路径；全层级共享单集合） */
  expandedPaths: Set<string>;
}>();

const emit = defineEmits<{
  (e: 'toggle', node: TreeNode, parentPath: string, isOpen: boolean): void;
  (e: 'file-click', node: TreeNode, parentPath: string): void;
}>();

const full = computed(() =>
  props.parentPath ? `${props.parentPath}/${props.node.name}` : props.node.name
);

const isOpen = computed(() => props.expandedPaths.has(full.value));

function onToggle() {
  emit('toggle', props.node, props.parentPath, !isOpen.value);
}

/** 文件类型静态图标（原生关联图标缺席时的回落——表住 workspaceTreeIcons 纯模块；
 *  展开态不走箭头：folder / folder-open 图标本身即展开语义） */
const fileIcon = computed(() => fileIconOf(props.node.name));

/** 本节点 ext 的原生图标（undefined = 未加载/无扩展名 → 静态表；null = 无关联 → 静态表） */
const nativeIcon = computed(() => {
  if (props.node.type !== 'file') return undefined;
  const ext = extOf(props.node.name);
  return ext === null ? undefined : treeStore.extIcons[ext];
});

/** 目录行图标（HKCR\Directory 系统文件夹 dataURL——cr-834；null = folder 线性图标回落） */
const dirIcon = computed(() => treeStore.dirIcon);
</script>

<template>
  <div class="wtn-node">
    <div v-if="node.type === 'dir'" class="wtn-row ui-row ui-row--tree wtn-dir" @click="onToggle">
      <span class="wtn-icon">
        <img v-if="dirIcon" :src="dirIcon" alt="" class="wtn-app-icon" draggable="false" />
        <Icon v-else :name="isOpen ? 'folder-open' : 'folder'" :size="14" />
      </span>
      <span class="wtn-name">{{ node.name }}</span>
    </div>
    <div
      v-else-if="node.type === 'file'"
      class="wtn-row ui-row ui-row--tree wtn-file"
      :class="{ 'is-active': activePath === full }"
      @click="emit('file-click', node, parentPath)"
      :title="full"
    >
      <span class="wtn-icon" :style="nativeIcon ? undefined : fileIcon.color ? { color: fileIcon.color } : undefined">
        <img v-if="nativeIcon" :src="nativeIcon" alt="" class="wtn-app-icon" draggable="false" />
        <Icon v-else :name="fileIcon.icon" :size="14" />
      </span>
      <span class="wtn-name">{{ node.name }}</span>
    </div>
    <div v-else class="wtn-row ui-row ui-row--tree wtn-more"><span class="wtn-name">{{ node.name }}</span></div>

    <div v-if="node.type === 'dir' && isOpen" class="wtn-children">
      <WorkspaceTreeNode
        v-for="child in node.children"
        :key="child.name"
        :node="child"
        :parent-path="full"
        :active-path="activePath"
        :expanded-paths="expandedPaths"
        @toggle="(...args: any[]) => emit('toggle', ...(args as [TreeNode, string, boolean]))"
        @file-click="(...args: any[]) => emit('file-click', ...(args as [TreeNode, string]))"
      />
      <div v-if="!node.children || node.children.length === 0" class="wtn-empty">（空目录）</div>
    </div>
  </div>
</template>

<style scoped>
/* 行基座/hover/is-active 已由 kit row.css --tree 变体提供（cr-157）；
   此处只留树特有修饰（目录/文件配色、图标位、缩进线）。行内边距 10：滚动区 4
   + 10 = 14——图标列与标题栏标签对齐（TimersPanel 段头同配方） */
.wtn-row { cursor: pointer; white-space: nowrap; overflow: hidden; min-width: 0; padding: 3px 10px; }
.wtn-dir { color: var(--text-1); font-weight: 500; }
.wtn-file { color: var(--text-2); }
.wtn-icon { flex-shrink: 0; display: flex; align-items: center; justify-content: center; width: 16px; }
/* 原生应用图标（提取端已缩 16px——owb-app-icon 同形态） */
.wtn-app-icon { width: 16px; height: 16px; object-fit: contain; display: block; }
.wtn-name { overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
.wtn-children { margin-left: 12px; border-left: 1px solid var(--line); padding-left: 4px; }
.wtn-more { color: var(--text-3); font-style: italic; cursor: default; }
.wtn-empty { padding: 4px 10px; color: var(--text-3); font-size: 12px; }
</style>
