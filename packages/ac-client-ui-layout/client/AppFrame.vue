<script setup lang="ts">
// ============================================================
// client/AppFrame.vue —— layout 基础件视图（占 root 席位）
//
// 「壳也是插件」：页面骨架（VSCode 布局同款词汇）：
//   [menu-bar 顶部菜单栏·预留]
//   [activity-bar 活动栏][primary-sidebar 主侧边栏][main 主面板]
//   [aux-sidebar 辅助侧边栏]
//   [bottom-panel 底部面板·预留][status-bar 底部状态栏·预留]
//   + overlay 全局覆盖层（非布局区域）。三预留席已 declare 占名，实现
//   时壳重构顶部/底部布局后开口。已开口区域挂载点：
//   · activity-bar    —— ActivityBarHost（壳件出厂贡献）
//   · primary-sidebar —— 三面板壳（壳件出厂贡献）
//   · main            —— 主区视图选举（MainViewHost——keyed 选举多选一：
//                        chat=视角容器兜底 / tracking=运行矩阵 / …；让位
//                        协议随各条目 active() 住 owning 行，壳零域知识）
//   · aux-sidebar     —— 选区选举（AuxSidebarHost——工作区是众多选区之一，
//                        NULL 扩展位与各选区同级；AuxActivityBar 辅助活动
//                        栏按钮资产随条目 def 住 owning 行，壳零域知识）
//   · overlay         —— 全局弹窗（域行/基础件贡献）
// 外部贡献经同轴 order 与宿主内置项合并。
// ============================================================
import { ref, computed, onMounted, onBeforeUnmount, provide } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import ResizeHandle from './ResizeHandle.vue';
import MainViewHost from './MainViewHost.vue';
import AuxSidebarHost from './AuxSidebarHost.vue';
import { SlotOutlet } from 'ac-client-ui-renderer/client/api';
import { ToastHost } from '@agentchat/webui-kit';
import { useThemeStore } from 'ac-client-ui-theme/client/api';
import { useUiStore } from './uiStore.ts';
import MobileTabBar from './MobileTabBar.vue';
import { registerBackHandler } from './historyFlag.ts';
import { VIEWER_ID } from 'ac-client-runtime';

const clientCtx = useClientContext();

// 全局连接条：wire 断开时顶部提示（不止会话页——布局外壳未加载/切到
// 其他主区视图时同样可见，移动端回前台慢重连期尤其明显）。
// 初值取现态（注册顺序竞态防线——与 ConversationView 同款裁决），桩缺省按已
// 连接处理（离线桩不误显断连条）。
const rpc = clientCtx?.rpc;
const wireConnected = ref(rpc?.connected?.() ?? true);
rpc?.onOpen?.(() => { wireConnected.value = true; });
rpc?.onClose?.(() => { wireConnected.value = false; });
// 链路级断线：桥与链路解耦后链路死而桥活——wire
// WS（连本地回环桥）无感断线，connected 恒 true。安卓壳把 RemoteSession 状态
// 以 remote/link-state 事件帧广播（online | reconnecting），此处消费：非 online
// 即打横幅（与 wire 断线同一条，语义都是「与核心端的链路断了」）。缺帧 = 桌面
// 端（无壳广播）或旧壳，不误显。
const offLinkState = rpc?.onEvent((type, args) => {
  if (type !== 'remote/link-state') return;
  wireConnected.value = args[0] === 'online';
}) ?? (() => undefined);
onBeforeUnmount(() => { offLinkState(); });

// 初始化主题
useThemeStore();

const ui = useUiStore();

/** 消息左右对齐基准（用户消息靠右；viewer 端点 id 单源住 runtime） */
provide('settingsAgentId', ref(VIEWER_ID.value));
/** Agent 设置入口（聊天页/侧边栏调用，打开设置面板并定位到该 Agent） */
provide('openAgentSettings', (agentId: string) => ui.openAgentSettings(agentId));
provide('pushMainIfNarrow', () => ui.pushMainIfNarrow());
provide('closeMobileMain', () => ui.closeMobileMain());

// ── 窄屏 root/push 导航：narrow 单源 + Android 返回键消费链 ──
const narrow = computed(() => ui.narrow);

/** 返回键消费判定（逐层：sheet 在前——MobileTabBar moreOpen 是组件本地态，
 *  经 provide/inject 通道上提消费；push 页次之；root 页未消费 = 退后台） */
const backConsumers = new Set<() => boolean>();
provide('registerBackConsumer', (fn: () => boolean) => {
  backConsumers.add(fn);
  return () => { backConsumers.delete(fn); };
});

const offBack = registerBackHandler(() => {
  // 0) 设置面板（z1000 全屏表单流——比 sheet 更顶层的 overlay）
  if (ui.globalSettingsVisible) { ui.closeSettings(); return { handled: true, via: 'settings' }; }
  // 1) 最顶层覆盖（more sheet / aux 全屏 sheet）：注册消费者逐层询问
  //    （后注册者在上层——倒序遍历；任一消费即止）
  for (const fn of [...backConsumers].reverse()) {
    if (fn()) return { handled: true, via: 'overlay' };
  }
  // 2) push 会话页：关之
  if (ui.mobileMainOpen) { ui.closeMobileMain(); return { handled: true, via: 'mobile-main' }; }
  // 3) root 层：未消费（壳执行默认 = moveTaskToBack 退后台）
  return { handled: false, via: 'root' };
});
onBeforeUnmount(() => offBack());
</script>

<template>
  <div class="app-layout">

    <!-- 全局连接条：wire 断开 = 顶部横幅（重连由 wire 自身退避处理，
         此处纯提示）。绝对定位不占布局流，窄屏同样可见。 -->
    <div v-if="!wireConnected" class="conn-banner" role="status">
      连接已断开，正在重连…
    </div>

    <!-- ① 活动栏（seat: activity-bar——VSCode Activity Bar 同款；出厂贡献
         = ActivityBarHost）。窄屏不渲染（底部 tab 栏接管导航） -->
    <SlotOutlet v-if="!narrow" name="activity-bar" />

    <!-- ② 主侧边栏（seat: primary-sidebar——VSCode Primary Side Bar 同款；
         出厂贡献 = 面板壳——agents/sessions/tracking/reception 按 ui.primaryPanel
         选举；主区落点由各面板入口策略决定（meta.enter，壳 PrimarySidebarHost
         执行）） -->
    <!-- 窄屏 root 层：列表页整页 + 底部 tab 栏 -->
    <div v-if="narrow" class="mobile-root">
      <div class="mobile-root-body">
        <SlotOutlet name="primary-sidebar" />
      </div>
      <MobileTabBar />
    </div>

    <div v-else-if="ui.primaryVisible" class="primary-sidebar-wrapper" :style="{ width: ui.primaryWidth + 'px' }">
      <SlotOutlet name="primary-sidebar" />
      <ResizeHandle kind="primary" />
    </div>

    <!-- ③ 主面板（seat: main——keyed 选举「主区视图」多选一）：会话（视角
           容器）/运行矩阵/未来其他主区视图同轴竞争——MainViewHost 按 active
           × order 选举（tracking(50) 居 chat(100) 前——激活期间覆盖）；
           让位协议随各条目 active() 住 owning 行（选中让位 watch 亦随
           ui-runview 行），壳零域知识。keepAlive 生命周期策略见
           MainViewHost：chat = 文档流保活（草稿/滚动/流式态不因主区视图
           切换丢失），volatile 条目随选举挂卸（离开即卸载，后台零轮询） -->
    <!-- 窄屏 push 层：会话页整页覆盖（transform 滑入——keepAlive 的
         chat DOM 隐藏期间流式帧继续上屏，回来即最新帧） -->
    <div v-if="narrow" class="mobile-main" :class="{ open: ui.mobileMainOpen }">
      <MainViewHost />
    </div>

    <!-- 占满态：主区 v-show 让位（DOM 保活——chat 视角的 keepAlive
         语义与流式上屏不受影响），aux 面板铺满主区的宽度。左活动栏 / 主栏留任
         （主栏本就可收起，不构成遮挡；占满 = 占主区，不是占整行） -->
    <div v-else v-show="!ui.auxMaximized" class="main-area">
      <MainViewHost />
    </div>

    <!-- ④ 辅助侧边栏（seat: aux-sidebar——VSCode Auxiliary Side Bar 同款，
            keyed 选举「选区」多选一：席位 = 区域本身，工作区 = 众多选区
            之一，NULL 扩展位与各选区同级）：选区面板 + 辅助活动栏
           （AuxActivityBar——右侧的活动栏同构布局列，DOM 末位 = 最右列）
            全在 AuxSidebarHost + 域行条目 def——壳零域知识；选区缺席
           （行卸载）→ 区域整体消失。窄屏由区域宿主内部换全屏 Sheet 排布
           （选区注册面零改动） -->
    <AuxSidebarHost />

    <!-- 全局覆盖层（seat: overlay）—— 全部弹窗 = 域行/基础件贡献
         （文件预览 90 / 建群 95 / 用量 96 / 版本 97 / 设置 100——AppFrame 零内联
         overlay 项） -->
    <SlotOutlet name="overlay" />

    <!-- 全局 Toast 栈（global:toast 原语半件——各面板瞬时反馈统一出口；
         Teleport body + z9500，见 webui-kit/toast.ts） -->
    <ToastHost />
  </div>
</template>

<style scoped>
.app-layout {
  display: flex; height: 100vh; width: 100vw; overflow: hidden; position: relative;
}

/* 全局连接条：warn 语义墨 + 浮面底，安全区顶部避让（移动端刘海） */
.conn-banner {
  position: absolute; top: 0; left: 0; right: 0; z-index: 900;
  padding: calc(var(--safe-top, 0px) + 6px) 12px 6px;
  text-align: center; font-size: var(--fs-xs); color: var(--warn);
  background: var(--bg-raised);
}

.main-area {
  flex: 1; display: flex; min-width: 0; height: 100vh; overflow: hidden;
}

.primary-sidebar-wrapper {
  display: flex; flex-shrink: 0; overflow: hidden;
}

/* ── 窄屏 root/push 双层 ── */
.mobile-root {
  position: absolute; inset: 0; z-index: 20;
  display: flex; flex-direction: column;
  background: var(--bg-base);
  padding-top: var(--safe-top, 0px);
}
.mobile-root-body { flex: 1; min-height: 0; display: flex; }
.mobile-main {
  position: absolute; inset: 0; z-index: 30;
  transform: translateX(100%);
  transition: transform 0.2s var(--ease-out, ease-out);
  background: var(--bg-base);
  display: flex;
  padding-top: var(--safe-top, 0px); /* 状态栏避让（会话头被遮的次因） */
}
.mobile-main.open { transform: translateX(0); }
</style>
