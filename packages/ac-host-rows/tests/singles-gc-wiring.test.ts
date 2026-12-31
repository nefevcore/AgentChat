// ============================================================
// singles-gc-wiring.test.ts —— 会话 GC 收集器的真 cordis 装配（cr-2232）
//   · singles 行对 gc 是可选依赖（scoped inject）：gc 行在场 → 收集器
//     sessions 在册；后到 → 自动补挂；摘除 → 撤登记；缺席 → 行照常激活
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber, type Plugin } from '@agentchat/cordis';
import { GcService } from 'ac-gc';
import { makeSinglesHostRow } from '../src/index.ts';

const ROOT = path.join('sandbox', 'test-singles-gc-wiring-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

class StubWebServer extends Service {
  readonly handlers = new Map<string, (params: unknown) => unknown>();
  constructor(ctx: Context) { super(ctx, 'webServer'); }
  broadcast(): void {}
  registerRpc(method: string, handler: (params: unknown) => unknown): () => void {
    this.handlers.set(method, handler);
    return this.ctx.fiber.effect(() => {
      this.handlers.set(method, handler);
      return () => { this.handlers.delete(method); };
    }, 'webServer.rpc(' + method + ')');
  }
}

/** 不调度（intervalMs 0）、不带内置媒体收集器——只验注册面 */
class TestGc extends GcService {
  constructor(ctx: Context) { super(ctx, { dataRoot: ROOT, intervalMs: 0, media: false } as never); }
}

describe('会话 GC 收集器装配（scoped inject 可选依赖）', () => {
  let fibers: Fiber[];
  afterEach(async () => { for (const f of fibers) await f.dispose(); });

  async function boot(): Promise<{ ctx: Context; web: StubWebServer }> {
    const ctx = new Context();
    fibers = [];
    const web = ctx.plugin(StubWebServer);
    await web;
    const singles = ctx.plugin(makeSinglesHostRow({ dataRoot: ROOT }) as unknown as Plugin);
    await singles;
    fibers.push(singles, web);
    return { ctx, web: ctx.get('webServer') as unknown as StubWebServer };
  }

  it('gc 行后到：singles 行先激活（RPC 在册），gc 服务出现即补挂 sessions 收集器；摘除即撤', async () => {
    const { ctx, web } = await boot();
    expect(web.handlers.has('singles/list')).toBe(true); // gc 缺席不阻激活
    const gcFiber = ctx.plugin(TestGc);
    await gcFiber;
    const svc = ctx.get('gc') as GcService;
    expect(svc.listCollectors()).toEqual(['sessions']); // 后到自动补挂
    await gcFiber.dispose();
    expect(svc.listCollectors()).toEqual([]); // 撤登记（收集器随 scoped fiber 归属）
  });

  it('gc 行先在：singles 行装配即在册；无 gc 行时注册 fiber 挂起不报错', async () => {
    const ctx = new Context();
    fibers = [];
    const gcFiber = ctx.plugin(TestGc);
    await gcFiber;
    const singles = ctx.plugin(makeSinglesHostRow({ dataRoot: ROOT }) as unknown as Plugin);
    await singles;
    const web = ctx.plugin(StubWebServer);
    await web;
    fibers.push(singles, gcFiber, web);
    expect((ctx.get('gc') as GcService).listCollectors()).toEqual(['sessions']);
    const off = new Context();
    const offWeb = off.plugin(StubWebServer);
    await offWeb;
    const offSingles = off.plugin(makeSinglesHostRow({ dataRoot: ROOT }) as unknown as Plugin);
    await offSingles;
    expect((off.get('webServer') as unknown as StubWebServer).handlers.has('singles/list')).toBe(true);
    await offSingles.dispose();
    await offWeb.dispose();
  });
});
