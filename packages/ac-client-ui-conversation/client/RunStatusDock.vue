<!-- RunStatusDock.vue —— 会话运行状态指示
  视觉：透明容器 + 整行双层色域 + 单点。容器不铺底不描边，可读性交给整行一条
  「相位色域」：纵向渐变 + 横向 mask 淡出（无硬边），不用 backdrop-filter（会把
  背后内容糊成雾）。双层 = 上层相位色、下层 --rs-base 实底色（取 --bg-base，
  随主题走）——只有色相层时读数仍与背后消息文字相混。行高 = 内容 + 上下各 5px
  内边距；渐变停点是百分比，行越高渐隐过渡的绝对像素越多。
  构图：`[● 文案] [计时]`，文案在前、计时在后（读的人在找「现在在做什么」，
  时间只是注脚）；左缩进 = 消息区左 padding + 头像位（32 + 10）− 色域内边距，
  文字左缘与消息正文对齐。计时与文案同级（--fs-sm / --text-2），只留
  tabular-nums 防秒进位抖宽。
  主题：文字走令牌（--text-2 / 错误 --err），相位色走 --tone（tokens.css
  --phase-*-rgb 族，暗极 / 亮极各一套）。不能写死 rgba(255,255,255,…) 并以
  [data-theme="aurora"] 判亮极：classic 下没有 data-theme 属性（只留
  html.dark/.light），选择器永不命中 → 亮色下白字白底隐形。
  相位 = 色相 × 呼吸周期：waking 冷灰 3.6s · connecting 冰蓝 4.0s · spawning
  靛青 3.2s · calling 蓝 2.8s · thinking 紫 2.4s · tooling 琥珀 1.6s ·
  replying 绿 2.2s · error 玫红 静止。语义色只落在点与色域，文字仍走中性层级
  （不与 ok/warn/err 墨色轴打架）。动效：点的主呼吸 + 余波是忙指示，豁免
  --motion-scale（reduce 下「运行中」不能降级成静止图）；文案呼吸乘
  --motion-scale，reduce 下自然静止。a11y：相位文案独占 role=status（计时
  每秒进位不进播报面）。 -->
<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import type { RunStatus } from './runStatus.ts';
import { fmtElapsed } from './feed.ts';

const props = defineProps<{
  status: RunStatus;
}>();

/** 计时 tick：秒进位驱动（1s setInterval——忙指示豁免 reduce） */
const nowTick = ref(Date.now());
const timer = setInterval(() => { nowTick.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(timer));

const visible = computed(() => props.status.kind !== 'hidden');
const kind = computed(() => props.status.kind);

/** 状态文案（人性化短句） */
const PHRASES: Record<string, string> = {
  waking: '收到消息，正在唤醒中…',
  connecting: '正在连接服务器…',
  spawning: '正在启动 Agent 壳…',
  calling: '正在等待模型响应…',
  thinking: '正在深度思考…',
  tooling: '正在执行工具…',
  replying: '正在回复…',
};

/** 整体耗时（自发送起算）：fmtElapsed「1m23s」——与链栏 / 思考 / 工具卡同一格式 */
const elapsedText = computed(() => {
  const s = props.status;
  if (!('sinceMs' in s) || s.sinceMs <= 0) return '';
  return fmtElapsed((nowTick.value - s.sinceMs) / 1000);
});

/** 状态文案（error 直接显示错误） */
const phrase = computed(() => {
  const s = props.status;
  return s.kind === 'error' ? s.text : PHRASES[s.kind] ?? '';
});
</script>

<template>
  <!-- 透明容器 + 整行一条相位色域——左对齐，不铺满宽；文案在前、计时在后 -->
  <div v-if="visible" class="run-signal" :class="`phase-${kind}`" :aria-busy="kind !== 'error'">
    <span class="rs-line">
      <span class="rs-status">
        <span class="rs-dot" aria-hidden="true"></span>
        <span class="rs-label" role="status" aria-live="polite">{{ phrase }}</span>
      </span>
      <span v-if="elapsedText" class="rs-clock">{{ elapsedText }}</span>
    </span>
  </div>
</template>

<style scoped>
/* 左对齐消息正文：缩进 = 消息区左 padding + 头像位（头像 32 + 与内容列间距 10
   = 42，与 TurnDisplayItem 的 .turn-chain-row.is-cont 同基准）——状态行读作
   正文的一行旁注，而不是浮在头像位上的独立物件。
   .run-signal 自身不设 background——容器恒透明 */
.run-signal {
  --breath: 2.8s;
  --tone: var(--phase-waking-rgb); /* 相位色 RGB 三元组（tokens.css --phase-*-rgb）：点 + 色域共用 */
  --scrim-a: 0.22; /* 色域浓度（亮极减档，见 html.light 覆盖） */
  --ease-breath: cubic-bezier(0.45, 0, 0.55, 1); /* 对称缓动：起伏像呼吸不像脉冲 */
  /* 色域内边距：横向留出的距离（> 横向淡化宽度 10px）；纵向是「色带有多高」——
     越高渐变过渡越有地方展开。行高 = 内容 19px + 2×padding。 */
  --rs-pad-x: 12px;
  --rs-pad-y: 5px;
  /* 底色层：色相底下垫的一层「实色」，读数才真正压得住背后的消息文字。
     默认取 --bg-base（浅色 ≈ #fdfdfb、暗色 ≈ #1a1a1a）——两侧都读作「页面底
     上挖出的一块」。想让色带更像浮起的面片，改 --rs-base: var(--bg-raised)；
     想保留半透，直接写 rgba(...)（渐变按预乘 alpha 插值，不会出灰雾）。 */
  --rs-base: var(--bg-base);
  /* 底色层边缘的软化宽度（占「行高」比例的起点）：越大越柔、越小越像硬边色片。
     百分比随行高自动缩放——行高 29px 时 20% ≈ 上下各 6px 过渡。 */
  --rs-base-ramp: 20%;
  display: flex;
  justify-content: flex-start;
  /* 左缩进扣掉色域内边距：文字左缘仍精确落在消息正文起点 */
  margin: 0 16px 4px calc(var(--space-4) + 42px - var(--rs-pad-x));
}

/* 读数行：色域载体从「文案区 / 计时区」两块收敛为整行一条——读数
   因此读作「一句话」而不是两个各自带底色的物件。max-width: 100% 让长错误文案
   能触发 .rs-label 的省略号（否则整行溢出容器）。色带本身见下方 ::before。 */
.rs-line {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  padding: var(--rs-pad-y) var(--rs-pad-x);
  border-radius: var(--r-full);
}

/* 相位色域：整行一条，读数读作「一句话」。
   纵向由 background 双层渐变给（色相 + 底色，中段实色承载文字、上下缘化掉），
   横向由 mask 给（左右各 10px 淡出，否则左右两侧会被 border-radius 硬切）。
   不用 backdrop-filter：磨砂对文字-文字叠压的改善有限，却会把背后一切糊成雾。
   ::before + z-index:-1 是因为 mask 会作用到元素全部内容（含文字）；把色域拆到
   伪元素上，mask 只裁伪元素。父级 isolation:isolate 把 -1 锁在元素内部（否则会
   沉到更外层的层叠上下文背景之下，被消息内容盖住）。 */
.rs-line::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  /* 双层：上层色相、下层底色。
     顺序即绘制序——先列的在最上，所以色相压在底色之上。
     底色层的实色段（20%/80%）比色相段（30%/70%）更宽：边缘先漏出一点中性
     底色再过渡到透明，读作「色带坐在一层薄壳里」，而不是纯色相硬贴上去。 */
  background:
    linear-gradient(to bottom,
      transparent,
      rgba(var(--tone), var(--scrim-a)) 30%,
      rgba(var(--tone), var(--scrim-a)) 70%,
      transparent),
    linear-gradient(to bottom,
      transparent,
      var(--rs-base) var(--rs-base-ramp),
      var(--rs-base) calc(100% - var(--rs-base-ramp)),
      transparent);
  /* 横向淡出 10px < 色域内边距 12px：文字与状态点恒落在实色区 */
  -webkit-mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - 10px), transparent);
  mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - 10px), transparent);
  pointer-events: none;
}

/* 计时与相位文案同级（读数不做主角）。
   tabular-nums 只保秒进位不抖宽 */
.rs-clock {
  flex: none;
  font-size: var(--fs-sm);
  font-weight: 400;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--text-2);
}

.rs-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  /* 可伸缩：文案在前，长错误文案靠它让位给 ellipsis；
     计时是 flex: none——秒进位不因文案长短而跳宽 */
  flex: 0 1 auto;
  min-width: 0;
  /* 文案与计时同级：字号由 .rs-status 统一给（--fs-sm） */
  font-size: var(--fs-sm);
}
/* 状态点：运行语义的唯一载体（色相 = 相位）+ 本控件唯一的运动焦点。
   不叠光晕：色域的渐隐底色已提供足够的视觉承托，再叠显得糊 */
.rs-dot {
  position: relative;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgb(var(--tone));
  /* 忙指示：豁免 --motion-scale（reduce 下不静止） */
  animation: rs-dot-breath var(--breath) var(--ease-breath) infinite;
}

/* 外扩余波：与主呼吸同周期（心跳—余波） */
.rs-dot::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: rgb(var(--tone));
  animation: rs-ping var(--breath) cubic-bezier(0, 0, 0.2, 1) infinite;
}
/* 文案跟着点一起吸气—呼气（氛围档：乘 motion-scale） */
.rs-label {
  min-width: 0;
  font-size: var(--fs-sm);
  font-weight: 400;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  animation: rs-label calc(2.8s * var(--motion-scale)) var(--ease-breath) infinite;
}

/* ── 相位：色相 × 呼吸周期 ──
   色相入 tokens.css --phase-*-rgb 族：暗极亮档 / 亮极 600 级（Aurora 块，
   html.light 与 data-theme 同触发——主题包可换相位色）；呼吸周期留本组件（节律是
   本控件的相位语义，非色令牌）。 */
.phase-waking { --tone: var(--phase-waking-rgb); --breath: 3.6s; }
/* connecting/spawning：等待相位——同族冷色阶但更慢更深。冰蓝与
   calling 的蓝同族不同档（更暗 = 更「远」）；靛青取 primary 族偏冷档。 */
.phase-connecting { --tone: var(--phase-connecting-rgb); --breath: 4s; }
.phase-spawning { --tone: var(--phase-spawning-rgb); --breath: 3.2s; }
.phase-calling { --tone: var(--phase-calling-rgb); --breath: 2.8s; }
.phase-thinking { --tone: var(--phase-thinking-rgb); --breath: 2.4s; }
.phase-tooling { --tone: var(--phase-tooling-rgb); --breath: 1.6s; }
.phase-replying { --tone: var(--phase-replying-rgb); --breath: 2.2s; }
.phase-error { --tone: var(--phase-error-rgb); }
/* 亮极：色域浓度减一档（浅底上同浓度显脏）；色相下潜已归 tokens.css */
:global(html.light) .run-signal { --scrim-a: 0.16; }

/* ── error：停摆档（失败不是活动——一切呼吸关掉，只余静态点） ── */
.run-signal.phase-error .rs-dot { animation: none; box-shadow: 0 0 8px rgba(var(--tone), 0.5); }
.run-signal.phase-error .rs-dot::after { animation: none; opacity: 0; }
.run-signal.phase-error .rs-label { animation: none; color: var(--err); }


/* 主呼吸只做 scale + opacity：光晕撤掉后，单点自带 box-shadow 会读成「脏点」，
   亮度变化交给 opacity，形状变化交给 scale */
@keyframes rs-dot-breath {
  0%, 100% { transform: scale(0.72); opacity: 0.45; }
  50% { transform: scale(1); opacity: 1; }
}
@keyframes rs-ping {
  0% { transform: scale(1); opacity: 0.45; }
  60%, 100% { transform: scale(3); opacity: 0; }
}
@keyframes rs-label {
  0%, 100% { opacity: 0.62; }
  50% { opacity: 1; }
}
</style>
