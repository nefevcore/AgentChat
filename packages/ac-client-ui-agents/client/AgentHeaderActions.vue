// ============================================================
// client/AgentHeaderActions.vue —— 会话头 Agent 动作族
//（会话区重构自 ConversationView 内联迁域归位：conversation:header-widget
//  贡献 order 30——direct 形态的「Agent 配置」按钮 + 更多菜单（删除
//  Agent）；确认弹窗随件内迁〔GroupDrawer 同款姿势——M29 P1-2 先例〕，
//  conversation 零删除编排。ownerProps = { form, agentId }，非 direct
//  形态整体自隐。cr-1799：窄屏动作钮不占格——配置 / 删除收进头部溢出
//  菜单（conversation:header-menu 贡献，index.ts 注册），本组件按 ui.narrow
//  自隐按钮、保留确认弹窗，经 headerActionsBus 接菜单请求执行。）
// ============================================================

<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { ConfirmBody, Icon, Modal, Tooltip, useAnchoredMenu, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from './rosterAccess.ts';
import { deleteAgent } from './rosterApi.ts';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useAgentHeaderActionsBus } from './headerActionsBus.ts';

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    form?: 'direct' | 'group' | 'single' | 'pair';
    /** 头部目标 Agent（direct = 激活 Agent） */
    agentId?: string | null;
  };
}>();

const roster = useRosterCore();
const ui = useUiStore();
// rpc 契约面（宿主 'rpc' 服务——删除经此）
const rpc = useClientContext()?.rpc ?? null;

const agentId = toRef(() => props.data.agentId);

/** 形态 gate：仅 direct（group/single/pair 各归其域贡献） */
const applicable = computed(() => props.data.form === 'direct' && !!agentId.value);

const agentName = computed(() => {
  const id = agentId.value;
  if (!id) return '';
  return roster.getAgentName(id) || id;
});

/** 打开 Agent 配置（预设 Agent 无实体配置，不显示设置入口） */
const showSettings = computed(() => applicable.value && !roster.isPreset(agentId.value || ''));
function openSettings() {
  if (agentId.value) ui.openAgentSettings(agentId.value);
}

// ── 窄屏溢出菜单请求（cr-1799：菜单项经 headerActionsBus 转交——本组件是
// 有态面的执行方；设置项的菜单贡献已按 showSettings 自 gate，此处仍守一道）──
useAgentHeaderActionsBus((action) => {
  if (action === 'settings') {
    if (showSettings.value) openSettings();
  } else {
    askDelete();
  }
});

// ── 更多菜单（危险操作：删除 Agent）──
// cr-1540：菜单 Teleport 到 body + fixed 视口锚定（kit useAnchoredMenu）——
// 原 absolute 形态被 .chat-view 裁剪且与右侧 aux 活动栏同层比序（见 SingleHeaderActions）。
const showMoreMenu = ref(false);
const moreTriggerRef = ref<HTMLElement>();
const { style: moreMenuStyle } = useAnchoredMenu(showMoreMenu, moreTriggerRef, closeMoreMenu, { width: 180, align: 'right', estHeight: 60 });
/** 菜单根（Teleport 到 body——与触发器不同树，isInside 要两处都判） */
const moreMenuRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside）
useClickOutside(showMoreMenu, closeMoreMenu, (t) => !!((moreMenuRef.value && moreMenuRef.value.contains(t)) || (moreTriggerRef.value && moreTriggerRef.value.contains(t))));
function toggleMoreMenu() {
  showMoreMenu.value = !showMoreMenu.value;
}
function closeMoreMenu() { showMoreMenu.value = false; }


// ── 删除确认（自内核原样迁入；群删除已随 GroupDrawer 住 ui-group）──
const deleteOpen = ref(false);
const deleteError = ref('');
const deleting = ref(false);

function askDelete() {
  showMoreMenu.value = false;
  deleteError.value = '';
  deleteOpen.value = true;
}

async function confirmDelete() {
  if (!agentId.value || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    if (rpc) await deleteAgent(agentId.value, rpc);
    if (roster.activeAgentId.value === agentId.value) roster.selectAgent(agentId.value);
    roster.requestAgents();
    deleteOpen.value = false;
  } catch (err: any) {
    deleteError.value = `删除失败: ${err.message}`;
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <template v-if="applicable">
    <!-- 窄屏（cr-1799）：动作钮让位头部溢出菜单，只留弹窗与总线执行面 -->
    <template v-if="!ui.narrow">
      <!-- Agent 配置（预设 Agent 无实体配置，不显示设置入口） -->
      <Tooltip v-if="showSettings" text="Agent 配置" placement="bottom">
        <button type="button" class="settings-btn" aria-label="Agent 配置" @click="openSettings">
          <Icon name="settings" :size="16" />
        </button>
      </Tooltip>

      <!-- 更多操作菜单（危险操作：删除 Agent；工具定义预览已移除——
           Agent 配置的插件工具面覆盖） -->
      <div class="more-menu-wrapper">
        <button
          ref="moreTriggerRef"
          type="button"
          class="settings-btn"
          :class="{ active: showMoreMenu }"
          aria-label="更多操作"
          aria-haspopup="menu"
          :aria-expanded="showMoreMenu"
          @click.stop="toggleMoreMenu"
        >
          <Icon name="more-horizontal" :size="16" />
        </button>
        <Teleport to="body">
        <Transition name="dropdown">
          <div v-if="showMoreMenu" ref="moreMenuRef" class="more-dropdown ui-dd-menu" :style="moreMenuStyle" @click.stop>
            <button class="dropdown-item ui-dd-opt danger" @click="askDelete">
              <Icon name="trash" :size="14" />
              删除 Agent
            </button>
          </div>
        </Transition>
        </Teleport>
      </div>
    </template>

    <!-- 删除确认对话框（kit ConfirmBody——cr-157 归一三份 delete-dialog 副本） -->
    <Modal :visible="deleteOpen" :width="380" @close="deleteOpen = false">
      <ConfirmBody
        title="永久删除 Agent"
        confirm-text="确认删除"
        danger
        :busy="deleting"
        @cancel="deleteOpen = false"
        @confirm="confirmDelete"
      >
        <template #default>
          <p class="delete-warning">确定要删除 <strong>{{ agentName }}</strong> 吗？</p>
          <p class="delete-detail">此操作将删除该 Agent 的所有配置、会话历史和凭据，<span class="delete-emphasis">不可恢复，不可撤销。</span></p>
          <div v-if="deleteError" class="delete-error">{{ deleteError }}</div>
        </template>
      </ConfirmBody>
    </Modal>
  </template>
</template>

<style scoped>
/* cr-1792：对齐头部工具条控件规格（32px 命中盒 / --r-sm / 16px 图标 / hover·active 走 --bg-hover） */
.settings-btn {
  display: flex; align-items: center; justify-content: center;
  width: var(--ctl-h-md); height: var(--ctl-h-md); padding: 0;
  background: transparent; border: none; border-radius: var(--r-sm);
  color: var(--text-2); cursor: pointer; flex-shrink: 0;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.settings-btn:hover:not(:disabled), .settings-btn.active { background: var(--bg-hover); color: var(--text-1); }
.settings-btn:disabled { opacity: 0.5; cursor: not-allowed; }

/* 更多菜单：容器/选项已归 kit dropdown.css 配方（.ui-dd-menu/.ui-dd-opt，
   cr-157——与 Select/ChatInput/TagChoice 同语言）；定位/宽度/右锚定全由 kit
   useAnchoredMenu inline 给（cr-1540——cr-1538 的 .right 变体是 absolute 形态的
   右锚定，teleport 后不再适用）；此处仅留 danger 语义着色 */
.more-menu-wrapper { display: flex; }
.dropdown-item.danger { color: var(--err); }
.dropdown-item.danger:hover { background: rgba(var(--err-rgb), 0.12); color: var(--err); }
.dropdown-enter-active, .dropdown-leave-active { transition: opacity 0.12s ease, transform 0.12s ease; }
.dropdown-enter-from, .dropdown-leave-to { opacity: 0; transform: translateY(-4px); }
</style>

<style>
/* 弹体框架已迁 kit ConfirmBody（cr-157）；此处仅留富文本正文修饰 */
.delete-warning { margin: 0 0 4px; font-size: 14px; color: var(--text-2); }
.delete-warning strong { color: var(--err); }
.delete-detail { margin: 0 0 4px; font-size: 12px; color: var(--text-3); line-height: 1.6; }
.delete-emphasis { color: var(--err); font-weight: 600; }
.delete-error { font-size: 12px; color: var(--err); margin-bottom: 8px; }
</style>
