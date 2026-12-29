// ============================================================
// e2e-row-lifecycle.test.ts —— 入向通道行在真宿主的装配与启动链
//
// 配置真实通道后，通道是否被装配进 runtimes、判定 Agent 存在性校验是否拦、热重载是否生效。
// 用 fake 适配器（不触网），凭据内联。数据根恒 sandbox/（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import { InboundService } from 'ac-inbound-row';
import type { ChannelAdapter } from 'ac-inbound-core';

const ROOT = path.join('sandbox', 'test-inbound-e2e-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));
beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

class FakeAdapter implements ChannelAdapter {
  readonly id = 'fake';
  onMessage: ((m: never) => void) | null = null;
  started = false;
  readonly sent: Array<{ to: string; text: string }> = [];
  async start(opts: { onMessage: (m: never) => void }): Promise<void> { this.onMessage = opts.onMessage; this.started = true; }
  async send(to: { id: string }, text: string): Promise<{ ok: boolean }> { this.sent.push({ to: to.id, text }); return { ok: true }; }
  stop(): void { this.started = false; }
}

async function boot(over: Record<string, unknown> = {}) {
  const adapter = new FakeAdapter();
  const ctx = new Context();
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => adapter } }); }
  });
  await Promise.all([f1, f2]);
  return {
    ctx, adapter,
    svc: ctx.get('inbound') as InboundService,
    setInbound: (v: unknown) => (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', v),
    async dispose() { await f2.dispose(); await f1.dispose(); },
    ...over,
  };
}

/** 全局判定职位块 */
const RECEPTION = { agentId: 'admin' };
const CHANNEL = {
  id: 'qq', adapter: 'fake', allowFrom: ['u1'],
  credentials: { appId: 'a', clientSecret: 'b' },
  route: { allowedTargets: '*', templates: {} },
};

describe('入向通道行：配置 → 启动链', () => {
  it('判定 Agent 在场 → 通道真实启动（适配器 started）', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
    const h = await boot();
    try {
      h.setInbound({ reception: RECEPTION, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.started).toBe(true);
      const st = h.svc.status();
      expect(st).toHaveLength(1);
      expect(st[0].id).toBe('qq');
      expect(st[0].receptionAgentId).toBe('admin');
    } finally { await h.dispose(); }
  });

  it('判定 Agent 含工作类行 → 通道照启（工具面由系统固化，与行集无关，cr-2169）', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['fs-tools', 'shell-tools'] } });
    const h = await boot();
    try {
      h.setInbound({ reception: RECEPTION, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.started).toBe(true);
      expect(h.svc.status()).toHaveLength(1);
    } finally { await h.dispose(); }
  });

  it('判定 Agent 不存在 → 通道拒启（适配器从未启动；fail-closed 不变）', async () => {
    const h = await boot();
    try {
      h.setInbound({ reception: { agentId: 'ghost' }, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.adapter.started).toBe(false);
      expect(h.svc.status()).toHaveLength(0);
    } finally { await h.dispose(); }
  });

  it('适配器工厂返回 null（凭据不可用形态）→ 通道不启动', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends InboundService {
      constructor(c: Context) { super(c, { dataRoot: ROOT, adapterFactories: { fake: () => null } }); }
    });
    await Promise.all([f1, f2]);
    try {
      (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: RECEPTION, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect((ctx.get('inbound') as InboundService).status()).toHaveLength(0);
    } finally { await f2.dispose(); await f1.dispose(); }
  });

  it('热重载：改配置后通道随 + 停', async () => {
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
    const h = await boot();
    try {
      h.setInbound({ reception: RECEPTION, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.status()).toHaveLength(1);
      // 停用
      h.setInbound({ reception: RECEPTION, channels: [{ ...CHANNEL, enabled: false }] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.status()).toHaveLength(0);
      expect(h.adapter.started).toBe(false);
      // 再启用
      h.setInbound({ reception: RECEPTION, channels: [CHANNEL] });
      await new Promise((r) => setTimeout(r, 80));
      expect(h.svc.status()).toHaveLength(1);
      expect(h.adapter.started).toBe(true);
    } finally { await h.dispose(); }
  });
});
