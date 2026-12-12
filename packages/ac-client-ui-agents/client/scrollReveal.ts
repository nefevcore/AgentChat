// ============================================================
// client/scrollReveal.ts —— 滚动条悬停显隐的事件面（cr-1720 2026-12-12）
//
// 滚动容器的 mouseenter / mouseleave 切 scroll-visible 类，配方在
// agentSettings.css 的 .as-scroll（表单体与清单列共用）。用类不用 :hover——
// Chromium 不因宿主元素的伪类状态变化重算滚动条伪元素样式（实测容器
// hover 态成立而 thumb 计算样式恒透明；类变化走元素样式重算，伪元素随动）。
// 模板用法：v-on="scrollReveal"。与会话清单 / Agent 清单的 .scroll-visible
// 同机制同名（那两处各自内联，未并源）。
// ============================================================
export const scrollReveal = {
  mouseenter: (e: Event): void => { (e.currentTarget as HTMLElement).classList.add('scroll-visible'); },
  mouseleave: (e: Event): void => { (e.currentTarget as HTMLElement).classList.remove('scroll-visible'); },
};
