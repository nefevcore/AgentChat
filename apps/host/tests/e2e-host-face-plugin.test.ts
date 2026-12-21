// ============================================================
// e2e-host-face-plugin.test.ts —— 宿主面插件行 × 真宿主 boot（cr-1913）
//
// 验收主线：第三方示例插件（测试用假入向适配器）——
//   manifest 声明 permissions:['host'] + provides.inboundAdapters + rows ——
//   经 staging 人审（grants 含 host）安装 → 宿主 boot 把它当 host 树行动态
//   装载 → 插件 apply 内 ctx.inbound.registerAdapter 注册适配器 → 配置里
//   adapter 指向它的通道随 reload 启动；偏好停用 / 免审安装两条拒绝路径。
//
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { bootHost, type HostBootResult } from '../boot.ts';
import { writeAgentConfig } from 'ac-agents-core';

const HERE = path.resolve(__dirname, '../../..');
const CATALOG = path.join(HERE, 'apps/catalog/row-catalog.json');
const ROOT = path.join(HERE, 'sandbox', 'host-face-plugin-test-' + process.pid);
const SRC = path.join(HERE, 'sandbox', 'host-face-plugin-src-' + process.pid);
let host: HostBootResult | null = null;

afterEach(async () => {
  if (host !== null) { await host.close(); host = null; }
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
});

/** 假适配器示例插件源目录（manifest 形态；声明 host + inboundAdapters + 一条宿主行） */
function writeAdapterPlugin(name: string, adapterId: string, permissions: string[] = ['host']): string {
  const dir = path.join(SRC, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    name, version: '0.1.0', entry: 'index.ts',
    permissions,
    provides: { inboundAdapters: [adapterId] },
    rows: [{ id: name, requires: ['inbound'], description: '测试用假入向适配器（cr-1913 e2e）' }],
  }, null, 2));
  // 入口：向 inbound 注册面注册假适配器（经 ctx.get 软取——壳里没有 inbound 时零操作）
  fs.writeFileSync(path.join(dir, 'index.ts'), [
    'export function apply(ctx) {',
    '  const inbound = ctx.get("inbound", false);',
    '  if (!inbound) return;',
    '  inbound.registerAdapter(' + JSON.stringify(adapterId) + ', (cfg) => ({',
    '    id: ' + JSON.stringify(adapterId) + ',',
    '    async start(opts) { opts.log("fake adapter up: " + cfg.id); },',
    '    stop() {},',
    '    async send() { return { ok: true }; },',
    '  }));',
    '}',
    '',
  ].join('\n'));
  return dir;
}

/** 判定 Agent（低权）+ 一条用假适配器的通道 */
function writeInboundConfig(adapterId: string): void {
  writeAgentConfig(ROOT, { id: 'admin', name: '判定', model: 'mock', rows: { include: ['host-face-client'] } });
  fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({
    inbound: {
      reception: { agentId: 'admin' },
      channels: [{ id: 'fake-ch', adapter: adapterId, allowFrom: ['u1'], mergeWindowMs: 0, route: { allowedTargets: '*', templates: {} } }],
    },
  }, null, 2));
}

interface InboundFace {
  adapterIds(): string[];
  status(): Array<{ id: string; running: boolean }>;
}
interface RegistryFace {
  stage(dir: string, owner: string): Promise<{ id: string }>;
  approve(id: string, grants?: unknown): Promise<unknown>;
  installFromDir(dir: string, owner: string): Promise<{ status: string; error?: string }>;
  pluginRows(): { rows: Array<{ id: string; tree: string }>; warnings: string[] };
}

/** 先 boot 一次空宿主拿到 pluginRegistry 服务做安装（stage/approve 是宿主行服务面） */
async function withRegistry<T>(fn: (reg: RegistryFace) => Promise<T>): Promise<T> {
  fs.mkdirSync(ROOT, { recursive: true });
  const h = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
  try {
    const reg = h.ctx.get('pluginRegistry', false) as RegistryFace;
    return await fn(reg);
  } finally {
    await h.close();
  }
}

describe('宿主面插件行 × 真宿主 boot（cr-1913）', () => {
  it('主链：人审授予 host 的适配器插件 → 宿主装载 → registerAdapter → 通道启动；偏好停用即不装', async () => {
    const src = writeAdapterPlugin('my-fake-adapter', 'fake');
    // ① 安装：stage → 人审 approve（grants 含 host）→ installed.yml + registry 快照
    await withRegistry(async (reg) => {
      const staged = await reg.stage(src, 'host');
      await reg.approve(staged.id, ['host']);
      const view = reg.pluginRows();
      expect(view.rows).toEqual([expect.objectContaining({ id: 'my-fake-adapter', tree: 'host' })]);
      expect(view.warnings).toEqual([]);
    });
    // ② 配置通道用 fake 适配器 → 宿主 boot
    writeInboundConfig('fake');
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    expect(host.fibers.some((f) => f.name === 'my-fake-adapter')).toBe(true);
    const inbound = host.ctx.get('inbound', false) as InboundFace;
    expect(inbound.adapterIds()).toEqual(expect.arrayContaining(['qqbot', 'webui', 'fake']));
    expect(inbound.status().map((s) => s.id)).toEqual(['fake-ch']);
  }, 90_000);

  it('免审安装路径（installFromDir）对 host 信任位恒拒 → 不落 installed；装了但未授予 host 的也不进宿主', async () => {
    const src = writeAdapterPlugin('my-fake-adapter', 'fake');
    await withRegistry(async (reg) => {
      const denied = await reg.installFromDir(src, 'some-agent');
      expect(denied.status).toBe('rejected');
      expect(denied.error).toContain('人签');
      expect(reg.pluginRows().rows).toEqual([]);
      // 人审路径对声明 host 的包同样不允许「不勾 host 就装」——声明即必授予，无中间态
      const staged = await reg.stage(src, 'host');
      await expect(reg.approve(staged.id, [])).rejects.toThrow(/未授予的权限：host/);
    });
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ inbound: { reception: { agentId: 'admin' }, channels: [] } }));
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    // 宿主没有装载该插件行（未授予 host = 不进宿主菜单）
    expect(host.fibers.some((f) => f.name === 'my-fake-adapter')).toBe(false);
  }, 90_000);

  it('偏好停用（host-rows.json disabled）→ 插件行不装，宿主照常起', async () => {
    const src = writeAdapterPlugin('my-fake-adapter', 'fake');
    await withRegistry(async (reg) => {
      const staged = await reg.stage(src, 'host');
      await reg.approve(staged.id, ['host']);
    });
    fs.writeFileSync(path.join(ROOT, 'host-rows.json'), JSON.stringify([{ id: 'my-fake-adapter', disabled: true }]));
    // 不配通道（避免未知适配器 fail-loud 干扰本用例）
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ inbound: { reception: { agentId: 'admin' }, channels: [] } }));
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    expect(host.fibers.some((f) => f.name === 'my-fake-adapter')).toBe(false);
    expect((host.ctx.get('inbound', false) as InboundFace).adapterIds()).not.toContain('fake');
  }, 90_000);
});
