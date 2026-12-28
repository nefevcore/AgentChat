// ============================================================
// ac-client-ui-remote/tests/*-row.test.ts —— 前端行宿主半边契约测试
// 图成员 = 行存在性；本面锁「装载/卸载零副作用 + extension 自述形状」。
//
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Context, type Fiber } from '@agentchat/cordis';
import * as row from '../src/index.ts';

async function loadRow(ctx: Context): Promise<Fiber> {
  const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<Fiber> & Fiber;
  return plug(row, undefined);
}

describe('ac-client-ui-remote 宿主半边（零功能行）', () => {
  it('行装载/卸载零副作用（apply 空实现，无宿主面注册）', async () => {
    const ctx = new Context();
    const fiber = await loadRow(ctx);
    await fiber.dispose();
  });

  it('extension 自述形状（extension-catalog 聚合面契约）', () => {
    expect(row.extension.name).toBe(row.extension.name.trim());
    expect(row.extension.label.length).toBeGreaterThan(0);
    expect(row.extension.automatic).toBe(true);
  });

  it('设备页接入审计查询面 remote/audit（cr-2161 / S1）', () => {
    const src = readFileSync(new URL('../client/RemoteDevices.vue', import.meta.url), 'utf8');
    expect(src).toContain("rpc.call<{ entries: AuditEntry[] }>('remote/audit'");
    expect(src).toContain('设备审计');
  });
});
