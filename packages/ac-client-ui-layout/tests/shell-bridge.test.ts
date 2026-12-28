// ============================================================
// ac-client-ui-layout/tests/shell-bridge.test.ts —— 移动壳桥浏览器侧运行时
// （cr-2146）：握手协商 / 通知直推 / 主题上报 / ready 事件 / native 事件消费 /
// 桥缺席静默降级。
// ============================================================
import { describe, it, expect, beforeAll, vi } from 'vitest';

type Posted = { v: number; id?: string; type: string; data?: Record<string, unknown> };

function makeEnv() {
  const calls: Posted[] = [];
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const ls = new Map<string, string>();
  const win: Record<string, unknown> = {
    AgentChatShell: {
      post(raw: string): string {
        const env = JSON.parse(raw) as Posted;
        calls.push(env);
        if (env.type === 'shell/handshake') {
          const versions = Array.isArray(env.data?.versions) ? env.data!.versions as number[] : [];
          if (!versions.includes(1)) {
            return JSON.stringify({ v: 1, id: env.id, type: 'shell/error', data: { code: 'unsupported-version' } });
          }
          return JSON.stringify({
            v: 1,
            id: env.id,
            type: 'shell/ack',
            data: { version: 1, caps: ['ready', 'theme', 'notify'], platform: 'android' },
          });
        }
        if (env.type === 'shell/state-get') {
          const key = String(env.data?.key ?? '');
          const values: Record<string, string> = {
            theme: 'dark',
            themeId: 'midnight',
            notifyEnabled: '1',
            notifyHideContent: '1',
            lastConversationId: 'single:s1',
            lastAgentId: 'alpha',
          };
          const value = values[key];
          return JSON.stringify({
            v: 1,
            id: env.id,
            type: 'shell/ack',
            data: { ok: true, key, ...(value !== undefined ? { value } : {}) },
          });
        }
        return JSON.stringify({ v: 1, id: env.id, type: 'shell/ack', data: { ok: true } });
      },
    },
    localStorage: {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => { ls.set(k, v); },
      removeItem: (k: string) => { ls.delete(k); },
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    document: {
      documentElement: {
        classList: { contains: (name: string) => name === 'dark' },
      },
    },
  };
  return { win, calls, listeners };
}

let env: ReturnType<typeof makeEnv>;
let mod: typeof import('../client/shellBridge.ts');

beforeAll(async () => {
  env = makeEnv();
  (globalThis as unknown as { window: unknown }).window = env.win;
  // ac-client-runtime 的 lastContext 持久化在模块装载时捕获 globalThis.localStorage
  (globalThis as unknown as { localStorage: unknown }).localStorage = env.win.localStorage;
  vi.resetModules();
  mod = await import('../client/shellBridge.ts');
});

describe('shellBridge 运行时（连接 native 注入接口）', () => {
  it('模块装载即握手（协商版本 + 能力）并同步当前主题', () => {
    const hs = env.calls.find((c) => c.type === 'shell/handshake');
    expect(hs).toBeTruthy();
    expect(mod.shellBridgeAvailable()).toBe(true);
    expect(mod.shellBridgeCaps()).toContain('notify');
    const theme = env.calls.find((c) => c.type === 'shell/theme');
    expect(theme?.data?.dark).toBe(true);
  });

  it('首次握手从原生按宿主状态恢复主题（localStorage 缺席时回填）', () => {
    const ls = env.win.localStorage as { getItem(k: string): string | null };
    expect(ls.getItem('agentchat.theme')).toBe('dark');
    expect(env.calls.some((c) => c.type === 'shell/state-get' && c.data?.key === 'theme')).toBe(true);
  });
  // 注：后续用例的 state-set 断言基于本文件 mock 的固定键值表

  it('首次握手恢复色板主题/最近上下文/通知偏好（cr-2160 / R9）', () => {
    const ls = env.win.localStorage as { getItem(k: string): string | null };
    expect(ls.getItem('agentchat.theme.id')).toBe('midnight');
    expect(JSON.parse(ls.getItem('agentchat.lastContext')!)).toEqual({ kind: 'single', id: 's1' });
    expect(ls.getItem('agentchat.notify.enabled')).toBe('1');
    expect(ls.getItem('agentchat.notify.hideContent')).toBe('1');
  });

  it('lastContext 保存/清除镜像到原生状态（cr-2160）', async () => {
    const runtime = await import('ac-client-runtime');
    runtime.saveLastContext({ kind: 'agent', id: 'alpha' });
    const sets = env.calls.filter((c) => c.type === 'shell/state-set');
    expect(sets.at(-2)?.data).toEqual({ key: 'lastConversationId', value: 'agent:alpha' });
    expect(sets.at(-1)?.data).toEqual({ key: 'lastAgentId', value: 'alpha' });
    runtime.clearLastContextIf('agent');
    const after = env.calls.filter((c) => c.type === 'shell/state-set');
    expect(after.at(-2)?.data).toEqual({ key: 'lastConversationId', value: '' });
    expect(after.at(-1)?.data).toEqual({ key: 'lastAgentId', value: '' });
  });

  it('theme-id-changed 事件 → shell/state-set themeId（cr-2160）', () => {
    const fns = env.listeners.get('theme-id-changed') ?? [];
    expect(fns.length).toBeGreaterThan(0);
    for (const fn of fns) fn({ detail: { themeId: 'aurora' } });
    const last = env.calls.filter((c) => c.type === 'shell/state-set').at(-1);
    expect(last?.data).toEqual({ key: 'themeId', value: 'aurora' });
  });

  it('shellBridgeStateGet/Set 走 state-get/state-set 信封（cr-2155）', () => {
    expect(mod.shellBridgeStateGet('theme')).toBe('dark');
    expect(mod.shellBridgeStateGet('apiKey')).toBeNull();
    expect(mod.shellBridgeStateSet('lastConversationId', 'pair:alpha|user')).toBe(true);
    const last = env.calls.filter((c) => c.type === 'shell/state-set').at(-1);
    expect(last?.data).toEqual({ key: 'lastConversationId', value: 'pair:alpha|user' });
  });

  it('shellBridgeNotify → shell/notify 信封（同步 ack = true）', () => {
    const ok = mod.shellBridgeNotify({ title: '甲', body: '乙', tag: 'pair:alpha|user' });
    expect(ok).toBe(true);
    const last = env.calls.filter((c) => c.type === 'shell/notify').at(-1);
    expect(last?.data).toEqual({ title: '甲', body: '乙', tag: 'pair:alpha|user' });
    expect(last?.v).toBe(1);
    expect(typeof last?.id).toBe('string');
  });

  it('theme-changed 事件 → shell/theme 主动上报', () => {
    const fns = env.listeners.get('theme-changed') ?? [];
    expect(fns.length).toBeGreaterThan(0);
    for (const fn of fns) fn({ detail: { theme: 'light' } });
    const last = env.calls.filter((c) => c.type === 'shell/theme').at(-1);
    expect(last?.data?.dark).toBe(false);
  });

  it('shellBridgeReady 置旧全局并上报 shell/ready', () => {
    mod.shellBridgeReady();
    expect(env.win.__agentchatBootReady).toBe(true);
    expect(env.calls.some((c) => c.type === 'shell/ready')).toBe(true);
  });

  it('native → web shell/event 分发到订阅者', () => {
    const got: Array<[string, Record<string, unknown>]> = [];
    const off = mod.onShellBridgeEvent((name, payload) => got.push([name, payload]));
    const receive = env.win.__agentchatShellReceive as (e: unknown) => void;
    expect(typeof receive).toBe('function');
    receive({ v: 1, type: 'shell/event', data: { event: 'link-state', payload: { state: 'reconnecting' } } });
    expect(got).toEqual([['link-state', { state: 'reconnecting' }]]);
    off();
    receive({ v: 1, type: 'shell/event', data: { event: 'link-state', payload: { state: 'online' } } });
    expect(got).toHaveLength(1);
  });
});
