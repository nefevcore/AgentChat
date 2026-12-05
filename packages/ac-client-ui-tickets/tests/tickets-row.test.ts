// ============================================================
// ac-client-ui-tickets/tests/tickets-row.test.ts —— 前端行宿主半边验收
//
// 零功能化形态（图成员 = 行存在性）：锁「装载/卸载零副作用 + extension
// 自述形状」；client 半边的席位贡献由 apps/ui 的 vue-tsc 与构建期席面对账覆盖。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as row from '../src/index.ts';

async function loadRow(ctx: Context): Promise<Fiber> {
  const plug = ctx.plugin as unknown as (p: unknown, c?: unknown) => Promise<Fiber> & Fiber;
  return plug(row, undefined);
}

describe('cr-1605 B5 · ac-client-ui-tickets 宿主半边（零功能行）', () => {
  it('行装载/卸载零副作用（apply 空实现，无宿主面注册）', async () => {
    const ctx = new Context();
    const fiber = await loadRow(ctx);
    await fiber.dispose();
  });

  it('extension 自述形状（extension-catalog 聚合面契约）', () => {
    expect(row.extension.name).toBe('ui-tickets');
    expect(row.extension.label.length).toBeGreaterThan(0);
    expect(row.extension.automatic).toBe(true);
  });
});
