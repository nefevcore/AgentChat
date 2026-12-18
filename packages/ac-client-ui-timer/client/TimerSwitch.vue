<script setup lang="ts">
// ============================================================
// TimerSwitch.vue —— 定时条目行的启停开关（cr-1860）
//
// 标记归 kit .ui-switch 配方（此前 Agent 定时器与全局任务两处手抄同一份
// label/input/track——并源；全局任务段已随 cr-1861 退役）。受控：checked 由宿主状态决定，toggle 只上报意图。
// 写回失败时宿主状态不变 → Vue 不重打 checked → DOM 停在用户拨后的态；下一拍
// 把 DOM 态拉回 prop（即时写回模型的失败回滚靠它上屏）。
// ============================================================
import { nextTick, ref } from 'vue';

const props = defineProps<{ checked: boolean; disabled?: boolean; label: string }>();
const emit = defineEmits<{ (e: 'toggle', on: boolean): void }>();

const input = ref<HTMLInputElement | null>(null);

function onChange(e: Event) {
  emit('toggle', (e.target as HTMLInputElement).checked);
  void nextTick(() => { if (input.value !== null) input.value.checked = props.checked; });
}
</script>

<template>
  <label class="ui-switch">
    <input ref="input" type="checkbox" :checked="checked" :disabled="disabled" :aria-label="label" @change="onChange">
    <span class="ui-switch-track"><span class="ui-switch-dot"></span></span>
  </label>
</template>

