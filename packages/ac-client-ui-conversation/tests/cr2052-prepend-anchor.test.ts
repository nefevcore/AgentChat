// @vitest-environment jsdom
// ============================================================
// ac-client-ui-conversation/tests/cr2052-prepend-anchor.test.ts ——
// 上翻前插锚定（cr-2052）单测
//
// 场景：续拉更早历史前插到内容顶部时，视口原位校正从「scrollHeight 差值」
// 改为「首个可见条目」锚点位移 + 沉降窗（ResizeObserver 盯锚点之前的同级
// 条目，尺寸再变即再校正）。差值公式把指示器出现/消失、content-visibility
// 占位展开（视口下方增长）全算成补偿——真机锚点漂移 1.8k～3.4k px。
// 锁：锚捕获 / 落地校正 / 用户滚动重基线 / 锚离场即释放 / RO 沉降窗 /
// 静默收窗 / 加载指示器不进滚动内容（SFC 源契约）。
// 夹具：条目 rect 以内容坐标存基线、读时减 scrollTop（视口坐标）——与真实
// 滚动容器同一几何，位移校正才能对账。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { holdPrependAnchor } from '../client/prependAnchor.ts';

const here = dirname(fileURLToPath(import.meta.url));

type Shiftable = HTMLElement & { shift: (dy: number) => void };

/** 容器（可视区 600px，初始 scrollTop 240）+ 三个条目；turn-1 = 首个可见（视口顶 -40） */
function fixture() {
  const box = document.createElement('div');
  box.getBoundingClientRect = () => ({ top: 0, bottom: 600 } as DOMRect);
  let st = 240;
  Object.defineProperty(box, 'scrollTop', {
    get: () => st,
    set: (v: number) => { st = Math.max(0, Math.min(v, 10_000)); },
    configurable: true,
  });
  const mk = (key: string, top: number, bottom: number): Shiftable => {
    let t = top; let b = bottom;
    const el = Object.assign(document.createElement('div'), {
      shift: (dy: number) => { t += dy; b += dy; },
    });
    el.dataset.itemKey = key;
    el.getBoundingClientRect = () => ({ top: t - st, bottom: b - st } as DOMRect);
    box.appendChild(el);
    return el;
  };
  // 内容坐标（scrollTop 240 下视口坐标：turn-1 top -40 = 顶部可见；turn-0 整体在上方）
  const items = [mk('turn-0', -260, -60), mk('turn-1', 200, 540), mk('turn-2', 548, 1140)];
  document.body.appendChild(box); // isConnected 判定需要真实挂载
  return { box, items };
}

const shiftAll = (items: Shiftable[], dy: number) => items.forEach((el) => el.shift(dy));
const viewportTop = (box: HTMLElement, el: HTMLElement) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

describe('prependAnchor：锚捕获与落地校正', () => {
  it('锚 = 首个底边越过视口顶的条目；前插后 settle 按锚点位移校正 scrollTop', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    expect(hold).not.toBeNull();
    shiftAll(items, 320); // 前插 320px
    hold!.settle();
    expect(writes).toEqual([560]); // 240 + 320
    expect(viewportTop(box, items[1])).toBe(-40); // 锚点原位
    hold!.release();
  });

  it('无可见条目返回 null（调用方回落高度差）', () => {
    const box = document.createElement('div');
    box.getBoundingClientRect = () => ({ top: 0, bottom: 600 } as DOMRect);
    expect(holdPrependAnchor(box, () => {})).toBeNull();
  });

  it('位移 < 1px 不写（空页响应 / 未变）', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    shiftAll(items, 0.4);
    hold!.settle();
    expect(writes).toEqual([]);
    hold!.release();
  });

  it('锚元素离场（前插重挂把锚换身）→ settle 不写并释放', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    items[1].remove();
    shiftAll(items, 320);
    hold!.settle();
    expect(writes).toEqual([]);
    hold!.release();
  });
});

describe('prependAnchor：用户滚动重基线', () => {
  it('非回声滚动把目标偏移改为锚点当前值——后续校正不回滚用户滚动', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    // 用户上滚 240px 到顶：锚点视口偏移 -40 → 200
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
    shiftAll(items, 320); // 前插落地
    hold!.settle();
    expect(writes).toEqual([320]);
    expect(viewportTop(box, items[1])).toBe(200); // 停在用户滚后的位置，而非初始 -40
    hold!.release();
  });

  it('自身写入的回声（按值对账相等）不重基线', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    shiftAll(items, 320);
    hold!.settle();
    expect(writes).toEqual([560]);
    box.dispatchEvent(new Event('scroll')); // 回声
    hold!.settle(); // 锚点未再变 → 不写
    expect(writes).toEqual([560]);
    hold!.release();
  });
});

describe('prependAnchor：沉降窗（ResizeObserver）', () => {
  it('settle 盯锚点之前的同级条目；回调内再校正；静默后收窗', () => {
    vi.useFakeTimers();
    const observed: Element[] = [];
    const cbs: ResizeObserverCallback[] = [];
    class FakeRO {
      constructor(cb: ResizeObserverCallback) { cbs.push(cb); }
      observe(target: Element) { observed.push(target); }
      disconnect() { observed.length = 0; }
      unobserve() {}
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    shiftAll(items, 320);
    hold!.settle();
    expect(writes).toEqual([560]);
    expect(observed).toEqual([items[0]]); // 锚（turn-1）之前只有 turn-0
    // c-v 占位展开：锚及其下再下移 1400 → RO 回调 → 再校正
    items[1].shift(1400);
    items[2].shift(1400);
    cbs[0]!([] as ResizeObserverEntry[], {} as ResizeObserver);
    expect(writes).toEqual([560, 1960]);
    expect(viewportTop(box, items[1])).toBe(-40);
    // 静默 800ms → 收窗（断开观察）；之后的尺寸变化不再校正
    vi.advanceTimersByTime(801);
    expect(observed).toEqual([]);
    items[1].shift(100);
    hold!.settle();
    expect(writes).toEqual([560, 1960]);
  });

  it('无 ResizeObserver（jsdom 缺省）→ 只校正一次即释放', () => {
    const { box, items } = fixture();
    const writes: number[] = [];
    const hold = holdPrependAnchor(box, (y) => { writes.push(y); box.scrollTop = y; });
    shiftAll(items, 320);
    hold!.settle();
    items[1].shift(500);
    hold!.settle(); // 已释放 → 不写
    expect(writes).toEqual([560]);
  });
});

describe('TranscriptList：顶部加载指示器不进滚动内容（cr-2052 源契约）', () => {
  const src = readFileSync(join(here, '../client/TranscriptList.vue'), 'utf8');
  it('.history-loading 位于 .messages-content 之外（wrapper 直系浮层，在内容尾块之后）', () => {
    const contentStart = src.indexOf('class="messages-content"');
    const contentEnd = src.indexOf('class="composer-spacer"');
    const loading = src.indexOf('class="history-loading"');
    expect(contentStart).toBeGreaterThan(0);
    expect(loading).toBeGreaterThan(contentEnd);
    expect(contentEnd).toBeGreaterThan(contentStart);
  });
  it('.history-loading 绝对定位（浮层，不参与滚动内容布局）', () => {
    const rule = src.match(/\.history-loading\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('position: absolute');
  });
  it('expose 面含 anchorPrepend；reset 释放锚', () => {
    expect(src).toContain('anchorPrepend: holdAnchor');
    expect(src).toMatch(/reset:\s*\(\)\s*=>\s*\{\s*releaseAnchor\(\);\s*shell\.reset\(\);\s*\}/);
  });
});
