<!--
  webui-kit/src/base/Tooltip.vue —— 轻量提示（hover / 键盘焦点）
  用法：<Tooltip text="发送"> <Icon name="send" /> </Tooltip>
 富内容（多行卡片，cr-2042）：默认插槽放触发器，#content 插槽放弹层正文；text 仍必填（显隐 /
 文案变化重定位的驱动位，兼作回退）——插槽根自行 white-space:normal（弹层缺省 nowrap）。
 可达性：提示节点读屏读不到（无 aria 关联）——宿主控件必须自带 aria-label（title 会与本组件视觉
 提示同屏双显，内嵌控件不设 title）；本组件只管视觉，键盘可达只认键盘焦点（cr-221：鼠标
 点击聚焦不算）。
 弹层形态（cr-1538）：提示节点 Teleport 到 body + fixed 视口锚定。原 ::after 子元素形态
 受 overflow:hidden/auto 祖先裁剪——cr-226 只能以「勿用于滚动容器/裁剪祖先」约束消费者，
 而头部开关/输入区附件钮/消息操作钮等贴边位实际都坐在裁剪祖先内，长文案被切。
 视口锚定后：贴边自动翻转（上不足翻下）+ 水平夹紧视口；z 随宿主层（float.ts）；
 显示期滚动/resize 跟随重定位（单帧合并）——消息区流式期间滚动频繁，一滚就没的
 提示等于不可用；锚点离场（卸载/隐藏/滚出视口）才收起。
-->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch, type CSSProperties } from 'vue';
import { hostZIndex } from './float.ts';

const props = withDefaults(defineProps<{
  text?: string;
  placement?: 'top' | 'bottom';
}>(), { placement: 'top' });

const anchorEl = ref<HTMLElement>();
const popEl = ref<HTMLElement>();
const visible = ref(false);
/** 提示节点 fixed 坐标；首帧隐藏（位置在 nextTick 实测尺寸后写入——避免 0,0 闪一帧） */
const popStyle = ref<CSSProperties>({ visibility: 'hidden' });
/** 进出竞态守卫：迟到的定位不得把已收起的提示重新显示 */
let seq = 0;

const GAP = 6;
const MARGIN = 8;

/** 按锚点实测定位（显示期滚动/尺寸变化时重放——浮层跟着锚点走，而不是收起）。
 *  锚点离场（卸载 / 被隐藏 / 滚出视口）= 收起。 */
function place(): boolean {
  const a = anchorEl.value, p = popEl.value;
  if (!a || !p) return false;
  const ar = a.getBoundingClientRect();
  if (ar.width === 0 && ar.height === 0) return false;
  const pr = p.getBoundingClientRect();
  // 贴边翻转：目标侧放不下且对侧放得下
  const above = ar.top - GAP - MARGIN, below = window.innerHeight - ar.bottom - GAP - MARGIN;
  let placement = props.placement;
  if (placement === 'top' ? above < pr.height && below >= pr.height : below < pr.height && above >= pr.height) {
    placement = placement === 'top' ? 'bottom' : 'top';
  }
  // 水平居中于宿主，夹紧视口两侧
  const left = Math.max(MARGIN, Math.min(ar.left + (ar.width - pr.width) / 2, window.innerWidth - pr.width - MARGIN));
  const top = placement === 'top' ? ar.top - GAP - pr.height : ar.bottom + GAP;
  // 锚点滚出视口：跟着挪到看不见的地方没有意义，直接收起
  if (top + pr.height < 0 || top > window.innerHeight) return false;
  popStyle.value = { left: left + 'px', top: top + 'px', zIndex: hostZIndex(a) };
  return true;
}

async function show() {
  if (!props.text) return;
  const my = ++seq;
  visible.value = true;
  await nextTick();
  if (my !== seq) return;
  if (!place()) hide();
}

function hide() {
  seq++;
  visible.value = false;
  if (rafId !== 0) { cancelAnimationFrame(rafId); rafId = 0; }
}

let rafId = 0;
/** 显示期滚动/resize：重定位（单帧合并）。不收起——消息区流式期间滚动频繁，
 *  一滚就没的提示等于不可用。 */
function onViewportChange() {
  if (rafId !== 0) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    if (visible.value && !place()) hide();
  });
}

function onFocusIn(e: FocusEvent) {
  if ((e.target as HTMLElement | null)?.matches(':focus-visible')) void show();
}

watch(visible, (on) => {
  if (on) {
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
  } else {
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange);
  }
});
onBeforeUnmount(() => {
  seq++;
  if (rafId !== 0) cancelAnimationFrame(rafId);
  window.removeEventListener('scroll', onViewportChange, true);
  window.removeEventListener('resize', onViewportChange);
});
// 显示中文案变化（如状态切换）→ 重新定位
watch(() => props.text, () => { if (visible.value) void show(); });
</script>

<template>
  <span ref="anchorEl" class="ui-tip" @mouseenter="show" @mouseleave="hide" @focusin="onFocusIn" @focusout="hide">
    <slot />
  </span>
  <Teleport to="body">
    <Transition name="tip-fade">
      <!-- 富内容经 #content 具名插槽（cr-2042）；text 仍必填——驱动显隐 / 文案变化重定位，兼作无插槽回退 -->
      <div v-if="visible" ref="popEl" class="ui-tip__pop" :style="popStyle"><slot name="content">{{ text }}</slot></div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ui-tip { display: inline-flex; }
.ui-tip__pop {
  position: fixed;
  background: var(--bg-raised); color: var(--text-1); border: 1px solid var(--line);
  font-size: var(--fs-xs); padding: 4px 8px; border-radius: var(--r-sm); white-space: nowrap;
  box-shadow: var(--shadow-pop); pointer-events: none;
}
.tip-fade-enter-active, .tip-fade-leave-active {
  transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}
.tip-fade-enter-from, .tip-fade-leave-to { opacity: 0; transform: translateY(4px); }
</style>
