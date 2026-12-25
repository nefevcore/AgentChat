<script setup lang="ts">
// ============================================================
// client/header/ConversationHeader.vue —— 会话头部（conversation-view-split-plan ②
// 自 ConversationView template+style 平迁：pair 双端点头 / 标题+预设徽标 /
// 视图选择器（cr-1750：轨迹⇄IM 二元开关与群成员轨迹下拉归一为单一下拉）/
// conversation:header-widget 席位 / 归档·忙碌反馈 chip 悬挂锚 /
// 窄屏返回钮；cr-1799：窄屏动作类控件（视图选择器 + 各域动作钮）收进
// 唯一「更多」菜单 HeaderOverflowMenu，状态类控件（任务 chip / Token 占用）
// 留在工具条。store 与 inject 就地取（全局单例 / 跨层级注入成立——
// 祖先 shell → 后代 header 方向不变）；头部派生事实（title / presetChipLabel /
// ownerData）经 props 由视图的 identity 层喂入。
// ============================================================
import { computed, inject, ref } from 'vue';
import { Avatar, BusyRing, Icon, FeedbackNotice, Select, Tooltip } from '@agentchat/webui-kit';
import { SlotOutlet } from 'ac-client-ui-renderer/client/api';
import { useChatStore } from '../chatStore.ts';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useFeedStore } from '../feedStore.ts';
import type { HeaderWidgetOwnerData } from '../useConversationIdentity.ts';
import { chatViewModel, groupViewModel, memberOfView, type ViewModel } from './viewSelector.ts';
import HeaderOverflowMenu from './HeaderOverflowMenu.vue';
import ConversationContextMenu from './ConversationContextMenu.vue';

const props = defineProps<{
  /** pair 只读形态（双端点头分支） */
  isPair: boolean;
  /** 群形态（隐藏 hamburger 和反馈 chip 悬挂锚） */
  isGroup: boolean;
  /** pair 端点（其余形态为 null） */
  a?: string | null;
  b?: string | null;
  /** 会话标题（identity 派生） */
  title: string;
  /** 预设徽标文案（single 形态；空 = 不显示） */
  presetChipLabel: string;
  /** 席位 owner 上下文（conversation:header-widget SlotOutlet data） */
  ownerData: HeaderWidgetOwnerData;
  /** 群成员（cr-1328 P4a 成员轨迹下钻；非群形态 null） */
  members?: string[] | null;
  /** 群 id（成员轨迹下钻 = openPairView(gid, member)；非群形态 null） */
  groupId?: string | null;
  /** 首屏请求在途（loading / converging——useConversationHistory firstPageBusy）：
   *  刷新钮忙指示 + 禁用；亦驱动两处菜单的「刷新」项 */
  firstPageBusy: boolean;
}>();
const emit = defineEmits<{
  /** 手动刷新（刷新钮 / 溢出菜单项 / 右键菜单项——执行面住 ConversationView.refreshPage：首屏收敛 + 页内全量对账） */
  (e: 'refresh'): void;
}>();
/** 会话页右键菜单实例（ConversationView 的 contextmenu 入口经 expose 转交） */
const contextMenuRef = ref<{ open: (e: MouseEvent) => void } | null>(null);
function openContextMenu(e: MouseEvent) {
  contextMenuRef.value?.open(e);
}
defineExpose({ openContextMenu });

const chatStore = useChatStore();
const ui = useUiStore();
const roster = useRosterCore();
const feed = useFeedStore();
/** 窄屏导航（cr-29）：push 会话页态——汉堡退役，按钮变返回（closeMobileMain） */
const closeMobileMain = inject<() => void>('closeMobileMain', () => {});

/** 成员展示名（名册缺名回落 id——与 pair 端点名同口径） */
const nameOf = (id: string) => roster.getAgentName(id) || id;

/** 群语境（cr-1750）：群形态 = 当前群；成员下钻只读头 = 所下钻的群（上下文随
 *  ui.pairView 携带——只读头的 props 已无 group）。null = 非群语境（直答 /
 *  独立会话 / 真实 agent 对）。 */
const groupCtx = computed(() => {
  if (props.isGroup) {
    const ms = props.members ?? [];
    return props.groupId && ms.length ? { gid: props.groupId, name: props.title, members: ms } : null;
  }
  const pv = props.isPair ? ui.pairView : null;
  return pv?.members ? { gid: pv.a, name: pv.label ?? pv.a, members: pv.members } : null;
});

/** 视图选择器模型（cr-1750）：群语境 = IM + 成员轨迹分组（下钻头当前项 = 该
 *  成员）；直答 / 独立会话 = 轨迹 ⇄ IM（当前项 = 分区 viewMode）；真实 agent
 *  对 / 无成员的群 → null（不画）。 */
const viewSelector = computed<ViewModel | null>(() => {
  const g = groupCtx.value;
  if (g) return groupViewModel(g.members, nameOf, props.isPair ? (props.b ?? null) : null);
  if (props.isPair) return null;
  const id = feed.activeDialogId;
  return chatViewModel(id !== null ? (feed.dialogs[id]?.viewMode ?? 'trace') : 'trace');
});

/** 选择器派发：成员项 → 下钻 / 换成员（openPairView 携群上下文——只读头据此
 *  保留群选项集，会话键 = gid~member 原序〔useConversationHistory 按 g- 词形
 *  传 convKey〕）；群语境选 IM：群形态已是（群即 IM）、下钻头 = 返回群聊
 *  （exitOverlays——与侧栏重选群同一导航意图：收 pair 视角，群选中未变即回
 *  群视角）；其余 = feed 分区换档（显式目标档，同档 no-op）。 */
function onViewSelect(value: string) {
  const g = groupCtx.value;
  const member = memberOfView(value);
  if (member !== null) {
    if (g) ui.openPairView(g.gid, member, { label: g.name, members: g.members });
    return;
  }
  if (g) {
    if (props.isPair) ui.exitOverlays();
    return;
  }
  if (feed.activeDialogId !== null && (value === 'trace' || value === 'im')) feed.setViewMode(feed.activeDialogId, value);
}

/** pair 端点展示信息（system 端点特殊标签；头像/名称经名册解析） */
function endpointOf(id: string) {
  const isSystem = id === 'system';
  return {
    id,
    name: isSystem ? 'system（系统触发）' : nameOf(id),
    avatar: isSystem ? null : roster.getAgentAvatar(id),
  };
}
const epA = computed(() => {
  const ep = endpointOf(props.a || '');
  // cr-1328 P4a：群成员下钻——a 端是 gid（名册无条目），用 openPairView 随带的
  // 展示名（群名）替代内部 id；其余形态（真实 Agent 对）无 label，原样。
  const label = ui.pairView?.label;
  return label !== undefined && label !== '' ? { ...ep, name: label } : ep;
});
const epB = computed(() => endpointOf(props.b || ''));

/** cr-744：error 类反馈并入会话状态 dock 卡（RunStatusDock）——头部 chip
 *  只认 info 类瞬时提示（已排队/已插话）；本判定单源，chip 显隐与归档
 *  提示的压制条件同源（否则 error 在场时归档提示被静默压掉、头部全空） */
const headerBusyFeedback = computed(() => {
  return chatStore.busyTone === 'error' ? '' : chatStore.busyFeedback;
});
</script>

<template>
  <div class="chat-header">
    <!-- 窄屏返回（cr-29 / cr-33：会话页与只读会话都是 push 页——必须可返回） -->
    <Tooltip text="返回" placement="bottom">
      <button type="button" class="hamburger-btn back-btn" aria-label="返回" @click="closeMobileMain">
        <Icon name="arrow-left" :size="16" />
      </button>
    </Tooltip>
    <div class="header-info">
      <div v-if="isPair" class="pair-title">
        <div class="pair-avatars">
          <Avatar v-if="epA.avatar" :src="epA.avatar" :name="epA.name" :size="26" />
          <span v-else class="ep-ic"><Icon name="zap" :size="13" /></span>
          <span class="pair-x"><Icon name="x" :size="9" /></span>
          <Avatar v-if="epB.avatar" :src="epB.avatar" :name="epB.name" :size="26" />
          <span v-else class="ep-ic"><Icon name="zap" :size="13" /></span>
        </div>
        <span class="agent-label">{{ epA.name }} × {{ epB.name }}</span>
        <span class="pair-sub">只读</span>
      </div>
      <template v-else>
        <span class="agent-label">{{ title }}</span>
        <!-- 预设徽章（single 开场固化后的身份回显——工具栏不再放预设入口）；
             flex-shrink:0 = 徽章恒完整，长标题走 agent-label 截断 -->
        <span v-if="presetChipLabel" class="ui-badge dim preset-chip" style="flex-shrink: 0" title="会话预设（开场时选定，发首条消息后锁定）">
          <Icon name="sparkles" :size="11" />
          {{ presetChipLabel }}
        </span>
      </template>
    </div>
    <div class="header-actions">
      <!-- 视图选择器（cr-1750）：主区在看什么——直答/独立会话 = 轨迹 ⇄ IM
           （cr-1338 思维链全局开关退役后 IM 档取代其职责）；群 = IM + 成员
           轨迹分组（cr-1328 P4a 下钻）；成员下钻只读头沿用群选项集——返回
           群聊 / 换成员原地可达。真实 agent 对不画。窄屏（cr-1799）让位给
           溢出菜单的视图组 -->
      <Select
        v-if="viewSelector && !ui.narrow"
        class="view-select"
        :options="viewSelector.options"
        :model-value="viewSelector.current"
        @update:model-value="onViewSelect"
      />

      <!-- 刷新（cr-1869）：重拉首屏收敛到服务端权威——直播行换权威行 / 断连窗口
           漏掉的收束补齐，此前只能 F5 整页刷新；cr-1996 起同拍页内全量对账
           （会话列表 / 名册 / 群 / runs / jobs 等各域重拉——F5 的页内替代）。
           在途 = BusyRing + 禁用；窄屏（cr-1799）动作钮不占格，收进溢出菜单的
           「刷新」项 -->
      <Tooltip v-if="!ui.narrow" text="刷新" placement="bottom">
        <button
          type="button"
          class="refresh-btn"
          :disabled="firstPageBusy"
          :aria-busy="firstPageBusy"
          aria-label="刷新"
          @click="emit('refresh')"
        >
          <BusyRing v-if="firstPageBusy" :size="14" />
          <Icon v-else name="refresh-cw" :size="16" />
        </button>
      </Tooltip>

      <!-- 头部动作席位（list，order 序）：后台任务 chip（jobs 行 order 10）/
           子Agent chip（jobs 行 order 12，cr-1799 拆分）/ Token 仪表（本行
           order 20）/ Agent·single 动作（agents·singles 行 order 30）——贡献按
           ownerProps.form 自取自gate，群/pair 形态全部自隐；窄屏下动作钮
           自隐让位给溢出菜单（cr-1799），状态 chip 留任 -->
      <SlotOutlet v-if="!isPair" name="conversation:header-widget" :data="ownerData" />

      <!-- 归档/忙碌反馈 chip 的悬挂锚（弹层关闭时反馈仍需可见，故 wrap
           保留为零宽锚点；single 压缩反馈同样经此悬挂） -->
      <div v-if="!isPair && !isGroup" class="compress-wrap">
        <transition name="fade">
          <!-- 反馈语义控件：tone 派生图标/配色（替代文案内嵌 emoji 前缀的旧形态） -->
          <FeedbackNotice
            v-if="chatStore.compressFeedback"
            class="compress-feedback"
            :text="chatStore.compressFeedback"
            :tone="chatStore.compressTone"
          />
        </transition>
        <transition name="fade">
          <!-- cr-744：error 类反馈并入会话状态 dock 卡（RunStatusDock），
               此处只留 info 类瞬时提示（已排队/已插话等）——反馈面不双写 -->
          <FeedbackNotice
            v-if="headerBusyFeedback"
            class="compress-feedback"
            :text="headerBusyFeedback"
            :tone="chatStore.busyTone"
          />
        </transition>
        <transition name="fade">
          <!-- 归档整理进行中（任意触发源：手工/阈值/夜间批量）——机制 run
               流式隐藏，此状态条 + 输入框占位是对话面唯一感知。
               busy tone = loader 旋转 + primary 色（进行中语义，非灰色） -->
          <FeedbackNotice
            v-if="chatStore.archivePending && !chatStore.compressFeedback && !headerBusyFeedback"
            class="compress-feedback"
            text="正在归档整理记忆…"
            tone="busy"
          />
        </transition>
      </div>
      <!-- 窄屏溢出菜单（cr-1799）：视图组 + 各域动作项（conversation:header-menu
           数据席）——恒居工具条最右 -->
      <HeaderOverflowMenu
        v-if="ui.narrow"
        :view-selector="viewSelector"
        :owner-data="ownerData"
        :refreshing="firstPageBusy"
        @select="onViewSelect"
        @refresh="emit('refresh')"
      />
      <!-- 会话页右键菜单（cr-1869）：清单与溢出菜单同源（宽屏各域动作钮在工具条
           直接可达，右键是同一组动作的第二入口 + 刷新的菜单位）；触发 =
           ConversationView 的 @contextmenu 经 expose openContextMenu 转交 -->
      <ConversationContextMenu
        ref="contextMenuRef"
        :view-selector="viewSelector"
        :owner-data="ownerData"
        :refreshing="firstPageBusy"
        @select="onViewSelect"
        @refresh="emit('refresh')"
      />
    </div>
  </div>
</template>

<style scoped>
.chat-header {
  display: flex; align-items: center; gap: var(--space-2);
  height: var(--layout-header-height); padding: 0 var(--space-4);
  border-bottom: 1px solid var(--line);
  background: var(--bg-base); flex-shrink: 0;
  backdrop-filter: blur(8px); z-index: 100;
  /* cr-1541：z-index 对 static 元素本不生效——此前只是碰巧作为 .chat-view 的
     flex item 命中规范特例（「flex item 上 z-index 即便 position:static 也生效」）。
     头部一旦换出 flex 列（或被非 flex 容器包裹）层级就静默丢失；显式 relative
     让它名副其实。头部内 absolute 后代（反馈 chip / Token 弹层）各自已有更近
     的包含块，不受影响。 */
  position: relative;
}
.header-info {
  /* 单行（cr-34）：标题 + 预设徽章一行排布——块级默认宽度会令子项换行
     成上下两行（窄屏溢出上方、与右侧按钮重叠的根因）；徽章与标题同轴
     居中对齐（cr-1792：不再 baseline 偏置）。 */
  display: flex; align-items: center; gap: var(--space-2);
  flex: 1; min-width: 0;
}
/* 单行截断：主区被辅栏/主栏压缩时长标题（+ 头部 widget 挤压）不得换行
   撑破 48px 头部；pair 形态双端点名同理（.pair-title 已 min-width:0） */
.agent-label { font-size: 15px; font-weight: 600; color: var(--text-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 头部图标钮统一规格（cr-1792：32px 命中盒 / --r-sm 圆角 / 16px lucide 图标 /
   hover 走 --bg-hover）——返回钮（cr-29：原汉堡退役）与刷新钮（cr-1869）同款；
   返回钮默认隐藏、窄屏显示，刷新钮反之（窄屏让位溢出菜单，cr-1799） */
.hamburger-btn, .back-btn, .refresh-btn {
  display: flex; align-items: center; justify-content: center;
  width: var(--ctl-h-md); height: var(--ctl-h-md); padding: 0;
  background: transparent; border: none; border-radius: var(--r-sm);
  color: var(--text-2); cursor: pointer; flex-shrink: 0;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.hamburger-btn, .back-btn { display: none; }
.hamburger-btn:hover:not(:disabled), .back-btn:hover:not(:disabled), .refresh-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-1); }
.refresh-btn:disabled { opacity: 0.5; cursor: not-allowed; }

.header-actions { margin-left: auto; display: flex; align-items: center; gap: var(--space-1); align-self: stretch; }

/* ── 视图选择器（cr-1750）：kit Select 头部工具条形态——宽度随内容（kit 缺省
   width:100% 会撑满 header-actions 挤压标题），长成员名截断；弹层宽 =
   触发器宽，min-width 兜住两档短文案下的成员名可读。触发器去描边（用户
   裁决 cr-1750）：头部是工具条语境，选择器与同排图标钮 / 徽章同一「无边框、
   hover 亮底」语言（kit 表单件的描边在工具条里读作一个输入框）；焦点环
   与 disabled 态由 kit 原样保留 ── */
.chat-header .view-select { width: auto; min-width: 112px; max-width: 180px; flex-shrink: 0; }
.chat-header .view-select :deep(.ui-sel-trigger) {
  border-color: transparent; background: transparent; padding: 0 8px;
  color: var(--text-2);
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.chat-header .view-select :deep(.ui-sel-icon) { color: inherit; }
.chat-header .view-select :deep(.ui-sel-trigger:hover:not(:disabled)),
.chat-header .view-select.open :deep(.ui-sel-trigger) {
  border-color: transparent; background: var(--bg-hover); color: var(--text-1);
}

/* 会话头预设徽标＝ui-badge 中性 dim 档（形状/配色归 kit 徽章族，cr-1792 去主色
   淡紫底：身份信息让位标题与工具条，色彩只留给语义/主操作） */
.preset-chip { flex-shrink: 0; }

/* ── pair 头部（双端点标题——自 PairDialogView 并入；返回按钮已退役：
   主区切换只由显式导航驱动，pair 视角由矩阵快照/面板入口进入，离开即
   点击其他入口，无跨页返回联动）── */
.pair-title{display:flex;align-items:center;gap:10px;min-width:0}
.pair-avatars{display:flex;align-items:center;gap:4px;flex-shrink:0}
.pair-x{display:inline-flex;align-items:center;color:var(--text-3)}
.pair-sub{font-size:11px;color:var(--text-3);white-space:nowrap;margin-left:4px}
.ep-ic{display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;color:var(--warn);background:rgba(var(--warn-rgb), 0.12);flex-shrink:0}

/* ── 归档反馈锚（归档入口住 Token 仪表弹层——TokenGauge 贡献）──
   wrap 拉满头部高（align-self: stretch，header-actions 同步拉满作参照）：
   按钮迁出后 wrap 只剩绝对定位 chip、内容高度为 0——top:calc(100%+…) 从
   头部垂直中心起算，chip 上浮进头部、盖住仪表下半区。拉满后 100% = 头部
   底缘，chip 恒挂头部下方。 */
.compress-wrap { position: relative; display: flex; align-items: center; align-self: stretch; }
/* 归档/忙碌反馈 chip：悬挂于头部底缘下方 10px、右缘对齐工具条最右控件
   （cr-1799 校正：原注「对齐 Token 仪表右缘」已失真——wrap 排在席位之后，
   对齐的是溢出菜单 / 更多钮；宽窄屏同形）——与头部控件留足间隔不阻挡；
   pointer-events:none 不拦点击。Token 弹层打开时（z-60）chip 沉其下，弹层
   自身已带整理态展示 */
.compress-feedback { position: absolute; top: calc(100% + 10px); right: 0; pointer-events: none; white-space: nowrap; z-index: 50; }
.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* ── 响应式：窄屏 ── */
@media (max-width: 768px) {
  .hamburger-btn { display: flex; align-items: center; justify-content: center; }
  .pair-sub { display: none; }
  /* 视图选择器窄屏不渲染（cr-1799：收进溢出菜单，ui.narrow 与本断点同值） */
}
</style>

