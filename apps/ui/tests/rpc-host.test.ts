// ============================================================
// rpc-host.test.ts —— RpcHostService 全量对账转发（cr-1996）
//
// 回归锁：ctx.rpc 是 RpcHostService（逐方法转发到 wire），不是 wire 本体——
// cr-1996 首版只在 wire 加 reconcile，服务壳未转发，refreshPage 的
// `rpc.reconcile?.()` 静默 no-op（可选链掩盖缺席，typecheck 不报；运行时
// 冒烟才抓到：右键刷新只发了首屏 + 名册五帧）。本件锁：服务面 reconcile
// 必达 wire；桩无 reconcile 时 no-op 不抛。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import { Context } from '@agentchat/cordis';
import type { RpcClientFace } from 'ac-client-runtime';
import { makeRpcHostPlugin, type RpcWire } from '../client/rpc-host.ts';

type WireStub = RpcWire & { reconcile?: ReturnType<typeof vi.fn> };

function wireStub(withReconcile: boolean): WireStub {
  const disposer = (): (() => void) => () => undefined;
  const stub = {
    call: vi.fn(() => Promise.resolve({})),
    onEvent: vi.fn(disposer()),
    onOpen: vi.fn(disposer()),
    onAck: vi.fn(disposer()),
    onClose: vi.fn(disposer()),
    onEpoch: vi.fn(disposer()),
    connected: vi.fn(() => true),
    ...(withReconcile ? { reconcile: vi.fn() } : {}),
  };
  return stub as unknown as WireStub;
}

async function bootRpc(wire: RpcWire): Promise<RpcClientFace> {
  const ctx = new Context();
  const plug = ctx.plugin as unknown as (p: unknown) => Promise<unknown>;
  await plug(makeRpcHostPlugin(wire));
  return (ctx as unknown as { get(name: string): unknown }).get('rpc') as RpcClientFace;
}

describe('RpcHostService · reconcile 转发（cr-1996）', () => {
  it('ctx.rpc.reconcile() → wire.reconcile()', async () => {
    const wire = wireStub(true);
    const rpc = await bootRpc(wire);
    rpc.reconcile?.();
    expect(wire.reconcile).toHaveBeenCalledTimes(1);
  });

  it('wire 无 reconcile（测试桩）→ no-op 不抛', async () => {
    const rpc = await bootRpc(wireStub(false));
    expect(() => rpc.reconcile?.()).not.toThrow();
  });
});
