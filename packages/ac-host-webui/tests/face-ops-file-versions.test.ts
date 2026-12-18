// ============================================================
// face-ops-file-versions.test.ts —— fileVersions/chain|diff|content 读面
//（cr-1664 回归锚：面板「全时间线」的数据源——跨会话/跨 Agent 的版本链
// 直读 + 任两版 diff + 单版全文）。链数据用同一 owning 实现 VersionStore
// 落盘（与壳内写路径同形），桩 web 面捕获 RPC 处理器。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { registerOpsFace } from '../src/face-ops.ts';
import { writeAgentConfig } from 'ac-agents-core';
import { VersionStore, versionPathKey, GC_DEFAULTS, type VersionEntry } from 'ac-file-snapshots/src/versions.ts';
import { generateDiffString } from 'ac-edit-core';
import type { Context } from '@agentchat/cordis';

// 绝对形态（vitest 全局 setup 会切 cwd 到测试数据根——相对 ROOT 会被二次拼接）
const ROOT = path.resolve('sandbox', 'test-file-versions-' + process.pid);
const WS_DIR = path.join(ROOT, 'ws-mount');
const FILE = path.join(ROOT, 'note.md');

type Entry = VersionEntry & { agentName?: string };

/** 内容哈希（与 hashFile 的磁盘字节口径一致：utf-8 编码回环） */
const h = (text: string): string => createHash('sha256').update(Buffer.from(text, 'utf-8')).digest('hex');

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS_DIR, 'src'), { recursive: true });
  fs.writeFileSync(path.join(WS_DIR, 'src', 'app.ts'), 'export {}\n');
  fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify([{ id: 'ws-1', name: 'ws', path: WS_DIR, createdAt: '', updatedAt: '' }]));
  fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-1.json'), JSON.stringify({ id: 'conv-1', agentId: 'alpha', workspaceId: 'ws-1', status: 'active', createdAt: '', updatedAt: '' }));
  writeAgentConfig(ROOT, { id: 'alpha', name: '甲' });
  writeAgentConfig(ROOT, { id: 'beta' }); // 无 name/description → agentName 缺席，前端回落 id
  fs.writeFileSync(FILE, 'L1\nL2\nL3\n');
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function captureRpc(): (method: string, params: unknown) => Promise<Record<string, unknown>> {
  const handlers = new Map<string, (params: unknown) => unknown>();
  registerOpsFace(
    { registerRpc: (m: string, h: (params: unknown) => unknown) => { handlers.set(m, h); } },
    {} as Context,
    { dataRoot: ROOT },
  );
  // async 包一层：处理器内同步 throw（参数闸/定位失败）转为 rejection——与 RPC 面语义一致
  return async (method, params) => handlers.get(method)!(params) as Record<string, unknown>;
}

/** 三个版本的链：甲（alpha）写入 → 外部修改 → beta 编辑；外加一条 read 锚点 */
function seedChain(file: string): { store: VersionStore; key: string } {
  const store = new VersionStore({ root: path.join(ROOT, 'file-versions') });
  const key = versionPathKey(file);
  store.append(key, 'L1\nL2\nL3\n', { agent: 'alpha', conv: 'alpha~user', tool: 'write', prev: null, next: h('L1\nL2\nL3\n'), added: 3, removed: 0 });
  store.append(key, 'X1\nL2\nL3\n', { agent: null, conv: null, tool: null, prev: h('L1\nL2\nL3\n'), next: h('X1\nL2\nL3\n'), added: 1, removed: 1 });
  store.append(key, 'X1\nL2\nL3\n', { agent: 'beta', conv: 'beta~user', tool: 'read', prev: null, next: h('X1\nL2\nL3\n'), added: null, removed: null });
  store.append(key, 'X1\nL2\nY3\n', { agent: 'beta', conv: 'beta~user', tool: 'edit', prev: h('X1\nL2\nL3\n'), next: h('X1\nL2\nY3\n'), added: 1, removed: 1 });
  return { store, key };
}

describe('fileVersions/chain —— 版本链直读 + agentName 解析（cr-1664）', () => {
  it('空链往返：无链文件 → entries 空 + pathKey = versionPathKey + limits = GC 双限', async () => {
    const rpc = captureRpc();
    const r = await rpc('fileVersions/chain', { absPath: FILE });
    expect(r).toEqual({ pathKey: versionPathKey(FILE), absPath: FILE, entries: [], limits: GC_DEFAULTS });
  });

  it('链上条目按落盘序全量返回；agentName 解析（有名带名 / 无名缺席 / 外部不带）', async () => {
    const { key } = seedChain(FILE);
    const rpc = captureRpc();
    const r = await rpc('fileVersions/chain', { absPath: FILE }) as { pathKey: string; entries: Entry[] };
    expect(r.pathKey).toBe(key);
    expect(r.entries.map((e) => [e.agent, e.tool, e.agentName])).toEqual([
      ['alpha', 'write', '甲'],
      [null, null, undefined],
      ['beta', 'read', undefined],
      ['beta', 'edit', undefined],
    ]);
    // 条目字段原样（prev/next 哈希链 + 行级统计 + blob 在场标记）
    expect(r.entries[1]).toMatchObject({ prev: r.entries[0].next, added: 1, removed: 1, blob: true, ts: expect.any(Number) });
  });

  it('相对路径按会话挂载工作区解析成绝对路径（resolveWorkspaceFile 单源，cr-827 同口径）', async () => {
    const app = path.join(WS_DIR, 'src', 'app.ts');
    seedChain(app);
    const rpc = captureRpc();
    const r = await rpc('fileVersions/chain', { path: 'src/app.ts', conversationId: 'conv-1' }) as { absPath: string; entries: unknown[] };
    expect(r.absPath).toBe(path.resolve(app));
    expect(r.entries).toHaveLength(4);
    // 绝对形态直用（不经工作区包含判定）
    expect((await rpc('fileVersions/chain', { path: app })).entries).toHaveLength(4);
  });

  it('相对路径定位不到 = 抛（前端视为无链）；absPath 缺席 = 参数错', async () => {
    const rpc = captureRpc();
    await expect(rpc('fileVersions/chain', { path: 'no-such.md', conversationId: 'conv-1' })).rejects.toThrow(/不存在|不可读/);
    await expect(rpc('fileVersions/chain', {})).rejects.toThrow(/参数 path/);
  });
});

describe('fileVersions/diff|content —— blob 读面（cr-1664）', () => {
  it('相邻两版 diff = cr-1653 拒绝引导同口径（generateDiffString 上下文 3）', async () => {
    const { key, store } = seedChain(FILE);
    const chain = store.readChain(key);
    const rpc = captureRpc();
    const r = await rpc('fileVersions/diff', { pathKey: key, from: chain[2].next, to: chain[3].next }) as { available: boolean; diff: string; lines: unknown[]; added: number; removed: number };
    expect(r.available).toBe(true);
    expect(r.diff).toBe(generateDiffString('X1\nL2\nL3\n', 'X1\nL2\nY3\n', 3).diff);
    // cr-1827：结构化行随帧并出（del 带旧号 / add 带新号 / ctx 双号）——渲染面直取，文本契约不变
    expect(r.lines).toEqual([
      { kind: 'ctx', oldNum: 1, newNum: 1, text: 'X1' },
      { kind: 'ctx', oldNum: 2, newNum: 2, text: 'L2' },
      { kind: 'del', oldNum: 3, newNum: null, text: 'L3' },
      { kind: 'add', oldNum: null, newNum: 3, text: 'Y3' },
      { kind: 'ctx', oldNum: 4, newNum: 4, text: '' },
    ]);
    expect([r.added, r.removed]).toEqual([1, 1]);
    expect(r.diff).toContain('+ 3 Y3');
    expect(r.diff).toContain('- 3 L3');
  });

  it('任一 blob 缺席（blob:false 条目 / 哈希不在链）→ available:false', async () => {
    const { key, store } = seedChain(FILE);
    // 超限只记哈希：content=null 落链 → blob:false
    store.append(key, null, { agent: 'alpha', conv: 'alpha~user', tool: 'write', prev: null, next: h('huge'), added: null, removed: null });
    const chain = store.readChain(key);
    const rpc = captureRpc();
    expect(chain[4].blob).toBe(false);
    expect(await rpc('fileVersions/diff', { pathKey: key, from: chain[3].next, to: chain[4].next })).toEqual({ available: false });
    expect(await rpc('fileVersions/diff', { pathKey: key, from: chain[4].next, to: chain[3].next })).toEqual({ available: false });
  });

  it('单版全文 / 缺席', async () => {
    const { key, store } = seedChain(FILE);
    const chain = store.readChain(key);
    const rpc = captureRpc();
    expect(await rpc('fileVersions/content', { pathKey: key, hash: chain[0].next })).toEqual({ available: true, content: 'L1\nL2\nL3\n' });
    expect(await rpc('fileVersions/content', { pathKey: key, hash: h('absent') })).toEqual({ available: false });
  });

  it('pathKey / hash 形态闸：非十六进制定长（含 ../ 穿越）即拒', async () => {
    const rpc = captureRpc();
    for (const bad of ['../' + 'a'.repeat(29), 'A'.repeat(32), 'abc']) {
      await expect(rpc('fileVersions/diff', { pathKey: bad, from: h('x'), to: h('y') })).rejects.toThrow(/pathKey 形态非法/);
    }
    await expect(rpc('fileVersions/content', { pathKey: versionPathKey(FILE), hash: '../versions.jsonl' })).rejects.toThrow(/hash 形态非法/);
    await expect(rpc('fileVersions/diff', { pathKey: versionPathKey(FILE), from: '', to: h('y') })).rejects.toThrow(/参数 from/);
  });
});
