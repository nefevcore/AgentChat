<script setup lang="ts">
// ============================================================
// client/AuxActivityBar.vue —— 辅助活动栏（右侧区域的活动栏同构物）
//
// 会话区重构二轮：原「右缘悬浮切换条」（absolute 贴右缘——覆盖消息/
// 头像，须用 top 偏移避让）整体换为**常规布局列**——与左侧活动栏
//（ActivityBar 48px 列）同构：占布局位、零覆盖、常驻可见。
//   · 内容 = aux-sidebar 各选区的 rail 资产同级按钮（工作区/群组配置/…，
//     available 谓词控可见性——域态驱动，壳零域知识）；
//   · 交互 = 活动栏同款：点非当选区 = 展开该选区（显式选区置位 +
//     activate 域侧激活），点当选且展开 = 二次点击收起区域；
//   · 活动指示条镜像：左侧活动栏在按钮左缘，本栏在右缘。
//   · 区域动作簇（cr-1869 立于栏底，cr-1956 移栏顶）：「收起」+「占满（含
//     主区）⇄ 还原」——区域级形态的显式入口（此前只有拖把手 / 当选钮二次
//     点击收起）；占满 = 面板铺满主区（主区让位，左活动栏 / 主栏留任）。
//     位置 = 栏顶（用户裁决：面板头部动作在上方，符合操作习惯；收起钮在
//     占满钮之上——关闭是首要动作）。两钮**常驻占位、收起态仅 visibility
//     隐藏**（cr-1955/1956）：簇高度不随展开态变，选区钮的居中参照恒定——
//     否则展开即多钮、居中钮整体漂移；收起态不画「占满」是用户裁决（孤零
//     零一个钮突兀，入口只在展开态有意义）。
//   · 栏底对称占位（cr-1958）：与栏顶簇等高的空块——选区钮居中参照 = 整栏
//     而非「栏顶簇之下的余下空间」，视觉居中（高度经 --aux-ab-cluster-h 单源）。
// 宿主 = AuxSidebarHost（DOM 序末位 = app-layout 行最右列）。
// ============================================================
import { Icon } from '@agentchat/webui-kit';
import { auxBadgeText, type AuxSidebarPanelDef } from './auxSidebarViews.ts';

defineProps<{
  /** 切换条候选（带 rail 资产且 available——AuxSidebarHost 供） */
  defs: AuxSidebarPanelDef[];
  /** 当选选区 id（展开中才高亮；收起态无高亮） */
  activeId: string | null | undefined;
  /** 区域展开态（动作簇两钮收起态均隐藏——无可收 / 无可占满；占位保留，见文件头 cr-1955/1956） */
  expanded: boolean;
  /** 占满态（「占满」钮换「还原」图标 + 激活态） */
  maximized: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle', def: AuxSidebarPanelDef): void;
  (e: 'toggleMaximized'): void;
  (e: 'collapse'): void;
}>();
</script>

<template>
  <nav class="aux-activity-bar" aria-label="辅助面板">
    <!-- 区域动作簇（cr-1869 立于栏底，cr-1956 移栏顶——面板头部动作在上，
         符合操作习惯）：收起（= 当选钮二次点击的显式版）+ 占满 ⇄ 还原
         （占满 = 铺满主区，主区让位）；两钮收起态隐藏但占位——簇高度
         恒定，选区钮居中不漂（cr-1955） -->
    <div class="aux-ab-head">
      <button
        type="button"
        class="aux-ab-btn"
        :class="{ 'is-hidden': !expanded }"
        aria-label="收起"
        title="收起"
        @click="emit('collapse')"
      >
        <Icon name="panel-right-close" :size="18" />
      </button>
      <button
        type="button"
        class="aux-ab-btn"
        :class="{ active: maximized, 'is-hidden': !expanded }"
        :aria-label="maximized ? '还原宽度' : '占满（含主区）'"
        :title="maximized ? '还原宽度' : '占满（含主区）'"
        :aria-pressed="maximized"
        @click="emit('toggleMaximized')"
      >
        <Icon :name="maximized ? 'minimize-2' : 'maximize-2'" :size="18" />
      </button>
    </div>

    <div class="aux-ab-rails">
      <button
        v-for="d in defs"
        :key="d.id"
        class="aux-ab-btn"
        :class="{ active: d.id === activeId }"
        :aria-label="d.rail!.title"
        :title="d.rail!.title"
        :aria-pressed="d.id === activeId"
        @click="emit('toggle', d)"
      >
        <Icon :name="d.rail!.icon" :size="22" />
        <span v-if="auxBadgeText(d)" class="aux-ab-badge">{{ auxBadgeText(d) }}</span>
      </button>
    </div>

    <!-- 栏底对称占位（cr-1958）：与栏顶动作簇等高——选区钮簇的 flex 居中
         参照回到整栏中点（此前是「栏顶簇之下的余下空间」居中，整体偏下） -->
    <div class="aux-ab-foot" aria-hidden="true" />
  </nav>
</template>
<style scoped>
/* 辅助活动栏列（左侧活动栏同构；无底色透页面背景、窄列 40px、
   选区钮竖向居中——栏顶动作簇与栏底对称占位等高，居中参照 = 整栏；
   内侧描边 + 指示条镜像到右缘） */
.aux-activity-bar {
  /* 动作簇高度单源：padding-top 4 + 两钮 40×2 + gap 2（.aux-ab-head 消费） */
  --aux-ab-cluster-h: 86px;
  width: 40px;
  display: flex; flex-direction: column; align-items: stretch;
  flex-shrink: 0;
  border-left: 1px solid var(--line);
  position: relative; z-index: 10;
}
.aux-ab-rails {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
}
/* 区域动作簇（栏顶，cr-1956）：次级动作——图标 18px（选区钮 22px），不抢选区入口。
   尺寸项须与 --aux-ab-cluster-h 同步（栏底占位靠它等高） */
.aux-ab-head {
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  padding-top: 4px;
}
/* 栏底对称占位（cr-1958）：与栏顶簇等高——选区钮居中参照回到整栏中点 */
.aux-ab-foot { height: var(--aux-ab-cluster-h); flex-shrink: 0; }
/* 收起态：两钮隐藏但占位（cr-1955）——v-if 会让簇少钮、下方居中的选区钮
   整体漂移；visibility 隐藏同时退出 Tab 序 / 命中 / 无障碍树 */
.aux-ab-btn.is-hidden { visibility: hidden; }

.aux-ab-btn {
  display: flex; align-items: center; justify-content: center;
  width: 36px; height: 40px; border: none; border-radius: var(--r-sm); background: none;
  color: var(--text-3); cursor: pointer;
  transition: color 0.15s, background 0.15s; position: relative;
}
.aux-ab-btn:hover { color: var(--text-1); background: var(--bg-hover); }
.aux-ab-btn.active { color: var(--text-1); }
.aux-ab-btn.active::before {
  content: ''; position: absolute; right: 0; top: 8px; bottom: 8px;
  width: 2px; background: var(--primary); border-radius: 2px 0 0 2px;
}

/* 数字徽章（域行 rail.badge 供数——主题色底白字，右上角；数据源/格式
   随 owning 行，壳只管渲染） */
.aux-ab-badge {
  position: absolute; top: 3px; right: 1px;
  min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center;
  border-radius: 999px;
  background: var(--primary); color: var(--on-primary);
  font-size: 9px; font-weight: 600; line-height: 14px;
  z-index: 1; pointer-events: none;
}
</style>

