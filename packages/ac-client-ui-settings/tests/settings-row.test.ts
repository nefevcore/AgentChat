// ============================================================
// ac-client-ui-settings/tests/settings-row.test.ts —— 前端行宿主半边
// 验收（M27.2-2 出包之六：boot graph 声明〔base 阶段〕+ 卸载级联）
//
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as row from '../src/index.ts';

async function loadRow(ctx: Context): Promise<Fiber> {
  const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<Fiber> & Fiber;
  return plug(row, undefined);
}

describe('M27.2 · ac-client-ui-settings 宿主半边（零功能行——cr-1117：装载/卸载零副作用 + extension 形状）', () => {
  it('行装载/卸载零副作用（apply 空实现，无宿主面注册）', async () => {
    const ctx = new Context();
    const fiber = await loadRow(ctx);
    await fiber.dispose();
  });

  it('extension 自述形状（extension-catalog 聚合面契约）', () => {
    expect(row.extension.name).toBe(row.extension.name.trim());
    expect(row.extension.label.length).toBeGreaterThan(0);
    expect(row.extension.automatic).toBe(true);
  });
});

// ------------------------------------------------------------
// client 半边数据面：settings 页签解析（extensionTabs——注册表
// order 轴 + slots/changed 响应式 + resolveTabProps 契约适配）
// ------------------------------------------------------------

describe('M27.2 · ac-client-ui-settings 数据面（页签解析）', () => {
  it('entries → def 视图（order 轴）+ resolveTabProps（函数 props 与 base 合并，tab 优先）', async () => {
    const { createClient, setClientRuntime, resetClientRuntime } = await import('ac-client-runtime');
    const ctx = await createClient();
    setClientRuntime(ctx);
    const { sortedSettingsTabs, resolveTabProps, initSettingsTabs } = await import('../client/extensionTabs.ts');
    initSettingsTabs(ctx);
    ctx.slots.declare({ key: 'settings:main-view', kind: 'list' });
    ctx.slots.register('settings:main-view', {
      id: 'b', component: { render: () => null }, order: 200,
      meta: { def: { id: 'b', label: 'B', component: { render: () => null } } },
    });
    ctx.slots.register('settings:main-view', {
      id: 'a', component: { render: () => null },
      meta: { def: { id: 'a', label: 'A', order: 50, component: { render: () => null } } },
    });
    expect(sortedSettingsTabs.value.map((t) => t.id)).toEqual(['a', 'b']); // order 缺省 100 升序
    const merged = resolveTabProps(
      { id: 'a', label: 'A', component: { render: () => null }, props: (base) => ({ ...base, extra: 1 }) },
      { agentId: 'x' },
    );
    expect(merged).toEqual({ agentId: 'x', extra: 1 });
    // slots/changed → 版本计数 → computed 重算（同 id 替换继承插入序，
    // 排序按 entry.order 轴——顶层 order 才进注册表选举）
    ctx.slots.register('settings:main-view', {
      id: 'a', component: { render: () => null }, order: 300,
      meta: { def: { id: 'a', label: 'A2', order: 300, component: { render: () => null } } },
    });
    expect(sortedSettingsTabs.value.map((t) => t.id)).toEqual(['b', 'a']); // order 200 < 300
    resetClientRuntime();
  });
});

// ------------------------------------------------------------
// client 半边数据面：设置左树节派生（sectionTree——2026-09-11 左树数据化：
// 席位条目 meta.section/meta.label → 平铺叶；壳零出厂叶硬编码）
// ------------------------------------------------------------

describe('2026-09-11 · ac-client-ui-settings 数据面（左树节派生）', () => {
  it('deriveSectionLeaves：meta.section/meta.label 映射 + 缺 label 回落节 id + 缺 section 弃置 + meta.description 节头说明随叶（缺省不带键）', async () => {
    const { deriveSectionLeaves } = await import('../client/sectionTree.ts');
    const c = { render: () => null };
    const leaves = deriveSectionLeaves([
      { id: 'a', component: c, order: 20, meta: { section: 'llmPools', label: '模型管理' } },
      { id: 'b', component: c, order: 10, meta: { section: 'agents' } }, // 缺 label → 回落节 id
      { id: 'c', component: c, meta: { label: '无选举键' } }, // 缺 section → 弃置（不可寻址）
      { id: 'd', component: c, meta: {} },
      { id: 'e', component: c, order: 10, meta: { section: 'general', label: '通用', description: '实例级全局配置' } },
      { id: 'f', component: c, meta: { section: 'x', label: 'X', description: '' } }, // 空说明 = 无节头
    ]);
    // 纯映射不排序（排序 = 注册表 order 轴职责）：保持传入序
    expect(leaves).toEqual([
      { id: 'llmPools', label: '模型管理' },
      { id: 'agents', label: 'agents' },
      { id: 'general', label: '通用', description: '实例级全局配置' },
      { id: 'x', label: 'X' },
    ]);
  });

  it('mergeSectionLeaves（cr-1757）：域行叶 ∪ 声明目录节叶——同 id 域行优先、order 同轴稳定合并、空说明不带键', async () => {
    const { mergeSectionLeaves } = await import('../client/sectionTree.ts');
    const c = { render: () => null };
    const leaves = mergeSectionLeaves(
      [
        { id: 'general', component: c, order: 10, meta: { section: 'general', label: '通用', description: '跨域项' } },
        { id: 'remote', component: c, order: 95, meta: { section: 'remote', label: '远程设备', description: '设备管理' } },
        { id: 'nokey', component: c, meta: { label: '无选举键' } },
      ],
      [
        { id: 'files', label: '文件', order: 21, description: '快照 / 版本链 / 采集源' },
        { id: 'remote', label: '远程设备（目录）', order: 95 }, // 与域行同 id：去重、域行词条与说明胜出
        { id: 'general', label: '通用（目录）' }, // 域行在场：不重复画叶
        { id: 'mcp', label: 'MCP 服务器', order: 24 },
        { id: 'agents', label: 'Agent（目录）', order: 10 }, // 域行无此 id（上面 'nokey' 缺 section）：目录叶进树
      ],
    );
    expect(leaves).toEqual([
      { id: 'general', label: '通用', description: '跨域项' },
      { id: 'agents', label: 'Agent（目录）' }, // order 10 与 general 同轴：域行先于目录（稳定）
      { id: 'files', label: '文件', description: '快照 / 版本链 / 采集源' },
      { id: 'mcp', label: 'MCP 服务器' }, // 无说明 = 不带键
      { id: 'remote', label: '远程设备', description: '设备管理' },
    ]);
  });

  it('分区随叶透传（cr-1771）：域行 meta.group / 节声明 group；缺省与词表外归 capability（不带键）', async () => {
    const { deriveSectionLeaves, mergeSectionLeaves } = await import('../client/sectionTree.ts');
    const c = { render: () => null };
    const leaves = deriveSectionLeaves([
      { id: 'a', component: c, order: 10, meta: { section: 'agents', label: 'Agent 设置', group: 'main' } },
      { id: 'b', component: c, order: 40, meta: { section: 'pluginAssembly', label: '插件与装配', group: 'system' } },
      { id: 'x', component: c, order: 13, meta: { section: 'execution', label: '命令与执行' } }, // 未认领分区
      { id: 'bad', component: c, order: 14, meta: { section: 'permission', label: '权限审批', group: 'advanced' } }, // 词表外
    ]);
    expect(leaves.map((l) => [l.id, l.group])).toEqual([
      ['agents', 'main'], ['pluginAssembly', 'system'], ['execution', undefined], ['permission', undefined],
    ]);
    expect('group' in leaves[2]).toBe(false); // 最小形状：次级区叶不带键（与此前逐字段相同）
    // 目录节叶同款透传——摘掉域行后的兜底叶仍落原区
    expect(mergeSectionLeaves([], [{ id: 'remote', label: '远程设备', order: 95, group: 'system' }]))
      .toEqual([{ id: 'remote', label: '远程设备', group: 'system' }]);
  });

  it('groupSectionLeaves（cr-1771）：块序 = 常用 → 能力与行为 → 系统；块内保持传入序；空块不出现；未认领的叶落次级区', async () => {
    const { groupSectionLeaves } = await import('../client/sectionTree.ts');
    expect(groupSectionLeaves([
      { id: 'exec', label: '命令与执行' }, // 缺省 → capability
      { id: 'sys', label: '系统', group: 'system' },
      { id: 'tab', label: '插件页签' }, // ui-tab:* 插件页签未认领分区
      { id: 'agents', label: 'Agent 设置', group: 'main' },
    ]).map((b) => [b.group, b.leaves.map((l) => l.id)]))
      .toEqual([
        ['main', ['agents']],
        ['capability', ['exec', 'tab']],
        ['system', ['sys']],
      ]);
    // 块内叶携确定 group（壳按它画常用区字重）
    expect(groupSectionLeaves([{ id: 'x', label: 'X' }])[0].leaves[0].group).toBe('capability');
    // 单一分区 = 单块（壳据此不画分隔线）；空树 = 空块表
    expect(groupSectionLeaves([{ id: 'a', label: 'A', group: 'main' }, { id: 'b', label: 'B', group: 'main' }])).toHaveLength(1);
    expect(groupSectionLeaves([])).toEqual([]);
  });
});
