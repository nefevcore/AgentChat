// ============================================================
// ac-client-ui-conversation/tests/session-defaults.test.ts ——
// 默认会话设置（sessionDefaults）单测
//
// 场景：设置「默认会话设置」节整份写入 localStorage 单键
// agentchat.sessionDefaults，新会话（singles 草稿身份 + 输入栏组合初值）
// 从这里取初值（cr-1689：取代 composePrefs「上次会话选择」回放）。
// node 环境（无 localStorage）→ 测试内注入内存桩（模块在 import 时
// 捕获 globalThis.localStorage，故桩须先于被测模块注入——动态 import）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/** 内存 localStorage 桩（Map 语义） */
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
}

const KEY = 'agentchat.sessionDefaults';

let storage: MemoryStorage;
let sd: typeof import('../client/sessionDefaults.ts');

beforeAll(async () => {
  storage = new MemoryStorage();
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  sd = await import('../client/sessionDefaults.ts');
});

describe('sessionDefaults：新会话初值', () => {
  it('无记录 → 空对象（全部出厂缺省）；损坏 JSON / 非对象同', () => {
    storage.clear();
    expect(sd.loadSessionDefaults()).toEqual({});
    storage.setItem(KEY, '{broken json');
    expect(sd.loadSessionDefaults()).toEqual({});
    storage.setItem(KEY, JSON.stringify([1, 2]));
    expect(sd.loadSessionDefaults()).toEqual({});
    storage.setItem(KEY, JSON.stringify('x'));
    expect(sd.loadSessionDefaults()).toEqual({});
  });

  it('整份写回后全量带回：身份字段（Agent / 模型 / 工作区）+ 三项组合初值', () => {
    storage.clear();
    sd.saveSessionDefaults({ agentId: 'helper', model: 'zai@glm-5.3', workspaceId: '', effort: 'low', toolMode: 'tc-none', browserTier: 'inject' });
    expect(sd.loadSessionDefaults()).toEqual({ agentId: 'helper', model: 'zai@glm-5.3', workspaceId: '', effort: 'low', toolMode: 'tc-none', browserTier: 'inject' });
  });

  it('恢复缺省 = 键缺席：undefined 键随序列化脱落', () => {
    storage.clear();
    sd.saveSessionDefaults({ agentId: 'helper', effort: 'max' });
    sd.saveSessionDefaults({ agentId: undefined, effort: undefined });
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({});
    expect(sd.loadSessionDefaults()).toEqual({});
  });

  it("'' 的分流：effort ''（思考关闭）与 workspaceId ''（未分组）是有效设置值；agentId/model/toolMode/browserTier 的 '' 归一为键缺席", () => {
    storage.setItem(KEY, JSON.stringify({ agentId: '', model: '', workspaceId: '', effort: '', toolMode: '', browserTier: '' }));
    expect(sd.loadSessionDefaults()).toEqual({ workspaceId: '', effort: '' });
  });

  it('wire 宽容：非法档位值与未知键忽略（不进设置）', () => {
    storage.setItem(KEY, JSON.stringify({ agentId: 7, model: 'zai@glm-5.3', effort: 'ultra', toolMode: 'tc-foo', browserTier: 'root', access: 'full-access' }));
    expect(sd.loadSessionDefaults()).toEqual({ model: 'zai@glm-5.3' });
  });

  it('工具审批初值（cr-1692）：四档词 round-trip；\'\'（跟随）与存量三值词归一为键缺席', () => {
    storage.clear();
    for (const v of ['allow-sandbox', 'allow-full', 'ask', 'deny'] as const) {
      sd.saveSessionDefaults({ approval: v });
      expect(sd.loadSessionDefaults()).toEqual({ approval: v });
    }
    storage.setItem(KEY, JSON.stringify({ approval: '' }));
    expect(sd.loadSessionDefaults()).toEqual({});
    storage.setItem(KEY, JSON.stringify({ approval: 'allow' })); // 存量会话键三值词不是初值词汇（跟随 = 键缺席）
    expect(sd.loadSessionDefaults()).toEqual({});
  });

  it('工具审批词汇与会话键 approval 的 enum 同源（两份词表防走散）', async () => {
    const service = readFileSync(join(here, '..', '..', 'ac-conv-settings', 'src', 'service.ts'), 'utf-8');
    const enumSrc = service.match(/key: 'approval',\s*enum: \[([^\]]*)\]/)?.[1] ?? '';
    const serverEnum = [...enumSrc.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
    const { APPROVAL_OPTIONS } = await import('../client/composeOptions.ts');
    expect(serverEnum).toEqual(['allow-sandbox', 'allow-full', 'ask', 'deny']);
    expect(APPROVAL_OPTIONS.map((o) => o.value).filter((v) => v !== '')).toEqual(serverEnum);
  });

  it('旧键 agentchat.composePrefs（上次会话选择记录）不读不迁移——升级回到出厂缺省', () => {
    storage.clear();
    storage.setItem('agentchat.composePrefs', JSON.stringify({ agentId: 'legacy', model: 'm1', effort: 'low' }));
    expect(sd.loadSessionDefaults()).toEqual({});
    expect(storage.getItem('agentchat.composePrefs')).toContain('legacy'); // 旧键原样留在盘上，读侧不再触及
  });
});
