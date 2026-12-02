// ============================================================
// webui-kit/src/base/float.ts —— Teleport 浮层定位纯函数
// cr-1538 并源：Select / DatePicker / OpenWithButton 各持一份的「z 随宿主层」
// 扫链逻辑收归此处（三处同款 + Tooltip 第四处 = 走散风险）。
// ============================================================

/** 触发器所在 stacking 层 + 1：Teleport 到 body 的弹层在 body 层与弹窗/面板
 *  比序——固定 z 会被高 z Modal（1200+）压住（弹窗内弹层「不出现」，cr-184）。
 *  扫触发器祖先链取最大 z-index（'' / 'auto' → NaN 跳过）；宿主 z + 1 盖过自家
 *  弹窗（同 z 靠 DOM 序胜负，Modal 重挂即反压），更上层的弹窗（如弹窗内的确认框
 *  1250）仍盖住本弹层——局部 stacking 语义。无定位祖先 = 页面平层，维持缺省
 *  1100（高于面板 overlay 1000）。 */
export function hostZIndex(el: HTMLElement | null | undefined): number {
  let z = 0;
  let cur: Element | null = el ?? null;
  while (cur instanceof HTMLElement) {
    const v = Number(getComputedStyle(cur).zIndex);
    if (!Number.isNaN(v) && v > z) z = v;
    cur = cur.parentElement;
  }
  return z > 0 ? z + 1 : 1100;
}
