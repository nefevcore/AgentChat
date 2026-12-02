// ============================================================
// 装卸请求受理面单测（cr-553；cr-1175 批 2 起服务帧 plugin.request）：
// installFromDir 免审三态 / uninstall 永久卸载 → 回执信 + 续跑信投递。
// 数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, FiberStates, Service, type Fiber } from '@agentchat/cordis';
import { makePluginRegistryRow, PluginRegistryHostService } from '../src/index.ts';
import { HostServiceDesk } from '../src/service-desk.ts';
import { isEventEnvelope, type AnyEnvelope } from 'ac-envelope-core';

const ROOT = path.join('sandbox', 'test-plugin-req-' + process.pid);
const SRC = path.join('sandbox', 'test-plugin-req-src-' + process.pid);

function writeCatalog(root: string): string {
  const file = path.join(root, 'row-catalog.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    rows: [
      { id: 'backup', tree: 'host', role: '数据轴备份' },
    ],
  }, null, 2) + '\n', 'utf-8');
  return file;
}

function makePluginDir(name: string, rows: unknown[] = []): string {
  const dir = path.resolve(SRC, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    name, version: '1.0.0', entry: 'index.ts', permissions: ['fs'], rows,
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

interface RpcHandler { (params?: unknown, caller?: unknown): unknown; }

class StubWebServer extends Service {
  readonly handlers = new Map<string, RpcHandler>();
  constructor(ctx: Context) { super(ctx, 'webServer'); }
  registerRpc(method: string, handler: RpcHandler) {
    this.handlers.set(method, handler);
  }
  broadcast(): void { /* 本面不断言帧 */ }
}

/** plugin.request 服务帧 response（cr-1520 批 E：结构化回执随 response 返回——不再投 receipt 信封） */
type Receipt = { subject: string; ok: boolean; idempotent?: boolean; backupDir?: string };
const call = async (h: Awaited<ReturnType<typeof boot>>, payload: unknown): Promise<Receipt> => {
  const ack = await h.call(payload) as { ok: boolean; result?: { applied?: boolean; receipt?: Receipt } };
  expect(ack.ok).toBe(true);
  expect(ack.result?.applied).toBe(true);
  expect(ack.result?.receipt).toBeDefined();
  return ack.result!.receipt!;
};

/** 邮局桩：只捕获 dispatch（续跑事件信封投递面） */
class StubPostOffice {
  readonly dispatched: AnyEnvelope[] = [];
  async dispatch(env: AnyEnvelope): Promise<{ to: string }> {
    this.dispatched.push(env);
    return { to: env.to };
  }
}

async function boot(po: StubPostOffice) {
  const ctx = new Context();
  const webFiber = ctx.plugin(class extends StubWebServer { constructor(c: Context) { super(c); } });
  await webFiber;
  const desk = new HostServiceDesk();
  const fiber = ctx.plugin(makePluginRegistryRow({
    dataRoot: ROOT,
    catalogFile: path.join(ROOT, 'row-catalog.json'),
    desk,
    postOffice: po,
  }));
  await fiber;
  expect(fiber.state).toBe(FiberStates.ACTIVE);
  const call = (payload: unknown) => desk.handle({ svc: 'plugin.request', reqId: 'test-req', payload }, null);
  return {
    call,
    po,
    registry: (ctx as unknown as { pluginRegistry: PluginRegistryHostService }).pluginRegistry,
    fibers: [fiber, webFiber] as Fiber[],
    async dispose() {
      for (const f of [fiber, webFiber]) if (f.uid !== null) await f.dispose();
    },
  };
}

describe('装卸请求受理面（cr-553；cr-1175 起服务帧）', () => {
  it('install：免审安装全链——安装态写入 + 行集现算可见 + 回执 + 续跑信', async () => {
    const dir = makePluginDir('dev-hello', [{ id: 'dev-hello-row', tools: ['dev_hello'] }]);
    const po = new StubPostOffice();
    const h = await boot(po);
    // 发起方沙箱形态：files/<agentId>/ 下相对目录（宿主受理面按此基准解析）
    const sandboxDir = path.join(ROOT, 'files', 'creator-1', 'dev-hello');
    fs.mkdirSync(path.dirname(sandboxDir), { recursive: true });
    fs.cpSync(dir, sandboxDir, { recursive: true });
    const receipt = await call(h, { action: 'install', dir: 'dev-hello', conversationId: 'user~creator-1', agent: 'creator-1' });
    // 安装态 + 行集现算可见
    expect(h.registry.listInstalled().map((r) => r.manifest.name)).toContain('dev-hello');
    expect(h.registry.pluginRows().rows.map((r) => r.id)).toContain('dev-hello-row');
    // 回执随 response 结构化返回（名称/版本/生效轴——工具卡可直接显示）
    expect(receipt.subject).toBe('plugin-installed');
    expect(receipt.ok).toBe(true);
    // 只投一信：续跑（cr-1520 C9：事件信封——无 sender / kind；origin=plugin；text 本体字段）
    expect(po.dispatched).toHaveLength(1);
    const retrigger = po.dispatched[0]!;
    expect(isEventEnvelope(retrigger)).toBe(true);
    expect(retrigger.requestId).toMatch(/^retrigger-plugin-/);
    expect(retrigger.to).toBe('creator-1');
    expect((retrigger as { text: string }).text).toContain('dev-hello');
    await h.dispose();
  });

  it('install 幂等：同 name+version 同内容 → idempotent 回执不重装', async () => {
    const dir = makePluginDir('dev-hello', [{ id: 'dev-hello-row', tools: ['dev_hello'] }]);
    const po = new StubPostOffice();
    const h = await boot(po);
    await call(h, { action: 'install', dir, conversationId: 'user~creator-1', agent: 'creator-1' });
    po.dispatched.length = 0;
    const receipt = await call(h, { action: 'install', dir, conversationId: 'user~creator-1', agent: 'creator-1' });
    expect(receipt.idempotent).toBe(true);
    expect(receipt.subject).toBe('plugin-installed');
    await h.dispose();
  });

  it('install 拒收线：manifest 缺席 → rejected 回执 + 续跑含修复方向', async () => {
    const po = new StubPostOffice();
    const h = await boot(po);
    const receipt = await call(h, { action: 'install', dir: path.join(SRC, 'no-such'), conversationId: 'user~creator-1', agent: 'creator-1' });
    expect(receipt.subject).toBe('plugin-rejected');
    expect(receipt.ok).toBe(false);
    const retrigger = po.dispatched.find((e) => isEventEnvelope(e))!;
    expect((retrigger as { text: string }).text).toContain('未完成');
    await h.dispose();
  });

  it('uninstall：永久卸载——行集条目剔除 + backupDir 回执', async () => {
    const dir = makePluginDir('dev-hello', [{ id: 'dev-hello-row', tools: ['dev_hello'] }]);
    const po = new StubPostOffice();
    const h = await boot(po);
    await h.registry.installFromDir(dir, 'creator-1');
    expect(h.registry.pluginRows().rows.map((r) => r.id)).toContain('dev-hello-row');
    po.dispatched.length = 0;
    const receipt = await call(h, { action: 'uninstall', name: 'dev-hello', conversationId: 'user~creator-1', agent: 'creator-1' });
    expect(h.registry.listInstalled().map((r) => r.manifest.name)).not.toContain('dev-hello');
    expect(h.registry.pluginRows().rows.map((r) => r.id)).not.toContain('dev-hello-row');
    expect(receipt.subject).toBe('plugin-uninstalled');
    expect(receipt.backupDir).toBeDefined();
    await h.dispose();
  });
});
