// @vitest-environment jsdom
// ============================================================
// ac-client-ui-conversation/tests/cr2052-prepend-anchor.test.ts ——
// 视口控制器单测（reading 态锚内核 + following 态几何判据）
//
// 场景：续拉更早历史 / 窗口化补挂把条目前插到内容顶部时，视口原位校正走
// 「首个可见条目」锚点位移；reading 态该锚常驻（进入 reading 即挂，盯条目容器
// ResizeObserver）——自由上滚时离视口顶 ~1.4k px 的 content-visibility 占位翻
// 成真实高度（收缩 109 / 大卡展开 2.3k）同样按内容坐标同帧校正（真机：常驻前
// 每格滚轮跳 109 px）。scrollHeight 差值公式会把指示器出现/消失、占位展开
// （视口下方增长）全算成补偿——真机锚点漂移 1.8k～3.4k px。
// 锁：holdAcross 持锚 / 落地校正 / 持锚期间释放（会话切换）不校正 / 空页不校正
// / 抛错换回常驻锚 / following 态贴底 / 用户滚动不进校正目标 / 锚离场换锚 /
// 回落高度差（锚缺席）/ 观察窗只盯容器 / 旧窗回调不碰新锚 / 常驻不收窗 / 转
// following 释放 / 滚动后先结算再贴回视口顶（视口内增长不校正）；following 态：回声落底不恢复驻留 / 收缩钳
// 制落在新最大值 = 跟随（无塌缩豁免）/ 停机期间钳制后增长仍跟随 / 贴底差
// 0.7px 仍停机 / 泊位复位转 reading 按内容坐标落点 / reset 后首帧不误判 / 顶部
// 阈值回调只认外部滚动；源契约：TranscriptList 无裸 scrollTop 写入，
// client/ 下的 scrollTop 赋值只剩控制器 write 一处（思考盒独立容器除外）。
// 夹具：条目 rect 以内容坐标存基线、读时减 scrollTop（视口坐标）——与真实
// 滚动容器同一几何，位移校正才能对账；scrollTop setter 按最大滚动值钳制并
// 记录控制器写入（用户滚动走 setUser，不记入）。mount({ reading }) 经真实
// 路径进入 reading：外部滚到底（following）→ 上滚到 240。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { effectScope, ref, type EffectScope, type Ref } from 'vue';
import { useViewportController } from '../client/viewportController.ts';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '../client');

type Shiftable = HTMLElement & { shift: (dy: number) => void; grow: (dy: number) => void };

/** 容器（缺省可视区 600px、内容 5000px、初始 scrollTop 240）+ 三个条目；
 *  turn-1 = 首个可见（视口顶 -40）。writes 只记控制器写入。 */
function fixture(o: { clientHeight?: number; height?: number; maxGap?: number } = {}) {
  const clientHeight = o.clientHeight ?? 600;
  const box = document.createElement('div');
  box.getBoundingClientRect = () => ({ top: 0, bottom: clientHeight } as DOMRect);
  let st = 240;
  let height = o.height ?? 5000;
  // maxGap：真实最大滚动值比 scrollHeight − clientHeight 短多少（非整数 DPR 钳位）
  const clamp = (v: number) => Math.max(0, Math.min(v, height - clientHeight - (o.maxGap ?? 0)));
  const writes: number[] = [];
  Object.defineProperty(box, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(box, 'scrollTop', {
    get: () => st,
    set: (v: number) => { st = clamp(v); writes.push(st); },
    configurable: true,
  });
  const setHeight = (v: number) => { height = v; };
  /** 用户滚动（不经 setter——写入记录只给控制器） */
  const setUser = (y: number) => { st = clamp(y); };
  const mk = (key: string, top: number, bottom: number): Shiftable => {
    let t = top; let b = bottom;
    const el = Object.assign(document.createElement('div'), {
      shift: (dy: number) => { t += dy; b += dy; },
      grow: (dy: number) => { b += dy; }, // 只长底边：其下内容下移，自身顶边不动
    });
    el.dataset.itemKey = key;
    el.getBoundingClientRect = () => ({ top: t - st, bottom: b - st } as DOMRect);
    box.appendChild(el);
    return el;
  };
  // 内容坐标（scrollTop 240 下视口坐标：turn-1 top -40 = 顶部可见；turn-0 整体在上方）
  const items = [mk('turn-0', -260, -60), mk('turn-1', 200, 540), mk('turn-2', 548, 1140)];
  document.body.appendChild(box); // isConnected 判定需要真实挂载
  const topCalls: number[] = [];
  const mount = (container: Ref<HTMLElement | undefined> = ref(box), o2: { reading?: boolean } = {}) => {
    const scope = effectScope(true);
    scopes.push(scope);
    const signal = ref<readonly [number, number]>([0, 0]);
    const c = scope.run(() => useViewportController({
      container,
      onTopThreshold: () => topCalls.push(box.scrollTop),
      signal: () => signal.value,
    }))!;
    if (o2.reading) { setUser(4400); c.onScroll(); setUser(240); c.onScroll(); }
    return { c, scope, signal, topCalls };
  };
  return { box, items, writes, setHeight, setUser, mount };
}

const scopes: EffectScope[] = [];
const shiftAll = (items: Shiftable[], dy: number) => items.forEach((el) => el.shift(dy));
const viewportTop = (box: HTMLElement, el: HTMLElement) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;
/** 假 ResizeObserver：observed 共享（disconnect 清空）；fire(i) 触发第 i 个窗的回调，缺省最新窗 */
function fakeRO() {
  const observed: Element[] = [];
  const cbs: ResizeObserverCallback[] = [];
  class FakeRO {
    constructor(cb: ResizeObserverCallback) { cbs.push(cb); }
    observe(target: Element) { observed.push(target); }
    disconnect() { observed.length = 0; }
    unobserve() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
  return {
    observed,
    cbs,
    fire: (i = cbs.length - 1) => cbs[i]!([] as ResizeObserverEntry[], {} as ResizeObserver),
  };
}

afterEach(() => {
  scopes.splice(0).forEach((s) => s.stop());
  vi.useRealTimers();
  document.body.innerHTML = '';
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

describe('viewportController：reading 态——持锚与落地校正', () => {
  it('锚 = 首个底边越过视口顶的条目；前插落地后按锚点位移校正 scrollTop', async () => {
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { shiftAll(items, 320); }); // 前插 320px
    expect(writes).toEqual([560]); // 240 + 320
    expect(viewportTop(box, items[1])).toBe(-40); // 锚点原位
  });

  it('位移 < 1px 不写（空页响应 / 未变）', async () => {
    const { items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { shiftAll(items, 0.4); });
    expect(writes).toEqual([]);
  });

  it('锚元素离场（前插重挂把锚换身）→ 不写并换锚', async () => {
    const { items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { items[1].remove(); shiftAll(items, 320); });
    expect(writes).toEqual([]);
  });

  it('change 返回 false（空页）→ 不校正', async () => {
    const { items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { shiftAll(items, 320); return false; });
    expect(writes).toEqual([]);
  });

  it('change 抛错 → 释放后原样抛出；控制器可继续使用', async () => {
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await expect(c.holdAcross(async () => { throw new Error('rpc'); })).rejects.toThrow('rpc');
    await c.holdAcross(() => { shiftAll(items, 320); });
    expect(writes).toEqual([560]);
    expect(viewportTop(box, items[1])).toBe(-40);
  });

  it('持锚期间 release（会话切换）→ 落地不校正', async () => {
    const { items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    const pending = c.holdAcross(async () => { await Promise.resolve(); shiftAll(items, 320); });
    c.release();
    await pending;
    expect(writes).toEqual([]);
  });

  it('容器缺席：change 照常执行，无事校正', async () => {
    const { box, writes, mount } = fixture();
    const { c } = mount(ref(undefined));
    let ran = false;
    await c.holdAcross(() => { ran = true; });
    expect(ran).toBe(true);
    expect(writes).toEqual([]);
    expect(box.scrollTop).toBe(240);
  });

  it('following 态（贴底）→ 落地贴底：视口静止', async () => {
    const { writes, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c } = mount();
    setUser(1900); c.onScroll(); // 用户滚到底 → following
    expect(c.isUserScrolledUp.value).toBe(false);
    await c.holdAcross(() => { setHeight(2600); }); // 内容增长（贴底态补挂 / 流式）
    expect(writes).toEqual([2500]);
  });
});

describe('viewportController：锚缺席回落 scrollHeight 差值', () => {
  it('无可见条目 → 持锚时刻 scrollTop + 高度差；单次校正', async () => {
    const { box, items, writes, setHeight, mount } = fixture();
    items.forEach((el) => el.remove()); // 空列表：无可见条目
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { setHeight(5800); });
    expect(writes).toEqual([240 + 800]);
    setHeight(6000); // 无观察窗（无锚可盯）：后续变化不再校正
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).toEqual([1040]);
    expect(box.scrollTop).toBe(1040);
  });
  it('无可见条目且高度未变 → 不写', async () => {
    const { items, writes, mount } = fixture();
    items.forEach((el) => el.remove());
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => {});
    expect(writes).toEqual([]);
  });
});

describe('viewportController：用户滚动（内容坐标口径——用户滚动不进校正目标）', () => {
  it('持锚后用户上滚 240px 再前插落地：校正保留用户滚后的视口位置', async () => {
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => {
      setUser(0); // 用户上滚到顶：锚点视口偏移 -40 → 200（无任何回调）
      shiftAll(items, 320); // 前插落地
    });
    expect(writes).toEqual([320]);
    expect(viewportTop(box, items[1])).toBe(200); // 停在用户滚后的位置，而非初始 -40
  });

  it('用户滚动与锚点上方占位项收缩同帧交织：收缩被校正、滚动保留', async () => {
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => {
      setUser(130); // 用户上滚 110 → 锚点视口偏移 70
      // 锚点上方占位项收缩 108 → 其下全部内容上移 108（夹具按元素位移模拟真实布局）
      items[1].shift(-108); items[2].shift(-108);
    });
    expect(writes).toEqual([22]); // 130 − 108：把收缩吸收掉
    expect(viewportTop(box, items[1])).toBe(70); // 用户滚后的位置原位
  });

  it('纯用户滚动不触发写入（内容坐标未变）', async () => {
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => {});
    setUser(100);
    setUser(30);
    box.dispatchEvent(new Event('scroll'));
    shiftAll(items, 0); // 占位未变
    expect(writes).toEqual([]);
  });
});

describe('viewportController：观察窗（ResizeObserver，只盯条目容器）', () => {
  it('落地后只盯条目容器（锚前同级不逐个观察）；回调内再校正；常驻不收窗', async () => {
    vi.useFakeTimers();
    const { observed, cbs, fire } = fakeRO();
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true }); // 进入 reading 即挂常驻窗 cbs[0]
    await c.holdAcross(() => { shiftAll(items, 320); }); // 重持 → 窗 cbs[1]
    expect(writes).toEqual([560]);
    expect(cbs.length).toBe(2);
    expect(observed).toEqual([box]); // 只有条目容器（锚 turn-1 之前的 turn-0 不逐个观察）
    // c-v 占位展开：锚及其下再下移 1400 → RO 回调 → 再校正
    items[1].shift(1400);
    items[2].shift(1400);
    fire();
    expect(writes).toEqual([560, 1960]);
    expect(viewportTop(box, items[1])).toBe(-40);
    // 无静默收窗：10s 后仍是同一扇窗，尺寸变化仍校正
    vi.advanceTimersByTime(10_000);
    expect(cbs.length).toBe(2);
    expect(observed).toEqual([box]);
    items[1].shift(-109);
    items[2].shift(-109);
    fire();
    expect(writes).toEqual([560, 1960, 1851]);
    expect(viewportTop(box, items[1])).toBe(-40);
  });

  it('新持锚取代旧锚：旧窗断开、旧窗回调不碰新锚', async () => {
    const { observed, cbs, fire } = fakeRO();
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true }); // 常驻窗 cbs[0]
    await c.holdAcross(() => { shiftAll(items, 320); }); // writes [560]，窗 cbs[1]
    const second = c.holdAcross(() => { items[1].shift(100); items[2].shift(100); });
    expect(observed).toEqual([]); // 旧窗已断（新窗在 nextTick 后才开）
    await second;
    expect(writes).toEqual([560, 660]);
    expect(cbs.length).toBe(3);
    items[1].shift(50); items[2].shift(50);
    fire(1); // 旧窗迟到回调：不写
    expect(writes).toEqual([560, 660]);
    fire(); // 新窗：写
    expect(writes).toEqual([560, 660, 710]);
    expect(viewportTop(box, items[1])).toBe(-40);
  });

  it('reveal 的观察窗：用户外部滚动即换成常驻锚（以滚后首个可见条目重捕，继续保护）', () => {
    const { observed, cbs, fire } = fakeRO();
    const { box, items, writes, setUser, mount } = fixture({ clientHeight: 100, height: 5000 });
    const { c } = mount();
    setUser(4900); c.onScroll();
    c.reveal('turn-1', 16); // writes [184]，复位窗 cbs[0] 盯容器
    expect(observed).toEqual([box]);
    setUser(84); c.onScroll(); // 用户上滚 100（外部滚动）→ 复位锚放手，换常驻锚（窗 cbs[1]）
    expect(cbs.length).toBe(2);
    fire(0); // 旧窗迟到回调：不写
    expect(writes).toEqual([184]);
    items[1].shift(130); items[2].shift(130); // 用户滚后，上方占位展开 → 常驻锚校正（84 + 130）
    fire(1);
    expect(writes).toEqual([184, 214]);
    expect(viewportTop(box, items[1])).toBe(116); // 用户滚后的位置原位
  });

  it('观察窗内锚离场 → 不写、换锚（滚后首个可见）继续保护；旧窗回调不再写', async () => {
    const { cbs, fire } = fakeRO();
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    await c.holdAcross(() => { shiftAll(items, 320); }); // writes [560]，锚 turn-1，窗 cbs[1]
    items[1].remove();
    items[2].shift(500);
    fire(); // 锚离场：不写，换锚 turn-2（窗 cbs[2]）
    expect(writes).toEqual([560]);
    expect(cbs.length).toBe(3);
    items[2].shift(100);
    fire();
    expect(writes).toEqual([560, 660]);
    expect(viewportTop(box, items[2])).toBe(808);
  });
});

describe('viewportController：following 态（底部哨兵）——几何判据', () => {
  it('用户上翻不足底部阈值时，原位校正的回声落底不恢复驻留（否则补挂贴底吞掉用户滚动）', async () => {
    const { box, items, writes, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c } = mount();
    setUser(1900); c.onScroll(); // 贴底 → following
    setUser(1790); c.onScroll(); // 用户上滚 110（< 240）→ reading
    expect(c.isUserScrolledUp.value).toBe(true);
    // 锚 = turn-1（内容坐标 2000，视口偏移 210）；前插 1500 → 校正写 3290（距底仍 110，阈值内）
    await c.holdAcross(() => { setHeight(3500); shiftAll(items, 1500); });
    expect(writes).toEqual([3290]);
    c.onScroll(); // 回声：不得恢复驻留
    expect(c.isUserScrolledUp.value).toBe(true);
    setUser(3400); c.onScroll(); // 用户真滚到底
    expect(c.isUserScrolledUp.value).toBe(false);
    expect(box.scrollTop).toBe(3400);
  });

  it('内容收缩钳制落在新最大值 = 仍跟随（无塌缩豁免）；同高真上滚 → reading', () => {
    const { setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c } = mount();
    setUser(1900); c.onScroll(); // 贴底
    expect(c.isUserScrolledUp.value).toBe(false);
    setHeight(500); setUser(400); c.onScroll(); // 塌缩：scrollTop 被钳到 400（新 max）
    expect(c.isUserScrolledUp.value).toBe(false);
    setUser(100); c.onScroll(); // 同高真上滚
    expect(c.isUserScrolledUp.value).toBe(true);
  });

  it('引擎停机期间的钳制重新基线：之后的内容增长仍跟随（不把钳位误判为用户上翻）', async () => {
    const { box, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c, signal } = mount();
    setUser(1900); c.onScroll(); // 贴底（写入基线 1900）
    setHeight(500); setUser(400); c.onScroll(); // 塌缩钳制 → 基线须重置为 400
    expect(c.isUserScrolledUp.value).toBe(false);
    setHeight(800);
    signal.value = [1, 1]; // 新内容 → 引擎拉起（冷启动缓动）
    await new Promise((r) => setTimeout(r, 600));
    expect(box.scrollTop).toBe(700); // 收敛到新底部，而非在 400 停住
    expect(c.isUserScrolledUp.value).toBe(false);
  });

  it('泊位复位 reveal(key, offset)：按内容坐标落点并转 reading；之后流式增长不拉回底部', async () => {
    const { box, writes, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 5000 });
    const { c, signal } = mount();
    setUser(4900); c.onScroll(); // 贴底（following）
    expect(c.reveal('turn-1', 16)).toBe(true); // turn-1 内容坐标 200 → scrollTop 184
    expect(writes).toEqual([184]);
    expect(c.isUserScrolledUp.value).toBe(true);
    setHeight(6000);
    signal.value = [1, 1];
    await new Promise((r) => setTimeout(r, 80));
    expect(writes).toEqual([184]); // reading：引擎不拉起
    expect(box.scrollTop).toBe(184);
    expect(c.reveal('turn-missing', 0)).toBe(false); // 条目缺席
  });

  it('reveal 带偏移 → 开观察窗（只盯容器）：锚点上方占位项随后的收缩被吸收（泊位复位不漂移）', async () => {
    const { box, items, writes, setUser, mount } = fixture({ clientHeight: 100, height: 5000 });
    const observed: Element[] = [];
    const cbs: ResizeObserverCallback[] = [];
    class FakeRO {
      constructor(cb: ResizeObserverCallback) { cbs.push(cb); }
      observe(target: Element) { observed.push(target); }
      disconnect() { observed.length = 0; }
      unobserve() {}
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
    const { c } = mount();
    setUser(4900); c.onScroll();
    expect(c.reveal('turn-1', 16)).toBe(true); // turn-1 内容坐标 200 → scrollTop 184
    expect(writes).toEqual([184]);
    expect(observed).toEqual([box]); // 只盯条目容器
    // 重挂后上方占位项收缩 149 → 其下内容上移 → RO 回调 → 校正写 184 − 149
    items[1].shift(-149); items[2].shift(-149);
    cbs[0]!([] as ResizeObserverEntry[], {} as ResizeObserver);
    expect(writes).toEqual([184, 35]);
    expect(viewportTop(box, items[1])).toBe(16);
  });

  it('reveal 写入被最大滚动值钳制（下方仍是占位）→ 记住目标，容器长高后补写', () => {
    const { box, items, writes, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 5000 });
    const ro = fakeRO();
    const { c } = mount();
    setUser(4900); c.onScroll();
    setHeight(250); // 重挂初帧：锚点下方条目仍是占位，可滚距离 max = 150
    expect(c.reveal('turn-1', 16)).toBe(true); // 目标 184 > 150 → 钳到 150；不反复写钳位值
    expect(writes).toEqual([150]);
    expect(viewportTop(box, items[1])).toBe(50);
    ro.fire();
    expect(writes).toEqual([150]);
    setHeight(1000); // 下方条目展开 → 容器长高
    ro.fire();
    expect(writes).toEqual([150, 184]); // 补写到达目标
    expect(viewportTop(box, items[1])).toBe(16);
  });
  it('钳制期间用户滚动 → 未到达目标作废（容器长高也不把视口拉回）', () => {
    const { writes, setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 5000 });
    const ro = fakeRO();
    const { c } = mount();
    setUser(4900); c.onScroll();
    setHeight(250);
    c.reveal('turn-1', 16); // 钳到 150
    expect(writes).toEqual([150]);
    setUser(100); // 用户滚动
    setHeight(1000);
    ro.fire();
    expect(writes).toEqual([150]);
  });

  it('reveal 缺省偏移 → 条目居中入屏（scrollIntoView）', () => {
    const { items, writes, mount } = fixture();
    const { c } = mount();
    const intoView = vi.fn();
    items[1].scrollIntoView = intoView;
    expect(c.reveal('turn-1')).toBe(true);
    expect(intoView).toHaveBeenCalledWith({ block: 'center' });
    expect(writes).toEqual([]);
    expect(c.isUserScrolledUp.value).toBe(true);
  });

  it('reset 后首帧不误判：无基线的外部滚动不判上翻，reading 态随切换清除', () => {
    const { setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c } = mount();
    setUser(1000); c.onScroll(); // 外部滚动（无基线）→ 不判上翻，但成为方向基线
    expect(c.isUserScrolledUp.value).toBe(false);
    setUser(500); c.onScroll(); // 低于基线 → reading
    expect(c.isUserScrolledUp.value).toBe(true);
    c.reset();
    expect(c.isUserScrolledUp.value).toBe(false);
    setUser(0); c.onScroll(); // 新会话首帧：无基线 → 不判上翻
    expect(c.isUserScrolledUp.value).toBe(false);
  });

  it('顶部阈值回调只认外部滚动：自身写入的回声不触发', () => {
    const { setHeight, setUser, mount } = fixture({ clientHeight: 100, height: 2000 });
    const { c, topCalls } = mount();
    setHeight(4000);
    setUser(20); c.onScroll(); // 用户滚到顶 → 回调
    expect(topCalls).toEqual([20]);
    c.scrollToBottom('snap'); // 瞬达贴底 3900
    c.onScroll(); // 回声 → 不回调
    expect(topCalls).toEqual([20]);
  });
});

describe('viewportController：reading 常驻锚（自由滚动期间的占位翻转同帧校正）', () => {
  it('进入 reading 即挂常驻锚（首个可见条目 + 盯容器）：上方占位项收缩 → 同帧校正，视口原位；不随时间失效', () => {
    vi.useFakeTimers();
    const { observed, fire } = fakeRO();
    const { box, items, writes, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    expect(c.isUserScrolledUp.value).toBe(true);
    expect(observed).toEqual([box]);
    // 自由上滚：离视口顶 ~1.4k 的占位项 220→111，锚（turn-1）及其下内容上移 109
    items[1].shift(-109); items[2].shift(-109);
    fire();
    expect(writes).toEqual([131]); // 240 − 109
    expect(viewportTop(box, items[1])).toBe(-40);
    vi.advanceTimersByTime(10_000);
    items[1].shift(2276); items[2].shift(2276); // 大卡展开 220→2496
    fire();
    expect(writes).toEqual([131, 2407]);
    expect(viewportTop(box, items[1])).toBe(-40);
  });

  it('用户上滚后锚贴回视口顶（先结算后重捕）：纯滚动不写；锚上方翻转仍校正（保护滚后的位置）', () => {
    const { fire } = fakeRO();
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    setUser(0); c.onScroll(); // 用户继续上滚到顶
    expect(c.isUserScrolledUp.value).toBe(true);
    expect(writes).toEqual([]);
    items[1].shift(300); items[2].shift(300); // 锚上方占位展开
    fire();
    expect(writes).toEqual([300]);
    expect(viewportTop(box, items[1])).toBe(200); // 滚后位置原位
  });

  it('scroll 事件时先按旧锚结算再重捕：强制布局落下的占位翻转当场校正，不被重捕吞掉', () => {
    const { fire } = fakeRO();
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    setUser(300); // 用户上滚
    items[1].shift(-109); items[2].shift(-109); // 上一帧预绘制标记的翻转在此刻的布局落下
    c.onScroll();
    expect(writes).toEqual([191]); // 300 − 109
    expect(viewportTop(box, items[1])).toBe(-100); // 滚后位置原位
    fire(); // 随后的 RO 回调无事可做
    expect(writes).toEqual([191]);
  });

  it('锚贴回视口顶 ⇒ 视口内增长不校正（用户展开工具卡：卡顶不动、下方下移）；视口上方增长仍校正', () => {
    const { fire } = fakeRO();
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    setUser(0); c.onScroll(); // 滚到顶：首个可见 = turn-1
    items[2].grow(300); // 第二个可见条目长高（视口内、锚之下）
    fire();
    expect(writes).toEqual([]); // 标准行为，不钉底
    expect(viewportTop(box, items[2])).toBe(548);
    items[0].grow(120); items[1].shift(120); items[2].shift(120); // 视口上方条目长高 → 其下整体下移 → 校正
    fire();
    expect(writes).toEqual([120]);
    expect(viewportTop(box, items[1])).toBe(200);
  });

  it('用户下滚越过锚 → 锚重捕到滚后的首个可见条目（同级遍历），之后按新锚校正', () => {
    const { fire } = fakeRO();
    const { box, items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    setUser(560); c.onScroll(); // turn-1 整体越过视口顶（底 −20）→ 锚 = turn-2
    expect(writes).toEqual([]);
    items[1].shift(100); items[2].shift(100); // 新锚上方（turn-1）长高 → 其下整体下移 → 按新锚校正
    fire();
    expect(writes).toEqual([660]);
    expect(viewportTop(box, items[2])).toBe(-12); // 548 − 560 原位
  });

  it('转 following（回底）释放常驻锚：之后的上方变化不再校正', () => {
    const { observed, fire } = fakeRO();
    const { items, writes, setUser, mount } = fixture();
    const { c } = mount(undefined, { reading: true });
    setUser(4400); c.onScroll(); // 用户滚到底 → following
    expect(c.isUserScrolledUp.value).toBe(false);
    expect(observed).toEqual([]);
    items[1].shift(100); items[2].shift(100);
    fire();
    expect(writes).toEqual([]);
  });

  it('贴底停机：真实最大滚动值比 scrollHeight − clientHeight 短 0.7px（非整数 DPR 钳位）→ 仍静默停机', async () => {
    const { writes, setUser, mount } = fixture({ clientHeight: 100, height: 2000, maxGap: 0.7 });
    const { c, signal } = mount();
    setUser(1899.3); c.onScroll(); // 贴底（距底 0.7）
    signal.value = [1, 1]; // 引擎拉起
    await new Promise((r) => setTimeout(r, 1500)); // FOLLOW_IDLE_MS 后停机
    const n = writes.length;
    expect(n).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 400));
    expect(writes.length).toBe(n); // 停机后不再逐帧空写
  });
});

describe('TranscriptList / client：源契约', () => {
  const src = readFileSync(join(clientDir, 'TranscriptList.vue'), 'utf8');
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
  it('expose 面：holdAcross / reset / reveal 直通控制器', () => {
    expect(src).toContain('holdAcross: viewport.holdAcross');
    expect(src).toMatch(/reset:\s*viewport\.reset,/);
    expect(src).toMatch(/scrollToBottom:\s*viewport\.scrollToBottom,/);
  });
  it('client/ 下 scrollTop 赋值只剩控制器 write 一处（思考盒独立滚动容器除外）', () => {
    const bare = /\.scrollTop\s*=(?!=)/;
    const hits: Record<string, number> = {};
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'dist' || name === 'node_modules') continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.(ts|vue)$/.test(name)) continue;
        const n = (readFileSync(p, 'utf8').match(new RegExp(bare.source, 'g')) ?? []).length;
        if (n > 0) hits[relative(clientDir, p).replace(/\\/g, '/')] = n;
      }
    };
    walk(clientDir);
    expect(hits).toEqual({ 'viewportController.ts': 1, 'Message/AssistantMessage.vue': 3 });
    expect(src.match(bare)).toBeNull(); // TranscriptList 自身零裸写
  });
});
