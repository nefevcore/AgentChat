<script setup lang="ts">
// ============================================================
// client/header/HeaderOverflowMenu.vue —— 窄屏会话头溢出菜单（cr-1799）
//
// ui.narrow 下替代工具条的视图选择器 + 各域动作钮：单一「更多」入口。菜单 =
// 视图组（轨迹 ⇄ IM / 群成员轨迹——当前项打勾，分组标题同组首项带名〔cr-1722
// 同规〕）→ 分隔 → 各行经 conversation:header-menu 贡献的动作项（契约与
// 归位见 headerMenu.ts）。宽屏不渲染（v-if 住 ConversationHeader）。
// 定位 = kit useAnchoredMenu（Teleport + fixed 右锚定——cr-1540：absolute 形态
// 被 .chat-view 裁剪且与 aux 活动栏同层比序）；容器 / 选项面归 kit
// dropdown.css 配方。
// ============================================================
import { computed, ref } from 'vue';
import { Icon, useAnchoredMenu, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { HEADER_MENU_SLOT, resolveHeaderMenuItems } from './headerMenu.ts';
import type { HeaderWidgetOwnerData } from '../useConversationIdentity.ts';
import type { ViewModel } from './viewSelector.ts';

const props = defineProps<{
  /** 视图选择器模型（null = 本形态无视图切换——真实 agent 对） */
  viewSelector: ViewModel | null;
  /** 席位 owner 上下文（与 header-widget 同一份——菜单项按会话形态自 gate） */
  ownerData: HeaderWidgetOwnerData;
}>();
const emit = defineEmits<{ (e: 'select', value: string): void }>();

const clientCtx = useClientContext();
/** 菜单项（数据席解析——version 依赖令注册 / 回收触发重算） */
const items = computed(() => {
  if (!clientCtx) return [];
  void clientCtx.slots.version(HEADER_MENU_SLOT);
  return resolveHeaderMenuItems(clientCtx.slots.entries(HEADER_MENU_SLOT), props.ownerData);
});
const options = computed(() => props.viewSelector?.options ?? []);
const current = computed(() => props.viewSelector?.current ?? '');
/** 无视图切换且无动作项（如未选 Agent 的 direct）→ 不画入口 */
const hasContent = computed(() => props.viewSelector !== null || items.value.length > 0);

const open = ref(false);
const triggerRef = ref<HTMLElement>();
const { style: menuStyle } = useAnchoredMenu(open, triggerRef, close, { width: 220, align: 'right', estHeight: 320 });
/** 菜单根（Teleport 到 body——与触发器不同树，isInside 要两处都判） */
const menuRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside——此前手写 document 冒泡监听，
// 触发器 @click.stop 挡住别的弹层的关闭信号）
useClickOutside(open, close, (t) => !!((menuRef.value && menuRef.value.contains(t)) || (triggerRef.value && triggerRef.value.contains(t))));
function toggle() {
  open.value = !open.value;
}
function close() { open.value = false; }
/** 选项派发后关层（ActivityBar onItemClick 同姿势） */
function run(action: () => void) {
  close();
  action();
}
/** 分组标题：同组连续项只在组首带名 */
function groupHeadOf(i: number): string | null {
  const opts = options.value;
  const group = opts[i]?.group;
  return group && group !== opts[i - 1]?.group ? group : null;
}
</script>

<template>
  <template v-if="hasContent">
    <button
      ref="triggerRef"
      type="button"
      class="overflow-btn"
      :class="{ active: open }"
      aria-label="更多"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <Icon name="more-horizontal" :size="16" />
    </button>
    <Teleport to="body">
      <Transition name="dropdown">
        <div v-if="open" ref="menuRef" class="header-overflow-menu ui-dd-menu" :style="menuStyle" role="menu" @click.stop>
          <template v-for="(opt, i) in options" :key="opt.value">
            <div v-if="groupHeadOf(i)" class="ui-dd-group">{{ groupHeadOf(i) }}</div>
            <button
              type="button"
              class="ui-dd-opt"
              :class="{ 'is-selected': opt.value === current }"
              role="menuitemradio"
              :aria-checked="opt.value === current"
              @click="run(() => emit('select', opt.value))"
            >
              <span class="ui-dd-opt-icon"><Icon v-if="opt.icon" :name="opt.icon" :size="16" /></span>
              <span class="ui-dd-opt-name">{{ opt.label }}</span>
              <Icon v-if="opt.value === current" class="ui-dd-opt-check" name="check" :size="14" />
            </button>
          </template>
          <div v-if="viewSelector && items.length > 0" class="ui-dd-div" />
          <button
            v-for="item in items"
            :key="item.id"
            type="button"
            class="ui-dd-opt"
            :class="{ danger: item.danger }"
            role="menuitem"
            @click="run(item.onClick)"
          >
            <span class="ui-dd-opt-icon"><Icon v-if="item.icon" :name="item.icon" :size="16" /></span>
            <span class="ui-dd-opt-name">{{ item.label }}</span>
          </button>
        </div>
      </Transition>
    </Teleport>
  </template>
</template>

<style scoped>
/* cr-1792 头部工具条控件规格（32px 命中盒 / --r-sm / 16px lucide 图标 / hover·active 走 --bg-hover） */
.overflow-btn {
  display: flex; align-items: center; justify-content: center;
  width: var(--ctl-h-md); height: var(--ctl-h-md); padding: 0;
  background: transparent; border: none; border-radius: var(--r-sm);
  color: var(--text-2); cursor: pointer; flex-shrink: 0;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.overflow-btn:hover:not(:disabled), .overflow-btn.active { background: var(--bg-hover); color: var(--text-1); }

/* 危险项（删除 Agent）：墨色档 err + 同色 hover 底（AgentHeaderActions 宽屏菜单同款） */
.ui-dd-opt.danger { color: var(--err); }
.ui-dd-opt.danger:hover { background: rgba(var(--err-rgb), 0.12); }

.dropdown-enter-active, .dropdown-leave-active { transition: opacity 0.12s ease, transform 0.12s ease; }
.dropdown-enter-from, .dropdown-leave-to { opacity: 0; transform: translateY(-4px); }
</style>

