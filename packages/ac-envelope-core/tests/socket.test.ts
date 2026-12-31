// ============================================================
// socket.test.ts —— socketPathFor 的 posix sun_path 超长回落（cr-2241）
//
// 根因：GitHub runner checkout 路径 + 测试沙箱使 <dataRoot>/ipc/post-office.sock
// 达 112 字节 > sockaddr_un 上限（Linux 108 / macOS 104），listen 报 EINVAL，
// v0.9.0 publish CI 19 个 e2e 文件全红。回落形态 <tmpdir>/ac-ipc-<uid>-<哈希>/…
// 须满足：确定性（listen / connect 双方同地址）、自身不超限、目录 0700、
// win32 named pipe 不受影响。
// ============================================================

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { posix } from 'node:path';
import { socketPathFor, ensureSocketParent, fitPosixSocketPath, POSIX_SUN_PATH_MAX } from '../src/socket';

/** 深路径生成器：/dir0/dir1/…（每段约 6 字节） */
const deep = (n: number): string => '/' + Array.from({ length: n }, (_, i) => `dir${i}`).join('/');
const tmp = (): string => tmpdir().replaceAll('\\', '/');
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

describe('socketPathFor：posix sun_path 超长回落（cr-2241）', () => {
  it('短路径保持规范形态 <dataRoot>/ipc/<agentId>.sock', () => {
    expect(socketPathFor('/tmp/ac', 'post-office', 'linux')).toBe('/tmp/ac/ipc/post-office.sock');
  });

  it('规范路径 ≥ 上限字节 → 回落 <tmpdir>/ac-ipc-*/<agentId>.sock，且自身 < 上限', () => {
    const root = deep(20);
    const canonical = posix.join(root, 'ipc', 'post-office.sock');
    expect(bytes(canonical)).toBeGreaterThanOrEqual(POSIX_SUN_PATH_MAX);
    const p = socketPathFor(root, 'post-office', 'linux');
    expect(p).not.toBe(canonical);
    expect(p.startsWith(posix.join(tmp(), 'ac-ipc-'))).toBe(true);
    expect(posix.basename(p)).toBe('post-office.sock');
    expect(bytes(p)).toBeLessThan(POSIX_SUN_PATH_MAX);
  });

  it('确定性：同输入同输出；同数据根各端点共目录；不同数据根不撞目录', () => {
    const a = socketPathFor(deep(20), 'post-office', 'linux');
    const b = socketPathFor(deep(20), 'post-office', 'linux');
    expect(a).toBe(b);
    expect(posix.dirname(socketPathFor(deep(20), 'host-face', 'linux'))).toBe(posix.dirname(a));
    expect(posix.dirname(socketPathFor(deep(21), 'post-office', 'linux'))).not.toBe(posix.dirname(a));
  });

  it('超长 agentId 哈希成定长名，整体仍 < 上限', () => {
    const p = socketPathFor(deep(20), 'agent-' + 'x'.repeat(80), 'linux');
    expect(posix.basename(p)).toMatch(/^[0-9a-f]{16}\.sock$/);
    expect(bytes(p)).toBeLessThan(POSIX_SUN_PATH_MAX);
  });

  it('边界：恰好 103 字节保持规范形态，104 字节回落', () => {
    const agentId = 'post-office';
    // /ipc/<agentId>.sock 占 1+3+1+11+5 = 21 字节 → 数据根 82 / 83 字节分别为 103 / 104
    const mk = (rootLen: number): string => '/' + 'a'.repeat(rootLen - 1);
    const short = socketPathFor(mk(82), agentId, 'linux');
    const edge = socketPathFor(mk(83), agentId, 'linux');
    expect(bytes(short)).toBe(POSIX_SUN_PATH_MAX - 1);
    expect(short).toBe(posix.join(mk(82), 'ipc', 'post-office.sock'));
    expect(bytes(posix.join(mk(83), 'ipc', 'post-office.sock'))).toBe(POSIX_SUN_PATH_MAX);
    expect(edge.startsWith(posix.join(tmp(), 'ac-ipc-'))).toBe(true);
  });

  it('fitPosixSocketPath 纯函数：不入文件系统，只按字节判定', () => {
    expect(fitPosixSocketPath('/short/x.sock', 'x')).toBe('/short/x.sock');
    expect(fitPosixSocketPath('/' + 'b'.repeat(200), 'x')).not.toBe('/' + 'b'.repeat(200));
  });

  it('win32 不受影响：named pipe 由完整规范路径 sanitize，不回落', () => {
    const root = deep(20);
    const p = socketPathFor(root, 'post-office', 'win32');
    expect(p.startsWith('\\\\.\\pipe\\agentchat-')).toBe(true);
    expect(p).toContain('dir19'); // 长路径整体入名（未截断）
  });

  it.skipIf(process.platform === 'win32')('ensureSocketParent：回落目录建成 0700（posix）', () => {
    const p = socketPathFor(deep(20), 'post-office', 'linux');
    const dir = posix.dirname(p);
    fs.rmSync(dir, { recursive: true, force: true });
    ensureSocketParent(p);
    const st = fs.statSync(dir);
    expect(st.isDirectory()).toBe(true);
    expect(st.mode & 0o777).toBe(0o700);
    // 幂等：再次物化不抛
    ensureSocketParent(p);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
