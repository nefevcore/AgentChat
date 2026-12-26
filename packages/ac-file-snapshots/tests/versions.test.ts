// ============================================================
// ac-file-snapshots/tests/versions.test.ts —— 版本链纯库测试
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  VersionStore,
  StaleWriteDetector,
  hashBytes,
  hashFile,
  versionPathKey,
  GC_DEFAULTS,
} from '../src/versions.ts';

let dir: string;
let store: VersionStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-versions-'));
  store = new VersionStore({ root: path.join(dir, 'file-versions') });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 流键 'agent~conv' → writer 身份（与流键同源，归因比对才成立） */
const w = (key: string | null): { key: string | null; agent: string | null; conv: string | null } => {
  if (key === null) return { key: null, agent: null, conv: null };
  const [agent, conv] = key.split('~');
  return { key, agent, conv };
};
const noDiff = () => '';

describe('VersionStore —— 链与 blob', () => {
  it('append：先 blob 后日志；同哈希去重；readChain/readBlob 往返', () => {
    const k = 'k1';
    const h1 = hashBytes(Buffer.from('v1\n'));
    store.append(k, 'v1\n', { agent: 'a1', conv: 'c1', tool: 'edit', prev: null, next: h1, added: 1, removed: 0 });
    const h2 = hashBytes(Buffer.from('v2\n'));
    store.append(k, 'v2\n', { agent: 'a2', conv: 'c2', tool: 'edit', prev: h1, next: h2, added: 1, removed: 1 });
    expect(store.readChain(k).map((e) => e.next)).toEqual([h1, h2]);
    expect(store.readBlob(k, h1)).toBe('v1\n');
    expect(store.readBlob(k, h2)).toBe('v2\n');
    // 去重：同哈希再 append 不重写 blob（文件 mtime 不变）
    const blobFile = path.join(dir, 'file-versions', k, h1);
    const before = fs.statSync(blobFile).mtimeMs;
    store.append(k, 'v1\n', { agent: 'a3', conv: 'c3', tool: 'write', prev: h2, next: h1, added: 1, removed: 1 });
    expect(fs.statSync(blobFile).mtimeMs).toBe(before);
    expect(store.readChain(k)).toHaveLength(3);
  });

  it('准入：超限/二进制只记哈希（blob=false），不落 blob 文件', () => {
    const small = new VersionStore({ root: path.join(dir, 'fv'), maxBytes: 8 });
    const big = 'x'.repeat(64);
    const hb = hashBytes(Buffer.from(big));
    small.append('k', big, { agent: null, conv: null, tool: 'write', prev: null, next: hb, added: null, removed: null });
    expect(small.readChain('k')[0].blob).toBe(false);
    expect(small.readBlob('k', hb)).toBeNull();
    const bin = '\u0000\u0001';
    const hbin = hashBytes(Buffer.from(bin));
    small.append('k', bin, { agent: null, conv: null, tool: 'write', prev: hb, next: hbin, added: null, removed: null });
    expect(small.readChain('k')[1].blob).toBe(false);
  });

  it('changesSince / writerOf：按链归因；外部修改 = writerOf null', () => {
    const k = 'k';
    const h1 = hashBytes(Buffer.from('a'));
    const h2 = hashBytes(Buffer.from('b'));
    const h3 = hashBytes(Buffer.from('c'));
    store.append(k, 'a', { agent: 'a1', conv: 'c1', tool: 'edit', prev: null, next: h1, added: 1, removed: 0 });
    store.append(k, 'b', { agent: 'a2', conv: 'c2', tool: 'edit', prev: h1, next: h2, added: 1, removed: 1 });
    expect(store.changesSince(k, h1).map((c) => c.agent)).toEqual(['a2']);
    expect(store.changesSince(k, 'nope')).toHaveLength(2); // 找不到 expected = 整条链
    expect(store.writerOf(k, h2)?.agent).toBe('a2');
    expect(store.writerOf(k, h3)).toBeNull(); // 链上无 = 外部
  });

  it('损坏行跳过（日志是索引不是真值）', () => {
    const k = 'k';
    const h = hashBytes(Buffer.from('a'));
    store.append(k, 'a', { agent: 'a1', conv: 'c1', tool: 'edit', prev: null, next: h, added: 1, removed: 0 });
    const file = path.join(dir, 'file-versions', k, 'versions.jsonl');
    fs.appendFileSync(file, '{broken json\n');
    expect(store.readChain(k)).toHaveLength(1);
  });
});

describe('VersionStore —— GC（双限）', () => {
  const push = (k: string, n: number, ts?: number) => {
    for (let i = 0; i < n; i++) {
      const c = `${k}-${i}\n`;
      store.append(k, c, { agent: 'a', conv: 'c', tool: 'edit', prev: null, next: hashBytes(Buffer.from(c)), added: 1, removed: 0, ts });
    }
  };

  it('每文件保留最近 keepPerFile 条；截尾外的孤儿 blob 清掉，链上引用的保留', () => {
    push('hot', 5);
    const all = store.readChain('hot');
    const res = store.gc(3, 365);
    expect(res.prunedFiles).toBe(0);
    const kept = store.readChain('hot');
    expect(kept).toHaveLength(3);
    expect(kept.map((e) => e.next)).toEqual(all.slice(-3).map((e) => e.next));
    // 旧链引用的 blob 本轮不删（在途读者保护）——下一轮 GC 才清
    const res2 = store.gc(3, 365);
    expect(res2.removedBlobs).toBe(2);
    const d = path.join(dir, 'file-versions', 'hot');
    expect(fs.readdirSync(d).filter((n) => n !== 'versions.jsonl')).toHaveLength(3);
  });

  it('整链超龄：目录整体清理', () => {
    push('old', 2, Date.now() - 40 * 86400_000);
    push('fresh', 1);
    const res = store.gc(GC_DEFAULTS.keepPerFile, 30);
    expect(res.prunedFiles).toBe(1);
    expect(fs.existsSync(path.join(dir, 'file-versions', 'old'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'file-versions', 'fresh'))).toBe(true);
  });

  it('无链目录（写崩残留）整体清', () => {
    const d = path.join(dir, 'file-versions', 'orphan');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'deadbeef'), 'x');
    const res = store.gc(50, 30);
    expect(res.removedBlobs).toBe(1);
    expect(fs.existsSync(d)).toBe(false);
  });
});

describe('StaleWriteDetector —— 票据与校验', () => {
  it('无票据：edit 放行；write 对已存在文件拒；新建文件 write 放行', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'a.ts');
    fs.writeFileSync(f, 'x');
    const k = versionPathKey(f);
    const writer = w('a1~c1');
    expect(det.check(writer, k, f, 'strict', 'edit', noDiff).ok).toBe(true);
    const r = det.check(writer, k, f, 'strict', 'write', noDiff);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.info.expected).toBe(''); // 无票据形态
    const fresh = path.join(dir, 'new.ts');
    expect(det.check(writer, versionPathKey(fresh), fresh, 'strict', 'write', noDiff).ok).toBe(true);
  });


  it('有票据一致放行；不一致 strict 拒并附变更 + diff；写后票据更新', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'b.ts');
    fs.writeFileSync(f, 'v1');
    const k = versionPathKey(f);
    const writer = w('me~c');
    // 本流 read → 票据 h(v1)；同时把 v1 落链（首见快照语义——blob 在场才能现算 diff）
    const h1 = hashFile(f)!;
    det.noteRead(writer, k, h1);
    store.append(k, 'v1', { agent: 'someone', conv: 'other', tool: 'write', prev: null, next: h1, added: 1, removed: 0 });
    // 别人流改了
    const h2 = hashBytes(Buffer.from('v2'));
    fs.writeFileSync(f, 'v2');
    store.append(k, 'v2', { agent: 'other', conv: 'c2', tool: 'edit', prev: h1, next: h2, added: 1, removed: 1 });
    const r = det.check(writer, k, f, 'strict', 'edit', (b, a) => `diff:${b}->${a}`);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.info.expected).toBe(h1);
      expect(r.info.actual).toBe(h2);
      expect(r.info.changes.map((c) => c.agent)).toEqual(['other']);
      expect(r.info.diff).toBe('diff:v1->v2');
    }
    // 本流写成功 → 票据更新 → 再写放行
    det.noteWritten(writer, k, h2);
    expect(det.check(writer, k, f, 'strict', 'edit', noDiff).ok).toBe(true);
  });

  it('foreign 档：本流是最后写入者（自己的 pwsh 直改不落链）→ 票据不符仍放行；他人写入则拒', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'c.ts');
    fs.writeFileSync(f, 'v1');
    const k = versionPathKey(f);
    const writer = w('me~c');
    const h1 = hashFile(f)!;
    det.noteRead(writer, k, h1);
    // 本流经工具写入 v2（落链，归因 me~c），票据更新
    const h2 = hashBytes(Buffer.from('v2'));
    fs.writeFileSync(f, 'v2');
    store.append(k, 'v2', { agent: 'me', conv: 'c', tool: 'edit', prev: h1, next: h2, added: 1, removed: 1 });
    det.noteWritten(writer, k, h2);
    // 本流 pwsh 直改成 v3（不落链）；票据仍 h2 → foreign 档：链上 h2 的写入者是本流 → 放行
    fs.writeFileSync(f, 'v3');
    expect(det.check(writer, k, f, 'foreign', 'edit', noDiff).ok).toBe(true);
    // strict 档同场景拒
    expect(det.check(writer, k, f, 'strict', 'edit', noDiff).ok).toBe(false);
  });

  it('票据所指文件已被删（磁盘无此文件）→ 票据作废、write 按新建放行；删后他人重建不同内容仍拒', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'gone.ts');
    fs.writeFileSync(f, 'v1');
    const k = versionPathKey(f);
    const writer = w('me~c');
    det.noteRead(writer, k, hashFile(f)!);
    // 命令/外部删掉文件：磁盘已无此文件，不进「票据不符」分支（该分支 actual 为空、指引「重新 read」必 ENOENT），票据作废按新建放行
    fs.rmSync(f);
    const r = det.check(writer, k, f, 'strict', 'write', noDiff);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.current).toBeNull(); // 新建语义：写方以 null 为 prev 落链
    expect(det.check(writer, k, f, 'strict', 'edit', noDiff).ok).toBe(true); // edit 自行报文件不存在
    // 删后他人重建了不同内容——磁盘上又有可丢的内容，陈旧视图照拒
    fs.writeFileSync(f, 'v2');
    expect(det.check(writer, k, f, 'strict', 'write', noDiff).ok).toBe(false);
  });

  it('off 档不检测；noteRead 哈希变化返回 true（分页洗白预警）；forgetStream 清票据', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'd.ts');
    fs.writeFileSync(f, 'v1');
    const k = versionPathKey(f);
    const writer = w('z~c');
    const h1 = hashFile(f)!;
    expect(det.noteRead(writer, k, h1)).toBe(false);
    fs.writeFileSync(f, 'v2');
    expect(det.noteRead(writer, k, hashFile(f)!)).toBe(true); // 变了
    expect(det.check(writer, k, f, 'off', 'write', noDiff).ok).toBe(true);
    det.forgetStream(writer);
    expect(det.ticketOf(writer, k)).toBeUndefined();
  });

  it('宿主直调（key null）：不参与票据——write 已存在文件也放行', () => {
    const det = new StaleWriteDetector(store);
    const f = path.join(dir, 'e.ts');
    fs.writeFileSync(f, 'x');
    expect(det.check(w(null), versionPathKey(f), f, 'strict', 'write', noDiff).ok).toBe(true);
  });
});

describe('路径身份', () => {
  it('versionPathKey：存在文件走 realpath；不存在回退绝对路径；同文件同键', () => {
    const f = path.join(dir, 'p.ts');
    fs.writeFileSync(f, 'x');
    expect(versionPathKey(f)).toBe(versionPathKey(path.join(dir, '.', 'p.ts')));
    expect(versionPathKey(f)).toHaveLength(32);
  });
});

