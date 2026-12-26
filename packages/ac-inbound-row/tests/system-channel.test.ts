// ============================================================
// ac-inbound-row/tests/system-channel.test.ts —— 系统内部源虚拟通道（cr-2015）
//
// deliverSystem 入站链（ac-alerts 告警枢轴的入站口）：判定信 origin inbound → 判定者、
// meta 带入站锚（alerts b-<msgId>）、配对登记来源 = alerts × system、判定文案系统分支
//（dispatch_task / resolve_alert 在场性决定提示）；同 msgId 幂等；通道缺席 false；
// systemChannelReady；allowFrom 缺省。fake postOffice + 可选能力面桩（不起真壳）。
// 数据根恒 sandbox。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context, Service } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import { isEventEnvelope } from 'ac-envelope-core';
import { InboundService, type PostOfficeLike } from '../src/service.ts';
import { SYSTEM_ADAPTER_ID, SYSTEM_SENDER_ID } from '../src/system-adapter.ts';

const ROOT = path.join('sandbox', 'test-inbound-system-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

async function waitUntil(pred: () => boolean, timeoutMs = 3_000, pollMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

class FakePostOffice implements PostOfficeLike {
  readonly dispatched: Array<Record<string, unknown>> = [];
  async dispatch(envelope: unknown): Promise<unknown> {
    this.dispatched.push(envelope as Record<string, unknown>);
    return [{ to: 'x', channel: 'outbox', ack: { ack: 'ok', fresh: true } }];
  }
}

interface Harness { ctx: Context; svc: InboundService; po: FakePostOffice; dispose(): Promise<void> }

/** system 通道（告警枢轴入站口；窗口 0 = 立即投递，合并另有专测） */
const SYSTEM_CHANNEL = { id: 'alerts', adapter: SYSTEM_ADAPTER_ID, mergeWindowMs: 0 };

/** 裸 Context 装入向行：判定者 admin 低权在场；tools 给定 = 注册能力面桩（dispatch_task / resolve_alert 在场性） */
async function boot(channels: Array<Record<string, unknown>>, tools?: string[]): Promise<Harness> {
  const po = new FakePostOffice();
  const ctx = new Context();
  const fibers: Array<{ dispose(): Promise<void> }> = [];
  fibers.push(ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } }));
  fibers.push(ctx.plugin(class extends InboundService { constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po }); } }));
  if (tools !== undefined) {
    fibers.push(ctx.plugin(class extends Service {
      constructor(c: Context) { super(c, 'hostFaceRegistry'); }
      contract() { return { tools: tools.map((n) => ({ name: n })) }; }
    }));
  }
  await Promise.all(fibers);
  (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: { agentId: 'admin' }, channels });
  return { ctx, svc: ctx.get('inbound') as InboundService, po, dispose: async () => { for (const fb of [...fibers].reverse()) await fb.dispose(); } };
}

const textOf = (e: unknown): string => String((e as { text?: unknown })?.text ?? '');

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
});
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('system 通道 · deliverSystem 入站链（cr-2015）', () => {
  it('判定信 origin inbound → 判定者：系统分支文案（dispatch_task + resolve_alert 在场）+ 告警正文；meta 带入站锚；配对登记 alerts × system', async () => {
    const h = await boot([SYSTEM_CHANNEL], ['dispatch_task', 'resolve_alert']);
    expect(h.svc.adapterIds()).toContain(SYSTEM_ADAPTER_ID);
    expect(h.svc.systemChannelReady()).toBe(true);
    expect(await h.svc.deliverSystem('[系统告警 #1] run 异常中止 · a1\nalert_id=al-1', { msgId: 'alert-al-1-0' })).toBe(true);
    await waitUntil(() => h.po.dispatched.length === 1);
    const env = h.po.dispatched[0]!;
    expect(isEventEnvelope(env)).toBe(true);
    expect(env).toMatchObject({ to: 'admin', origin: 'inbound' });
    expect((env.payload as { meta: Record<string, unknown> }).meta.inboundRequestId).toBe('alertsb-alert-al-1-0');
    const text = textOf(env);
    expect(text).toContain('[入向消息 · alerts] 来自 系统告警枢轴(' + SYSTEM_SENDER_ID + ')');
    expect(text).toContain('[系统告警 #1] run 异常中止 · a1');
    expect(text).toContain('本条来自系统告警枢轴');
    expect(text).toContain('由你判断交给谁处理');
    expect(text).toContain('resolve_alert{alert_id} 登记闭卷');
    expect(text).toContain('不要向来源提问');
    expect(h.svc.pairings()[0]).toMatchObject({
      requestId: 'alertsb-alert-al-1-0', source: { channel: 'alerts', openid: SYSTEM_SENDER_ID }, status: 'pending',
    });
    await h.dispose();
  });

  it('提示按工具在场性（cr-1419 同款）：dispatch_task 缺席 → 直接作答分支；resolve_alert 缺席 → 不提登记', async () => {
    // 按 requestId 取对应判定信（同测试内二次装配会经 recoverBuffers 重投上个装配未绑 run 的缓冲条目——
    // 窗口 0 的直投不回收缓冲，属既有行为）
    const letterOf = (h: Harness, requestId: string): string | undefined =>
      h.po.dispatched.map(textOf).find((t) => t.includes('requestId = ' + requestId));
    const bare = await boot([SYSTEM_CHANNEL]);
    expect(await bare.svc.deliverSystem('x', { msgId: 'm-1' })).toBe(true);
    await waitUntil(() => letterOf(bare, 'alertsb-m-1') !== undefined);
    expect(letterOf(bare, 'alertsb-m-1')).toContain('本条来自系统告警枢轴。本次未装配任务分派能力');
    await bare.dispose();
    const noResolve = await boot([SYSTEM_CHANNEL], ['dispatch_task']);
    await noResolve.svc.deliverSystem('x', { msgId: 'm-2' });
    await waitUntil(() => letterOf(noResolve, 'alertsb-m-2') !== undefined);
    const text = letterOf(noResolve, 'alertsb-m-2')!;
    expect(text).toContain('由你判断交给谁处理');
    expect(text).not.toContain('resolve_alert{');
    await noResolve.dispose();
  });

  it('同 msgId 重投幂等（配对表去重——配对条目 1、判定信 1）', async () => {
    const h = await boot([SYSTEM_CHANNEL]);
    await h.svc.deliverSystem('a', { msgId: 'm-1' });
    await waitUntil(() => h.po.dispatched.length === 1);
    expect(await h.svc.deliverSystem('a', { msgId: 'm-1' })).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.po.dispatched).toHaveLength(1);
    expect(h.svc.pairings()).toHaveLength(1);
    await h.dispose();
  });

  it('allowFrom 缺省 = [system]（入口封闭）；显式 allowFrom 不含 system → 白名单丢弃（通道在场仍受理，零判定信）', async () => {
    const strict = await boot([{ ...SYSTEM_CHANNEL, allowFrom: ['someone-else'] }]);
    expect(await strict.svc.deliverSystem('a', { msgId: 'm-2' })).toBe(true); // 受理 = 通道在场；丢弃在 onInbound 内（info 日志）
    await new Promise((r) => setTimeout(r, 30));
    expect(strict.po.dispatched).toHaveLength(0);
    expect(strict.svc.pairings()).toHaveLength(0);
    await strict.dispose();
  });

  it('system 通道未配置 → deliverSystem false / systemChannelReady false（其他通道照常）', async () => {
    const h = await boot([{ id: 'webui', adapter: 'webui', allowFrom: ['operator'] }]);
    expect(h.svc.systemChannelReady()).toBe(false);
    expect(await h.svc.deliverSystem('x', { msgId: 'm' })).toBe(false);
    expect(h.po.dispatched).toHaveLength(0);
    await h.dispose();
  });
});