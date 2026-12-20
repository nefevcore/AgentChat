// ============================================================
// deliver-webui-channel.test.ts —— conversation/deliver 对 WebUI 运营者通道判定会话的分流（cr-1898）
//
// channel:webui：webui 通道的判定会话发言走入站链（inbound.deliverInbound——登记配对 + 判定信
// 带入站锚，判定者 dispatch 即进账），不直投 run；普通会话 / inbound 行缺席 / 非判定会话 →
// 直投（payload 形态与 cr-1889 一致：meta.origin 恒 'direct'）。
// 桩 web 面捕获 RPC 处理器 + user.send 捕获 options。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { makeWebApiRow } from '../src/web-api.ts';
import type { Context } from '@agentchat/cordis';

const ROOT = path.join('sandbox', 'test-deliver-webui-channel-' + process.pid);
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });

interface Sent { agentId: string; options: Record<string, unknown> | undefined }

/** 桩 ctx：webServer 只接 registerRpc；ctx.get('inbound') 回给定的 inbound 服务面（undefined = 行缺席） */
function mount(inbound: unknown): { deliver: (p: unknown) => Promise<unknown>; sends: Sent[] } {
  const sends: Sent[] = [];
  const handlers = new Map<string, (p: unknown) => unknown>();
  const plugin = makeWebApiRow({
    user: {
      send: async (agentId: string, _text: string, options?: Record<string, unknown>) => {
        sends.push({ agentId, options });
        return { uuid: typeof options?.uuid === 'string' ? options.uuid : 'u', dispatched: [] };
      },
      writeOutbound: async () => { throw new Error('不该触达'); },
    },
    dataRoot: ROOT,
  });
  (plugin as { apply(ctx: Context): void }).apply({
    get: (key: string) => (key === 'inbound' ? inbound : undefined),
    webServer: { registerRpc: (m: string, h: (p: unknown) => unknown) => { handlers.set(m, h); }, route: () => {} },
  } as unknown as Context);
  return { deliver: (p) => Promise.resolve(handlers.get('conversation/deliver')!(p)), sends };
}

describe('conversation/deliver × channel:webui（cr-1898）', () => {
  it('webui 判定会话 → deliverInbound（不直投，回执 uuid = 会话）；普通会话 → 直投 run；inbound 缺席 → 直投', async () => {
    const delivered: Array<[string, Record<string, unknown>]> = [];
    const a = mount({
      isWebuiReception: (cid: string) => cid === 'recep-webui',
      deliverInbound: async (text: string, options: Record<string, unknown>) => { delivered.push([text, options]); return true; },
    });
    const r = await a.deliver({ agentId: 'admin', message: '整理周报派给 X', conversationId: 'recep-webui', requestId: 'u-1' }) as { kind: string; uuid: string };
    expect(r).toEqual({ kind: 'run', uuid: 'recep-webui' });
    expect(delivered).toEqual([['整理周报派给 X', { msgId: 'u-1' }]]);
    expect(a.sends).toHaveLength(0);
    await a.deliver({ agentId: 'admin', message: '普通会话', conversationId: 'plain-1' });
    expect(a.sends).toHaveLength(1);
    expect(a.sends[0]!.options).toMatchObject({ uuid: 'plain-1', origin: 'direct' });
    const b = mount(undefined);
    await b.deliver({ agentId: 'admin', message: 'x', conversationId: 'recep-webui' });
    expect(b.sends).toHaveLength(1);
    // deliverInbound 回 false（通道停用 / 临时不可用）→ 回落直投
    const c = mount({ isWebuiReception: () => true, deliverInbound: async () => false });
    await c.deliver({ agentId: 'admin', message: 'y', conversationId: 'recep-webui' });
    expect(c.sends).toHaveLength(1);
  });
});
