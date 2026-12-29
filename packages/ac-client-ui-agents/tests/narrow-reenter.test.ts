// @vitest-environment jsdom
// ============================================================
// ac-client-ui-agents/tests/narrow-reenter.test.ts —— 窄屏 Agent 列表点「已选中」项的幂等重进（cr-2199）
//
// 回归锁：roster.selectAgent 是 toggle；返回键只关 push 页不清选中，再点同一
// Agent 若走 toggle 会反选成空 → push 出无上下文空白页（用户报告：进会话 →
// 手势返回 → 再进空白）。窄屏：同值点击不反选、照常 push；桌面：toggle 保留。
// 项目惯例 createApp 直 mount（@vue/test-utils 不可用）；布局 / 会话 / 主题
// store 以模块桩代——本包不依赖 pinia。
// ============================================================
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { resetClientRuntime } from 'ac-client-runtime';
import AgentList from '../client/AgentList.vue';
import { useRosterCore } from '../client/rosterAccess.ts';

/** 布局 store 桩：窄屏 / push 态 / 覆盖层三面——用例直写字段模拟返回键与形态 */
const ui = vi.hoisted(() => ({
  narrow: false, mobileMainOpen: false, trackingViewVisible: false, pairView: null as null | { a: string; b: string },
  exitOverlays: () => { ui.trackingViewVisible = false; ui.pairView = null; },
  closeMobileMain: () => { ui.mobileMainOpen = false; },
}));
vi.mock('ac-client-ui-layout/client/api', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useUiStore: () => ui }));
vi.mock('ac-client-ui-conversation/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useChatStore: () => ({ subscribeAgent: () => {} }),
  useFeedStore: () => ({ getDialog: () => undefined }),
  traceSwitch: () => {},
  directDialog: (id: string) => 'direct~' + id,
}));
vi.mock('ac-client-ui-theme/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useThemeStore: () => ({ theme: 'light' }),
}));

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); resetClientRuntime(); });

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }

let pushed = 0;
function mountList(): HTMLElement {
  pushed = 0;
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(AgentList as never, { groups: [], activeGroupId: '', refreshGroups: async () => {} } as never) });
  app.provide('pushMainIfNarrow', () => { pushed += 1; ui.mobileMainOpen = true; });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

function rows(root: HTMLElement): HTMLElement[] { return Array.from(root.querySelectorAll<HTMLElement>('.list-item')); }
async function click(el: HTMLElement): Promise<void> { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); await tick(); }

describe('AgentList · 窄屏点已选中 Agent = 幂等重进', () => {
  beforeEach(() => {
    ui.narrow = false; ui.mobileMainOpen = false; ui.trackingViewVisible = false; ui.pairView = null;
    const roster = useRosterCore();
    roster.activeAgentId.value = '';
    roster.setAgents([{ id: 'a', name: '甲', lastActivity: 2 }, { id: 'b', name: '乙', lastActivity: 1 }] as never);
  });

  it('窄屏：返回键后再点同一行不反选，选中保持且每次都 push 会话页', async () => {
    ui.narrow = true;
    const roster = useRosterCore();
    const root = mountList();
    await tick();
    expect(rows(root).length).toBe(2);
    await click(rows(root)[0]!);
    expect(roster.activeAgentId.value).toBe('a');
    expect(pushed).toBe(1);
    expect(ui.mobileMainOpen).toBe(true);
    ui.closeMobileMain(); // 返回键：只关 push 页，选中不变
    await click(rows(root)[0]!);
    expect(roster.activeAgentId.value).toBe('a'); // 不反选（修前：'' → push 出空白页）
    expect(pushed).toBe(2);
    expect(ui.mobileMainOpen).toBe(true);
    await click(rows(root)[1]!);
    expect(roster.activeAgentId.value).toBe('b'); // 换项照常选中
  });

  it('桌面：点已选中项仍反选（toggle 保留）；覆盖层开时同值点击不反选且覆盖层收起', async () => {
    ui.narrow = false;
    const roster = useRosterCore();
    const root = mountList();
    await tick();
    await click(rows(root)[0]!);
    expect(roster.activeAgentId.value).toBe('a');
    await click(rows(root)[0]!);
    expect(roster.activeAgentId.value).toBe(''); // 桌面 toggle
    ui.trackingViewVisible = true;
    await click(rows(root)[1]!);
    expect(roster.activeAgentId.value).toBe('b');
    expect(ui.trackingViewVisible).toBe(false);
    ui.pairView = { a: 'user', b: 'b' };
    await click(rows(root)[1]!);
    expect(roster.activeAgentId.value).toBe('b'); // 覆盖层开：同值不反选（既有边界）
    expect(ui.pairView).toBeNull();
  });
});
