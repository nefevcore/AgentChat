// ============================================================
// ac-computer-use：桌面租约锁（desktop-lock.ts）行为锁
//   · 独占建文件：首取 ok，他方被占带持有者记录与活跃龄
//   · 续租重写 at；租约逾龄 / 持有者进程已死 → 判旧接管
//   · release 只删自己的；损坏文件按 mtime 龄判
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopLock } from '../src/desktop-lock.ts';

const tmps: string[] = [];
const tmpFile = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cu-lock-'));
  tmps.push(dir);
  return path.join(dir, 'desktop.lock');
};
afterEach(() => {
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('DesktopLock', () => {
  it('首取 ok 并落记录；他方被占：持持有者 / pid / 活跃龄', () => {
    const file = tmpFile();
    let now = 1000;
    const a = new DesktopLock(file, { now: () => now });
    expect(a.acquire('agent-a/u~1')).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ pid: process.pid, holder: 'agent-a/u~1', at: 1000 });
    const b = new DesktopLock(file, { now: () => now });
    const r = b.acquire('agent-b/u~2');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.record).toEqual({ pid: process.pid, holder: 'agent-a/u~1', at: 1000 });
      expect(r.ageMs).toBe(0);
    }
  });
  it('续租重写 at；已持有再 acquire 即续租', () => {
    const file = tmpFile();
    let now = 1000;
    const a = new DesktopLock(file, { now: () => now });
    a.acquire('a');
    now = 5000;
    expect(a.touch()).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).at).toBe(5000);
    now = 9000;
    expect(a.acquire('a')).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).at).toBe(9000);
  });
  it('租约逾龄 → 判旧接管；持有者进程已死 → 判旧接管', () => {
    const file = tmpFile();
    let now = 0;
    const a = new DesktopLock(file, { now: () => now });
    a.acquire('a');
    now = 61_000;
    const b = new DesktopLock(file, { now: () => now, pidAlive: () => true });
    expect(b.acquire('b')).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).holder).toBe('b');
    fs.writeFileSync(file, JSON.stringify({ pid: 999_999, holder: 'ghost', at: now }));
    const c = new DesktopLock(file, { now: () => now, pidAlive: () => false });
    expect(c.acquire('c')).toEqual({ ok: true });
  });
  it('release 只删自己的；损坏文件按 mtime 龄判旧', () => {
    const file = tmpFile();
    let now = 0;
    const a = new DesktopLock(file, { now: () => now });
    a.acquire('a');
    a.release();
    expect(fs.existsSync(file)).toBe(false);
    a.release(); // 幂等
    fs.writeFileSync(file, 'not json');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(file, old, old);
    const b = new DesktopLock(file, { pidAlive: () => true });
    expect(b.acquire('b')).toEqual({ ok: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, holder: 'x', at: Date.now() }));
    const c = new DesktopLock(file);
    const r = c.acquire('c');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.record.holder).toBe('x');
    c.release(); // 非持有者：不动文件
    expect(fs.existsSync(file)).toBe(true);
  });
});
