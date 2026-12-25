// ============================================================
// adapter-registry.test.ts —— 适配器注册面（cr-1913 入向通道适配器扩展点）：
//   · ctx.inbound.registerAdapter：重名 fail-loud / 注册即起等它的通道 /
//     注册方 fiber dispose → 撤注册 + 用它的通道停掉（不留悬空运行时）；
//   · 未知 adapter：boot 期 fail-loud（构造 throw）+ 文案指路「装提供该适配器
//     的插件」；热更期 error + 通道跳过续命；
//   · 内置 qqbot / webui 是同一注册面的第一个提供者（adapterIds 可见）。
// 数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import type { ChannelAdapter, ChannelStartOptions, Recipient } from 'ac-inbound-core';
import { InboundService, type PostOfficeLike } from '../src/service.ts';

const ROOT = path.join('sandbox', 'test-inbound-adapter-registry-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

/** 最小 fake 适配器：记 started / stopped */
class FakeAdapter implements ChannelAdapter {
  readonly id: string;
  started = false;
  stopped = 0;
  constructor(id: string) { this.id = id; }
  async start(_o: ChannelStartOptions): Promise<void> { this.started = true; }
  stop(): void { this.started = false; this.stopped += 1; }
  async send(to: Recipient, text: string): Promise<{ ok: boolean }> { void to; void text; return { ok: true }; }
}

class FakePostOffice implements PostOfficeLike {
  async dispatch(): Promise<unknown> { return [{ to: 'x', channel: 'direct', ack: { ack: 'ok', fresh: true } }]; }
}

const RECEPTION_ROWS = { include: ['host-face-client'] };
const baseConfig = (adapter: string) => ({
  reception: { agentId: 'admin' },
  channels: [{ id: 'c1', adapter, allowFrom: ['u1'], mergeWindowMs: 0, digestMode: 'off', route: { allowedTargets: '*', templates: {} } }],
});

/** 装 config + inbound 行；config 可预置（先写后装——boot 期判定用） */
async function bootWith(preConfig?: unknown): Promise<{ ctx: Context; svc: InboundService; dispose(): Promise<void> }> {
  writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
  const ctx = new Context();
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  await f1;
  if (preConfig !== undefined) (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', preConfig);
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: new FakePostOffice() }); }
  });
  await f2;
  return { ctx, svc: ctx.get('inbound') as InboundService, async dispose() { await f2.dispose(); await f1.dispose(); } };
}

const runningIds = (svc: InboundService): string[] => (svc.status() as Array<{ id: string }>).map((s) => s.id);

describe('registerAdapter 注册面（cr-1913）', () => {
  it('内置 qqbot / webui / system 经同一注册面在场（adapterIds 可见；system = 系统内部源通道，cr-2015）；重名 fail-loud 不覆盖', async () => {
    const h = await bootWith();
    expect(h.svc.adapterIds().sort()).toEqual(['qqbot', 'system', 'webui']);
    expect(() => h.svc.registerAdapter('qqbot', () => new FakeAdapter('x'))).toThrow(/已注册/);
    expect(() => h.svc.registerAdapter('system', () => new FakeAdapter('x'))).toThrow(/已注册/);
    expect(() => h.svc.registerAdapter('', () => new FakeAdapter('x'))).toThrow(/不得为空/);
    // 第三方先注册者保留：后来者撞名被拒
    h.svc.registerAdapter('third-a', () => new FakeAdapter('third-a'));
    expect(() => h.svc.registerAdapter('third-a', () => new FakeAdapter('third-a'))).toThrow(/已注册/);
    expect(h.svc.adapterIds()).toContain('third-a');
    await h.dispose();
  });

  it('注册即生效：配置里等该适配器的通道立刻起；注册方 fiber dispose → 撤注册 + 通道停', async () => {
    // 先只配 webui 通道（合法），再以子 fiber 形态注册 third 并补配置
    const h = await bootWith({
      reception: { agentId: 'admin' },
      channels: [{ id: 'w', adapter: 'webui', allowFrom: ['operator'], route: { allowedTargets: '*', templates: {} } }],
    });
    const adapter = new FakeAdapter('third');
    const pluginFiber = h.ctx.plugin({
      name: 'my-adapter-plugin',
      apply(c: Context) {
        c.get('inbound').registerAdapter('third', () => adapter);
      },
    });
    await pluginFiber;
    expect(h.svc.adapterIds()).toContain('third');
    // 补通道配置 → 热更起通道
    (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: { agentId: 'admin' },
      channels: [
        { id: 'w', adapter: 'webui', allowFrom: ['operator'], route: { allowedTargets: '*', templates: {} } },
        { id: 't', adapter: 'third', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} } },
      ],
    });
    expect(runningIds(h.svc)).toEqual(['w', 't']);
    expect(adapter.started).toBe(true);
    // 注册方卸载 → 撤注册 + 用它的通道停掉；webui 不受影响
    await pluginFiber.dispose();
    expect(h.svc.adapterIds()).not.toContain('third');
    expect(runningIds(h.svc)).toEqual(['w']);
    expect(adapter.started).toBe(false);
    await h.dispose();
  });

  it('注册时已有通道在等它（此前因未知跳过）→ 注册即起', async () => {
    // 热更进一个未知 adapter 的通道（boot 已过 → error + 跳过续命）
    const h = await bootWith({ reception: { agentId: 'admin' }, channels: [] });
    (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: { agentId: 'admin' },
      channels: [{ id: 'late', adapter: 'late-one', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} } }],
    });
    expect(runningIds(h.svc)).toEqual([]);
    const adapter = new FakeAdapter('late-one');
    h.svc.registerAdapter('late-one', () => adapter);
    expect(runningIds(h.svc)).toEqual(['late']);
    expect(adapter.started).toBe(true);
    await h.dispose();
  });
});

describe('未知 adapter（cr-1913：fail-loud 指路）', () => {
  it('boot 收束（settleAdapters）：仍未知 → throw（宿主装配终检拦），文案含已注册清单 + 指路装插件', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    await f1;
    (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', baseConfig('wecom'));
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: new FakePostOffice() }); }
    });
    // 构造期不判死（宿主面插件行晚于行构造注册是常态；Service 子类构造 throw 会留
    // 半初始化实例——cr-1913 e2e 实锤）；settleAdapters 收束时仍未知才 throw → 宿主
    // 装配终检拦。一次 try/catch 取 message 再断言（对同一 Fiber 多次 expect.rejects
    // 会触发 vitest pretty-format 对 thenable 的格式化崩溃）
    await f2;
    const svc = ctx.get('inbound') as InboundService;
    expect(runningIds(svc)).toEqual([]);
    let message = '';
    try { svc.settleAdapters(); } catch (err) { message = err instanceof Error ? err.message : String(err); }
    expect(message).toMatch(/适配器未知：wecom/);
    expect(message).toMatch(/已注册：/);
    expect(message).toMatch(/qqbot/);
    expect(message).toMatch(/webui/);
    expect(message).toMatch(/provides\.inboundAdapters 含 "wecom"/);
    await f1.dispose();
  });



  it('热更期：error + 通道跳过续命（不炸已运行通道），已注册的照常', async () => {
    const h = await bootWith({
      reception: { agentId: 'admin' },
      channels: [{ id: 'w', adapter: 'webui', allowFrom: ['operator'], route: { allowedTargets: '*', templates: {} } }],
    });
    (h.ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', {
      reception: { agentId: 'admin' },
      channels: [
        { id: 'w', adapter: 'webui', allowFrom: ['operator'], route: { allowedTargets: '*', templates: {} } },
        { id: 'bad', adapter: 'nope', allowFrom: ['u1'], route: { allowedTargets: '*', templates: {} } },
      ],
    });
    expect(runningIds(h.svc)).toEqual(['w']);
    expect(h.svc.adapterIds()).not.toContain('nope');
    await h.dispose();
  });
});
