// ============================================================
// ac-client-ui-conversation/tests/notify-prefs.test.ts ——
// 通知偏好（cr-2160 / R9）：localStorage 读写 + 壳桥原生状态回填与镜像。
// ============================================================
import { describe, it, expect, beforeEach, vi } from 'vitest';

function makeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    map: m,
  };
}

let storage: ReturnType<typeof makeStorage>;
let calls: Array<{ type: string; data?: Record<string, unknown> }>;

beforeEach(() => {
  storage = makeStorage();
  calls = [];
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  const win: Record<string, unknown> = {
    AgentChatShell: {
      post(raw: string): string {
        const env = JSON.parse(raw) as { id?: string; type: string; data?: Record<string, unknown> };
        calls.push(env);
        if (env.type === 'shell/handshake') {
          return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { version: 1, caps: ['ready', 'theme', 'notify'] } });
        }
        if (env.type === 'shell/state-get') {
          const key = String(env.data?.key ?? '');
          const values: Record<string, string> = { notifyEnabled: '0', notifyHideContent: '1' };
          const value = values[key];
          return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { ok: true, key, ...(value !== undefined ? { value } : {}) } });
        }
        return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { ok: true } });
      },
    },
  };
  (globalThis as unknown as { window: unknown }).window = win;
  vi.resetModules();
});

describe('notifyPrefs（cr-2160 / R9）', () => {
  it('缺省 enabled=true / hideContent=false；save 写 localStorage 并镜像原生状态', async () => {
    storage.setItem('agentchat.notify.enabled', '1');
    storage.setItem('agentchat.notify.hideContent', '0');
    const mod = await import('../client/notifyPrefs.ts');
    expect(mod.loadNotifyPrefs()).toEqual({ enabled: true, hideContent: false });
    mod.saveNotifyPrefs({ enabled: false, hideContent: true });
    expect(storage.getItem('agentchat.notify.enabled')).toBe('0');
    expect(storage.getItem('agentchat.notify.hideContent')).toBe('1');
    const sets = calls.filter((c) => c.type === 'shell/state-set');
    expect(sets.some((c) => c.data?.key === 'notifyEnabled' && c.data?.value === '0')).toBe(true);
    expect(sets.some((c) => c.data?.key === 'notifyHideContent' && c.data?.value === '1')).toBe(true);
    expect(mod.loadNotifyPrefs()).toEqual({ enabled: false, hideContent: true });
  });

  it('localStorage 缺席时从原生按宿主状态回填并落 localStorage', async () => {
    const mod = await import('../client/notifyPrefs.ts');
    expect(mod.loadNotifyPrefs()).toEqual({ enabled: false, hideContent: true });
    expect(storage.getItem('agentchat.notify.enabled')).toBe('0');
    expect(storage.getItem('agentchat.notify.hideContent')).toBe('1');
  });
});
