<script setup lang="ts">
// ============================================================
// client/steps/TourStep.vue —— 第 5 步 · 界面导览（plan §3.2 D4：
// 独立成步，只做概念地图——线框 + 两句话，不写逐元素说明书）
//
// 线框 = 网格列（cr-1871：标签随列走，不写魔数像素绝对定位——旧码在
// 容器缩放时标签压出色块）；纯 CSS 不截图——随 UI 演进不漂移。右侧
// 辅助侧栏面板逐面板整理中，此处只陈述其存在与开合方式，不列清单。
// 「完成」由向导壳底栏承担（isLast），本组件不放重复按钮。
// ============================================================
</script>

<template>
  <div class="tour">
    <div class="tour-map" aria-hidden="true">
      <div class="tm-col tm-activity"><span class="tm-label">活动栏</span><div class="tm-block" /></div>
      <div class="tm-col tm-primary"><span class="tm-label">Agent / 群 / 会话列表</span><div class="tm-block" /></div>
      <div class="tm-col tm-main">
        <span class="tm-label">会话流</span>
        <div class="tm-block tm-main-block"><div class="tm-feed" /><div class="tm-composer" /></div>
      </div>
      <div class="tm-col tm-aux"><span class="tm-label">辅助侧栏</span><div class="tm-block" /></div>
    </div>
    <div class="tour-notes">
      <p><b>Agent 会话</b>：与某个 Agent 的长期对话——人格与记忆都在这儿，点活动栏「Agent 列表」图标进入。</p>
      <p><b>独立会话</b>：与名册解耦的一次性会话页——可单独指定模型，适合临时任务，点活动栏「会话列表」图标进入。</p>
      <p><b>辅助侧栏</b>：右侧按需开合的面板区（运行跟踪 / 定时任务 / 文件预览等）——从最右一列图标开合。</p>
      <p class="tour-more">所有设置随时可改：左下角<b>更多 → 新手引导</b>可重播本向导。</p>
    </div>
  </div>
</template>

<style scoped>
.tour { display: flex; flex-direction: column; gap: 16px; }
/* 线框地图：四列比例示意（活动栏 44 / 列表 140 / 会话流 flex / 辅助侧栏 130），
   标签在列顶随列对齐 */
.tour-map {
  display: grid; grid-template-columns: 44px 140px 1fr 130px; gap: 6px;
  padding: 10px; border: 1px dashed var(--line-strong); border-radius: var(--r-md);
}
.tm-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.tm-label {
  font-size: var(--fs-2xs); color: var(--text-3); text-align: center;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.tm-block { flex: 1; min-height: 110px; background: var(--bg-inset); border-radius: var(--r-sm); }
.tm-main-block {
  display: flex; flex-direction: column; gap: 8px; padding: 8px;
  background: rgba(var(--primary-rgb), 0.08); border: 1px solid rgba(var(--primary-rgb), 0.25);
}
.tm-feed { flex: 1; border-radius: var(--r-sm); background: rgba(var(--primary-rgb), 0.06); }
.tm-composer { height: 26px; border-radius: var(--r-sm); background: var(--bg-raised); border: 1px solid rgba(var(--primary-rgb), 0.3); }
.tour-notes { display: flex; flex-direction: column; gap: 8px; }
.tour-notes p { margin: 0; font-size: var(--fs-sm); color: var(--text-2); line-height: 1.7; }
.tour-notes b { color: var(--text-1); }
.tour-more { color: var(--text-3); font-size: var(--fs-xs); }

@media (max-width: 768px) {
  .tour-map { grid-template-columns: 44px 90px 1fr; }
  .tm-aux { display: none; }
}
</style>
