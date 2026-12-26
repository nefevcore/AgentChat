// @vitest-environment jsdom
// ============================================================
// cr2024-kv-range.test.ts —— KV 走势弹窗时间范围过滤（cr-2024 2026-12-26）
// 真渲染 KvTimelineDialog（createApp 直 mount——项目惯例；kit Modal Teleport 到
// body，断言查 document.body）。锁定：
//   · 缺省「1周」（cr-2026 用户裁决）：一周内的点入图、更早的滤掉；切到全部恢复全量；
//   · 选「1天」→ 旧点滤掉：摘要 steps / runs、折线顶点数、x 域按范围内点重算，
//     说明行「近 1天 · 自 … · a / b 步」、aria-label 反映范围；压缩时刻经
//     compactions prop 参与归因（单一路径：摘要由弹窗按范围自算）；
//   · 逐档收窄（1h 只剩最后一轮）与切到全部；
//   · 范围内无点 → 空态替换图表区（不是一张空 SVG），图例 / 冷启动清单一体退位；
//   · 换档复位 hover（旧样本序号失效）；轮次分界 RUN_LINE_MAX 按范围内轮数判（验收补锁）。
// 点以 Date.now() 为锚构造（档位最短 1h，毫秒级漂移不影响分档）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import KvTimelineDialog from '../client/header/KvTimelineDialog.vue';
import { fmtClockShort, type KvTimelinePoint } from '../client/tokens.ts';

const MIN = 60_000;
const pt = (ts: number, hit: number, miss: number, run: number): KvTimelinePoint => ({ ts, hit, miss, run });

/** 三轮：三天前（轮 0）/ 75 分钟前（轮 1）/ 半小时前（轮 2）——轮 1、2 首请求 0% = 冷启动。
 *  轮 1 落 1h 档外（≥ 60 分）；轮间距 44 分（< 50 分）——不落「空闲过期」，归因才轮得到压缩 */
function fixture(now: number): KvTimelinePoint[] {
  return [
    pt(now - 3 * 86_400_000, 0, 20_000, 0),
    pt(now - 3 * 86_400_000 + MIN, 20_000, 200, 0),
    pt(now - 75 * MIN, 0, 5_000, 1),
    pt(now - 75 * MIN + MIN, 5_000, 50, 1),
    pt(now - 30 * MIN, 0, 3_000, 2),
    pt(now - 30 * MIN + MIN, 3_000, 30, 2),
  ];
}

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
});

async function mountDialog(points: KvTimelinePoint[], compactions: Array<{ endTs: number }> = []): Promise<void> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(KvTimelineDialog, { visible: true, points, compactions }) });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  await nextTick();
}

const q = (sel: string): Element | null => document.body.querySelector(sel);
const meta = () => q('.kvd-meta')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const note = () => q('.kvd-tools__note')?.textContent?.trim() ?? '';
const ariaLabel = () => q('.kvd-svg')?.getAttribute('aria-label') ?? null;
/** 折线顶点（无降采样时 = 范围内点数） */
const vertices = () => Array.from(document.body.querySelectorAll('.kvd-chart polyline.kvd-line'))
  .flatMap((p) => (p.getAttribute('points') ?? '').split(' ').filter(Boolean));
const causes = () => Array.from(document.body.querySelectorAll('.kvd-row__cause')).map((e) => e.textContent?.trim());
const legendTexts = () => Array.from(document.body.querySelectorAll('.kvd-legend span')).map((e) => e.textContent?.trim());
const runLineCount = () => document.body.querySelectorAll('.kvd-runline').length;
const segButton = (label: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ui-seg-btn'))
  .find((b) => b.textContent?.trim() === label)!;
async function pick(label: string): Promise<void> {
  segButton(label).click();
  await nextTick();
  await nextTick();
}

describe('cr-2024 · KvTimelineDialog 时间范围过滤', () => {
  it('缺省「1周」（cr-2026）：一周内的点入图、更早的滤掉；切到全部恢复全量', async () => {
    const now = Date.now();
    // 8 天前的一点落缺省档外（边界余量 1 天）；其余三点均在三天内
    await mountDialog([pt(now - 8 * 86_400_000, 0, 1_000, 0), ...fixture(now)]);
    expect(segButton('1周').getAttribute('aria-selected')).toBe('true');
    expect(meta()).toContain('3 轮 · 6 次请求');
    expect(note()).toBe(`近 1周 · 自 ${fmtClockShort(now - 3 * 86_400_000)} · 6 / 7 步`);
    expect(ariaLabel()).toBe('KV 缓存命中率走势（近 1周）');
    expect(vertices()).toHaveLength(6);
    // 窗口首点 = 轮 0 首请求，按 i===0 跳过（与全部档同）；轮 1、2 首请求是冷启动
    expect(causes()).toHaveLength(2);
    expect(q('.kvd-empty')).toBeNull();
    await pick('全部');
    expect(note()).toBe('全部 7 步');
    expect(vertices()).toHaveLength(7);
  });

  it('选「1天」：旧点滤掉——摘要 / 折线 / 说明行 / aria-label 按范围内点重算；压缩时刻经 compactions 参与归因', async () => {
    const now = Date.now();
    // 压缩收束于轮 2 首请求前 1 分钟 → 该冷启动归「压缩后首请求」（归因单一路径：弹窗自算摘要）
    await mountDialog(fixture(now), [{ endTs: now - 31 * MIN }]);
    await pick('1天');
    expect(segButton('1天').getAttribute('aria-selected')).toBe('true');
    expect(meta()).toContain('2 轮 · 4 次请求');
    expect(note()).toBe(`近 1天 · 自 ${fmtClockShort(now - 75 * MIN)} · 4 / 6 步`);
    expect(ariaLabel()).toBe('KV 缓存命中率走势（近 1天）');
    // x 域按范围内步数：切片后首点贴左边框、末点贴右边框
    const v = vertices();
    expect(v).toHaveLength(4);
    expect(v[0]).toMatch(/^0\.00,/);
    expect(v[3]).toMatch(/^600\.00,/);
    // 轮 2 首请求归压缩；轮 1 首请求是切片首点 → kvSummaryOf 按 i===0 跳过（窗口首点没有
    // 可见前驱，视同会话首请求——cr-2024 接受的语义，全部档里它仍是冷启动）
    expect(causes()).toEqual(['压缩后首请求——新前缀必然未命中']);
  });

  it('逐档收窄与切到全部：1h 只剩最后一轮；全部档恢复全量', async () => {
    const now = Date.now();
    await mountDialog(fixture(now));
    await pick('1h');
    expect(meta()).toContain('1 轮 · 2 次请求');
    expect(note()).toBe(`近 1h · 自 ${fmtClockShort(now - 30 * MIN)} · 2 / 6 步`);
    expect(vertices()).toHaveLength(2);
    expect(causes()).toEqual([]);
    await pick('全部');
    expect(meta()).toContain('3 轮 · 6 次请求');
    expect(vertices()).toHaveLength(6);
  });

  it('范围内无点：空态替换图表区（无 SVG），摘要与说明行计 0', async () => {
    const now = Date.now();
    await mountDialog([pt(now - 3 * 60 * MIN, 0, 1000, 0), pt(now - 3 * 60 * MIN + MIN, 1000, 10, 0)]);
    await pick('1h');
    expect(q('.kvd-empty')?.textContent?.trim()).toBe('该时间范围内没有请求记录');
    expect(q('.kvd-svg')).toBeNull();
    expect(note()).toBe('近 1h · 0 / 2 步');
    expect(meta()).toContain('0 轮 · 0 次请求');
    // 图例 / 冷启动清单随图表一体退位——空态下「没有冷启动」与零计数并读失实
    expect(q('.kvd-legend')).toBeNull();
    expect(q('.kvd-list')).toBeNull();
  });

  it('换档复位 hover：光标在档位切换后消失（旧样本序号指向的几何已重排）', async () => {
    await mountDialog(fixture(Date.now()));
    // jsdom 无布局：给 svg 一个 600 宽矩形，鼠标落在中点 → 命中中位样本
    const svg = q('.kvd-svg') as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 150, right: 600, bottom: 150, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 50 }));
    await nextTick();
    expect(q('.kvd-cursor')).not.toBeNull();
    await pick('1h');
    expect(q('.kvd-cursor')).toBeNull();
  });

  it('cr-2042：hover 弹层分行——标题 / 全量·命中（含率）·未命中 / 时间行；间隔不足 1 分按秒', async () => {
    const now = Date.now();
    await mountDialog([pt(now - 3 * MIN, 0, 20_000, 0), pt(now - 80_000, 19_000, 500, 0), pt(now - 60_000, 19_500, 300, 1)]);
    const svg = q('.kvd-svg') as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 150, right: 600, bottom: 150, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    // jsdom 无布局：Tooltip 锚点矩形置非零，弹层才肯定位（show → place 守卫）
    const anchor = q('.ui-tip') as HTMLElement;
    anchor.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 150, right: 600, bottom: 150, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: 600, clientY: 50 })); // 末步
    await nextTick();
    await nextTick();
    expect(q('.kvd-tip')).not.toBeNull();
    expect(q('.kvd-tip__head')?.textContent?.trim()).toBe('步 #3 · 第 2 轮');
    const cells = Array.from(document.body.querySelectorAll('.kvd-tip__rows dt, .kvd-tip__rows dd'))
      .map((e) => e.textContent?.replace(/\s+/g, ' ').trim());
    expect(cells).toEqual(['全量', '19.8K', '命中', '19.5K98.5%', '未命中', '300']);
    expect(q('.kvd-tip__rate')?.classList.contains('is-cold')).toBe(false);
    expect(q('.kvd-tip__meta')?.textContent).toContain('距上一步 20 秒');
  });

  it('轮次分界 RUN_LINE_MAX 按范围内轮数判：>80 轮不画且图例隐藏；切窄档 ≤80 轮后分界线与图例回来', async () => {
    const now = Date.now();
    // 100 轮 × 2 步，每轮隔 1 分、整体错开 30 秒——边界两侧留 ≥10 秒，不踩 1h 档沿
    const many: KvTimelinePoint[] = [];
    for (let k = 0; k < 100; k++) {
      const t0 = now - (100 - k) * MIN - 30_000;
      many.push(pt(t0, 0, 1_000, k), pt(t0 + 20_000, 990, 10, k));
    }
    await mountDialog(many);
    expect(meta()).toContain('100 轮 · 200 次请求');
    expect(runLineCount()).toBe(0);
    expect(legendTexts()).not.toContain('轮次分界');
    await pick('1h'); // 入窗 = 轮 41..99（59 轮）
    expect(meta()).toContain('59 轮 · 118 次请求');
    expect(runLineCount()).toBe(58); // 首轮贴左边框不画
    expect(legendTexts()).toContain('轮次分界');
  });
});
