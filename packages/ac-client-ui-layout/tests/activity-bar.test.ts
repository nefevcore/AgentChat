// ============================================================
// ac-client-ui-layout/tests/activity-bar.test.ts —— 活动栏数据面锁：
// activityBarActions 解析语义（ctx 参数化——注册表 order 轴）、主面板
// 徽章与面板入口策略执行器。宿主半边（boot graph 声明/卸载级联）在
// layout-row.test.ts。node 环境（jsdom 的 URL 垫片与 node:url 不兼容）。
// ============================================================
import { describe, it, expect, vi } from 'vitest';

describe('activityBarActions 解析（活动栏插件动作位）', () => {
  it('entries → def 视图（meta.def 原样携带；order 缺省 100 升序）', async () => {
    const { createClient } = await import('ac-client-runtime');
    const ctx = await createClient();
    ctx.slots.declare({ key: 'activity-bar:plugin-actions', kind: 'list' });
    ctx.slots.register('activity-bar:plugin-actions', {
      id: 'b', component: { render: () => null }, order: 200,
      meta: { def: { id: 'b', label: 'B', icon: 'i', onClick: () => {} } },
    });
    ctx.slots.register('activity-bar:plugin-actions', {
      id: 'a', component: { render: () => null },
      meta: { def: { id: 'a', label: 'A', icon: 'i', order: 50, onClick: () => {} } },
    });
    const { useActivityBarActions } = await import('../client/activityBarActions.ts');
    const sorted = useActivityBarActions(ctx);
    expect(sorted.value.map((a) => a.id)).toEqual(['a', 'b']); // order 升序（50 < 200）
    // runtime 缺席 → 空清单
    expect(useActivityBarActions(undefined).value).toEqual([]);
  });

  it('插件动作 active 谓词透传（入口高亮数据面）', async () => {
    const { createClient } = await import('ac-client-runtime');
    const ctx = await createClient();
    ctx.slots.declare({ key: 'activity-bar:plugin-actions', kind: 'list' });
    ctx.slots.register('activity-bar:plugin-actions', {
      id: 'm', component: { render: () => null },
      meta: { def: { id: 'monitor', label: 'M', icon: 'i', onClick: () => {}, active: () => true } },
    });
    const { useActivityBarActions } = await import('../client/activityBarActions.ts');
    const sorted = useActivityBarActions(ctx);
    expect(sorted.value[0]?.active?.()).toBe(true);
  });

  it('主面板徽章：primary-sidebar:domain 贡献 meta.badge 安全求值 → panel → 文案；0/空/抛错不渲染；>99 封顶', async () => {
    const { createClient } = await import('ac-client-runtime');
    const { ref } = await import('vue');
    const ctx = await createClient();
    ctx.slots.declare({ key: 'primary-sidebar:domain', kind: 'list', elect: true });
    const waiting = ref(0);
    ctx.slots.register('primary-sidebar:domain', {
      id: 'webui-domain-tickets.panel', component: { render: () => null },
      meta: { panel: 'reception', title: '前台', icon: 'bell', badge: () => waiting.value },
    });
    ctx.slots.register('primary-sidebar:domain', {
      id: 'webui-domain-runview.panel', component: { render: () => null }, meta: { panel: 'tracking' },
    });
    ctx.slots.register('primary-sidebar:domain', {
      id: 'bad', component: { render: () => null }, meta: { panel: 'broken', badge: () => { throw new Error('boom'); } },
    });
    const enter = () => undefined;
    ctx.slots.register('primary-sidebar:domain', {
      id: 'p', component: { render: () => null }, meta: { panel: 'p', enter },
    });
    const { usePrimaryPanelBadges, usePrimaryPanelMetas } = await import('../client/activityBarActions.ts');
    const badges = usePrimaryPanelBadges(ctx);
    expect(badges.value).toEqual({}); // 0 = 不渲染；tracking 无 badge；抛错跳过
    waiting.value = 127;
    expect(badges.value).toEqual({ reception: '99+' }); // badge() 内读到的 ref 即依赖锚——帧自动跟随
    waiting.value = 3;
    expect(badges.value).toEqual({ reception: '3' });
    const metas = usePrimaryPanelMetas(ctx).value;
    expect(metas.map((m) => m.panel)).toEqual(['reception', 'tracking', 'broken', 'p']);
    expect(usePrimaryPanelBadges(undefined).value).toEqual({});
    // 入口策略：meta.enter 函数原样透传（壳执行器调用）；缺席 / 非函数不透传
    expect(metas.find((m) => m.panel === 'p')?.enter).toBe(enter);
    expect(metas.find((m) => m.panel === 'tracking')?.enter).toBeUndefined();
  });

  it('面板入口策略执行器：每轮等启动链 → enter；收覆盖层只在进面板（开页首进 / 切换——无 enter 的面板也记进入），同面板重挂载只重跑落点；enter 抛错不断链', async () => {
    const { createPanelEntryRunner } = await import('../client/activityBarActions.ts');
    let overlays = 0;
    const shell = { primaryEnteredPanel: '', exitOverlays: () => { overlays++; } };
    let release!: () => void;
    const boot = new Promise<void>((r) => { release = r; });
    const run = createPanelEntryRunner(shell, () => boot);
    const order: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      run('sessions', () => { order.push('sessions'); });
      run('sessions', () => { order.push('sessions-remount'); }); // 主栏收起再展开 = 同面板重挂载：落点重跑，不收覆盖层
      run('tracking', undefined); // 无策略面板：只记进入（sessions → tracking → sessions 算两次进入）
      run('tracking', undefined);
      run('reception', () => { throw new Error('boom'); });
      run('agents', async () => { order.push('agents'); });
      await new Promise((r) => setTimeout(r, 0));
      expect(order).toEqual([]); // 启动链未落定：一轮都不落
      release();
      await new Promise((r) => setTimeout(r, 0));
      expect(order).toEqual(['sessions', 'sessions-remount', 'agents']);
      expect(overlays).toBe(3); // sessions（首进）/ reception（切换，抛错轮同样先收了覆盖层）/ agents（切换）——重挂载轮与无策略面板不收
      expect(shell.primaryEnteredPanel).toBe('agents');
      expect(warn).toHaveBeenCalledTimes(1);
      run('agents', () => { order.push('agents-remount'); });
      run('sessions', () => { order.push('sessions-back'); });
      await new Promise((r) => setTimeout(r, 0));
      expect(order).toEqual(['sessions', 'sessions-remount', 'agents', 'agents-remount', 'sessions-back']);
      expect(overlays).toBe(4); // 换回 sessions 算进面板；agents 重挂载不算
    } finally {
      warn.mockRestore();
    }
  });

  it('激活态动作与主面板入口互斥：安全求值 + 点击先收起激活动作（同面板可见不触发同页收起）', async () => {
    const { isActivityBarActionActive, dispatchPrimaryPanelClick } = await import('../client/activityBarActions.ts');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const boom = { id: 'boom', label: 'B', icon: 'i', onClick: () => {}, active: () => { throw new Error('boom'); } };
      expect(isActivityBarActionActive({ id: 'x', label: 'X', icon: 'i', onClick: () => {} })).toBe(false);
      expect(isActivityBarActionActive(boom)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      const closed: string[] = [];
      const opened: string[] = [];
      const action = { id: 'm', label: 'M', icon: 'i', onClick: () => { closed.push('close'); }, active: () => true };
      const idle = { ...action, active: () => false };
      const run = (a: { onClick: () => void }) => a.onClick();
      const open = (p: string) => { opened.push(p); };
      // 无激活动作：照常走 openPrimaryPanel（同面板也走原收起语义）
      dispatchPrimaryPanelClick('sessions', { primaryPanel: 'sessions', primaryVisible: true, actions: [idle] }, run, open);
      expect(closed).toEqual([]);
      expect(opened).toEqual(['sessions']);
      // 激活动作 + 同面板可见：只收起动作，不再触发同页收起
      dispatchPrimaryPanelClick('sessions', { primaryPanel: 'sessions', primaryVisible: true, actions: [action] }, run, open);
      expect(closed).toEqual(['close']);
      expect(opened).toEqual(['sessions']);
      // 激活动作 + 切面板：收起动作后切换
      dispatchPrimaryPanelClick('agents', { primaryPanel: 'sessions', primaryVisible: true, actions: [action] }, run, open);
      expect(closed).toEqual(['close', 'close']);
      expect(opened).toEqual(['sessions', 'agents']);
      // 激活动作 + 同面板但主栏隐藏：收起动作后走 openPrimaryPanel 重新展开
      dispatchPrimaryPanelClick('sessions', { primaryPanel: 'sessions', primaryVisible: false, actions: [action] }, run, open);
      expect(opened).toEqual(['sessions', 'agents', 'sessions']);
    } finally {
      warn.mockRestore();
    }
  });

  it('面板入口策略执行器：各轮串行——在途轮次落定前下一轮不落（切换面板时迟到的落点不越过后来者）', async () => {
    const { createPanelEntryRunner } = await import('../client/activityBarActions.ts');
    const run = createPanelEntryRunner({ primaryEnteredPanel: '', exitOverlays: () => {} }, () => Promise.resolve());
    const order: string[] = [];
    let releaseSessions!: () => void;
    run('sessions', async () => {
      await new Promise<void>((r) => { releaseSessions = r; });
      order.push('sessions');
    });
    run('agents', async () => { order.push('agents'); });
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual([]);
    releaseSessions();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['sessions', 'agents']);
  });
});
