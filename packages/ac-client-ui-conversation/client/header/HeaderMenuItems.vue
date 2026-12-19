<!-- ============================================================
  client/header/HeaderMenuItems.vue —— 会话头菜单项清单（cr-1869 并源）

  窄屏溢出菜单（HeaderOverflowMenu——触发器锚定）与会话页右键菜单
  （ConversationContextMenu——指针锚定）内容同源：刷新 → 视图组（当前项打勾，
  分组标题同组首项带名〔cr-1722 同规〕）→ 分隔 → conversation:header-menu
  贡献的动作项。两处只有锚定方式不同、清单一份——动作项契约与归位见
  headerMenu.ts。本件只渲染 + 转发（select / refresh / action），派发后的关层
  由宿主负责。
============================================================ -->
<script setup lang="ts">
import { BusyRing, Icon } from '@agentchat/webui-kit';
import type { HeaderMenuItemDef } from './headerMenu.ts';
import type { ViewOption } from './viewSelector.ts';

defineProps<{
  /** 视图选择器选项集（空 = 本形态无视图切换） */
  options: ViewOption[];
  /** 视图选择器当前值 */
  current: string;
  /** header-menu 数据席动作项（已按 order 升序） */
  items: HeaderMenuItemDef[];
  /** 刷新在途（首屏请求 loading / converging）——刷新项禁用 + 忙指示 */
  refreshing: boolean;
}>();
const emit = defineEmits<{
  (e: 'select', value: string): void;
  (e: 'refresh'): void;
  (e: 'action', item: HeaderMenuItemDef): void;
}>();

/** 分组标题：同组连续项只在组首带名 */
function groupHeadOf(i: number, opts: ViewOption[]): string | null {
  const group = opts[i]?.group;
  return group && group !== opts[i - 1]?.group ? group : null;
}
</script>

<template>
  <button type="button" class="ui-dd-opt" role="menuitem" :disabled="refreshing" :aria-busy="refreshing" @click="emit('refresh')">
    <span class="ui-dd-opt-icon"><BusyRing v-if="refreshing" :size="13" /><Icon v-else name="refresh-cw" :size="16" /></span>
    <span class="ui-dd-opt-name">{{ refreshing ? '刷新中…' : '刷新' }}</span>
  </button>
  <div v-if="options.length > 0" class="ui-dd-div" />
  <template v-for="(opt, i) in options" :key="opt.value">
    <div v-if="groupHeadOf(i, options)" class="ui-dd-group">{{ groupHeadOf(i, options) }}</div>
    <button
      type="button"
      class="ui-dd-opt"
      :class="{ 'is-selected': opt.value === current }"
      role="menuitemradio"
      :aria-checked="opt.value === current"
      @click="emit('select', opt.value)"
    >
      <span class="ui-dd-opt-icon"><Icon v-if="opt.icon" :name="opt.icon" :size="16" /></span>
      <span class="ui-dd-opt-name">{{ opt.label }}</span>
      <Icon v-if="opt.value === current" class="ui-dd-opt-check" name="check" :size="14" />
    </button>
  </template>
  <div v-if="items.length > 0" class="ui-dd-div" />
  <button
    v-for="item in items"
    :key="item.id"
    type="button"
    class="ui-dd-opt"
    :class="{ danger: item.danger }"
    role="menuitem"
    @click="emit('action', item)"
  >
    <span class="ui-dd-opt-icon"><Icon v-if="item.icon" :name="item.icon" :size="16" /></span>
    <span class="ui-dd-opt-name">{{ item.label }}</span>
  </button>
</template>

<style scoped>
/* 危险项（删除 Agent）：墨色档 err + 同色 hover 底（AgentHeaderActions 宽屏菜单同款） */
.ui-dd-opt.danger { color: var(--err); }
.ui-dd-opt.danger:hover { background: rgba(var(--err-rgb), 0.12); }
</style>
