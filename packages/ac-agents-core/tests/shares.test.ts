// ============================================================
// ac-agents-core/tests/shares.test.ts —— 共享授予纯库验收（cr-1654）
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  readShares, addShare, removeShare, grantedSharesFor, isSharedTo, validateShare, isValidAgentId,
} from '../src/shares.ts';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-shares-'));
  fs.mkdirSync(path.join(root, 'agents', 'A', 'space'), { recursive: true });
  fs.mkdirSync(path.join(root, 'agents', 'B'), { recursive: true });
  fs.mkdirSync(path.join(root, 'agents', 'C'), { recursive: true });
  fs.writeFileSync(path.join(root, 'agents', 'A', 'space', 'doc.md'), 'x\n');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const never = () => false;

describe('shares 纯库', () => {
  it('add/granted/remove 往返；同 path 合并成员', () => {
    const doc = path.join(root, 'agents', 'A', 'space', 'doc.md');
    addShare(root, 'A', doc, ['B']);
    addShare(root, 'A', doc, ['C']);
    expect(readShares(root, 'A').entries).toHaveLength(1);
    expect(readShares(root, 'A').entries[0].members).toEqual(['B', 'C']);
    expect(grantedSharesFor(root, 'B').map((g) => g.owner)).toEqual(['A']);
    expect(isSharedTo(root, 'B', doc)).toBe(true);
    expect(isSharedTo(root, 'C', path.join(root, 'agents', 'A', 'space', 'other.md'))).toBe(false); // 文件级共享不含兄弟
    removeShare(root, 'A', doc, ['B']);
    expect(grantedSharesFor(root, 'B')).toEqual([]);
    expect(grantedSharesFor(root, 'C')).toHaveLength(1);
    removeShare(root, 'A', doc, undefined);
    expect(readShares(root, 'A').entries).toHaveLength(0);
    expect(removeShare(root, 'A', doc, undefined)).toEqual({ ok: false, error: { kind: 'not-found' } });
  });

  it('目录级共享：子路径都在授予内', () => {
    const dir = path.join(root, 'agents', 'A', 'space');
    addShare(root, 'A', dir, ['B']);
    expect(isSharedTo(root, 'B', path.join(dir, 'doc.md'))).toBe(true);
    expect(isSharedTo(root, 'B', path.join(dir, 'sub', 'x.ts'))).toBe(true);
    expect(isSharedTo(root, 'B', path.join(root, 'agents', 'A', 'outside.md'))).toBe(false);
  });

  it('validateShare 四边界', () => {
    const dir = path.join(root, 'agents', 'A', 'space');
    const aRoots = [dir];
    // 边界 1：不在允许根
    expect(validateShare(root, 'A', path.join(root, 'agents', 'B'), aRoots, never)).toEqual({ ok: false, error: { kind: 'not-allowed' } });
    // 边界 3：deny
    expect(validateShare(root, 'A', path.join(dir, '.env'), aRoots, (p) => p.endsWith('.env'))).toEqual({ ok: false, error: { kind: 'denied' } });
    // 正常
    expect(validateShare(root, 'A', dir, aRoots, never).ok).toBe(true);
    // 边界 2：不可转授——A 把 space 共享给 B 后，B 再共享即拒
    addShare(root, 'A', dir, ['B']);
    expect(validateShare(root, 'B', dir, [dir], never)).toEqual({ ok: false, error: { kind: 're-share' } });
  });

  it('isValidAgentId：路径组件 / ~ 拒绝', () => {
    expect(isValidAgentId('neko')).toBe(true);
    expect(isValidAgentId('a/b')).toBe(false);
    expect(isValidAgentId('a\\b')).toBe(false);
    expect(isValidAgentId('..')).toBe(false);
    expect(isValidAgentId('a~b')).toBe(false);
  });

  it('损坏/缺席登记 = 空表（fail-open 读侧）', () => {
    expect(readShares(root, 'nobody').entries).toEqual([]);
    fs.writeFileSync(path.join(root, 'agents', 'B', 'shares.json'), '{broken');
    expect(readShares(root, 'B').entries).toEqual([]);
  });
});

