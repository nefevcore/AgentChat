// ============================================================
// notify-bridge-shell.test.ts —— 壳桥事件化通知优先（cr-2146）
// 桥可用时 notifyUser 走 shell/notify 直推，不写旧队列（不置 dirty）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';

type Win = {
  AgentChatShell?: { post(raw: string): string };
  __agentchatNotifyQueue?: Array<{ title: string; body: string; tag: string }>;
  __agentchatNotifyDirty?: boolean;
};

let mod: typeof import('../client/notifyBridge.ts');
let win: Win;
let posted: Array<{ type: string; data?: Record<string, unknown> }>;

beforeAll(async () => {
  posted = [];
  win = {
    AgentChatShell: {
      post(raw: string): string {
        const env = JSON.parse(raw) as { id?: string; type: string; data?: Record<string, unknown> };
        posted.push(env);
        if (env.type === 'shell/handshake') {
          return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { version: 1, caps: ['notify'] } });
        }
        return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { ok: true } });
      },
    },
  };
  (globalThis as unknown as { window: unknown }).window = win;
  mod = await import('../client/notifyBridge.ts');
});

describe('notifyBridge：壳桥事件直推', () => {
  it('桥握手成功 → shell/notify 直推，不落旧队列', () => {
    mod.notifyUser({ title: '甲', body: '在吗', tag: 'pair:alpha|user' });
    const call = posted.filter((p) => p.type === 'shell/notify').at(-1);
    expect(call?.data).toEqual({ title: '甲', body: '在吗', tag: 'pair:alpha|user' });
    expect(win.__agentchatNotifyQueue ?? []).toHaveLength(0);
    expect(win.__agentchatNotifyDirty ?? false).toBe(false);
  });
});
