// @vitest-environment jsdom
// ============================================================
// ac-client-ui-runview/tests/matrix-view.test.ts —— 矩阵快照主区视图
// （RunTracking）渲染验收（cr-1852 归一）
//
// 真渲染（createApp 直 mount——项目惯例）；跨包 store 取用口以模块桩代
// （uiStore / chatStore / rosterCore），runs 域投影经 CLIENT_CONTEXT_KEY
// 注入 ctx 桩。锁定：
//   · 标题「矩阵快照」（不再与右栏面板「运行跟踪」同名）；覆盖面分析折叠段退役；
//   · 图例住头部（五档色带 少 → 多）——矩阵高出视口时仍可见；
//   · 双账本有向落格（cr-1854）：格子无 mirror 类，(0,1) 与 (1,0) 各取行端点账本——
//     两档不同色、同可点、同归一会话对；
//   · tooltip 自会话头 = 单名 + 「自会话」徽章；有向格头 = 两端点 + 「账本」视角行；
//   · 无头像成员走 Avatar 自带回退（alert-circle 占位退役）。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import RunTracking from '../client/RunTracking.vue';

const ui = await vi.hoisted(async () => {
  const { reactive } = await import('vue');
  return reactive({ pairs: [] as Array<[string, string]>, openPairView(a: string, b: string) { ui.pairs.push([a, b]); }, exitOverlays() {} });
});
vi.mock('ac-client-ui-layout/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useUiStore: () => ui,
}));
vi.mock('ac-client-ui-conversation/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useChatStore: () => ({ loadHistory() {}, subscribeAgent() {} }),
  traceSwitch: () => {},
  VIEWER_ID: ref('user'),
}));
vi.mock('ac-client-ui-agents/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRosterCore: () => ({
    activeAgentId: ref(''),
    agents: ref([]),
    requestAgents() {},
    // 仅 a1 有头像——a2 走 Avatar 首字回退
    getAgentAvatar: (id: string) => (id === 'a1' ? 'data:a1.png' : null),
  }),
}));

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
  ui.pairs.length = 0;
});

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }

/** 两成员（甲 a1 有头像 / 乙 a2 无头像）+ 账本行（甲自会话 7 条；甲乙会话两端账本：
 *  甲账本 1周内 20 条共 345 条 / 乙账本 1周内 2 条共 40 条——双账本不对称） */
function makeCtx(): unknown {
  const snapshot = ref({
    generatedAt: '2026-12-18T00:00:00Z',
    members: [{ id: 'a1', name: '甲', kind: 'agent' }, { id: 'a2', name: '乙', kind: 'agent' }],
    ledgers: [
      { key: 'chat~a1~a1', owner: 'a1', peer: 'a1', messageCount: 7, lastActivity: 1, bytes: 1024, windows: { h1: 0, d1: 7, d3: 7, d7: 7, d30: 7 } },
      { key: 'chat~a1~a2', owner: 'a1', peer: 'a2', messageCount: 345, lastActivity: 2, bytes: 2048, windows: { h1: 0, d1: 5, d3: 9, d7: 20, d30: 100 } },
      { key: 'chat~a1~a2', owner: 'a2', peer: 'a1', messageCount: 40, lastActivity: 2, bytes: 512, windows: { h1: 0, d1: 0, d3: 1, d7: 2, d30: 40 } },
    ],
    running: [], queued: [], pending: [],
    coverage: { pairSessions: 2, runningTotal: 0 },
  });
  return {
    runs: { snapshot, loading: ref(false), loadError: ref(''), ensurePolling() {} },
    groups: { deselectGroup() {} },
    singleBoard: { deselectSingle() {} },
  };
}

function mount(ctx: unknown): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(RunTracking as never) });
  app.provide(CLIENT_CONTEXT_KEY, ctx as never);
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

const cells = (root: HTMLElement): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.matrix-grid .cell'));
/** 行 i 列 j（axis 序：a1, a2） */
function cellAt(root: HTMLElement, i: number, j: number): HTMLElement {
  const n = root.querySelectorAll('.col-head').length;
  return cells(root)[i * n + j];
}
const tier = (el: Element): string => (['c1', 'c2', 'c3', 'c4', 'c5'].find((c) => el.classList.contains(c)) ?? 'none');
async function enter(el: Element): Promise<void> {
  el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 200, clientY: 200 }));
  await tick();
}

describe('矩阵快照主区视图', () => {
  it('标题「矩阵快照」；图例住头部（五档色带）；覆盖面分析段退役', async () => {
    const root = mount(makeCtx());
    await tick();
    expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('矩阵快照');
    const legend = root.querySelector('.page-header .legend');
    expect(legend).not.toBeNull();
    expect(legend!.querySelectorAll('.swatch').length).toBe(5);
    expect(['c1', 'c2', 'c3', 'c4', 'c5'].every((c, k) => legend!.querySelectorAll('.swatch')[k].classList.contains(c))).toBe(true);
    expect(legend!.textContent).toContain('少');
    expect(legend!.textContent).toContain('多');
    expect(root.querySelector('.coverage-toggle')).toBeNull();
    expect(root.textContent).not.toContain('覆盖面分析');
    // 矩阵下方不再挂图例（唯一一份在头部）
    expect(root.querySelectorAll('.legend').length).toBe(1);
  });

  it('双账本有向落格（cr-1854）：格子无 mirror 类，(0,1) 与 (1,0) 各取行端点账本——甲账本 20 条/周 vs 乙账本 2 条/周 不同档，两格同可点、同归一会话对', async () => {
    const root = mount(makeCtx());
    await tick();
    const all = cells(root);
    expect(all.length).toBe(4); // 2×2 全格
    expect(all.some((c) => c.classList.contains('mirror') || c.classList.contains('mirror-data'))).toBe(false);
    const up = cellAt(root, 0, 1);
    const down = cellAt(root, 1, 0);
    expect(tier(up)).toBe('c3'); // 20/600 对数归一 0.48
    expect(tier(down)).toBe('c1'); // 2/600 对数归一 0.17
    expect(up.classList.contains('has-data')).toBe(true);
    expect(down.classList.contains('has-data')).toBe(true);
    expect(cellAt(root, 0, 0).classList.contains('diag')).toBe(true);
    up.click(); down.click();
    expect(ui.pairs).toEqual([['a1', 'a2'], ['a2', 'a1']]);
  });

  it('tooltip：自会话头 = 单名 + 「自会话」徽章；有向格头 = 两端点名 + 「账本」视角行', async () => {

    const root = mount(makeCtx());
    await tick();
    await enter(cellAt(root, 0, 0));
    const tip = document.querySelector('.mx-tip');
    expect(tip).not.toBeNull();
    const names = Array.from(tip!.querySelectorAll('.tip-name'), (e) => e.textContent?.trim());
    expect(names).toEqual(['甲']);
    expect(tip!.querySelector('.ui-badge.dim')?.textContent?.trim()).toBe('自会话');
    expect(tip!.textContent).toContain('共 7 条');
    // 十字：hover 格与同行/同列格带 hl，其余置灰态由 cross-active 类承担
    expect(root.querySelector('.matrix-grid')?.classList.contains('cross-active')).toBe(true);
    expect(cellAt(root, 0, 1).classList.contains('hl')).toBe(true);
    expect(cellAt(root, 1, 1).classList.contains('hl')).toBe(false);

    await enter(cellAt(root, 1, 0));
    const tip2 = document.querySelector('.mx-tip');
    expect(Array.from(tip2!.querySelectorAll('.tip-name'), (e) => e.textContent?.trim())).toEqual(['乙', '甲']);
    expect(tip2!.querySelector('.ui-badge')).toBeNull();
    // (1,0) 取行端点乙的账本（不是甲账本的 20 条 / 345 条）
    expect(tip2!.textContent).toContain('乙 的账本');
    expect(tip2!.textContent).toContain('1周内 2 条');
    expect(tip2!.textContent).toContain('共 40 条');
  });

  it('无头像成员走 Avatar 首字回退（alert-circle 占位退役）', async () => {
    const root = mount(makeCtx());
    await tick();
    expect(root.querySelector('.head-ic')).toBeNull();
    const fallbacks = Array.from(root.querySelectorAll('.row-head .ui-avatar-fallback'), (e) => e.textContent?.trim());
    expect(fallbacks).toEqual(['乙']);
  });
});
