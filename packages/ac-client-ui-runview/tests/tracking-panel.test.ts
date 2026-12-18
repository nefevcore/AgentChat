// @vitest-environment jsdom
// ============================================================
// ac-client-ui-runview/tests/tracking-panel.test.ts —— 运行跟踪面板
// （RunTrackingPanel）渲染验收（cr-1849 aux 选区归一）
//
// 真渲染（createApp 直 mount——项目惯例）；四个跨包 store 取用口以模块桩
// 代（本包不依赖 pinia：uiStore / chatStore / themeStore / rosterCore），
// 四个域投影（runs / jobBoard / subagentBoard / singleBoard）经
// CLIENT_CONTEXT_KEY 注入 ctx 桩。锁定：
//   · 矩阵快照入口在标题栏（IconAction，打开态 on），树内不再有矩阵叶行；
//   · 节点出现规则：运行中常驻（空态行）；排队中 / 等人中 / 后台任务 /
//     子Agent 零条整节点隐藏，有条目即出现；
//   · 终态历史首批 5 条，「展开更多（N）」追加一页、出现「收起」、收起回首批；
//   · 子Agent 按 kind 分组：两类并存画组名，单类不画；运行中行带 stop；
//   · 节点徽章 = 运行中数（不是条目总数）。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import RunTrackingPanel from '../client/RunTrackingPanel.vue';

const ui = await vi.hoisted(async () => {
  const { reactive } = await import('vue');
  // 字段保持 boolean 形（与真 pinia store 同形——模板直接读 ui.trackingViewVisible；
  // ref 对象放在普通对象属性位不会被模板解包，class 恒 truthy）；reactive 使字段
  // 变化对模板响应
  return reactive({
    trackingViewVisible: false,
    opened: 0,
    closed: 0,
    openTrackingView() { ui.opened++; ui.trackingViewVisible = true; },
    closeTrackingView() { ui.closed++; ui.trackingViewVisible = false; },
    exitOverlays() {},
    openPairView() {},
    openSubagentView() {},
  });
});
vi.mock('ac-client-ui-layout/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useUiStore: () => ui,
}));
vi.mock('ac-client-ui-conversation/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useChatStore: () => ({ loadHistory() {}, subscribeAgent() {}, turnInProgress: ref(false) }),
  traceSwitch: () => {},
}));
vi.mock('ac-client-ui-theme/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useThemeStore: () => ({ theme: 'light' }),
}));
vi.mock('ac-client-ui-agents/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRosterCore: () => ({
    activeAgentId: ref(''),
    agents: ref([]),
    requestAgents() {},
    getAgentName: (id: string) => `名-${id}`,
    getAgentAvatar: () => null,
  }),
}));

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
  ui.trackingViewVisible = false; ui.opened = 0; ui.closed = 0;
});

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }
async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) { await new Promise<void>((r) => setTimeout(r, 10)); await tick(); }
}

type Board = Record<string, unknown>;
/** 域投影桩：runs（now 秒针 + 快照）/ jobBoard / subagentBoard / singleBoard */
function makeCtx(opts: { running?: unknown[]; queued?: unknown[]; pending?: unknown[]; jobs?: unknown[]; subs?: unknown[]; loaded?: boolean } = {}): unknown {
  const snapshot = ref({
    generatedAt: '2026-12-18T00:00:00Z',
    members: [{ id: 'a1', name: '甲' }],
    running: opts.running ?? [],
    queued: opts.queued ?? [],
    pending: opts.pending ?? [],
    coverage: { pairSessions: 2, runningTotal: (opts.running ?? []).length },
  });
  const jobs = ref(opts.jobs ?? []);
  const subs = ref(opts.subs ?? []);
  const singles = ref<unknown[]>([]);
  const loaded = ref(opts.loaded ?? true);
  return {
    runs: { snapshot, now: ref(Date.now()), loadError: ref(''), ensurePolling() {} },
    jobBoard: { jobs, killing: ref(new Set<string>()), ensureStarted() {}, kill: async () => {} },
    subagentBoard: { subs, stopping: ref(new Set<string>()), ensureStarted() {}, stop: async () => {} },
    singleBoard: { singles, loaded, refresh: async () => {}, selectSingle() {}, deselectSingle() {} },
    groups: { groups: ref([]), init: async () => {}, selectGroup() {}, deselectGroup() {} },
    rpc: { call: async () => ({}) },
  };
}

function mount(ctx: unknown): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(RunTrackingPanel as never) });
  app.provide(CLIENT_CONTEXT_KEY, ctx as never);
  app.provide('pushMainIfNarrow', () => {});
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

const nodeNames = (root: HTMLElement): string[] =>
  Array.from(root.querySelectorAll('.tree-node .node-name'), (e) => e.textContent?.trim() ?? '');
const leafTexts = (root: HTMLElement, sel: string): string[] =>
  Array.from(root.querySelectorAll(sel), (e) => e.textContent?.replace(/\s+/g, ' ').trim() ?? '');

function job(id: string, status: string): unknown {
  return { id, kind: 'bash', label: `任务${id}`, status, startedAt: Date.now() - 1000, finishedAt: status === 'running' ? undefined : Date.now(), meta: {} };
}
function sub(id: string, kind: 'child' | 'task', displayStatus: string): unknown {
  return { subId: id, kind, name: `子${id}`, parentId: 'a1', task: 't', displayStatus, runs: 1, createdAt: 1, updatedAt: Number(id), deleted: false };
}

describe('cr-1849 · 运行跟踪面板渲染', () => {
  it('矩阵快照入口在标题栏：IconAction + 打开态 on；树内无矩阵叶行', async () => {
    const root = mount(makeCtx());
    await settle();
    const toolbar = root.querySelector('.panel-toolbar');
    expect(toolbar?.textContent?.trim()).toContain('运行跟踪');
    const action = toolbar?.querySelector<HTMLButtonElement>('.ui-icon-action');
    expect(action).toBeTruthy();
    expect(action?.getAttribute('aria-label')).toBe('矩阵快照');
    expect(root.querySelector('.overview-leaf')).toBeNull();
    expect(action?.classList.contains('on')).toBe(false);
    action!.click();
    await tick();
    expect(ui.opened).toBe(1);
    expect(action?.classList.contains('on')).toBe(true);
    action!.click();
    await tick();
    expect(ui.closed).toBe(1);
  });

  it('节点出现规则：全空只渲染「运行中」+ 空态行；条目出现即节点出现', async () => {
    const root = mount(makeCtx());
    await settle();
    expect(nodeNames(root)).toEqual(['运行中']);
    expect(leafTexts(root, '.node-children .dim-leaf')).toContain('没有正在运行的会话');

    const running = [{ convKey: 'single~s1', kind: 'single', agentId: 'a1', startedAt: Date.now() - 5000 }];
    const queued = [{ convKey: 'single~s2', kind: 'single', agentId: 'a1', since: Date.now(), count: 2 }];
    const pending = [{ convKey: 'single~s3', kind: 'single', agentId: 'a1', since: Date.now(), count: 1, kinds: ['ask'] }];
    const root2 = mount(makeCtx({ running, queued, pending, jobs: [job('j1', 'completed')], subs: [sub('1', 'child', 'done')] }));
    await settle();
    expect(nodeNames(root2)).toEqual(['运行中', '排队中', '等人中', '后台任务', '子Agent 调用']);
    const badges = Array.from(root2.querySelectorAll('.tree-node .node-badge'), (e) => e.textContent?.trim());
    expect(badges).toEqual(['1', '1', '1']); // 运行中 / 排队 / 等人 各 1；任务与子Agent 无运行中 → 无徽章
    expect(root2.querySelector('.node-children .dim-leaf')).toBeNull();
  });

  it('终态历史首批 5 条；展开更多追加一页并出现收起；收起回首批（任务 / 子Agent 两区同款）', async () => {
    const jobs = Array.from({ length: 12 }, (_, i) => job(`j${i}`, i === 0 ? 'running' : 'completed'));
    const subs = Array.from({ length: 9 }, (_, i) => sub(String(i + 1), 'child', 'done'));
    const root = mount(makeCtx({ jobs, subs }));
    await settle();
    const jobRows = () => leafTexts(root, '.node-children .tree-leaf .leaf-name');
    expect(jobRows().length).toBe(1 + 5 + 5); // 1 运行中 + 任务首批 5 + 子Agent 首批 5
    const expand = Array.from(root.querySelectorAll<HTMLButtonElement>('.ui-expand-more'));
    expect(expand.length).toBe(2);
    expect(expand[0]!.textContent).toContain('展开更多（6）'); // 11 终态 - 5
    expect(expand[1]!.textContent).toContain('展开更多（4）'); // 9 - 5
    expand[0]!.click();
    await tick();
    expect(jobRows().length).toBe(1 + 10 + 5);
    expect(root.querySelector('.ui-expand-collapse')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('.ui-expand-collapse')!.click();
    await tick();
    expect(jobRows().length).toBe(1 + 5 + 5);
    expect(root.querySelector('.ui-expand-collapse')).toBeNull();
    // cr-1850：展开钮形态归 kit（.ui-expand-more），面板本地只留容器几何——
    // 钮自身不得再自建 color / background 规则（防双份实现再漂移）
    const src = readFileSync(join(here, '..', 'client', 'RunTrackingPanel.vue'), 'utf-8');
    expect(src).not.toMatch(/\.(expand-more|expand-collapse|expand-more-dots)\s*\{/);
    expect(src).toContain('class="ui-expand-more"');
  });

  it('子Agent 分组：两类并存画组名；运行中行带 stop；单类不画组名', async () => {
    const subs = [sub('1', 'child', 'running'), sub('2', 'task', 'idle'), sub('3', 'child', 'done')];
    const root = mount(makeCtx({ subs }));
    await settle();
    expect(leafTexts(root, '.group-label')).toEqual(['子 Agent', '任务会话']);
    expect(root.querySelectorAll('.node-children .tree-leaf .leaf-stop').length).toBe(1);
    expect(leafTexts(root, '.leaf-status')).toContain('空闲');
    expect(root.querySelector('.tree-node .node-badge')?.textContent?.trim()).toBe('1');

    const root2 = mount(makeCtx({ subs: [sub('1', 'child', 'done'), sub('2', 'child', 'error')] }));
    await settle();
    expect(root2.querySelector('.group-label')).toBeNull();
    // updatedAt 降序：子 2（异常，updatedAt=2）在子 1（完成）之前
    expect(leafTexts(root2, '.leaf-status')).toEqual(['异常', '完成']);
  });
});
