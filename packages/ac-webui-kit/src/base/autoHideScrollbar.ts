// ============================================================
// base/autoHideScrollbar.ts —— 滚动条自动显隐的事件面（cr-1773 2026-12-16）
//
// 配方在 tokens.css：滚动条槽位常驻（6px）、滑块默认透明，.sb-on 时显色。本模块在
// document 上委托监听，给「指针下的可滚动元素（沿 target 祖先链）」与「正在滚动的
// 元素」切 .sb-on，停滚 HIDE_DELAY_MS 且指针不在其上时摘类：
//   pointerover → 重算指针下的可滚动链；离开链且不在滚动中的元素摘类
//   scroll（捕获——scroll 不冒泡）→ 切类 + 闲置计时
//   pointerout 且 relatedTarget 为 null（指针离开视口）→ 摘掉不在滚动中的
// 用类不用 :hover：Chromium 不重算宿主 :hover 离开后的滚动条伪元素样式（实测指针
// 移走 thumb 仍停在 hover 色），类变化才触发重算。入口 install 一次，所有通道行
// 的滚动容器（设置面板 / 下拉菜单 / 多行文本 / 代码卡……）自动获得该行为，无需
// 逐处接线；滚轮 / 键盘 / 程序滚动（流式吸底）期间滚动条可见，是 overlay 滚动条
// 的既有语义。零宽隐藏型（.sb-hide）不受影响——其伪元素 display:none 恒胜。
// ============================================================
const HIDE_DELAY_MS = 700;

const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
let hovered = new Set<HTMLElement>();

/** 真可滚动：内容溢出且对应轴的 overflow 允许滚（overflow:hidden 的裁剪容器不算） */
function scrollable(el: HTMLElement): boolean {
  const y = el.scrollHeight > el.clientHeight + 1;
  const x = el.scrollWidth > el.clientWidth + 1;
  if (!y && !x) return false;
  const cs = getComputedStyle(el);
  return (y && /(auto|scroll)/.test(cs.overflowY)) || (x && /(auto|scroll)/.test(cs.overflowX));
}

function chainUnder(target: EventTarget | null): Set<HTMLElement> {
  const out = new Set<HTMLElement>();
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el instanceof HTMLElement && scrollable(el)) out.add(el);
  }
  return out;
}

function hide(el: HTMLElement): void {
  clearTimeout(timers.get(el));
  timers.delete(el);
  el.classList.remove('sb-on');
}

function onPointerOver(e: Event): void {
  const next = chainUnder(e.target);
  for (const el of hovered) if (!next.has(el) && !timers.has(el)) hide(el);
  hovered = next;
  for (const el of next) el.classList.add('sb-on');
}

function onPointerOut(e: Event): void {
  if ((e as MouseEvent).relatedTarget !== null) return; // 视口内移动——pointerover 会重算
  for (const el of hovered) if (!timers.has(el)) hide(el);
  hovered = new Set();
}

function onScroll(e: Event): void {
  const t = e.target;
  const el = t instanceof HTMLElement ? t : t instanceof Document ? t.documentElement : null;
  if (!el || !scrollable(el)) return;
  el.classList.add('sb-on');
  clearTimeout(timers.get(el));
  timers.set(el, setTimeout(() => {
    timers.delete(el);
    if (!hovered.has(el)) el.classList.remove('sb-on');
  }, HIDE_DELAY_MS));
}

/** 入口装一次；返回卸载函数（测试用） */
export function installAutoHideScrollbars(doc: Document = document): () => void {
  doc.addEventListener('pointerover', onPointerOver);
  doc.addEventListener('pointerout', onPointerOut);
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    doc.removeEventListener('pointerover', onPointerOver);
    doc.removeEventListener('pointerout', onPointerOut);
    doc.removeEventListener('scroll', onScroll, { capture: true });
    for (const el of hovered) hide(el);
    hovered = new Set();
  };
}
