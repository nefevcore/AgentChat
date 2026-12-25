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
//   · 无头像成员走 Avatar 自带回退（alert-circle 占位退役）；
//   · 上下文量度（cr-1855）：切换后按占比固定阈值分档、user 镜像行留空、范围筛选隐藏、
//     tooltip 上下文行；宿主无数据 → 量度项禁用；
//   · 列轴加群（cr-2025）：群列头在 Agent 列之后（users 群标识 + 成员数 title）+ 分隔线；
//     (成员, 群) 格按成员流账本着色（与对桶同口径）；点击群格 → 群服务 selectGroup；
//     tooltip 群格 = 两端名 + 「群」徽章 + 成员流账本行。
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

  it('上下文量度（cr-1855）：切换后按占比固定阈值分档、user 镜像行留空、范围筛选隐藏、tooltip 上下文行；切回还原', async () => {
    const root = mount(makeCtxContext());
    await tick();
    const segBtn = (label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('.page-header .ui-seg-btn')).find((b) => b.textContent?.trim() === label);
    // 默认消息量：范围筛选在场，(0,1) 甲账本 400/周 vs (1,0) 乙账本 2/周（对数档 c5 / c1）
    expect(segBtn('1周')).toBeDefined();
    expect(segBtn('上下文')!.disabled).toBe(false);
    expect(tier(cellAt(root, 0, 1))).toBe('c5');
    expect(tier(cellAt(root, 1, 0))).toBe('c1');
    segBtn('上下文')!.click();
    await tick();
    // 占比固定阈值：80% → c5、6% → c1、40% → c3（对数刻度下 6% 与 40% 不可能落在首档与中档）
    expect(tier(cellAt(root, 0, 0))).toBe('c5');
    expect(tier(cellAt(root, 0, 1))).toBe('c1');
    expect(tier(cellAt(root, 1, 0))).toBe('c3');
    // user 镜像账本：有会话可点，但无 LLM 上下文 → 无色
    const mirror = cellAt(root, 2, 0);
    expect(mirror.classList.contains('has-data')).toBe(true);
    expect(tier(mirror)).toBe('none');
    // 上下文无窗口维度 → 范围筛选不渲染
    expect(segBtn('1周')).toBeUndefined();
    // tooltip 上下文行：估算 / 上限 + 占比；镜像账本如实说明
    await enter(cellAt(root, 1, 0));
    expect(document.querySelector('.mx-tip')!.textContent).toContain('400K / 1M · 40%');
    await enter(mirror);
    expect(document.querySelector('.mx-tip')!.textContent).toContain('镜像账本，无 LLM 上下文');
    // 切回消息量：范围筛选回来、色阶还原
    segBtn('消息量')!.click();
    await tick();
    expect(segBtn('1周')).toBeDefined();
    expect(tier(cellAt(root, 0, 1))).toBe('c5');
    expect(tier(cellAt(root, 1, 0))).toBe('c1');
  });

  it('宿主无上下文数据（旧宿主 / 索引行摘除）→ 上下文量度项禁用', async () => {
    const root = mount(makeCtx()); // 夹具账本行无 contextTokens / maxContextTokens
    await tick();
    const btn = Array.from(root.querySelectorAll<HTMLButtonElement>('.page-header .ui-seg-btn')).find((b) => b.textContent?.trim() === '上下文')!;
    expect(btn.disabled).toBe(true);
  });

  it('列轴加群（cr-2025）：群列头在 Agent 列之后（users 群标识 + 成员数 title）+ 分隔线；(甲, 群) 格按成员流账本着色，(乙, 群) 格空；行轴无群', async () => {
    const root = mount(groupCtx({ deselectGroup() {}, selectGroup() {} }));
    await tick();
    // 列轴 = 甲 / 乙 / 群九；行轴仍只有甲 / 乙（群无自有账本）
    const heads = root.querySelectorAll('.col-head');
    expect(heads.length).toBe(3);
    expect(heads[0]!.getAttribute('title')).toBe('甲（a1）');
    expect(heads[2]!.getAttribute('title')).toBe('群九（群 · 2 人）');
    expect(heads[0]!.querySelector('.ui-avatar-icon')).toBeNull(); // Agent 列仍是头像（图 / 首字回退）
    // 群列头 = users 群标识（Avatar 图标回退位：svg，无首字文本）——与群 UI 的群标识同一枚图标
    expect(heads[2]!.querySelector('.ui-avatar-icon svg')).not.toBeNull();
    expect(heads[2]!.querySelector('.ui-avatar-fallback')?.textContent?.trim()).toBe('');
    expect(root.querySelectorAll('.row-head').length).toBe(2);
    // 分隔线落在末 Agent 格右缘（190 + 2×45）之后的 gap 中央（+floor(5/2)）——不落进末 Agent 格内
    expect(root.querySelector('.col-sep')?.getAttribute('style')).toContain('left: 282px');
    expect(root.querySelector('.matrix-grid')?.getAttribute('style')).toContain('repeat(3, var(--cell))');
    // 2 行 × 3 列；群格着色与对桶同口径（20/600 对数归一 → c3）；无成员流的格空且非对角
    expect(cells(root).length).toBe(6);
    expect(tier(cellAt(root, 0, 2))).toBe('c3');
    expect(cellAt(root, 0, 2).classList.contains('has-data')).toBe(true);
    expect(cellAt(root, 1, 2).classList.contains('has-data')).toBe(false);
    expect(cellAt(root, 0, 2).classList.contains('diag')).toBe(false);
    // 无群快照 → 无分隔线（轴 = 行轴）
    const plain = mount(makeCtx());
    await tick();
    expect(plain.querySelector('.col-sep')).toBeNull();
    expect(plain.querySelectorAll('.col-head').length).toBe(2);
  });

  it('点击群格 → 进群：selectGroup 以群 id 被调（清单已有该群不重拉、未载则 init）；不走 pair 视角；tooltip 群格 = 两端名 + 「群」徽章 + 成员流账本行', async () => {
    const selectGroup = vi.fn();
    const init = vi.fn();
    const groups = ref([{ group_id: 'g-9' }]);
    const root = mount(groupCtx({ deselectGroup() {}, selectGroup, init, groups }));
    await tick();
    await enter(cellAt(root, 0, 2));
    const tip = document.querySelector('.mx-tip')!;
    expect(Array.from(tip.querySelectorAll('.tip-name'), (e) => e.textContent?.trim())).toEqual(['甲', '群九']);
    expect(tip.querySelector('.ui-badge.info')?.textContent?.trim()).toBe('群');
    expect(tip.textContent).toContain('甲 在群 群九 的成员流');
    expect(tip.textContent).toContain('1周内 20 条');
    expect(tip.textContent).toContain('共 100 条');
    expect(tip.textContent).toContain('点击进入群聊');
    cellAt(root, 0, 2).click();
    expect(selectGroup).toHaveBeenCalledWith('g-9');
    expect(init).not.toHaveBeenCalled();
    expect(ui.pairs).toEqual([]);
    // 群清单未载该群 → 先 init 再选中
    groups.value = [];
    cellAt(root, 0, 2).click();
    expect(init).toHaveBeenCalledTimes(1);
    expect(selectGroup).toHaveBeenCalledTimes(2);
  });
});

/** 列轴加群夹具（cr-2025）：两成员 + 在册群 g-9「群九」（2 人）；甲在群内有成员流账本
 *  （1周内 20 条共 100 条——与 makeCtx 甲账本同值，便于对照色档），乙无；甲乙对桶照旧 */
function groupCtx(groupsSvc: unknown): unknown {
  const snapshot = ref({
    generatedAt: '2026-12-26T00:00:00Z',
    members: [{ id: 'a1', name: '甲', kind: 'agent' }, { id: 'a2', name: '乙', kind: 'agent' }],
    groups: [{ id: 'g-9', name: '群九', kind: 'group', memberCount: 2 }],
    ledgers: [
      { key: 'chat~a1~a2', owner: 'a1', peer: 'a2', messageCount: 345, lastActivity: 2, bytes: 2048, windows: { h1: 0, d1: 5, d3: 9, d7: 20, d30: 100 } },
      { key: 'group~g-9', owner: 'a1', peer: 'g-9', messageCount: 100, lastActivity: 3, bytes: 4096, windows: { h1: 0, d1: 5, d3: 9, d7: 20, d30: 100 } },
    ],
    running: [], queued: [], pending: [],
    coverage: { pairSessions: 1, runningTotal: 0 },
  });
  return {
    runs: { snapshot, loading: ref(false), loadError: ref(''), ensurePolling() {} },
    groups: groupsSvc,
    singleBoard: { deselectSingle() {} },
  };
}

/** 三成员（甲 a1 / 乙 a2 / 用户 user）+ 上下文热力字段：甲自会话 800K/1M = 80%、甲账本 60K/1M = 6%、
 *  乙账本 400K/1M = 40%、user 镜像账本无分母（留空）；消息量 400/周 vs 2/周（对数档 c5 vs c1） */
function makeCtxContext(): unknown {
  const w = { h1: 0, d1: 5, d3: 9, d7: 400, d30: 450 };
  const snapshot = ref({
    generatedAt: '2026-12-18T00:00:00Z',
    members: [{ id: 'a1', name: '甲', kind: 'agent' }, { id: 'a2', name: '乙', kind: 'agent' }, { id: 'user', name: '用户', kind: 'agent' }],
    ledgers: [
      { key: 'chat~a1~a1', owner: 'a1', peer: 'a1', messageCount: 7, lastActivity: 1, bytes: 1024, windows: { h1: 0, d1: 7, d3: 7, d7: 7, d30: 7 }, contextTokens: 800_000, maxContextTokens: 1_000_000 },
      { key: 'chat~a1~a2', owner: 'a1', peer: 'a2', messageCount: 500, lastActivity: 2, bytes: 2048, windows: w, contextTokens: 60_000, maxContextTokens: 1_000_000 },

      { key: 'chat~a1~a2', owner: 'a2', peer: 'a1', messageCount: 40, lastActivity: 2, bytes: 512, windows: { h1: 0, d1: 0, d3: 1, d7: 2, d30: 40 }, contextTokens: 400_000, maxContextTokens: 1_000_000 },
      { key: 'chat~a1~user', owner: 'user', peer: 'a1', messageCount: 55, lastActivity: 3, bytes: 4096, windows: { h1: 0, d1: 0, d3: 0, d7: 55, d30: 55 } },
    ],
    running: [], queued: [], pending: [],
    coverage: { pairSessions: 3, runningTotal: 0 },
  });
  return {
    runs: { snapshot, loading: ref(false), loadError: ref(''), ensurePolling() {} },
    groups: { deselectGroup() {} },
    singleBoard: { deselectSingle() {} },
  };
}
