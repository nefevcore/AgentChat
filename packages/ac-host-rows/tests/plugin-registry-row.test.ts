// ============================================================
// 宿主 plugin-registry 行单测（cr-543）：装载裁决（install = 授权动作 →
// installed 登记 + 行集现算视图）+ 熔断闸门（壳侧回报 → 行集剔除）+
// 行集偏好急救 + staging 人审链路。数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, FiberStates, Service, type Fiber } from '@agentchat/cordis';
import { makePluginRegistryRow, PluginRegistryHostService } from '../src/index.ts';

const ROOT = path.join('sandbox', 'test-host-plugin-registry-' + process.pid);
const SRC = path.join('sandbox', 'test-host-plugin-src-' + process.pid);

/** 最小出厂目录（撞名对账用：backup 为出厂宿主行） */
function writeCatalog(root: string): string {
  const file = path.join(root, 'row-catalog.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    rows: [
      { id: 'backup', tree: 'host', description: '数据轴备份' },
      { id: 'usage', tree: 'host', description: '计费聚合' },
    ],
  }, null, 2) + '\n', 'utf-8');
  return file;
}

/** 造插件源目录（manifest.rows 声明行集条目） */
function makePluginDir(name: string, rows: unknown[], extra: Record<string, unknown> = {}): string {
  const dir = path.join(SRC, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    name,
    version: '1.0.0',
    entry: 'index.ts',
    permissions: ['fs'],
    rows,
    ...extra,
  }, null, 2) + '\n', 'utf-8');
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export function apply(): void { /* demo */ }\n', 'utf-8');
  return dir;
}

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.mkdirSync(SRC, { recursive: true });
  writeCatalog(ROOT);
});
afterEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
});

interface RpcHandler {
  (params?: unknown, caller?: unknown): unknown;
}

/** webServer 捕获桩：只承载本行用到的 registerRpc / broadcast 契约面 */
class StubWebServer extends Service {
  readonly handlers = new Map<string, RpcHandler>();
  readonly frames: Array<{ type: string; data?: unknown }> = [];
  constructor(ctx: Context) {
    super(ctx, 'webServer');
  }
  registerRpc(method: string, handler: RpcHandler) {
    if (this.handlers.has(method)) throw new Error('rpc 已注册: ' + method);
    this.handlers.set(method, handler);
    return this.ctx.fiber.effect(() => {
      this.handlers.set(method, handler);
      return () => { this.handlers.delete(method); };
    }, 'webServer.rpc(' + method + ')');
  }
  broadcast(type: string, data?: unknown): void {
    this.frames.push({ type, data });
  }
  async call(method: string, params?: unknown): Promise<unknown> {
    const handler = this.handlers.get(method);
    if (handler === undefined) throw new Error('unknown method: ' + method);
    return handler(params, {});
  }
}

/** 装配：webServer 桩先行（本行 inject ['webServer']），行 fiber 断言 ACTIVE */
async function boot() {
  const ctx = new Context();
  const webFiber = ctx.plugin(class extends StubWebServer { constructor(c: Context) { super(c); } });
  await webFiber;
  const fiber = ctx.plugin(makePluginRegistryRow({ dataRoot: ROOT, catalogFile: path.join(ROOT, 'row-catalog.json') }));
  await fiber;
  expect(fiber.state).toBe(FiberStates.ACTIVE);
  return {
    web: (ctx as unknown as { webServer: StubWebServer }).webServer,
    registry: (ctx as unknown as { pluginRegistry: PluginRegistryHostService }).pluginRegistry,
    fibers: [webFiber, fiber] as Fiber[],
    async dispose() {
      for (const f of [fiber, webFiber]) if (f.uid !== null) await f.dispose();
    },
  };
}

describe('宿主 plugin-registry 行（装载裁决 + 编排）', () => {
  it('staging 人审全链：stage → 暂存清单/只读代理 → approve → 安装态 + 插件行集物化', async () => {
    const h = await boot();
    try {
      const dir = makePluginDir('demo-plugin', [{ id: 'demo-tools', tools: ['demo_hello'], description: '演示工具行' }]); // tools 声明容忍忽略（cr-1022 批2 派生词退役）
      const staging = await h.registry.stage(dir, 'user');
      expect(staging.manifest.name).toBe('demo-plugin');
      expect(h.registry.stagingRecords().map((r) => r.id)).toEqual([staging.id]);
      // 人审只读代理（未审副本可读，安装前绝不下发）
      expect(h.registry.stagingFiles(staging.id).map((f) => f.path)).toContain('manifest.json');
      expect(h.registry.stagingFile(staging.id, 'manifest.json').content).toContain('demo-plugin');

      const approved = await h.registry.approve(staging.id);
      expect(approved.approved.manifest.version).toBe('1.0.0');
      expect(h.registry.stagingRecords()).toEqual([]);
      // 安装目录 = 插件库根下 <name>（client manifest 注入的扫描源）
      expect(fs.existsSync(path.join(ROOT, 'plugins', 'demo-plugin', 'manifest.json'))).toBe(true);
      // 插件行集条目：树归属恒 shell + 路径恒安装目录（单源）
      expect(approved.rows).toEqual([{
        id: 'demo-tools',
        tree: 'shell',
        description: '演示工具行',
        path: path.join(path.resolve(ROOT), 'plugins', 'demo-plugin'),
      }]);
      // 行集现算视图与回执一致（cr-1001 镜像退役——纯现算，无文件物化）
      expect(h.registry.pluginRows().rows).toEqual(approved.rows);
      // 装载裁决：已安装可装；未安装不可装（fail-closed）
      expect(h.registry.canLoad('demo-plugin')).toBe(true);
      expect(h.registry.canLoad('ghost')).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  it('撞名出厂行丢弃（保留字护栏）+ 非法行条目告警跳过', async () => {
    const h = await boot();
    try {
      const dir = makePluginDir('clash-plugin', [
        { id: 'backup', tools: ['hijack'] },
        { id: 'Bad Id', tools: ['x'] },
        { id: 'clash-tools', tools: ['clash_hello'] },
      ]);
      const staging = await h.registry.stage(dir, 'user');
      const approved = await h.registry.approve(staging.id);
      expect(approved.rows.map((r) => r.id)).toEqual(['clash-tools']);
      expect(approved.warnings.join('\n')).toMatch(/撞名/);
      expect(approved.warnings.join('\n')).toMatch(/id 非法/);
    } finally {
      await h.dispose();
    }
  });

  it('熔断闸门：装载失败回报 ×3 → 熔断 → 行集剔除；清记录恢复', async () => {
    const h = await boot();
    try {
      const dir = makePluginDir('fragile-plugin', [{ id: 'fragile-tools', tools: ['fragile_hello'] }]);
      const staging = await h.registry.stage(dir, 'user');
      await h.registry.approve(staging.id);
      expect(h.registry.pluginRows().rows.map((r) => r.id)).toEqual(['fragile-tools']);

      const first = await h.registry.reportLoadFailure('fragile-plugin', 'import 失败：语法错');
      expect(first).toEqual({ disabled: false, count: 1 });
      await h.registry.reportLoadFailure('fragile-plugin', 'import 失败：语法错');
      const third = await h.registry.reportLoadFailure('fragile-plugin', 'import 失败：语法错');
      expect(third).toEqual({ disabled: true, count: 3 });
      // 熔断 = 行集条目剔除（fail-closed）+ 装载裁决拒绝
      expect(h.registry.canLoad('fragile-plugin')).toBe(false);
      expect(h.registry.pluginRows().rows).toEqual([]);
      expect(h.registry.loadHealth().disabled['fragile-plugin']).toBeTruthy();
      // 审计流水入账（install + load 失败）
      const audit = fs.readFileSync(path.join(ROOT, 'plugins', 'audit.jsonl'), 'utf-8');
      expect(audit).toContain('"event":"install"');
      expect(audit).toContain('"outcome":"disabled"');

      await h.registry.clearLoadHealthFor('fragile-plugin');
      expect(h.registry.pluginRows().rows.map((r) => r.id)).toEqual(['fragile-tools']);
    } finally {
      await h.dispose();
    }
  });

  it('卸载：安装态移除 + 行集条目撤销 + 旧目录进 .backup', async () => {
    const h = await boot();
    try {
      const dir = makePluginDir('gone-plugin', [{ id: 'gone-tools', tools: ['gone_hello'] }]);
      const staging = await h.registry.stage(dir, 'user');
      await h.registry.approve(staging.id);
      const uninstalled = await h.registry.uninstall('gone-plugin');
      expect(uninstalled.rows).toEqual([]);
      expect(h.registry.listInstalled()).toEqual([]);
      expect(uninstalled.backupDir !== undefined ? fs.existsSync(uninstalled.backupDir) : false).toBe(true);
      expect(h.registry.pluginRows().rows).toEqual([]);
    } finally {
      await h.dispose();
    }
  });

  it('行集偏好急救：rows/set 写偏好文件（只记差异）→ 视图合成 → reset 复位', async () => {
    const h = await boot();
    try {
      expect(h.registry.hostRows().rows.map((r) => r.id)).toEqual(['backup', 'usage']);
      const view = h.registry.setRowPreference('backup', true);
      // 全列出（含被停用行——急救面要能重新打开）
      expect(view.rows).toEqual([
        { id: 'backup', disabled: true, description: '数据轴备份' },
        { id: 'usage', disabled: false, description: '计费聚合' },
      ]);
      expect(h.registry.rowPreferences()).toEqual([{ id: 'backup', disabled: true }]);
      expect(fs.existsSync(path.join(ROOT, 'host-rows.json'))).toBe(true);
      // 复原 = 删条目（偏好文件只记差异，不留 disabled:false 噪声）
      h.registry.setRowPreference('backup', false);
      expect(h.registry.rowPreferences()).toEqual([]);
      expect(h.registry.hostRows().rows.map((r) => r.id)).toEqual(['backup', 'usage']);
      h.registry.setRowPreference('usage', true);
      expect(h.registry.resetRowPreferences().rows.map((r) => r.id)).toEqual(['backup', 'usage']);
      expect(h.registry.rowPreferences()).toEqual([]);
    } finally {
      await h.dispose();
    }
  });

  it('RPC 面在册 + 变更帧：安装广播 plugin/updated，行偏好恒冷生效', async () => {
    const h = await boot();
    try {
      expect([...h.web.handlers.keys()].sort()).toEqual([
        'base/catalog', 'base/layer-get', 'base/layer-set',
        'plugin/approve', 'plugin/healthz', 'plugin/installed', 'plugin/load-failure', 'plugin/load-health',
        'plugin/load-health-clear', 'plugin/permissions', 'plugin/reject', 'plugin/rows',
        'plugin/stage', 'plugin/staging-file', 'plugin/staging-files', 'plugin/staging-list',
        'plugin/uninstall', 'rows/list', 'rows/reset', 'rows/set',
      ]);
      const dir = makePluginDir('rpc-plugin', [{ id: 'rpc-tools', tools: ['rpc_hello'] }]);
      const staged = await h.web.call('plugin/stage', { dir, owner: 'user' }) as { staging: { id: string } };
      await h.web.call('plugin/approve', { id: staged.staging.id });
      // 安装 = 变更帧（前端 boot graph 重拉 diff——client manifest 注入面）
      expect(h.web.frames.map((frame) => frame.type)).toContain('plugin/updated');
      const installed = await h.web.call('plugin/installed') as { installed: unknown[]; rows: Array<{ id: string }> };
      expect(installed.installed.length).toBe(1);
      expect(installed.rows.map((row) => row.id)).toEqual(['rpc-tools']);

      const set = await h.web.call('rows/set', { id: 'backup', disabled: true }) as {
        state: string; restartRequired: boolean; rows: Array<{ id: string; disabled: boolean }>;
      };
      expect(set.state).toBe('written');
      // 恒冷生效（〈patch 机制退役〉——无热通道）
      expect(set.restartRequired).toBe(true);
      expect(set.rows.find((row) => row.id === 'backup')?.disabled).toBe(true);
      const health = await h.web.call('plugin/load-health') as { disabled: Record<string, unknown> };
      expect(health.disabled).toEqual({});
      const cleared = await h.web.call('rows/reset') as { state: string };
      expect(cleared.state).toBe('reset');
    } finally {
      await h.dispose();
    }
  });
});

describe('v2 统一安装器换轨（cr-903 批2 切片四）', () => {
  it('installFromDir：installed.yml 登记 + 回执带生效轴；healthz 对账零 issue；卸载对称', async () => {
    const h = await boot();
    try {
      const svc = h.registry;
      const src = path.join(ROOT, 'src-v2-pkg');
      fs.mkdirSync(src, { recursive: true });
      fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({
        name: 'dev-plugin-v2', version: '1.0.0',
        engines: { node: '>=20', agentchat: '^2' },
        ac: { permissions: ['fs'], provides: { tools: ['v2-tool'] } },
      }, null, 2));
      fs.writeFileSync(path.join(src, 'index.ts'), 'export const apply = () => {};');
      const result = await svc.installFromDir(src, 'agent-v2');
      expect(result.status).toBe('installed');
      if (result.status === 'installed') {
        expect(result.effective).toBe('live'); // 测试数据根无活壳
      }
      expect(fs.readFileSync(path.join(ROOT, 'profile', 'installed.yml'), 'utf-8')).toContain('dev-plugin-v2');
      const hz = (await h.web.call('plugin/healthz') as ReturnType<typeof svc.healthz>);
      const entry = hz.entries.find((e) => e.name === 'dev-plugin-v2');
      expect(entry?.issues).toEqual([]);
      await svc.uninstall('dev-plugin-v2');
      expect(fs.readFileSync(path.join(ROOT, 'profile', 'installed.yml'), 'utf-8')).not.toContain('dev-plugin-v2');
    } finally {
      await h.dispose();
    }
  });
});

describe('基座装配视图面（cr-1682：行目录字段透出 + 用户层读写）', () => {
  /** 出厂目录换成带 shell 双区行的样本（目录在 boot 后改写——base/catalog 现读） */
  function writeRichCatalog(): void {
    fs.writeFileSync(path.join(ROOT, 'row-catalog.json'), JSON.stringify({
      version: 1,
      rows: [
        { id: 'backup', tree: 'host', description: '数据轴备份' },
        { id: 'tools', tree: 'shell', zone: 'skeleton' },
        { id: 'browser', tree: 'shell', zone: 'capability', requires: ['tools'], path: 'packages/ac-web-tools', description: '浏览器' },
        { id: 'math', tree: 'shell', zone: 'capability' },
      ],
    }, null, 2) + '\n', 'utf-8');
  }

  it('base/catalog：出厂行 zone/requires/path 透传；第三方行带来源包名', async () => {
    const h = await boot();
    try {
      writeRichCatalog();
      const dir = makePluginDir('ext-pkg', [{ id: 'ext-tools', description: '第三方行' }]);
      const staging = await h.registry.stage(dir, 'user');
      await h.registry.approve(staging.id);
      const cat = await h.web.call('base/catalog') as { rows: Array<Record<string, unknown>>; warnings: string[] };
      expect(cat.rows.find((r) => r.id === 'browser')).toMatchObject({
        tree: 'shell', zone: 'capability', requires: ['tools'], path: 'packages/ac-web-tools',
      });
      expect(cat.rows.find((r) => r.id === 'ext-tools')!.plugin).toBe('ext-pkg');
      expect(cat.rows.find((r) => r.id === 'backup')).toMatchObject({ tree: 'host' });
    } finally {
      await h.dispose();
    }
  });

  it('用户层读写：停用 / 豁免 / config 落盘可读回；骨架行拒停；点名不在目录拒绝；层全文语义', async () => {
    const h = await boot();
    try {
      writeRichCatalog();
      const empty = await h.web.call('base/layer-get', { proc: 'shell' }) as { entries: unknown[]; file: string };
      expect(empty.entries).toEqual([]);
      expect(empty.file.endsWith('shell.patch.yml')).toBe(true);

      const written = await h.web.call('base/layer-set', {
        proc: 'shell',
        entries: [
          { id: 'browser', disabled: true, except: ['dev-1'] },
          { id: 'math', config: { profile: 'full' } },
        ],
      }) as { state: string; restartRequired: boolean; entries: Array<Record<string, unknown>> };
      expect(written.state).toBe('written');
      expect(written.restartRequired).toBe(true); // 恒冷生效——与 rows/* 同纪律
      expect(written.entries).toContainEqual({ id: 'browser', disabled: true, except: ['dev-1'] });
      expect(written.entries).toContainEqual({ id: 'math', config: { profile: 'full' } });
      // 盘上文件可被读回（与 agent.patch.yml 写侧同纪律：重写留一代备份）
      const text = fs.readFileSync(path.join(ROOT, 'profile', 'shell.patch.yml'), 'utf-8');
      expect(text).toContain('id: browser');
      expect(fs.existsSync(path.join(ROOT, 'profile', 'shell.patch.yml.bak'))).toBe(false); // 首写无备份源

      // 骨架行拒停（恒装面——写面 fail-loud，不让 UI 保存注定不生效的开关）
      await expect(h.web.call('base/layer-set', { proc: 'shell', entries: [{ id: 'tools', disabled: true }] }))
        .rejects.toThrow(/骨架行不可停用/);
      // 点名不在目录拒绝（定义入口禁入）
      await expect(h.web.call('base/layer-set', { proc: 'shell', entries: [{ id: 'ghost', disabled: true }] }))
        .rejects.toThrow(/不在 shell 基座目录/);
      await expect(h.web.call('base/layer-get', { proc: 'nope' })).rejects.toThrow(/proc/);
      // 整写：再写只带 math —— browser 条目消失（层全文语义）；重写留一代备份
      const again = await h.web.call('base/layer-set', { proc: 'shell', entries: [{ id: 'math' }] }) as { entries: unknown[] };
      expect(again.entries).toEqual([{ id: 'math' }]);
      expect(fs.readFileSync(path.join(ROOT, 'profile', 'shell.patch.yml.bak'), 'utf-8')).toContain('id: browser');
    } finally {
      await h.dispose();
    }
  });

  it('webui 层：合法集 = webui.yml 点名 ∪ installed；停用写入 webui.patch.yml', async () => {
    const h = await boot();
    try {
      fs.mkdirSync(path.join(ROOT, 'profile'), { recursive: true });
      fs.writeFileSync(
        path.join(ROOT, 'profile', 'webui.yml'),
        '# ac-base-version: 1\n- id: todo\n  name: link:packages/ac-client-ui-todo\n- id: settings\n  name: link:packages/ac-client-ui-settings\n',
        'utf-8',
      );
      const view = await h.web.call('base/layer-set', {
        proc: 'webui', entries: [{ id: 'todo', disabled: true }],
      }) as { entries: Array<Record<string, unknown>>; file: string };
      expect(view.entries).toEqual([{ id: 'todo', disabled: true }]);
      expect(view.file.endsWith('webui.patch.yml')).toBe(true);
      expect(fs.readFileSync(path.join(ROOT, 'profile', 'webui.patch.yml'), 'utf-8')).toContain('id: todo');
      await expect(h.web.call('base/layer-set', { proc: 'webui', entries: [{ id: 'not-a-row', disabled: true }] }))
        .rejects.toThrow(/不在 webui 基座目录/);
    } finally {
      await h.dispose();
    }
  });
});
