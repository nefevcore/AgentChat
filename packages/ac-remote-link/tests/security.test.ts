// ============================================================
// ac-remote-link/tests/security.test.ts —— S1 剩余（cr-2156）：
// 30 天不活跃判定 / 审计查询面 / 登录与新设备提醒（排除触发者）/
// 高风险方法拒转复核（config/plugin/rows/market/monitor restart）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@agentchat/cordis';
import { apply } from '../src/index.ts';
import type { DeviceRegistry } from '../src/device-registry.ts';
import { isInactiveDevice, appendAudit, INACTIVE_DEVICE_DAYS } from '../src/audit.ts';

const DAY = 24 * 60 * 60 * 1000;

function boot(root: string) {
  const ctx = new Context();
  const rpcs = new Map<string, (params: unknown) => unknown>();
  ctx.provide('webServer', {
    registerRpc: (name: string, handler: (params: unknown) => unknown) => { rpcs.set(name, handler); },
    callRpc: async () => ({}),
    ready: async () => 0,
  });
  apply(ctx, { root, relayUrl: 'wss://fake.relay', autoReconnect: false } as never);
  const svc = ctx.remoteLink as unknown as {
    registry: DeviceRegistry;
    testInjectConnection: (id: string, conn: unknown) => void;
    handleDevicePayload: (deviceId: string, payload: unknown) => void;
  };
  return { ctx, rpcs, svc };
}

describe('isInactiveDevice：30 天不活跃复审', () => {
  it('阈值边界 / lastSeenAt 优先 / 回落 pairedAt / 缺时间视为不活跃', () => {
    expect(INACTIVE_DEVICE_DAYS).toBe(30);
    const now = 100 * DAY;
    expect(isInactiveDevice({ lastSeenAt: now - 29 * DAY, pairedAt: now - 60 * DAY }, now)).toBe(false);
    expect(isInactiveDevice({ lastSeenAt: now - 31 * DAY, pairedAt: now - 60 * DAY }, now)).toBe(true);
    expect(isInactiveDevice({ pairedAt: now - 31 * DAY }, now)).toBe(true);
    expect(isInactiveDevice({ pairedAt: now - 1 * DAY }, now)).toBe(false);
    expect(isInactiveDevice({}, now)).toBe(true);
  });
});

describe('审计查询面 + 不活跃标记 + 高风险拒转', () => {
  it('remote/audit 返回元数据；remote/devices 带 inactive；plugin/config 高风险方法拒转', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-security-'));
    appendAudit(root, { ts: 1, deviceId: 'd1', category: 'lifecycle', action: 'paired', ok: true });
    const { rpcs, svc } = boot(root);
    const auditRpc = rpcs.get('remote/audit');
    expect(auditRpc).toBeTruthy();
    const audit = auditRpc!({ limit: 10 }) as { entries: Array<{ action: string }> };
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0].action).toBe('paired');

    // 老设备（31 天未活跃）标记 inactive
    svc.registry.add({ id: 'old', name: '老手机', pubkey: 'k', scopes: ['read'], pairedAt: Date.now() - 40 * DAY, lastSeenAt: Date.now() - 31 * DAY });
    const devicesRpc = rpcs.get('remote/devices');
    const listed = devicesRpc!({}) as { devices: Array<{ id: string; inactive: boolean }> };
    expect(listed.devices.find((d) => d.id === 'old')?.inactive).toBe(true);

    // 高风险方法拒转：plugin/unload / config/set / rows/set 等返回错误应答
    const sent: Array<{ type: string; data: Record<string, unknown> }> = [];
    svc.testInjectConnection('old', {
      sendPayload: (p: unknown) => { sent.push(p as { type: string; data: Record<string, unknown> }); },
    } as never);
    svc.handleDevicePayload('old', { type: 'rpc/call', data: { method: 'plugin/unload', requestId: 'r1', params: {} } });
    svc.handleDevicePayload('old', { type: 'rpc/call', data: { method: 'config/set', requestId: 'r2', params: {} } });
    svc.handleDevicePayload('old', { type: 'rpc/call', data: { method: 'rows/set', requestId: 'r3', params: {} } });
    await new Promise((r) => setTimeout(r, 30));
    const results = sent.filter((f) => f.type === 'rpc/result');
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.data.ok).toBe(false);
      expect(String(r.data.error)).toContain('不允许远程调用');
    }
  });
});

describe('安全提醒：新设备配对/登录通知其他设备（排除触发者）', () => {
  it('device-online 发 remote/notify 给其他 read 设备，触发者自身不收', () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-security-notify-'));
    const { ctx, svc } = boot(root);
    svc.registry.add({ id: 'd1', name: '手机A', pubkey: 'k1', scopes: ['read'], pairedAt: 1 });
    svc.registry.add({ id: 'd2', name: '手机B', pubkey: 'k2', scopes: ['read'], pairedAt: 1 });
    const got1: string[] = [];
    const got2: Array<{ type: string; data: Record<string, unknown> }> = [];
    svc.testInjectConnection('d1', { sendPayload: (p: unknown) => { got1.push(JSON.stringify(p)); } } as never);
    svc.testInjectConnection('d2', { sendPayload: (p: unknown) => { got2.push(p as never); } } as never);
    (ctx.emit as (...a: unknown[]) => void)('remote/device-online', 'd1');
    expect(got1.some((s) => s.includes('security:online:d1'))).toBe(false);
    const notes = got2.filter((f) => f.type === 'remote/notify');
    expect(notes).toHaveLength(1);
    expect(notes[0].data).toMatchObject({ title: '设备登录提醒', kind: 'security', tag: 'security:online:d1' });
  });
});
