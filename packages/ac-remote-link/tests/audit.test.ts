// ============================================================
// ac-remote-link/tests/audit.test.ts —— 设备审计日志（S1 / cr-2150）
//   · 生命周期事件 + RPC 元数据入账；
//   · 不记 params / 返回值正文（隐私红线）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@agentchat/cordis';
import { apply } from '../src/index.ts';
import type { DeviceRegistry } from '../src/device-registry.ts';
import { appendAudit, auditCategoryOf, readAudit, remoteAuditFile } from '../src/audit.ts';

let root = '';
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('audit 纯函数', () => {
  it('append/read + 类别映射', () => {
    root = mkdtempSync(join(tmpdir(), 'ac-audit-'));
    appendAudit(root, { ts: 1, deviceId: 'd1', category: 'rpc', action: 'agents/list', ok: true, bytes: 10, ms: 3 });
    appendAudit(root, { ts: 2, deviceId: 'd1', category: 'http', action: 'http/read', ok: false, reason: 'error' });
    const rows = readAudit(root);
    expect(rows).toHaveLength(2);
    expect(rows[0].action).toBe('agents/list');
    expect(rows[1].ok).toBe(false);
    expect(auditCategoryOf('http/read')).toBe('http');
    expect(auditCategoryOf('session/history')).toBe('rpc');
  });
});

describe('RemoteLinkService 审计接线', () => {
  it('RPC 成功/失败 + 生命周期事件入账，且不含正文/参数', async () => {
    root = mkdtempSync(join(tmpdir(), 'ac-audit-svc-'));
    const ctx = new Context();
    ctx.provide('webServer', {
      registerRpc: () => {},
      callRpc: async (method: string, params?: unknown) => {
        if (method === 'secret/method') return { secret: 'TOP-SECRET-RESULT', params };
        throw new Error('TOP-SECRET-ERROR-BODY');
      },
      ready: async () => 0,
    });
    apply(ctx, { root, relayUrl: 'wss://fake.relay', autoReconnect: false } as never);
    const svc = ctx.remoteLink as unknown as {
      registry: DeviceRegistry;
      testInjectConnection: (id: string, conn: unknown) => void;
      handleDevicePayload: (deviceId: string, payload: unknown) => void;
    };
    svc.registry.add({ id: 'd1', name: 'n', pubkey: 'k', scopes: ['read'], pairedAt: 0 });
    const sent: string[] = [];
    svc.testInjectConnection('d1', {
      sendPayload: (p: unknown) => { sent.push(JSON.stringify(p)); },
    } as never);

    svc.handleDevicePayload('d1', {
      type: 'rpc/call',
      data: { method: 'secret/method', requestId: 'r1', params: { password: 'TOP-SECRET-PARAM' } },
    });
    svc.handleDevicePayload('d1', {
      type: 'rpc/call',
      data: { method: 'boom/method', requestId: 'r2', params: {} },
    });
    (ctx.emit as (...a: unknown[]) => void)('remote/device-online', 'd1');
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.length).toBeGreaterThanOrEqual(2);

    const rows = readAudit(root);
    const rpcOk = rows.find((r) => r.action === 'secret/method');
    expect(rpcOk).toMatchObject({ deviceId: 'd1', category: 'rpc', ok: true });
    expect(typeof rpcOk?.ms).toBe('number');
    expect(rpcOk?.bytes).toBeGreaterThan(0);
    const rpcErr = rows.find((r) => r.action === 'boom/method');
    expect(rpcErr).toMatchObject({ category: 'rpc', ok: false, reason: 'error' });
    expect(rows.find((r) => r.action === 'online')).toMatchObject({ category: 'lifecycle', ok: true });

    const raw = readFileSync(remoteAuditFile(root), 'utf8');
    expect(raw).not.toContain('TOP-SECRET');
    expect(raw).not.toContain('password');
  });
});
