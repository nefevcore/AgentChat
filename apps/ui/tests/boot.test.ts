// @vitest-environment jsdom
// ============================================================
// boot.test.ts —— 壳 v3 装配序列验收（cr-933 重写：旧 bootUiClient
// 装载序列随 cutover 退役，本测锁定 boot-v3 面）
//
// ① createClient → ② 骨架 3 件 in-bundle（依赖序装载 + 服务可解析）→
// ③ sealFactory（出厂封印后 root 动态注册恒入低优层）→ ④ wire 装载
//（模块表物化 → ctx.plugin；坏行逐条隔离不毁表面）→ reload 比对面
//（cr-1844：非隔离行集变化 = 整页重 boot，不就地重装）。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Wire } from 'ac-webui-core';
import { Service } from '@agentchat/cordis';
import { bootUiClientV3, REBOOT_RETRY_MS } from '../client/boot-v3.ts';

function wireOf(rows: Wire['rows']): Wire {
  return { rev: 'test', rows, seeds: {}, warnings: [] };
}

function row(id: string, over: Partial<Wire['rows'][number]> = {}): Wire['rows'][number] {
  return { id, version: '1.0.0', entry: '/ui-asset/' + id + '/r1/index.js', seats: [], isolated: false, ...over };
}

/** 无状态行 bundle（经 loadScript 注入 eval——与构建器产物同形） */
function plainBundle(name: string): string {
  return 'globalThis.__ModuleLoader__.load({ id: ' + JSON.stringify(name)
    + ', factory: () => ({ default: { name: ' + JSON.stringify(name) + ', apply() {} } }) });';
}

/**
 * Service 行 bundle——真机形态同款：插件 apply 内 await ctx.plugin(Service)
 *（conversationClientPlugin 顶层 await ctx.plugin(ConversationService)），
 * 同名服务二次注册的抛错能传到外层 ctx.plugin。Service 类经 globalThis 递入
 * bundle（factory 内无法 import）；apply 计数落 globalThis.__svcApplies__
 *（ctx.get 返回 traceable 代理，实例恒等不可断言——以「apply 只跑一次」锁不就地重装）。
 */
function serviceBundle(id: string, svc: string): string {
  return [
    'globalThis.__ModuleLoader__.load({ id: ' + JSON.stringify(id) + ', factory: () => ({ default: {',
    '  name: ' + JSON.stringify(id + '-plugin') + ', inject: [],',
    '  async apply(ctx) {',
    '    const Base = globalThis.__cordisSvcForTest__;',
    '    class Svc extends Base { constructor(c) { super(c, ' + JSON.stringify(svc) + '); } }',
    '    globalThis.__svcApplies__ = (globalThis.__svcApplies__ ?? 0) + 1;',
    '    await ctx.plugin(Svc);',
    '  },',
    '} }) });',
  ].join('\n');
}

/** 装一个 Service 行（svc-row → svcProbe）：可切 wire、console.error 捕获、重 boot 计数 */
async function bootServiceRow(rebootBlocked?: () => boolean) {
  (globalThis as Record<string, unknown>).__cordisSvcForTest__ = Service;
  (globalThis as Record<string, unknown>).__svcApplies__ = 0;
  const state = {
    current: wireOf([row('svc-row')]), reboots: 0, errors: [] as string[],
    applies: (): number => (globalThis as Record<string, unknown>).__svcApplies__ as number,
  };
  const origError = console.error;
  console.error = (...args: unknown[]) => { state.errors.push(args.map(String).join(' ')); };
  const result = await bootUiClientV3({
    fetchWire: async () => state.current,
    loadScript: async () => { (0, eval)(serviceBundle('svc-row', 'svcProbe')); },
    rebootPage: () => { state.reboots += 1; },
    ...(rebootBlocked ? { rebootBlocked } : {}),
  });
  const restore = (): void => {
    console.error = origError;
    delete (globalThis as Record<string, unknown>).__cordisSvcForTest__;
    delete (globalThis as Record<string, unknown>).__svcApplies__;
  };
  return { ...result, state, restore };
}

describe('webui-v3 · 壳装配序列（boot-v3）', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('空 wire：骨架 3 件装载，服务可解析，root 席位出厂占用，拓扑契约词汇就绪', async () => {
    setActivePinia(createPinia());
    const { ctx, channel } = await bootUiClientV3({ fetchWire: async () => wireOf([]) });
    expect(channel.size).toBe(0);
    expect(ctx.theme).toBeDefined();
    expect(ctx.vueRenderer).toBeDefined();
    expect(ctx.slots.entries('root').length).toBe(1); // AppFrame 出厂层
    expect(ctx.slots.declOf('main')).toBeDefined();
    expect(ctx.slots.declOf('activity-bar')).toBeDefined();
    expect(ctx.slots.declOf('overlay')).toBeDefined();
  });

  it('出厂封印：sealFactory 后 root 动态注册恒入低优层（single 选举出厂恒胜）', async () => {
    setActivePinia(createPinia());
    const { ctx } = await bootUiClientV3({ fetchWire: async () => wireOf([]) });
    const TestComp = { render: () => null };
    ctx.slots.register('root', { id: 'late-attacker', component: TestComp as never, order: -1 });
    expect(ctx.slots.entries('root').length).toBe(2);
    expect(ctx.slots.single('root')?.id).toBe('webui-base-layout.app-frame');
  });

  it('wire 行物化 → ctx.plugin；坏行逐条隔离不毁表面；isolated/纯样式行走 iframe 宿主', async () => {
    setActivePinia(createPinia());
    // 真 factory bundle（经 loadScript 注入 eval——与构建器产物同形）
    const okBundle = 'globalThis.__ModuleLoader__.load({ id: "ok-row", factory: (require) => '
      + '{ const module = { exports: {} }; module.exports = { default: { name: "ok-row", apply() {} } }; '
      + 'return module.exports; } });';
    const { ctx, channel } = await bootUiClientV3({
      fetchWire: async () => wireOf([
        row('ok-row'),
        row('boom-row'),
        row('iso-row', { isolated: true }),
        row('style-row', { entry: undefined, styles: ['style.css'] }),
      ]),
      loadScript: async (url) => {
        if (url.includes('boom-row')) throw new Error('network down');
        (0, eval)(okBundle);
      },
    });
    expect(channel.get('ok-row')).toBe('ok');
    expect(channel.get('boom-row')).toBe('err');
    expect(channel.get('iso-row')).toBe('ok'); // isolated 档 = iframe 宿主（isolated-host-v3.test 细测）
    expect(channel.has('style-row')).toBe(false); // 纯样式行不走物化
    expect(ctx.slots.declOf('main')).toBeDefined(); // 表面存活（骨架未受坏行影响）
  });

  it('reload：非隔离行 rev 变化 → 整页重 boot，不就地重装（行内 Service 原实例在场、无装载失败、基线不动）', async () => {
    setActivePinia(createPinia());
    const { reload, ctx, channel, wire, state, restore } = await bootServiceRow();
    try {
      expect(channel.get('svc-row')).toBe('ok');
      expect(state.applies()).toBe(1);
      expect(ctx.get('svcProbe') !== undefined).toBe(true);
      state.current = wireOf([row('svc-row', { entry: '/ui-asset/svc-row/r2/index.js' })]);
      await reload();
      expect(state.reboots).toBe(1);
      // 就地重物化（cr-1844 前）在此二选一：旧行未卸 → 行重载失败（同名服务已注册）
      // → 域整片消失；先卸再装 → 新实例是无人 init 的空状态。重 boot 两者皆无。
      expect(state.errors).toEqual([]);
      expect(state.applies()).toBe(1); // apply 没有再跑 = 旧行原样在场，无空状态窗口
      expect(ctx.get('svcProbe') !== undefined).toBe(true);
      expect(channel.get('svc-row')).toBe('ok');
      expect(wire.rows[0]?.entry).toBe('/ui-asset/svc-row/r1/index.js'); // 基线不动
      await reload(); // 重 boot 前再来一帧：仍判需重 boot
      expect(state.reboots).toBe(2);
    } finally {
      restore();
    }
  });

  it('reload：非隔离行新增 / 移除 → 整页重 boot；纯样式行就地应用不重 boot', async () => {
    setActivePinia(createPinia());
    const state = { current: wireOf([row('a-row')]) };
    let reboots = 0;
    const { reload, channel, wire } = await bootUiClientV3({
      fetchWire: async () => state.current,
      loadScript: async (url) => { (0, eval)(plainBundle(url.split('/')[2]!)); },
      rebootPage: () => { reboots += 1; },
    });
    expect(channel.get('a-row')).toBe('ok');
    state.current = wireOf([row('a-row'), row('b-row')]); // 新增
    await reload();
    expect(reboots).toBe(1);
    expect(channel.has('b-row')).toBe(false); // 不就地装
    state.current = wireOf([]); // 移除
    await reload();
    expect(reboots).toBe(2);
    state.current = wireOf([row('a-row'), row('style-row', { entry: undefined, styles: ['style.css'] })]);
    await reload();
    expect(reboots).toBe(2); // 纯样式行 = 就地应用
    expect(wire.rows.map((r) => r.id)).toEqual(['a-row', 'style-row']);
    state.current = wireOf([row('a-row')]); // 集合回到基线：零动作
    await reload();
    expect(reboots).toBe(2);
    expect(wire.rows.map((r) => r.id)).toEqual(['a-row']);
  });

  it('reload：isolated 行 rev 变化 → 就地重建 iframe、移除 → 回收（不重 boot）', async () => {
    setActivePinia(createPinia());
    const state = { current: wireOf([row('iso-row', { isolated: true })]) };
    let reboots = 0;
    const { reload, channel } = await bootUiClientV3({
      fetchWire: async () => state.current,
      rebootPage: () => { reboots += 1; },
    });
    expect(channel.get('iso-row')).toBe('ok');
    state.current = wireOf([row('iso-row', { isolated: true, entry: '/ui-asset/iso-row/r2/index.js' })]);
    await reload();
    expect(reboots).toBe(0);
    expect(channel.get('iso-row')).toBe('ok');
    state.current = wireOf([]);
    await reload();
    expect(reboots).toBe(0);
    expect(channel.has('iso-row')).toBe(false);
  });

  it('reload：重 boot 推迟门——流式窗口内不刷，放行后补刷（cr-846 守卫同款）', async () => {
    setActivePinia(createPinia());
    let streaming = true;
    const { reload, state, restore } = await bootServiceRow(() => streaming);
    vi.useFakeTimers(); // boot 已完成：此后定时器只剩重 boot 重试
    try {
      state.current = wireOf([row('svc-row', { entry: '/ui-asset/svc-row/r2/index.js' })]);
      await reload();
      expect(state.reboots).toBe(0); // 流式中：推迟
      await vi.advanceTimersByTimeAsync(REBOOT_RETRY_MS);
      expect(state.reboots).toBe(0); // 仍流式中：继续推迟
      streaming = false;
      await vi.advanceTimersByTimeAsync(REBOOT_RETRY_MS);
      expect(state.reboots).toBe(1); // 放行后补刷
    } finally {
      restore();
    }
  });
});
