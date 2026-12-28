// ============================================================
// ac-client-ui-conversation/tests/readonly-mode.test.ts ——
// 只读会话模式开关（cr-2161 / S1）：localStorage 持久化 + reactive 单例。
// ============================================================
import { describe, it, expect, beforeEach, vi } from 'vitest';

function makeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
  };
}

let storage: ReturnType<typeof makeStorage>;

beforeEach(() => {
  storage = makeStorage();
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  vi.resetModules();
});

describe('readonlyMode（cr-2161 / S1）', () => {
  it('缺省关闭；setReadonlyMode 写 localStorage 并更新单例', async () => {
    const mod = await import('../client/readonlyMode.ts');
    expect(mod.readonlyMode.value).toBe(false);
    mod.setReadonlyMode(true);
    expect(mod.readonlyMode.value).toBe(true);
    expect(storage.getItem('agentchat.readonlyMode')).toBe('1');
    mod.setReadonlyMode(false);
    expect(storage.getItem('agentchat.readonlyMode')).toBe('0');
  });

  it('模块重载从 localStorage 恢复开启态', async () => {
    storage.setItem('agentchat.readonlyMode', '1');
    const mod = await import('../client/readonlyMode.ts');
    expect(mod.readonlyMode.value).toBe(true);
  });
});
