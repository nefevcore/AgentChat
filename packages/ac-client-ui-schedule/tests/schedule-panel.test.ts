// @vitest-environment jsdom
// ============================================================
// ac-client-ui-schedule/tests/schedule-panel.test.ts —— 日程面板（月历 + 日视图）渲染与数据面
//
// 真渲染（createApp 直 mount——项目惯例）；rpc 以 ctx 桩代（经 CLIENT_CONTEXT_KEY
// 注入——组件从 useClientContext 取 rpc）。锁定：
//   · 读面走 schedule/list；available=false → 未装配提示；读失败就地反馈；
//   · 月历：42 格 + 周标题、今天高亮、每格黄历标签、有事项的格画标识点（人不可达
//     = is-away、进行中 = is-ongoing）、格内不画事项文本、超 3 枚折 +N；
//   · 门禁效果行只画有效果的徽章（全无 = 一枚 dim 说明）；
//   · 本月事项清单 = 与所示月相交的事件（行文本 + 状态徽章 + 副行属性），行可点
//     下钻到事项起始日；
//   · 只有有事项的格是按钮（可下钻），空格是静态 div（点击不导航）；
//   · 下钻：点有事项的日格 → 日视图（日标题 / 黄历副行 / 全天段 / 时间轴块按时间落位 /
//     当日事项）；‹ › 切前后日；返回月视图落在该日所在月；日视图「今天」跳今天；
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
const at = (d: number, h: number): number => new Date(Y, M, d, h).getTime();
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
const cellOf = (root: ParentNode, key: string) => cells(root).find((c) => c.getAttribute('title')?.startsWith(key))!;
const dots = (el: Element) => Array.from(el.querySelectorAll('.sch-dot'));
const monthLabel = (root: ParentNode) => root.querySelector('.sch-month')?.textContent?.trim() ?? '';
const dayTitle = (root: ParentNode) => root.querySelector('.sch-day-title')?.textContent?.trim() ?? '';
const buttonNamed = (scope: ParentNode, name: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => (b.getAttribute('aria-label') ?? '') === name)!;
const buttonText = (scope: ParentNode, text: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text)!;

/** 本月 D 日的格标题前缀（cellTitle = 日键 · …） */
const keyOf = (d: number): string => dayKeyOf(startOf(d));
const monthName = (y: number, m: number): string => y + '年' + (m + 1) + '月';

describe('SchedulePanel（月历）', () => {
  it('读 schedule/list；42 格 + 周标题；今天高亮；每格黄历标签；有事项的格画标识点（人不可达 is-away / 进行中 is-ongoing）；格内不画事项文本', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    expect(stub.log.map((l) => l.method)).toEqual(['schedule/list']);
    expect(root.querySelectorAll('.sch-wd')).toHaveLength(7);
    expect(cells(root)).toHaveLength(42);
    expect(root.querySelector('.sch-cell.is-today')?.getAttribute('title')?.startsWith(dayKeyOf(now0.getTime()))).toBe(true);
    const lunars = Array.from(root.querySelectorAll('.sch-cell .sch-lunar'));
    expect(lunars).toHaveLength(42);
    expect(lunars.every((l) => (l.textContent ?? '').length > 0)).toBe(true);
    expect(root.querySelector('.sch-chip')).toBeNull(); // 文本 chip 已退役：全文在 title / 清单 / 日视图
    const day5 = cellOf(root, keyOf(5));
    expect(dots(day5)).toHaveLength(1);
    expect(dots(day5)[0]!.classList.contains('is-away')).toBe(true);
    expect(day5.getAttribute('title')).toContain('a 摘要');
    expect(dots(cellOf(root, keyOf(7)))).toHaveLength(1);
    expect(dots(cellOf(root, keyOf(8)))).toHaveLength(0);
    // 只有有事项的格是按钮（5/6/7/15/20 = 5 枚）；空格是静态 div（无 hover / 不可聚焦），点击不下钻
    expect(root.querySelectorAll('button.sch-cell-btn')).toHaveLength(5);
    expect(root.querySelectorAll('.sch-cell-btn.is-static')).toHaveLength(37);
    const empty = cellOf(root, keyOf(8)).querySelector<HTMLElement>('.sch-cell-btn')!;
    expect(empty.tagName).toBe('DIV');
    empty.click();
    await tick();
    expect(root.querySelector('.sch-grid')).not.toBeNull();
    expect(day5.textContent).not.toContain('在呼市');
    const day15 = cellOf(root, keyOf(NOW_DAY));
    expect(dots(day15)[0]!.classList.contains('is-ongoing')).toBe(true);
    const day20 = cellOf(root, keyOf(20));
    expect(dots(day20)[0]!.className).toBe('sch-dot'); // 既不 away 也不 ongoing = 主色点
  });

  it('格内超过 3 枚标识点折 +N', async () => {
    const v = viewOf();
    v.events.push(
      item('d', startOf(6), endOf(6), { kind: 'rest', kindLabel: '休息' }),
      item('e', startOf(6), endOf(6), { kind: 'offline', kindLabel: '离线' }),
      item('f', at(6, 9), at(6, 11), { note: '晨会' }),
    );
    stub.result = { available: true, view: v };
    const root = mount(installRpc());
    await settle();
    const day6 = cellOf(root, keyOf(6));
    expect(dots(day6)).toHaveLength(3);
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

  it('本月事项清单：行文本 = note（缺省 kind 标签）+ 状态徽章（进行中 / 已结束 / 未开始）+ 副行属性；计数徽章；行是按钮', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    const rows = Array.from(root.querySelectorAll<HTMLButtonElement>('button.sch-row'));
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
    expect(root.querySelector('.sch-dot')).toBeNull();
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
    expect(monthLabel(root)).toBe(monthName(Y, M));
    buttonNamed(root, '下个月').click();
    await tick();
    const nextY = M === 11 ? Y + 1 : Y, nextM = (M + 1) % 12;
    expect(monthLabel(root)).toBe(monthName(nextY, nextM));
    expect(cells(root).filter((c) => !c.classList.contains('is-out'))[0]!.getAttribute('title')?.startsWith(dayKeyOf(new Date(nextY, nextM, 1).getTime()))).toBe(true);
    buttonNamed(root, '上个月').click();
    await tick();
    expect(monthLabel(root)).toBe(monthName(Y, M));
    buttonNamed(root, '下个月').click();
    await tick();
    expect(monthLabel(root)).toBe(monthName(nextY, nextM));
    buttonText(root, '今天').click();
    await tick();
    expect(monthLabel(root)).toBe(monthName(Y, M));
  });
});

describe('SchedulePanel（日视图下钻）', () => {
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function withTimed(): ScheduleView {
    const v = viewOf();
    v.events.push(item('f', at(5, 9), at(5, 11), { note: '晨会' }));
    return v;
  }

  it('点日格 → 日视图：日标题 / 黄历副行 / 全天段 / 时间轴块按时间落位 / 当日事项；‹ › 切前后日；返回月视图落在该日所在月', async () => {
    stub.result = { available: true, view: withTimed() };
    const root = mount(installRpc());
    await settle();
    cellOf(root, keyOf(5)).querySelector<HTMLButtonElement>('.sch-cell-btn')!.click();
    await tick();
    expect(root.querySelector('.sch-grid')).toBeNull();
    const weekday = WD[new Date(Y, M, 5).getDay()];
    expect(dayTitle(root)).toBe((M + 1) + '月5日' + weekday);
    const sub = root.querySelector('.sch-day-sub')?.textContent ?? '';
    expect(sub).toContain(monthName(Y, M));
    expect(sub).toMatch(/年（[^）]+）/); // 干支年（生肖）
    // 全天段：A（5~7 三天差旅，人不可达 → 琥珀左条）在当日覆盖整日
    const allday = root.querySelectorAll('.sch-allday .sch-block');
    expect(allday).toHaveLength(1);
    expect(allday[0]!.textContent?.trim()).toBe('在呼市');
    expect(allday[0]!.classList.contains('is-away')).toBe(true);
    // 时间轴：F 09:00–11:00 → top 37.5%，时间文案 09:00–11:00；此刻线不在（非今天）
    const timed = root.querySelector<HTMLDivElement>('.sch-tl-body .sch-block')!;
    expect(timed.style.top).toBe('37.5%');
    expect(timed.textContent).toContain('晨会');
    expect(timed.querySelector('.sch-block-time')?.textContent).toBe('09:00–11:00');
    expect(root.querySelector('.sch-now')).toBeNull();
    expect(root.querySelectorAll('.sch-tl-hour')).toHaveLength(24);
    // 当日事项清单 = A + F（计数 2）
    expect(root.querySelector('.sch-badge')?.textContent?.trim()).toBe('2');
    expect(Array.from(root.querySelectorAll('.sch-row .sch-row-text')).map((e) => e.textContent?.trim())).toEqual(['在呼市', '晨会']);
    // ‹ 前一天 → 4 日无事项；› 后一天 → 回 5 日
    buttonNamed(root, '前一天').click();
    await tick();
    expect(dayTitle(root)).toBe((M + 1) + '月4日' + WD[new Date(Y, M, 4).getDay()]);
    expect(root.querySelector('.sch-empty')?.textContent).toContain('当日暂无日程');
    expect(root.querySelectorAll('.sch-tl-body .sch-block')).toHaveLength(0);
    buttonNamed(root, '后一天').click();
    await tick();
    expect(dayTitle(root)).toBe((M + 1) + '月5日' + weekday);
    // 返回月视图：月份不动
    buttonNamed(root, '返回月视图').click();
    await tick();
    expect(root.querySelector('.sch-grid')).not.toBeNull();
    expect(monthLabel(root)).toBe(monthName(Y, M));
  });

  it('补位日（相邻月）有事项才可下钻，返回 → 月视图落到该日所在月；日视图「今天」跳到今天并画此刻线', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    const out = root.querySelector('.sch-cell.is-out');
    if (out !== null) {
      const key = out.getAttribute('title')!.slice(0, 10);
      const y = Number(key.slice(0, 4)), m = Number(key.slice(5, 7)) - 1, d = Number(key.slice(8, 10));
      // 补位日原本无事项 = 静态；给它加一条再刷新 → 变按钮可下钻
      expect(cellOf(root, key).querySelector('.sch-cell-btn')!.tagName).toBe('DIV');
      const v = viewOf();
      v.events.push(item('out', new Date(y, m, d).getTime(), new Date(y, m, d + 1).getTime() - 1, { note: '邻月事' }));
      stub.result = { available: true, view: v };
      buttonNamed(root, '刷新').click();
      await settle();
      cellOf(root, key).querySelector<HTMLButtonElement>('.sch-cell-btn')!.click();
      await tick();
      expect(dayTitle(root)).toBe((m + 1) + '月' + d + '日' + WD[new Date(y, m, d).getDay()]);
      buttonNamed(root, '返回月视图').click();
      await tick();
      expect(monthLabel(root)).toBe(monthName(y, m));
      buttonText(root, '今天').click();
      await tick();
      expect(monthLabel(root)).toBe(monthName(Y, M));
    }
    // 从有事项的日进日视图，走开一天再按「今天」→ 回到今天并画此刻线
    cellOf(root, keyOf(5)).querySelector<HTMLButtonElement>('.sch-cell-btn')!.click();
    await tick();
    buttonNamed(root, '前一天').click();
    await tick();
    buttonNamed(root, '前一天').click();
    await tick();
    buttonText(root, '今天').click();
    await tick();
    expect(dayTitle(root)).toBe((now0.getMonth() + 1) + '月' + now0.getDate() + '日' + WD[now0.getDay()]);
    expect(root.querySelector('.sch-now')).not.toBeNull(); // 今天画此刻线
  });

  it('月清单行点击 → 下钻到该事项起始日', async () => {
    stub.result = { available: true, view: viewOf() };
    const root = mount(installRpc());
    await settle();
    const rows = Array.from(root.querySelectorAll<HTMLButtonElement>('button.sch-row'));
    rows[0]!.click(); // A 起于 5 日
    await tick();
    expect(dayTitle(root)).toBe((M + 1) + '月5日' + WD[new Date(Y, M, 5).getDay()]);
  });

  it('日视图时间轴：延续到次日的窗标 24:00；从日前开始的窗标 00:00；重叠窗分泳道', async () => {
    const v = viewOf();
    v.events.push(item('g', at(5, 22), at(7, 3), { note: '夜车' }), item('h', at(5, 22), at(5, 23), { note: '晚归' }));
    stub.result = { available: true, view: v };
    const root = mount(installRpc());
    await settle();
    cellOf(root, keyOf(5)).querySelector<HTMLButtonElement>('.sch-cell-btn')!.click();
    await tick();
    const blocks = Array.from(root.querySelectorAll<HTMLDivElement>('.sch-tl-body .sch-block'));
    expect(blocks.map((b) => b.querySelector('.sch-block-text')?.textContent?.trim())).toEqual(['夜车', '晚归']);
    expect(blocks.map((b) => b.querySelector('.sch-block-time')?.textContent?.trim())).toEqual(['22:00–24:00', '22:00–23:00']);
    // 重叠 → 2 泳道：各占 50%，左 2px / 52px
    expect(blocks[0]!.style.width).toBe('calc(50% - 4px)');
    expect(blocks[0]!.style.left).toBe('calc(0% + 2px)');
    expect(blocks[1]!.style.left).toBe('calc(50% + 2px)');
    // 7 日：夜车 00:00–03:00（从日前开始的窗裁到日初）
    buttonNamed(root, '后一天').click();
    await tick();
    buttonNamed(root, '后一天').click();
    await tick();
    const day7 = Array.from(root.querySelectorAll<HTMLDivElement>('.sch-tl-body .sch-block'));
    expect(day7.map((b) => b.querySelector('.sch-block-time')?.textContent?.trim())).toEqual(['00:00–03:00']);
  });
});
