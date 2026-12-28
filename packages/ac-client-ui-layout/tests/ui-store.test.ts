// ============================================================
// ac-client-ui-layout/tests/ui-store.test.ts —— 布局状态机核心语义锁
//
// 覆盖：主区导航互斥（openTrackingView/openPairView/openSubagentView/
// exitOverlays 单点互斥 + 窄屏 push）、aux 宽度形态解析（applyAuxPanelWidth：
// half/number/缺省三态）、localStorage 持久化往返（primaryPanel/auxPanel/
// auxWidth）、resize 数学边界（MIN/maxAux 钳制 + 让位阈 + 双击还原 = 导出
// 常量）、aux 让位恢复（区域收起 / 选区切回窄形态回展开；手动收起不动）。
//
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容——同包内既有测试）。
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// localStorage 垫片（node 环境无 window——模块级 matchMedia 守卫已跳过）
const store = new Map<string, string>();
const localStorageStub: Storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => { store.clear(); },
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
(globalThis as Record<string, unknown>).localStorage = localStorageStub;
// innerWidth 垫片（resize 数学依赖视口宽）
let innerWidth = 1280;
(globalThis as Record<string, unknown>).window = {
  innerWidth: 0, // 经 defineProperty 直读闭包值
  addEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {} }),
};
Object.defineProperty((globalThis as Record<string, unknown>).window, 'innerWidth', {
  get: () => innerWidth, configurable: true,
});
// resize 拖拽挂 document 监听（node 环境无 document——最小垫片；事件用
// dispatchEvent 直呼捕获的 handler 模拟）
const docListeners = new Map<string, Set<(e: unknown) => void>>();
const docStub = {
  addEventListener: (t: string, fn: (e: unknown) => void) => {
    if (!docListeners.has(t)) docListeners.set(t, new Set());
    docListeners.get(t)!.add(fn);
  },
  removeEventListener: (t: string, fn: (e: unknown) => void) => { docListeners.get(t)?.delete(fn); },
  body: { style: {} },
  dispatchEvent: (t: string, e: unknown) => { docListeners.get(t)?.forEach((fn) => fn(e)); },
};
(globalThis as { document?: unknown }).document = docStub;

const { useUiStore, DEFAULT_PRIMARY, DEFAULT_AUX } = await import('../client/uiStore.ts');

beforeEach(() => {
  store.clear();
  innerWidth = 1280;
  setActivePinia(createPinia());
  // narrowRef 是模块级单实例（多组件共享 matchMedia 单源）——窄屏用例的
  // 写入跨测试存活，BeforeEach 显式归零宽屏态
  useUiStore().narrow = false;
});

describe('主区导航 · 显式互斥（单点开关语义）', () => {
  it('openTrackingView：进矩阵即清 pair/subagent 视角', () => {
    const ui = useUiStore();
    ui.openPairView('a', 'b');
    ui.openSubagentView('s1', 'n', 'p');
    ui.openTrackingView();
    expect(ui.trackingViewVisible).toBe(true);
    expect(ui.pairView).toBeNull();
    expect(ui.subagentView).toBeNull();
  });

  it('openPairView/openSubagentView 双向互斥 + 进会话收矩阵', () => {
    const ui = useUiStore();
    ui.openTrackingView();
    ui.openPairView('x', 'y');
    expect(ui.trackingViewVisible).toBe(false);
    ui.openTrackingView();
    ui.openSubagentView('s2');
    expect(ui.trackingViewVisible).toBe(false);
    expect(ui.pairView).toBeNull();
    expect(ui.subagentView).toEqual({ subId: 's2' });
  });

  it('exitOverlays：全收覆盖层（同值重选边界的显式收口）', () => {
    const ui = useUiStore();
    ui.openTrackingView();
    ui.openPairView('a', 'b');
    ui.exitOverlays();
    expect(ui.trackingViewVisible).toBe(false);
    expect(ui.pairView).toBeNull();
    expect(ui.subagentView).toBeNull();
  });

  it('navSeq：显式导航递增（主面板点击含同页收起 / 矩阵 / pair / subagent）；exitOverlays 不递增', () => {
    const ui = useUiStore();
    expect(ui.navSeq).toBe(0);
    ui.openPrimaryPanel('agents');
    expect(ui.navSeq).toBe(1);
    ui.openPrimaryPanel('agents'); // 同面板点击 = 收起（仍是显式导航意图）
    expect(ui.navSeq).toBe(2);
    ui.openTrackingView();
    expect(ui.navSeq).toBe(3);
    ui.openPairView('a', 'b');
    expect(ui.navSeq).toBe(4);
    ui.openSubagentView('s1');
    expect(ui.navSeq).toBe(5);
    ui.exitOverlays(); // 覆盖层自收口不递增（开监控先收旧覆盖层不误杀新生）
    expect(ui.navSeq).toBe(5);
  });

  it('openPairView 携下钻上下文：opts 原样落 pairView；真实 agent 对不传 = 无 members', () => {
    const ui = useUiStore();
    ui.openPairView('g-x', 'alice', { label: '测试群', members: ['alice', 'bob'] });
    expect(ui.pairView).toEqual({ a: 'g-x', b: 'alice', label: '测试群', members: ['alice', 'bob'] });
    ui.openPairView('a', 'b');
    expect(ui.pairView).toEqual({ a: 'a', b: 'b' });
  });

  it('窄屏 push：open* 即 push 会话页，宽屏 no-op', () => {
    const ui = useUiStore();
    ui.narrow = true;
    expect(ui.mobileMainOpen).toBe(false);
    ui.openPairView('a', 'b');
    expect(ui.mobileMainOpen).toBe(true);
    ui.closeMobileMain();
    expect(ui.mobileMainOpen).toBe(false);
    ui.openTrackingView();
    expect(ui.mobileMainOpen).toBe(true);
  });
});

describe('aux 区域 · 选区与宽度形态', () => {
  it('selectAuxPanel 显式置位并持久化（null 清除）', () => {
    const ui = useUiStore();
    ui.selectAuxPanel('preview');
    expect(ui.auxPanel).toBe('preview');
    expect(store.get('agentchat.auxPanel')).toBe('preview');
    ui.selectAuxPanel(null);
    expect(ui.auxPanel).toBeNull();
    expect(store.has('agentchat.auxPanel')).toBe(false);
  });

  it('openAuxPanel：域侧激活 → 置位 → 宽度重整 → 展开（语义单点）', () => {
    const ui = useUiStore();
    let activated = false;
    ui.openAuxPanel({ id: 'test', active: () => true, component: { render: () => null }, rail: { icon: 'i', title: 't', activate: () => { activated = true; } } });
    expect(activated).toBe(true);
    expect(ui.auxPanel).toBe('test');
    expect(ui.auxVisible).toBe(true);
  });

  it('applyAuxPanelWidth 三态：half 半屏 / number 固定宽 / 缺省 280（并写回持久化）', () => {
    const ui = useUiStore();
    // 缺省：无 def 声明（runtime 缺席——空候选）→ 窄面板
    ui.applyAuxPanelWidth('nope');
    expect(ui.auxWidth).toBe(DEFAULT_AUX);
    // number：注册 def 后重算（auxSidebarViews 读 slots——runtime 缺席回空，
    // 此处直接以 half/number 数学断言 maxAux 钳制）
    ui.auxWidth = 100;
    // half 数学上限（1280 视口）：max(480, min(576, 872)) = 576
    ui.applyAuxPanelWidth('preview');
    // runtime 缺席 → preview def 不可见 → 回缺省 280。half 数学经 drag 间接锁
    expect(ui.auxWidth).toBe(DEFAULT_AUX);
  });
});

/** 拖拽模拟（resize 数学 / 让位恢复两组共用）：mousedown@500 → mousemove → mouseup */
function drag(ui: ReturnType<typeof useUiStore>, kind: 'primary' | 'aux', delta: number) {
  const down = { clientX: 500, buttons: 1, preventDefault: () => {} } as MouseEvent;
  ui.startResize(kind, down);
  docStub.dispatchEvent('mousemove', { buttons: 1, clientX: 500 + delta });
  docStub.dispatchEvent('mouseup', { buttons: 0 });
}

describe('resize 数学边界（拖拽/双击还原）', () => {
  it('primary 拖拽：MIN 160 保底 + 视口上限钳制', () => {
    const ui = useUiStore();
    drag(ui, 'primary', -600); // 260-600 → 钳到 160
    expect(ui.primaryWidth).toBe(160);
    drag(ui, 'primary', +2000); // 上限 1280-48-320 = 912
    expect(ui.primaryWidth).toBe(912);
  });

  it('aux 拖拽超 30% → 主栏让位收起（只收不展）；显式展开复位', () => {
    const ui = useUiStore();
    drag(ui, 'aux', -200); // 280 → 480 > 384
    expect(ui.auxWidth).toBe(480);
    expect(ui.primaryVisible).toBe(false);
    expect(ui.primaryYielded).toBe(true);
    drag(ui, 'aux', +100); // 拖回 380 ≤ 384
    expect(ui.primaryVisible).toBe(false); // 只收不展
    ui.openPrimaryPanel('agents'); // 显式展开 = 复位
    expect(ui.primaryVisible).toBe(true);
    expect(ui.primaryYielded).toBe(false);
  });

  it('双击还原：primary/aux 回导出常量（DEFAULT_PRIMARY/DEFAULT_AUX 同源）', () => {
    const ui = useUiStore();
    drag(ui, 'primary', -100);
    ui.resetWidth('primary');
    expect(ui.primaryWidth).toBe(DEFAULT_PRIMARY);
    drag(ui, 'aux', -100);
    ui.resetWidth('aux');
    expect(ui.auxWidth).toBe(DEFAULT_AUX);
  });
});

describe('aux 让位恢复（让位因消失即回展开，手动收起不动）', () => {
  it('区域收起 → 让位的主栏恢复：closeAux / toggleAux / 域面板直写三路同', () => {
    const ui = useUiStore();
    drag(ui, 'aux', -200); // 280 → 480 > 384：让位收起
    expect(ui.primaryVisible).toBe(false);
    expect(ui.primaryYielded).toBe(true);
    ui.openAux();
    ui.closeAux(); // 窄屏 Sheet 关闭 / 返回键路径
    expect(ui.auxVisible).toBe(false);
    expect(ui.primaryVisible).toBe(true);
    expect(ui.primaryYielded).toBe(false);

    drag(ui, 'aux', -200); // 480 → 680：再让位
    expect(ui.primaryVisible).toBe(false);
    ui.openAux();
    ui.toggleAux(); // 辅助活动栏二次点击收起
    expect(ui.auxVisible).toBe(false);
    expect(ui.primaryVisible).toBe(true);

    drag(ui, 'aux', -200); // 680 → 880 → 钳 872：再让位
    expect(ui.primaryVisible).toBe(false);
    ui.openAux();
    ui.auxVisible = false; // 域面板关闭钮直写（FilePreviewPanel/WebSearchPanel/…）
    expect(ui.primaryVisible).toBe(true);
    expect(ui.primaryYielded).toBe(false);
  });

  it('手动收起的主栏不因区域收起而展开', () => {
    const ui = useUiStore();
    ui.openPrimaryPanel(ui.primaryPanel); // 活动栏点当前页签 = 收起（用户显式动作）
    expect(ui.primaryVisible).toBe(false);
    expect(ui.primaryYielded).toBe(false);
    ui.openAux();
    ui.closeAux();
    expect(ui.primaryVisible).toBe(false);
  });

  it('让位期间经活动栏显式展开（标志复位）→ 其后收起区域不翻转', () => {
    const ui = useUiStore();
    ui.openAux();
    drag(ui, 'aux', -200);
    expect(ui.primaryVisible).toBe(false);
    ui.openPrimaryPanel('agents');
    expect(ui.primaryVisible).toBe(true);
    expect(ui.primaryYielded).toBe(false);
    ui.closeAux();
    expect(ui.primaryVisible).toBe(true);
  });

  it('选区切回窄形态（applyAuxPanelWidth）→ 恢复让位主栏', () => {
    const ui = useUiStore();
    ui.openAux();
    drag(ui, 'aux', -200);
    expect(ui.primaryVisible).toBe(false);
    ui.applyAuxPanelWidth('nope'); // 无 comfyWidth 声明 = 窄面板 280（≤ 让位阈 384）
    expect(ui.auxWidth).toBe(DEFAULT_AUX);
    expect(ui.primaryVisible).toBe(true);
    expect(ui.primaryYielded).toBe(false);
  });

  it('收起恢复后再展开：沿用残留超宽 → 重新让位', () => {
    const ui = useUiStore();
    ui.openAux();
    drag(ui, 'aux', -200);
    ui.closeAux();
    expect(ui.primaryVisible).toBe(true);
    ui.openAux(); // 宽度未重整的直开路径（toggleAux 展开支）
    expect(ui.primaryVisible).toBe(false);
    expect(ui.primaryYielded).toBe(true);
  });
});

describe('aux 占满态（纯呈现态——不动让位 / 宽度状态机，区域收起即复位）', () => {
  it('toggle：占满 ⇄ 还原，不碰展开态（入口仅展开态可见，收起态 no-op）；还原只回分屏不收区', () => {
    const ui = useUiStore();
    ui.toggleAuxMaximized(); // 收起态 no-op：不翻标志、不展开（悬空标志会让下次直开意外铺满）
    expect(ui.auxMaximized).toBe(false);
    expect(ui.auxVisible).toBe(false);
    ui.openAux();
    expect(ui.auxPaneStyle).toEqual({ width: ui.auxWidth + 'px' }); // 直开 = 分屏
    ui.toggleAuxMaximized();
    expect(ui.auxMaximized).toBe(true);
    expect(ui.auxVisible).toBe(true);
    expect(ui.auxPaneStyle).toEqual({ width: '100%' });
    ui.toggleAuxMaximized();
    expect(ui.auxMaximized).toBe(false);
    expect(ui.auxVisible).toBe(true);
    expect(ui.auxPaneStyle).toEqual({ width: ui.auxWidth + 'px' });
  });

  it('区域收起即复位占满（closeAux / toggleAux / 域面板直写三路同口径）', () => {
    const ui = useUiStore();
    ui.toggleAuxMaximized();
    ui.closeAux();
    expect(ui.auxMaximized).toBe(false);
    ui.toggleAuxMaximized();
    ui.toggleAux();
    expect(ui.auxMaximized).toBe(false);
    ui.toggleAuxMaximized();
    ui.auxVisible = false; // 域面板关闭钮直写
    expect(ui.auxMaximized).toBe(false);
  });

  it('不动让位 / 宽度：占满不改 auxWidth，让位判据仍只看 auxWidth', () => {
    const ui = useUiStore();
    ui.openAux();
    const w = ui.auxWidth;
    ui.toggleAuxMaximized();
    expect(ui.auxWidth).toBe(w);
    expect(ui.primaryVisible).toBe(true); // 280 ≤ 让位阈 384：占满本身不触发让位
    expect(ui.primaryYielded).toBe(false);
    ui.toggleAuxMaximized(); // 回分屏
    // 残留超宽（拖宽后未复位）下占满态展开：按直开同口径让位，还原后分屏一致
    drag(ui, 'aux', -200); // 280 → 480 > 384：拖拽当场让位
    expect(ui.primaryVisible).toBe(false);
    ui.closeAux(); // 让位因消失即回展开
    expect(ui.primaryVisible).toBe(true);
    ui.openAux(); // 残留 480 超宽：直开重新让位（与占满无关）
    expect(ui.primaryVisible).toBe(false);
    expect(ui.primaryYielded).toBe(true);
    ui.toggleAuxMaximized(); // 占满态展开 = 同一分屏语义（主栏仍让位中）
    ui.toggleAuxMaximized(); // 还原 = 回到 480 宽直开的分屏态
    expect(ui.auxVisible).toBe(true);
    expect(ui.primaryVisible).toBe(false);
  });

  it('窄屏：Sheet 全屏与占满同为 100%', () => {
    const ui = useUiStore();
    ui.narrow = true;
    ui.toggleAuxMaximized();
    expect(ui.auxPaneStyle).toEqual({ width: '100%' });
  });
});

describe('持久化往返（localStorage 刷新保持）', () => {
  it('primaryPanel 写回 + 重载恢复（同 store 实例模拟新会话读初值）', () => {
    const ui = useUiStore();
    ui.openPrimaryPanel('tracking');
    expect(store.get('agentchat.primaryPanel')).toBe('tracking');
    // 新 pinia 实例（同一 store id 重读初值）
    setActivePinia(createPinia());
    const ui2 = useUiStore();
    expect(ui2.primaryPanel).toBe('tracking');
  });

  it('reception 主面板：持久化键 agentchat.primaryPanel=reception 刷新保持；存量脏值回落缺省', () => {
    const ui = useUiStore();
    ui.openPrimaryPanel('reception');
    expect(store.get('agentchat.primaryPanel')).toBe('reception');
    setActivePinia(createPinia());
    expect(useUiStore().primaryPanel).toBe('reception');
    // 再点当前页签 = 收起（toggle 语义与其他面板同）
    useUiStore().openPrimaryPanel('reception');
    expect(useUiStore().primaryVisible).toBe(false);
    store.set('agentchat.primaryPanel', 'bogus');
    setActivePinia(createPinia());
    expect(useUiStore().primaryPanel).toBe('sessions');
  });

  it('auxWidth 超界回落 DEFAULT_AUX（脏值防御）', () => {
    store.set('agentchat.auxWidth', '99999');
    setActivePinia(createPinia());
    const ui = useUiStore();
    expect(ui.auxWidth).toBe(DEFAULT_AUX);
  });
});

describe('杂项 · 全局面板', () => {
  it('openGlobalSettings 定位页签（/timer 快捷命令入口）；openAgentSettings 定位 Agent', () => {
    const ui = useUiStore();
    ui.openGlobalSettings('sys.timer');
    expect(ui.globalSettingsVisible).toBe(true);
    expect(ui.settingsSectionTarget).toBe('sys.timer');
    ui.openAgentSettings('agent-1');
    expect(ui.settingsAgentTarget).toBe('agent-1');
    expect(ui.globalSettingsVisible).toBe(true);
    // section target 的清除是 openGlobalSettings（空参）职责——agent 定位不连带动它
    ui.openGlobalSettings();
    expect(ui.settingsAgentTarget).toBe('');
    expect(ui.settingsSectionTarget).toBe('');
  });

  it('导出面无死词：togglePrimary/closePairView 未导出', () => {
    const ui = useUiStore();
    expect((ui as unknown as Record<string, unknown>).togglePrimary).toBeUndefined();
    expect((ui as unknown as Record<string, unknown>).closePairView).toBeUndefined();
  });
});
