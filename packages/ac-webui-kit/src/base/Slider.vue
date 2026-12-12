<!--
  webui-kit/src/base/Slider.vue —— 滑杆标准件（cr-168）
  原生 range + mono 数值回显（配比/阈值类设置位）；轨道已走过段主色填充
  （cr-1715——当前值在量程里的位置一眼可见）。
-->
<script setup lang="ts">
import { computed } from 'vue';
const props = withDefaults(defineProps<{
  modelValue?: number;
  min?: number;
  max?: number;
  step?: number;
  /** 数值回显格式化（缺省原值） */
  format?: (v: number) => string;
  disabled?: boolean;
}>(), { modelValue: 0, min: 0, max: 1, step: 0.01, disabled: false });
const emit = defineEmits<{ 'update:modelValue': [v: number] }>();
const fmt = computed(() => props.format ?? ((v: number) => String(v)));
/** 已走过段占比（轨道填充；越界值钳制在量程内） */
const pct = computed(() => {
  const span = props.max - props.min;
  return span > 0 ? Math.min(100, Math.max(0, ((props.modelValue - props.min) / span) * 100)) : 0;
});
</script>

<template>
  <div class="ui-slider">
    <input
      type="range"
      :value="modelValue"
      :min="min" :max="max" :step="step"
      :disabled="disabled"
      :style="{ '--p': pct + '%' }"
      @input="emit('update:modelValue', Number(($event.target as HTMLInputElement).value))"
    >
    <span class="ui-slider-val">{{ fmt(modelValue) }}</span>
  </div>
</template>

<style scoped>
.ui-slider { display: flex; align-items: center; gap: 10px; width: 100%; }
/* 轨道（cr-1715）：已走过段主色、余段中性（与开关轨道同配方），焦点环画在轨道上。
   轨道 6px 居中于 24px 高的输入盒——命中区不小于 --hit-min */
.ui-slider input {
  flex: 1; min-width: 0;
  -webkit-appearance: none; appearance: none;
  height: var(--hit-min); background: transparent; cursor: pointer;
}
.ui-slider input::-webkit-slider-runnable-track {
  height: 6px; border-radius: var(--r-full);
  background: linear-gradient(to right, var(--primary) 0 var(--p), rgba(var(--text-3-rgb), 0.30) var(--p));
}
.ui-slider input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 16px; height: 16px; margin-top: -5px;
  border-radius: 50%; background: var(--switch-knob);
  border: 2px solid var(--primary); box-shadow: var(--shadow-knob);
}
.ui-slider input::-moz-range-track { height: 6px; border-radius: var(--r-full); background: rgba(var(--text-3-rgb), 0.30); }
.ui-slider input::-moz-range-progress { height: 6px; border-radius: var(--r-full); background: var(--primary); }
.ui-slider input::-moz-range-thumb {
  width: 12px; height: 12px; border-radius: 50%; background: var(--switch-knob);
  border: 2px solid var(--primary); box-shadow: var(--shadow-knob);
}
/* 焦点环画在可见轨道上（输入盒透明；环令牌全站单源，同 .ui-switch 配方） */
.ui-slider input:focus-visible { outline: none; }
.ui-slider input:focus-visible::-webkit-slider-runnable-track {
  outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: var(--focus-ring-offset);
}
.ui-slider input:focus-visible::-moz-range-track {
  outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: var(--focus-ring-offset);
}
.ui-slider input:disabled { opacity: 0.55; cursor: not-allowed; }
.ui-slider-val { font-family: var(--font-mono); font-size: var(--fs-sm); color: var(--text-2); min-width: 38px; text-align: right; font-variant-numeric: tabular-nums; }
</style>
