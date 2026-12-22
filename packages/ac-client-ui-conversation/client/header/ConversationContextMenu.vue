<script setup lang="ts">
// ============================================================
// client/header/ConversationContextMenu.vue —— 会话页右键菜单（cr-1869）
//
// 右键会话页（头部 / 消息区——可编辑目标与选中文本让位原生菜单，判定住
// ConversationView 的 contextmenu 入口）→ 指针落点弹出。清单与窄屏溢出菜单
// 同源（HeaderMenuItems：刷新 → 视图组 → header-menu 动作项）——宽屏下各域
// 动作钮在工具条直接可达，右键菜单是同一组动作的第二入口 + 刷新的菜单位。
// 定位 = kit useContextMenu（Teleport + fixed 视口夹紧、resize / ESC 即关；滚动
// 不关——cr-1927：清单是页面级动作、不绑定落点元素，而消息区流式贴底 / 回填补挂
// 的程序性 scrollTop 赋值持续发 scroll，滚动即关会让本菜单「开即被关」，Agent
// 回复中右键等于无菜单）；点外 / 弹层互斥 = kit useClickOutside。触发 = ConversationView 持
// ref 调 open(e)（本件挂在 ConversationHeader——视图选择器模型与 ownerData
// 在那里）。
// ============================================================
import { computed, ref } from 'vue';
import { useContextMenu, useClickOutside } from '@agentchat/webui-kit';
import { useHeaderMenuItems } from './headerMenu.ts';
import HeaderMenuItems from './HeaderMenuItems.vue';
import type { HeaderWidgetOwnerData } from '../useConversationIdentity.ts';
import type { ViewModel } from './viewSelector.ts';

const props = defineProps<{
  /** 视图选择器模型（null = 本形态无视图切换——真实 agent 对） */
  viewSelector: ViewModel | null;
  /** 席位 owner 上下文（与 header-widget 同一份——菜单项按会话形态自 gate） */
  ownerData: HeaderWidgetOwnerData;
  /** 刷新在途（首屏请求 loading / converging）——刷新项禁用 + 忙指示 */
  refreshing: boolean;
}>();
const emit = defineEmits<{ (e: 'select', value: string): void; (e: 'refresh'): void }>();

/** 菜单动作项（数据席解析——version 依赖令注册 / 回收触发重算） */
const items = useHeaderMenuItems(() => props.ownerData);
const options = computed(() => props.viewSelector?.options ?? []);
const current = computed(() => props.viewSelector?.current ?? '');

const menuRef = ref<HTMLElement | null>(null);
const { open: visible, show, close, style: menuStyle } = useContextMenu({ width: 220, estHeight: 320, menuRef, closeOnScroll: false });
// 点外关闭 + 弹层互斥（kit useClickOutside——无触发器，自身区域只有菜单根）
useClickOutside(visible, close, (t) => !!menuRef.value?.contains(t));
/** 选项派发后关层（HeaderOverflowMenu run 同姿势） */
function run(action: () => void) {
  close();
  action();
}
defineExpose({ open: show });
</script>

<template>
  <Teleport to="body">
    <Transition name="dropdown">
      <div
        v-if="visible"
        ref="menuRef"
        class="conversation-context-menu ui-dd-menu"
        :style="menuStyle"
        role="menu"
        @contextmenu.prevent
      >
        <HeaderMenuItems
          :options="options"
          :current="current"
          :items="items"
          :refreshing="refreshing"
          @select="(v) => run(() => emit('select', v))"
          @refresh="run(() => emit('refresh'))"
          @action="(item) => run(item.onClick)"
        />
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dropdown-enter-active, .dropdown-leave-active { transition: opacity 0.12s ease, transform 0.12s ease; }
.dropdown-enter-from, .dropdown-leave-to { opacity: 0; transform: translateY(-4px); }
</style>

