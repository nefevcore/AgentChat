<!-- ============================================================ -->
<!-- client/MobileMoreSheet.vue —— 移动端「更多」面板

TabBar「更多」的承载，四段：
  ① 头像行（点按 = openAgentSettings(viewer)，同 ActivityBar 头像钮）；
  ② 常用项（主题切换/全局设置/数据备份/检查更新）；
  ③ 面板区：主面板入口（不占底部 tab 的 primary-sidebar:domain 贡献——前台
     reception 等；点按 → openPrimaryPanel 整页切换）+ aux 选区全量入口
     （auxSidebarRailDefs——各域行声明的 rail 资产 + available 谓词；含
     badge）。窄屏辅助活动栏不渲染，此区是各选区在手机端的唯一入口；点按
     → openAuxPanel（域侧激活 + 显式置位 + 展开）→ AuxSidebarHost 窄屏全屏
     Sheet 呈现。
  ④ 插件动作（activity-bar:plugin-actions 数据席同款消费）。
形态 = webui-kit Sheet 原语（Teleport + 底部滑入 ≤200ms）。
-->
<script setup lang="ts">
import { ref, computed, inject, watch, onMounted, onBeforeUnmount } from 'vue';
import { Avatar, Icon, Sheet } from '@agentchat/webui-kit';
import { useClientContext, VIEWER_ID } from 'ac-client-runtime';
import { useUiStore, MOBILE_TAB_PANELS, type ListPanelId } from './uiStore.ts';
import { faceRef, switchFace, type Face } from './face.ts';
import { useActivityBarActions, usePrimaryPanelMetas, type ActivityBarActionDef } from './activityBarActions.ts';
import { auxSidebarRailDefs, auxBadgeText, badgeTextOf, type AuxSidebarPanelDef } from './auxSidebarViews.ts';
import { createBackupRunner, checkUpdateOnce } from './systemActions.ts';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const ui = useUiStore();
const clientCtx = useClientContext();
const roster = clientCtx?.roster;
const themeSvc = clientCtx?.theme;

const currentAvatar = computed(() => roster?.getAgentAvatar(VIEWER_ID.value) ?? null);
const currentAgentName = computed(() => roster?.getAgentName(VIEWER_ID.value) || 'User');
const sortedActivityBarActions = useActivityBarActions(clientCtx);
const primaryMetas = usePrimaryPanelMetas(clientCtx);

// ── 面板区（aux 选区入口——域行声明驱动，壳零域知识）──
// 清单与徽章在「每次打开时」重算：available()/badge() 读的是各域 store 态，
// computed 追踪不到（安全求值契约本就是命令式读取）——打开时快照即正确观感。
const panelList = ref<Array<{ def: AuxSidebarPanelDef; badge: string }>>([]);
function openPanel(def: AuxSidebarPanelDef) {
  emit('close');
  ui.openAuxPanel(def);
}
// 不占 tab 的主面板入口（primary-sidebar:domain 贡献——如前台 reception）：
// 同样打开时重算徽章；点按 = 整页切 primaryPanel 并收起 sheet
const primaryList = ref<Array<{ panel: string; title: string; icon: string; badge: string }>>([]);
function openPrimary(panel: string) {
  emit('close');
  ui.openPrimaryPanel(panel as ListPanelId);
}
watch(() => props.visible, (v) => {
  if (!v) return;
  panelList.value = auxSidebarRailDefs().map((def) => ({ def, badge: auxBadgeText(def) }));
  primaryList.value = primaryMetas.value
    .filter((m) => !MOBILE_TAB_PANELS.has(m.panel))
    .map((m) => {
      let badge = '';
      try { badge = badgeTextOf(m.badge?.()); } catch { /* 抛错 = 不渲染（与活动栏同契约） */ }
      return { panel: m.panel, title: m.title ?? m.panel, icon: m.icon ?? 'columns-2', badge };
    });
}, { immediate: true });

function act(fn: () => void) { emit('close'); fn(); }

/** 插件动作执行（同 ActivityBar.runActivityBarAction：缺陷动作不击穿面板） */
function runAction(action: ActivityBarActionDef) {
  try {
    action.onClick();
  } catch (err) {
    console.error('[ui-ext] 活动栏动作 "' + action.id + '" 出错:', err);
  }
}

// ── 返回键消费：面板开着时消费返回（关面板，不退后台）──
const registerBack = inject<((fn: () => boolean) => () => void) | null>('registerBackConsumer', null);
let offBack: (() => void) | null = null;
if (registerBack) {
  offBack = registerBack(() => {
    if (!props.visible) return false;
    emit('close');
    return true;
  });
}
onBeforeUnmount(() => offBack?.());

// ── 备份（systemActions.ts 单源——与 ActivityBar 同一实现）──
const backup = createBackupRunner(clientCtx?.rpc);

const hasUpdate = ref(false);
onMounted(async () => {
  hasUpdate.value = await checkUpdateOnce(clientCtx?.rpc);
});
</script>

<template>
  <Sheet :visible="visible" title="更多" @close="emit('close')">
    <!-- ① 头像行（同 ActivityBar 头像钮语义：viewer 配置） -->
    <button class="ms-profile" @click="act(() => ui.openAgentSettings(VIEWER_ID))">
      <Avatar :src="currentAvatar" :name="currentAgentName" :size="36" />
      <span class="ms-profile-name">{{ currentAgentName }}</span>
      <Icon name="chevron-right" :size="16" />
    </button>

    <div class="ms-divider" />

    <!-- ② 常用项（主题三档——跟随系统缺省 + 明暗固定档） -->
    <button class="ms-item" @click="act(() => themeSvc?.followSystem())">
      <Icon name="monitor" :size="18" />
      <span>跟随系统</span>
      <span v-if="themeSvc?.preference.value === 'system'" class="ms-badge ms-badge-on">当前</span>
    </button>
    <button class="ms-item" @click="act(() => themeSvc?.setTheme('dark'))">
      <Icon name="moon" :size="18" />
      <span>暗色主题</span>
      <span v-if="themeSvc?.preference.value === 'dark'" class="ms-badge ms-badge-on">当前</span>
    </button>
    <button class="ms-item" @click="act(() => themeSvc?.setTheme('light'))">
      <Icon name="sun" :size="18" />
      <span>亮色主题</span>
      <span v-if="themeSvc?.preference.value === 'light'" class="ms-badge ms-badge-on">当前</span>
    </button>
    <button class="ms-item" @click="act(() => ui.openGlobalSettings())">
      <Icon name="settings" :size="18" />
      <span>全局设置</span>
    </button>
    <!-- 面开关（cr-2201）：手机面 ↔ 桌面面——写 localStorage 覆盖后整页重载（行集
         与降级行的席位贡献随面重装配）；当前面按自动判定时切到另一面、否则切回 -->
    <button class="ms-item" @click="act(() => switchFace(faceRef === 'mobile' ? 'desktop' : 'mobile'))">
      <Icon :name="faceRef === 'mobile' ? 'monitor' : 'smartphone'" :size="18" />
      <span>{{ faceRef === 'mobile' ? '切换到桌面界面' : '切换到手机界面' }}</span>
    </button>
    <button class="ms-item" @click="act(backup.run)" :disabled="backup.busy.value">
      <Icon name="download" :size="18" />
      <span>{{ backup.busy.value ? '备份中…' : '数据备份' }}</span>
    </button>
    <button class="ms-item" @click="act(() => ui.openVersion())">
      <Icon name="badge-check" :size="18" />
      <span>检查更新</span>
      <span v-if="hasUpdate" class="ms-dot" />
    </button>

    <!-- ③ 面板区（主面板入口〔不占 tab 的 primary-sidebar:domain 贡献〕+ aux 选区全量入口——窄屏唯一通路） -->
    <template v-if="primaryList.length > 0">
      <div class="ms-divider" />
      <div class="ms-section">面板</div>
      <button
        v-for="p in primaryList"
        :key="p.panel"
        class="ms-item"
        :class="{ 'ms-item--on': ui.primaryPanel === p.panel }"
        @click="openPrimary(p.panel)"
      >
        <Icon :name="p.icon" :size="18" />
        <span>{{ p.title }}</span>
        <span v-if="ui.primaryPanel === p.panel" class="ms-badge ms-badge-on">当前</span>
        <span v-else-if="p.badge" class="ms-badge">{{ p.badge }}</span>
      </button>
    </template>
    <template v-if="panelList.length > 0">
      <div class="ms-divider" />
      <div class="ms-section">辅助面板</div>
      <button
        v-for="p in panelList"
        :key="p.def.id"
        class="ms-item"
        :title="p.def.rail?.title"
        @click="openPanel(p.def)"
      >
        <Icon :name="p.def.rail!.icon" :size="18" />
        <span>{{ p.def.rail!.title }}</span>
        <span v-if="p.badge" class="ms-badge">{{ p.badge }}</span>
      </button>
    </template>

    <!-- ④ 插件动作 -->
    <template v-if="sortedActivityBarActions.length > 0">
      <div class="ms-divider" />
      <button
        v-for="action in sortedActivityBarActions"
        :key="action.id"
        class="ms-item"
        @click="act(() => runAction(action))"
      >
        <Icon :name="action.icon" :size="18" />
        <span>{{ action.label }}</span>
      </button>
    </template>
  </Sheet>
</template>

<style scoped>
.ms-section { padding: 6px 16px 2px; font-size: 11.5px; font-weight: 600; color: var(--text-3); letter-spacing: .3px; }
.ms-profile {
  display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px 16px;
  border: none; background: none; cursor: pointer; text-align: left;
  color: var(--text-1); font-size: 15px; font-weight: 600;
}
.ms-profile:hover { background: var(--bg-hover); }
.ms-profile-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ms-divider { height: 1px; background: var(--line); margin: 6px 16px; }
.ms-item {
  display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px 16px;
  border: none; background: none; cursor: pointer; text-align: left;
  color: var(--text-1); font-size: 14px; position: relative;
}
.ms-item:hover { background: var(--bg-hover); }
.ms-item:disabled { opacity: .6; cursor: wait; }
.ms-item svg { color: var(--text-3); flex-shrink: 0; }
/* 更新提示点（#ef4444 归一 --err-status 图形档令牌） */
.ms-dot { position: absolute; right: 16px; top: 50%; transform: translateY(-50%); width: 8px; height: 8px; border-radius: 50%; background: var(--err-status); }
.ms-badge {
  margin-left: auto; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--r-full); background: var(--primary); color: var(--on-primary);
  font-size: 10.5px; font-weight: 600; line-height: 1;
}
.ms-badge-on { background: var(--primary); }
</style>