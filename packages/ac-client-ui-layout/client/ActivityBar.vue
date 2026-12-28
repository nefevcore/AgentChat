<script setup lang="ts">
// ActivityBar.vue —— 活动栏
// 跨件消费走客户端服务面：roster（ctx.roster——ui-agents 行提供）
// + theme（ctx.theme——本族基础件）；viewer 端点 id 单源住 ac-client-runtime。
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue';
import { useClientContext, VIEWER_ID } from 'ac-client-runtime';
import { Avatar, Icon } from '@agentchat/webui-kit';
import {
  useActivityBarActions, usePrimaryPanelBadges, isActivityBarActionActive, dispatchPrimaryPanelClick,
  type ActivityBarActionDef,
} from './activityBarActions.ts';
import type { ListPanelId } from './uiStore.ts';
import { createBackupRunner, checkUpdateOnce } from './systemActions.ts';

const emit = defineEmits<{
  (e: 'openPrimaryPanel', panel: ListPanelId): void;
  (e: 'openGlobalSettings'): void;
  (e: 'openAgentSettings'): void;
  (e: 'showVersion'): void;
}>();

const props = defineProps<{
  primaryVisible: boolean;
  /** 列表槽位当前页面（活动栏高亮用） */
  primaryPanel: ListPanelId;
}>();

const clientCtx = useClientContext();
const roster = clientCtx?.roster;
const themeSvc = clientCtx?.theme;
// 未读聚合（计数器方案；缺服务 = 无徽章降级）
const unread = (clientCtx?.sessions ?? null)?.unread ?? null;

const currentAvatar = computed(() => roster?.getAgentAvatar(VIEWER_ID.value) ?? null);
const currentAgentName = computed(() => roster?.getAgentName(VIEWER_ID.value) || 'User');

// activity-bar:plugin-actions 贡献面（ctx 参数化解析——order 升序稳定）
const sortedActivityBarActions = useActivityBarActions(clientCtx);
// 主面板徽章（primary-sidebar:domain 贡献 meta.badge 供数；壳零域知识）
const primaryBadges = usePrimaryPanelBadges(clientCtx);
// 激活态插件视图动作（active() 安全求值；与顶栏三主入口互斥——入口高亮让位）
const hasActivePluginAction = computed(() => sortedActivityBarActions.value.some(isActivityBarActionActive));

// activity-bar:more-menu 贡献面（数据席位——两项硬编码之后按 order 升序追加）
const moreMenuItems = computed(() => {
  if (!clientCtx) return [];
  void clientCtx.slots.version('activity-bar:more-menu');
  return clientCtx.slots.entries('activity-bar:more-menu')
    .map((e) => ({ order: e.order ?? 100, ...(e.meta?.def as { id: string; label: string; icon?: string; onClick: () => void }) }))
    .filter((d) => typeof d.id === 'string' && typeof d.onClick === 'function')
    .sort((a, b) => a.order - b.order);
});

// ── 更多菜单 ──
const moreOpen = ref(false);
const moreTriggerRef = ref<HTMLElement | null>(null);
const menuStyle = ref<Record<string, string>>({});
const hasUpdate = ref(false);
// 备份执行器单源（systemActions.ts——与 MobileMoreSheet 同一实现）
const backup = createBackupRunner(clientCtx?.rpc);

let closeTimeout: ReturnType<typeof setTimeout> | null = null;

function updateMenuPosition() {
  if (!moreTriggerRef.value) return;
  const rect = moreTriggerRef.value.getBoundingClientRect();
  menuStyle.value = {
    position: 'fixed',
    left: `${rect.right + 4}px`,
    bottom: `${window.innerHeight - rect.bottom}px`,
  };
}

function openMore() {
  if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
  moreOpen.value = !moreOpen.value;
  if (moreOpen.value) nextTick(() => updateMenuPosition());
}

function onMoreMouseLeave() {
  closeTimeout = setTimeout(() => { moreOpen.value = false; }, 300);
}

function onMoreMouseEnter() {
  if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
}

function onItemClick(action: () => void) {
  moreOpen.value = false;
  action();
}

function runActivityBarAction(action: ActivityBarActionDef) {
  try {
    action.onClick();
  } catch (err) {
    console.error(`[ui-ext] 活动栏动作 "${action.id}" 出错:`, err);
  }
}

/** 顶栏主面板入口点击：先收起激活的插件视图动作（互斥），再按需落主面板入口 */
function onPrimaryPanelClick(panel: ListPanelId) {
  dispatchPrimaryPanelClick(
    panel,
    { primaryPanel: props.primaryPanel, primaryVisible: props.primaryVisible, actions: sortedActivityBarActions.value },
    runActivityBarAction,
    (p) => emit('openPrimaryPanel', p),
  );
}

onMounted(async () => {
  hasUpdate.value = await checkUpdateOnce(clientCtx?.rpc);
});

onUnmounted(() => {
  if (closeTimeout) clearTimeout(closeTimeout);
});
</script>

<template>
  <div class="activity-bar">
    <button class="activity-bar-avatar-btn" :aria-label="`${currentAgentName} 配置`" :title="`${currentAgentName} 配置`" @click="emit('openAgentSettings')">
      <Avatar :src="currentAvatar" :name="currentAgentName" :size="30" />
    </button>

    <!-- Agent 列表（活动栏第一位：Agent + 群组名册）；徽章 = 名册行口径未读聚合
         （direct 私信 + 群聊；single 会话时名册不可见，Agent 私信仍经此按钮提示） -->
    <button class="activity-bar-btn" :class="{ active: !hasActivePluginAction && primaryVisible && primaryPanel === 'agents' }" aria-label="Agent 列表" title="Agent 列表" @click="onPrimaryPanelClick('agents')">
      <Icon name="users" :size="22" />
      <span v-if="unread && unread.agentsTotal() > 0" class="activity-badge">{{ unread.agentsTotal() > 99 ? '99+' : unread.agentsTotal() }}</span>
    </button>

    <!-- 会话列表（独立会话页，与 Agent 列表同级）；徽章 = single 分区未读聚合
         （single 无名册行，SessionList 是其归属面板——本按钮为唯一未读提示位） -->
    <button class="activity-bar-btn" :class="{ active: !hasActivePluginAction && primaryVisible && primaryPanel === 'sessions' }" aria-label="会话列表" title="会话列表" @click="onPrimaryPanelClick('sessions')">
      <Icon name="message-circle" :size="22" />
      <span v-if="unread && unread.sessionsTotal() > 0" class="activity-badge">{{ unread.sessionsTotal() > 99 ? '99+' : unread.sessionsTotal() }}</span>
    </button>

    <!-- 前台（reception）：通道 → 判定会话 + 票叶树（ui-tickets 行经
         primary-sidebar:domain 贡献面板，壳零域知识）；徽章 = 域面板 meta.badge
         （等人中票数——与 aux rail.badge 同契约，壳安全求值） -->
    <button class="activity-bar-btn" :class="{ active: !hasActivePluginAction && primaryVisible && primaryPanel === 'reception' }" aria-label="前台" title="前台 · 任务（等人置顶）" @click="onPrimaryPanelClick('reception')">
      <Icon name="bell" :size="22" />
      <span v-if="primaryBadges.reception" class="activity-badge">{{ primaryBadges.reception }}</span>
    </button>

    <!-- 运行跟踪入口在辅助活动栏（aux 'tracking' 选区 rail 按钮）——
         左右两栏各一是冗余；主侧边栏只做导航（agents/sessions） -->

    <div class="activity-bar-spacer" />

    <!-- Token 用量入口在辅助活动栏（aux 'usage' 选区 rail 按钮）——
         本栏不重复入口 -->

    <button class="activity-bar-btn" :aria-label="themeSvc?.theme.value === 'dark' ? '切换亮色主题' : '切换暗色主题'" :title="themeSvc?.theme.value === 'dark' ? '切换亮色主题' : '切换暗色主题'" @click="themeSvc?.toggleTheme()">
      <Icon v-if="themeSvc?.theme.value === 'light'" name="sun" :size="22" />
      <Icon v-else name="moon" :size="22" />
    </button>

    <!-- 活动栏插件动作（activity-bar:plugin-actions 数据席）：宿主决定位置（底部），插件只填空 -->
    <button
      v-for="action in sortedActivityBarActions" :key="action.id"
      class="activity-bar-btn" :class="{ active: isActivityBarActionActive(action) }" :aria-label="action.label" :title="action.label" @click="runActivityBarAction(action)"
    >
      <Icon :name="action.icon" :size="22" />
    </button>

    <button class="activity-bar-btn" aria-label="全局设置" title="全局设置" @click="emit('openGlobalSettings')">
      <Icon name="settings" :size="22" />
    </button>

    <div class="more-wrapper">
      <button ref="moreTriggerRef" class="activity-bar-btn more-trigger" :class="{ active: moreOpen }" aria-label="更多" @click="openMore">
        <Icon name="more-horizontal" :size="22" />
        <span v-if="hasUpdate" class="more-dot" />
      </button>
    </div>
  </div>

  <Teleport to="body">
    <Transition name="more-fade">
      <div v-if="moreOpen" class="agentchat-more-menu" :style="menuStyle" @mouseenter="onMoreMouseEnter" @mouseleave="onMoreMouseLeave">
        <button class="agentchat-more-item" @click="onItemClick(backup.run)" :disabled="backup.busy.value">
          <Icon name="download" :size="16" />
          <span>{{ backup.busy.value ? '备份中…' : '数据备份' }}</span>
        </button>
        <button class="agentchat-more-item" @click="onItemClick(() => emit('showVersion'))">
          <Icon name="badge-check" :size="16" />
          <span>检查更新</span>
          <span v-if="hasUpdate" class="agentchat-more-item-dot" />
        </button>
        <!-- more-menu 席位贡献（行卸载即消失，不残留） -->
        <button v-for="item in moreMenuItems" :key="item.id" class="agentchat-more-item" @click="onItemClick(item.onClick)">
          <Icon v-if="item.icon" :name="item.icon" :size="16" />
          <span>{{ item.label }}</span>
        </button>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.activity-bar {
  width: 48px;
  background: var(--bg-nav); /* 容器底——bg-hover 是悬停反馈色不是容器底 */
  display: flex; flex-direction: column; align-items: center;
  flex-shrink: 0; padding: 8px 0; gap: 4px;
  border-right: 1px solid var(--line);
  position: relative; z-index: 10;
}

.activity-bar-avatar-btn {
  display: flex; align-items: center; justify-content: center;
  width: 36px; height: 36px; border: none; border-radius: var(--r-sm);
  background: transparent; /* 无底色：圆形头像外不再露出色块 */
  cursor: pointer; transition: transform 0.15s, box-shadow 0.15s;
  margin-bottom: 8px; padding: 0; overflow: hidden; flex-shrink: 0; position: relative;
}
.activity-bar-avatar-btn:hover { transform: scale(1.1); box-shadow: 0 0 0 2px var(--primary); }

.activity-bar-btn {
  display: flex; align-items: center; justify-content: center;
  width: 40px; height: 40px; border: none; border-radius: var(--r-sm); background: none;
  color: var(--text-3); cursor: pointer;
  transition: color 0.15s, background 0.15s; position: relative;
}
.activity-bar-btn:hover { color: var(--text-1); background: var(--primary-light); } /* bg-nav 上 bg-hover 对比仅 1.1，悬停改主色染 */
.activity-bar-btn.active { color: var(--text-1); }
.activity-bar-btn.active::before {
  content: ''; position: absolute; left: 0; top: 8px; bottom: 8px;
  width: 2px; background: var(--primary); border-radius: 0 2px 2px 0;
}

.activity-bar-spacer { flex: 1; }
.more-wrapper { position: relative; z-index: 10; }

/* 未读角标（AgentList .unread-badge 同配方；--err-status 状态色系） */
.activity-badge {
  position: absolute; top: 2px; right: 2px; min-width: 15px; height: 15px; padding: 0 4px;
  border-radius: 8px; background: var(--err-status); color: #fff;
  font-size: 10px; line-height: 15px; text-align: center; font-weight: 600;
  pointer-events: none; box-sizing: border-box;
}

/* 更新可用提示点（#ef4444 字面值归一 --err-status 图形档令牌——
   状态点取 3.0 线状态色，与 .ms-dot 同步归一） */
.more-dot {
  position: absolute; top: 6px; right: 6px; width: 8px; height: 8px;
  background: var(--err-status); border-radius: 50%; border: 1.5px solid var(--bg-nav); z-index: 1;
}

.more-fade-enter-active, .more-fade-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.more-fade-enter-from, .more-fade-leave-to { opacity: 0; transform: translateY(-4px); }
</style>

<style>
.agentchat-more-menu {
  min-width: 180px;
  background: var(--bg-raised);
  border: 1px solid var(--line);
  border-radius: var(--r-md); box-shadow: var(--shadow-pop);
  padding: 4px; overflow: hidden; z-index: 9999;
}

.agentchat-more-item {
  display: flex; align-items: center; gap: 8px;
  width: 100%; padding: 8px 12px; border: none; border-radius: var(--r-sm); background: none;
  color: var(--text-1); font-size: 13px;
  cursor: pointer; text-align: left; transition: background 0.1s; position: relative;
}
.agentchat-more-item:hover { background: var(--role-hover-bg); }
.agentchat-more-item svg { flex-shrink: 0; color: var(--text-3); }

/* 菜单内同款提示点（--err-status 同 more-dot） */
.agentchat-more-item-dot {
  margin-left: auto; width: 7px; height: 7px;
  background: var(--err-status); border-radius: 50%; flex-shrink: 0;
}
.agentchat-more-item:disabled { opacity: 0.6; cursor: wait; }
</style>
