// ============================================================
// step-window.test.ts —— 轮内步骤链头尾双窗切分（cr-1546）
// ① 大 run：头尾各按卡数预算取步，中间折叠，索引序列原序拼接；
// ② 预算按卡不按步；首步单独超预算仍至少 1 步；
// ③ 短列表 / 空列表 → 全量无折叠；
// ④ 两侧扩预算 → 窗口相向生长直至收口。
// ============================================================
import { describe, it, expect } from 'vitest';
import { stepWindow } from '../client/Message/stepWindow.ts';

const oneCard = () => 1;

describe('stepWindow 头尾双窗', () => {
  it('① 100 步各 1 卡，头 20 / 尾 20 → [0..19] ∪ [80..99]，中间折 60', () => {
    const w = stepWindow(100, oneCard, 20, 20);
    expect(w.headEnd).toBe(20);
    expect(w.tailStart).toBe(80);
    expect(w.hidden).toBe(60);
    expect(w.shownIdx).toHaveLength(40);
    expect(w.shownIdx.slice(0, 3)).toEqual([0, 1, 2]);
    expect(w.shownIdx.slice(19, 22)).toEqual([19, 80, 81]);
    expect(w.shownIdx.at(-1)).toBe(99);
  });

  it('② 预算按卡计：每步 5 卡、预算 12 → 取 2 步（10 卡），第 3 步留到下一批', () => {
    const w = stepWindow(10, () => 5, 12, 12);
    expect(w.headEnd).toBe(2);
    expect(w.tailStart).toBe(8);
    expect(w.hidden).toBe(6);
  });

  it('②b 首步单独超预算仍至少 1 步（不能一条不渲染）', () => {
    const w = stepWindow(4, () => 100, 20, 20);
    expect(w.headEnd).toBe(1);
    expect(w.tailStart).toBe(3);
    expect(w.shownIdx).toEqual([0, 3]);
    expect(w.hidden).toBe(2);
  });

  it('③ 短列表（≤ 两侧预算）与空列表 → 全量、无折叠', () => {
    expect(stepWindow(30, oneCard, 20, 20)).toMatchObject({ headEnd: 20, tailStart: 10, hidden: 0 });
    const full = stepWindow(30, oneCard, 20, 20).shownIdx;
    expect(full).toHaveLength(30);
    expect(full[20]).toBe(20); // 原序全量（两窗重叠不重复不丢）
    expect(stepWindow(0, oneCard, 20, 20)).toEqual({ headEnd: 0, tailStart: 0, shownIdx: [], hidden: 0 });
    expect(stepWindow(1, oneCard, 20, 20).shownIdx).toEqual([0]);
  });

  it('④a 两段式终态：预算 Infinity → 全量原序、无折叠（任意规模）', () => {
    const w = stepWindow(1000, () => 7, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    expect(w.hidden).toBe(0);
    expect(w.shownIdx).toHaveLength(1000);
    expect(w.shownIdx[0]).toBe(0);
    expect(w.shownIdx.at(-1)).toBe(999);
  });

  it('④ 两侧各扩 30 卡：20/20 → 50/50 → 收口', () => {
    let w = stepWindow(100, oneCard, 20, 20);
    expect(w.hidden).toBe(60);
    w = stepWindow(100, oneCard, 50, 50);
    expect(w.headEnd).toBe(50);
    expect(w.tailStart).toBe(50);
    expect(w.hidden).toBe(0); // 相接即收口
    expect(w.shownIdx).toHaveLength(100);
  });

  it('④b 卡数不均：尾部预算 10 只够最后 1 步（8 卡），倒数第 2 步留折叠', () => {
    const cards = [1, 1, 1, 1, 1, 8, 8];
    const w = stepWindow(cards.length, (i) => cards[i], 3, 10);
    expect(w.headEnd).toBe(3);
    expect(w.tailStart).toBe(6); // 倒数第 1 步 8 卡 ≤ 10；再往前累计 16 > 10
    expect(w.shownIdx).toEqual([0, 1, 2, 6]);
  });
});
