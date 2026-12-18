// ============================================================
// client/SingleHeaderActions.vue —— 会话头独立会话动作族
//（会话区重构自 ConversationView 内联迁域归位：conversation:header-widget
//  贡献 order 30——single 形态的更多菜单（归档独立会话）；确认弹窗随件
//  内迁〔GroupDrawer 同款姿势——M29 P1-2 先例〕。ownerProps = { form,
//  single }，非 single 形态整体自隐。cr-1799：窄屏动作钮不占格——重命名 /
//  归档收进头部溢出菜单（conversation:header-menu 贡献，index.ts 注册），本
//  组件按 ui.narrow 自隐按钮、保留弹窗，经 headerActionsBus 接菜单请求执行。）
// ============================================================

<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { ConfirmBody, Icon, Modal, useAnchoredMenu, useClickOutside } from '@agentchat/webui-kit';
import { useClientContext } from 'ac-client-runtime';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useSingleHeaderActionsBus } from './headerActionsBus.ts';
import type { SingleSession } from './index.ts';

const props = defineProps<{
  /** 席位 owner 上下文透传（D16-③：ConversationView 经 SlotOutlet data 传入） */
  data: {
    form?: 'direct' | 'group' | 'single' | 'pair';
    /** 独立会话（single 形态非空） */
    single?: SingleSession | null;
  };
}>();

const roster = useRosterCore();
const ui = useUiStore();
const singlesBoard = useClientContext()?.singleBoard;

const single = toRef(() => props.data.single);

/** 形态 gate：仅 single（direct 的 Agent 动作归 agents 贡献） */
const applicable = computed(() => props.data.form === 'single' && !!single.value);

const title = computed(() => {
  const s = single.value;
  if (!s) return '';
  // 空会话（lastActivity 缺席）或未选预设 = 恒「新会话」——切换预设不改回落形状（cr-891）
  if (!s.lastActivity || !s.agentId) return s.title || '新会话';
  const name = roster.getAgentName(s.agentId) || s.agentId;
  return s.title || `${name} · 独立会话`;
});

// ── 重命名会话（title 覆盖；自动标题有 title 即不再触发，手改名稳居）──
const renameOpen = ref(false);
const renameValue = ref('');
const renameError = ref('');
const renaming = ref(false);

function askRename() {
  showMoreMenu.value = false;
  renameValue.value = single.value?.title ?? '';
  renameError.value = '';
  renameOpen.value = true;
}

async function confirmRename() {
  const s = single.value;
  if (!s || renaming.value) return;
  const title = renameValue.value.trim();
  if (!title) { renameError.value = '标题不能为空'; return; }
  renaming.value = true;
  renameError.value = '';
  try {
    await singlesBoard?.updateSession(s.id, { title });
    renameOpen.value = false;
  } catch (err: any) {
    renameError.value = `重命名失败: ${err.message}`;
  } finally {
    renaming.value = false;
  }
}

// ── 更多菜单（归档独立会话）──
// cr-1540：菜单 Teleport 到 body + fixed 视口锚定（kit useAnchoredMenu）。原
// absolute 形态坐在 .chat-header 里——头部被 .chat-view{overflow:hidden} 裁剪、
// 又与右侧 aux 活动栏（z-10）同层比序：贴右缘的「更多」菜单一半出屏、一半被栏盖。
const showMoreMenu = ref(false);
const moreTriggerRef = ref<HTMLElement>();
const { style: moreMenuStyle } = useAnchoredMenu(showMoreMenu, moreTriggerRef, closeMoreMenu, { width: 180, align: 'right', estHeight: 100 });
/** 菜单根（Teleport 到 body——与触发器不同树，isInside 要两处都判） */
const moreMenuRef = ref<HTMLElement | null>(null);
// 点外关闭 + 弹层互斥（cr-1859：kit useClickOutside）
useClickOutside(showMoreMenu, closeMoreMenu, (t) => !!((moreMenuRef.value && moreMenuRef.value.contains(t)) || (moreTriggerRef.value && moreTriggerRef.value.contains(t))));
function toggleMoreMenu() {
  showMoreMenu.value = !showMoreMenu.value;
}
function closeMoreMenu() { showMoreMenu.value = false; }


// ── 归档确认（自内核原样迁入：消息保留，可从数据目录找回）──
const archiveOpen = ref(false);
const archiveError = ref('');
const archiving = ref(false);

function askArchive() {
  showMoreMenu.value = false;
  archiveError.value = '';
  archiveOpen.value = true;
}

async function confirmArchive() {
  const s = single.value;
  if (!s || archiving.value) return;
  archiving.value = true;
  archiveError.value = '';
  try {
    await singlesBoard?.archive(s.id);
    archiveOpen.value = false;
  } catch (err: any) {
    archiveError.value = `归档失败: ${err.message}`;
  } finally {
    archiving.value = false;
  }
}

// ── 窄屏溢出菜单请求（cr-1799：菜单项经 headerActionsBus 转交——本组件是
// 重命名 / 归档弹窗的执行方）──
useSingleHeaderActionsBus((action) => {
  if (action === 'rename') askRename();
  else askArchive();
});
</script>

<template>
  <template v-if="applicable">
    <!-- 窄屏（cr-1799）：动作钮让位头部溢出菜单，只留弹窗与总线执行面 -->
    <template v-if="!ui.narrow">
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
            <button class="dropdown-item ui-dd-opt" @click="askRename">
              <Icon name="pencil" :size="14" />
              重命名会话
            </button>
            <button class="dropdown-item ui-dd-opt danger" @click="askArchive">
              <Icon name="file-archive" :size="14" />
              归档独立会话
            </button>
          </div>
        </Transition>
        </Teleport>
      </div>
    </template>

    <!-- 重命名会话对话框 -->
    <Modal :visible="renameOpen" :width="380" @close="renameOpen = false">
      <div class="rename-dialog">
        <h4>重命名会话</h4>
        <div class="rename-field">
          <input v-model="renameValue" type="text" placeholder="会话标题" maxlength="60" @keyup.enter="confirmRename" />
        </div>
        <div v-if="renameError" class="delete-error">{{ renameError }}</div>
        <div class="dialog-actions">
          <button class="btn-cancel" @click="renameOpen = false" :disabled="renaming">取消</button>
          <button class="btn-rename" @click="confirmRename" :disabled="renaming">{{ renaming ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </Modal>

    <!-- 归档确认对话框（kit ConfirmBody——cr-157；归档非破坏性 → danger=false） -->
    <Modal :visible="archiveOpen" :width="380" @close="archiveOpen = false">
      <ConfirmBody
        title="归档独立会话"
        confirm-text="确认归档"
        :busy="archiving"
        @cancel="archiveOpen = false"
        @confirm="confirmArchive"
      >
        <template #default>
          <p class="delete-warning">确定要归档 <strong>{{ title }}</strong> 吗？</p>
          <p class="delete-detail">此操作将归档该会话（消息保留，可从数据目录找回），<span class="delete-emphasis">归档后不再出现在列表中。</span></p>
          <div v-if="archiveError" class="delete-error">{{ archiveError }}</div>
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

/* 更多菜单：容器/选项面归 kit dropdown.css 配方（.ui-dd-menu/.ui-dd-opt，cr-329 同款）；
   定位/宽度/右锚定全由 kit useAnchoredMenu inline 给（cr-1540），本地无定位规则 */
.more-menu-wrapper { display: flex; }

.dropdown-item.danger { color: var(--err); }
.dropdown-item.danger:hover { background: rgba(var(--err-rgb), 0.12); color: var(--err); }
.dropdown-enter-active, .dropdown-leave-active { transition: opacity 0.12s ease, transform 0.12s ease; }
.dropdown-enter-from, .dropdown-leave-to { opacity: 0; transform: translateY(-4px); }
</style>

<style>
/* 归档弹体框架已迁 kit ConfirmBody（cr-157）；此处仅留富文本正文修饰
   （delete-warning/detail/emphasis/error——rename 弹窗复用 error） */
.delete-warning { margin: 0 0 4px; font-size: 14px; color: var(--text-2); }
.delete-warning strong { color: var(--err); }
.delete-detail { margin: 0 0 4px; font-size: 12px; color: var(--text-3); line-height: 1.6; }
.delete-emphasis { color: var(--err); font-weight: 600; }
.delete-error { font-size: 12px; color: var(--err); margin-bottom: 8px; }
/* 重命名会话对话框（与归档对话框同款布局） */
.rename-dialog { padding: 28px 24px 20px; }
.rename-dialog h4 { margin: 0 0 12px; font-size: 16px; font-weight: 600; color: var(--text-1); text-align: center; }
.rename-field input { width: 100%; box-sizing: border-box; padding: 9px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); font-size: 13px; background: transparent; color: var(--text-1); outline: none; }
.rename-field input:focus { border-color: var(--primary); }
.btn-rename { padding: 8px 20px; border: none; border-radius: var(--r-sm); background: var(--primary); color: var(--on-primary); font-size: 13px; cursor: pointer; font-weight: 500; }
.btn-rename:hover { filter: brightness(1.08); }
.btn-rename:disabled { opacity: 0.6; cursor: default; }
</style>
