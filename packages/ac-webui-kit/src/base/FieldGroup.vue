<!--
  webui-kit/src/base/FieldGroup.vue —— 设置字段组容器标准件（cr-1697）
  分组列表形态：组 = 一个描边圆角容器（轻一档影 --shadow-dock，无底色）；组内字段行
  归平（无描边 / 无影 / 无圆角），行间细线分割——分层由组容器承担，字段行不再各自
  成框（独立形态每行一框，见 FieldRow）。
  行归平不经行选择器：容器下发四个可继承变量（--field-border / --field-radius /
  --field-radius-bar / --field-shadow），FieldRow 与读同名变量的同配方行（业务自建）
  自动归平——容器不认行的类名。
  cr-1699：设置表单的统一形态——仓内全部字段行消费方装组（对账门 tests/field-group-
  form.test.ts）。直系子元素一律视作行：行附属的脚注 / 反馈须留在行内，不夹在行间。
  cr-1715：组 = 行的宽度语境——声明为具名查询容器（field-group），FieldRow 的 short-control
  行据组宽决定并排 / 上下（容器不认行的类名，只提供量宽基准）；圆角归「卡片 / 面板内块」
  语义档 --r-md。
  cr-1720：compact = 紧凑语境（窄栏里的设置表单，如 Agent 设置的表单列）——并排阈值
  自组内容宽 700 下调到 520，控件列缺省自 240px 收到 200px。阈值进不了变量（容器查询
  的条件不收 var()）：组追加第二个具名容器 field-group-compact，FieldRow 按两名任一匹配。
  cr-1725：flat = 平铺形态——所在面已是成框容器（弹窗面板 / 卡片）时用：分层由外层
  承担，组不再自框（描边 / 圆角 / 影 / 行间线全免），只承担行归平与行距（flex 列 +
  gap）；行内边距经第五个变量 --field-pad 归零（内边距归所在面）。不裁切——行贴边后
  控件的聚焦光晕 / 非默认左条要溢出组边界。具名查询容器照旧：短控件行在够宽的
  弹窗里照常并排。
-->

<script setup lang="ts">
defineProps<{
  /** 紧凑语境：窄栏表单——并排阈值下调（组内容宽 520）、控件列收窄（200px） */
  compact?: boolean;
  /** 平铺形态：所在面已是成框容器（弹窗面板 / 卡片）——组不自框、不画行间线、行内边距归零 */
  flat?: boolean;
}>();

</script>

<template>
  <div class="ui-field-group" :class="{ 'is-compact': compact, 'is-flat': flat }"><slot /></div>

</template>

<style scoped>
.ui-field-group {
  --field-border: 0;
  --field-radius: 0px;
  --field-radius-bar: 0px;
  --field-shadow: none;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-dock);
  overflow: hidden; /* 首末行的非默认分栏条随容器圆角收角 */
  /* 具名查询容器（cr-1715）：行内 @container field-group 规则以本组内容宽为准——行形态
     随所在栏宽自适应（设置面板 / 窄弹窗 / 双栏表单同一套行），不依赖视口断点 */
  container: field-group / inline-size;
}
/* 紧凑语境（cr-1720）：追加具名容器（FieldRow 按名匹配下调的阈值）+ 收窄控件列
   （行上 style 内联的 --field-ctrl-w 仍优先——继承值压不过行自述） */
.ui-field-group.is-compact {
  container-name: field-group field-group-compact;
  --field-ctrl-w: 200px;
}
/* 平铺形态（cr-1725）：所在面已是成框容器——组不自框、不画行间线，只排行距；行内边距
   归零（内边距归所在面）；不裁切（控件聚焦光晕 / 非默认左条溢出组边界） */
.ui-field-group.is-flat {
  --field-pad: 0px;
  display: flex; flex-direction: column; gap: var(--space-4);
  border: 0; border-radius: 0; box-shadow: none; overflow: visible;
}
/* 行间细线：首子项不画（容器顶缘已有描边）；平铺形态不画（无框可依附，cr-1725）。
   特异性须压过行自身的 border 简写 */
.ui-field-group:not(.is-flat) > :deep(*:not(:first-child)) { border-top: 1px solid var(--line); }

</style>
