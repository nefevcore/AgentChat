// ============================================================
// ac-client-ui-workspace/tests/preview-tabs.test.ts —— 预览多 tab 状态机单测（cr-1867）
// store 零 layout 依赖（纯 tab 状态机——开 tab 的选区联动住消费方），node 环境直跑。
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { usePreviewTabsStore, MAX_PREVIEW_TABS } from '../client/previewTabs.ts';

beforeEach(() => setActivePinia(createPinia()));

describe('previewTabs：tab 状态机', () => {
  it('openTab 同文件双写法（分隔符混形）复用既有 tab 不新开；复用不覆盖首开快照', () => {
    const t = usePreviewTabsStore();
    t.openTab('src\\a/b.ts', { agentId: 'ag' });
    t.openTab('src/a/b.ts');
    expect(t.count).toBe(1);
    expect(t.activeKey).toBe('src\\a/b.ts');
    expect(t.tabs[0]!.fallbackAgentId).toBe('ag');
    expect(t.panelOpen).toBe(true);
  });

  it('closeTab 激活让位右邻优先；全关 → 面板收起', () => {
    const t = usePreviewTabsStore();
    t.openTab('a'); t.openTab('b'); t.openTab('c');
    t.closeTab('b');
    expect(t.activeKey).toBe('c');
    t.closeTab('c'); t.closeTab('a');
    expect(t.count).toBe(0);
    expect(t.activeKey).toBe('');
    expect(t.panelOpen).toBe(false);
  });

  it('超上限 LRU 淘汰最旧非激活 tab；激活 tab 永不淘汰', () => {
    const t = usePreviewTabsStore();
    for (let i = 0; i < MAX_PREVIEW_TABS; i++) t.openTab(`f${i}`);
    t.activate('f0');
    t.openTab('new');
    expect(t.count).toBe(MAX_PREVIEW_TABS);
    expect(t.tabs.some((x) => x.key === 'f1')).toBe(false);
    expect(t.tabs.some((x) => x.key === 'f0')).toBe(true);
    expect(t.activeKey).toBe('new');
  });

  it('closeAll 清空 tab + 面板收起（面板「全部关闭」的消费面）；per-tab 偏好只写回本 tab', () => {
    const t = usePreviewTabsStore();
    t.openTab('a'); t.openTab('b');
    t.toggleWrap('a'); t.setViewMode('b', 'code');
    expect(t.tabs[0]!.wrap).toBe(true);
    expect(t.tabs[1]!.wrap).toBeUndefined();
    expect(t.tabs[1]!.viewMode).toBe('code');
    t.closeAll();
    expect(t.tabs).toEqual([]);
    expect(t.activeKey).toBe('');
    expect(t.panelOpen).toBe(false);
  });
});
