// ============================================================
// client/Message/stepWindow.ts —— 轮内步骤链「头尾双窗」切分
//
// 阅读意图多是看前后步骤、中间略过：头尾各给一份卡数预算，中间折叠成
// 「显示更多」，每次点击两侧各扩一段——大 run 展开只建预算内的步。
//
// 预算按**工具卡数**计（每张工具卡挂载 ≈ 11ms，步数不是成本单位）。
// 纯函数：长度 + 每步卡数 + 两侧预算 → 窗口索引，单测直接覆盖边界。
// ============================================================

export interface StepWindow {
  /** 头部窗步数（渲染 [0, headEnd)） */
  headEnd: number;
  /** 尾部窗起点（渲染 [tailStart, length)） */
  tailStart: number;
  /** 渲染索引序列（原序：头窗升序接尾窗升序；折叠收口 = 全量） */
  shownIdx: number[];
  /** 折叠的中间步数（0 = 无折叠，「显示更多」不渲染） */
  hidden: number;
}

/** 从 from 沿 dir 累计卡数不超 budget 的步数（至少 1 步；超预算的那步留到下一批，不含） */
function stepsWithin(budget: number, from: number, dir: 1 | -1, length: number, cardsOf: (i: number) => number): number {
  let cards = 0;
  for (let k = 0; ; k++) {
    const i = from + dir * k;
    if (i < 0 || i >= length) return k;
    cards += cardsOf(i);
    if (cards > budget) return Math.max(1, k);
  }
}

export function stepWindow(length: number, cardsOf: (i: number) => number, headBudget: number, tailBudget: number): StepWindow {
  const headEnd = stepsWithin(headBudget, 0, 1, length, cardsOf);
  const tailStart = length - stepsWithin(tailBudget, length - 1, -1, length, cardsOf);
  if (headEnd >= tailStart) {
    // 两窗重叠/相接 = 无折叠 → 全量原序
    return { headEnd, tailStart, shownIdx: Array.from({ length }, (_, i) => i), hidden: 0 };
  }
  const shownIdx: number[] = [];
  for (let i = 0; i < headEnd; i++) shownIdx.push(i);
  for (let i = tailStart; i < length; i++) shownIdx.push(i);
  return { headEnd, tailStart, shownIdx, hidden: length - shownIdx.length };
}
