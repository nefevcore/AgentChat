// ============================================================
// ac-client-ui-plugin-registry/tests/plugin-registry-data.test.ts
// —— 数据面（client/pluginApi）契约锁（cr-328 审计清单#12：21 导出
//    中 16 个零覆盖——五源合成/会话插件面已有 port-b 锁，此处补齐
//    目录直连〔不吞错〕/patch 三态/dep-graph·events 降级/staging
//    人审链/市场链/卸载链 + highRiskOf 未收录 id 回归）
//    纯数据映射层：mock rpc 即全隔离，不 boot 宿主。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as api from '../client/pluginApi.ts';

/** 记录调用的 mock rpc（未注册面抛错——逼测试显式声明期望面） */
function rec(results: Record<string, unknown>) {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const rpc = {
    async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      if (!(method in results)) throw new Error(`no such face: ${method}`);
      return structuredClone(results[method]) as T;
    },
  };
  return { rpc, calls };
}

describe('pluginApi · 目录直连（plugin/catalog）', () => {
  it('透传 builtin/note/local/pending 四面', async () => {
    const { rpc } = rec({
      'plugin/catalog': {
        builtin: [{ name: 'ac-hello', assembled: true, fibers: 1 }],
        note: '行组合制内置能力',
        local: [{ name: 'p1', state: 'installed' }],
        pending: [{ pendingId: 'st-1', name: 'p2', version: '1.0', owner: 'host', requiredGrants: ['fs'], createdAt: '2026-01-01' }],
      },
    });
    const cat = await api.getPluginCatalog(rpc);
    expect(cat.builtin).toEqual([{ name: 'ac-hello', assembled: true, fibers: 1 }]);
    expect(cat.note).toBe('行组合制内置能力');
    expect(cat.local).toEqual([{ name: 'p1', state: 'installed' }]);
    expect(cat.pending[0]).toMatchObject({ pendingId: 'st-1', requiredGrants: ['fs'] });
  });

  it('不吞错（2026-08-30 事故契约：RPC 面下线上抛——降级态由宿主呈现，不再吞成空清单）', async () => {
    const { rpc } = rec({}); // plugin/catalog 未注册 → call 抛
    await expect(api.getPluginCatalog(rpc)).rejects.toThrow('no such face: plugin/catalog');
  });
});

describe('pluginApi · 行集偏好层（rows/list|set|reset——cr-1116 重接）', () => {
  it('getRowPrefs 空态兜底（rows/file/warnings 各归空型）', async () => {
    const { rpc } = rec({ 'rows/list': {} });
    const r = await api.getRowPrefs(rpc);
    expect(r).toEqual({ rows: [], file: '', warnings: [] });
  });

  it('setRowPref：透传 rows + file；params 形状 {id, disabled}', async () => {
    const { rpc, calls } = rec({
      'rows/set': { rows: [{ id: 'x', disabled: true }], file: 'host-rows.json' },
    });
    const r = await api.setRowPref('x', true, rpc);
    expect(r).toEqual({ rows: [{ id: 'x', disabled: true }], file: 'host-rows.json' });
    expect(calls[0].params).toEqual({ id: 'x', disabled: true });
  });

  it('resetRowPrefs：清空后 rows 全量复位视图', async () => {
    const r = await api.resetRowPrefs(rec({ 'rows/reset': { rows: [{ id: 'a', disabled: false }], file: 'host-rows.json' } }).rpc);
    expect(r).toEqual({ rows: [{ id: 'a', disabled: false }], file: 'host-rows.json' });
  });
});

describe('pluginApi · 降级面（旧后端缺面 → 空集不阻断）', () => {
  it('getDepGraph / getEventDescriptions 缺面容忍为空', async () => {
    const { rpc, calls } = rec({});
    const dep = await api.getDepGraph(rpc);
    expect(dep).toEqual({ rows: [] });
    const desc = await api.getEventDescriptions(rpc);
    expect(desc).toEqual({ descriptions: [], chains: {} });
    expect(calls.map((c) => c.method)).toEqual(['plugin/dep-graph', 'events/descriptions']);
  });

  it('getEventListeners 空态兜底数组', async () => {
    const { rpc } = rec({ 'events/listeners': {} });
    expect(await api.getEventListeners(rpc)).toEqual({ events: [] });
  });
});

describe('pluginApi · staging 人审链（市场安装 → 暂存 → 批准/拒绝）', () => {
  it('marketSearch 结果透传 + 空结果兜底；marketStage 带 owner + 来源锚定', async () => {
    const { rpc, calls } = rec({
      'market/search': { results: [{ source: 'npm', name: 'p1', spec: 'p1@1.0' }] },
      'market/stage': { staging: { id: 'st-1', name: 'p1' }, source: { tarball: 'https://x/p1.tgz' } },
    });
    const s = await api.marketSearch('p', rpc);
    expect(s.results).toEqual([{ source: 'npm', name: 'p1', spec: 'p1@1.0' }]);
    const st = await api.marketStage('p1@1.0', 'host', rpc);
    expect(st.staging).toMatchObject({ id: 'st-1' });
    expect(st.source).toEqual({ tarball: 'https://x/p1.tgz' });
    expect(calls[1].params).toEqual({ spec: 'p1@1.0', owner: 'host' });
    const empty = await api.marketSearch('q', rec({ 'market/search': {} }).rpc);
    expect(empty).toEqual({ results: [] });
  });

  it('stagePlugin 本地发布 → approve/reject 参数面；getStagingTree/getStagingFile 人审读面', async () => {
    const { rpc, calls } = rec({
      'plugin/stage': { staging: { id: 'st-2' } },
      'plugin/approve': { installed: { name: 'p2' } },
      'plugin/reject': { ok: true },
      'plugin/staging-files': { files: [{ path: 'index.ts', size: 10 }] },
      'plugin/staging-file': { content: 'export {}' },
    });
    const st = await api.stagePlugin('C:/d/p2', 'host', rpc);
    expect(st.staging).toMatchObject({ id: 'st-2' });
    expect(calls[0].params).toEqual({ dir: 'C:/d/p2', owner: 'host' });
    const ap = await api.approvePlugin('st-2', ['fs'], rpc);
    expect(ap.installed).toMatchObject({ name: 'p2', source: 'installed' });
    expect(calls[1].params).toEqual({ id: 'st-2', grants: ['fs'] });
    expect(await api.rejectPlugin('st-2', rpc)).toEqual({ success: true });
    expect(calls[2].params).toEqual({ id: 'st-2' });
    const tree = await api.getStagingTree('st-2', rpc);
    expect(tree.files).toEqual([{ path: 'index.ts', size: 10 }]);
    const file = await api.getStagingFile('st-2', 'index.ts', rpc);
    expect(file).toEqual({ path: 'index.ts', content: 'export {}' });
    // 内容缺失兜底空串（人审只读面不因缺字段崩）
    const blank = await api.getStagingFile('st-2', 'x', rec({ 'plugin/staging-file': {} }).rpc);
    expect(blank.content).toBe('');
  });
});

describe('pluginApi · 卸载与会话链', () => {
  it('uninstallPlugin 透传统计 backupDir；unloadSessionPlugin 走 plugin/unload', async () => {
    const { rpc, calls } = rec({
      'plugin/uninstall': { uninstalled: { backupDir: 'C:/backup/p1' } },
      'plugin/unload': { ok: true },
    });
    const r = await api.uninstallPlugin('p1', rpc);
    expect(r).toEqual({ success: true, backupDir: 'C:/backup/p1' });
    expect(calls[0].params).toEqual({ name: 'p1' });
    expect(await api.unloadSessionPlugin('sess', rpc)).toEqual({ success: true });
    expect(calls[1].params).toEqual({ name: 'sess' });
    // 无备份目录 → 键缺省（不是空串占位）
    const nb = await api.uninstallPlugin('p2', rec({ 'plugin/uninstall': { uninstalled: {} } }).rpc);
    expect(nb).toEqual({ success: true });
    expect('backupDir' in nb).toBe(false);
  });
});

describe('pluginApi · 包面直连（cr-1681：插件库 已安装 / 待审 / 健康对账）', () => {
  it('getInstalled：安装记录原形直传 + 非隔离 / 高危 UI 透传 + warnings', async () => {
    const { rpc } = rec({
      'plugin/installed': {
        installed: [{
          manifest: { name: 'p1', version: '1.0.0', description: 'd', ui: { isolated: false, slots: ['perspective', 'made-up'] } },
          dir: 'p1', owner: 'host', permissions: ['fs', 'network'], hash: 'h1', installedAt: '2026-12-09T01:02:03Z',
        }],
        warnings: ['w1'],
      },
    });
    const r = await api.getInstalled(rpc);
    expect(r.installed[0]).toMatchObject({
      manifest: { name: 'p1', version: '1.0.0' }, permissions: ['fs', 'network'], hash: 'h1',
      uiNonIsolated: true, uiHighRiskSlots: ['perspective'],
    });
    expect(r.warnings).toEqual(['w1']);
    // 无 UI 声明 → 键缺省（不写 false / 空数组占位）
    const plain = await api.getInstalled(rec({ 'plugin/installed': { installed: [{ manifest: { name: 'p2', version: '1' }, permissions: [] }] } }).rpc);
    expect('uiNonIsolated' in plain.installed[0]).toBe(false);
    expect('uiHighRiskSlots' in plain.installed[0]).toBe(false);
  });

  it('getStaging：暂存记录原形直传（来源锚定 / 申请权限 / 供给面）；缺字段兜底空数组', async () => {
    const { rpc } = rec({
      'plugin/staging-list': {
        staging: [{
          id: 'st-1', manifest: { name: 'p1', version: '1.0.0', description: 'd', provides: { tools: ['t1'] } },
          hash: 'h1', owner: 'aiji', createdAt: '2026-12-09T00:00:00Z', requiredGrants: ['network'],
          source: { kind: 'tarball', spec: 'npm:p1@1.0.0' },
        }],
      },
    });
    const r = await api.getStaging(rpc);
    expect(r.staging[0]).toMatchObject({
      id: 'st-1', requiredGrants: ['network'], manifest: { provides: { tools: ['t1'] } }, source: { spec: 'npm:p1@1.0.0' },
    });
    expect(await api.getStaging(rec({ 'plugin/staging-list': {} }).rpc)).toEqual({ staging: [] });
  });

  it('getHealth：健康对账透传；缺面容忍为空（包卡不出健康徽章，不阻断）', async () => {
    const { rpc, calls } = rec({
      'plugin/healthz': { entries: [{ name: 'p1', registered: true, loadDisabled: true, issues: ['装载熔断（连续失败停用）'] }], warnings: [] },
    });
    const r = await api.getHealth(rpc);
    expect(r.entries[0]).toMatchObject({ name: 'p1', loadDisabled: true });
    expect(await api.getHealth(rec({}).rpc)).toEqual({ entries: [], warnings: [] });
    expect(calls.map((c) => c.method)).toEqual(['plugin/healthz']);
  });
});

describe('pluginApi · getCatalog 高危/非隔离透传（highRiskOf 回归锁）', () => {  it('manifest.ui.slots 含未收录 id 不崩（cr-328 可选链断根——五源合成不再被单个脏 manifest 拖崩）', async () => {
    const { rpc } = rec({
      'plugin/loaded': {
        loaded: [{ name: 'dirty', manifest: { name: 'dirty', ui: { isolated: false, slots: ['perspective', 'made-up-slot'] } } }],
      },
      'plugin/installed': { installed: [] },
      'tools/list': { tools: [] },
    });
    const cat = await api.getCatalog(rpc); // 修复前：此处 TypeError（读 undefined.highRisk）
    const p = cat.plugins.find((x) => x.name === 'dirty')!;
    expect(p.uiNonIsolated).toBe(true);
    expect(p.uiHighRiskSlots).toEqual(['perspective']); // 收录高危项保留，未收录 id 静默过滤
  });
});

describe('pluginApi · 基座装配面（cr-1682：行目录 / 用户层 / 界面行 / Agent 装配）', () => {
  it('getBaseCatalog / getWebuiRows / listAgents：直传 + 缺字段兜底', async () => {
    const { rpc } = rec({
      'base/catalog': { rows: [{ id: 'browser', tree: 'shell', zone: 'capability', requires: ['tools'], path: 'packages/ac-web-tools' }], warnings: ['w'] },
      'webui/rows': { rows: [{ id: 'todo', pkg: 'packages/ac-client-ui-todo', factory: true, disabled: false, installed: false }] },
      'agents/list': { agents: [{ id: 'a1', name: '甲' }] },
    });
    expect((await api.getBaseCatalog(rpc)).rows[0]).toMatchObject({ id: 'browser', zone: 'capability', requires: ['tools'] });
    expect((await api.getWebuiRows(rpc)).rows[0]).toMatchObject({ id: 'todo', factory: true });
    expect((await api.listAgents(rpc)).agents).toEqual([{ id: 'a1', name: '甲' }]);
    expect(await api.getBaseCatalog(rec({ 'base/catalog': {} }).rpc)).toEqual({ rows: [], warnings: [] });
  });

  it('getLayer / setLayer：proc 参数 + 层全文直传 + 回包兜底', async () => {
    const { rpc, calls } = rec({
      'base/layer-get': { entries: [{ id: 'browser', disabled: true, except: ['dev-1'] }], file: 'profile/shell.patch.yml', warnings: [] },
      'base/layer-set': { entries: [{ id: 'browser', disabled: true }], file: 'profile/shell.patch.yml' },
    });
    const got = await api.getLayer(rpc, 'shell');
    expect(got.entries[0]).toEqual({ id: 'browser', disabled: true, except: ['dev-1'] });
    expect(calls[0]!.params).toEqual({ proc: 'shell' });
    const set = await api.setLayer(rpc, 'webui', [{ id: 'todo', disabled: true }]);
    expect(calls[1]!.params).toEqual({ proc: 'webui', entries: [{ id: 'todo', disabled: true }] });
    expect(set.warnings).toEqual([]); // 回包缺 warnings 兜底
    expect(await api.getLayer(rec({ 'base/layer-get': {} }).rpc, 'host')).toEqual({ entries: [], file: '', warnings: [] });
  });

  it('getAgentAssembly：tools.include = 菜单行 id；settings.configs = 差异层；工具目录归一', async () => {
    const { rpc, calls } = rec({
      'agents/assembly': {
        assembly: {
          tools: { include: ['tools', 'fs-tools', 'browser'], enabled: ['read'], catalog: [{ name: 'read', owner: 'ac-fs-tools' }, { name: 'glob' }] },
          settings: { configs: { browser: { level: 'observe' } } },
        },
      },
      'agents/assembly/update': {},
    });
    const a = await api.getAgentAssembly(rpc, 'dev-1');
    expect(calls[0]!.params).toEqual({ agentId: 'dev-1' });
    expect(a.rows).toEqual(['tools', 'fs-tools', 'browser']);
    expect(a.settings).toEqual({ browser: { level: 'observe' } });
    expect(a.tools).toEqual([{ name: 'read', owner: 'ac-fs-tools' }, { name: 'glob' }]);
    // 写口透传 patch 形状后回读
    const w = await api.setAgentAssembly(rpc, 'dev-1', { rows: { include: ['tools'] }, settings: { browser: null } });
    expect(calls[1]!.params).toEqual({ agentId: 'dev-1', patch: { rows: { include: ['tools'] }, settings: { browser: null } } });
    expect(w.rows).toEqual(['tools', 'fs-tools', 'browser']); // mock 回包同形
  });

  it('getGlobalSettings：config.get → settings 对象；非对象兜底空', async () => {
    expect(await api.getGlobalSettings(rec({ 'config/get': { config: { settings: { browser: { level: 'full' } } } } }).rpc)).toEqual({ browser: { level: 'full' } });
    expect(await api.getGlobalSettings(rec({ 'config/get': { config: { settings: 'x' } } }).rpc)).toEqual({});
  });
});
