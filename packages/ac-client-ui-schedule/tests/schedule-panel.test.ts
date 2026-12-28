// @vitest-environment jsdom
// ============================================================
// ac-client-ui-schedule/tests/schedule-panel.test.ts —— 日程月历面板渲染与数据面
//
// 真渲染（createApp 直 mount——项目惯例）；rpc 以 ctx 桩代（经 CLIENT_CONTEXT_KEY
// 注入——组件从 useClientContext 取 rpc）。锁定：
//   · 读面走 schedule/list；available=false → 未装配提示；读失败就地反馈；
//   · 月历：42 格 + 周标题、今天高亮、多日事项逐格 chip、人不可达 chip 琥珀左条、
//     格内溢出折 +N；
//   · 门禁效果行只画有效果的徽章（全无 = 一枚 dim 说明）；
//   · 本月事项清单 = 与所示月相交的事件（行文本 + 状态徽章 + 副行属性）；
//   · 月份导航 ‹ › / 今天。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import type { ScheduleViewItem, ScheduleView } from 'ac-schedule-core';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import SchedulePanel from '../client/SchedulePanel.vue';
import { dayKeyOf } from '../client/monthGrid.ts';

const stub = vi.hoisted(() => ({
  result: null as unknown,
  fail: false,
  log: [] as Array<{ method: string }>,
}));

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
  stub.result = null;
  stub.fail = false;
  stub.log = [];
});

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }
async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) { await new Promise<void>((r) => setTimeout(r, 10)); await tick(); }
}

function mount(ctx?: unknown): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(SchedulePanel as never) });
  if (ctx !== undefined) app.provide(CLIENT_CONTEXT_KEY, ctx as never);
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

function installRpc(): unknown {
  return {
    rpc: {
      call: async (method: string) => {
        stub.log.push({ method });
        if (method !== 'schedule/list') return {};
        if (stub.fail) throw new Error('宿主不可达');
        return stub.result;
      },
      onEvent: () => () => undefined, onOpen: () => () => undefined, onClose: () => () => undefined, onEpoch: () => () => undefined,
    },
  };
}

const now0 = new Date();
const Y = now0.getFullYear(), M = now0.getMonth();
const startOf = (d: number): number => new Date(Y, M, d).getTime();
const endOf = (d: number): number => new Date(Y, M, d + 1).getTime() - 1;
const item = (id: string, fromMs: number, untilMs: number, over: Partial<ScheduleViewItem> = {}): ScheduleViewItem =>
  ({ id, kind: 'travel', from: dayKeyOf(fromMs), until: dayKeyOf(untilMs), expectOnline: true, expectReachable: true, fromMs, untilMs, ongoing: false, kindLabel: '差旅', summary: id + ' 摘要', ...over });

/** 快照时刻锚在本月 15 日（状态判定 deterministic——与真实今天无关） */
const NOW_DAY = 15;
/** 本月 fixture：A = 5~7 日三天差旅（人不可达，已结束）；C = 15 日进行中（机器关）；B = 20 日休息（未开始） */
function viewOf(gates: ScheduleView['gates'] = { available: true, busy: true, reachable: false }): ScheduleView {
  const now = startOf(NOW_DAY);
  return {
    now,
    gates,
    events: [
      item('a', startOf(5), endOf(7), { note: '在呼市', expectReachable: false, expectOnline: false }),
      item('b', startOf(20), endOf(20), { kind: 'rest', kindLabel: '休息' }),
      item('c', startOf(NOW_DAY), endOf(NOW_DAY), { note: '今日外出', expectOnline: false, ongoing: true }),
    ],
  };
}

const cells = (root: ParentNode) => Array.from(root.querySelectorAll('.sch-cell'));
const chipTexts = (el: Element): string[] => Array.from(el.querySelectorAll('.sch-chip')).map((c) => c.textContent?.trim() ?? '');
const monthLabel = (root: ParentNode) => root.querySelector('.sch-month')?.textContent?.trim() ?? '';
const buttonNamed = (scope: ParentNode, name: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => (b.getAttribute('aria-label') ?? '') === name)!;
const buttonText = (scope: ParentNode, text: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text)!;

describe('SchedulePanel（只读月历）', () => {
  it('读 schedule/list；42 格 + 周标题；今天高亮；多日事项逐格 chip（人不可达琥珀左条）；格内溢出折 +N', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    expect(stub.log.map((l) => l.method)).toEqual(['schedule/list']);
    expect(root.querySelectorAll('.sch-wd')).toHaveLength(7);
    expect(cells(root)).toHaveLength(42);
    expect(root.querySelector('.sch-cell.is-today')?.getAttribute('title')).toBe(dayKeyOf(now0.getTime()));
    const day5 = cells(root).find((c) => c.getAttribute('title') === dayKeyOf(startOf(5)))!;
    const day7 = cells(root).find((c) => c.getAttribute('title') === dayKeyOf(startOf(7)))!;
    const day8 = cells(root).find((c) => c.getAttribute('title') === dayKeyOf(startOf(8)))!;
    expect(chipTexts(day5)).toEqual(['在呼市']); // chip = note 优先（Outlook 式主题）
    expect(day5.querySelector('.sch-chip')!.classList.contains('is-away')).toBe(true);
    expect(day5.querySelector('.sch-chip')!.getAttribute('title')).toBe('a 摘要');
    expect(chipTexts(day7)).toEqual(['在呼市']);
    expect(chipTexts(day8)).toEqual([]);
    // 15 日格：C 在；进行中 chip 带 is-ongoing（今天格另有 is-today 标记，与事项无关）
    const day15 = cells(root).find((c) => c.getAttribute('title') === dayKeyOf(startOf(NOW_DAY)))!;
    expect(chipTexts(day15)).toEqual(['今日外出']);
    expect(day15.querySelector('.sch-chip')!.classList.contains('is-ongoing')).toBe(true);
  });

  it('格内超过 2 枚 chip 折 +N', async () => {
    const v = viewOf();
    v.events.push(item('d', startOf(6), endOf(6), { kind: 'rest', kindLabel: '休息' }), item('e', startOf(6), endOf(6), { kind: 'offline', kindLabel: '离线' }));
    stub.result = { available: true, view: v };
    const root = mount(installRpc());
    await settle();
    const day6 = cells(root).find((c) => c.getAttribute('title') === dayKeyOf(startOf(6)))!;
    expect(chipTexts(day6)).toEqual(['在呼市', '休息']); // 无 note 的退回 kind 标签
    expect(day6.querySelector('.sch-more')?.textContent?.trim()).toBe('+1');
  });

  it('门禁效果行只画有效果的徽章；全无 = 一枚 dim 说明', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    const badges = Array.from(root.querySelectorAll('.sch-gates .ui-badge'));
    expect(badges.map((b) => b.textContent?.trim())).toEqual(['差旅静默中（timer busy 门关）', '人不可达（通知攒批到窗后）', '在场窗内（timer available 门开）']);
    expect(badges[0]!.classList.contains('warn')).toBe(true);
    expect(badges[2]!.classList.contains('ok')).toBe(true);
    stub.result = { available: true, view: viewOf({ available: false, busy: false, reachable: true }) };
    const root2 = mount(installRpc());
    await settle();
    const quiet = root2.querySelectorAll('.sch-gates .ui-badge');
    expect(quiet).toHaveLength(1);
    expect(quiet[0]!.classList.contains('dim')).toBe(true);
    expect(quiet[0]!.textContent).toContain('门全开');
  });

  it('本月事项清单：行文本 = note（缺省 kind 标签）+ 状态徽章（进行中 / 已结束 / 未开始）+ 副行属性；计数徽章', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    const rows = Array.from(root.querySelectorAll('.sch-row'));
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.querySelector('.sch-row-text')?.textContent?.trim())).toEqual(['在呼市', '今日外出', '休息']); // 按 fromMs 升序
    expect(rows.map((r) => r.querySelector('.sch-row-main .ui-badge')?.textContent?.trim())).toEqual(['已结束', '进行中', '未开始']);
    expect(root.querySelector('.sch-badge')?.textContent?.trim()).toBe('3');
    expect(rows[0]!.querySelector('.sch-row-sub')?.textContent).toContain('差旅 · 机器关 · 人不可达');
    expect(rows[0]!.querySelector('.sch-row-sub')?.textContent).toContain(' ~ ');
  });

  it('空月：空态指路到会话；无清单行、无计数徽章', async () => {
    stub.result = { available: true, view: { now: Date.now(), gates: { available: false, busy: false, reachable: true }, events: [] } };
    const root = mount(installRpc());
    await settle();
    expect(root.querySelector('.sch-empty')?.textContent).toContain('本月暂无日程');
    expect(root.querySelectorAll('.sch-row')).toHaveLength(0);
    expect(root.querySelector('.sch-badge')).toBeNull();
  });

  it('available=false → 未装配提示；RPC 抛错 → 就地反馈', async () => {
    stub.result = { available: false };
    const root = mount(installRpc());
    await settle();
    expect(root.querySelector('.sch-empty')?.textContent).toContain('未装 schedule 行');
    expect(root.querySelector('.sch-grid')).toBeNull();
    stub.fail = true;
    const root2 = mount(installRpc());
    await settle();
    expect(root2.querySelector('.ui-feedback, [role="status"]')?.textContent ?? '').toContain('日程读取失败');
  });

  it('月份导航：› 下月 / ‹ 回本月 / 今天回到当月', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    expect(monthLabel(root)).toBe(Y + '年' + (M + 1) + '月');
    buttonNamed(root, '下个月').click();
    await tick();
    const nextY = M === 11 ? Y + 1 : Y, nextM = (M + 1) % 12;
    expect(monthLabel(root)).toBe(nextY + '年' + (nextM + 1) + '月');
    expect(cells(root).filter((c) => !c.classList.contains('is-out'))[0]!.getAttribute('title')).toBe(dayKeyOf(new Date(nextY, nextM, 1).getTime()));
    buttonNamed(root, '上个月').click();
    await tick();
    expect(monthLabel(root)).toBe(Y + '年' + (M + 1) + '月');
    buttonNamed(root, '下个月').click();
    await tick();
    expect(monthLabel(root)).toBe(nextY + '年' + (nextM + 1) + '月');
    buttonText(root, '今天').click();
    await tick();
    expect(monthLabel(root)).toBe(Y + '年' + (M + 1) + '月');
  });
});
