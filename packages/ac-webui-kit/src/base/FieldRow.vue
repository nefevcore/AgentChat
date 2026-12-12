<!--
  webui-kit/src/base/FieldRow.vue —— 设置字段行标准件（cr-168）
  归一：AgentPane llm-item 等表单的「标签+描述+控件」行。
  is-non-default：非默认值态——左侧 4px 主色分栏条 + 容器左角收窄（cr-167 非对称圆角）。
  cr-327：原 Label 标准件（cr-173）散表单零消费退役，配方收回本件内联。
  cr-1697：描边 / 圆角 / 影经 --field-* 变量可覆写——FieldGroup 组内归平；独立形态缺省不变。
  cr-1699：仓内设置表单统一分组形态——字段行一律装组（对账门 tests/field-group-
  form.test.ts）；独立形态只剩组外使用（未套组的第三方件的兼容长相）。
  cr-1715：short-control = 短控件行（下拉 / 数字 / 滑块 / 分段器一类定宽控件）——所在
  FieldGroup 够宽时标签与控件并排（说明在左、控件列贴右）；窄容器与不支持容器查询的
  环境回落上下布局。cr-174 的根修不变：长描述与宽控件不抢一行——长输入 / 多行文本
  不标 short-control。并排 = 「容器够宽 × 行自述控件短」的合取：宽度归容器量
  （FieldGroup 是查询容器），行只陈述控件短——窄弹窗里的短控件行无需消费方另行适配。
  cr-1720：并排规则按两个容器名任一匹配——缺省名 field-group 阈值 700；紧凑
  语境（FieldGroup compact——窄栏里的设置表单）追加名 field-group-compact、
  阈值 520。阈值进不了变量（容器查询的条件不收 var()），故以容器名区分语境。
  cr-1725：内边距读 --field-pad（缺省 12×16 不变）——所在 FieldGroup 标 flat（平铺
  形态：弹窗面板等已成框面）时下发 0，内边距归所在面；与形态三件同一通道：组不认行
  的类名，经变量下发。
-->

<script setup lang="ts">
withDefaults(defineProps<{
  label: string;
  description?: string;
  /** 非默认值（继承面板里的 override 态）——左条点亮 */
  nonDefault?: boolean;
  /** 短控件行（下拉 / 数字 / 滑块 / 分段器一类定宽控件）——所在组够宽时与标签并排 */
  shortControl?: boolean;
}>(), { description: '', nonDefault: false, shortControl: false });
</script>

<template>
  <div class="ui-field" :class="{ 'is-non-default': nonDefault, 'is-short': shortControl }">
    <div class="ui-field-main">
      <div class="ui-field-label">
        <div class="ui-field-label-name">{{ label }}</div>
        <div v-if="description" class="ui-field-label-desc">{{ description }}</div>
      </div>
    </div>
    <div class="ui-field-ctrl"><slot /></div>
  </div>
</template>

<style scoped>
.ui-field {
  display: flex; flex-direction: column; align-items: stretch; gap: 8px;
  padding: var(--field-pad, var(--space-3) var(--space-4));
  /* 形态三件经变量可覆写：FieldGroup 组内下发归平值（cr-1697）；缺省 = 独立形态
     （描边 + 圆角 + 浮起影——cr-1696：输入卡档，浮起可感不抢眼；两主题随令牌） */
  border: var(--field-border, 1px solid var(--line));
  border-radius: var(--field-radius, var(--r-sm));
  box-shadow: var(--field-shadow, var(--shadow-input));
  position: relative;
}
/* cr-164/167：非默认态 = 左 4px 分栏条 + 容器左角收窄（条区独立小圆角视觉） */
.ui-field.is-non-default {
  border-radius: var(--field-radius-bar, 4px) var(--field-radius, var(--r-sm)) var(--field-radius, var(--r-sm)) var(--field-radius-bar, 4px);
  overflow: hidden;
}
.ui-field.is-non-default::before {
  content: ''; position: absolute; left: 0; top: 0; bottom: 0;
  width: 4px; background: var(--primary);
}
.ui-field-main { min-width: 0; }
/* cr-173 抽出的名/说明配方（原 .ui-label 族；cr-327 Label 退役后单消费方内联） */
.ui-field-label { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ui-field-label-name { font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.ui-field-label-desc { font-size: var(--fs-sm); color: var(--text-3); }
.ui-field-ctrl { display: flex; align-items: center; gap: 8px; min-width: 0; }

/* ── 并排形态（cr-1715）：仅 short-control 行，且所在 FieldGroup 内容宽达阈值
   （缺省语境 ≥ 700px；紧凑语境 ≥ 520px，cr-1720——两名任一匹配即并排） ──
   标签 + 说明在左，控件列贴右（列宽 --field-ctrl-w，缺省 240px——kit Select / Input /
   Slider 的 width:100% 在列内即定宽，右缘跨行对齐）。窄容器匹配不到本块 = 上下布局
   （700 = 行内边距 32 + 控件列 240 + 列间距 24 + 标签列保底约 400——再窄说明折行过多）。
   下发两个变量供行内自建包裹层读取（上下布局下取缺省值 = DOM 序、靠左，长相不变）：
   --field-order-action（附属项排到主控件左侧的 order 值）/ --field-ctrl-align（包裹层
   的 justify-content）。kit IconAction 由本件统一排前——主控件得以贴右缘。 */
@container field-group (min-width: 700px), field-group-compact (min-width: 520px) {
  .ui-field.is-short { flex-direction: row; align-items: center; gap: var(--space-6); }
  .ui-field.is-short .ui-field-main { flex: 1 1 0; }
  .ui-field.is-short .ui-field-ctrl {
    --field-order-action: -1;
    --field-ctrl-align: flex-end;
    flex: 0 0 var(--field-ctrl-w, 240px);
    max-width: 100%;
    justify-content: flex-end;
  }
  .ui-field.is-short :deep(.ui-icon-action) { order: -1; }
}
</style>
